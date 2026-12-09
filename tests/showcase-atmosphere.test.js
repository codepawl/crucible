import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOOK_PRESETS,
  WEATHER_MODES,
  createAtmosphereState,
  formatClockHour,
  resolveShowcaseAtmosphere,
} from '../src/showcase-atmosphere.js';

test('formatClockHour formats valid hours cleanly and rejects out-of-range values', () => {
  assert.equal(formatClockHour(5.5), '05:30');
  assert.equal(formatClockHour(17.75), '17:45');
  assert.equal(formatClockHour(22.5), '22:30');
  assert.throws(() => formatClockHour(-1), /finite hour/);
  assert.throws(() => formatClockHour(25), /finite hour/);
});

test('untouched scene default returns base environment and map intact', () => {
  const baseMap = { width: 4, height: 2, data: new Float32Array(24), intensity: 0.8 };
  const baseEnvironment = {
    lightDirection: [0.8, 0.2, -0.56],
    keyIntensity: 1,
    fogDensity: 0.00017,
  };
  const state = createAtmosphereState('airport');
  const resolved = resolveShowcaseAtmosphere(baseEnvironment, baseMap, state);

  assert.equal(resolved.needsAnimation, false);
  assert.equal(resolved.needsRainAddon, false);
  assert.equal(resolved.needsLookAddon, false);
  assert.deepEqual(resolved.environment.lightDirection, baseEnvironment.lightDirection);
  assert.equal(resolved.environment.map, baseMap);
});

test('scrubbing Time of Day shares baseMap pixel buffer and shifts solar direction and intensity', () => {
  const sharedBuffer = new Float32Array(24);
  const baseMap = { width: 4, height: 2, data: sharedBuffer, intensity: 0.8 };
  const midday = resolveShowcaseAtmosphere({}, baseMap, {
    useSceneTime: false,
    hour: 13,
    weather: 'clear',
    wetness: 0,
    look: '',
  });
  const night = resolveShowcaseAtmosphere({}, baseMap, {
    useSceneTime: false,
    hour: 22.5,
    weather: 'clear',
    wetness: 0,
    look: '',
  });

  assert.equal(midday.environment.map.data, sharedBuffer);
  assert.equal(night.environment.map.data, sharedBuffer);
  assert.ok(midday.environment.lightDirection[1] > 0.8);
  assert.ok(midday.environment.keyIntensity > night.environment.keyIntensity);
  assert.ok(midday.environment.map.intensity > night.environment.map.intensity);
});

test('weather modes and color look populate rain, mist, wetness and look flags correctly', () => {
  assert.deepEqual(WEATHER_MODES, ['clear', 'mist', 'rain']);
  assert.ok(LOOK_PRESETS.some(preset => preset.id === 'warm'));

  const rainState = { useSceneTime: true, hour: 17.75, weather: 'rain', wetness: 0.3, look: 'faded' };
  const rainResult = resolveShowcaseAtmosphere({ fogDensity: 0.0001 }, null, rainState);
  assert.equal(rainResult.needsAnimation, true);
  assert.equal(rainResult.needsRainAddon, true);
  assert.equal(rainResult.needsLookAddon, true);
  assert.equal(rainResult.environment.wetness, 0.75);
  assert.deepEqual(rainResult.environment.rain, { intensity: 0.55, wetness: 0.75 });
  assert.equal(rainResult.environment.look, 'faded');

  const mistResult = resolveShowcaseAtmosphere({ fogDensity: 0.0001 }, null, {
    useSceneTime: true,
    hour: 17.75,
    weather: 'mist',
    wetness: 0.4,
    look: 'cool',
  });
  assert.equal(mistResult.needsAnimation, false);
  assert.equal(mistResult.needsRainAddon, false);
  assert.equal(mistResult.environment.rain, null);
  assert.ok(mistResult.environment.fogDensity >= 0.0014);
  assert.equal(mistResult.environment.wetness, 0.4);
  assert.equal(mistResult.environment.look, 'cool');
});
