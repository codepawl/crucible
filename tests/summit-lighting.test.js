import test from 'node:test';
import assert from 'node:assert/strict';
import { SUMMIT_LIGHTING, sunElevationDegrees } from '../scripts/alpine-lake/summit-lighting.js';

test('Summit daylight sun keeps the reference elevation while cross-lighting the valley', () => {
  const baselineElevation = sunElevationDegrees([0.226, 0.274, -1]);
  const daylightElevation = sunElevationDegrees(SUMMIT_LIGHTING.daySun);
  assert.ok(Math.abs(daylightElevation - baselineElevation) < 0.05);
  assert.ok(SUMMIT_LIGHTING.daySun[0] > 0.226);
  assert.deepEqual(SUMMIT_LIGHTING.duskSun, [-0.19, 0.272, -1]);
});

test('Summit daylight fill parameters stay bounded and leave dusk untouched', () => {
  assert.ok(SUMMIT_LIGHTING.dayFillScale > 0 && SUMMIT_LIGHTING.dayFillScale <= 1);
  assert.ok(SUMMIT_LIGHTING.dayShadowFloor > 0 && SUMMIT_LIGHTING.dayShadowFloor <= 1);
  assert.equal(SUMMIT_LIGHTING.duskFillScale, 1);
  assert.equal(SUMMIT_LIGHTING.duskShadowFloor, 0.85);
});
