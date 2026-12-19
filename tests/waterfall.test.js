import assert from 'node:assert/strict';
import test from 'node:test';
import { createWaterfall } from '../src/nature.js';
import { sampleWaterJet } from '../src/physics-water-jet.js';

const jet = { lip: [0, .2, -.18], hit: [.04, 0, 0], width: .04 };
const pool = { center: [0, 0, 0], width: .5, depth: .25 };
const options = { jets: [jet], pool };

test('centre line follows the falling jet, including flight time', () => {
  const [part] = createWaterfall({ jets: [jet] }).parts;
  const { positions, uvs } = part.geometry;
  const { time } = sampleWaterJet({ downwardSpeed: .15, drop: .2 });
  for (let i = 12; i < positions.length / 3; i += 25) {
    const t = uvs[i * 2];
    assert.ok(Math.abs(positions[3 * i + 1] - (.2 - .15 * t - 4.905 * t * t)) < 1e-6);
  }
  assert.ok(Math.abs(uvs.at(-2) - time) < 1e-6);
});

test('jet, pool and spray animate and reproduce the same pose on seek', () => {
  const fall = createWaterfall(options);
  const pose = t => fall.seek(t).map(p => [...p.morph.weights]);
  const start = pose(0), next = pose(.04);
  assert.equal(start.length, 3);
  for (const [i, p] of fall.parts.entries()) {
    assert.notDeepEqual(start[i], next[i]);
    assert.ok(p.geometry.positions.every(Number.isFinite));
    assert.ok(p.geometry.morphTargets.some(target => target.positions.some(x => x !== 0)));
    assert.ok(p.geometry.indices.every(j => j < p.geometry.positions.length / 3));
  }
  assert.deepEqual(pose(0), start);
  assert.deepEqual(fall.parts[2].geometry.positions, createWaterfall(options).parts[2].geometry.positions);
  assert.throws(() => fall.seek(NaN), /seconds/);
});

test('rejects unbounded or impossible waterfall inputs', () => {
  for (const jets of [[], Array(17).fill(jet), null]) assert.throws(() => createWaterfall({ jets }), /jets/);
  for (const change of [{ width: -1 }, { hit: [0, 1, 0] }, { lip: [0, 1] }, { downwardSpeed: Infinity }]) {
    assert.throws(() => createWaterfall({ jets: [{ ...jet, ...change }] }));
  }
  assert.throws(() => createWaterfall({ ...options, pool: { ...pool, center: [0, .1, 0] } }), /height/);
});
