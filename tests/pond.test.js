import assert from 'node:assert/strict';
import test from 'node:test';
import { createRockWeathering, createPondRipples } from '../src/nature.js';

test('world-space wear is repeatable across seams, seeded and tied to the waterline', () => {
  const rock = createRockWeathering();
  const points = Array.from({ length: 100 }, (_, i) => [i / 100, 0.03, -1]);
  const sample = stone => points.map(point => stone(...point));
  const result = sample(rock);
  assert.deepEqual(result, sample(createRockWeathering()));
  assert.notDeepEqual(result, sample(createRockWeathering({ seed: 2 })));
  assert.ok(result.some(point => point.joint > 0 && point.wear > 0));
  assert.ok(result.some(point => point.moss > 0));
  assert.ok(result.every(point => point.wear >= 0 && point.wear < 0.04 && point.wetness >= 0 && point.wetness <= 1));
  assert.equal(rock(1, 0, 1).wetness, 1);
  assert.equal(rock(1, 0.1, 1).wetness, 0);
  assert.equal(createRockWeathering({ waterLevel: 0.1 })(1, 0.1, 1).wetness, 1);
  assert.equal(rock(0, -1, 0).moss, 0);
  assert.ok(points.every(point => rock(...point, -1).moss === 0));
  const plain = sample(createRockWeathering({ erosion: 0, moss: 0, fracture: 0 }));
  assert.ok(plain.every(point => point.wear === 0 && point.moss === 0 && point.joint === 0));
});

const hit = { x: 0, z: 0, time: 1, speed: 1, width: 0.5 };
const still = { height: 0, slopeX: 0, slopeZ: 0 };

test('impacts have a moving front, no singularity at the centre, and a finite lifetime', () => {
  const waves = createPondRipples([hit]);
  assert.deepEqual(waves(1).rings, []);
  assert.deepEqual(waves(3).rings, []);
  assert.equal(waves(1.25).rings[0].radius, 0.25);
  assert.equal(waves(1.25).sample(0, 0).slopeX, 0);
  assert.deepEqual(waves(1.25).sample(0.4, 0), still);
  assert.notEqual(waves(1.5).sample(0.4, 0).height, 0);
  assert.deepEqual(waves(2).sample(0.4, 0), still);
  assert.ok(waves(2).rings[0].amplitude < waves(1.5).rings[0].amplitude);
});

test('crossing rings add and give the derivative of height in both directions after a seek', () => {
  const other = { ...hit, z: 0.3 };
  const water = createPondRipples([hit, other]);
  const { sample } = water(1.5);
  const a = sample(0.3, 0.1);
  assert.equal(a.height, createPondRipples([hit])(1.5).sample(0.3, 0.1).height + createPondRipples([other])(1.5).sample(0.3, 0.1).height);
  const epsilon = 1e-6;
  const dx = (sample(0.3 + epsilon, 0.1).height - sample(0.3 - epsilon, 0.1).height) / (2 * epsilon);
  const dz = (sample(0.3, 0.1 + epsilon).height - sample(0.3, 0.1 - epsilon).height) / (2 * epsilon);
  assert.ok(Math.abs(a.slopeX - dx) < 1e-9);
  assert.ok(Math.abs(a.slopeZ - dz) < 1e-9);
  water(4);
  assert.deepEqual(water(1.5).sample(0.3, 0.1), a);
});

test('pond controls reject unbounded and degenerate inputs before sampling', () => {
  assert.throws(() => createRockWeathering({ seed: 1.2 }), /seed/);
  assert.throws(() => createRockWeathering({ scale: 0 }), /scale/);
  assert.throws(() => createRockWeathering()(0, 1, 2, 3), /normalY/);
  assert.throws(() => createPondRipples(Array(257)), /256/);
  assert.throws(() => createPondRipples([null]), /pass x/);
  assert.throws(() => createPondRipples([{ ...hit, width: 0 }]), /width/);
  assert.throws(() => createPondRipples([])(NaN), /time/);
});
