import assert from 'node:assert/strict';
import test from 'node:test';
import { createLightingSetupMap, lightingSetupFields } from '../src/lighting-setups.js';

// The studio setup lit a dark floor to mid grey and washed saturated colour toward pink (#4319), because its soft panels
// covered a large share of the sphere at a high level. These bounds hold the map to a bright key with a dark surround.
function mapStatistics(name) {
  const { width, height, data } = createLightingSetupMap(name);
  let weightedSum = 0;
  let totalWeight = 0;
  let lowerHemisphereSum = 0;
  let lowerHemisphereWeight = 0;
  let peak = 0;
  for (let row = 0; row < height; row++) {
    const polar = ((row + 0.5) / height) * Math.PI;
    const solidAngle = Math.sin(polar);
    for (let column = 0; column < width; column++) {
      const index = (row * width + column) * 3;
      const luminance = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
      weightedSum += luminance * solidAngle;
      totalWeight += solidAngle;
      peak = Math.max(peak, luminance);
      if (polar > Math.PI / 2) {
        lowerHemisphereSum += luminance * solidAngle;
        lowerHemisphereWeight += solidAngle;
      }
    }
  }
  return { mean: weightedSum / totalWeight, lowerHemisphereMean: lowerHemisphereSum / lowerHemisphereWeight, peak };
}

test('the studio map keeps a dark surround so dark floors stay dark', () => {
  const statistics = mapStatistics('studio');
  assert.ok(statistics.lowerHemisphereMean < 0.12, `lower hemisphere mean ${statistics.lowerHemisphereMean.toFixed(3)} should stay below 0.12`);
  assert.ok(statistics.mean < 0.35, `whole map mean ${statistics.mean.toFixed(3)} should stay below 0.35`);
});

test('the studio map keeps a bright key panel well above its surround', () => {
  const statistics = mapStatistics('studio');
  assert.ok(statistics.peak > 3, `peak ${statistics.peak.toFixed(2)} should stay above 3 so the subject stays lit`);
  assert.ok(statistics.peak / statistics.mean > 10, 'peak to mean ratio keeps the key-to-fill contrast');
});

test('the studio key light stays at least as strong as before the rebalance', () => {
  const keyColor = lightingSetupFields('studio').keyColor;
  assert.ok(keyColor.every(channel => channel >= 2.8), 'the direct key carries the subject once the panels dim');
});
