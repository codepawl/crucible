import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebGpuWaveField } from '../src/glaze-webgpu-wave-field.js';

test('check grid bounds and impact coordinates before allocating GPU resources', () => {
  const hit = { u: .3, v: .5, radius: 2 };
  for (const options of [
    { foamDrift: [1.1] }, { foamDrift: [] }, { layers: 2, foamDrift: [.2] }, { size: 15 }, { layers: 5 }, { impacts: Array(33).fill(hit) },
    ...[{ u: NaN }, { v: -1 }, { radius: 0 }, { aspect: 9 }, { layer: 1 }].map(change => ({ impacts: [{ ...hit, ...change }] })),
  ]) assert.throws(() => createWebGpuWaveField(null, options), RangeError);
});

test('wave dispatch alternates buffers, clears both on rewind and frees resources', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8 };
  const calls = [], cleared = [], freed = [];
  const pass = {
    setPipeline() {}, setBindGroup() {}, end() {},
    dispatchWorkgroups(...args) { calls.push(args); },
  };
  const device = {
    queue: { submit() {}, writeBuffer() {} },
    createBuffer: options => ({ ...options, destroy() { freed.push(this); } }),
    createShaderModule() {}, createBindGroup() {},
    createComputePipeline: () => ({ getBindGroupLayout() {} }),
    createCommandEncoder: () => ({
      beginComputePass: () => pass, clearBuffer: buffer => cleared.push(buffer), finish() {},
    }),
  };
  const field = createWebGpuWaveField(device, { size: 17, layers: 2, foamDrift: [.3, .7], impacts: [{ aspect: 3, u: .1, v: .2, radius: 3 }] });
  const initial = field.current;
  assert.equal(initial.size, 17 * 17 * 2 * 16);
  assert.throws(() => field.advance(-1), RangeError);
  const second = field.advance();
  assert.notEqual(second, initial);
  assert.equal(field.advance(), initial);
  assert.deepEqual(calls, [[3, 3, 2], [3, 3, 2]]);
  field.reset();
  assert.equal(field.step, 0);
  assert.deepEqual(cleared, [initial, second]);
  field.dispose();
  assert.equal(new Set(freed).size, 4);
});
