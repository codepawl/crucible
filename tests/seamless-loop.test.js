// Seamless loops (src/seamless-loop.js): every looped effect must show the same state at 0 and at the period T, and the seam
// (the last frame of the loop, then frame 0) must step no further than two ordinary neighbouring frames do. Each test also checks
// the same effect without the loop, so a test that passes because the effect is static cannot slip through.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOOP_EFFECTS, bindLoopClock, bindSceneLoopClock, bindSwayClock, loopBlend, loopBlendGain, loopBlendWeight, loopPhaseTime, loopRainMotion, loopSecondsOf,
  snapAngularFrequency, snapPeriod, snapWrappingVelocity, RAIN_SPLASH_RATE,
} from '../src/seamless-loop.js';
import { resolveRain } from '../src/rain.js';

const PERIOD = 6;
const FPS = 24;
const FRAME = 1 / FPS;

// The grass sway of world-material-shader.js (grassWind), one blade tip, as plain JS: fixed, unrelated rates 1.7, 0.23 and 4.7.
function grassSway(seconds, x = 3.1, z = -1.7) {
  const along = x * 0.94 + z * 0.34;
  const gust = 0.5 + 0.5 * Math.sin(along * 0.32 - seconds * 1.7 + 2 * Math.sin(x * 0.05 - z * 0.04 + seconds * 0.23));
  const push = 0.3 + 0.7 * gust * gust;
  const flutter = Math.sin(seconds * 4.7 + x * 2.3 + z * 1.9);
  return push * 0.42 + flutter * 0.05;
}

// The largest step between neighbouring frames across one loop, the scale the seam is held to.
function largestFrameStep(sample) {
  let largest = 0;
  for (let index = 0; index < PERIOD * FPS; index++) largest = Math.max(largest, Math.abs(sample((index + 1) * FRAME) - sample(index * FRAME)));
  return largest;
}

function seamStep(sample) {
  return Math.abs(sample(0) - sample(PERIOD - FRAME));
}

// The same sway with each rate moved to whole turns per loop, as the shader does with loopClock and loopRate. The slow gust
// wander (0.23) may round to no turns; the gust and the flutter keep at least one.
function roundedGrassSway(seconds, x = 3.1, z = -1.7) {
  const clock = loopPhaseTime(seconds, PERIOD);
  const along = x * 0.94 + z * 0.34;
  const wander = clock * snapAngularFrequency(0.23, PERIOD, { minimumTurns: 0 });
  const gust = 0.5 + 0.5 * Math.sin(along * 0.32 - clock * snapAngularFrequency(1.7, PERIOD) + 2 * Math.sin(x * 0.05 - z * 0.04 + wander));
  const push = 0.3 + 0.7 * gust * gust;
  const flutter = Math.sin(clock * snapAngularFrequency(4.7, PERIOD) + x * 2.3 + z * 1.9);
  return push * 0.42 + flutter * 0.05;
}

// The water ripples of world-material-shader.js (waterDetailSlope) along x, as plain JS: eight waves, each at sqrt(9.81 k).
function rippleSlope(seconds, x, z, rateOf = rate => rate, clockOf = time => time) {
  let slope = 0;
  let wavenumber = 2.1;
  let angle = 0.4;
  for (let index = 0; index < 8; index++) {
    const phase = (x * Math.cos(angle) + z * Math.sin(angle)) * wavenumber + clockOf(seconds) * rateOf(Math.sqrt(9.81 * wavenumber)) + index * 1.7;
    slope += Math.cos(angle) * Math.cos(phase) * 0.085 * (wavenumber / 2.1) ** -0.3;
    wavenumber *= 1.7320508;
    angle += 2.399963;
  }
  return slope;
}
const roundedRippleSlope = (seconds, x, z) => rippleSlope(seconds, x, z, rate => snapAngularFrequency(rate, PERIOD), time => loopPhaseTime(time, PERIOD));

// How far a signal spreads over a field at one moment: the amplitude of the motion a viewer sees in one frame.
function spreadOverField(sample, seconds) {
  const values = [];
  for (let x = -30; x <= 30; x += 0.73) for (let z = -30; z <= 30; z += 0.91) values.push(sample(seconds, x, z));
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

test('rounded rates repeat the wind sway and the water ripples and keep their amplitude through the whole loop', (context) => {
  for (const [name, plain, rounded] of [['grass sway', grassSway, roundedGrassSway], ['water ripples', rippleSlope, roundedRippleSlope]]) {
    const atPoint = time => rounded(time, 3.1, -1.7);
    assert.ok(Math.abs(atPoint(0) - atPoint(PERIOD)) < 1e-12, `${name}: the state at T must equal the state at 0`);
    assert.ok(seamStep(atPoint) <= largestFrameStep(atPoint) * 1.01, `${name}: seam step ${seamStep(atPoint)} exceeds the largest frame step ${largestFrameStep(atPoint)}`);
    assert.ok(Math.abs(plain(0, 3.1, -1.7) - plain(PERIOD, 3.1, -1.7)) > 0.001, `${name}: the control should differ at 0 and T`);
    const blended = (time, x, z) => loopBlend(moment => plain(moment, x, z), time, PERIOD);
    const reference = spreadOverField(plain, PERIOD / 2);
    const moments = Array.from({ length: 12 }, (unused, index) => index * PERIOD / 12);
    const roundedShares = moments.map(time => spreadOverField(rounded, time) / reference);
    const blendedMiddle = spreadOverField(blended, PERIOD / 2) / reference;
    context.diagnostic(`${name}: amplitude against unlooped, rounded ${Math.min(...roundedShares).toFixed(3)} to ${Math.max(...roundedShares).toFixed(3)} over the loop, blended ${blendedMiddle.toFixed(3)} at mid-loop`);
    assert.ok(Math.min(...roundedShares) > 0.9 && Math.max(...roundedShares) < 1.1, `${name}: the rounded amplitude leaves 0.9 to 1.1 of the unlooped one: ${roundedShares.map(share => share.toFixed(3))}`);
    assert.ok(blendedMiddle < 0.85, `${name}: a blend of two moments is expected to flatten mid-loop; it kept ${blendedMiddle}`);
  }
});

test('a blended loop repeats a wind sway with fixed unrelated frequencies and keeps its seam as smooth as any other frame step', () => {
  const looped = (time) => loopBlend(grassSway, time, PERIOD);
  assert.ok(Math.abs(looped(0) - looped(PERIOD)) < 1e-12, 'the sway at T must equal the sway at 0');
  assert.ok(Math.abs(looped(1.3) - looped(1.3 + 2 * PERIOD)) < 1e-9, 'the sway must repeat over several periods');
  assert.ok(seamStep(looped) <= largestFrameStep(looped) * 1.01, `seam step ${seamStep(looped)} exceeds the largest frame step ${largestFrameStep(looped)}`);
  // Without the loop the sway does not come back after T: the seam would jump.
  assert.ok(Math.abs(grassSway(0) - grassSway(PERIOD)) > 0.01, 'the control sway should differ at 0 and T');
});

test('the blend weight is a smoothstep from 0 to 1 over the loop, so the seam is smooth in value and speed', () => {
  assert.equal(loopBlendWeight(0, PERIOD), 0);
  assert.equal(loopBlendWeight(PERIOD / 2, PERIOD), 0.5);
  assert.ok(loopBlendWeight(PERIOD - 1e-6, PERIOD) > 0.999999);
  assert.ok(loopBlendWeight(1e-3, PERIOD) < 1e-6, 'the weight must start flat');
  // The gain the fog shader applies: none at the ends, and the lost 0.71 of the spread put back in the middle.
  assert.equal(loopBlendGain(0), 1);
  assert.equal(loopBlendGain(1), 1);
  assert.ok(Math.abs(loopBlendGain(0.5) - Math.SQRT2) < 1e-12);
  assert.equal(loopPhaseTime(-1, PERIOD), PERIOD - 1);
});

// The streak position of src/rain.js (streak vertex shader), one axis.
function streakPosition(seed, velocity, span, time) {
  const value = seed + velocity * time / span;
  return value - Math.floor(value);
}

function circularDistance(first, second) {
  const difference = Math.abs(first - second) % 1;
  return Math.min(difference, 1 - difference);
}

test('rain velocities snap to whole trips through the rain volume, so every drop is back in place at T', () => {
  const rain = resolveRain({ intensity: 0.8 });
  const motion = loopRainMotion(rain, PERIOD);
  const [width, height, depth] = rain.volume;
  const axes = [[motion.wind[0], width], [-motion.speed, height], [motion.wind[1], depth]];
  for (const [velocity, span] of axes) {
    const trips = velocity * PERIOD / span;
    assert.ok(Math.abs(trips - Math.round(trips)) < 1e-9, `velocity ${velocity} over ${span} m makes ${trips} trips in a loop`);
    for (const seed of [0.07, 0.41, 0.93]) assert.ok(circularDistance(streakPosition(seed, velocity, span, 0), streakPosition(seed, velocity, span, PERIOD)) < 1e-9);
  }
  assert.ok(motion.speed > 0, 'rain must still fall');
  // The default 16 m/s fall through 18 m does not close in 6 s.
  assert.ok(circularDistance(streakPosition(0.41, -rain.speed, height, 0), streakPosition(0.41, -rain.speed, height, PERIOD)) > 0.01);
});

test('rain splashes repeat: the splash rhythm fits a whole number of cycles and the cycle hash wraps with them', () => {
  const motion = loopRainMotion(resolveRain({}), PERIOD);
  assert.equal(motion.splashCycles, Math.round(RAIN_SPLASH_RATE * PERIOD));
  const cycleAt = (time, seed) => Math.floor(time * motion.splashRate + seed) % motion.splashCycles;
  const ageAt = (time, seed) => {
    const timeline = time * motion.splashRate + seed;
    return timeline - Math.floor(timeline);
  };
  for (const seed of [0.1, 0.55, 0.9]) {
    assert.equal(cycleAt(PERIOD, seed), cycleAt(0, seed));
    assert.ok(Math.abs(ageAt(PERIOD, seed) - ageAt(0, seed)) < 1e-9);
  }
  // The unlooped rate of 2.6 cycles per second leaves the splashes 0.6 of a cycle off after 6 s.
  const unloopedAge = (time) => (time * RAIN_SPLASH_RATE + 0.1) % 1;
  assert.ok(Math.abs(unloopedAge(PERIOD) - unloopedAge(0)) > 0.1);
});

test('the fog flow period is snapped to divide the loop, so the two-phase flow of fog-shader.js repeats', () => {
  const flowPeriod = snapPeriod(2.3, PERIOD);
  assert.ok(Math.abs(PERIOD / flowPeriod - Math.round(PERIOD / flowPeriod)) < 1e-12);
  // The phase and the blend of flowedNoise in fog-shader.js.
  const flow = (time) => {
    const first = (time / flowPeriod) % 1;
    return [first, Math.abs(2 * first - 1)];
  };
  assert.deepEqual(flow(PERIOD).map(value => Math.round(value * 1e9)), flow(0).map(value => Math.round(value * 1e9)));
  assert.ok(Math.abs((PERIOD / 2.3) % 1) > 0.1, 'the unsnapped period does not fit the loop');
});

test('frequency, velocity and period snapping keep sign, keep zero still and never drop below one cycle', () => {
  const step = 2 * Math.PI / PERIOD;
  assert.equal(snapAngularFrequency(0.23, PERIOD), step);
  assert.equal(snapAngularFrequency(-4.7, PERIOD), -4 * step);
  assert.equal(snapAngularFrequency(0, PERIOD), 0);
  assert.equal(snapWrappingVelocity(1.2, 24, PERIOD), 0);
  assert.equal(snapWrappingVelocity(-16, 18, PERIOD, { minimumTurns: 1 }), -15);
  assert.equal(snapPeriod(100, PERIOD), PERIOD);
});

test('frame.loop is checked: no loop gives 0, a wrong shape or a length out of range throws', () => {
  assert.equal(loopSecondsOf({}), 0);
  assert.equal(loopSecondsOf({ loop: null }), 0);
  assert.equal(loopSecondsOf({ loop: { seconds: PERIOD } }), PERIOD);
  assert.throws(() => loopSecondsOf({ loop: { seconds: 0 } }), /frame\.loop\.seconds must be a number of seconds from 0\.5 to 600, got 0/);
  assert.throws(() => loopSecondsOf({ loop: { seconds: 601 } }), /frame\.loop\.seconds must be/);
  assert.throws(() => loopSecondsOf({ loop: {} }), /frame\.loop\.seconds must be/);
  assert.throws(() => loopSecondsOf({ loop: 6 }), /must be an object/);
});

test('loop.effects picks the effects that loop and leaves the others unlooped', () => {
  const frame = { loop: { seconds: PERIOD, effects: ['wind', 'fog'] } };
  assert.equal(loopSecondsOf(frame), PERIOD);
  assert.equal(loopSecondsOf(frame, 'wind'), PERIOD);
  assert.equal(loopSecondsOf(frame, 'fog'), PERIOD);
  for (const effect of ['water', 'rain', 'sky']) assert.equal(loopSecondsOf(frame, effect), 0, effect);
  for (const effect of LOOP_EFFECTS) assert.equal(loopSecondsOf({ loop: { seconds: PERIOD } }, effect), PERIOD, effect);
  assert.throws(() => loopSecondsOf({ loop: { seconds: PERIOD, effects: ['smoke'] } }), /frame\.loop\.effects must be a list of effects to loop from wind, water, fog, rain, sky, got "smoke"/);
  assert.throws(() => loopSecondsOf({ loop: { seconds: PERIOD, effects: 'wind' } }), /frame\.loop\.effects must be a list/);
});

test('the clock helpers set the time and the loop length that the renderer programs read', () => {
  const calls = [];
  const backend = { uniform1f: (location, value) => calls.push([location, value]) };
  const uniforms = { time: 'time', wind: 'wind', loopSeconds: 'loop', waterLoopSeconds: 'water' };
  bindLoopClock(backend, uniforms, { time: 2, loop: { seconds: 6, effects: ['sky'] } }, 'sky');
  bindLoopClock(backend, uniforms, { loop: { seconds: 6, effects: ['sky'] } }, 'wind');
  assert.deepEqual(calls, [['time', 2], ['loop', 6], ['time', 0], ['loop', 0]]);
  calls.length = 0;
  bindSceneLoopClock(backend, uniforms, { time: 1.5, loop: { seconds: 4, effects: ['water'] } }, 0.7);
  assert.deepEqual(calls, [['time', 1.5], ['loop', 0], ['water', 4], ['wind', 0.7]]);
  calls.length = 0;
  bindSwayClock(backend, uniforms, { time: 3, strength: 0.4, loopSeconds: 8 });
  assert.deepEqual(calls, [['time', 3], ['wind', 0.4], ['loop', 8]]);
});
