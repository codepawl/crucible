import assert from 'node:assert/strict';
import test from 'node:test';
import { DETAIL_ROUGHNESS_MIN, DETAIL_UV_SCALE_MAX, detailNormalState } from '../src/detail-normal-shader.js';
import { clearEmptyMapFlags, detailBindEntries, detailNormalRefusal } from '../src/glaze-webgpu-detail-normal.js';
import { DETAIL_SAMPLER_BINDING, DETAIL_TEXTURE_BINDING } from '../src/glaze-webgpu-detail-wgsl.js';
import { DETAIL_PARAMETER_OFFSET, MATERIAL_MAP_PARAMETER_FLOATS, packMaterialMapParameters } from '../src/glaze-webgpu-material-maps.js';
import { heightShaderSource } from '../src/glaze-webgpu-height-wgsl.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const image = { width: 4, height: 4 };
const detailMap = { image, colorSpace: 'linear' };
const surface = { color: [1, 1, 1], metallic: 0, roughness: 0.5, tag: 'surface' };
const part = material => ({ geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3) }, matrix: new Float32Array(16), material });

test('the detail floats follow the layout the shader reads (#4360)', () => {
  const packed = packMaterialMapParameters({ detailNormalMap: detailMap, detailNormalScale: [0.5, 2], detailUvScale: [4, 8], detailRoughnessStrength: 0.25 });
  assert.equal(packed.length, MATERIAL_MAP_PARAMETER_FLOATS);
  assert.deepEqual([...packed.slice(DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 8)], [0.5, 2, 4, 8, 1, 0.25, 0, 0]);
  const numbers = packMaterialMapParameters({ detailNormalMap: detailMap, detailNormalScale: 3, detailUvScale: 6 });
  assert.deepEqual([...numbers.slice(DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 8)], [3, 3, 6, 6, 1, 0, 0, 0]);
  const defaults = packMaterialMapParameters({ detailNormalMap: detailMap });
  assert.deepEqual([...defaults.slice(DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 8)], [1, 1, 1, 1, 1, 0, 0, 0], 'WebGL2 defaults: scale [1, 1], UV scale [1, 1], strength 0');
  assert.deepEqual([...packMaterialMapParameters({}).slice(DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 8)], Array(8).fill(0));
});

test('detail can use UV1 alone or alongside a normal map on UV0', () => {
  const detailNormalMap = { ...detailMap, uvChannel: 1 };
  const mesh = part({ ...surface, detailNormalMap });
  mesh.geometry.lightUvs = new Float32Array(6);
  assert.equal(supportsWebGpuGlazeScene([mesh]).supported, true);
  const material = { ...mesh.material, normalMap: detailMap };
  assert.equal(supportsWebGpuGlazeScene([{ ...mesh, material }]).supported, true);
  const packed = packMaterialMapParameters(material);
  assert.equal(packed[4], 1);
  assert.equal(packed[DETAIL_PARAMETER_OFFSET + 4], 2);
  const shader = createWebGpuOpaqueShader({ lightMap: true, detail: true });
  assert.ok(shader.includes('textureSample(detailNormalMap, detailSampler, select(input.textureUv, input.lightUv, mapParameters.detailState.x > 1.5) * mapParameters.detail.zw)'));
  for (const patch of [
    { lods: [{ geometry: part(material).geometry }] },
    { material: { ...material, detailNormalMap: { ...detailMap, uvChannel: 2 } } },
    { material: { ...material, heightMap: detailMap, heightScale: 0.05 } },
  ]) {
    assert.match(supportsWebGpuGlazeScene([{ ...mesh, ...patch }]).reason, /\(WebGPU limit\)$/);
  }
});

test('the packed values equal what the WebGL2 renderer uploads', () => {
  const material = { detailNormalMap: detailMap, detailNormalScale: [0.5, 2], detailUvScale: 8, detailRoughnessStrength: 0.4 };
  const [, scaleX, scaleY, uvScaleX, uvScaleY, strength] = detailNormalState(material, new Set());
  const packed = packMaterialMapParameters(material);
  assert.deepEqual([...packed.slice(DETAIL_PARAMETER_OFFSET, DETAIL_PARAMETER_OFFSET + 6)], [scaleX, scaleY, uvScaleX, uvScaleY, 1, strength].map(Math.fround));
});

test('the shader holds the detail code only in the variant that draws a detail map', () => {
  const plain = createWebGpuOpaqueShader({ hasBaseMap: true });
  const detailed = createWebGpuOpaqueShader({ hasBaseMap: true, detail: true });
  assert.ok(!plain.includes('detailNormalMap') && !plain.includes('reorientNormal'));
  assert.match(detailed, new RegExp(`@binding\\(${DETAIL_TEXTURE_BINDING}\\) var detailNormalMap`));
  assert.match(detailed, new RegExp(`@binding\\(${DETAIL_SAMPLER_BINDING}\\) var detailSampler`));
  assert.match(detailed, /fn reorientNormal/);
  assert.match(detailed, /detailMappedNormal\(/);
  assert.match(detailed, /hasDetail && dot\(detailSampled/, 'with no detail flag the blend sees a flat detail, since an empty upload reads as white');
  assert.match(detailed, new RegExp(`clamp\\(roughness \\+ mapParameters\\.detailState\\.y \\* detailRoughnessDelta, ${DETAIL_ROUGHNESS_MIN}, 1\\.0\\)`));
  assert.throws(() => createWebGpuOpaqueShader({ hasBaseMap: false, detail: true }), /hasBaseMap: true/);
});

test('with a height map the detail map is read at the shifted UV with the scaled gradients of the unshifted one', () => {
  const relief = createWebGpuOpaqueShader({ hasBaseMap: true, detail: true, height: heightShaderSource() });
  assert.match(relief, /textureSampleGrad\(detailNormalMap, detailSampler, shiftedUv \* mapParameters\.detail\.zw, textureGradientX \* mapParameters\.detail\.zw/);
  const flat = createWebGpuOpaqueShader({ hasBaseMap: true, detail: true });
  assert.match(flat, /textureSample\(detailNormalMap, detailSampler, input\.textureUv/);
});

test('the detail bind group entries use the white texture and default sampler when no map was uploaded', () => {
  const white = { createView: () => 'white-view' };
  const upload = { texture: { createView: () => 'detail-view' }, sampler: 'detail-sampler' };
  assert.deepEqual(detailBindEntries(null, white, 'base-sampler'), [
    { binding: DETAIL_TEXTURE_BINDING, resource: 'white-view' },
    { binding: DETAIL_SAMPLER_BINDING, resource: 'base-sampler' },
  ]);
  assert.deepEqual(detailBindEntries(upload, white, 'base-sampler').map(entry => entry.resource), ['detail-view', 'detail-sampler']);
});

test('an empty upload clears the flag of its map', () => {
  const parameters = packMaterialMapParameters({ normalMap: {}, detailNormalMap: detailMap });
  clearEmptyMapFlags(parameters, [null, null, null, null, null], null);
  assert.equal(parameters[4], 0, 'normal map flag');
  assert.equal(parameters[DETAIL_PARAMETER_OFFSET + 4], 0, 'detail flag');
});

test('a detail normal map draws on WebGPU (#4360)', () => {
  const material = { ...surface, normalMap: { image, colorSpace: 'linear' }, detailNormalMap: detailMap, detailNormalScale: [1, 1], detailUvScale: 8, detailRoughnessStrength: 0.4 };
  assert.deepEqual(supportsWebGpuGlazeScene([part(material)]), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeScene([part({ ...surface, detailNormalMap: detailMap })]).supported, true, 'a detail map with no normalMap');
});

test('what WebGL2 rejects or WebGPU cannot match keeps its refusal (#4360)', () => {
  const refused = {
    'detail fields without a map': { ...surface, detailUvScale: 4 },
    'a descriptor with no image': { ...surface, detailNormalMap: { colorSpace: 'linear' } },
    'a colour space that is not linear': { ...surface, detailNormalMap: { image } },
    'box mapping': { ...surface, boxMapScale: 1, detailNormalMap: detailMap },
    'a floor tag': { ...surface, tag: 'floor', detailNormalMap: detailMap },
    'an unlit tag': { ...surface, tag: 'unlit', detailNormalMap: detailMap },
    'a non finite scale': { ...surface, detailNormalMap: detailMap, detailNormalScale: [Infinity, 1] },
    'a UV scale of zero': { ...surface, detailNormalMap: detailMap, detailUvScale: 0 },
    'a UV scale past the limit': { ...surface, detailNormalMap: detailMap, detailUvScale: DETAIL_UV_SCALE_MAX + 1 },
    'a roughness strength above 1': { ...surface, detailNormalMap: detailMap, detailRoughnessStrength: 1.5 },
    'UV channel 1 without lightUvs': { ...surface, detailNormalMap: { ...detailMap, uvChannel: 1 } },
  };
  for (const [name, material] of Object.entries(refused)) {
    const verdict = supportsWebGpuGlazeScene([part(material)]);
    assert.equal(verdict.supported, false, name);
    assert.match(verdict.reason, /\(WebGPU limit\)$/, name);
  }
});

test('a detail map without a primary normal accepts glTF tangents (#4360)', () => {
  const tangentPart = part({ ...surface, detailNormalMap: detailMap });
  tangentPart.geometry.tangents = new Float32Array(4);
  assert.deepEqual(supportsWebGpuGlazeScene([tangentPart]), { supported: true, reasons: [], reason: null });
});

test('the refusal check leaves a material without detail fields alone', () => {
  assert.equal(detailNormalRefusal(surface), null);
  assert.equal(detailNormalRefusal(undefined), null);
});
