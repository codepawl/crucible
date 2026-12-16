import test from 'node:test';
import assert from 'node:assert/strict';
import { meanHazeDensity } from '../src/height-haze.js';

test('haze along horizontal and nearly horizontal views stays continuous', () => {
  assert.equal(meanHazeDensity(0, 0, 0.14), 1);
  assert.equal(meanHazeDensity(10, 10, 0.14), Math.exp(-10 * 0.14));
  assert.equal(meanHazeDensity(0, 89, 0), 1);
  assert.ok(Math.abs(meanHazeDensity(1, 1 + 1e-9, 0.14) - Math.exp(-0.14)) < 1e-9);
});

test('a ridge and a downward view integrate the same layer as midpoint sampling', () => {
  for (const [start, end] of [[0, 12], [35, 2], [0.1, 0.2]]) {
    const density = meanHazeDensity(start, end, 0.134);
    let sampled = 0;
    const count = 8192;
    for (let index = 0; index < count; index++) {
      const height = start + (end - start) * ((index + 0.5) / count);
      sampled += Math.exp(-height * 0.134) / count;
    }
    assert.ok(Math.abs(density - sampled) < 1e-8);
    assert.equal(density, meanHazeDensity(end, start, 0.134));
  }
  assert.equal(meanHazeDensity(10000, 0, 1), 0.0001);
});

test('reject invalid heights or falloff before evaluating the exponential', () => {
  for (const invalid of [-1, Infinity, NaN, null, '2']) {
    assert.throws(() => meanHazeDensity(invalid, 0, 1), RangeError);
    assert.throws(() => meanHazeDensity(0, invalid, 1), RangeError);
    assert.throws(() => meanHazeDensity(0, 0, invalid), RangeError);
  }
});
