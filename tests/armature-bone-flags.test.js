import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadArmatureBoneFlags } from '../src/mesh.js';
import { computeSkinWeights } from '../src/rig.js';
import {
  addBoneCollection,
  alignBoneRoll,
  assignBonesToCollection,
  boneRestMatrices,
  boneWorldMatrices,
  computeDeformSkinWeights,
  connectedBoneProblems,
  dropNonDeformingInfluences,
  MAX_BONE_COLLECTIONS,
  nonDeformingBones,
  removeBoneCollection,
  setBoneCollectionVisible,
  setBoneConnected,
  setBoneDeform,
  setBoneInherit,
  setBoneRoll,
  unassignBonesFromCollection,
  visibleBones,
} from '../src/armature-bone-flags.js';

const SQRT_HALF = Math.SQRT1_2;
const TURN_Z_90 = [0, 0, SQRT_HALF, SQRT_HALF];

function chain() {
  return {
    id: 'rig',
    bones: [
      { name: 'a', parent: null, head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'b', parent: 'a', head: [0, 1, 0], tail: [0, 2, 0] },
      { name: 'c', parent: 'b', head: [0, 2, 0], tail: [0, 3, 0] },
    ],
  };
}

function closeTo(actual, expected, label, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, position) => assert.ok(Math.abs(value - expected[position]) < tolerance, `${label}[${position}]: ${value} vs ${expected[position]}`));
}

function withBone(armature, name, change) {
  return { ...armature, bones: armature.bones.map(bone => (bone.name === name ? { ...bone, ...change } : bone)) };
}

test('the loader returns the module', async () => {
  const flags = await loadArmatureBoneFlags();
  assert.equal(flags.setBoneRoll, setBoneRoll);
});

test('a chain with no flag keeps identity axes and exact integer rest matrices', () => {
  const matrices = boneRestMatrices(chain());
  assert.deepEqual(matrices[1], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1]);
  assert.deepEqual(boneWorldMatrices(chain()).map(matrix => matrix.map(value => value + 0)), matrices.map(matrix => matrix.map(value => value + 0)));
  const digest = createHash('sha1').update(JSON.stringify(matrices)).digest('hex');
  assert.equal(digest, createHash('sha1').update(JSON.stringify([
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1],
  ])).digest('hex'));
});

test('a flag set back to its default writes the same bytes as an armature that never had it', () => {
  const input = chain();
  const original = JSON.stringify(input);
  let edited = setBoneRoll(input, 'b', 1);
  edited = setBoneRoll(edited, 'b', 0);
  edited = setBoneDeform(setBoneDeform(edited, 'b', false), 'b', true);
  edited = setBoneInherit(setBoneInherit(edited, 'c', { rotation: false, scale: 'none' }), 'c', { rotation: true, scale: 'full' });
  assert.equal(JSON.stringify(edited), original);
  assert.equal(JSON.stringify(input), original, 'the input is not changed');
});

test('roll of 90 degrees about a bone along y turns x onto -z and z onto +x, and no other bone moves', () => {
  const rolled = setBoneRoll(chain(), 'a', Math.PI / 2);
  const before = boneRestMatrices(chain());
  const after = boneRestMatrices(rolled);
  closeTo(after[0], [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], 'a');
  assert.deepEqual(after[1], before[1]);
  assert.deepEqual(after[2], before[2]);
  assert.equal(rolled.bones[0].roll, Math.PI / 2);
});

test('a bone along x has no roll axis fixed by the roll, and its axes come from the shortest turn', () => {
  const armature = { id: 'rig', bones: [{ name: 'a', parent: null, head: [1, 0, 0], tail: [3, 0, 0] }] };
  closeTo(boneRestMatrices(armature)[0], [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], 'zero roll');
  closeTo(boneRestMatrices(setBoneRoll(armature, 'a', Math.PI / 2))[0], [0, 0, -1, 0, 1, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 1], 'roll 90');
});

test('aligning the roll to a world vector points the z axis at it', () => {
  const toX = alignBoneRoll(chain(), 'a', [1, 0, 0]);
  assert.ok(Math.abs(toX.bones[0].roll - Math.PI / 2) < 1e-12);
  closeTo(boneRestMatrices(toX)[0].slice(8, 11), [1, 0, 0], 'z axis');
  const behind = alignBoneRoll(chain(), 'a', [0, 7, -2]);
  closeTo(boneRestMatrices(behind)[0].slice(8, 11), [0, 0, -1], 'the part along the bone is dropped');
  assert.equal(alignBoneRoll(chain(), 'a', [0, 3, 1]).bones[0].roll, undefined, 'already aligned writes no roll');
  assert.throws(() => alignBoneRoll(chain(), 'a', [0, 2, 0]), /along bone "a"/);
  assert.throws(() => alignBoneRoll(chain(), 'nope', [1, 0, 0]), /is not a bone/);
});

test('a pose turn on the first bone carries the whole chain when everything is inherited', () => {
  const worlds = boneWorldMatrices(chain(), { a: { rotation: TURN_Z_90 } });
  closeTo(worlds[1], [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1], 'b');
  closeTo(worlds[2].slice(12, 15), [-2, 0, 0], 'c head');
});

test('inherit rotation off keeps the head on the parent but the axes at rest', () => {
  const armature = setBoneInherit(chain(), 'b', { rotation: false });
  const worlds = boneWorldMatrices(armature, { a: { rotation: TURN_Z_90 } });
  closeTo(worlds[1], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1], 'b');
  closeTo(worlds[2], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1], 'c follows b, which did not turn');
  const turned = boneWorldMatrices(chain(), { a: { rotation: TURN_Z_90 } });
  assert.notDeepEqual(worlds[1].map(value => Math.round(value)), turned[1].map(value => Math.round(value)));
});

test('inherit scale none keeps the axes of a bone at length 1 while its head still rides the scaled parent', () => {
  const pose = { a: { scale: [2, 2, 2] } };
  closeTo(boneWorldMatrices(chain(), pose)[1], [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 2, 0, 1], 'full');
  const none = setBoneInherit(chain(), 'b', { scale: 'none' });
  const worlds = boneWorldMatrices(none, pose);
  closeTo(worlds[1], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1], 'b');
  closeTo(worlds[2], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 3, 0, 1], 'c');
});

test('setBoneInherit refuses values it does not know', () => {
  assert.throws(() => setBoneInherit(chain(), 'b', { scale: 'some' }), /"full" or "none"/);
  assert.throws(() => setBoneInherit(chain(), 'b', { rotation: 0 }), /true or false/);
});

test('connecting moves the head to the parent tail, keeps the tail, and leaves the others where they are', () => {
  const apart = withBone(chain(), 'c', { head: [0, 2.5, 0] });
  const connected = setBoneConnected(apart, 'c', true);
  assert.deepEqual(connected.bones[2], { name: 'c', parent: 'b', head: [0, 2, 0], tail: [0, 3, 0], connected: true });
  assert.deepEqual(connected.bones[1], apart.bones[1]);
  assert.deepEqual(apart.bones[2].head, [0, 2.5, 0], 'the input is not changed');
  assert.deepEqual(connectedBoneProblems(connected), []);
  assert.deepEqual(connectedBoneProblems(withBone(connected, 'c', { head: [0, 2.5, 0] })), ['c']);
  assert.equal(setBoneConnected(connected, 'c', false).bones[2].connected, undefined);
  assert.throws(() => setBoneConnected(chain(), 'a', true), /no parent/);
});

test('connecting keeps a tail that came from the children, so a later edit does not move it', () => {
  const implicit = { id: 'rig', bones: [{ name: 'a', parent: null, head: [0, 0, 0] }, { name: 'b', parent: 'a', head: [0, 1, 0] }] };
  const connected = setBoneConnected(implicit, 'b', true);
  assert.deepEqual(connected.bones[0].tail, [0, 1, 0]);
  assert.deepEqual(connected.bones[1].head, [0, 1, 0]);
});

test('a pose translation is ignored on a connected bone and applied on a free one', () => {
  const pose = { c: { translation: [5, 0, 0] } };
  const free = boneWorldMatrices(chain(), pose);
  closeTo(free[2].slice(12, 15), [5, 2, 0], 'free');
  const connected = boneWorldMatrices(setBoneConnected(chain(), 'c', true), pose);
  closeTo(connected[2].slice(12, 15), [0, 2, 0], 'connected');
});

test('a pose on an unknown bone and a zero quaternion are refused', () => {
  assert.throws(() => boneWorldMatrices(chain(), { z: {} }), /is not a bone/);
  assert.throws(() => boneWorldMatrices(chain(), { a: { rotation: [0, 0, 0, 0] } }), /all zeros/);
});

function twoBoneBind() {
  const armature = { id: 'rig', bones: [{ name: 'lower', parent: null, head: [0, 0, 0], tail: [0, 1, 0] }, { name: 'upper', parent: 'lower', head: [0, 1, 0], tail: [0, 2, 0] }] };
  const options = {
    positions: new Float32Array([0, 0.5, 0, 0, 1.5, 0, 0, 1, 0]),
    meshMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    segments: armature.bones.map(bone => ({ head: bone.head, tail: bone.tail })),
    maxDistance: 10,
    softness: 0.02,
  };
  return { armature, options };
}

test('the deform flag at its default gives the same weights as the plain binding, byte for byte', () => {
  const { armature, options } = twoBoneBind();
  const plain = computeSkinWeights(options);
  const flagged = computeDeformSkinWeights(armature, options);
  assert.deepEqual(Buffer.from(flagged.indices.buffer), Buffer.from(plain.indices.buffer));
  assert.deepEqual(Buffer.from(flagged.weights.buffer), Buffer.from(plain.weights.buffer));
  assert.ok(plain.indices.some((joint, slot) => joint === 1 && plain.weights[slot] > 0.5), 'the upper bone carries weight when it deforms');
});

test('a non-deforming bone gets no weight and the other takes it all', () => {
  const { armature, options } = twoBoneBind();
  const result = computeDeformSkinWeights(setBoneDeform(armature, 'upper', false), options);
  for (let vertex = 0; vertex < 3; vertex++) {
    assert.equal(result.indices[vertex * 4], 0);
    assert.equal(result.weights[vertex * 4], 1);
    assert.equal(result.weights[vertex * 4 + 1], 0);
  }
  assert.deepEqual(Array.from(result.boneTotals), [3, 0]);
  const reversed = computeDeformSkinWeights(setBoneDeform(armature, 'lower', false), options);
  assert.equal(reversed.indices[0], 1, 'indices count the whole armature, not the deforming bones');
  assert.deepEqual(Array.from(reversed.boneTotals), [0, 3]);
});

test('indices are remapped past a non-deforming bone in the middle of three', () => {
  const armature = { id: 'rig', bones: [
    { name: 'a', parent: null, head: [0, 0, 0], tail: [0, 1, 0] },
    { name: 'b', parent: 'a', head: [0, 1, 0], tail: [0, 2, 0], deform: false },
    { name: 'c', parent: 'b', head: [0, 2, 0], tail: [0, 3, 0] },
  ] };
  const options = {
    positions: new Float32Array([0, 2.9, 0]),
    meshMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    segments: armature.bones.map(bone => ({ head: bone.head, tail: bone.tail })),
    maxDistance: 10,
    softness: 0.02,
  };
  const result = computeDeformSkinWeights(armature, options);
  assert.equal(result.indices[0], 2);
  assert.equal(result.boneTotals.length, 3);
  assert.equal(result.boneTotals[1], 0);
  for (let slot = 0; slot < 4; slot++) assert.ok(result.weights[slot] === 0 || result.indices[slot] !== 1);
  assert.throws(() => computeDeformSkinWeights(armature, { ...options, segments: options.segments.slice(1) }), /one \{ head, tail \} per bone/);
});

test('with every bone marked as non-deforming there is nothing to bind', () => {
  const { armature, options } = twoBoneBind();
  const silent = setBoneDeform(setBoneDeform(armature, 'upper', false), 'lower', false);
  assert.throws(() => computeDeformSkinWeights(silent, options), /every bone is marked deform: false/);
});

test('nonDeformingBones lists the marked bones in bone order for an exporter', () => {
  const marked = setBoneDeform(setBoneDeform(chain(), 'c', false), 'a', false);
  assert.deepEqual(nonDeformingBones(marked), ['a', 'c']);
  assert.deepEqual(nonDeformingBones(chain()), []);
});

test('dropping non-deforming influences scales the rest to 1 and counts vertices left with none', () => {
  const armature = setBoneDeform(chain(), 'b', false);
  const geometry = {
    positions: new Float32Array(9),
    skinIndices: new Uint16Array([0, 1, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0]),
    skinWeights: new Float32Array([0.5, 0.25, 0.25, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0]),
  };
  const { geometry: result, summary } = dropNonDeformingInfluences(armature, geometry);
  closeTo(Array.from(result.skinWeights), [2 / 3, 0, 1 / 3, 0, 0, 0, 0, 0, 0.5, 0.5, 0, 0], 'weights', 1e-6);
  assert.deepEqual(summary, { changedVertices: 2, unweightedVertices: 1 });
  assert.equal(geometry.skinWeights[1], 0.25, 'the input is not changed');
});

test('collections add, assign, unassign, hide and remove, and an input is never changed', () => {
  const input = chain();
  const original = JSON.stringify(input);
  let armature = addBoneCollection(input, 'Fingers');
  armature = addBoneCollection(armature, 'Helpers', { visible: false });
  armature = assignBonesToCollection(armature, 'Helpers', ['c', 'b', 'c']);
  assert.deepEqual(armature.boneCollections, [{ name: 'Fingers', visible: true, bones: [] }, { name: 'Helpers', visible: false, bones: ['b', 'c'] }]);
  assert.deepEqual(visibleBones(armature), ['a']);
  armature = setBoneCollectionVisible(armature, 'Helpers', true);
  assert.deepEqual(visibleBones(armature), ['a', 'b', 'c']);
  armature = assignBonesToCollection(armature, 'Fingers', ['c']);
  armature = setBoneCollectionVisible(armature, 'Helpers', false);
  assert.deepEqual(visibleBones(armature), ['a', 'c'], 'a bone in one visible collection shows');
  armature = unassignBonesFromCollection(armature, 'Helpers', ['b', 'a']);
  assert.deepEqual(armature.boneCollections[1].bones, ['c']);
  armature = removeBoneCollection(removeBoneCollection(armature, 'Helpers'), 'Fingers');
  assert.equal(JSON.stringify(armature), original);
  assert.equal(JSON.stringify(input), original);
});

test('collections refuse duplicates, unknown names and more than the limit', () => {
  const armature = addBoneCollection(chain(), 'Fingers');
  assert.throws(() => addBoneCollection(armature, 'Fingers'), /already exists/);
  assert.throws(() => addBoneCollection(armature, ''), /1 to 64 characters/);
  assert.throws(() => assignBonesToCollection(armature, 'Nope', ['a']), /does not exist; pass one of: Fingers/);
  assert.throws(() => assignBonesToCollection(armature, 'Fingers', ['nope']), /is not a bone/);
  assert.throws(() => assignBonesToCollection(armature, 'Fingers', []), /list of bone names/);
  assert.throws(() => setBoneCollectionVisible(armature, 'Fingers', 'yes'), /true or false/);
  let full = chain();
  for (let count = 0; count < MAX_BONE_COLLECTIONS; count++) full = addBoneCollection(full, `set${count}`);
  assert.throws(() => addBoneCollection(full, 'one more'), /at most 32/);
});
