import assert from 'node:assert/strict';
import test from 'node:test';
import { createMapleLeaf } from '../src/vegetation.js';

test('maple blades have a stem pivot, pointed lobes and upward winding', () => {
  for (const lobes of [5, 7]) {
    const mesh = createMapleLeaf({ lobes, length: 0.125 });
    const { positions, indices, normals, uvs } = mesh;
    assert.deepEqual(mesh, createMapleLeaf({ lobes, length: 0.125 }));
    assert.deepEqual([...positions.slice(0, 3)], [0, 0, 0]);
    assert.equal(Math.min(...positions), -0.125);
    assert.equal(indices.length, 12 * lobes);
    assert.equal(normals.length, positions.length);
    assert.equal(uvs.length, positions.length / 3 * 2);
    assert.ok(uvs.every(value => value >= 0 && value <= 1));
    assert.ok(positions.every(Number.isFinite));
    assert.ok(positions.some((value, index) => index % 3 === 1 && value < 0));
    const radii = [];
    for (let index = 0; index < normals.length; index += 3) {
      const [x, y, z] = normals.slice(index, index + 3);
      assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-6 && y > 0);
      radii.push(Math.hypot(positions[index], positions[index + 2]));
    }
    const tips = radii.filter((value, i) => value > radii[i - 1] && value > radii[i + 1]);
    assert.equal(tips.length, lobes);
    for (let index = 0; index < indices.length; index += 3) {
      const [base, first, second] = indices.slice(index, index + 3);
      assert.equal(base, 0);
      const a = first * 3;
      const b = second * 3;
      assert.ok(positions[a + 2] * positions[b] - positions[a] * positions[b + 2] > 0);
    }
  }
});

test('maple leaf defaults, flat blades and limits', () => {
  assert.deepEqual(createMapleLeaf(), createMapleLeaf({ lobes: 7, length: 0.1, fold: 0.18 }));
  for (const length of [0.001, 10]) {
    assert.ok(createMapleLeaf({ fold: 0, length }).positions.every((value, index) => index % 3 !== 1 || value === 0));
  }
  assert.ok(createMapleLeaf({ fold: 1 }).normals.every(Number.isFinite));
  for (const lobes of [3, 6, '5']) assert.throws(() => createMapleLeaf({ lobes }), /lobes/);
  for (const length of [0, 11, Infinity, NaN, '1']) assert.throws(() => createMapleLeaf({ length }), /length/);
  for (const fold of [-1, 1.1, NaN, '1']) assert.throws(() => createMapleLeaf({ fold }), /fold/);
});
