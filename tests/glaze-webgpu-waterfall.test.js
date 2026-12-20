import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebGpuWaterfall } from '../src/glaze-webgpu-waterfall.js';

const jets = [
  { lip: [0, 1, 0], hit: [0, .5, .2], width: .03 },
  { lip: [0, .5, .2], hit: [0, 0, .4], width: .05 },
];

test('validate the entire waterfall before allocating buffers', () => {
  for (const options of [
    { jets: [], flowRate: 1 }, { jets, flowRate: 0 },
    { jets: [jets[0], { ...jets[1], lip: [0, .4, .2] }], flowRate: .001 },
  ]) assert.throws(() => createWebGpuWaterfall(null, options), RangeError);
});

test('dispatch particle trajectories before reconstructing the indexed surface', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32 };
  const calls = [], freed = new Set();
  const pass = {
    setPipeline(pipeline) { calls.push(pipeline.entryPoint); },
    dispatchWorkgroups(...groups) { calls.push(groups); },
    setBindGroup() {}, end() {}, setVertexBuffer() {}, setIndexBuffer() {},
    drawIndexed(count) { calls.push(count); },
  };
  const device = {
    queue: { submit() {}, writeBuffer() {} },
    createBuffer: options => ({ ...options, destroy() { freed.add(this); } }),
    createShaderModule() {}, createBindGroup() {},
    createComputePipeline: ({ compute }) => ({ ...compute, getBindGroupLayout() {} }),
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish() {} }),
  };
  const falls = createWebGpuWaterfall(device, { jets, flowRate: .0012 });
  assert.equal(falls.flow.tiers[0].outgoing, falls.flow.tiers[1].incoming);
  assert.equal(falls.vertices.size, 2 * 25 * 137 * 64);
  assert.equal(falls.indices.size, 2 * 24 * 136 * 6 * 4);
  assert.throws(() => falls.seek(NaN), RangeError);
  falls.seek(.3);
  falls.draw(pass);
  assert.deepEqual(calls, ['emit', [4, 18, 2], 'reconstruct', [4, 18, 2], falls.indexCount]);
  falls.dispose();
  assert.equal(freed.size, 5);
});
