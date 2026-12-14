import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { loadPoseLibrary } from '../src/mesh.js';
import { MAX_KEYS_PER_TRACK } from '../src/motion-validation.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { skinnedWorldPositions } from '../src/skinning-pose.js';
import { applyPoseAsRest, applyPoseRecord, capturePose, flipPoseRecord, poseJointMatrices, propagatePose } from '../src/pose-library.js';

const HALF_SQRT = Math.SQRT1_2;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function aboutZ(degrees) {
  const half = (degrees * Math.PI) / 360;
  return [0, 0, Math.sin(half), Math.cos(half)];
}

function chain() {
  return {
    id: 'rig',
    bones: [
      { name: 'a', parent: null, head: [0, 0, 0], tail: [1, 0, 0] },
      { name: 'b', parent: 'a', head: [1, 0, 0], tail: [2, 0, 0] },
    ],
  };
}

function closeTo(actual, expected, tolerance = 1e-12) {
  assert.equal(actual.length, expected.length);
  expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) <= tolerance, `index ${index}: ${actual[index]} is not ${value}`));
}

function strip() {
  return {
    positions: [0, 0, 0, 1, 0, 0, 1.5, 0, 0, 2, 0, 0],
    skinIndices: [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0],
    skinWeights: [1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0],
  };
}

const bendB = { b: { rotation: [0, 0, HALF_SQRT, HALF_SQRT] } };

test('the library loads on demand', async () => {
  const library = await loadPoseLibrary();
  assert.equal(library.applyPoseAsRest, applyPoseAsRest);
  assert.equal(library.propagatePose, propagatePose);
});

test('the private limits equal the motion limits', () => {
  assert.equal(MAX_KEYS_PER_TRACK, 256);
  assert.equal(AGENT_SCENE_CAPABILITIES.motionLimits.maxKeyframesPerTrack, 256);
  assert.equal(AGENT_SCENE_CAPABILITIES.motionLimits.maxTracks, 128);
  const tooMany = Array.from({ length: 129 }, (_, index) => ({ kind: 'node', id: `n${index}`, property: 'rotation', keyframes: [{ time: 0, value: [0, 0, 0, 1] }] }));
  assert.throws(() => propagatePose(tooMany, { bone: 'n0', fromTime: 0 }), /at most 128/);
  const tooLong = [{ kind: 'node', id: 'n', property: 'rotation', keyframes: Array.from({ length: 257 }, (_, index) => ({ time: index, value: [0, 0, 0, 1] })) }];
  assert.throws(() => propagatePose(tooLong, { bone: 'n', fromTime: 0 }), /1 to 256 keyframes/);
});

test('a child rotated 90 degrees about z moves its head and tail to the posed place', () => {
  const input = chain();
  const before = JSON.stringify(input);
  const { armature, meshes } = applyPoseAsRest(input, bendB);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(meshes, []);
  closeTo(armature.bones[0].head, [0, 0, 0]);
  closeTo(armature.bones[0].tail, [1, 0, 0]);
  closeTo(armature.bones[1].head, [1, 0, 0]);
  closeTo(armature.bones[1].tail, [1, 1, 0]);
});

test('a parent rotation carries the child and a scale stretches the tail', () => {
  const { armature } = applyPoseAsRest(chain(), { a: { rotation: [0, 0, HALF_SQRT, HALF_SQRT] }, b: { scale: [2, 1, 1] } });
  closeTo(armature.bones[1].head, [0, 1, 0]);
  closeTo(armature.bones[1].tail, [0, 3, 0]);
});

test('a translation offsets the bone from its rest place and a bone without a tail gets an explicit one', () => {
  const input = { id: 'rig', bones: [{ name: 'a', parent: null, head: [0, 0, 0] }, { name: 'b', parent: 'a', head: [0, 1, 0] }] };
  const { armature } = applyPoseAsRest(input, { b: { translation: [0, 0.5, 0] } });
  closeTo(armature.bones[1].head, [0, 1.5, 0]);
  closeTo(armature.bones[0].tail, [0, 1, 0]);
  closeTo(armature.bones[1].tail, [0, 1.5 + 0.5, 0]);
});

test('a skinned strip deformed by the pose shows the same vertices on the new rest with the identity pose', () => {
  const oldRest = chain();
  const mesh = strip();
  const oldLook = skinnedWorldPositions(mesh, IDENTITY, poseJointMatrices(oldRest, bendB));
  closeTo(Array.from(oldLook), [0, 0, 0, 1, 0, 0, 1.25, 0.25, 0, 1, 1, 0], 1e-6);
  const result = applyPoseAsRest(oldRest, bendB, { meshes: [mesh] });
  assert.ok(result.meshes[0].positions instanceof Float32Array);
  assert.deepEqual(result.meshes[0].skinWeights, mesh.skinWeights);
  const newLook = skinnedWorldPositions(result.meshes[0], IDENTITY, poseJointMatrices(result.armature, {}));
  closeTo(Array.from(newLook), Array.from(oldLook), 1e-9);
  assert.deepEqual(Array.from(poseJointMatrices(result.armature, {})), Array.from(poseJointMatrices(result.armature)));
  const identityPalette = Array.from(poseJointMatrices(result.armature, {}));
  assert.deepEqual(identityPalette, [...IDENTITY, ...IDENTITY]);
  assert.deepEqual(mesh.positions, [0, 0, 0, 1, 0, 0, 1.5, 0, 0, 2, 0, 0]);
});

test('posing again after apply continues from the new rest', () => {
  const first = applyPoseAsRest(chain(), bendB, { meshes: [strip()] });
  const second = applyPoseAsRest(first.armature, bendB, { meshes: first.meshes });
  closeTo(second.armature.bones[1].tail, [0, 0, 0]);
  closeTo(Array.from(second.meshes[0].positions).slice(9), [0, 0, 0], 1e-6);
});

test('bad input errors name the value and what to pass', () => {
  assert.throws(() => applyPoseAsRest(null, {}), /applyPoseAsRest: needs an armature with 1 to 128 bones/);
  assert.throws(() => applyPoseAsRest(chain(), { elbow: {} }), /pose names "elbow", which is not a bone of armature "rig"; pass one of: a, b/);
  assert.throws(() => applyPoseAsRest(chain(), { b: { rotation: [0, 0, 0, 0] } }), /rotation must be a nonzero quaternion/);
  assert.throws(() => applyPoseAsRest(chain(), { b: { rotation: [0, 0, 1] } }), /rotation must be an array of 4 finite numbers/);
  assert.throws(() => applyPoseAsRest(chain(), { b: { twist: 1 } }), /has the field "twist"; pass only rotation, translation and scale/);
  assert.throws(() => applyPoseAsRest(chain(), {}, { meshes: [{ positions: [0, 0, 0], skinIndices: [5, 0, 0, 0], skinWeights: [1, 0, 0, 0] }] }), /skinIndices\[0\] must be a bone index from 0 to 1; got 5/);
  assert.throws(() => applyPoseAsRest(chain(), {}, { meshes: [{ positions: [0, 0], skinIndices: [], skinWeights: [] }] }), /3 numbers and skinIndices and skinWeights 4 numbers per vertex/);
  assert.throws(() => capturePose(chain(), {}, {}), /name must be a name of 1 to 64 characters/);
  assert.throws(() => capturePose(chain(), {}, { name: 'x', bones: ['hip'] }), /bones names "hip"/);
  assert.throws(() => applyPoseRecord({}, capturePose(chain(), {}, { name: 'x' }), { weight: 2 }), /weight must be a number from 0 to 1, such as 0.5; got 2/);
  assert.throws(() => applyPoseRecord({}, { name: 'x' }), /record must be \{ name, bones \}/);
  assert.throws(() => propagatePose([], { bone: 'b', fromTime: -1 }), /fromTime must be a time in seconds of 0 or more/);
  assert.throws(() => propagatePose([], { bone: 'b', fromTime: 0, mode: 'every' }), /mode must be one of nextKey, allKeys, toTime; got "every"/);
  assert.throws(() => propagatePose([], { bone: 'b', fromTime: 0, mode: 'toTime' }), /toTime must be a time/);
  assert.throws(() => propagatePose([], { bone: 'b', fromTime: 0, toTime: 2 }), /toTime only applies to mode "toTime"/);
  assert.throws(() => propagatePose([], { fromTime: 0 }), /pass exactly one of bone/);
  assert.throws(() => propagatePose([], { bone: 'b', fromTime: 0 }), /"b" has no translation, rotation or scale track in keys/);
});

test('capture then apply at weight 1 reproduces the pose and at 0.5 gives the slerp midpoint', () => {
  const pose = { a: { rotation: aboutZ(30), translation: [0, 0.25, 0] }, b: { scale: [1, 2, 1] } };
  const record = capturePose(chain(), pose, { name: 'wave' });
  assert.equal(record.name, 'wave');
  assert.deepEqual(Object.keys(record.bones), ['a', 'b']);
  assert.deepEqual(record.bones.a, { rotation: aboutZ(30), translation: [0, 0.25, 0], scale: [1, 1, 1] });
  const full = applyPoseRecord({}, record, { weight: 1 });
  assert.deepEqual(full, record.bones);
  const rest = { name: 'rest', bones: { b: { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] } } };
  const bent = capturePose(chain(), bendB, { name: 'bent', bones: ['b'] });
  assert.deepEqual(Object.keys(bent.bones), ['b']);
  const midpoint = applyPoseRecord(rest.bones, bent, { weight: 0.5 });
  closeTo(midpoint.b.rotation, [0, 0, 0.3826834323650898, 0.9238795325112867]);
  assert.deepEqual(applyPoseRecord(rest.bones, bent, { weight: 0 }), rest.bones);
  assert.deepEqual(applyPoseRecord({ a: { rotation: [0, 0, 0, 1] } }, bent, { weight: 0 }), { a: { rotation: [0, 0, 0, 1] } });
});

test('apply blends translation and scale, honors bones and never changes the pose or the record', () => {
  const record = capturePose(chain(), { a: { translation: [2, 0, 0] }, b: { scale: [3, 3, 3] } }, { name: 'big' });
  const pose = { a: { translation: [0, 0, 0] }, b: { scale: [1, 1, 1] } };
  const before = JSON.stringify([pose, record]);
  const blended = applyPoseRecord(pose, record, { weight: 0.25, bones: ['b'] });
  assert.equal(JSON.stringify([pose, record]), before);
  assert.deepEqual(blended.a, pose.a);
  assert.deepEqual(blended.b.scale, [1.5, 1.5, 1.5]);
  const both = applyPoseRecord(pose, record, { weight: 0.5 });
  assert.deepEqual(both.a.translation, [1, 0, 0]);
});

test('a blend takes the short way round', () => {
  const near = { name: 'n', bones: { b: { rotation: [0, 0, -Math.sin(Math.PI / 12), -Math.cos(Math.PI / 12)], translation: [0, 0, 0], scale: [1, 1, 1] } } };
  const result = applyPoseRecord({ b: { rotation: aboutZ(10) } }, near, { weight: 0.5 });
  const angle = 2 * Math.atan2(Math.abs(result.b.rotation[2]), Math.abs(result.b.rotation[3])) * 180 / Math.PI;
  assert.ok(Math.abs(angle - 20) < 1e-9, `angle ${angle}`);
});

test('flip turns arm.L rotated +30 about z into arm.R rotated -30 about z', () => {
  const armature = { id: 'rig', bones: [{ name: 'arm.L', parent: null, head: [1, 0, 0] }, { name: 'arm.R', parent: null, head: [-1, 0, 0] }, { name: 'spine', parent: null, head: [0, 0, 0] }] };
  const record = capturePose(armature, { 'arm.L': { rotation: aboutZ(30), translation: [0.5, 0.25, 0.125] }, spine: { rotation: [0.1, 0.2, 0.3, 0.9273618495495704] } }, { name: 'lean', bones: ['arm.L', 'spine'] });
  const flipped = flipPoseRecord(record);
  assert.deepEqual(Object.keys(flipped.bones), ['arm.R', 'spine']);
  assert.deepEqual(flipped.bones['arm.R'].rotation, aboutZ(-30));
  assert.deepEqual(flipped.bones['arm.R'].translation, [-0.5, 0.25, 0.125]);
  assert.deepEqual(flipped.bones.spine.rotation, [0.1, -0.2, -0.3, 0.9273618495495704]);
  assert.deepEqual(flipPoseRecord(flipped), record);
  const named = flipPoseRecord({ name: 'n', bones: { legLeft: { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] }, hand_l: { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] } } });
  assert.deepEqual(Object.keys(named.bones), ['legRight', 'hand_r']);
});

test('a flipped pose posed on a mirrored rig mirrors the posed tail', () => {
  const armature = { id: 'rig', bones: [{ name: 'arm.L', parent: null, head: [1, 0, 0], tail: [2, 0, 0] }, { name: 'arm.R', parent: null, head: [-1, 0, 0], tail: [-2, 0, 0] }] };
  const record = capturePose(armature, { 'arm.L': { rotation: aboutZ(30) } }, { name: 'raise', bones: ['arm.L'] });
  const left = applyPoseAsRest(armature, applyPoseRecord({}, record)).armature.bones[0];
  const right = applyPoseAsRest(armature, applyPoseRecord({}, flipPoseRecord(record))).armature.bones[1];
  closeTo(right.tail, [-left.tail[0], left.tail[1], left.tail[2]]);
});

function tracks() {
  const keys = [0, 1, 2, 3].map(time => ({ time, value: aboutZ(time * 10) }));
  return [
    { kind: 'node', id: 'b', property: 'rotation', interpolation: 'LINEAR', keyframes: keys },
    { kind: 'node', id: 'b', property: 'translation', keyframes: [0, 1, 2].map(time => ({ time, value: [time, 0, 0] })) },
    { kind: 'node', id: 'a', property: 'rotation', keyframes: keys },
    { kind: 'material', id: 'b', property: 'color', keyframes: [{ time: 0, value: [1, 0, 0] }, { time: 1, value: [0, 1, 0] }] },
  ];
}

function changedKeys(before, after) {
  const changed = [];
  before.forEach((track, trackIndex) => track.keyframes.forEach((keyframe, keyIndex) => {
    if (JSON.stringify(keyframe) !== JSON.stringify(after[trackIndex].keyframes[keyIndex])) changed.push(`${track.id}.${track.property}@${keyframe.time}`);
  }));
  return changed;
}

test('nextKey changes exactly one later key per channel of the bone', () => {
  const input = tracks();
  const before = JSON.stringify(input);
  const result = propagatePose(input, { bone: 'b', fromTime: 1 });
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(changedKeys(input, result), ['b.rotation@2', 'b.translation@2']);
  assert.deepEqual(result[0].keyframes[2].value, aboutZ(10));
  assert.deepEqual(result[1].keyframes[2].value, [1, 0, 0]);
  assert.equal(result[0].interpolation, 'LINEAR');
});

test('allKeys changes every later key and toTime stops at the given time', () => {
  const all = propagatePose(tracks(), { bone: 'b', fromTime: 1, mode: 'allKeys' });
  assert.deepEqual(changedKeys(tracks(), all), ['b.rotation@2', 'b.rotation@3', 'b.translation@2']);
  const upTo = propagatePose(tracks(), { bones: ['a', 'b'], fromTime: 0, mode: 'toTime', toTime: 2 });
  assert.deepEqual(changedKeys(tracks(), upTo), ['b.rotation@1', 'b.rotation@2', 'b.translation@1', 'b.translation@2', 'a.rotation@1', 'a.rotation@2']);
  assert.deepEqual(upTo[0].keyframes[3], tracks()[0].keyframes[3]);
});

test('propagate reads the value between keys and keeps order and extra key fields', () => {
  const input = [{ kind: 'node', id: 'b', property: 'rotation', keyframes: [{ time: 2, value: aboutZ(40), easing: 'easeIn' }, { time: 0, value: aboutZ(0) }, { time: 4, value: aboutZ(80) }] }];
  const result = propagatePose(input, { bone: 'b', fromTime: 1, mode: 'allKeys' });
  closeTo(result[0].keyframes[0].value, aboutZ(20));
  assert.equal(result[0].keyframes[0].easing, 'easeIn');
  assert.deepEqual(result[0].keyframes[1], { time: 0, value: aboutZ(0) });
  closeTo(result[0].keyframes[2].value, aboutZ(20));
  const held = propagatePose([{ kind: 'node', id: 'b', property: 'translation', interpolation: 'STEP', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }, { time: 3, value: [9, 0, 0] }] }], { bone: 'b', fromTime: 1 });
  assert.deepEqual(held[0].keyframes.map(keyframe => keyframe.value[0]), [0, 0, 9]);
});

test('the results go into set-armatures and set-motion', () => {
  const { armature } = applyPoseAsRest(chain(), bendB);
  const motion = { duration: 3, loop: false, tracks: propagatePose(tracks().slice(0, 1), { bone: 'b', fromTime: 0, mode: 'allKeys' }) };
  const scene = createAgentScene({ format: 'crucible.scene', schemaVersion: 1, nodes: [] });
  scene.apply([{ type: 'set-armatures', armatures: [armature] }, { type: 'set-motion', motion }], { expectedRevision: scene.revision });
  const recipe = scene.exportRecipe();
  closeTo(recipe.armatures[0].bones[1].tail, [1, 1, 0], 1e-9);
  assert.equal(recipe.motion.tracks[0].keyframes.length, 4);
});

test('propagate zeroes the tangents of a changed key so the copied pose holds', async () => {
  const { propagatePose } = await loadPoseLibrary();
  const keyframes = [0, 1, 2].map(time => ({ time, value: [time, 0, 0], inTangent: [3, 0, 0], outTangent: [5, 0, 0] }));
  const tracks = [{ kind: 'node', id: 'b', property: 'translation', interpolation: 'CUBICSPLINE', keyframes }];
  const [track] = propagatePose(tracks, { bone: 'b', fromTime: 0, mode: 'nextKey' });
  assert.deepEqual(track.keyframes[1], { time: 1, value: [0, 0, 0], inTangent: [0, 0, 0], outTangent: [0, 0, 0] });
  assert.deepEqual(track.keyframes[2], keyframes[2]);
  assert.deepEqual(keyframes[1].inTangent, [3, 0, 0]);
});
