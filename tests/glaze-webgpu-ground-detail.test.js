import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { LIGHT_LINK_INSTANCE_OFFSET } from '../src/glaze-webgpu-light-links.js';
import { COAT_INSTANCE_OFFSET } from '../src/glaze-webgpu-surface-lobes.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { WEBGPU_WETNESS_SHADER } from '../src/glaze-webgpu-wetness-wgsl.js';
import { MOSS_INSTANCE_OFFSET, WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const matrix = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const geometry = {
  positions: Float32Array.from([-1, 0, 0, 0, 0, 1, 1, 0, 0]),
  normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0]),
  indices: Uint32Array.from([0, 1, 2]),
};
const part = material => ({ name: 'rock', geometry, matrix, material: { color: [0.6, 0.5, 0.4], ...material } });

test('terrain and moss use the WebGPU renderer only for compatible materials', () => {
  const supports = material => supportsWebGpuGlazeScene([part(material)]).supported;
  assert.ok(supports({ tag: 'terrain' }));
  assert.ok(supports({ moss: 0.5, mossColor: [0, 1, 0] }));
  assert.ok(supports({ tag: 'terrain', moss: 0 }));
  for (const moss of [-1, 2, Infinity, '1']) assert.equal(supports({ moss }), false);
  for (const mossColor of [[1], [0, NaN, 1], null]) assert.equal(supports({ moss: 1, mossColor }), false);
  for (const tag of ['terrain', 'water', 'floor']) assert.equal(supports({ tag, moss: 0.5 }), false);
  assert.equal(supports({ tag: 'unknown' }), false);
  for (const field of ['normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap']) {
    const result = supportsWebGpuGlazeScene([part({ tag: 'terrain', [field]: {} })]);
    assert.match(result.reasons.join(' '), /terrain accepts only a base map/);
  }
  for (const material of [{ tag: 'terrain' }, { moss: 0.2 }]) {
    const result = supportsWebGpuGlazeScene([part({ ...material, transmission: 0.5, roughness: 0 })]);
    assert.match(result.reasons.join(' '), /moss with transmission/);
  }
});

test('per-instance moss has its own block after the coat or light mask', () => {
  const output = new Float32Array(WEBGPU_INSTANCE_FLOATS * 2);
  const material = { clearcoat: 0.75, clearcoatRoughness: 0.25, lightMask: 5, moss: 0.5 };
  packWebGpuInstance(output, 0, part(material), false);
  const record = offset => [...output.slice(offset, offset + 4)];
  assert.deepEqual(record(COAT_INSTANCE_OFFSET).slice(0, 2), [0.75, 0.25]);
  assert.deepEqual(record(LIGHT_LINK_INSTANCE_OFFSET).slice(0, 2), [5, 0]);
  assert.deepEqual(record(MOSS_INSTANCE_OFFSET), [0.5, ...[0.05, 0.085, 0.02].map(Math.fround)]);
  assert.equal(packWebGpuInstance(output, 0, part(material), false), false);
  packWebGpuInstance(output, 1, part({ ...material, mossColor: [0, 1, 0] }), false);
  assert.deepEqual(record(WEBGPU_INSTANCE_FLOATS + MOSS_INSTANCE_OFFSET), [0.5, 0, 1, 0]);
  assert.equal(packWebGpuInstance(output, 0, part({ ...material, moss: 0 }), false), true);
  assert.deepEqual(record(MOSS_INSTANCE_OFFSET), [0, 0, 0, 0]);
});

test('the terrain shader takes derivatives before early returns and adds wetness after the ground detail', () => {
  assert.doesNotMatch(createWebGpuOpaqueShader({}), /terrainNoise|mossCover/);
  const shader = createWebGpuOpaqueShader({ groundDetail: true, wetness: WEBGPU_WETNESS_SHADER });
  const order = ['let terrainWidth', 'let mossFootprint', 'if (tag > 9.5', 'let ridgeWeight', 'var mossCover', 'var wetCavity', 'if (mossCover > 0.001)'];
  let index = -1;
  for (const marker of order) {
    const next = shader.indexOf(marker);
    assert.ok(next > index, marker);
    index = next;
  }
});

test('editing moss or terrain selects the right pipeline and reuses the plain shader', async () => {
  const previous = globalThis.navigator;
  const mock = createMockWebGpuEnvironment();
  resetSharedWebGpuDevice();
  installMockNavigator(mock);
  let renderer;
  try {
    renderer = await createWebGpuGlazeRenderer(mock.canvas, [part({})], { ground: false });
    const batch = renderer.batches[0];
    const pipeline = () => renderer.ensureLitPipeline(batch, 'opaque').pipeline;
    const plain = pipeline();
    renderer.updateParts([part({ tag: 'terrain' })]);
    const terrain = pipeline();
    assert.notEqual(terrain, plain);
    renderer.updateParts([part({ moss: 0.3 })]);
    assert.equal(pipeline(), terrain);
    renderer.updateParts([part({})]);
    assert.equal(pipeline(), plain);
  } finally {
    renderer?.dispose();
    Object.defineProperty(globalThis, 'navigator', { value: previous, configurable: true });
    resetSharedWebGpuDevice();
  }
});
