import assert from 'node:assert/strict';
import test from 'node:test';
import { composition } from '../site/waterfall/pond-camera.mjs';
import { allocateReplay } from '../site/waterfall/pond-replay.mjs';

test('the film reaches the frog and the pond and frog presets stay still', () => {
  for (const aspect of [0.8, 2]) {
    const start = composition('film', 0, aspect);
    const end = composition('film', 8, aspect);
    assert.ok(end.eye[1] < start.eye[1]);
    assert.ok(end.aim[1] < 0.15);
    assert.deepEqual(end, composition('frog', 0, aspect));
    for (const view of ['pond', 'frog']) {
      assert.deepEqual(composition(view, 0, aspect), composition(view, 6, aspect));
    }
  }
});

test('each replay length preserves every frame address and releases storage after cancellation or failure', async t => {
  const previous = globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2 };
  t.after(() => {
    if (previous) globalThis.GPUTextureUsage = previous;
    else delete globalThis.GPUTextureUsage;
  });
  const allocated = new Set();
  const slots = new Set();
  const screen = {};
  const encoder = {
    copyTextureToTexture(source, target) {
      const saved = source.texture === screen ? target : source;
      const key = saved.texture.id * 16 + saved.origin[2];
      if (source.texture === screen) slots.add(key);
      else assert.equal(slots.delete(key), true);
    },
    finish() {},
  };
  let frames = 240;
  const device = {
    limits: { maxTextureArrayLayers: 256 },
    queue: { submit() {} },
    pushErrorScope() {},
    async popErrorScope() { return null; },
    createCommandEncoder() { return encoder; },
    createTexture({ size }) {
      assert.deepEqual(size, [640, 800, Math.min(16, frames - allocated.size * 16)]);
      const texture = { id: allocated.size, destroy() { allocated.delete(this); } };
      allocated.add(texture);
      return texture;
    },
  };
  const create = () => allocateReplay(device, 'rgba8unorm', [640, 800], frames);
  const context = { getCurrentTexture: () => screen };
  for (const seconds of [2, 4, 8]) {
    frames = seconds * 30;
    const replay = await create();
    assert.equal(allocated.size, Math.ceil(frames / 16));
    for (let i = 0; i < frames; i++) replay.save(encoder, screen, i);
    assert.equal(slots.size, frames);
    for (let i = frames - 1; i >= 0; i--) replay.show(context, i);
    assert.equal(slots.size, 0);
    replay.release();
    assert.equal(allocated.size, 0);
  }
  device.popErrorScope = async () => new Error('Not enough memory');
  await assert.rejects(create(), /storage unavailable/);
  assert.equal(allocated.size, 0);
});
