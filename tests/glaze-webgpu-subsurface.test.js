import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { ASSEMBLY_INSTANCE_OFFSET, MOSS_INSTANCE_OFFSET, WEBGPU_INSTANCE_BYTES, WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { INSTANCE_STRUCT_WGSL, createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { createCascadedShadows } from '../src/cascaded-shadows.js';
import { createGlazeRenderer } from '../src/glaze-webgpu-renderer.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';
import {
  SUBSURFACE_INSTANCE_FLOATS,
  SUBSURFACE_INSTANCE_OFFSET,
  SUBSURFACE_WGSL,
  subsurfaceLobeValues,
  webGpuSubsurfaceOptionRefusals,
} from '../src/glaze-webgpu-subsurface.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = material => ({ geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: identity, material });
const skin = { weight: 1, radius: [1, 0.2, 0.1], scale: 0.05 };
const rounded = values => [...values].map(value => Math.round(value * 1000) / 1000);

test('the subsurface block packs the numbers WebGL2 binds: weight, mean free path in metres, then the colour or -1', () => {
  assert.deepEqual(subsurfaceLobeValues({}), [0, 0, 0, 0, -1, -1, -1, 0]);
  assert.deepEqual(subsurfaceLobeValues({ subsurface: { weight: 0, radius: [2, 2, 2] } }), [0, 0, 0, 0, -1, -1, -1, 0], 'weight 0 draws nothing');
  assert.deepEqual(rounded(subsurfaceLobeValues({ subsurface: skin })), [1, 0.05, 0.01, 0.005, -1, -1, -1, 0]);
  assert.deepEqual(rounded(subsurfaceLobeValues({ subsurface: { weight: 0.5, color: [0.9, 0.6, 0.4] } })), [0.5, 0.05, 0.01, 0.005, 0.9, 0.6, 0.4, 0], 'the defaults of subsurface-limits.js');
});

test('each part carries its subsurface in its own instance record, after the sheen and the light linking slot', () => {
  assert.equal(SUBSURFACE_INSTANCE_OFFSET, 56, 'floats 52 to 55 belong to light linking');
  assert.equal(MOSS_INSTANCE_OFFSET, SUBSURFACE_INSTANCE_OFFSET + SUBSURFACE_INSTANCE_FLOATS);
  assert.equal(ASSEMBLY_INSTANCE_OFFSET, MOSS_INSTANCE_OFFSET + 4);
  assert.equal(WEBGPU_INSTANCE_FLOATS, ASSEMBLY_INSTANCE_OFFSET + 8);
  assert.equal(WEBGPU_INSTANCE_BYTES, 304);
  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS * 2);
  packWebGpuInstance(target, 0, part({ subsurface: { ...skin, color: [0.8, 0.4, 0.3] } }), false);
  packWebGpuInstance(target, 1, part({ roughness: 0.3 }), false);
  assert.deepEqual(rounded(target.slice(SUBSURFACE_INSTANCE_OFFSET, MOSS_INSTANCE_OFFSET)), [1, 0.05, 0.01, 0.005, 0.8, 0.4, 0.3, 0]);
  assert.deepEqual([...target.slice(WEBGPU_INSTANCE_FLOATS + SUBSURFACE_INSTANCE_OFFSET, WEBGPU_INSTANCE_FLOATS + MOSS_INSTANCE_OFFSET)], [0, 0, 0, 0, -1, -1, -1, 0]);
  assert.equal(packWebGpuInstance(target, 1, part({ roughness: 0.3 }), false), false, 'the same record reports no change');
  assert.equal(packWebGpuInstance(target, 1, part({ roughness: 0.3, subsurface: skin }), false), true);
});

test('the lit shader runs the subsurface after the ambient light and before the sheen, coat and emission', () => {
  assert.match(INSTANCE_STRUCT_WGSL, /sheenLobe: vec4<f32>,\s*lightLinkingSlot: vec4<f32>,\s*subsurfaceLobe: vec4<f32>,\s*subsurfaceColor: vec4<f32>,\s*moss: vec4<f32>,\s*assemblyOffset: vec4<f32>,\s*assemblyDetailOffset: vec4<f32>,\s*\};/, 'the struct keeps floats 52 to 55 for light linking, so the subsurface reads floats 56 to 63');
  assert.match(createWebGpuObjectIdShader(), /subsurfaceColor: vec4<f32>,\s*moss: vec4<f32>/, 'the object id shader reads the same record layout');
  for (const hasBaseMap of [true, false]) {
    const shader = createWebGpuOpaqueShader({ hasBaseMap });
    const call = shader.indexOf('radiance = max(radiance + (1.0 - metallic) * subsurfaceLight(');
    assert.ok(call > shader.indexOf('let envTerm = environmentLighting('), 'WebGL2 runs its worldLight hook after the environment light');
    assert.ok(call < shader.indexOf('radiance = sheenLayer('), 'the sheen covers the subsurface');
    assert.ok(call < shader.indexOf('radiance += emission;'));
    assert.match(shader, /if \(instance\.subsurfaceLobe\.x > 0\.0\)/, 'weight 0 skips it, like materialSubsurface.x > 0.0');
  }
});

test('the subsurface light takes the constants and the thickness fetches of the WebGL2 shader', () => {
  const glsl = readFileSync(new URL('../src/subsurface-shader.js', import.meta.url), 'utf8');
  for (const constant of ["const REFERENCE_LENGTH = '0.1'", "const BACK_TRANSLUCENCY = '1.0'", 'abs(lightProjection[2][2]) * 0.5', 'exp(-thickness / max(mean, vec3(0.0001)))']) {
    assert.ok(glsl.includes(constant), `WebGL2 still has ${constant}`);
  }
  for (const [offset, share] of [['0.25 * unit', '0.25'], ['0.5 * unit', '0.25'], ['unit', '0.5'], ['4.0 * unit', '2.0']]) {
    assert.ok(glsl.includes(`depth - ${offset}))) * ${share}`), `WebGL2 fetches at ${offset}`);
    assert.ok(SUBSURFACE_WGSL.includes(`depth - ${offset})) * ${share}`), `WebGPU fetches at ${offset}`);
  }
  assert.ok(SUBSURFACE_WGSL.includes('thickness += 1.0 - textureSampleCompareLevel(shadowMap, shadowSampler, projectedUv, depth - 2.0 * unit);'));
  assert.match(SUBSURFACE_WGSL, /let wrap = mean \/ \(mean \+ 0\.1\);/);
  assert.match(SUBSURFACE_WGSL, /\+ max\(-facing, 0\.0\);/);
  assert.match(SUBSURFACE_WGSL, /exp\(-thickness \/ max\(mean, vec3<f32>\(0\.0001\)\)\)/);
  assert.match(SUBSURFACE_WGSL, /let gained = tint \* reach \* spread - baseColor \* visibility \* max\(facing, 0\.0\);/);
  assert.match(SUBSURFACE_WGSL, /return lobe\.x \* gained \* frame\.keyColorAndFill\.xyz \/ PI;/);
  assert.match(SUBSURFACE_WGSL, /abs\(frame\.lightProjection\[2\]\[2\]\) \* 0\.5/);
});

test('subsurface draws on WebGPU including alongside shadow cascades (#4350)', () => {
  assert.deepEqual(supportsWebGpuGlazeScene([part({ color: [0.8, 0.5, 0.4], subsurface: skin })]), { supported: true, reasons: [], reason: null });
  const cascaded = supportsWebGpuGlazeScene([part({ subsurface: skin })], { shadowCascades: {} });
  assert.deepEqual(cascaded, { supported: true, reasons: [], reason: null });
  assert.deepEqual(webGpuSubsurfaceOptionRefusals([part({ subsurface: { weight: 0 } })], { shadowCascades: {} }), []);
  assert.deepEqual(webGpuSubsurfaceOptionRefusals([part({ subsurface: skin })], { shadowCascades: {} }), []);
});

test('subsurface with shadowCascades keeps the full single sun shadow map on WebGPU (#4350)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const cascades = createCascadedShadows({ count: 3 });
    const renderer = await createGlazeRenderer(mock.canvas, [{ ...part({ color: [0.8, 0.5, 0.4], subsurface: skin }), castShadow: true }], {
      ground: false,
      shadowCascades: cascades,
    });
    assert.equal(renderer.hasSubsurface, true);
    assert.ok(renderer.shadowMapSize > 1, `expected full sun shadow map, got ${renderer.shadowMapSize}`);
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45 });
    assert.ok(renderer.shadowMapSize > 1);
    renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});
