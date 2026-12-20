import assert from 'node:assert/strict';
import test from 'node:test';
import { createTriangleBins, createSolidShell, createWebGpuFlip } from '../src/glaze-webgpu.js';

const grid = { size: [8, 8, 8], origin: [0, 0, 0], cellSize: .009 };
function wall(x) {
  return { positions: [x, .009, .009, x, .06, .009, x, .06, .06, x, .009, .06], indices: [0, 1, 2, 0, 2, 3] };
}

test('retain both faces at a seam and distinguish walls within one pressure cell', () => {
  for (const x of [.021, .024]) {
    const options = { ...grid, meshes: [wall(x)] };
    const { mask, records } = createTriangleBins(options);
    assert.deepEqual(mask, createSolidShell(options));
    const offsets = new Uint32Array(records.buffer);
    const cell = 2 + 8 * (3 + 8 * 3);
    assert.equal(offsets[cell + 1] - offsets[cell], 18);
    assert.equal(records[offsets[cell]], Math.fround(x));
    assert.equal(offsets[512], records.length);
    for (let i = 0; i < mask.length; i++) {
      assert.equal(offsets[i + 1] > offsets[i], Boolean(mask[i]));
      assert.equal((offsets[i + 1] - offsets[i]) % 9, 0);
    }
  }
});

test('reject a triangle lookup built for a different FLIP domain', () => {
  const triangles = createTriangleBins({ ...grid, meshes: [wall(.021)] });
  const particles = new Float32Array([.024, .03, .03, 0, 0, 0, 0, 0]);
  const options = { ...grid, particles, solid: new Uint32Array(512), triangles };
  assert.throws(() => createWebGpuFlip(null, { ...options, cellSize: .01 }), /same FLIP grid/);
});

test('reject inconsistent triangle ranges before allocating GPU buffers', () => {
  const triangles = createTriangleBins({ ...grid, meshes: [wall(.021)] });
  const particles = new Float32Array([.024, .03, .03, 0, 0, 0, 0, 0]);
  new Uint32Array(triangles.records.buffer)[1]++;
  assert.throws(() => createWebGpuFlip(null, { ...grid, particles, solid: new Uint32Array(512), triangles }), /triangle ranges/);
});
