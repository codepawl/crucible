import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { MAX_KEYS_PER_TRACK as HANDLE_MAX_KEYS, MAX_TRACKS as HANDLE_MAX_TRACKS } from '../src/animation-key-handles.js';
import {
  blendToNeighbourKeys,
  breakdownKeys,
  MAX_KEYS_PER_TRACK,
  MAX_TRACKS,
  pushKeys,
  relaxKeys,
} from '../src/animation-key-inbetweens.js';
import { loadKeyInbetweens } from '../src/mesh.js';

function scalarTrack(times, values, extra = {}) {
  return {
    id: 'n',
    property: 'value',
    interpolation: 'LINEAR',
    keyframes: times.map((time, index) => ({ time, value: values[index] })),
    ...extra,
  };
}

function valuesOf(result, trackIndex = 0) {
  return result.tracks[trackIndex].keyframes.map(key => key.value);
}

function close(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

function aboutY(degrees) {
  const half = (degrees * Math.PI) / 360;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function degreesAboutY(quaternion) {
  assert.ok(Math.abs(quaternion[0]) < 1e-6 && Math.abs(quaternion[2]) < 1e-6, `not about y: ${quaternion}`);
  return (2 * Math.atan2(quaternion[1], quaternion[3]) * 180) / Math.PI;
}

function rotationTrack(degreesList, times, extra = {}) {
  return {
    id: 'arm',
    property: 'rotation',
    interpolation: 'LINEAR',
    keyframes: times.map((time, index) => ({ time, value: aboutY(degreesList[index]) })),
    ...extra,
  };
}

const PEAK = () => scalarTrack([0, 1, 2], [0, 10, 0]);
const SKEWED = () => scalarTrack([0, 1, 3], [0, 10, 12]);

test('the limits stay equal to the handle module and the loader returns the module', async () => {
  assert.equal(MAX_KEYS_PER_TRACK, HANDLE_MAX_KEYS);
  assert.equal(MAX_TRACKS, HANDLE_MAX_TRACKS);
  assert.equal(MAX_TRACKS, AGENT_SCENE_CAPABILITIES.motionLimits.maxTracks);
  const module = await loadKeyInbetweens();
  assert.equal(module.pushKeys, pushKeys);
  assert.equal(module.breakdownKeys, breakdownKeys);
});

test('breakdownKeys inserts lerp(previous, next, factor) at the time', () => {
  const half = breakdownKeys([PEAK()], { time: 1.5 });
  assert.deepEqual(half.tracks[0].keyframes.map(key => key.time), [0, 1, 1.5, 2]);
  assert.deepEqual(valuesOf(half), [0, 10, 5, 0]);
  assert.deepEqual(half.report, { insertedKeys: 1, overwrittenKeys: 0 });
  assert.deepEqual(valuesOf(breakdownKeys([PEAK()], { time: 1.5, factor: 0.25 })), [0, 10, 7.5, 0]);
  assert.deepEqual(valuesOf(breakdownKeys([PEAK()], { time: 0.5, factor: 0.25 })), [0, 2.5, 10, 0]);
  assert.deepEqual(valuesOf(breakdownKeys([PEAK()], { time: 0.5 })), [0, 5, 10, 0]);
});

test('breakdownKeys factor 0 and 1 give the neighbours and overshoot goes past them', () => {
  assert.deepEqual(valuesOf(breakdownKeys([SKEWED()], { time: 2, factor: 0 })), [0, 10, 10, 12]);
  assert.deepEqual(valuesOf(breakdownKeys([SKEWED()], { time: 2, factor: 1 })), [0, 10, 12, 12]);
  assert.deepEqual(valuesOf(breakdownKeys([SKEWED()], { time: 2, factor: 1.5 })), [0, 10, 13, 12]);
  assert.deepEqual(valuesOf(breakdownKeys([SKEWED()], { time: 2, factor: -0.5 })), [0, 10, 9, 12]);
});

test('breakdownKeys on a key time overwrites that key from its neighbours and keeps its other fields', () => {
  const track = scalarTrack([0, 1, 2], [0, 10, 4], { keyframes: [
    { time: 0, value: 0 },
    { time: 1, value: 10, easing: 'quadIn' },
    { time: 2, value: 4 },
  ] });
  const result = breakdownKeys([track], { time: 1 });
  assert.deepEqual(result.tracks[0].keyframes[1], { time: 1, value: 2, easing: 'quadIn' });
  assert.deepEqual(result.report, { insertedKeys: 0, overwrittenKeys: 1 });
});

test('breakdownKeys works on vector values and a rotation between identity and 90 degrees about y is 45 degrees', () => {
  const move = { id: 'lamp', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 8, -2] }] };
  assert.deepEqual(breakdownKeys([move], { time: 1, factor: 0.25 }).tracks[0].keyframes[1].value, [1, 2, -0.5]);
  const turn = rotationTrack([0, 90], [0, 1]);
  const half = breakdownKeys([turn], { time: 0.5 }).tracks[0].keyframes[1].value;
  close(degreesAboutY(half), 45, 1e-6);
  close(Math.hypot(...half), 1, 1e-9);
  close(degreesAboutY(breakdownKeys([turn], { time: 0.5, factor: 0.25 }).tracks[0].keyframes[1].value), 22.5, 1e-6);
});

test('breakdownKeys takes the shortest arc when the second key is the negated quaternion', () => {
  const second = aboutY(90).map(part => -part);
  const track = { id: 'arm', property: 'rotation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: aboutY(0) }, { time: 1, value: second }] };
  close(degreesAboutY(breakdownKeys([track], { time: 0.5 }).tracks[0].keyframes[1].value), 45, 1e-6);
});

test('breakdownKeys adds an automatic handle to a new key of a spline track and refreshes its neighbours', () => {
  const track = {
    id: 'n',
    property: 'value',
    interpolation: 'CUBICSPLINE',
    keyframes: [
      { time: 0, value: 0, inTangent: 0, outTangent: 0, handleType: 'auto' },
      { time: 1, value: 10, inTangent: 7, outTangent: 7, handleType: 'free' },
      { time: 2, value: 0, inTangent: 0, outTangent: 0, handleType: 'auto' },
      { time: 3, value: 6, inTangent: 0, outTangent: 0, handleType: 'auto' },
    ],
  };
  const { keyframes } = breakdownKeys([track], { time: 2.5, selection: [{ id: 'n', property: 'value' }] }).tracks[0];
  assert.deepEqual(keyframes.map(key => key.time), [0, 1, 2, 2.5, 3]);
  assert.equal(keyframes[3].value, 3);
  assert.equal(keyframes[3].handleType, 'auto');
  close(keyframes[3].inTangent, 6);
  close(keyframes[3].outTangent, 6);
  close(keyframes[2].outTangent, (3 - 10) / 1.5);
  assert.equal(keyframes[1].inTangent, 7);
});

test('breakdownKeys leaves tracks outside the selection byte for byte', () => {
  const other = { id: 'lamp', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 2, value: [1, 1, 1] }, { time: 0, value: [0, 0, 0] }] };
  const result = breakdownKeys([PEAK(), other], { time: 1.5, selection: [{ id: 'n', property: 'value' }] });
  assert.equal(JSON.stringify(result.tracks[1]), JSON.stringify(other));
  assert.equal(result.tracks[0].keyframes.length, 4);
});

test('breakdownKeys refuses a time outside the keys, at the ends, or on a one key track, naming what to pass', () => {
  assert.throws(() => breakdownKeys([PEAK()], { time: 0 }), /breakdownKeys: time 0 is not between two keys.*after 0 and before 2/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 2 }), /not between two keys/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 3 }), /not between two keys/);
  assert.throws(() => breakdownKeys([scalarTrack([1], [4])], { time: 1 }), /not between two keys/);
  assert.throws(() => breakdownKeys([PEAK()], { time: -1 }), /time must be a time in seconds of 0 or more/);
  assert.throws(() => breakdownKeys([PEAK()], {}), /time must be/);
});

test('breakdownKeys refuses a factor out of range and a track at the key limit', () => {
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, factor: 1.6 }), /factor must be a number from -0.5 to 1.5.*got 1.6/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, factor: Number.NaN }), /factor must be/);
  const times = Array.from({ length: MAX_KEYS_PER_TRACK }, (unused, index) => index);
  const full = scalarTrack(times, times);
  assert.throws(() => breakdownKeys([full], { time: 0.5 }), /already has 256 keys/);
});

test('breakdownKeys refuses a selection that names no track or carries times', () => {
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, selection: [{ id: 'x', property: 'value' }] }), /selection\[0\] names "x" "value", which tracks does not hold; pass one of: n value/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, selection: [] }), /selection must be a non-empty list/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, selection: [{ id: 'n', property: 'value', times: [1] }] }), /times is not used by breakdownKeys/);
});

test('pushKeys moves the middle key away from the line between its neighbours', () => {
  assert.deepEqual(valuesOf(pushKeys([PEAK()], { factor: 1 })), [0, 20, 0]);
  assert.deepEqual(valuesOf(pushKeys([PEAK()], { factor: 0.5 })), [0, 15, 0]);
  assert.deepEqual(valuesOf(pushKeys([PEAK()], { factor: 0 })), [0, 10, 0]);
});

test('the line is measured at the key time, so uneven spacing changes the result', () => {
  // line at t=1 between (0,0) and (3,12) is 4
  assert.deepEqual(valuesOf(pushKeys([SKEWED()], { factor: 1 })), [0, 16, 12]);
  assert.deepEqual(valuesOf(relaxKeys([SKEWED()], { factor: 0.5 })), [0, 7, 12]);
  assert.deepEqual(valuesOf(relaxKeys([SKEWED()], { factor: 1 })), [0, 4, 12]);
});

test('relaxKeys moves toward the line and reports ends', () => {
  const result = relaxKeys([PEAK()], { factor: 0.5 });
  assert.deepEqual(valuesOf(result), [0, 5, 0]);
  assert.deepEqual(result.report, { changedKeys: 1, skippedEndKeys: 2 });
  assert.deepEqual(valuesOf(relaxKeys([PEAK()], { factor: 1 })), [0, 0, 0]);
});

test('end keys stay untouched and a track with two keys is all ends', () => {
  const long = scalarTrack([0, 1, 2, 3], [5, 10, 2, 9]);
  const pushed = pushKeys([long], { factor: 1 });
  assert.equal(pushed.tracks[0].keyframes[0].value, 5);
  assert.equal(pushed.tracks[0].keyframes[3].value, 9);
  // key 1: line from (0,5) to (2,2) at 1 is 3.5; 3.5 + 6.5*2 = 16.5. key 2: line (1,10)-(3,9) at 2 is 9.5; 9.5 + (2-9.5)*2 = -5.5
  assert.deepEqual(valuesOf(pushed), [5, 16.5, -5.5, 9]);
  assert.deepEqual(pushed.report, { changedKeys: 2, skippedEndKeys: 2 });
  const two = pushKeys([scalarTrack([0, 1], [1, 2])], { factor: 1 });
  assert.deepEqual(two.report, { changedKeys: 0, skippedEndKeys: 2 });
});

test('push reads neighbours from the input, not from keys it already moved', () => {
  const row = scalarTrack([0, 1, 2, 3], [0, 4, 0, 0]);
  // key 1 line (0,0)-(2,0) = 0 -> 8; key 2 line (1,4)-(3,0) at 2 is 2 -> 2 + (0-2)*2 = -2 (from the original 4, not 8)
  assert.deepEqual(valuesOf(pushKeys([row], { factor: 1 })), [0, 8, -2, 0]);
});

test('selection limits push and relax to the named keys and tracks', () => {
  const row = scalarTrack([0, 1, 2, 3, 4], [0, 4, 0, 4, 0]);
  const other = scalarTrack([0, 1, 2], [0, 1, 0], { id: 'o' });
  const result = pushKeys([row, other], { factor: 1, selection: [{ id: 'n', property: 'value', times: [3] }] });
  assert.deepEqual(valuesOf(result, 0), [0, 4, 0, 8, 0]);
  assert.equal(JSON.stringify(result.tracks[1]), JSON.stringify(other));
  assert.deepEqual(result.report, { changedKeys: 1, skippedEndKeys: 0 });
  const both = relaxKeys([row], { factor: 1, selection: [{ id: 'n', property: 'value', times: [1] }, { id: 'n', property: 'value', times: [3] }] });
  assert.deepEqual(valuesOf(both), [0, 0, 0, 0, 0]);
  const whole = relaxKeys([row], { factor: 1, selection: [{ id: 'n', property: 'value', times: [1] }, { id: 'n', property: 'value' }] });
  // the middle key relaxes to the line between its original neighbours (4 and 4), not to a moved one
  assert.deepEqual(valuesOf(whole), [0, 0, 4, 0, 0]);
});

test('selection naming an end key counts it as skipped', () => {
  const result = pushKeys([PEAK()], { factor: 1, selection: [{ id: 'n', property: 'value', times: [0, 2] }] });
  assert.deepEqual(valuesOf(result), [0, 10, 0]);
  assert.deepEqual(result.report, { changedKeys: 0, skippedEndKeys: 2 });
});

test('push and relax on a rotation track scale the angle to the line of the neighbours', () => {
  const track = rotationTrack([0, 40, 0], [0, 1, 2]);
  close(degreesAboutY(pushKeys([track], { factor: 1 }).tracks[0].keyframes[1].value), 80, 1e-6);
  close(degreesAboutY(pushKeys([track], { factor: 0.5 }).tracks[0].keyframes[1].value), 60, 1e-6);
  close(degreesAboutY(relaxKeys([track], { factor: 0.5 }).tracks[0].keyframes[1].value), 20, 1e-6);
  close(degreesAboutY(relaxKeys([track], { factor: 1 }).tracks[0].keyframes[1].value), 0, 1e-6);
  const slanted = rotationTrack([0, 40, 60], [0, 1, 2]);
  // the line at the middle is 30 degrees, the key sits 10 above it
  close(degreesAboutY(pushKeys([slanted], { factor: 1 }).tracks[0].keyframes[1].value), 50, 1e-6);
  close(degreesAboutY(relaxKeys([slanted], { factor: 1 }).tracks[0].keyframes[1].value), 30, 1e-6);
  close(Math.hypot(...pushKeys([slanted], { factor: 1 }).tracks[0].keyframes[1].value), 1, 1e-9);
});

test('blendToNeighbourKeys goes to the previous key at -1, the next at +1 and stays at 0', () => {
  const row = scalarTrack([0, 1, 2], [3, 10, 20]);
  assert.deepEqual(valuesOf(blendToNeighbourKeys([row], { factor: -1, selection: [{ id: 'n', property: 'value', times: [1] }] })), [3, 3, 20]);
  assert.deepEqual(valuesOf(blendToNeighbourKeys([row], { factor: 1, selection: [{ id: 'n', property: 'value', times: [1] }] })), [3, 20, 20]);
  assert.deepEqual(valuesOf(blendToNeighbourKeys([row], { factor: -0.5, selection: [{ id: 'n', property: 'value', times: [1] }] })), [3, 6.5, 20]);
  assert.deepEqual(valuesOf(blendToNeighbourKeys([row], { factor: 0.5, selection: [{ id: 'n', property: 'value', times: [1] }] })), [3, 15, 20]);
  const none = blendToNeighbourKeys([row], { factor: 0 });
  assert.deepEqual(valuesOf(none), [3, 10, 20]);
  assert.deepEqual(none.report, { changedKeys: 0, skippedEndKeys: 0 });
});

test('blend reads original neighbours and skips only the end with no neighbour on that side', () => {
  const row = scalarTrack([0, 1, 2], [3, 10, 20]);
  const back = blendToNeighbourKeys([row], { factor: -1 });
  assert.deepEqual(valuesOf(back), [3, 3, 10]);
  assert.deepEqual(back.report, { changedKeys: 2, skippedEndKeys: 1 });
  const forward = blendToNeighbourKeys([row], { factor: 1 });
  assert.deepEqual(valuesOf(forward), [10, 20, 20]);
  assert.deepEqual(forward.report, { changedKeys: 2, skippedEndKeys: 1 });
});

test('blend on a rotation track slerps toward the neighbour by the shortest arc', () => {
  const track = rotationTrack([0, 40, 90], [0, 1, 2]);
  close(degreesAboutY(blendToNeighbourKeys([track], { factor: 1, selection: [{ id: 'arm', property: 'rotation', times: [1] }] }).tracks[0].keyframes[1].value), 90, 1e-6);
  close(degreesAboutY(blendToNeighbourKeys([track], { factor: -0.5, selection: [{ id: 'arm', property: 'rotation', times: [1] }] }).tracks[0].keyframes[1].value), 20, 1e-6);
});

test('changed values refresh automatic handles but leave free handles and times alone', () => {
  const track = {
    id: 'n',
    property: 'value',
    interpolation: 'CUBICSPLINE',
    keyframes: [
      { time: 0, value: 0, inTangent: 0, outTangent: 0, handleType: 'auto' },
      { time: 1, value: 10, inTangent: 5, outTangent: 5, handleType: 'auto' },
      { time: 2, value: 0, inTangent: 9, outTangent: 9, handleType: 'free' },
      { time: 3, value: 4, inTangent: 0, outTangent: 0, handleType: 'auto' },
    ],
  };
  const { tracks } = pushKeys([track], { factor: 1, selection: [{ id: 'n', property: 'value', times: [1] }] });
  const keys = tracks[0].keyframes;
  assert.deepEqual(keys.map(key => key.time), [0, 1, 2, 3]);
  // key 1: line (0,0)-(2,0) = 0 -> 20; its auto slope is the chord of its neighbours, (0 - 0) / 2 = 0
  assert.equal(keys[1].value, 20);
  assert.equal(keys[1].inTangent, 0);
  assert.equal(keys[1].outTangent, 0);
  assert.equal(keys[2].inTangent, 9);
  assert.equal(keys[2].outTangent, 9);
  // key 3 is the last key, flat; key 0 flat
  assert.equal(keys[3].inTangent, 0);
});

test('inputs are not changed and results are the same bytes every time', () => {
  const tracks = [SKEWED(), rotationTrack([0, 40, 0], [0, 1, 2])];
  const before = JSON.stringify(tracks);
  const runs = [
    () => breakdownKeys(tracks, { time: 0.5, factor: 0.3 }),
    () => pushKeys(tracks, { factor: 1.5 }),
    () => relaxKeys(tracks, { factor: 0.25 }),
    () => blendToNeighbourKeys(tracks, { factor: -0.75 }),
  ];
  for (const run of runs) {
    const first = run();
    assert.equal(JSON.stringify(tracks), before);
    assert.equal(JSON.stringify(run()), JSON.stringify(first));
    assert.notEqual(first.tracks[0], tracks[0]);
  }
});

test('breakdown between keys that are not unit length gives the same rotation as unit keys', () => {
  const track = {
    id: 'q',
    property: 'rotation',
    interpolation: 'LINEAR',
    keyframes: [{ time: 0, value: [0, 0, 0, 2] }, { time: 1, value: [0, 1, 0, 1] }],
  };
  const half = breakdownKeys([track], { time: 0.5 }).tracks[0].keyframes[1].value;
  close(degreesAboutY(half), 45, 1e-6);
  close(Math.hypot(...half), 1, 1e-9);
});

test('push and relax with factor 0 keep every value and report no change', () => {
  const track = scalarTrack([0, 1, 2], [1, 0.1, 0]);
  for (const tool of [pushKeys, relaxKeys]) {
    const result = tool([track], { factor: 0 });
    assert.equal(result.report.changedKeys, 0);
    assert.deepEqual(valuesOf(result), [1, 0.1, 0]);
  }
});

test('every tool refuses an unknown option and lists the valid ones', () => {
  assert.throws(() => pushKeys([PEAK()], { factor: 1, foo: 1 }), /pushKeys: unknown option "foo"; pass selection, factor/);
  assert.throws(() => relaxKeys([PEAK()], { factor: 1, foo: 1 }), /relaxKeys: unknown option "foo"/);
  assert.throws(() => blendToNeighbourKeys([PEAK()], { factor: 1, foo: 1 }), /blendToNeighbourKeys: unknown option "foo"/);
  assert.throws(() => breakdownKeys([PEAK()], { time: 0.5, foo: 1 }), /breakdownKeys: unknown option "foo"; pass time, factor, selection/);
});

test('push, relax and blend refuse bad factors, selections and tracks with what to pass', () => {
  assert.throws(() => pushKeys([PEAK()], { factor: -1 }), /pushKeys: factor must be a number from 0 to 4/);
  assert.throws(() => pushKeys([PEAK()], {}), /factor must be/);
  assert.throws(() => relaxKeys([PEAK()], { factor: 1.5 }), /relaxKeys: factor must be a number from 0 to 1/);
  assert.throws(() => blendToNeighbourKeys([PEAK()], { factor: 2 }), /blendToNeighbourKeys: factor must be a number from -1 to 1/);
  assert.throws(() => pushKeys([PEAK()], { factor: 1, selection: [{ id: 'n', property: 'value', times: [0.5] }] }), /times names 0.5, which is not a key time of "n" value; pass one of: 0, 1, 2/);
  assert.throws(() => pushKeys([PEAK()], { factor: 1, selection: [{ id: 'n', property: 'value', times: [] }] }), /times must be a non-empty list/);
  assert.throws(() => pushKeys([PEAK()], { factor: 1, selection: [{ id: 'q', property: 'value' }] }), /which tracks does not hold/);
  assert.throws(() => pushKeys('nope', { factor: 1 }), /tracks must be the list of motion tracks/);
  assert.throws(() => pushKeys([{ id: 'n' }], { factor: 1 }), /tracks\[0\] must be a motion track/);
  assert.throws(() => pushKeys([scalarTrack([0, 1, 1], [0, 1, 2])], { factor: 1 }), /two keys at the same time \(1 s\)/);
  assert.throws(() => pushKeys([scalarTrack([0, 1, 2], [0, Number.NaN, 2])], { factor: 1 }), /keyframes\[1\] needs a finite time/);
});

test('blend and breakdown at factor 1 give the neighbour value exactly', () => {
  const track = scalarTrack([0, 1], [1, 0.1]);
  const blended = blendToNeighbourKeys([track], { factor: 1 });
  assert.equal(valuesOf(blended)[0], 0.1);
  const inserted = breakdownKeys([track], { time: 0.5, factor: 1 });
  assert.equal(valuesOf(inserted)[1], 0.1);
});
