import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuLiquidVolume } from '../src/glaze-webgpu-liquid-volume.js';

const settings = { size: [4, 4, 4], origin: [0, 0, 0], cellSize: .01, domain: new Float32Array(256) };

test('validate the 3D domain and fixed pressure step before allocating buffers', () => {
  for (const invalid of [
    { size: [3, 4, 4] }, { origin: [0, NaN, 0] }, { iterations: 13 }, { frequency: 0 },
    { cellSize: 0 }, { domain: new Float32Array(4) }, { domain: settings.domain.with(3, 5) },
    { domain: settings.domain.with(3, 2).with(0, Infinity) },
  ]) assert.throws(() => createWebGpuLiquidVolume(null, { ...settings, ...invalid }), RangeError);
});

test('project after moving liquid and transfer the corrected velocity to the surface', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8 };
  const stages = [], freed = new Set(), cleared = [];
  const device = {
    queue: { writeBuffer() {}, submit() {} },
    createShaderModule() {}, createBindGroup() {},
    createComputePipeline: ({ compute }) => ({ ...compute, getBindGroupLayout() {} }),
    createBuffer: options => ({ ...options, destroy() { freed.add(this); } }),
    createCommandEncoder: () => ({ clearBuffer: buffer => cleared.push(buffer), finish() {} }),
  };
  const volume = createWebGpuLiquidVolume(device, { ...settings, iterations: 2 });
  const run = volume.couple({}, {}, 100);
  run({
    setPipeline(pipeline) { stages.push(pipeline.entryPoint); },
    setBindGroup() {}, dispatchWorkgroups() {},
  });
  assert.deepEqual(stages, ['deposit', 'advect', 'predict', 'divergence', 'jacobi', 'jacobi', 'project', 'transfer']);
  volume.reset();
  assert.equal(cleared[0], volume.field);
  volume.dispose();
  assert.equal(freed.size, 9);
});
