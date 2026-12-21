import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { INSTANCE_STRUCT_WGSL, createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { SHEEN_INSTANCE_OFFSET, SHEEN_WGSL, sheenLobeValues } from '../src/glaze-webgpu-sheen.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = material => ({ geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: identity, material });

test('a material without a sheen packs a black sheen colour, so the lit shader skips the lobe', () => {
  assert.deepEqual(sheenLobeValues({}), [0, 0, 0, 0]);
  assert.deepEqual(sheenLobeValues({ sheenColor: [0.5, 0.25, 1], sheenRoughness: 0.4 }), [0.5, 0.25, 1, 0.4]);
});

test('the sheen of each part rides in its own instance record, so parts of one batch can differ', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS * 2);
  packWebGpuInstance(target, 0, part({ sheenColor: [0.5, 0.25, 1], sheenRoughness: 0.4 }), false);
  packWebGpuInstance(target, 1, part({ roughness: 0.3 }), false);
  assert.deepEqual([...target.slice(SHEEN_INSTANCE_OFFSET, SHEEN_INSTANCE_OFFSET + 4)].map(value => Math.round(value * 100) / 100), [0.5, 0.25, 1, 0.4]);
  const second = WEBGPU_INSTANCE_FLOATS + SHEEN_INSTANCE_OFFSET;
  assert.deepEqual([...target.slice(second, second + 4)], [0, 0, 0, 0]);
});

test('changing only the sheen reports the record as changed, and the same sheen does not', () => {
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  assert.equal(packWebGpuInstance(target, 0, part({ sheenColor: [1, 1, 1] }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({ sheenColor: [1, 1, 1] }), false), false);
  assert.equal(packWebGpuInstance(target, 0, part({ sheenColor: [1, 1, 1], sheenRoughness: 0.5 }), false), true);
  assert.equal(packWebGpuInstance(target, 0, part({}), false), true);
  assert.equal(target[SHEEN_INSTANCE_OFFSET], 0);
});

test('the lit shader carries the sheen lobe and runs it after the lights and before the emission', () => {
  assert.match(INSTANCE_STRUCT_WGSL, /sheenLobe: vec4<f32>/);
  assert.match(createWebGpuObjectIdShader(), /sheenLobe: vec4<f32>/, 'the object id shader reads the same record layout');
  for (const hasBaseMap of [true, false]) {
    const shader = createWebGpuOpaqueShader({ hasBaseMap });
    const call = shader.indexOf('radiance = sheenLayer(radiance, normal, viewDirection, visibility, instance.sheenLobe.xyz, instance.sheenLobe.w)');
    assert.ok(call > shader.indexOf('let envTerm = environmentLighting('), 'the sheen covers the environment light');
    assert.ok(call < shader.indexOf('radiance += emission;'), 'the sheen does not cover the emission');
    assert.ok(call < shader.indexOf('let fogDirection'), 'fog covers the sheen');
    assert.match(shader, /if \(any\(instance\.sheenLobe\.xyz != vec3<f32>\(0\.0\)\)\)/, 'a black sheen skips the lobe, like USES_SHEEN');
  }
});

test('the sheen lobe takes the constants of the WebGL2 sheenLayer', () => {
  const glsl = readFileSync(new URL('../src/shaders.js', import.meta.url), 'utf8');
  const glslBody = glsl.slice(glsl.indexOf('vec3 sheenLayer('), glsl.indexOf('// Raw data for a render pass'));
  const constants = [
    'clamp(materialSheen.w, 0.07, 1.0)',
    '(2.0 + inverseAlpha) * pow(sine, inverseAlpha) / (2.0 * PI)',
    '1.0 / (4.0 * (normalLight + normalView - normalLight * normalView))',
    'pow(1.0 - normalView, 3.0)',
    '1.0 - 0.2 * max(materialSheen.r, max(materialSheen.g, materialSheen.b))',
    'vec3(0.16, 0.20, 0.22)',
    'vec3(0.19, 0.25, 0.30) * max(daylight, 0.08)',
  ];
  for (const constant of constants) {
    assert.ok(glslBody.includes(constant), `WebGL2 still has ${constant}`);
  }
  assert.match(SHEEN_WGSL, /clamp\(sheenRoughness, 0\.07, 1\.0\)/);
  assert.match(SHEEN_WGSL, /\(2\.0 \+ inverseAlpha\) \* pow\(sine, inverseAlpha\) \/ \(2\.0 \* PI\)/);
  assert.match(SHEEN_WGSL, /1\.0 \/ \(4\.0 \* \(normalLight \+ normalView - normalLight \* normalView\)\)/);
  assert.match(SHEEN_WGSL, /pow\(1\.0 - normalView, 3\.0\)/);
  assert.match(SHEEN_WGSL, /1\.0 - 0\.2 \* max\(sheenColor\.r, max\(sheenColor\.g, sheenColor\.b\)\)/);
  assert.match(SHEEN_WGSL, /vec3<f32>\(0\.16, 0\.20, 0\.22\)/);
  assert.match(SHEEN_WGSL, /vec3<f32>\(0\.19, 0\.25, 0\.30\) \* max\(daylight, 0\.08\)/);
});

test('the sheen rim reads the environment diffuse light when an environment is on, like WebGL2', () => {
  assert.match(SHEEN_WGSL, /frame\.hdrAndEnvironment\.y > 0\.5\) \{\s*ambientTerm = environmentDiffuse\(normal\);/);
  assert.match(SHEEN_WGSL, /\* frame\.ambientAndWorld\.x;\s*let shadowedBase/, 'the rim takes the ambient intensity');
});

test('sheen and its layerMaps draw on WebGPU, while invalid layerMaps are refused', () => {
  const sheened = material => supportsWebGpuGlazeScene([part({ color: [0.8, 0.2, 0.2], ...material })]);
  assert.deepEqual(sheened({ sheenColor: [1, 0.8, 0.9], sheenRoughness: 0.5 }), { supported: true, reasons: [], reason: null });
  assert.equal(sheened({ sheenColor: [1, 1, 1], layerMaps: { sheenColorTexture: {} } }).supported, true);
  const invalid = sheened({ sheenColor: [1, 1, 1], layerMaps: { unknownSheenTexture: {} } });
  assert.equal(invalid.supported, false);
  assert.match(invalid.reason, /\(WebGPU limit\)$/);
});
