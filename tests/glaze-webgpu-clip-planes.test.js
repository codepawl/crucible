import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CLIP_PLANES, packClipPlanes } from '../src/clip-plane-pack.js';
import { CLIP_BLOCK_BYTES, CLIP_COUNT_OFFSET, WebGpuClipPlanes, clipPlanesWanted } from '../src/glaze-webgpu-clip-planes.js';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { createWebGpuOpaqueShader, createWebGpuShadowShader, createWebGpuTintShadowShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const box = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};
const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]);
const part = (name, extra = {}) => ({ name, geometry: box, matrix: identity(), material: { color: [0.8, 0.4, 0.2], roughness: 0.4 }, ...extra });
const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };
const CLIP_LABEL = 'glaze-webgpu-clip-planes';

function clipWrites(mock, from = 0) {
  return mock.created.writeBuffers.slice(from).filter(write => write.label === CLIP_LABEL);
}

function readBlock(write) {
  const floats = new Float32Array(write.bytes.buffer, write.bytes.byteOffset, write.bytes.byteLength / 4);
  const count = new Uint32Array(write.bytes.buffer, write.bytes.byteOffset + CLIP_COUNT_OFFSET * 4, 1)[0];
  return { planes: Array.from(floats.slice(0, count * 4)), count };
}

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

test('every shader that draws a clipped part tests the planes, and a renderer without planes carries none (#4362)', () => {
  for (const [name, make] of [
    ['shadow caster', clip => createWebGpuShadowShader({ clip })],
    ['masked shadow caster', clip => createWebGpuShadowShader({ alphaMask: true, clip })],
    ['deformed shadow caster', clip => createWebGpuShadowShader({ deformed: true, clip })],
    ['tint shadow', clip => createWebGpuTintShadowShader({ clip })],
    ['lit', clip => createWebGpuOpaqueShader({ clip })],
    ['object id', clip => createWebGpuObjectIdShader({ clip })],
  ]) {
    const cut = make(true);
    assert.match(cut, /fn discardClipped/, name);
    assert.match(cut, /@group\(1\) @binding\(2\) var<uniform> clip: ClipBlock/, name);
    assert.match(cut, /discardClipped\(input\.worldPosition\)/, name);
    assert.doesNotMatch(make(false), /discardClipped|ClipBlock/, name);
  }
  // The opaque shadow caster has no fragment stage without planes, and gains one that only discards with them.
  assert.doesNotMatch(createWebGpuShadowShader({ clip: false }), /@fragment/);
  assert.match(createWebGpuShadowShader({ clip: true }), /fn fragmentClipMain/);
});

test('a plane keeps a point when dot(normal, point) + constant is 0 or more, as on WebGL2 (#4362)', () => {
  const shader = createWebGpuOpaqueShader({ clip: true });
  assert.match(shader, /dot\(clip\.planes\[index\]\.xyz, position\) \+ clip\.planes\[index\]\.w < 0\.0/);
  const packed = new Float32Array(MAX_CLIP_PLANES * 4);
  assert.equal(packClipPlanes([{ normal: [0, 2, 0], constant: -1 }], packed, 'clipPlanes'), 1);
  assert.deepEqual(Array.from(packed.slice(0, 4)), [0, 1, 0, -0.5]);
  assert.throws(() => packClipPlanes(Array.from({ length: MAX_CLIP_PLANES + 1 }, () => ({ normal: [0, 1, 0], constant: 0 })), packed, 'clipPlanes'), /clipPlanes/);
});

test('clipPlanesWanted is true for a renderer option or a part with planes, even an empty list (#4362)', () => {
  assert.equal(clipPlanesWanted({}, [part('a')]), false);
  assert.equal(clipPlanesWanted({ clipPlanes: null }, [part('a')]), false);
  assert.equal(clipPlanesWanted({ clipPlanes: [] }, [part('a')]), true);
  assert.equal(clipPlanesWanted({}, [part('a'), part('b', { clipPlanes: [] })]), true);
});

test('the WebGPU support check draws clip planes on the renderer and on a part (#4362)', () => {
  const planes = [{ normal: [0, 1, 0], constant: 0 }];
  assert.equal(supportsWebGpuGlazeScene([part('a')], { clipPlanes: planes }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([part('a', { clipPlanes: planes })], {}).supported, true);
});

test('WebGPUGlazeRenderer cuts every batch by the renderer planes and draws the shadows again when a plane moves (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const parts = [part('left'), part('right', { matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0.5, 0, 1]) })];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, clipPlanes: [{ normal: [0, -1, 0], constant: 1 }] });
    // The plane code is in the lit shader, the caster shader and its pipeline gets the fragment stage that tests it.
    assert.match(mock.created.pipelines.find(pipeline => pipeline.label === 'glaze-webgpu-shadow-pipeline').fragment.entryPoint, /fragmentClipMain/);
    const before = mock.created.writeBuffers.length;
    renderer.render(frame);
    const first = clipWrites(mock, before);
    assert.equal(first.length, 1, 'both parts share one batch and one block');
    assert.equal(first[0].byteLength, CLIP_BLOCK_BYTES);
    assert.deepEqual(readBlock(first[0]), { planes: [0, -1, 0, 1], count: 1 });
    const litPipeline = mock.created.pipelines.find(pipeline => pipeline.label?.startsWith('glaze-webgpu-lit-'));
    assert.match(litPipeline.fragment.module.code, /discardClipped\(input\.worldPosition\)/);

    // A still plane writes nothing and leaves the shadow maps alone.
    const still = mock.created.renderPasses.length;
    const stillWrites = mock.created.writeBuffers.length;
    renderer.render(frame);
    assert.equal(clipWrites(mock, stillWrites).length, 0);
    assert.ok(mock.created.renderPasses.slice(still).every(pass => !/shadow/.test(pass.label)));

    // A moved plane is written again and the casters are drawn into the shadow map again.
    renderer.setClipPlanes([{ normal: [0, -1, 0], constant: 0.25 }, { normal: [1, 0, 0], constant: 0 }]);
    const moved = mock.created.renderPasses.length;
    const movedWrites = mock.created.writeBuffers.length;
    renderer.render(frame);
    assert.deepEqual(readBlock(clipWrites(mock, movedWrites)[0]), { planes: [0, -1, 0, 0.25, 1, 0, 0, 0], count: 2 });
    assert.ok(mock.created.renderPasses.slice(moved).some(pass => pass.label === 'glaze-webgpu-shadow-pass' && pass.indexedDraws > 0));

    // A bad plane throws before it changes anything.
    assert.throws(() => renderer.setClipPlanes([{ normal: [0, 0, 0], constant: 0 }]), /clipPlanes/);
    const unchanged = mock.created.writeBuffers.length;
    renderer.render(frame);
    assert.equal(clipWrites(mock, unchanged).length, 0);

    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  });
});

test('a part with planes of its own ignores the renderer planes, and an empty list exempts a part (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const own = [{ normal: [1, 0, 0], constant: 0.5 }];
    const exempt = [];
    const parts = [part('plain'), part('cut', { clipPlanes: own }), part('whole', { clipPlanes: exempt })];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, clipPlanes: [{ normal: [0, 1, 0], constant: 0 }] });
    assert.equal(renderer.batches.length, 3, 'a plane array of its own makes a batch');
    const before = mock.created.writeBuffers.length;
    renderer.render(frame);
    assert.deepEqual(clipWrites(mock, before).map(readBlock), [
      { planes: [0, 1, 0, 0], count: 1 },
      { planes: [1, 0, 0, 0.5], count: 1 },
      { planes: [], count: 0 },
    ]);

    // Editing the planes in place moves the cut; giving the part another array needs a new renderer.
    own[0].constant = 1.5;
    const edited = mock.created.writeBuffers.length;
    renderer.render(frame);
    assert.deepEqual(readBlock(clipWrites(mock, edited)[0]), { planes: [1, 0, 0, 1.5], count: 1 });
    assert.throws(() => renderer.updateParts(parts.map(item => (item.name === 'cut' ? { ...item, clipPlanes: [...own] } : item))), /Giving a part another clipPlanes array requires a new renderer: cut/);
    renderer.dispose();
  });
});

test('a renderer without clip planes binds one block of zeros and refuses setClipPlanes (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part('a'), part('b', { matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]) })], { ground: false });
    assert.throws(() => renderer.setClipPlanes([]), /This renderer has no clip plane code\. Fix: pass clipPlanes: \[\] in the renderer options/);
    renderer.render(frame);
    assert.equal(clipWrites(mock).length, 0);
    assert.equal(mock.created.buffers.filter(buffer => buffer.label === 'glaze-webgpu-no-clip-planes').length, 1);
    assert.ok(mock.created.pipelines.every(pipeline => !/discardClipped/.test(pipeline.fragment?.module?.code ?? '')));
    assert.equal(mock.created.pipelines.find(pipeline => pipeline.label === 'glaze-webgpu-shadow-pipeline').fragment, undefined);
    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  });
});

test('WebGpuClipPlanes reports a changed caster only for batches that cast a shadow (#4362)', async () => {
  const mock = createMockWebGpuEnvironment();
  const clip = new WebGpuClipPlanes(mock.device, { clipPlanes: [] }, []);
  const caster = { parts: [{ name: 'caster' }], clipBuffer: clip.createBatchBuffer(), castShadow: true };
  const floor = { parts: [{ name: 'floor' }], clipBuffer: clip.createBatchBuffer(), castShadow: true, floor: true };
  const receiver = { parts: [{ name: 'receiver' }], clipBuffer: clip.createBatchBuffer(), castShadow: false };
  const batches = [caster, floor, receiver];
  assert.equal(clip.update(batches), true, 'the first write counts as a change');
  assert.equal(clip.update(batches), false);
  clip.setPlanes([{ normal: [0, 1, 0], constant: 0 }]);
  assert.equal(clip.update([floor, receiver]), false, 'the floor and a receiver cast no shadow');
  assert.equal(clip.update(batches), true);
  clip.dispose();
  assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
});
