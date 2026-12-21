import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { AREA_LIGHT_FLOATS, writeLocalLights } from '../src/glaze-webgpu-area-lights.js';
import { FRAME_UNIFORM_FLOATS, FRAME_UNIFORM_OFFSETS, createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { createLightingState, updateLightingState } from '../src/lighting.js';
import { PROFILE_SAMPLE_COUNT, profileSamples } from '../src/light-profile.js';
import { MAX_AREA_LIGHTS, MAX_SPOT_LIGHTS } from '../src/light-limits.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const box = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};
const part = { name: 'card', geometry: box, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]), material: { color: [0.8, 0.4, 0.2], roughness: 0.4 } };
const panel = { position: [0, 3, 0], direction: [0, -1, 0], up: [0, 0, 1], width: 2, height: 1, color: [1, 0.5, 0.25], intensity: 3 };
const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };

async function withMockRenderer(callback) {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    await callback(mock);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
}

test('the lit shader loops over the area lights with the WebGL2 representative point math (#4362)', () => {
  const shader = createWebGpuOpaqueShader({});
  assert.match(shader, /areaPositions: array<vec4<f32>, 7>/);
  assert.match(shader, /min\(frame\.lightCounts\.z, 7u\)/);
  assert.match(shader, /clamp\(dot\(fromCenter, widthAxis\), -halfSize\.x, halfSize\.x\)/);
  assert.match(shader, /let area = 4\.0 \* halfSize\.x \* halfSize\.y;/);
  assert.match(shader, /emission \/ \(distanceSquared \+ area \/ PI\)/);
  assert.ok(shader.indexOf('areaCount') > shader.indexOf('spotCount'));
});

test('the frame uniform block holds the four area lists after the environment block (#4362)', () => {
  const listFloats = MAX_AREA_LIGHTS * 4;
  assert.equal(AREA_LIGHT_FLOATS, listFloats * 4);
  assert.equal(FRAME_UNIFORM_OFFSETS.areaColors - FRAME_UNIFORM_OFFSETS.areaPositions, listFloats);
  assert.equal(FRAME_UNIFORM_OFFSETS.areaNormals - FRAME_UNIFORM_OFFSETS.areaColors, listFloats);
  assert.equal(FRAME_UNIFORM_OFFSETS.areaTangents - FRAME_UNIFORM_OFFSETS.areaNormals, listFloats);
  assert.equal(FRAME_UNIFORM_OFFSETS.areaPositions, FRAME_UNIFORM_OFFSETS.sunDiscRadiance + 4);
  assert.equal(FRAME_UNIFORM_OFFSETS.areaTangents + listFloats, FRAME_UNIFORM_OFFSETS.profiles);
  assert.equal(FRAME_UNIFORM_OFFSETS.profiles + (MAX_SPOT_LIGHTS + MAX_AREA_LIGHTS) * PROFILE_SAMPLE_COUNT, FRAME_UNIFORM_OFFSETS.armorColorAndInspection);
  assert.equal(FRAME_UNIFORM_OFFSETS.explosionCenter + 4, FRAME_UNIFORM_OFFSETS.windAndLoop);
  assert.equal(FRAME_UNIFORM_OFFSETS.windAndLoop + 4, FRAME_UNIFORM_FLOATS);
});

test('writeLocalLights copies the area lists and the counts the shader reads (#4362)', () => {
  const lighting = updateLightingState(createLightingState(), { areaLights: [panel, { ...panel, position: [1, 3, 0], portal: true }] });
  const floats = new Float32Array(FRAME_UNIFORM_FLOATS);
  const uints = new Uint32Array(floats.buffer);
  writeLocalLights(floats, uints, FRAME_UNIFORM_OFFSETS, lighting, true);
  assert.deepEqual(Array.from(uints.slice(FRAME_UNIFORM_OFFSETS.lightCounts, FRAME_UNIFORM_OFFSETS.lightCounts + 4)), [0, 0, 2, 1]);
  const read = (name, light) => Array.from(floats.slice(FRAME_UNIFORM_OFFSETS[name] + light * 4, FRAME_UNIFORM_OFFSETS[name] + light * 4 + 4));
  assert.deepEqual(read('areaPositions', 0).slice(0, 3), [0, 3, 0]);
  assert.deepEqual(read('areaColors', 0), [1, 0.5, 0.25, 3]);
  assert.deepEqual(read('areaNormals', 0), [0, -1, 0, 2]);
  assert.equal(read('areaTangents', 0)[3], 1);
  // A portal marks a window and emits nothing, so its intensity is zero.
  assert.equal(read('areaColors', 1)[3], 0);
  // The unused slots stay zero.
  assert.deepEqual(read('areaColors', 2), [0, 0, 0, 0]);
});

test('the support check draws plain and shadowed area lights and keeps invalid IES profiles on WebGL2 (#4362)', () => {
  assert.deepEqual(supportsWebGpuGlazeScene([part], { environment: { areaLights: [panel] } }).reasons, []);
  assert.deepEqual(supportsWebGpuGlazeScene([part], { environment: { areaLights: [{ ...panel, castShadow: true }] } }).reasons, []);
  assert.deepEqual(supportsWebGpuGlazeScene([part], { environment: { areaLights: [] } }).reasons, []);
  const verdict = supportsWebGpuGlazeScene([part], { environment: { areaLights: [{ ...panel, ies: 'profile.ies' }] } });
  assert.equal(verdict.supported, false);
  assert.match(verdict.reasons[0], /area lights with an invalid ies profile.*\(WebGPU limit\)$/);
});

test('WebGPUGlazeRenderer uploads the area lights of the frame environment (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part], { ground: false, environment: { areaLights: [panel] } });
    renderer.render(frame);
    const lighting = renderer.lighting;
    assert.equal(lighting.areaCount, 1);
    const floats = renderer.frameUniformFloats;
    assert.equal(floats[FRAME_UNIFORM_OFFSETS.areaColors + 3], 3);
    assert.equal(new Uint32Array(floats.buffer)[FRAME_UNIFORM_OFFSETS.lightCounts + 2], 1);
    renderer.dispose();
  });
});

test('spot and area profiles use fixed rows and switching a profile off clears its gain (#4362)', async () => {
  const ies = { angles: [0, 12, 32, 75], candela: [0, 5, 1, 0] };
  const spot = { position: [0, 2, 0], direction: [0, -1, 0], color: [1, 1, 1], angle: 0.5, intensity: 5, ies };
  const environment = { spotLights: [spot], areaLights: [{ ...panel, ies: 'batwing' }, panel] };
  assert.equal(supportsWebGpuGlazeScene([part], { environment }).supported, true);
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part], { ground: false, environment });
    renderer.render(frame);
    const row = index => {
      const start = FRAME_UNIFORM_OFFSETS.profiles + index * PROFILE_SAMPLE_COUNT;
      return renderer.frameUniformFloats.slice(start, start + PROFILE_SAMPLE_COUNT);
    };
    assert.deepEqual(row(0), profileSamples(ies));
    assert.equal(row(0)[0], 0);
    assert.deepEqual(row(MAX_SPOT_LIGHTS), profileSamples('batwing'));
    assert.equal(row(MAX_SPOT_LIGHTS + 1)[0], -1);
    renderer.render({ ...frame, environment: { ...environment, spotLights: [{ ...spot, ies: undefined }], areaLights: [panel] } });
    assert.equal(row(0)[0], -1);
    assert.equal(row(MAX_SPOT_LIGHTS)[0], -1);
    renderer.dispose();
  });
});
