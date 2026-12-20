import assert from 'node:assert/strict';
import test from 'node:test';
import { createTriangleBins } from '../src/glaze-webgpu.js';
import { createWebGpuFlip } from '../src/glaze-webgpu-flip.js';

const particles = new Float32Array([.015, .015, .015, 0, 0, 0, 0, 0]);
const solid = new Uint32Array(64);
const settings = { size: [4, 4, 4], origin: [0, 0, 0], cellSize: .01, solid, particles };

test('reject markers in solid walls and invalid transfers before allocation', () => {
  for (const invalid of [
    { solid: solid.with(21, 1) }, { particles: particles.with(1, .005) },
    { particles: particles.slice(1) }, { source: particles.with(5, Infinity) },
    { viscosity: -1 }, { surfaceTension: NaN }, { markersPerCell: 0 },
    { viscosity: 2 }, { frequency: 1, speedLimit: 1, surfaceTension: .072 },
    { blend: 1.1 }, { iterations: 3 }, { particlesPerSecond: 1000 },
  ]) assert.throws(() => createWebGpuFlip(null, { ...settings, ...invalid }), RangeError);
});

test('scatter, project and gather in order with a pausable fractional inlet', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8, VERTEX: 16 };
  const stages = [], freed = new Set(), amounts = [];
  const pass = {
    setPipeline(pipeline) { stages.push(pipeline.entryPoint); },
    setBindGroup() {}, dispatchWorkgroups() {}, end() {},
  };
  const device = {
    queue: {
      writeBuffer(buffer, offset, data) {
        if (buffer.size === 16) amounts.push(new Uint32Array(data.buffer)[1]);
      },
      submit() {},
    },
    createShaderModule() {}, createBindGroup() {},
    createComputePipeline: ({ compute }) => ({ ...compute, getBindGroupLayout() {} }),
    createBuffer: options => ({ ...options, destroy() { freed.add(this); } }),
    createCommandEncoder: () => ({ clearBuffer() {}, finish() {}, beginComputePass: () => pass }),
  };
  const volume = createWebGpuFlip(device, { ...settings, iterations: 2, particlesPerSecond: 48 });
  volume.advance();
  assert.deepEqual(stages, ['scatter', 'normalizeFaces', 'divergence', 'jacobi', 'jacobi', 'project', 'gather']);
  volume.advance(1, false);
  volume.advance();
  assert.equal(volume.step, 3);
  volume.reset();
  assert.equal(volume.step, 0);
  volume.advance(2);
  assert.deepEqual(amounts, [0, 0, 1, 0, 1]);
  volume.dispose();
  assert.equal(freed.size, 12);
  stages.length = 0;
  const water = createWebGpuFlip(device, { ...settings, viscosity: .001, surfaceTension: .072, iterations: 2 });
  water.advance();
  assert.deepEqual(stages.slice(2, 7), ['smoothLiquid', 'liquidNormal', 'curvature', 'liquidForces', 'divergence']);
  water.dispose();
  assert.equal(freed.size, 25);
  assert.throws(() => createWebGpuFlip(device, { ...settings, refinePressure: true }), /meshPressure/);
  const triangles = createTriangleBins({
    size: settings.size, origin: settings.origin, cellSize: settings.cellSize, meshPressure: true,
    meshes: [{ positions: [.012, .011, .011, .012, .018, .011, .012, .011, .018], indices: [0, 1, 2] }],
  });
  stages.length = 0;
  const refined = createWebGpuFlip(device, { ...settings, triangles, refinePressure: true, iterations: 2 });
  refined.advance();
  assert.equal(refined.refinement.count, 8);
  assert.equal(refined.refinement.cellSize, .005);
  assert.equal(stages[0], 'prepareLinks');
  assert.deepEqual(stages.slice(-2), ['fineProject', 'gather']);
  assert.equal(stages.filter(stage => stage === 'fineJacobi').length, 16);
  refined.dispose();
  assert.equal(freed.size, 46);
  assert.throws(() => createWebGpuFlip(device, { ...settings, triangles, movingPressure: true }), /refinePressure/);
  stages.length = 0;
  const moving = createWebGpuFlip(device, {
    ...settings, triangles, refinePressure: true, movingPressure: true, iterations: 2,
  });
  moving.advance(2);
  assert.equal(moving.refinement.minimumSpacing, .0025);
  assert.equal(moving.refinement.field.size, 8 * 64);
  assert.equal(stages.filter(stage => stage === 'prepareLinks').length, 1);
  assert.equal(stages.filter(stage => stage === 'movingPressure').length, 2);
  assert.deepEqual(stages.slice(-3), ['fineProject', 'movingPressure', 'gather']);
  moving.reset();
  moving.dispose();
  assert.equal(freed.size, 67);
  const flow = { ...settings, triangles, refinePressure: true, movingPressure: true, iterations: 2 };
  assert.throws(() => createWebGpuFlip(device, { ...flow, wetCellBudget: 65 }), /wetCellBudget/);
  assert.throws(() => createWebGpuFlip(device, { ...flow, movingPressure: false, wetCellBudget: 1 }), /movingPressure/);
  stages.length = 0;
  const stream = createWebGpuFlip(device, { ...flow, wetCellBudget: 8 });
  assert.equal(stream.refinement.count, 64);
  assert.equal(stream.refinement.wetCount.size, 4);
  assert.equal(stream.refinement.lookup.size, (64 + 8) * 4);
  stream.advance(2);
  assert.equal(stages.filter(stage => stage === 'mapWater').length, 2);
  const start = stages.indexOf('mapWater');
  assert.deepEqual(stages.slice(start - 1, start + 3), ['project', 'mapWater', 'prepareLinks', 'fineDivergence']);
  stream.reset();
  stream.dispose();
  assert.equal(freed.size, 89);
});
