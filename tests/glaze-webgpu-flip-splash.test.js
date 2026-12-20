import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuFlipSplash } from '../src/glaze-webgpu.js';

const volume = { frequency: 96, particles: { size: 65 * 32 } };
const options = { volume, origin: [-1, -1], width: 2, level: .1 };

test('reject invalid pool bounds, marker layout and spray settings', () => {
  for (const invalid of [
    { origin: [1] }, { width: 0 }, { level: NaN }, { size: 7 }, { threshold: -1 },
    { fraction: 1.1 }, { volume: { ...volume, particles: { size: 33 } } },
  ]) assert.throws(() => createWebGpuFlipSplash(null, { ...options, ...invalid }), RangeError);
});

test('record impacts before wave propagation and clear the history on rewind', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8, VERTEX: 16, INDIRECT: 32 };
  const freed = new Set(), cleared = [], stages = [];
  const writes = [];
  const device = {
    queue: { writeBuffer(buffer, offset, values) { writes.push(values[0]); } },
    createShaderModule() {},
    createComputePipeline: ({ compute }) => ({ ...compute, getBindGroupLayout() {} }),
    createBuffer: descriptor => ({ ...descriptor, destroy() { freed.add(this); } }),
    createBindGroup() {},
  };
  const splash = createWebGpuFlipSplash(device, options);
  const pass = {
    setPipeline(pipeline) { stages.push(pipeline.entryPoint); },
    setBindGroup() {}, end() {}, dispatchWorkgroups() {},
    setVertexBuffer(slot, buffer) { assert.equal(buffer, splash.visible); },
    drawIndirect(buffer) { assert.equal(buffer, splash.indirect); },
  };
  const encoder = {
    clearBuffer(buffer, offset) { cleared.push([buffer, offset]); },
    beginComputePass: () => pass,
    copyBufferToBuffer(source) { assert.equal(source, splash.waves); },
  };
  writes.length = 0;
  assert.equal(splash.ripple(3, 0, 1), false);
  assert.equal(splash.ripple(0, 0, 1), true);
  splash.ripple(0, 0, .5);
  splash.update(encoder);
  assert.equal(writes.length, 9);
  assert.equal(writes[4], 1536);
  splash.ripple(0, 0, 1);
  splash.draw(pass);
  assert.deepEqual(stages, ['spray', 'propagate']);
  assert.deepEqual(cleared[0], [splash.indirect, 4]);
  splash.reset(encoder);
  assert.equal(cleared.length, 7);
  assert.equal(cleared[5][0], splash.waves);
  writes.length = 0;
  splash.update(encoder);
  assert.equal(writes.length, 0);
  splash.dispose();
  assert.equal(freed.size, 8);
});
