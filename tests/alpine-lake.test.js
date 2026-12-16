import test from 'node:test';
import assert from 'node:assert/strict';
import { height, sampleLake } from '../scripts/alpine-lake/scene.js';

test('lake shots can be sought in either direction without changing the wake', () => {
  const early = sampleLake(6);
  assert.equal(sampleLake(4.99).visible, false);
  assert.equal(sampleLake(5).visible, true);
  assert.equal(sampleLake(17.99).dusk, 0);
  assert.equal(sampleLake(18).dusk, 1);
  assert.deepEqual(sampleLake(6), early);
  for (const value of [NaN, Infinity, -1, 25.01, '3']) assert.throws(() => sampleLake(value), /0 to 25/);
});

test('the trail starts at the stern and spreads and fades along the route', () => {
  for (let frame = 0; frame <= 25 * 60; frame += 5) {
    const { eye, z, wake, visible } = sampleLake(frame / 60);
    assert.ok(height(eye[0], eye[2]) < eye[1]);
    if (!visible) continue;
    assert.ok(height(0, z) < 0);
    assert.equal(wake.length, 32);
    assert.equal(wake[0][1], z);
    for (let i = 1; i < wake.length; i++) {
      assert.ok(wake[i][1] > wake[i - 1][1]);
      assert.ok(wake[i][2] < wake[i - 1][2]);
      assert.ok(wake[i][3] > wake[i - 1][3]);
    }
  }
});
