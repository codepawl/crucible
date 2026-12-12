import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnimationClip, sampleAnimationClip } from '../src/animation.js';
import { loadSimKeyBake } from '../src/mesh.js';

const { bakePointsToKeys, bakeInstancesToKeys, BAKE_KEY_LIMITS } = await loadSimKeyBake();

const quarterTurns = angles => angles.map(degrees => {
  const half = (degrees * Math.PI) / 360;
  return [0, 0, Math.sin(half), Math.cos(half)];
});

function pointsAt(result, weights) {
  const positions = Float64Array.from(result.basePositions);
  result.morphTargets.forEach((target, slot) => {
    for (let index = 0; index < positions.length; index++) positions[index] += weights[slot] * target.positions[index];
  });
  return positions;
}

function replayPoints(result, time) {
  const clip = createAnimationClip({ duration: result.duration, tracks: result.tracks });
  const weights = sampleAnimationClip(clip, time).map(sample => sample.value);
  return pointsAt(result, weights);
}

function distanceBetween(first, second) {
  let worst = 0;
  for (let point = 0; point < first.length; point += 3) {
    worst = Math.max(worst, Math.hypot(first[point] - second[point], first[point + 1] - second[point + 1], first[point + 2] - second[point + 2]));
  }
  return worst;
}

test('a linear motion bakes to 2 keys with one morph target', () => {
  const frames = [0, 1, 2, 3, 4].map(step => [step, 0, 0, step + 1, 2, 0]);
  const result = bakePointsToKeys(frames, { framesPerSecond: 2 });
  assert.deepEqual(result.keyFrames, [0, 4]);
  assert.deepEqual(result.keyTimes, [0, 2]);
  assert.deepEqual(Array.from(result.basePositions), [0, 0, 0, 1, 2, 0]);
  assert.equal(result.morphTargets.length, 1);
  assert.deepEqual(Array.from(result.morphTargets[0].positions), [4, 0, 0, 4, 0, 0]);
  assert.deepEqual(result.tracks, [{
    target: 'baked.morph0',
    property: 'value',
    interpolation: 'LINEAR',
    keyframes: [{ time: 0, value: 0 }, { time: 2, value: 1 }],
  }]);
  assert.equal(result.duration, 2);
  assert.ok(result.maxError < 1e-12);
});

test('a bend keeps every frame at tolerance 0 and gives hand-computed hat weights', () => {
  const frames = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0]];
  const result = bakePointsToKeys(frames, { framesPerSecond: 1, target: 'sheet' });
  assert.deepEqual(result.keyFrames, [0, 1, 2, 3]);
  assert.deepEqual(result.morphTargets.map(target => Array.from(target.positions)), [[1, 0, 0], [1, 1, 0], [2, 1, 0]]);
  const keyed = result.tracks.map(track => [track.target, track.keyframes.map(key => [key.time, key.value])]);
  assert.deepEqual(keyed, [
    ['sheet.morph0', [[0, 0], [1, 1], [2, 0]]],
    ['sheet.morph1', [[1, 0], [2, 1], [3, 0]]],
    ['sheet.morph2', [[2, 0], [3, 1]]],
  ]);
  assert.equal(result.maxError, 0);
});

test('tolerance decides which frames drop and maxError is the distance of the worst one', () => {
  const frames = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0]];
  const worstDrop = Math.sqrt(2) / 3;
  const loose = bakePointsToKeys(frames, { tolerance: 0.5 });
  assert.deepEqual(loose.keyFrames, [0, 3]);
  assert.ok(Math.abs(loose.maxError - worstDrop) < 1e-12);
  const tight = bakePointsToKeys(frames, { tolerance: 0.4 });
  assert.deepEqual(tight.keyFrames, [0, 1, 2, 3]);
  assert.equal(tight.maxError, 0);
  const middle = bakePointsToKeys(frames, { tolerance: 0.6 });
  assert.deepEqual(middle.keyFrames, [0, 3]);
});

test('the reported error equals a brute-force replay of the kept frames', () => {
  const frames = [];
  for (let frame = 0; frame < 41; frame++) {
    const phase = frame * 0.3;
    frames.push([Math.sin(phase), phase * 0.1, 0, Math.cos(phase * 0.7), 1, Math.sin(phase * 1.3)]);
  }
  const result = bakePointsToKeys(frames, { tolerance: 0.05 });
  assert.ok(result.keyFrames.length > 2 && result.keyFrames.length < frames.length);
  let brute = 0;
  for (let frame = 0; frame < frames.length; frame++) {
    const after = result.keyFrames.find(candidate => candidate >= frame);
    const before = [...result.keyFrames].reverse().find(candidate => candidate <= frame);
    const along = after === before ? 0 : (frame - before) / (after - before);
    const replay = frames[before].map((value, axis) => value + (frames[after][axis] - value) * along);
    brute = Math.max(brute, distanceBetween(replay, frames[frame]));
  }
  // The float64 frames differ from the float32 output by rounding, so the exact check is in the stored-precision tests below.
  assert.ok(Math.abs(result.maxError - brute) < 1e-5);
  assert.ok(result.maxError <= 0.05);
});

test('the repo track sampler reproduces every original frame within tolerance', () => {
  const frames = [];
  for (let frame = 0; frame < 41; frame++) {
    const phase = frame * 0.3;
    frames.push([Math.sin(phase), phase * 0.1, 0, Math.cos(phase * 0.7), 1, Math.sin(phase * 1.3)]);
  }
  const result = bakePointsToKeys(frames, { tolerance: 0.05, framesPerSecond: 24 });
  frames.forEach((frame, index) => {
    const replay = replayPoints(result, index / 24);
    assert.ok(distanceBetween(replay, frame) <= 0.05 + 1e-5, `frame ${index}`);
  });
  result.keyFrames.forEach(index => {
    assert.ok(distanceBetween(replayPoints(result, index / 24), frames[index]) < 1e-5);
  });
});

test('framesPerSecond sets the key times and accepts typed arrays', () => {
  const frames = [new Float32Array([0, 0, 0]), new Float32Array([1, 0, 0]), new Float32Array([2, 0, 0])];
  const result = bakePointsToKeys(frames, { framesPerSecond: 4 });
  assert.equal(result.duration, 0.5);
  assert.deepEqual(result.keyTimes, [0, 0.5]);
});

test('a bake does not change its input and gives the same result twice', () => {
  const frames = [[0, 0, 0, 1, 1, 1], [1, 0, 0, 1, 2, 1], [1, 1, 0, 3, 2, 1]];
  const before = JSON.stringify(frames);
  const first = bakePointsToKeys(frames, { tolerance: 0.1 });
  assert.equal(JSON.stringify(frames), before);
  assert.deepEqual(bakePointsToKeys(frames, { tolerance: 0.1 }), first);
});

test('points refuse bad input with a message that says what to pass', () => {
  const frame = [0, 0, 0];
  assert.throws(() => bakePointsToKeys('x'), /frames must be an array/);
  assert.throws(() => bakePointsToKeys([frame]), /at least 2 frames/);
  assert.throws(() => bakePointsToKeys([frame, [0, 0, 0, 1, 1, 1]]), /frames\[1\] has 6 numbers but frames\[0\] has 3.*same point count/);
  assert.throws(() => bakePointsToKeys([frame, [0, NaN, 0]]), /frames\[1\]\[1\] is NaN/);
  assert.throws(() => bakePointsToKeys([frame, [0, 'a', 0]]), /frames\[1\]\[1\] is a/);
  assert.throws(() => bakePointsToKeys([[0, 0], [0, 0]]), /multiple of 3/);
  assert.throws(() => bakePointsToKeys([[], []]), /multiple of 3/);
  assert.throws(() => bakePointsToKeys([frame, frame], { tolerance: -1 }), /tolerance must be a finite number of 0 or more/);
  assert.throws(() => bakePointsToKeys([frame, frame], { tolerance: NaN }), /tolerance/);
  assert.throws(() => bakePointsToKeys([frame, frame], { framesPerSecond: 0 }), /framesPerSecond/);
  assert.throws(() => bakePointsToKeys([frame, frame], { target: '' }), /target/);
  assert.throws(() => bakePointsToKeys([frame, frame], 5), /options must be an object/);
});

test('points refuse too many frames, points and samples', () => {
  const tooManyFrames = Array.from({ length: BAKE_KEY_LIMITS.frames + 1 }, () => [0, 0, 0]);
  assert.throws(() => bakePointsToKeys(tooManyFrames), new RegExp(`at most ${BAKE_KEY_LIMITS.frames} frames`));
  const tooManyPoints = new Float32Array((BAKE_KEY_LIMITS.points + 1) * 3);
  assert.throws(() => bakePointsToKeys([tooManyPoints, tooManyPoints]), /at most 100000 points/);
  const wide = new Float32Array(60_000 * 3);
  const longRun = Array.from({ length: 20 }, () => wide);
  assert.throws(() => bakePointsToKeys(longRun), /frames times points/);
});

test('points name the tolerance to raise when more keys than a mesh stores are needed', () => {
  const frames = Array.from({ length: 300 }, (_, frame) => [Math.sin(frame * 2.1) * 5, 0, 0]);
  assert.throws(() => bakePointsToKeys(frames), /needs more than 256 morph targets at tolerance 0.*Raise tolerance to [\d.e+-]+ or more/);
  const reduced = bakePointsToKeys(frames, { tolerance: 8 });
  assert.ok(reduced.morphTargets.length <= 256);
});

test('a linear instance motion bakes to 2 keys per channel and reports a zero error', () => {
  const frames = [0, 1, 2, 3, 4].map(step => [{
    translation: [step, 2 * step, 0],
    rotation: quarterTurns([22.5 * step])[0],
    scale: [1 + step, 1, 1],
  }]);
  const result = bakeInstancesToKeys(frames, { framesPerSecond: 4, tolerance: 0, angleTolerance: 0 });
  assert.deepEqual(result.tracks.map(track => [track.target, track.property, track.keyframes.length]), [
    ['baked.0', 'translation', 2],
    ['baked.0', 'rotation', 2],
    ['baked.0', 'scale', 2],
  ]);
  const translation = result.tracks[0].keyframes;
  assert.deepEqual(translation, [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [4, 8, 0] }]);
  assert.deepEqual(result.tracks[2].keyframes[1].value, [5, 1, 1]);
  const half = Math.sin(Math.PI / 4);
  assert.ok(Math.abs(result.tracks[1].keyframes[1].value[2] - half) < 1e-12);
  assert.ok(Math.abs(result.tracks[1].keyframes[1].value[3] - half) < 1e-12);
  assert.equal(result.keyCount, 6);
  assert.ok(result.maxPositionError < 1e-12 && result.maxScaleError < 1e-12 && result.maxAngleError < 1e-12);
});

test('instance tolerance drops a hand-computed frame and reports its position error', () => {
  const frames = [[0, 0, 0], [1, 0, 0], [1, 2, 0]].map(translation => [{ translation }]);
  const exact = bakeInstancesToKeys(frames, { tolerance: 1 });
  assert.equal(exact.tracks[0].keyframes.length, 3);
  const loose = bakeInstancesToKeys(frames, { tolerance: 1.2 });
  assert.equal(loose.tracks[0].keyframes.length, 2);
  assert.ok(Math.abs(loose.maxPositionError - Math.sqrt(1.25)) < 1e-12);
});

test('rotation error is an angle in radians and follows angleTolerance, not tolerance', () => {
  const frames = quarterTurns([0, 90, 0]).map(rotation => [{ rotation }]);
  const byLength = bakeInstancesToKeys(frames, { tolerance: 100, angleTolerance: 1 });
  assert.equal(byLength.tracks[1].keyframes.length, 3);
  const byAngle = bakeInstancesToKeys(frames, { tolerance: 0, angleTolerance: 2 });
  assert.equal(byAngle.tracks[1].keyframes.length, 2);
  assert.ok(Math.abs(byAngle.maxAngleError - Math.PI / 2) < 1e-12);
});

test('a quaternion and its negative are the same rotation to the bake', () => {
  const [first, second] = quarterTurns([0, 40]);
  const flipped = second.map(value => -value);
  const frames = [first, flipped, first].map(rotation => [{ rotation }]);
  const result = bakeInstancesToKeys(frames, { angleTolerance: 0.001 });
  const direct = bakeInstancesToKeys([first, second, first].map(rotation => [{ rotation }]), { angleTolerance: 0.001 });
  assert.ok(Math.abs(result.maxAngleError - direct.maxAngleError) < 1e-12);
});

test('replaying instance tracks through the repo sampler stays within tolerance of every frame', () => {
  const frames = [];
  for (let frame = 0; frame < 31; frame++) {
    frames.push([0, 1, 2].map(index => ({
      translation: [Math.sin(frame * 0.4 + index), frame * 0.05, index],
      rotation: quarterTurns([frame * 5 + index * 20])[0],
      scale: [1 + 0.5 * Math.sin(frame * 0.3), 1, 1 + index * 0.1],
    })));
  }
  const options = { framesPerSecond: 30, tolerance: 0.03, angleTolerance: 0.03 };
  const result = bakeInstancesToKeys(frames, options);
  assert.ok(result.keyCount < 9 * 31);
  const clip = createAnimationClip({ duration: result.duration, tracks: result.tracks });
  frames.forEach((frame, index) => {
    const samples = sampleAnimationClip(clip, index / 30);
    frame.forEach((placement, instance) => {
      const read = property => samples.find(sample => sample.target === `baked.${instance}` && sample.property === property).value;
      assert.ok(Math.hypot(...read('translation').map((value, axis) => value - placement.translation[axis])) <= 0.03 + 1e-9);
      assert.ok(Math.hypot(...read('scale').map((value, axis) => value - placement.scale[axis])) <= 0.03 + 1e-9);
      const dot = read('rotation').reduce((total, value, axis) => total + value * placement.rotation[axis], 0);
      assert.ok(2 * Math.acos(Math.min(1, Math.abs(dot))) <= 0.03 + 1e-6);
    });
  });
  assert.ok(result.maxPositionError <= 0.03 && result.maxAngleError <= 0.03 && result.maxScaleError <= 0.03);
});

test('instances accept a set of positions, rotations and scales like the instance functions return', () => {
  const frames = [0, 1, 2].map(step => ({
    positions: new Float32Array([step, 0, 0, 0, step, 0]),
    rotations: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
    scales: new Float32Array([1, 1, 1, 2, 2, 2]),
  }));
  const result = bakeInstancesToKeys(frames);
  assert.equal(result.instanceCount, 2);
  assert.deepEqual(result.tracks[3].keyframes, [{ time: 0, value: [0, 0, 0] }, { time: 2 / 30, value: [0, 2, 0] }]);
  assert.equal(result.tracks[3].target, 'baked.1');
});

test('instances refuse changing counts, NaN, zero rotations, negative scale and oversize input', () => {
  const one = [{ translation: [0, 0, 0] }];
  const two = [{ translation: [0, 0, 0] }, { translation: [1, 0, 0] }];
  assert.throws(() => bakeInstancesToKeys([one, two]), /frames\[1\] has 2 instances but frames\[0\] has 1/);
  assert.throws(() => bakeInstancesToKeys([one, [{ translation: [0, NaN, 0] }]]), /frames\[1\]\[0\]\.translation\[1\] is NaN/);
  assert.throws(() => bakeInstancesToKeys([one, [{ rotation: [0, 0, 0, 0] }]]), /zero quaternion/);
  assert.throws(() => bakeInstancesToKeys([one, [{ scale: [1, -1, 1] }]]), /scale is negative/);
  assert.throws(() => bakeInstancesToKeys([one, [{ translation: [0, 0] }]]), /translation needs 3 numbers/);
  assert.throws(() => bakeInstancesToKeys([one]), /at least 2 frames/);
  assert.throws(() => bakeInstancesToKeys([[], []]), /at least 1 instance/);
  const crowd = Array.from({ length: BAKE_KEY_LIMITS.instances + 1 }, () => ({}));
  assert.throws(() => bakeInstancesToKeys([crowd, crowd]), /at most 10000 instances/);
  const tooManyFrames = Array.from({ length: BAKE_KEY_LIMITS.frames + 1 }, () => one);
  assert.throws(() => bakeInstancesToKeys(tooManyFrames), /at most 2000 frames/);
  const wide = Array.from({ length: 9000 }, () => ({}));
  assert.throws(() => bakeInstancesToKeys(Array.from({ length: 150 }, () => wide)), /frames times instances/);
});

test('a cloth sized bake finishes well inside its bound', () => {
  const pointCount = 4000;
  const frames = Array.from({ length: 250 }, (_, frame) => {
    const positions = new Float32Array(pointCount * 3);
    for (let point = 0; point < pointCount; point++) {
      positions[point * 3] = point * 0.01;
      positions[point * 3 + 1] = Math.sin(frame * 0.2 + point * 0.05) * 0.1;
    }
    return positions;
  });
  const start = performance.now();
  const result = bakePointsToKeys(frames, { tolerance: 0.01 });
  const milliseconds = performance.now() - start;
  assert.ok(result.keyFrames.length >= 2);
  // About 0.25 s locally; the bound is 40 times that, for CI with coverage.
  assert.ok(milliseconds < 10_000, `took ${milliseconds} ms`);
});

function replayEveryFrame(result, frames, framesPerSecond) {
  let worst = 0;
  frames.forEach((frame, index) => {
    worst = Math.max(worst, distanceBetween(replayPoints(result, index / framesPerSecond), frame));
  });
  return worst;
}

const parabola = Array.from({ length: 120 }, (_, frame) => [frame * frame * 0.00137, 0.5, 0]);
const sine = Array.from({ length: 160 }, (_, frame) => [Math.sin(frame * 0.17) * 2.3, Math.cos(frame * 0.11), 0.3]);
const farFromOrigin = Array.from({ length: 160 }, (_, frame) => [1000 + Math.sin(frame * 0.2) * 3, 1000.37, 999.61 + frame * 0.013]);

for (const [name, frames] of [['a parabola', parabola], ['a sine', sine], ['coordinates near 1000', farFromOrigin]]) {
  test(`the reported error is the replay of the stored float32 data for ${name} and stays within tolerance`, () => {
    for (const tolerance of [0.01, 0.05, 0.3]) {
      const result = bakePointsToKeys(frames, { tolerance });
      assert.ok(result.keyFrames.length < frames.length, `tolerance ${tolerance} should drop frames`);
      const replayed = replayEveryFrame(result, frames, 30);
      assert.ok(Math.abs(replayed - result.maxError) < 1e-12, `tolerance ${tolerance}: replay ${replayed}, reported ${result.maxError}`);
      assert.ok(result.maxError <= tolerance, `tolerance ${tolerance}: reported ${result.maxError}`);
      assert.ok(replayed <= tolerance, `tolerance ${tolerance}: replay ${replayed}`);
    }
  });
}

test('a tolerance below what float32 holds keeps every frame needed and reports the true residual', () => {
  const result = bakePointsToKeys(parabola, { tolerance: 0 });
  assert.equal(result.keyFrames.length, parabola.length);
  assert.ok(result.maxError > 0 && result.maxError < 1e-5, `reported ${result.maxError}`);
  assert.ok(Math.abs(replayEveryFrame(result, parabola, 30) - result.maxError) < 1e-12);
  const far = bakePointsToKeys(farFromOrigin, { tolerance: 1e-9 });
  assert.equal(far.keyFrames.length, farFromOrigin.length);
  assert.ok(far.maxError > 1e-9 && far.maxError < 1e-3);
  assert.ok(Math.abs(replayEveryFrame(far, farFromOrigin, 30) - far.maxError) < 1e-12);
});

test('the tolerance an error names keeps a bake inside the 256 targets', () => {
  const frames = Array.from({ length: 600 }, (_, frame) => [Math.sin(frame * 2.1) * 5 + Math.sin(frame * 0.37), Math.cos(frame * 1.3), 0]);
  let advice = null;
  try {
    bakePointsToKeys(frames, { tolerance: 0.001 });
  } catch (error) {
    advice = Number(/Raise tolerance to ([\d.e+-]+) or more/.exec(error.message)?.[1]);
  }
  assert.ok(advice > 0.001, `advice ${advice}`);
  const result = bakePointsToKeys(frames, { tolerance: advice });
  assert.ok(result.morphTargets.length <= 256);
  assert.ok(result.maxError <= advice);
});

test('instances refuse a matrix or a placement without translation, rotation or scale', () => {
  const identityMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.throws(() => bakeInstancesToKeys([[identityMatrix], [identityMatrix]]), /frames\[0\]\[0\] must be \{ translation, rotation, scale \}.*pass \{ translation/);
  assert.throws(() => bakeInstancesToKeys([[Array.from(identityMatrix)], [Array.from(identityMatrix)]]), /must be \{ translation, rotation, scale \}/);
  assert.throws(() => bakeInstancesToKeys([[{ matrix: identityMatrix }], [{ matrix: identityMatrix }]]), /must be \{ translation, rotation, scale \}/);
  assert.throws(() => bakeInstancesToKeys([[{}], [{}]]), /must be \{ translation, rotation, scale \}/);
  assert.throws(() => bakeInstancesToKeys([[{ translation: [0, 0, 0] }], [null]]), /frames\[1\]\[0\] must be/);
  assert.equal(bakeInstancesToKeys([[{ scale: [1, 1, 1] }], [{ scale: [2, 1, 1] }]]).tracks.length, 3);
});

test('jittery input at the documented bounds refuses in a bounded time', () => {
  const frames = Array.from({ length: BAKE_KEY_LIMITS.frames }, (_, frame) => {
    const positions = new Float32Array(1500);
    positions.fill((frame % 2) * 0.01);
    return positions;
  });
  const start = performance.now();
  assert.throws(() => bakePointsToKeys(frames), /needs more than 256 morph targets/);
  const milliseconds = performance.now() - start;
  // About 0.3 s locally; the bound is 40 times that, for CI with coverage.
  assert.ok(milliseconds < 12_000, `took ${milliseconds} ms`);
});

test('a bake of 200,000 instance samples finishes in a bounded time', () => {
  const frames = Array.from({ length: BAKE_KEY_LIMITS.frames }, (_, frame) => Array.from({ length: 100 }, (_, index) => ({
    translation: [Math.sin(frame * 0.05 + index), frame * 0.001, index],
    rotation: quarterTurns([frame * 0.5 + index])[0],
    scale: [1 + 0.1 * Math.sin(frame * 0.03), 1, 1],
  })));
  const start = performance.now();
  const result = bakeInstancesToKeys(frames, { tolerance: 0.001, angleTolerance: 0.001 });
  const milliseconds = performance.now() - start;
  assert.equal(result.instanceCount, 100);
  assert.ok(result.maxPositionError <= 0.001);
  // About 0.3 s locally for 200,000 samples; the bound is 40 times that, for CI with coverage.
  assert.ok(milliseconds < 12_000, `took ${milliseconds} ms`);
});
