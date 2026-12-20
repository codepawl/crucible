import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { CLIP_BLOCK_BYTES } from '../src/glaze-webgpu-clip-planes.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { WEBGPU_WETNESS_SHADER } from '../src/glaze-webgpu-wetness-wgsl.js';
import { geometryWithSurfaceMasks, normalizeMaterialWear } from '../src/material-wear.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const worn = normalizeMaterialWear({ mask: 'edge', dirt: { mask: 'dust', threshold: 0.4 } });
const clean = normalizeMaterialWear({ mask: 'edge', threshold: 0.7 });
const geometry = geometryWithSurfaceMasks({
  positions: Float32Array.from([-1, 0, 0, 0, 0, 1, 1, 0, 0]),
  normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0]),
  indices: Uint32Array.from([0, 1, 2]),
  vertexGroups: { edge: [1, 0, 0], dust: [0, 0, 1] },
}, worn, 'panel');
const matrix = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const part = wear => ({ name: 'panel', geometry, matrix, material: { color: [0.6, 0.5, 0.4], wear } });

test('wear requires both the material settings and a packed mask on each geometry level', () => {
  const supports = panel => supportsWebGpuGlazeScene([panel]).supported;
  const panel = part(worn);
  assert.ok(supports(panel));
  assert.ok(supports(part(clean)));
  for (const material of [{ tag: 'water' }, { transmission: 0.5 }]) {
    assert.equal(supports({ ...panel, material: { ...panel.material, ...material } }), false);
  }
  for (const invalid of [{}, { ...worn, dirt: {} }, { ...worn, softness: 0 }]) assert.equal(supports(part(invalid)), false);
  for (const fields of [{ surfaceMasks: undefined }, { surfaceMasks: [0] }, { skyVisibility: [1, 1, 1] }]) {
    assert.equal(supports({ ...panel, lods: [{ geometry: { ...geometry, ...fields }, error: 1 }] }), false);
  }
});

test('wear splits the masks before interpolation and computes the remaining coat before wetness and lighting', () => {
  assert.doesNotMatch(createWebGpuOpaqueShader(), /wearMetal|surfaceMask|wetNoise/);
  assert.match(createWebGpuOpaqueShader(), /roughness = clamp\(roughness \* metallicRoughnessSample.g/);
  for (const wetness of [null, WEBGPU_WETNESS_SHADER]) {
    const shader = createWebGpuOpaqueShader({ wear: true, vertexColors: true, wetness });
    assert.equal(shader.match(/fn wetNoise\(/g).length, 1);
    assert.match(shader, /@location\(9\) surfaceMask: f32/);
    assert.match(shader, /@location\(9\) vertexWear: vec2<f32>/);
    assert.match(shader, /maskBits - wearLevel \* 2048\.0\) \/ 2047\.0/);
    const steps = ['roughness = roughness * metallicRoughnessSample.g', 'let worn =', 'let dirty =', 'roughness = clamp(roughness, 0.075, 1.0)', 'let specularAntiAliasing', 'instance.coatLobe.x * coatKept'];
    if (wetness) steps.splice(5, 0, 'var wetCavity');
    let previous = -1;
    for (const step of steps) {
      const next = shader.indexOf(step);
      assert.ok(next > previous, step);
      previous = next;
    }
  }
});

test('wear batches share one mask upload and keep separate layer values when clip planes change', async () => {
  const previous = globalThis.navigator;
  const mock = createMockWebGpuEnvironment();
  resetSharedWebGpuDevice();
  installMockNavigator(mock);
  let renderer;
  try {
    const panels = [part(worn), part(clean), part(undefined)];
    renderer = await createWebGpuGlazeRenderer(mock.canvas, panels, { ground: false, clipPlanes: [] });
    assert.equal(renderer.batches.length, 3);
    const [first, second, plain] = renderer.batches;
    const pipeline = batch => renderer.ensureLitPipeline(batch, 'opaque').pipeline;
    assert.equal(pipeline(first), pipeline(second));
    assert.notEqual(pipeline(first), pipeline(plain));
    const writes = label => mock.created.writeBuffers.filter(write => write.label === label);
    const masks = writes('glaze-webgpu-wear');
    assert.equal(masks.length, 1);
    assert.deepEqual(new Float32Array(masks[0].bytes.buffer), geometry.surfaceMasks);
    const parameters = () => writes('glaze-webgpu-clip-and-wear');
    assert.equal(parameters().length, 2);
    const [dirty, bare] = parameters().map(write => new Float32Array(write.bytes.buffer, CLIP_BLOCK_BYTES));
    assert.deepEqual([...dirty.slice(8)], [0.3, 0.5, 0.25, 1, 0.4, 0.25, 0, 0].map(Math.fround));
    assert.deepEqual([...bare.slice(8)], [0.3, 0.7, 0.25, 0, 0.5, 0.25, 0, 0].map(Math.fround));
    renderer.clip.setPlanes([{ normal: [0, -1, 0], constant: 1 }]);
    renderer.clip.update(renderer.batches);
    assert.deepEqual(parameters().slice(2).map(write => write.byteLength), [CLIP_BLOCK_BYTES, CLIP_BLOCK_BYTES]);
    assert.throws(() => renderer.updateParts([part(clean), ...panels.slice(1)]), /Wear changes require a new renderer/);
  } finally {
    renderer?.dispose();
    Object.defineProperty(globalThis, 'navigator', { value: previous, configurable: true });
    resetSharedWebGpuDevice();
  }
});
