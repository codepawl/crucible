import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { expandInstancedNodes } from '../src/mesh-instances.js';

const base = { id: 'post', geometry: 'postGeometry', material: 'wood' };
const options = { maxNodes: 4096 };

function points(curve) {
  return expandInstancedNodes([{ ...base, instances: { curve } }], options).slice(1).map(node => node.translation);
}

test('curve length puts points that distance apart along the path, arc length within tolerance', () => {
  const along = points({ points: [[0, 0, 0], [6, 0, 0], [6, 0, 4]], length: 2 });
  assert.equal(along.length, 6);
  for (let index = 1; index < along.length; index++) {
    const travelled = Math.abs(along[index][0] - along[index - 1][0]) + Math.abs(along[index][2] - along[index - 1][2]);
    assert.ok(Math.abs(travelled - 2) < 1e-9, `step ${index} is ${travelled}`);
  }
});

test('curve length keeps the count bounded and gives the same points as the matching count', () => {
  assert.throws(() => points({ points: [[0, 0, 0], [1e6, 0, 0]], length: 0.001 }), /curve count/);
  const byCount = points({ points: [[0, 0, 0], [6, 0, 0]], count: 4 });
  const byLength = points({ points: [[0, 0, 0], [6, 0, 0]], length: 2 });
  assert.deepEqual(byCount, byLength);
});
