import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { loadArmatureEdits } from '../src/mesh.js';
import { normalizeArmatures } from '../src/rig.js';
import { duplicateBones, extrudeBone, fillBones, oppositeSideName, renameBoneSides, subdivideBone, symmetrizeBones } from '../src/armature-edit.js';

const bone = (name, parent, head, tail) => ({ name, parent, head, tail });

function rig() {
  return {
    id: 'rig',
    bones: [
      bone('spine', null, [0, 0, 0], [0, 1, 0]),
      bone('arm.L', 'spine', [1, 1, 0], [2, 1, 0]),
      bone('hand.L', 'arm.L', [2, 1, 0], [3, 1, 0]),
    ],
  };
}

function viaSetArmatures(armature) {
  const scene = createAgentScene({ format: 'crucible.scene', schemaVersion: 1, nodes: [] });
  scene.apply([{ type: 'set-armatures', armatures: [armature] }], { expectedRevision: scene.revision });
  return scene.exportRecipe().armatures[0];
}

function isUnchanged(input, edit) {
  const before = JSON.stringify(input);
  edit(input);
  assert.equal(JSON.stringify(input), before);
}

test('the edits load on demand', async () => {
  const edits = await loadArmatureEdits();
  assert.equal(edits.extrudeBone, extrudeBone);
});

test('extrude starts at the parent tail and ends one offset further', () => {
  const input = { id: 'rig', bones: [bone('a', null, [0, 0, 0], [0, 1, 0])] };
  const result = extrudeBone(input, 'a', { offset: [0, 1, 0], name: 'b' });
  assert.deepEqual(result.bones[1], bone('b', 'a', [0, 1, 0], [0, 2, 0]));
  const byLength = extrudeBone(input, 'a', { length: 0.5 });
  assert.deepEqual(byLength.bones[1], bone('a.001', 'a', [0, 1, 0], [0, 1.5, 0]));
  isUnchanged(input, armature => extrudeBone(armature, 'a', { length: 2 }));
  assert.deepEqual(viaSetArmatures(result).bones.map(entry => entry.name), ['a', 'b']);
});

test('extrude keeps the end of a bone that had no tail', () => {
  const input = { id: 'rig', bones: [{ name: 'a', parent: null, head: [0, 0, 0] }, bone('c', 'a', [0, 3, 0], [0, 4, 0])] };
  const result = extrudeBone(input, 'c', { length: 1 });
  assert.deepEqual(result.bones[0].tail, [0, 3, 0]);
});

test('extrude names the value and what to pass on bad input', () => {
  const input = rig();
  assert.throws(() => extrudeBone(input, 'nope', { length: 1 }), /"nope" is not a bone.*pass one of: spine/);
  assert.throws(() => extrudeBone(input, 'spine', {}), /exactly one of offset/);
  assert.throws(() => extrudeBone(input, 'spine', { offset: [0, 1, 0], length: 1 }), /exactly one of offset/);
  assert.throws(() => extrudeBone(input, 'spine', { length: -1 }), /length must be a number above 0; got -1/);
  assert.throws(() => extrudeBone(input, 'spine', { offset: [0, 1] }), /offset must be an array of 3/);
  assert.throws(() => extrudeBone(input, 'spine', { length: 1, name: 'arm.L' }), /already a bone/);
});

test('duplicate gives unique names, keeps links inside the copied set and offsets the copy', () => {
  const input = rig();
  const result = duplicateBones(input, ['hand.L', 'arm.L'], { suffix: '.b', offset: [0, 0, 5] });
  assert.deepEqual(result.bones.slice(3), [
    bone('arm.L.b', 'spine', [1, 1, 5], [2, 1, 5]),
    bone('hand.L.b', 'arm.L.b', [2, 1, 5], [3, 1, 5]),
  ]);
  const twice = duplicateBones(result, ['arm.L'], { suffix: '.b' });
  assert.equal(twice.bones.at(-1).name, 'arm.L.b.001');
  assert.equal(new Set(twice.bones.map(entry => entry.name)).size, twice.bones.length);
  isUnchanged(input, armature => duplicateBones(armature, ['spine']));
  assert.equal(viaSetArmatures(result).bones.length, 5);
  assert.throws(() => duplicateBones(input, [], {}), /list of bone names/);
  assert.throws(() => duplicateBones(input, ['arm.L'], { offset: 3 }), /offset must be an array of 3/);
});

test('subdivide with 3 cuts gives 4 chained bones of 0.25 and moves children to the last', () => {
  const input = { id: 'rig', bones: [bone('root', null, [0, 0, 0], [0, 0, 0.5]), bone('a', 'root', [0, 0, 0], [0, 1, 0]), bone('kid', 'a', [0, 1, 0], [0, 2, 0])] };
  const result = subdivideBone(input, 'a', { cuts: 3 });
  assert.deepEqual(result.bones.slice(1, 5), [
    bone('a', 'root', [0, 0, 0], [0, 0.25, 0]),
    bone('a.001', 'a', [0, 0.25, 0], [0, 0.5, 0]),
    bone('a.002', 'a.001', [0, 0.5, 0], [0, 0.75, 0]),
    bone('a.003', 'a.002', [0, 0.75, 0], [0, 1, 0]),
  ]);
  assert.equal(result.bones[5].parent, 'a.003');
  isUnchanged(input, armature => subdivideBone(armature, 'a', { cuts: 2 }));
  assert.equal(viaSetArmatures(result).bones.length, 6);
  assert.throws(() => subdivideBone(input, 'a', { cuts: 0 }), /whole number from 1 to 64; got 0/);
  assert.throws(() => subdivideBone(input, 'a', { cuts: 65 }), /from 1 to 64; got 65/);
  assert.throws(() => subdivideBone(input, 'a', { cuts: 1.5 }), /from 1 to 64/);
});

test('subdivide refuses a result over the bone limit', () => {
  const bones = Array.from({ length: 100 }, (_, index) => bone(`b${index}`, index === 0 ? null : `b${index - 1}`, [index, 0, 0], [index + 1, 0, 0]));
  assert.throws(() => subdivideBone({ id: 'rig', bones }, 'b0', { cuts: 64 }), /over the limit of 128/);
});

test('fill makes a child of the first bone from its tail to the head of the second', () => {
  const input = { id: 'rig', bones: [bone('a', null, [0, 0, 0], [0, 1, 0]), bone('b', null, [0, 3, 0], [0, 4, 0])] };
  const result = fillBones(input, 'a', 'b', { name: 'gap' });
  assert.deepEqual(result.bones[2], bone('gap', 'a', [0, 1, 0], [0, 3, 0]));
  assert.equal(fillBones(input, 'b', 'a').bones[2].tail[1], 0);
  isUnchanged(input, armature => fillBones(armature, 'a', 'b'));
  assert.equal(viaSetArmatures(result).bones.length, 3);
  assert.throws(() => fillBones(input, 'a', 'a'), /two different bones/);
  assert.throws(() => fillBones(rig(), 'arm.L', 'hand.L'), /no gap to fill/);
});

test('symmetrize mirrors arm.L at x=1 to arm.R at x=-1 with its parent links', () => {
  const input = rig();
  const result = symmetrizeBones(input);
  const names = result.bones.map(entry => entry.name);
  assert.deepEqual(names, ['spine', 'arm.L', 'hand.L', 'arm.R', 'hand.R']);
  assert.deepEqual(result.bones[3], bone('arm.R', 'spine', [-1, 1, 0], [-2, 1, 0]));
  assert.deepEqual(result.bones[4], bone('hand.R', 'arm.R', [-2, 1, 0], [-3, 1, 0]));
  isUnchanged(input, armature => symmetrizeBones(armature));
  assert.equal(viaSetArmatures(result).bones.length, 5);
});

test('a second symmetrize changes nothing and an existing opposite bone is overwritten', () => {
  const once = symmetrizeBones(rig());
  assert.equal(JSON.stringify(symmetrizeBones(once)), JSON.stringify(once));
  const stale = { ...once, bones: once.bones.map(entry => (entry.name === 'arm.R' ? bone('arm.R', 'spine', [-9, 9, 9], [-9, 9, 8]) : entry)) };
  assert.deepEqual(symmetrizeBones(stale).bones.find(entry => entry.name === 'arm.R'), bone('arm.R', 'spine', [-1, 1, 0], [-2, 1, 0]));
});

test('symmetrize direction picks the side copied from', () => {
  const input = { id: 'rig', bones: [bone('spine', null, [0, 0, 0], [0, 1, 0]), bone('leg_r', 'spine', [-0.5, 0, 0], [-0.5, -1, 0.2])] };
  assert.equal(symmetrizeBones(input).bones.length, 2);
  const result = symmetrizeBones(input, { direction: 'negative' });
  assert.deepEqual(result.bones[2], bone('leg_l', 'spine', [0.5, 0, 0], [0.5, -1, 0.2]));
  const alongZ = symmetrizeBones({ id: 'rig', bones: [bone('eyeLeft', null, [0, 0, 2], [0, 0, 3])] }, { axis: 'z' });
  assert.deepEqual(alongZ.bones[1], bone('eyeRight', null, [0, 0, -2], [0, 0, -3]));
  assert.throws(() => symmetrizeBones(input, { axis: 'w' }), /axis must be "x", "y" or "z"; got "w"/);
  assert.throws(() => symmetrizeBones(input, { direction: 'left' }), /direction must be "positive" or "negative"/);
  assert.throws(() => symmetrizeBones({ id: 'rig', bones: [bone('a.L', null, [1, 0, 0], [2, 0, 0]), bone('a.R', null, [1, 1, 0], [2, 1, 0])] }), /both on the positive side/);
});

test('side names swap for the suffix, prefix and word forms', () => {
  assert.equal(oppositeSideName('arm.L'), 'arm.R');
  assert.equal(oppositeSideName('arm_r'), 'arm_l');
  assert.equal(oppositeSideName('armRight'), 'armLeft');
  assert.equal(oppositeSideName('leftUpperLeg'), 'rightUpperLeg');
  assert.equal(oppositeSideName('leftover'), null);
  assert.equal(oppositeSideName('spine'), null);
});

test('rename sides swaps every sided bone, rewrites parents and returns the name map', () => {
  const input = symmetrizeBones(rig());
  const { armature, nameMap } = renameBoneSides(input);
  assert.deepEqual(nameMap, { 'arm.L': 'arm.R', 'hand.L': 'hand.R', 'arm.R': 'arm.L', 'hand.R': 'hand.L' });
  assert.deepEqual(armature.bones.map(entry => [entry.name, entry.parent]), [['spine', null], ['arm.R', 'spine'], ['hand.R', 'arm.R'], ['arm.L', 'spine'], ['hand.L', 'arm.L']]);
  assert.deepEqual(armature.bones[1].head, [1, 1, 0]);
  isUnchanged(input, current => renameBoneSides(current));
  assert.equal(viaSetArmatures(armature).bones.length, 5);
});

test('rename sides on a subset refuses a name another bone keeps, and a bone with no side', () => {
  const input = symmetrizeBones(rig());
  assert.throws(() => renameBoneSides(input, { bones: ['arm.L'] }), /include both sides/);
  assert.throws(() => renameBoneSides(input, { bones: ['spine'] }), /"spine" has no side marker/);
  const pair = renameBoneSides(input, { bones: ['arm.L', 'arm.R'] });
  assert.deepEqual(pair.nameMap, { 'arm.L': 'arm.R', 'arm.R': 'arm.L' });
  assert.equal(pair.armature.bones.find(entry => entry.name === 'hand.L').parent, 'arm.R');
});

test('every edit result passes the armature validation of set-armatures', () => {
  const results = [
    extrudeBone(rig(), 'hand.L', { length: 1 }),
    duplicateBones(rig(), ['arm.L', 'hand.L']),
    subdivideBone(rig(), 'arm.L', { cuts: 5 }),
    fillBones(rig(), 'spine', 'arm.L'),
    symmetrizeBones(rig()),
    renameBoneSides(symmetrizeBones(rig())).armature,
  ];
  for (const armature of results) {
    const [normalized] = normalizeArmatures([armature], { resolveBounds: () => { throw new Error('unused'); } });
    assert.equal(normalized.bones.length, armature.bones.length);
  }
});
