import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { createAnimationClip, sampleAnimationClip } from '../src/animation.js';
import { loadKeyHandles } from '../src/mesh.js';
import { MAX_KEYS_PER_TRACK } from '../src/motion-validation.js';
import {
  copyKeys,
  KEY_HANDLE_TYPES,
  MAX_KEYS_PER_TRACK as HANDLE_MAX_KEYS,
  MAX_TRACKS,
  moveKeyHandle,
  pasteKeys,
  refreshKeyHandles,
  setKeyHandleTypes,
  stripKeyHandleTypes,
} from '../src/animation-key-handles.js';

function scalarTrack(times, values, extra = {}) {
  return {
    kind: 'node',
    id: 'n',
    property: 'value',
    interpolation: 'CUBICSPLINE',
    keyframes: times.map((time, index) => ({ time, value: values[index], inTangent: 0, outTangent: 0 })),
    ...extra,
  };
}

function scalarValues(track, from, to, count) {
  const clip = createAnimationClip({ duration: 100, tracks: [{ target: track.id, property: track.property, interpolation: track.interpolation, keyframes: track.keyframes }] });
  const values = [];
  for (let index = 0; index <= count; index++) {
    values.push(sampleAnimationClip(clip, from + ((to - from) * index) / count)[0].value);
  }
  return values;
}

test('the limits stay equal to the motion limits and the lazy loader returns the module', async () => {
  assert.equal(HANDLE_MAX_KEYS, MAX_KEYS_PER_TRACK);
  assert.equal(MAX_TRACKS, AGENT_SCENE_CAPABILITIES.motionLimits.maxTracks);
  const module = await loadKeyHandles();
  assert.equal(module.pasteKeys, pasteKeys);
  assert.deepEqual(KEY_HANDLE_TYPES, ['free', 'aligned', 'vector', 'auto', 'auto_clamped']);
});

test('curves without a handle type sample byte for byte as before', () => {
  const spline = createAnimationClip({
    duration: 4,
    tracks: [{ target: 'a', property: 'value', interpolation: 'CUBICSPLINE', keyframes: [
      { time: 0, value: 0, inTangent: 0, outTangent: 2 },
      { time: 1, value: 3, inTangent: 1, outTangent: -1 },
      { time: 4, value: 1, inTangent: 0, outTangent: 0 },
    ] }],
  });
  const smooth = createAnimationClip({
    duration: 4,
    tracks: [{ target: 'b', property: 'translation', interpolation: 'SMOOTH', keyframes: [
      { time: 0, value: [0, 1, 2] }, { time: 2, value: [4, 3, 2] }, { time: 4, value: [1, 1, 1] },
    ] }],
  });
  const hash = createHash('sha256');
  for (let step = 0; step <= 32; step++) {
    hash.update(JSON.stringify([sampleAnimationClip(spline, step / 8), sampleAnimationClip(smooth, step / 8)]));
  }
  assert.equal(hash.digest('hex'), '4d79399c09f884172b86b523537faac9bd8836b2ef10a688d2febef5a9b4ce77');
});

test('a key that carries a handle type samples like the same key without it', () => {
  const plain = scalarTrack([0, 1, 2], [0, 1, 4]);
  const typed = setKeyHandleTypes(plain, { type: 'auto' });
  const stripped = stripKeyHandleTypes([typed])[0];
  assert.ok(typed.keyframes.every(key => key.handleType === 'auto'));
  assert.ok(stripped.keyframes.every(key => key.handleType === undefined));
  for (let step = 0; step <= 16; step++) {
    assert.deepEqual(scalarValues(typed, 0, 2, 16)[step], scalarValues(stripped, 0, 2, 16)[step]);
  }
});

test('auto points each handle through the two neighbours and is flat at the ends', () => {
  const track = setKeyHandleTypes(scalarTrack([0, 1, 2], [0, 1, 4]), { type: 'auto' });
  assert.deepEqual(track.keyframes.map(key => [key.inTangent, key.outTangent]), [[0, 0], [2, 2], [0, 0]]);
});

test('auto_clamped zeroes peaks, limits the slope to three times the smaller chord and keeps zig-zags inside their keys', () => {
  const rising = setKeyHandleTypes(scalarTrack([0, 1, 2, 3], [0, 1, 2, 10]), { type: 'auto_clamped' });
  assert.deepEqual(rising.keyframes.map(key => key.outTangent), [0, 1, 3, 0]);
  const zigzag = setKeyHandleTypes(scalarTrack([0, 1, 2, 3, 4, 5], [0, 7, 1, 9, 2, 8]), { type: 'auto_clamped' });
  assert.deepEqual(zigzag.keyframes.map(key => key.outTangent), [0, 0, 0, 0, 0, 0]);
  const steps = setKeyHandleTypes(scalarTrack([0, 1, 2, 3, 4, 5], [0, 0, 10, 10, 2, 2]), { type: 'auto_clamped' });
  const overshooting = setKeyHandleTypes(scalarTrack([0, 1, 2, 3, 4, 5], [0, 0, 10, 10, 2, 2]), { type: 'auto' });
  let worstAuto = 0;
  for (const track of [zigzag, steps]) {
    for (let index = 0; index < track.keyframes.length - 1; index++) {
      const low = Math.min(track.keyframes[index].value, track.keyframes[index + 1].value);
      const high = Math.max(track.keyframes[index].value, track.keyframes[index + 1].value);
      for (const value of scalarValues(track, track.keyframes[index].time, track.keyframes[index + 1].time, 1000)) {
        assert.ok(value >= low - 1e-12 && value <= high + 1e-12, `${value} outside ${low}..${high}`);
      }
    }
  }
  for (const value of scalarValues(overshooting, 0, 1, 1000)) worstAuto = Math.min(worstAuto, value);
  assert.ok(worstAuto < -0.1, 'plain auto dips below the key value, so the clamp test is sensitive');
});

test('vector keys give straight segments', () => {
  const track = setKeyHandleTypes(scalarTrack([0, 1, 3], [0, 2, 3]), { type: 'vector' });
  assert.deepEqual(track.keyframes.map(key => [key.inTangent, key.outTangent]), [[0, 2], [2, 0.5], [0.5, 0]]);
  for (const [from, to, start, end] of [[0, 1, 0, 2], [1, 3, 2, 3]]) {
    scalarValues(track, from, to, 200).forEach((value, index) => {
      const expected = start + ((end - start) * index) / 200;
      assert.ok(Math.abs(value - expected) < 1e-9, `${value} vs ${expected}`);
    });
  }
});

test('vector handles work on a three component track', () => {
  const track = { id: 'n', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [2, 4, -2] }] };
  const typed = setKeyHandleTypes(track, { type: 'vector' });
  assert.equal(typed.interpolation, 'CUBICSPLINE');
  assert.deepEqual(typed.keyframes[0].outTangent, [1, 2, -1]);
  assert.deepEqual(typed.keyframes[1].inTangent, [1, 2, -1]);
});

test('setting a type changes only the chosen keys and leaves free keys untouched', () => {
  const start = scalarTrack([0, 1, 2], [0, 5, 0]);
  start.keyframes[1].inTangent = 3;
  start.keyframes[1].outTangent = -4;
  const only = setKeyHandleTypes(start, { type: 'vector', times: [0] });
  assert.equal(only.keyframes[0].outTangent, 5);
  assert.equal(only.keyframes[1].handleType, undefined);
  const free = setKeyHandleTypes(start, { type: 'free', times: [1] });
  assert.deepEqual([free.keyframes[1].inTangent, free.keyframes[1].outTangent, free.keyframes[1].handleType], [3, -4, 'free']);
});

test('aligned keeps both handles on one line when one moves', () => {
  const start = scalarTrack([0, 1, 2], [0, 5, 0]);
  start.keyframes[1].inTangent = 1;
  start.keyframes[1].outTangent = 3;
  const aligned = setKeyHandleTypes(start, { type: 'aligned', times: [1] });
  assert.deepEqual([aligned.keyframes[1].inTangent, aligned.keyframes[1].outTangent], [2, 2]);
  const moved = moveKeyHandle(aligned, { time: 1, side: 'out', slope: -5 });
  assert.deepEqual([moved.keyframes[1].inTangent, moved.keyframes[1].outTangent, moved.keyframes[1].handleType], [-5, -5, 'aligned']);
  const free = moveKeyHandle(setKeyHandleTypes(start, { type: 'free', times: [1] }), { time: 1, side: 'in', slope: 9 });
  assert.deepEqual([free.keyframes[1].inTangent, free.keyframes[1].outTangent], [9, 3]);
  const fromAuto = moveKeyHandle(setKeyHandleTypes(start, { type: 'auto' }), { time: 1, side: 'in', slope: 7 });
  assert.deepEqual([fromAuto.keyframes[1].inTangent, fromAuto.keyframes[1].outTangent, fromAuto.keyframes[1].handleType], [7, 7, 'aligned']);
  const fromVector = moveKeyHandle(setKeyHandleTypes(start, { type: 'vector' }), { time: 1, side: 'out', slope: 7 });
  assert.deepEqual([fromVector.keyframes[1].inTangent, fromVector.keyframes[1].outTangent, fromVector.keyframes[1].handleType], [5, 7, 'free']);
});

test('refreshKeyHandles follows a moved value for automatic keys only', () => {
  const typed = setKeyHandleTypes(scalarTrack([0, 1, 2], [0, 1, 4]), { type: 'auto', times: [1] });
  typed.keyframes[2].value = 10;
  const refreshed = refreshKeyHandles(typed);
  assert.equal(refreshed.keyframes[1].outTangent, 5);
  assert.equal(refreshed.keyframes[0].outTangent, 0);
});

test('handle edits refuse bad input with what to pass', () => {
  const track = scalarTrack([0, 1], [0, 1]);
  assert.throws(() => setKeyHandleTypes(track, { type: 'smooth' }), /type must be one of free, aligned, vector, auto, auto_clamped/);
  assert.throws(() => setKeyHandleTypes(track, { type: 'auto', times: [0.5] }), /not a key time.*pass one of: 0, 1/);
  assert.throws(() => setKeyHandleTypes({ ...track, keyframes: [track.keyframes[0]] }, { type: 'auto' }), /at least two keyframes/);
  assert.throws(() => setKeyHandleTypes({ ...track, interpolation: 'LINEAR', keyframes: track.keyframes.map(key => ({ ...key, easing: 'easeInSine' })) }, { type: 'auto' }), /easing/);
  assert.throws(() => moveKeyHandle(track, { time: 0, side: 'up', slope: 1 }), /side must be/);
  assert.throws(() => moveKeyHandle(track, { time: 0, side: 'in', slope: [1, 2] }), /a finite number/);
  assert.throws(() => setKeyHandleTypes({ id: 'n' }, { type: 'auto' }), /motion track/);
});

function arms() {
  return [
    { kind: 'node', id: 'arm.L', property: 'rotation', interpolation: 'LINEAR', keyframes: [
      { time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0.1, 0.2, 0.3, 0.9] }, { time: 2, value: [0, 0, 0, 1] },
    ] },
    { kind: 'node', id: 'arm.L', property: 'translation', interpolation: 'LINEAR', keyframes: [
      { time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 2, 3] }, { time: 2, value: [2, 2, 2] },
    ] },
    { kind: 'node', id: 'arm.R', property: 'translation', interpolation: 'LINEAR', keyframes: [
      { time: 0, value: [9, 9, 9] }, { time: 1.5, value: [8, 8, 8] }, { time: 5, value: [7, 7, 7] },
    ] },
  ];
}

test('copyKeys records the chosen keys of several channels as plain data', () => {
  const record = copyKeys(arms(), { channels: [{ id: 'arm.L', property: 'translation' }, { id: 'arm.R', property: 'translation' }], fromTime: 1, toTime: 2 });
  assert.deepEqual(record.channels.map(channel => [channel.id, channel.property, channel.size, channel.keys.map(key => key.time)]), [
    ['arm.L', 'translation', 3, [1, 2]],
    ['arm.R', 'translation', 3, [1.5]],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  assert.throws(() => copyKeys(arms(), { fromTime: 10, toTime: 11 }), /no key lies between 10 and 11/);
  assert.throws(() => copyKeys(arms(), { channels: [{ id: 'nope', property: 'scale' }] }), /tracks does not hold.*pass one of/);
  assert.throws(() => copyKeys(arms(), { fromTime: 3, toTime: 1 }), /fromTime <= toTime/);
});

test('pasteKeys mixes at an offset, replacing a key at an identical time and keeping keys sorted', () => {
  const tracks = arms();
  const record = copyKeys(tracks, { channels: [{ id: 'arm.L', property: 'translation' }], fromTime: 1, toTime: 2 });
  const before = JSON.stringify(tracks);
  const result = pasteKeys(tracks, record, { offset: 0.5 });
  assert.equal(JSON.stringify(tracks), before);
  const pasted = result.find(track => track.id === 'arm.L' && track.property === 'translation');
  assert.deepEqual(pasted.keyframes.map(key => key.time), [0, 1, 1.5, 2, 2.5]);
  assert.deepEqual(pasted.keyframes.map(key => key.value), [[0, 0, 0], [1, 2, 3], [1, 2, 3], [2, 2, 2], [2, 2, 2]]);
  const same = pasteKeys(tracks, record, { offset: 0 }).find(track => track.id === 'arm.L' && track.property === 'translation');
  assert.equal(same.keyframes.length, 3);
  assert.deepEqual(JSON.stringify(pasteKeys(tracks, record, { offset: 0.5 })), JSON.stringify(result));
});

test('replace_range clears the pasted span first and mix keeps those keys', () => {
  const tracks = [scalarTrack([0, 1, 2, 3, 4], [0, 1, 2, 3, 4], { interpolation: 'LINEAR' })];
  const source = [scalarTrack([0, 1], [10, 20], { interpolation: 'LINEAR' })];
  const record = copyKeys(source);
  const mix = pasteKeys(tracks, record, { offset: 1.5 })[0];
  const replace = pasteKeys(tracks, record, { offset: 1.5, mode: 'replace_range' })[0];
  assert.deepEqual(mix.keyframes.map(key => key.time), [0, 1, 1.5, 2, 2.5, 3, 4]);
  assert.deepEqual(replace.keyframes.map(key => [key.time, key.value]), [[0, 0], [1, 1], [1.5, 10], [2.5, 20], [3, 3], [4, 4]]);
});

test('flip pastes onto the opposite side and mirrors the values', () => {
  const tracks = arms();
  const record = copyKeys(tracks, { channels: [{ id: 'arm.L', property: 'rotation' }, { id: 'arm.L', property: 'translation' }], fromTime: 1, toTime: 1 });
  const result = pasteKeys(tracks, record, { flip: true });
  const rotation = result.find(track => track.id === 'arm.R' && track.property === 'rotation');
  const translation = result.find(track => track.id === 'arm.R' && track.property === 'translation');
  assert.deepEqual(rotation.keyframes.map(key => [key.time, key.value]), [[1, [0.1, -0.2, -0.3, 0.9]]]);
  assert.deepEqual(translation.keyframes.find(key => key.time === 1).value, [-1, 2, 3]);
  const unflipped = pasteKeys(tracks, record).find(track => track.id === 'arm.L' && track.property === 'translation');
  assert.deepEqual(unflipped.keyframes.find(key => key.time === 1).value, [1, 2, 3]);
});

test('paste into another channel needs the same value size and says what to pass', () => {
  const tracks = arms();
  const record = copyKeys(tracks, { channels: [{ id: 'arm.L', property: 'translation' }] });
  assert.throws(() => pasteKeys(tracks, record, { into: [{ id: 'arm.L', property: 'rotation' }] }), /3 values per key.*4 values per key.*4 numbers|3 numbers/);
  const scaled = pasteKeys(tracks, record, { into: [{ id: 'arm.R', property: 'translation' }], offset: 10 });
  assert.equal(scaled.find(track => track.id === 'arm.R').keyframes.length, 6);
  assert.throws(() => pasteKeys(tracks, record, { offset: -5 }), /before 0 s/);
  assert.throws(() => pasteKeys(tracks, record, { mode: 'append' }), /mode must be one of mix, replace_range/);
  assert.throws(() => pasteKeys(tracks, record, { into: [] }), /into must list one/);
  assert.throws(() => pasteKeys(tracks, { channels: [] }), /result of copyKeys/);
});

test('paste bounds the key and track counts', () => {
  const times = Array.from({ length: MAX_KEYS_PER_TRACK }, (unused, index) => index);
  const full = [scalarTrack(times, times, { interpolation: 'LINEAR' })];
  const record = copyKeys([scalarTrack([0.5], [1], { interpolation: 'LINEAR' })]);
  assert.throws(() => pasteKeys(full, record), /over the limit of 256/);
  const many = Array.from({ length: MAX_TRACKS }, (unused, index) => scalarTrack([0, 1], [0, 1], { id: `n${index}`, interpolation: 'LINEAR' }));
  assert.throws(() => pasteKeys(many, record), /more than 128 tracks/);
  assert.throws(() => pasteKeys(Array.from({ length: MAX_TRACKS + 1 }, () => many[0]), record), /at most 128/);
});

test('paste refuses a record that copyKeys did not make, naming the channel and key', () => {
  const good = copyKeys([scalarTrack([0, 1], [0, 1], { interpolation: 'LINEAR' })]);
  const withKeys = keys => ({ channels: [{ ...good.channels[0], keys }] });
  const target = [scalarTrack([0, 1], [0, 1], { interpolation: 'LINEAR' })];
  assert.throws(() => pasteKeys(target, { channels: [{ ...good.channels[0], size: 0 }] }), /size 0.*whole number/);
  assert.throws(() => pasteKeys(target, { channels: [{ ...good.channels[0], size: 1.5 }] }), /size 1\.5/);
  assert.throws(() => pasteKeys(target, { channels: [{ ...good.channels[0], size: 2 }] }), /key 0 needs a value of 2 finite numbers/);
  assert.throws(() => pasteKeys(target, withKeys([{ time: 1, value: 0 }, { time: 1, value: 1 }])), /key 1 has time 1, not after key 0/);
  assert.throws(() => pasteKeys(target, withKeys([{ time: 2, value: 0 }, { time: 1, value: 1 }])), /key 1.*strictly rising/);
  assert.throws(() => pasteKeys(target, withKeys([{ time: 0, value: NaN }])), /key 0 needs a value of 1 finite/);
  assert.throws(() => pasteKeys(target, withKeys([{ time: 0, value: 1, outTangent: Infinity }])), /key 0 has a outTangent/);
  assert.throws(() => pasteKeys(target, withKeys([{ time: 0, value: 1, inTangent: [1, 2] }])), /key 0 has a inTangent/);
});

test('handle functions refuse two keys at the same time with both indices', () => {
  const twin = scalarTrack([0, 1, 1 + 1e-10], [0, 1, 2]);
  assert.throws(() => setKeyHandleTypes(twin, { type: 'auto' }), /keys 1 and 2 at the same time/);
  assert.throws(() => refreshKeyHandles(twin), /keys 1 and 2 at the same time/);
  assert.throws(() => moveKeyHandle(twin, { time: 0, side: 'out', slope: 1 }), /keys 1 and 2 at the same time/);
});

test('paste into a spline track recomputes automatic handles and gives pasted keys automatic ones', () => {
  const target = setKeyHandleTypes(scalarTrack([0, 1, 2], [0, 1, 2]), { type: 'auto' });
  const record = copyKeys([{ id: 'n', property: 'value', interpolation: 'LINEAR', keyframes: [{ time: 0, value: 5 }] }]);
  const result = pasteKeys([target], record, { offset: 3 })[0];
  assert.deepEqual(result.keyframes.map(key => [key.time, key.handleType]), [[0, 'auto'], [1, 'auto'], [2, 'auto'], [3, 'auto']]);
  assert.equal(result.keyframes[2].outTangent, 2);
});

// Review fixes for #4079 (#3752).

function linearScalar(times, values, extra = {}) {
  return { kind: 'node', id: 'n', property: 'value', interpolation: 'LINEAR', keyframes: times.map((time, index) => ({ time, value: values[index] })), ...extra };
}

function assertSameCurve(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-12, `sample ${index}: ${value} is not ${expected[index]}`));
}

test('a track without an id works for the camera, sun, environment and effects channels', () => {
  const camera = { kind: 'camera', property: 'eye', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 1, 5] }, { time: 2, value: [4, 1, 5] }] };
  const sun = { kind: 'sun', property: 'intensity', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 3 }] };
  const node = { kind: 'node', id: 'arm.L', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [1, 0, 0] }, { time: 1, value: [2, 0, 0] }] };
  const tracks = [camera, sun, node];
  assert.equal(stripKeyHandleTypes(tracks).length, 3);
  const record = copyKeys(tracks, { channels: [{ kind: 'camera', property: 'eye' }, { id: 'arm.L', property: 'translation' }] });
  assert.deepEqual(record.channels.map(channel => [channel.kind, channel.id, channel.property]), [['camera', undefined, 'eye'], ['node', 'arm.L', 'translation']]);
  assert.equal('id' in record.channels[0], false);
  const pasted = pasteKeys(tracks, record, { offset: 5, flip: true });
  assert.deepEqual(pasted[0].keyframes.map(key => key.time), [0, 2, 5, 7]);
  assert.equal(pasted.find(track => track.id === 'arm.R').keyframes.length, 2);
  const created = pasteKeys([], copyKeys(tracks, { channels: [{ kind: 'sun', property: 'intensity' }] }), { offset: 1 });
  assert.deepEqual(created, [{ kind: 'sun', property: 'intensity', interpolation: 'LINEAR', keyframes: [{ time: 1, value: 1 }, { time: 2, value: 3 }] }]);
  const smoothed = setKeyHandleTypes(camera, { type: 'auto' });
  assert.equal(smoothed.interpolation, 'CUBICSPLINE');
  assert.throws(() => copyKeys([{ ...camera, id: 'cam' }]), /must be a motion track.*camera, sun, environment or effects track has no id/);
  assert.throws(() => copyKeys(tracks, { channels: [{ kind: 'camera', id: 'cam', property: 'eye' }] }), /channels must be a non-empty list/);
});

test('converting a linear track to a spline keeps the curve of the keys the edit does not touch', () => {
  const track = linearScalar([0, 1, 2, 3], [0, 2, 1, 5]);
  const before = scalarValues(track, 1, 3, 40);
  const smoothed = setKeyHandleTypes(track, { type: 'auto', times: [0] });
  assert.ok(smoothed.keyframes.every(key => key.inTangent !== undefined && key.outTangent !== undefined));
  assertSameCurve(scalarValues(smoothed, 1, 3, 40), before);
  const pulled = moveKeyHandle(track, { time: 0, side: 'out', slope: 3 });
  assert.ok(pulled.keyframes.every(key => key.inTangent !== undefined && key.outTangent !== undefined));
  assertSameCurve(scalarValues(pulled, 1, 3, 40), before);
  const partial = scalarTrack([0, 1, 2], [0, 1, 4]);
  delete partial.keyframes[2].inTangent;
  const kept = setKeyHandleTypes(partial, { type: 'free', times: [0] });
  assert.equal(kept.keyframes[1].outTangent, 0);
  assert.equal(kept.keyframes[2].inTangent, 3);
});

test('moveKeyHandle refuses an easing and a one-key track before it makes a spline', () => {
  const eased = linearScalar([0, 1], [0, 1]);
  eased.keyframes[0].easing = 'easeInSine';
  assert.throws(() => moveKeyHandle(eased, { time: 0, side: 'out', slope: 1 }), /easing/);
  assert.throws(() => moveKeyHandle(linearScalar([0], [0]), { time: 0, side: 'out', slope: 1 }), /at least two keyframes/);
});

test('pasting one spline key into an empty or one-key spline track is refused', () => {
  const record = copyKeys([scalarTrack([0, 1], [0, 1])], { fromTime: 0, toTime: 0 });
  assert.throws(() => pasteKeys([], record), /spline track with 1 key.*at least two/);
  assert.equal(pasteKeys([scalarTrack([5, 6], [0, 1])], record)[0].keyframes.length, 3);
});

test('a visibility track without interpolation is recorded and pasted as STEP', () => {
  const visible = { kind: 'node', id: 'lamp', property: 'visible', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 0 }] };
  const record = copyKeys([visible]);
  assert.equal(record.channels[0].interpolation, 'STEP');
  assert.equal(pasteKeys([], record)[0].interpolation, 'STEP');
});

test('an offset that lands a key within rounding of 0 s gives exactly 0', () => {
  const record = copyKeys([linearScalar([0.3, 1], [0, 1])]);
  const pasted = pasteKeys([], record, { offset: -0.1 - 0.2 })[0];
  assert.equal(pasted.keyframes[0].time, 0);
  assert.throws(() => pasteKeys([], record, { offset: -0.31 }), /before 0 s/);
});

test('an offset that clamps two pasted keys onto one time is refused, distinct sub-tolerance times stay', () => {
  const track = { kind: 'node', id: 'n', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1e-10, value: [1, 0, 0] }] };
  const record = copyKeys([track]);
  assert.throws(() => pasteKeys([], record, { offset: -5e-10 }), /land on the same time \(0 s\)/);
  assert.equal(pasteKeys([], record, { offset: 1 })[0].keyframes.length, 2);
});

test('a visibility track cannot get handle types', () => {
  const visible = { kind: 'node', id: 'lamp', property: 'visible', interpolation: 'STEP', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 0 }] };
  assert.throws(() => setKeyHandleTypes(visible, { type: 'auto' }), /visibility track.*cannot be a spline/);
});

test('a LINEAR rotation track with opposite quaternion signs samples as a hold after becoming a spline', () => {
  const identity = [0, 0, 0, 1];
  const track = { kind: 'node', id: 'n', property: 'rotation', interpolation: 'LINEAR', keyframes: [
    { time: 0, value: identity }, { time: 1, value: identity }, { time: 2, value: [0, 0, 0, -1] },
  ] };
  for (const edit of [
    () => setKeyHandleTypes(track, { type: 'auto', times: [0] }),
    () => moveKeyHandle(setKeyHandleTypes(track, { type: 'free', times: [0] }), { time: 0, side: 'out', slope: [0, 0, 0, 0] }),
  ]) {
    const spline = edit();
    assert.deepEqual(spline.keyframes[2].value, identity);
    const clip = createAnimationClip({ duration: 100, tracks: [{ target: 'n', property: 'rotation', interpolation: spline.interpolation, keyframes: spline.keyframes }] });
    assert.deepEqual(Array.from(sampleAnimationClip(clip, 1.5)[0].value, value => value + 0), identity);
  }
});

test('a track without interpolation keeps its easing through copy and paste', () => {
  const track = { kind: 'node', id: 'n', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0], easing: 'easeInSine' }, { time: 1, value: [1, 0, 0] }] };
  const pasted = pasteKeys([track], copyKeys([track]))[0];
  assert.equal(pasted.keyframes[0].easing, 'easeInSine');
  const stepped = { ...track, interpolation: 'STEP' };
  assert.equal(pasteKeys([stepped], copyKeys([stepped]))[0].keyframes[0].easing, undefined);
});

test('a new track is checked against the value size of its property and keeps the channel kind', () => {
  const translation = { kind: 'node', id: 'a', property: 'translation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 1, 1] }] };
  const record = copyKeys([translation]);
  assert.throws(() => pasteKeys([], record, { into: [{ id: 'b', property: 'rotation' }] }), /3 values per key.*4 values per key/);
  assert.throws(() => pasteKeys([], copyKeys([linearScalar([0], [1])]), { into: [{ id: 'b', property: 'scale' }] }), /1 values per key.*3 values per key/);
  const made = pasteKeys([], record, { into: [{ id: 'b', property: 'scale' }] });
  assert.equal(made[0].kind, 'node');
  assert.equal(made[0].keyframes.length, 2);
});

test('a record whose keys sit closer than the tolerance still pastes, and a bad interpolation is refused', () => {
  const track = linearScalar([1, 1 + 1e-10], [0, 1]);
  assert.equal(pasteKeys([], copyKeys([track]))[0].keyframes.length, 2);
  assert.throws(() => pasteKeys([], { channels: [{ ...copyKeys([track]).channels[0], interpolation: 'WOBBLE' }] }), /interpolation "WOBBLE"/);
});
