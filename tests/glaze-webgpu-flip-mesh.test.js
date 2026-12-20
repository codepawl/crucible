import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuFlipMesh, webGpuFlipRefraction } from '../src/glaze-webgpu.js';

const particles = { size: 65 * 32 };
const options = { size: [18, 20, 24], origin: [0, 0, 0], particles, cellSize: .003, radius: .006 };

test('keep the reconstruction in world space and bound memory and support', () => {
  assert.throws(() => createWebGpuFlipMesh(null, { ...options, eye: [0, 1, 2] }), /unsupported/);
  for (const invalid of [
    { size: [5, 2, 4] }, { size: [512, 512, 512] }, { origin: [0, 0, NaN] },
    { radius: .001 }, { capacity: 0 }, { level: 0 }, { particles: { size: 33 } },
    { rounding: -.1 }, { rounding: 1.01 }, { minimumSpeed: -1 }, { exposure: Infinity },
  ]) assert.throws(() => createWebGpuFlipMesh(null, { ...options, ...invalid }), RangeError);
});

test('extract once, reuse indexed geometry across views and preserve caller particles', context => {
  const saved = globalThis.GPUBufferUsage;
  context.after(() => {
    if (saved === undefined) delete globalThis.GPUBufferUsage;
    else globalThis.GPUBufferUsage = saved;
  });
  globalThis.GPUBufferUsage = { STORAGE: 1, UNIFORM: 2, COPY_SRC: 4, COPY_DST: 8, VERTEX: 16, INDEX: 32, INDIRECT: 64 };
  const freed = new Set(), dispatches = [], draws = [], cleared = [];
  let stage;
  const device = {
    queue: { writeBuffer(buffer, offset, data) { assert.equal(data[11], .75); } },
    createShaderModule({ code }) { assert.doesNotMatch(code, /camera|projection|viewport/i); },
    createComputePipeline: ({ compute }) => ({ ...compute, getBindGroupLayout() {} }),
    createBuffer: descriptor => ({ ...descriptor, destroy() { freed.add(this); } }),
    createBindGroup() {},
  };
  const mesh = createWebGpuFlipMesh(device, { ...options, rounding: .75 });
  assert.equal(mesh.grid.size, 48);
  assert.equal(mesh.density.size, 18 * 20 * 24 * 4);
  assert.doesNotMatch(webGpuFlipRefraction, /textureLoad|textureSample|viewport/);
  assert.match(webGpuFlipRefraction, /refract\(incident,outward,1\.\/ior\)/);
  assert.match(webGpuFlipRefraction, /refract\(direction,opposing,ior\)/);
  const pass = {
    setPipeline(pipeline) { stage = pipeline.entryPoint; },
    setBindGroup() {},
    dispatchWorkgroups(...groups) { dispatches.push([stage, ...groups]); },
    end() {},
    setVertexBuffer(slot, buffer) { assert.equal(buffer, mesh.vertices); },
    setIndexBuffer(buffer, type) {
      assert.equal(buffer, mesh.indices);
      assert.equal(type, 'uint32');
    },
    drawIndexedIndirect(buffer) { draws.push(buffer); },
  };
  mesh.update({ clearBuffer: buffer => cleared.push(buffer), beginComputePass: () => pass });
  mesh.draw(pass);
  mesh.draw(pass);
  assert.deepEqual(dispatches, [['splat', 2], ['extract', 3, 5, 6], ['connect', 3, 5, 6], ['finish', 1]]);
  assert.deepEqual(draws, [mesh.indirect, mesh.indirect]);
  assert.equal(cleared[1], mesh.indirect);
  mesh.dispose();
  assert.equal(freed.size, 6);
  dispatches.length = 0;
  const adaptive = createWebGpuFlipMesh(device, { ...options, rounding: .75, adaptive: true });
  adaptive.update({ clearBuffer: buffer => cleared.push(buffer), beginComputePass: () => pass });
  assert.deepEqual(dispatches.slice(0, 2), [['classify', 2], ['splat', 2]]);
  adaptive.dispose();
  assert.equal(freed.size, 13);
  assert.throws(() => createWebGpuFlipMesh(device, { ...options, strands: true }), /adaptive/);
  const strands = createWebGpuFlipMesh(device, { ...options, rounding: .75, adaptive: true, strands: true });
  strands.update({ clearBuffer: buffer => cleared.push(buffer), beginComputePass: () => pass });
  assert.equal(cleared.at(-1).size, 5 * 5 * 6 * 28);
  strands.dispose();
  assert.equal(freed.size, 20);

  const volume = { grid: {}, bed: {}, boundary: {} };
  const tiled = { ...options, volume, adaptive: true, strands: true, rounding: .75 };
  for (const [count, groups] of [[65, [9, 1]], [262145, [32768, 2]]]) {
    dispatches.length = 0;
    const clipped = createWebGpuFlipMesh(device, { ...tiled, particles: { size: count * 32 } });
    clipped.update({ clearBuffer: buffer => cleared.push(buffer), beginComputePass: () => pass });
    assert.deepEqual(dispatches[2], ['deposit', ...groups]);
    assert.equal(cleared.at(-2).size, 16 + count * 64);
    clipped.dispose();
    for (const buffer of Object.values(volume)) assert.ok(!freed.has(buffer));
  }
  device.limits = { maxStorageBufferBindingSize: 4096 };
  dispatches.length = 0;
  const serial = createWebGpuFlipMesh(device, tiled);
  serial.update({ clearBuffer: buffer => cleared.push(buffer), beginComputePass: () => pass });
  assert.equal(dispatches[2][0], 'extract');
  serial.dispose();
});
