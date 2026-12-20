import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleWaterJet } from '../src/physics.js';

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-12, `${actual} differs from ${expected}`);
}

test('horizontal water leaves the lip at full area and accelerates under gravity', () => {
  const jet = { horizontalSpeed: 3, gravity: 10 };
  assert.deepEqual(sampleWaterJet({ ...jet, drop: 0 }), {
    time: 0, drop: 0, distance: 0, verticalSpeed: 0, speed: 3, areaScale: 1, radiusScale: 1,
  });
  const hit = sampleWaterJet({ ...jet, drop: 0.8 });
  close(hit.time, 0.4);
  close(hit.distance, 1.2);
  close(hit.verticalSpeed, 4);
  close(hit.speed, 5);
  close(hit.areaScale, 0.6);
  close(hit.radiusScale, Math.sqrt(0.6));
});

test('time and height agree for inclined and vertical jets, in any sampling order', () => {
  for (const horizontalSpeed of [0, 3]) {
    const jet = Object.freeze({ horizontalSpeed, downwardSpeed: 4 });
    for (const time of [1, 0, 1e-15, 0.1]) {
      const sample = sampleWaterJet({ ...jet, time });
      close(sample.drop, 4 * time + 4.905 * time ** 2);
      close(sample.distance, horizontalSpeed * time);
      close(sample.speed * sample.radiusScale ** 2, Math.hypot(horizontalSpeed, 4));
      close(sampleWaterJet({ ...jet, drop: sample.drop }).time, time);
      assert.deepEqual(sampleWaterJet({ ...jet, time }), sample);
    }
  }
});

test('water jet rejects missing, ambiguous and nonphysical inputs', () => {
  const jet = { horizontalSpeed: 1, time: 0 };
  assert.throws(() => sampleWaterJet(null), /object/);
  assert.throws(() => sampleWaterJet({ ...jet, speed: 2 }), /speed is unsupported/);
  assert.throws(() => sampleWaterJet({ time: 0 }), /outlet speed/);
  assert.throws(() => sampleWaterJet({ downwardSpeed: 2 }), /either time/);
  assert.throws(() => sampleWaterJet({ ...jet, drop: 0 }), /either time/);
  for (const field of ['time', 'drop', 'horizontalSpeed', 'downwardSpeed', 'gravity']) {
    for (const value of [-1, NaN, Infinity, '1', null, 1e7]) {
      const base = field === 'drop' ? { horizontalSpeed: 1 } : jet;
      assert.throws(() => sampleWaterJet({ ...base, [field]: value }), new RegExp(field));
    }
  }
  assert.throws(() => sampleWaterJet({ ...jet, gravity: 0 }), /gravity/);
});
