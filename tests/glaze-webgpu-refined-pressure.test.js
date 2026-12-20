import assert from 'node:assert/strict';
import test from 'node:test';
import { pressurePatches } from '../src/glaze-webgpu-refined-pressure.js';

test('adjacent cut cells get disjoint blocks of eight children and reversible parent addresses', () => {
  const mask = new Uint32Array(125);
  mask[62] = mask[63] = mask[0] = 1;
  const weights = new Float32Array(500).fill(1);
  const { lookup, count } = pressurePatches([5, 5, 5], mask, weights);
  assert.equal(count, 16);
  assert.equal(lookup[0], 0);
  assert.equal(lookup[62], 1);
  assert.equal(lookup[63], 9);
  assert.deepEqual([...lookup.slice(125)], [62, 63]);
  weights.fill(0);
  assert.equal(pressurePatches([5, 5, 5], mask, weights).count, 0);
  weights[4 * 61] = .25;
  assert.equal(pressurePatches([5, 5, 5], mask, weights).count, 8);
});
