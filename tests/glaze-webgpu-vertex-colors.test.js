import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VERTEX_COLOR_LOCATION,
  attachVertexColors,
  carriesVertexColors,
  vertexColorRefusal,
  vertexColorSlot,
  vertexColorStream,
} from '../src/glaze-webgpu-vertex-colors.js';
import { LIGHT_UV_LOCATION } from '../src/glaze-webgpu-light-map.js';
import { drawIndexedGeometry } from '../src/glaze-webgpu-draw.js';
import { getOrCreateWebGpuLitPipeline, litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const triangle = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
const tinted = { ...triangle, colors: new Float32Array([0.5, 0.25, 1, 1, 1, 1, 0, 0, 0]) };
const traced = { ...triangle, skyVisibility: new Float32Array([0.8, 1, 0.4]) };
const surface = { color: [1, 1, 1], metallic: 0, roughness: 0.5, tag: 'surface' };
const part = (overrides = {}) => ({ geometry: tinted, matrix: new Float32Array(16), material: surface, ...overrides });

test('the stream interleaves the tint and the sky visibility, with 1 for a channel the geometry lacks (#4490)', () => {
  assert.deepEqual([...vertexColorStream(tinted)], [0.5, 0.25, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1]);
  assert.deepEqual([...vertexColorStream(traced)], [1, 1, 1, Math.fround(0.8), 1, 1, 1, 1, 1, 1, 1, Math.fround(0.4)]);
  const both = vertexColorStream({ ...tinted, skyVisibility: traced.skyVisibility });
  assert.deepEqual([...both.slice(0, 4)], [0.5, 0.25, 1, Math.fround(0.8)]);
  assert.equal(carriesVertexColors(triangle), false);
  assert.equal(carriesVertexColors(tinted) && carriesVertexColors(traced), true);
});

test('a batch gets the stream on every level when any level carries one, and none when no level does', () => {
  const made = [];
  const renderer = { device: {}, gpuBuffers: [] };
  const createBuffer = (device, data, usage, label) => {
    made.push({ data, label });
    return { label };
  };
  assert.equal(attachVertexColors(renderer, [triangle, triangle], [{}, {}], createBuffer), 0);
  assert.equal(made.length, 0);
  const levels = [{}, {}];
  const bytes = attachVertexColors(renderer, [triangle, traced], levels, createBuffer);
  assert.equal(bytes, 2 * 3 * 4 * 4);
  assert.ok(levels.every(level => level.vertexColorBuffer), 'the plain level gets a stream of ones so the pipeline reads one on every level');
  assert.deepEqual([...made[0].data], new Array(12).fill(1));
  assert.equal(renderer.gpuBuffers.length, 2);
  assert.equal(attachVertexColors(renderer, [triangle, traced], levels, createBuffer), 0, 'a cached level is not uploaded twice');
});

test('the shader reads the stream only in the variant that draws it, where WebGL2 does', () => {
  const plain = createWebGpuOpaqueShader({ hasBaseMap: true });
  const coloured = createWebGpuOpaqueShader({ hasBaseMap: true, vertexColors: true });
  assert.ok(!plain.includes('vertexColor'));
  assert.equal(coloured.match(new RegExp(`@location\\(${VERTEX_COLOR_LOCATION}\\) vertexColor: vec4<f32>`, 'g')).length, 2, 'one vertex input and one stage output');
  assert.match(coloured, /output\.vertexColor = vertexColor;/);
  const tint = coloured.indexOf('color *= input.vertexColor.rgb;');
  const colourMap = coloured.indexOf('color *= sampledBase.rgb;');
  const unlit = coloured.indexOf('let unlitRadiance');
  assert.ok(tint > 0 && tint < colourMap && tint < unlit, 'the tint comes before the colour map and the unlit branch');
  assert.equal(coloured.match(/fillIntensity \* mix\(1\.0, input\.vertexColor\.a, worldMode\);/g).length, 2, 'both fill lights fade outdoors under cover');
  const occlusion = coloured.indexOf('occlusion *= input.vertexColor.a;');
  assert.ok(occlusion > coloured.indexOf('var occlusion = 1.0;') && occlusion < coloured.indexOf('radiance += flatAmbient'), 'the occlusion is scaled before the ambient light reads it');
  assert.match(createWebGpuOpaqueShader({ hasBaseMap: false, vertexColors: true }), /color \*= input\.vertexColor\.rgb;/);
});

test('the lit pipeline takes the stream last, and a water surface never takes it', () => {
  const created = [];
  const device = {
    createShaderModule: descriptor => ({ code: descriptor.code }),
    createPipelineLayout: () => ({}),
    createRenderPipeline: descriptor => {
      created.push(descriptor);
      return {};
    },
  };
  const pipelines = { litPipelines: new Map(), opaqueModules: new Map() };
  const layouts = { frameBindGroupLayout: {}, instanceBindGroupLayout: {}, materialBindGroupLayout: {} };
  const base = { frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque', colorFormat: 'rgba16float', depthFormat: 'depth24plus', samples: 1, viewTransform: 'aces' };
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, vertexColors: true });
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, vertexColors: true, lightMap: true });
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, vertexColors: true, hasBaseMap: false });
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, vertexColors: true, tangents: true });
  const combined = created.pop().vertex.buffers;
  assert.equal(combined.length, 5);
  assert.equal(new Set(combined.map(buffer => buffer.attributes[0].shaderLocation)).size, 5);
  assert.equal(combined[3].attributes[0].shaderLocation, VERTEX_COLOR_LOCATION);
  const slots = created.map(descriptor => descriptor.vertex.buffers.findIndex(buffer => buffer.attributes[0].shaderLocation === VERTEX_COLOR_LOCATION));
  assert.deepEqual(slots, [3, 4, 2]);
  assert.deepEqual(slots, [vertexColorSlot({ withUv: true, lightMap: false }), vertexColorSlot({ withUv: true, lightMap: true }), vertexColorSlot({ withUv: false })]);
  assert.notEqual(litPipelineKey({ ...base, vertexColors: true }), litPipelineKey(base));
  assert.equal(litPipelineKey({ ...base, vertexColors: true, waterVariant: 2 }), litPipelineKey({ ...base, waterVariant: 2 }));
  assert.notEqual(litPipelineKey({ ...base, vertexColors: true, waterVariant: 1 }), litPipelineKey({ ...base, waterVariant: 1 }), 'a part under the water body keeps its stream');
});

test('the draw binds the stream at the slot its pipeline reads, and not for a water surface or a depth pass', () => {
  const bound = [];
  const pass = { setVertexBuffer: (slot, buffer) => bound.push([slot, buffer]), setIndexBuffer: () => {}, drawIndexed: () => {} };
  const buffers = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'u', indexBuffer: 'i', indexCount: 3, vertexColorBuffer: 'c' };
  drawIndexedGeometry(pass, buffers, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [3, 'c']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, lightUvBuffer: 'l', hasLightMap: true }, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [LIGHT_UV_LOCATION, 'l'], [4, 'c']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, lightUvBuffer: 'l' }, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound.at(-1), [3, 'c'], 'second UVs without a light map: the pipeline has no slot for them, so the stream takes slot 3');
  bound.length = 0;
  drawIndexedGeometry(pass, buffers, 1, 0, { withNormal: true, withUv: false });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'c']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, tangentBuffer: 't' }, 1, 0, { withNormal: true, withUv: true, withTangent: true });
  assert.deepEqual(bound.slice(-2), [[3, 'c'], [4, 't']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, skyVisibilityBuffer: 's' }, 1, 0, { withNormal: true, withUv: true, withSkyVisibility: true });
  assert.deepEqual(bound.at(-1), [3, 's']);
  bound.length = 0;
  drawIndexedGeometry(pass, buffers, 1, 0, { withNormal: false, withUv: true });
  assert.deepEqual(bound.map(([slot]) => slot), [0, 1]);
});

test('vertex colours and sky visibility are drawn on WebGPU, and what it does not draw stays on WebGL2', () => {
  assert.equal(supportsWebGpuGlazeScene([part()]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ geometry: traced })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ geometry: traced, material: { ...surface, tag: 'water' } })]).supported, true, 'a water surface reads its sky visibility as foam');
  assert.equal(vertexColorRefusal(part({ geometry: { ...tinted, colorAlpha: new Float32Array(3), surfaceMasks: new Float32Array(3) } })), null, 'WebGL2 drops the alpha of a part with wear masks');
  const refused = [
    ['glTF colour alpha', part({ geometry: { ...tinted, colorAlpha: new Float32Array(3) } }), /colorAlpha\) requires WebGL2 \(#4364\)/],
    ['colour alpha on a level of detail', part({ geometry: triangle, lods: [{ geometry: { ...tinted, colorAlpha: new Float32Array(3) }, error: 1 }] }), /colorAlpha/],
    ['vertex colours on water', part({ material: { ...surface, tag: 'water' } }), /on water require WebGL2 \(#4364\)/],
    ['sky visibility on glass', part({ geometry: traced, material: { ...surface, transmission: 1 } }), /on glass require WebGL2 \(#4363\)/],
  ];
  for (const [name, refusedPart, reason] of refused) {
    const verdict = supportsWebGpuGlazeScene([refusedPart]);
    assert.equal(verdict.supported, false, name);
    assert.match(verdict.reasons.join(' '), reason, name);
  }
});
