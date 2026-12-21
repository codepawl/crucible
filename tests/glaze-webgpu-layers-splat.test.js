import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import {
  batchExtraUniforms,
  layerFeatureFlags,
  layerPipelineKey,
  layerUniformBlock,
  layersRefusal,
} from '../src/glaze-webgpu-layers.js';
import {
  SURFACE_COVER_FOOTPRINT_WGSL,
  surfaceCoverBlock,
  surfaceCoverRefusal,
} from '../src/glaze-webgpu-surface-cover.js';
import { splatRefusal } from '../src/glaze-webgpu-splat-support.js';
import { packSplatUniformFloats, splatShaderParts } from '../src/glaze-webgpu-splat.js';

const TRIANGLE = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
};

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const IMAGE = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(180) };

function makePart(material = {}, geometry = TRIANGLE) {
  return {
    name: 'mesh',
    geometry,
    matrix: IDENTITY,
    material: { color: [0.6, 0.5, 0.4], metallic: 0.1, roughness: 0.4, tag: 'surface', ...material },
  };
}

test('surfaceCover validates slope/normalY/height, packs 12 floats and emits uniform-flow derivatives', () => {
  const slopeCover = { output: 'slope', edge: 0.55, softness: 0.08, noise: { scale: 1.2, amount: 0.35, seed: 4 }, color: [0.95, 0.96, 0.98], roughness: 0.85 };
  const heightCover = { output: 'height', range: [0, 10], edge: 0.5, softness: 0.1 };
  assert.equal(surfaceCoverRefusal(makePart({ surfaceCover: slopeCover })), null);
  assert.equal(surfaceCoverRefusal(makePart({ surfaceCover: heightCover })), null);
  assert.equal(supportsWebGpuGlazeScene([makePart({ surfaceCover: slopeCover })]).supported, true);
  assert.match(surfaceCoverRefusal(makePart({ surfaceCover: { output: 'height' } })), /surfaceCover/);
  assert.match(surfaceCoverRefusal(makePart({ surfaceCover: slopeCover, transmission: 1 })), /transmission/);
  assert.match(supportsWebGpuGlazeScene([makePart({ surfaceCover: { output: 'height' } })]).reason, /\(WebGPU limit\)$/);

  const block = surfaceCoverBlock(slopeCover);
  assert.equal(block.length, 12);
  assert.equal(block[0], 0);
  assert.equal(block[1], 0.55);

  const code = createWebGpuOpaqueShader({ surfaceCover: true, hasBaseMap: false });
  assert.match(code, /coverShape: vec4<f32>/);
  assert.match(code, /fn coverCellHash/);
  assert.ok(code.includes(SURFACE_COVER_FOOTPRINT_WGSL));
  assert.ok(code.indexOf('let coverSignalWidth = fwidth(coverSignal);') < code.indexOf('tag > 9.5 && tag < 10.5'), 'cover derivatives run before unlit early return');
  assert.match(code, /coatKept \*= 1\.0 - covered;/);
});

test('layers and layerMaps validate ranges, enforce 3-texture cap and generate matching WGSL', () => {
  const linearMap = { image: IMAGE, colorSpace: 'linear' };
  const srgbMap = { image: IMAGE, colorSpace: 'srgb' };
  const layered = makePart({
    clearcoat: 1,
    clearcoatRoughness: 0.2,
    sheenColor: [0.8, 0.5, 0.3],
    sheenRoughness: 0.4,
    anisotropy: 0.75,
    anisotropyRotation: 0.5,
    iridescence: 0.9,
    iridescenceIor: 1.4,
    iridescenceThickness: 380,
    emissionFresnel: 1.5,
    emissionMask: { axis: 'y', from: 0, to: 2 },
    softEdge: 1.5,
    normalMap: { ...linearMap, uvTransform: [2, 2, 0.1, 0.2] },
    layerMaps: {
      clearcoatTexture: linearMap,
      clearcoatRoughnessTexture: linearMap,
      clearcoatNormalTexture: linearMap,
    },
  });
  assert.equal(layersRefusal(layered), null);
  assert.equal(supportsWebGpuGlazeScene([layered]).supported, true);

  // Refusals: array layerMaps, >3 maps, unknown key, out-of-range scalar, glass, beside splat
  assert.match(layersRefusal(makePart({ layerMaps: [{}] })), /layerMaps/);
  assert.match(supportsWebGpuGlazeScene([makePart({ layerMaps: [{}] })]).reason, /\(WebGPU limit\)$/);
  assert.match(layersRefusal(makePart({ layerMaps: { clearcoatTexture: linearMap, clearcoatRoughnessTexture: linearMap, clearcoatNormalTexture: linearMap, sheenColorTexture: srgbMap } })), /more than 3/);
  assert.match(layersRefusal(makePart({ layerMaps: { surpriseTexture: linearMap } })), /unknown layerMaps/);
  assert.match(layersRefusal(makePart({ anisotropy: 2 })), /valid ranges/);
  assert.match(layersRefusal(makePart({ emissionFresnel: 1.0 })), /emissionFresnel/);
  assert.match(layersRefusal(makePart({ emissionMask: { axis: 'y', from: 1, to: 1 } })), /emissionMask/);
  assert.match(layersRefusal(makePart({ transmission: 1, iridescence: 0.5 })), /transmission/);
  assert.match(layersRefusal(makePart({ transmission: 1, layerMaps: { clearcoatTexture: linearMap } })), /transmission/);

  const flags = layerFeatureFlags(layered.material);
  assert.equal(flags.any, true);
  assert.equal(flags.anisotropy, true);
  assert.equal(flags.iridescence, true);
  assert.equal(flags.emissionFresnel, true);
  assert.equal(flags.emissionMask, true);
  assert.equal(flags.softEdge, true);
  assert.equal(flags.normalMapTransform, true);
  assert.ok(layerPipelineKey(flags).includes(':lay['));

  const block = layerUniformBlock(layered.material);
  assert.equal(block.length, 24);
  assert.equal(batchExtraUniforms({ ...layered.material, surfaceCover: { output: 'slope' } }).length, 12 + 24);

  const code = createWebGpuOpaqueShader({ hasBaseMap: true, layers: flags });
  assert.match(code, /fn anisotropicSpecular/);
  assert.match(code, /fn filmReflectance/);
  assert.match(code, /fn coatMappedNormal/);
  assert.match(code, /@group\(2\) @binding\(17\) var clearcoatNormalTexture: texture_2d<f32>/);
  assert.match(code, /normalSample = textureSample\(normalMap, normalSampler, \(input\.textureUv\) \* clip\.layerNormalUv\.xy \+ clip\.layerNormalUv\.zw\);/);
  assert.match(code, /anisotropyStrength = 0\.0;\n\s+let coatNormal/);
  assert.match(code, /let maskRamp = clamp/);
  assert.match(code, /alpha \*= pow\(clamp\(abs\(dot\(normal, viewDirection\)\), 0\.0, 1\.0\), clip\.layerEmission\.y\)/);

  const sheenAnisoFlags = layerFeatureFlags({
    anisotropy: 0.6,
    sheenColor: [1, 0.8, 0.6],
    sheenRoughness: 0.5,
    layerMaps: {
      sheenColorTexture: srgbMap,
      sheenRoughnessTexture: linearMap,
      anisotropyTexture: linearMap,
    },
  });
  const sheenAnisoCode = createWebGpuOpaqueShader({ hasBaseMap: true, layers: sheenAnisoFlags });
  assert.match(sheenAnisoCode, /anisotropyTexSample\.rg \* 2\.0 - 1\.0/);
  assert.match(sheenAnisoCode, /sheenColorTexSample\.rgb/);
  assert.match(sheenAnisoCode, /sheenRoughnessTexSample\.a/);
});

test('splat validates layers and rules, packs 88 uniform floats and skips vertex colour base tint', () => {
  const srgbTex = { image: IMAGE, colorSpace: 'srgb' };
  const linearTex = { image: IMAGE, colorSpace: 'linear' };
  const splatMaterial = {
    layers: [
      { color: srgbTex, normal: linearTex, roughness: linearTex, height: linearTex, scale: 3, tint: [0.9, 1, 0.85] },
      { color: srgbTex, normal: linearTex, scale: 2, triplanar: true },
    ],
    splat: {
      rules: [null, { slope: [25, 90], slopeSoftness: 5 }],
      heightBlend: 0.25,
      cavity: 0.6,
      variation: 0.8,
      parallax: 0.04,
    },
  };
  assert.equal(splatRefusal(makePart(splatMaterial)), null);
  assert.equal(supportsWebGpuGlazeScene([makePart(splatMaterial)]).supported, true);

  assert.match(splatRefusal(makePart({ ...splatMaterial, map: srgbTex })), /valid layer/);
  assert.match(supportsWebGpuGlazeScene([makePart({ ...splatMaterial, map: srgbTex })]).reason, /\(WebGPU limit\)$/);
  assert.match(splatRefusal(makePart({ ...splatMaterial, tag: 'water' })), /water/);
  assert.match(splatRefusal(makePart({ ...splatMaterial, layerMaps: { clearcoatTexture: linearTex } })), /layerMaps/);
  assert.match(splatRefusal(makePart({ ...splatMaterial, emissiveMap: srgbTex })), /emissiveMap/);

  const packed = packSplatUniformFloats(splatMaterial, false);
  assert.equal(packed.length, 88);
  assert.equal(packed[0], 3);
  assert.equal(packed[78], 2);

  const splatCode = createWebGpuOpaqueShader({ hasBaseMap: false, vertexColors: true, splat: splatShaderParts(true) });
  assert.match(splatCode, /fn applySplat/);
  assert.match(splatCode, /textureSampleGrad/);
  assert.match(splatCode, /occlusion \*= splatCavity;/);
  assert.doesNotMatch(splatCode, /var color = instance\.colorAndMetallic\.rgb \* input\.vertexTint\.rgb;/);
  assert.match(splatCode, /applySplat\(vec3<f32>\(1\.0\), normal, input\.worldPosition, eye, input\.vertexTint\.rgb/);
});
