import assert from 'node:assert/strict';
import test from 'node:test';
import { createTriangleBins } from '../src/glaze-webgpu.js';

function cut(axis, coverage, count = 1) {
  const positions = [];
  for (const [u, v] of [[0, 0], [coverage, 0], [coverage, 1], [0, 1]]) {
    const point = [0, 0, 0];
    point[axis] = 2.85;
    point[(axis + 1) % 3] = 2 + u;
    point[(axis + 2) % 3] = 2 + v;
    positions.push(...point);
  }
  const meshes = Array(count).fill({ positions, indices: [0, 1, 2, 0, 2, 3] });
  return createTriangleBins({ size: [6, 6, 6], cellSize: 1, origin: [0, 0, 0], meshes, meshPressure: true });
}

test('share a fractional aperture across each face and ignore duplicate triangles', () => {
  const cell = 2 + 2 * 6 + 2 * 36;
  for (let axis = 0; axis < 3; axis++) {
    for (const coverage of [.125, .5, .875, 1]) {
      const { apertures } = cut(axis, coverage, 2);
      assert.equal(apertures[4 * cell + axis], 1 - coverage);
      assert.equal(apertures[4 * cell + (axis + 1) % 3], 1);
      assert.equal(apertures[4 * (cell - 6 ** axis) + axis], 1);
    }
  }
});

test('a diagonal cut blocks half the flux irrespective of winding', () => {
  const options = { size: [4, 4, 4], origin: [0, 0, 0], cellSize: 1, meshPressure: true };
  for (const indices of [[0, 1, 2], [2, 1, 0]]) {
    const meshes = [{ positions: [1, 1, 2, 2, 1, 2, 1, 2, 2], indices }];
    const { apertures } = createTriangleBins({ ...options, meshes });
    const fraction = apertures[4 * (1 + 4 + 16) + 2];
    assert.ok(Math.abs(fraction - .5) <= 1 / 16);
  }
});
