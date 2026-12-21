import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { dielectricReflectance, dielectricGrazingReflectance } from '../src/material-layers.js';
import { LIGHT_LINK_INSTANCE_OFFSET } from '../src/glaze-webgpu-light-links.js';
import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { INSTANCE_STRUCT_WGSL, createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { COAT_INSTANCE_OFFSET, CLEAR_COAT_WGSL, coatLobeValues } from '../src/glaze-webgpu-surface-lobes.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = material => ({ geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: identity, material });

test('dielectric tint and grazing reflectance match WebGL2 when an instance changes material', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  const tinted = { ior: 1.8, specularColor: [1, 0.4, 0.15] };
  const materials = [0, 0.5, 2, 4].map(specular => ({ ...tinted, specular }));
  materials.push({ specular: 2, specularColor: [100, 2, 1] }, { specular: 0.8 }, { ior: 1 }, {});
  for (const material of materials) {
    packWebGpuInstance(target, 0, part(material), false);
    const rgb = [target[COAT_INSTANCE_OFFSET + 2], target[COAT_INSTANCE_OFFSET + 3], target[LIGHT_LINK_INSTANCE_OFFSET + 2]];
    assert.deepEqual(rgb, dielectricReflectance(material).map(Math.fround));
    assert.equal(target[43], Math.fround(dielectricGrazingReflectance(material)));
  }
});

test('a material without a coat packs a coat strength of 0, so the lit shader skips the lobe', () => {
  assert.deepEqual(coatLobeValues({}), [0, 0]);
  assert.deepEqual(coatLobeValues({ clearcoat: 0.6, clearcoatRoughness: 0.2 }), [0.6, 0.2]);
});

test('the coat of each part rides in its own instance record, so parts of one batch can differ', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS * 2);
  packWebGpuInstance(target, 0, part({ clearcoat: 1, clearcoatRoughness: 0.04 }), false);
  packWebGpuInstance(target, 1, part({ roughness: 0.3 }), false);
  assert.ok(Math.abs(target[COAT_INSTANCE_OFFSET] - 1) < 1e-6);
  assert.ok(Math.abs(target[COAT_INSTANCE_OFFSET + 1] - 0.04) < 1e-6);
  assert.equal(target[WEBGPU_INSTANCE_FLOATS + COAT_INSTANCE_OFFSET], 0);
  assert.equal(target[WEBGPU_INSTANCE_FLOATS + COAT_INSTANCE_OFFSET + 1], 0);
});

test('changing only the coat reports the record as changed, and the same coat does not', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  assert.equal(packWebGpuInstance(target, 0, part({ clearcoat: 0.5 }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({ clearcoat: 0.5 }), false), false);
  assert.equal(packWebGpuInstance(target, 0, part({ clearcoat: 0.5, clearcoatRoughness: 0.3 }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({}), false), true);
  assert.equal(target[COAT_INSTANCE_OFFSET], 0);
});

test('the lit shader carries the coat lobe and runs it after the lights and before the emission', () => {
  assert.match(INSTANCE_STRUCT_WGSL, /coatLobe: vec4<f32>/);
  assert.match(createWebGpuObjectIdShader(), /coatLobe: vec4<f32>/, 'the object id shader reads the same record layout');
  for (const hasBaseMap of [true, false]) {
    const shader = createWebGpuOpaqueShader({ hasBaseMap });
    const call = shader.indexOf('clearCoatLayer(radiance, normal, viewDirection, visibility, instance.coatLobe.x');
    assert.ok(call > shader.indexOf('let envTerm = environmentLighting('), 'the coat covers the environment light');
    assert.ok(call < shader.indexOf('radiance += emission;'), 'the coat does not cover the emission');
    assert.ok(call < shader.indexOf('let fogDirection'), 'fog covers the coat');
    assert.match(shader, /blendSpecular \+= coatTerm\.specular/);
  }
});

test('the coat lobe takes the constants of the WebGL2 clearCoatLayer', () => {
  const glsl = readFileSync(new URL('../src/shaders.js', import.meta.url), 'utf8');
  const glslBody = glsl.slice(glsl.indexOf('vec3 clearCoatLayer('), glsl.indexOf('// Sheen: the Charlie'));
  for (const constant of ['clamp(materialCoat.y, 0.075, 1.0)', 'vec3(0.04), 1.0)', '* coatStrength', '* ambientIntensity', 'baseRadiance * (1.0 - coatFresnel)']) {
    assert.ok(glslBody.includes(constant), `WebGL2 still has ${constant}`);
  }
  assert.match(CLEAR_COAT_WGSL, /clamp\(coatRoughness, 0\.075, 1\.0\)/);
  assert.match(CLEAR_COAT_WGSL, /vec3<f32>\(0\.04\), 1\.0\)\.x \* coatStrength/);
  assert.match(CLEAR_COAT_WGSL, /\* coatFresnel \* frame\.ambientAndWorld\.x/);
  assert.match(CLEAR_COAT_WGSL, /baseRadiance \* \(1\.0 - coatFresnel\)/);
  assert.match(CLEAR_COAT_WGSL, /vec3<f32>\(0\.04\), 1\.0, roughness, vec3<f32>\(0\.04\), 1\.0, directSpecularGain\)/, 'the coat is a fully metallic 0.04 lobe with a grazing reflectance of 1');
});

test('the coat mirror reflects the surroundings of each lighting mode like WebGL2 surroundingsColor', () => {
  assert.match(CLEAR_COAT_WGSL, /frame\.hdrAndEnvironment\.y > 0\.5[\s\S]*environmentRadiance\(direction, roughness \* specularLevelMax\(\)\)/);
  assert.match(CLEAR_COAT_WGSL, /frame\.ambientAndWorld\.y > 0\.5[\s\S]*\* 0\.5 \* frame\.ambientAndWorld\.z/);
  assert.match(CLEAR_COAT_WGSL, /return studioEnvironment\(direction, roughness\)/);
});

test('clear coat and its layerMaps draw on WebGPU, while invalid layerMaps are refused', () => {
  const coated = material => supportsWebGpuGlazeScene([part({ color: [0.8, 0.2, 0.2], ...material })]);
  assert.deepEqual(coated({ clearcoat: 1, clearcoatRoughness: 0.1 }), { supported: true, reasons: [], reason: null });
  assert.equal(coated({ clearcoat: 0.5 }).supported, true);
  assert.equal(coated({ clearcoat: 1, layerMaps: { clearcoatTexture: {} } }).supported, true);
  const invalid = coated({ clearcoat: 1, layerMaps: { unknownCoatTexture: {} } });
  assert.equal(invalid.supported, false);
  assert.match(invalid.reason, /\(WebGPU limit\)$/);
});
