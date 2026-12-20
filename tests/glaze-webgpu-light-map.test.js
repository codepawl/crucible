import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIGHT_MAP_SAMPLER_BINDING,
  LIGHT_MAP_TEXTURE_BINDING,
  LIGHT_PARAMETER_OFFSET,
  LIGHT_UV_LOCATION,
  attachLightUvs,
  lightBindEntries,
  lightMapRefusal,
  packLightParameters,
  uploadLightMap,
} from '../src/glaze-webgpu-light-map.js';
import { waterShaderParts } from '../src/glaze-webgpu-water-wgsl.js';
import { MATERIAL_MAP_PARAMETER_FLOATS, hasMaterialMaps, packMaterialMapParameters } from '../src/glaze-webgpu-material-maps.js';
import { packMaterialParameters } from '../src/glaze-webgpu-material-resources.js';
import { drawIndexedGeometry } from '../src/glaze-webgpu-draw.js';
import { getOrCreateWebGpuLitPipeline } from '../src/glaze-webgpu-pipelines.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const lightMap = { image: { width: 4, height: 4 } };
const geometry = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), lightUvs: new Float32Array(6) };
const surface = { color: [1, 1, 1], metallic: 0, roughness: 0.5, tag: 'surface', lightMap };
const part = (overrides = {}) => ({ geometry, matrix: new Float32Array(16), material: surface, ...overrides });

test('the light block sits after the height and detail blocks and holds the scale and a flag (#4360)', () => {
  assert.equal(LIGHT_PARAMETER_OFFSET + 4, MATERIAL_MAP_PARAMETER_FLOATS);
  assert.deepEqual([...packMaterialParameters({ lightMap, lightMapScale: 0.75 }).slice(LIGHT_PARAMETER_OFFSET)], [0.75, 1, 0, 0]);
  assert.deepEqual([...packMaterialParameters({ lightMap }).slice(LIGHT_PARAMETER_OFFSET)], [1, 1, 0, 0], 'WebGL2 defaults lightMapScale to 1');
  assert.deepEqual([...packMaterialParameters({}).slice(LIGHT_PARAMETER_OFFSET)], [0, 0, 0, 0]);
  assert.deepEqual([...packMaterialMapParameters({ lightMap }).slice(LIGHT_PARAMETER_OFFSET)], [0, 0, 0, 0], 'the map block alone leaves the light block to packLightParameters');
  assert.deepEqual([...packLightParameters({ lightMap, lightMapScale: 2 }, new Float32Array(MATERIAL_MAP_PARAMETER_FLOATS)).slice(LIGHT_PARAMETER_OFFSET)], [2, 1, 0, 0]);
});

test('a light map alone gives the material a map group', () => {
  assert.equal(hasMaterialMaps({ lightMap }), true);
  assert.equal(hasMaterialMaps({}), false);
});

test('an upload that is missing clears the flag', () => {
  const parameters = packMaterialParameters({ lightMap });
  assert.equal(uploadLightMap({ lightMap }, () => null, parameters), null);
  assert.equal(parameters[LIGHT_PARAMETER_OFFSET + 1], 0);
  const kept = packMaterialParameters({ lightMap });
  const upload = { texture: {}, sampler: {} };
  assert.equal(uploadLightMap({ lightMap }, () => upload, kept), upload);
  assert.equal(kept[LIGHT_PARAMETER_OFFSET + 1], 1);
});

test('the bind group entries fall back to the white texture and the default sampler', () => {
  const white = { createView: () => 'white-view' };
  const entries = lightBindEntries(null, white, 'default-sampler');
  assert.deepEqual(entries, [{ binding: LIGHT_MAP_TEXTURE_BINDING, resource: 'white-view' }, { binding: LIGHT_MAP_SAMPLER_BINDING, resource: 'default-sampler' }]);
  const upload = { texture: { createView: () => 'light-view' }, sampler: 'light-sampler' };
  assert.deepEqual(lightBindEntries(upload, white, 'default-sampler').map(entry => entry.resource), ['light-view', 'light-sampler']);
});

test('the shader holds the light map code only in the variant that draws one', () => {
  const plain = createWebGpuOpaqueShader({ hasBaseMap: true });
  const lit = createWebGpuOpaqueShader({ hasBaseMap: true, lightMap: true });
  assert.ok(!plain.includes('lightMap') && !plain.includes('lightUv'));
  assert.match(lit, new RegExp(`@binding\\(${LIGHT_MAP_TEXTURE_BINDING}\\) var lightMap`));
  assert.match(lit, new RegExp(`@binding\\(${LIGHT_MAP_SAMPLER_BINDING}\\) var lightSampler`));
  assert.match(lit, new RegExp(`@location\\(${LIGHT_UV_LOCATION}\\) lightUv: vec2<f32>`));
  assert.match(lit, /output\.lightUv = lightUv;/);
  assert.match(lit, /textureSample\(lightMap, lightSampler, input\.lightUv\)/);
  assert.match(lit, /radiance \+= color \* \(1\.0 - metallic\) \* lightSample\.rgb \* mapParameters\.light\.x;/);
});

test('the light term comes after the ambient light and before the sheen, coat and emission', () => {
  const lit = createWebGpuOpaqueShader({ hasBaseMap: true, lightMap: true });
  const sampled = lit.indexOf('let lightSample');
  const ambient = lit.indexOf('(0.45 + 0.55 * max(normal.y, 0.0))');
  const term = lit.indexOf('lightSample.rgb * mapParameters.light.x');
  const emission = lit.indexOf('radiance += emission;');
  assert.ok(sampled > 0 && sampled < ambient, 'the texture is read in uniform control flow, before the lighting branches');
  assert.ok(ambient < term && term < emission);
});

test('the lit pipeline gets the second UV buffer only for a light map', () => {
  const created = [];
  const device = {
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: descriptor => {
      created.push(descriptor);
      return {};
    },
  };
  const pipelines = { litPipelines: new Map(), opaqueModules: new Map() };
  const layouts = { frameBindGroupLayout: {}, instanceBindGroupLayout: {}, materialBindGroupLayout: {} };
  const base = { frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque', colorFormat: 'rgba16float', depthFormat: 'depth24plus', samples: 1, viewTransform: 'aces' };
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, base);
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, lightMap: true });
  assert.equal(created[0].vertex.buffers.length, 3);
  assert.equal(created[1].vertex.buffers.length, 4);
  assert.equal(created[1].vertex.buffers[3].attributes[0].shaderLocation, LIGHT_UV_LOCATION);
  assert.equal(pipelines.litPipelines.size, 2);
});

test('the draw binds the second UV buffer after the first one, and shifts sky visibility past it for water', () => {
  const bound = [];
  const pass = { setVertexBuffer: (slot, buffer) => bound.push([slot, buffer]), setIndexBuffer: () => {}, drawIndexed: () => {} };
  const buffers = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'u', indexBuffer: 'i', indexCount: 3 };
  drawIndexedGeometry(pass, { ...buffers, lightUvBuffer: 'l' }, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [LIGHT_UV_LOCATION, 'l']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, lightUvBuffer: 'l', skyVisibilityBuffer: 's' }, 1, 0, { withNormal: true, withUv: true, withLightMap: true, withSkyVisibility: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [LIGHT_UV_LOCATION, 'l'], [4, 's']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...buffers, lightUvBuffer: null }, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound.map(([slot]) => slot), [0, 1, 2]);
});

test('a light map the renderer draws is supported (including water and LODs), and one WebGL2 throws on is refused', () => {
  assert.equal(supportsWebGpuGlazeScene([part()]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ material: { ...surface, lightMapScale: 0.5 } })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ material: { ...surface, tag: 'water' } })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ lods: [{ geometry, error: 1 }] })]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part({ lods: [{ geometry: { ...geometry, lightUvs: undefined }, error: 1 }] })]).supported, true);
  const refused = [
    ['lightUvs missing', part({ geometry: { ...geometry, lightUvs: undefined } }), /lightUvs/],
    ['skinned', part({ skin: {} }), /skinned or morphed/],
    ['morphed', part({ morph: {} }), /skinned or morphed/],
    ['a lightUvs count that does not match', part({ geometry: { ...geometry, lightUvs: new Float32Array(4) } }), /vertex count/],
    ['a LOD lightUvs count that does not match', part({ lods: [{ geometry: { ...geometry, lightUvs: new Float32Array(4) }, error: 1 }] }), /vertex count/],
    ['a linear texture', part({ material: { ...surface, lightMap: { ...lightMap, colorSpace: 'linear' } } }), /sRGB/],
    ['a negative scale', part({ material: { ...surface, lightMapScale: -1 } }), /nonnegative/],
    ['an infinite scale', part({ material: { ...surface, lightMapScale: Infinity } }), /nonnegative/],
    ['a texture on UV channel 1', part({ material: { ...surface, lightMap: { ...lightMap, uvChannel: 1 } } }), /UV channel 1|texture map/],
  ];
  for (const [name, refusedPart, reason] of refused) {
    const verdict = supportsWebGpuGlazeScene([refusedPart]);
    assert.equal(verdict.supported, false, name);
    assert.match(verdict.reasons.join(' '), reason, name);
  }
});

test('lightMapRefusal is null for a part without a light map', () => {
  assert.equal(lightMapRefusal(part({ material: { color: [1, 1, 1] } })), null);
  assert.equal(lightMapRefusal({ geometry }), null);
  assert.equal(lightMapRefusal(part()), null);
});

test('attachLightUvs fills missing LOD levels with zeros and water lightMap keeps distinct output locations (#4350)', () => {
  const created = [];
  const renderer = { device: {}, gpuBuffers: [] };
  const lodGeometry = { positions: new Float32Array(12), normals: new Float32Array(12), indices: new Uint32Array([0, 1, 2]) };
  const levels = [{ lightUvBuffer: 'existing' }, { lightUvBuffer: null }];
  const added = attachLightUvs(renderer, [geometry, lodGeometry], levels, (device, values, usage, label) => {
    const buffer = { values, usage, label };
    created.push(buffer);
    return buffer;
  }, 1);
  assert.equal(added, 4 * 2 * 4);
  assert.equal(levels[0].lightUvBuffer, 'existing');
  assert.equal(levels[1].lightUvBuffer, created[0]);
  assert.deepEqual([...created[0].values], [0, 0, 0, 0, 0, 0, 0, 0]);
  const waterLit = createWebGpuOpaqueShader({ hasBaseMap: true, lightMap: true, water: waterShaderParts({ surface: true }) });
  assert.match(waterLit, /@location\(10\) lightUv: vec2<f32>/);
  assert.match(waterLit, /@location\(6\) skyVisibility: f32/);
});
