import test from 'node:test';
import assert from 'node:assert/strict';
import { solveLaunchWake, launchEddies, EDDY_PAIRS, LAUNCH_SPEED } from '../src/launch-wake.js';
const first = solveLaunchWake();
const row = (z) =>
  Array.from({ length: 221 }, (_, x) => {
    const y = Math.round(first.origin + z / 0.08);
    return (first.result[4 * (y * first.width + 18 + x)] - 128) / 508;
  });
test('the same moving hull yields byte-identical displacement, slope and velocity', () => {
  assert.deepEqual(first.result, solveLaunchWake().result);
});
test('undisturbed ahead of the bow, depressed below the hull, rising behind the transom', () => {
  assert.ok(row(-6).every((value) => value === 0));
  assert.ok(Math.min(...row(-3)) < -0.1);
  assert.ok(Math.max(...row(2)) > 0.1);
});
test('the two crests spread and decay astern', () => {
  let previousHeight = 1,
    previousDistance = -1;
  for (const z of [2, 5, 10, 14]) {
    const across = row(z);
    const peak = Math.max(...across);
    const distance = Math.abs(across.indexOf(peak) - 110);
    assert.ok(peak < previousHeight && peak > 0);
    assert.ok(distance > previousDistance);
    previousDistance = distance;
    previousHeight = peak;
    assert.ok(across.every((value, x) => Math.abs(value - across[220 - x]) < 0.003));
  }
});

test('opposing cores spread, slow and fade with the distance travelled', () => {
  const field = launchEddies(0.31);
  assert.equal(field.length, EDDY_PAIRS * 8);
  assert.ok(field[3] < 0 && field[7] > 0);
  const later = launchEddies(0.41);
  assert.ok(Math.abs(later[1] - field[1] - LAUNCH_SPEED * 0.1) < 0.00001);
  assert.ok(later[2] > field[2]);
  assert.ok(Math.abs(later[0]) > Math.abs(field[0]));
  assert.equal(Math.abs(field.at(-1)), 0);
  assert.deepEqual(launchEddies(0.31), field);
});
test('newly shed pairs enter at zero strength without popping existing cores', () => {
  const before = launchEddies(0.52 - 1e-8);
  const after = launchEddies(0.52);
  assert.equal(Math.abs(after[3]), 0);
  assert.ok(before.slice(0, -8).every((value, index) => Math.abs(value - after[index + 8]) < 0.00001));
  for (const value of [-1, NaN, Infinity, '1', 86401]) assert.throws(() => launchEddies(value), RangeError);
});
