import test from 'node:test';
import assert from 'node:assert/strict';
import { height, sampleLake, sampleHull } from '../scripts/alpine-lake/lake-motion.js';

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

test('hull pitch follows the bow and roll follows the starboard wave height', () => {
  const calm = sampleHull([], 2.4, 0);
  const wave = { waveX: 0, waveZ: -0.7, waveNumber: 0.7, amplitude: 0.15, phase: -Math.PI / 2, frequency: 1 };
  const headSea = sampleHull([wave], 2.4, 0);
  assert.ok(headSea.pitch > calm.pitch);
  assert.equal(headSea.roll, 0);
  const beamSea = sampleHull([{ ...wave, waveX: 0.7, waveZ: 0 }], 2.4, 0);
  assert.ok(beamSea.roll > 0);
  assert.equal(beamSea.pitch, calm.pitch);
  assert.ok(sampleHull([{ ...wave, phase: 0 }], 2.4, 0).height > calm.height);
});

test('the panorama changes framing and light without changing the hull route or wake', () => {
  for (const time of [0, 4.99, 5, 11.99, 12, 17.99, 18, 24.99]) {
    const scene = sampleLake(time);
    const photo = sampleLake(time, true);
    assert.equal(photo.dusk, 0);
    assert.equal(photo.z, scene.z);
    assert.deepEqual(photo.wake, scene.wake);
    assert.notDeepEqual(photo.eye, scene.eye);
    assert.ok(photo.eye[1] > 0 && photo.eye[2] > photo.target[2]);
  }
});
