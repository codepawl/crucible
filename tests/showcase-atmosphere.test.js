import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOOM_RANGE,
  LOOK_PRESETS,
  SCENE_VIEWPOINTS,
  VFX_TOGGLES,
  WEATHER_MODES,
  VIEWPOINT_FRAMED_ASPECT,
  VIEWPOINT_MAXIMUM_PULLBACK,
  createAtmosphereState,
  fitViewpointToAspect,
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
  assert.deepEqual(rainResult.environment.rain, { intensity: 0.8, wetness: 0.75 });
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
  assert.equal(mistResult.needsPostStepsAddon, false);
  assert.equal(mistResult.environment.rain, null);
  assert.ok(mistResult.environment.fogDensity >= 0.0014);
  assert.equal(mistResult.environment.wetness, 0.4);
  assert.equal(mistResult.environment.look, 'cool');
});

test('viewpoints and VFX defaults match expected schema and resolve post effects cleanly', () => {
  assert.deepEqual(VFX_TOGGLES.map(toggle => toggle.id), ['sunRays', 'glare', 'puddles', 'grain', 'turntable']);
  assert.equal(BLOOM_RANGE.defaultPercent, 100);
  for (const sceneId of ['airport', 'hydro', 'port', 'kyoto', 'pagoda', 'garden', 'tea', 'hillside', 'koi']) {
    const viewpoints = SCENE_VIEWPOINTS[sceneId];
    assert.deepEqual(viewpoints.map(item => item.id), ['overview', 'walkin', 'closeup']);
    assert.equal(viewpoints[0].useHome, true);
    assert.equal(viewpoints[1].eye.length, 3);
    assert.equal(viewpoints[2].target.length, 3);
  }

  const baseEffects = { bloom: { strength: 0.4, threshold: 1, radius: 1 }, grain: 0.01, vignette: 0.2 };
  const activeState = {
    ...createAtmosphereState('hydro'),
    bloom: 130,
    sunRays: true,
    glare: true,
    puddles: true,
    grain: true,
    turntable: true,
  };
  const enabled = resolveShowcaseAtmosphere({}, null, activeState, baseEffects);
  assert.equal(enabled.needsPostStepsAddon, true);
  assert.equal(enabled.needsAnimation, true);
  assert.deepEqual(enabled.environment.puddles, { coverage: 0.8, from: 'height' });
  assert.ok(enabled.environment.wetness >= 0.72);
  assert.equal(enabled.effects.bloom.strength, 0.52);
  assert.deepEqual(enabled.effects.sunRays, { intensity: 0.45, spread: 0.72 });
  assert.equal(enabled.effects.glare.count, 6);
  assert.ok(enabled.effects.grain >= 0.05);
  assert.ok(enabled.effects.vignette >= 0.34);

  const disabled = resolveShowcaseAtmosphere({}, null, { ...activeState, sunRays: false, glare: false, puddles: false, grain: false, turntable: false }, baseEffects);
  assert.equal(disabled.needsPostStepsAddon, false);
  assert.equal(disabled.needsCameraEffectsAddon, false);
  assert.equal('sunRays' in disabled.effects, false);
  assert.equal('glare' in disabled.effects, false);
  assert.equal(disabled.environment.puddles, null);
});

test('scenes with default post steps and depthOfField request addons on initial load and allow toggling off', () => {
  const richBaseEffects = {
    bloom: { strength: 0.34, threshold: 0.92, radius: 1.3 },
    sunRays: { intensity: 0.42, spread: 0.72 },
    glare: { streaks: 0.24, count: 4, angle: 12, fogGlow: 0.28, threshold: 0.95, size: 0.2 },
    depthOfField: { focusDistance: 112, blur: 0.14 },
  };
  const initialState = createAtmosphereState('hydro', richBaseEffects);
  assert.equal(initialState.sunRays, true);
  assert.equal(initialState.glare, true);

  const untouched = resolveShowcaseAtmosphere({}, null, initialState, richBaseEffects);
  assert.equal(untouched.needsPostStepsAddon, true);
  assert.equal(untouched.needsCameraEffectsAddon, true);
  assert.deepEqual(untouched.effects.sunRays, richBaseEffects.sunRays);
  assert.deepEqual(untouched.effects.glare, richBaseEffects.glare);
  assert.deepEqual(untouched.effects.depthOfField, richBaseEffects.depthOfField);

  const toggledOff = resolveShowcaseAtmosphere({}, null, { ...initialState, sunRays: false, glare: false }, richBaseEffects);
  assert.equal(toggledOff.needsPostStepsAddon, false);
  assert.equal(toggledOff.needsCameraEffectsAddon, true);
  assert.equal('sunRays' in toggledOff.effects, false);
  assert.equal('glare' in toggledOff.effects, false);
});

test('a viewpoint keeps its framing on a wide canvas and backs away along its line of sight on a narrow one', () => {
  const eye = [21.55, 3.52, 1.15];
  const target = [9, 3.3, -10];
  assert.deepEqual(fitViewpointToAspect(eye, target, 2.3), eye);
  assert.deepEqual(fitViewpointToAspect(eye, target, VIEWPOINT_FRAMED_ASPECT), eye);

  const phone = fitViewpointToAspect(eye, target, 0.8);
  const offset = eye.map((value, axis) => value - target[axis]);
  const phoneOffset = phone.map((value, axis) => value - target[axis]);
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(phoneOffset[axis] - offset[axis] * 2) < 1e-9, 'a 4:5 phone canvas sees the shot from twice as far on the same line');
  }

  const sliver = fitViewpointToAspect(eye, target, 0.2);
  const sliverDistance = Math.hypot(...sliver.map((value, axis) => value - target[axis]));
  assert.ok(Math.abs(sliverDistance - Math.hypot(...offset) * VIEWPOINT_MAXIMUM_PULLBACK) < 1e-9, 'the pullback stops at its limit');

  assert.deepEqual(fitViewpointToAspect(eye, target, 0.8, 1), eye, 'a pose with a pullback limit of 1 stays where it stands');
  const crest = SCENE_VIEWPOINTS.hydro.find(item => item.id === 'walkin');
  assert.deepEqual(fitViewpointToAspect(crest.eye, crest.target, 0.8, crest.maximumPullback), crest.eye, 'the dam crest walk-in never backs out over the basin');

  assert.throws(() => fitViewpointToAspect(eye, target, 0), /canvas width divided by its height/);
  assert.throws(() => fitViewpointToAspect(eye, target, Number.NaN), /positive number/);
});
