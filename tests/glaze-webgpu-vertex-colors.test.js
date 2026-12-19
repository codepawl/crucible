import assert from 'node:assert/strict';
import test from 'node:test';
import { drawIndexedGeometry } from '../src/glaze-webgpu-draw.js';
import { getOrCreateWebGpuLitPipeline, litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { litVertexStreams } from '../src/glaze-webgpu-tangents.js';
import { attachVertexColors, vertexColorRefusal } from '../src/glaze-webgpu-vertex-colors.js';

import { attachSkyVisibility } from '../src/glaze-webgpu-sky-visibility.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

test('colored LODs share RGB buffers and unpainted levels multiply by white', () => {
  const renderer = { gpuBuffers: [] };
  const positions = new Float32Array(6);
  const colors = new Float32Array([0, 0.5, 1, 1, 0.25, 0]);
  const geometries = [{ positions, colors }, { positions }, { positions, colors: [...colors] }];
  const levels = [{}, {}, {}];
  const attach = () => attachVertexColors(renderer, geometries, levels, (_, data) => data, 32);
  assert.equal(attach(), 3 * colors.byteLength);
  assert.equal(levels[0].colorBuffer, colors);
  assert.deepEqual(levels[1].colorBuffer, new Float32Array(6).fill(1));
  assert.deepEqual(levels[2].colorBuffer, colors);
  assert.equal(attach(), 0);
  assert.equal(renderer.gpuBuffers.length, 3);
  assert.throws(() => attachVertexColors(renderer, [{ positions, colors: [1, 1, 1] }], [{}]), /RGB for every vertex/);
});

test('both lit paths tint linear base color before texture modulation and leave emission alone', () => {
  for (const hasBaseMap of [false, true]) {
    const options = { hasBaseMap, vertexColors: true };
    assert.notEqual(litPipelineKey(options), litPipelineKey({ hasBaseMap }));
    assert.doesNotMatch(createWebGpuOpaqueShader({ hasBaseMap }), /vertexTint/);
    const code = createWebGpuOpaqueShader(options);
    assert.match(code, /output.vertexTint = vertexTint/);
    assert.match(code, /var color = instance.colorAndMetallic.rgb \* input.vertexTint;/);
    if (hasBaseMap) assert.ok(code.indexOf('* input.vertexTint') < code.indexOf('color *= sampledBase.rgb'));
    assert.doesNotMatch(code, /let emission = [^;]*vertexTint/);
  }
});

test('color follows UV, light UV, water and tangent streams only on colored draws', () => {
  const geometry = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'uv', lightUvBuffer: 'light', tangentBuffer: 't', skyVisibilityBuffer: 'sky', colorBuffer: 'c' };
  const bound = [];
  const pass = { setVertexBuffer(slot, buffer) { bound[slot] = buffer; }, setIndexBuffer() {}, drawIndexed() {} };
  for (const [batch, order] of [
    [{}, ['p', 'n']],
    [{ hasBaseMap: true, hasLightMap: true, hasTangents: true }, ['p', 'n', 'uv', 'light', 't']],
    [{ hasBaseMap: true, water: { surface: true } }, ['p', 'n', 'uv', 'sky']],
  ]) {
    bound.length = 0;
    drawIndexedGeometry(pass, geometry, 1, 0, litVertexStreams({ ...batch, hasVertexColors: true }));
    assert.deepEqual(bound, [...order, 'c']);
  }
});

const triangle = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
const tinted = { ...triangle, colors: new Float32Array([0.5, 0.25, 1, 1, 1, 1, 0, 0, 0]) };
const traced = { ...triangle, skyVisibility: new Float32Array([0.8, 1, 0.4]) };
const surface = { color: [1, 1, 1], metallic: 0, roughness: 0.5, tag: 'surface' };
const part = (overrides = {}) => ({ geometry: tinted, matrix: new Float32Array(16), material: surface, ...overrides });

test('a traced level adds sky visibility to all levels without changing their RGB buffers', () => {
  const renderer = { gpuBuffers: [] };
  const levels = [{}, {}];
  const geometries = [tinted, { ...tinted, skyVisibility: traced.skyVisibility }];
  const upload = (_, data) => data;
  attachVertexColors(renderer, geometries, levels, upload, 32);
  const attach = () => attachSkyVisibility(renderer, geometries, levels, upload);
  assert.equal(attach(), 24);
  assert.equal(attach(), 0);
  assert.deepEqual(levels[0].skyVisibilityBuffer, new Float32Array(3).fill(1));
  assert.equal(levels[1].skyVisibilityBuffer, traced.skyVisibility);
  assert.equal(levels[1].colorBuffer, tinted.colors);
  assert.equal(renderer.gpuBuffers.length, 4);
});

test('ground visibility scales fill outdoors and the ambient light before reflection', () => {
  assert.doesNotMatch(createWebGpuOpaqueShader(), /groundSky/);
  for (const hasBaseMap of [false, true]) {
    const code = createWebGpuOpaqueShader({ hasBaseMap, vertexColors: true, groundVisibility: true });
    assert.match(code, /output\.groundSky = groundSky;/);
    assert.equal(code.match(/fillIntensity \* mix\(1\.0, input\.groundSky, worldMode\);/g).length, 2);
    const occlusion = code.indexOf('occlusion *= input.groundSky;');
    assert.ok(occlusion > code.indexOf('var occlusion = 1.0;') && occlusion < code.indexOf('radiance += flatAmbient'));
    assert.match(code, /var color = instance.colorAndMetallic.rgb \* input.vertexTint;/);
  }
});

test('sky visibility follows tangents and colours only on a traced draw', () => {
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
  const options = { ...base, vertexColors: true, tangents: true, lightMap: true };
  for (const groundVisibility of [true, false]) {
    getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...options, groundVisibility });
  }
  const [tracedDraw, plainDraw] = created;
  assert.equal(plainDraw.vertex.buffers.length, 6);
  assert.equal(tracedDraw.vertex.buffers.length, 7);
  assert.equal(new Set(tracedDraw.vertex.buffers.map(buffer => buffer.attributes[0].shaderLocation)).size, 7);
  const geometry = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'uv', lightUvBuffer: 'light', tangentBuffer: 't', skyVisibilityBuffer: 'sky', colorBuffer: 'c' };
  const bound = [];
  const pass = { setVertexBuffer(slot, buffer) { bound[slot] = buffer; }, setIndexBuffer() {}, drawIndexed() {} };
  const streams = litVertexStreams({ hasBaseMap: true, hasLightMap: true, hasTangents: true, hasVertexColors: true, groundVisibility: true });
  drawIndexedGeometry(pass, geometry, 1, 0, streams);
  assert.deepEqual(bound, ['p', 'n', 'uv', 'light', 't', 'c', 'sky']);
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
