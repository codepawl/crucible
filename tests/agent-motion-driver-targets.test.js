import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';

const close = (actual, expected, tolerance = 1e-4) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
const LEAD_X = { node: 'lead', property: 'translation', component: 'x' };
const LEAD_TRACK = { kind: 'node', id: 'lead', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }] };

function recipeWith(motion, extra = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    armatures: [{ id: 'rig', prefix: 'rig-', bones: [{ name: 'root', parent: null, head: [0, 0, 0], tail: [0, 0.5, 0] }, { name: 'arm', parent: 'root', head: [0, 0.5, 0], tail: [0, 1, 0] }] }],
    nodes: [
      { id: 'skinned', geometry: 'box', material: 'paint', skin: { armature: 'rig', maxDistance: 5 } },
      { id: 'lead', geometry: 'box', material: 'paint', translation: [4, 0, 0] },
      { id: 'follower', geometry: 'box', material: 'paint' },
      { id: 'shown', geometry: 'box', material: 'paint', translation: [0, 2, 0] },
    ],
    camera: { eye: [0, 1, 8], target: [0, 0, 0], fov: 50 },
    effects: {},
    motion,
    ...extra,
  };
}

const boneArm = (property, component) => ({ kind: 'bone', id: 'rig', bone: 'arm', property, ...(component ? { component } : {}) });
const partNamed = (scene, name) => scene.parts.find(part => part.name === name);
const translationOf = (scene, name) => Array.from(mat4.getTranslation(new Float64Array(3), partNamed(scene, name).matrix));

test('drivers without the new targets keep the pose bytes they had', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: { kind: 'node', id: 'follower', property: 'translation', component: 'y' }, expression: { sub: [3, { mul: [LEAD_X, 0.5] }] } }],
  }));
  const hash = createHash('sha256');
  for (const time of [0, 0.5, 1, 1.5, 2]) {
    scene.sampleMotion(time);
    for (const part of scene.parts) hash.update(Buffer.from(Float32Array.from(part.matrix).buffer));
  }
  assert.equal(hash.digest('hex'), 'a3a4058164bec782dd21310334481e80f1b6345378ca5f7cc69fab3d89141eb1');
});

test('a bone target poses the named bone from a node, and the skinned mesh follows', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: boneArm('rotation', 'z'), expression: { mul: [LEAD_X, 10] } }],
  }));
  // lead.x is 0, 2, 4 at 0, 1, 2 s, so the arm turns 0, 20, 40 degrees about z.
  for (const [time, degrees] of [[0, 0], [1, 20], [2, 40]]) {
    scene.sampleMotion(time);
    const joints = partNamed(scene, 'skinned').skin.jointMatrices;
    const armMatrix = joints.slice(16, 32);
    const radians = degrees * Math.PI / 180;
    close(armMatrix[0], Math.cos(radians));
    close(armMatrix[1], Math.sin(radians));
    close(armMatrix[4], -Math.sin(radians));
  }
});

test('a bone driver runs before constraints, so a constraint copying the bone sees the driven value', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: boneArm('translation', 'x'), expression: { mul: [LEAD_X, 0.5] } }],
    constraints: [{ type: 'copy_location', node: 'follower', target: 'rig-arm' }],
  }));
  // Arm head sits at y 0.5 above its parent; the driver sets its x to 0, 1, 2. The root is at the origin.
  for (const [time, expected] of [[0, 0], [1, 1], [2, 2]]) {
    scene.sampleMotion(time);
    close(translationOf(scene, 'follower')[0], expected);
    close(translationOf(scene, 'follower')[1], 0.5);
  }
});

test('a constraint influence driven by a node transform blends at three times', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    constraints: [{ type: 'copy_location', node: 'follower', target: 'shown', influence: { div: [LEAD_X, 4] } }],
  }));
  // shown is at y 2; influence is lead.x / 4: 0, 0.5, 1.
  for (const [time, expected] of [[0, 0], [1, 1], [2, 2]]) {
    scene.sampleMotion(time);
    close(translationOf(scene, 'follower')[1], expected);
  }
});

test('a visible driver hides a node from a node transform at three times, and hides its children', () => {
  const recipe = recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: { kind: 'node', id: 'shown', property: 'visible' }, expression: { gt: [LEAD_X, 1] } }],
  });
  recipe.nodes.push({ id: 'child', parent: 'shown', geometry: 'box', material: 'paint' });
  const scene = createAgentScene(recipe);
  // lead.x is 0, 2, 4: hidden, shown, shown.
  for (const [time, visible] of [[0, false], [1, true], [2, true]]) {
    scene.sampleMotion(time);
    assert.equal(partNamed(scene, 'shown').visibility.visible, visible, `shown at ${time}`);
    assert.equal(partNamed(scene, 'child').visibility.visible, visible, `child at ${time}`);
    assert.equal(partNamed(scene, 'lead').visibility.visible, true);
  }
});

test('a visible driver leaves the transform of its node alone and refuses values other than 1 or 0', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: { kind: 'node', id: 'shown', property: 'visible' }, expression: { mul: [LEAD_X, 0.25] } }],
  }));
  scene.sampleMotion(0);
  assert.throws(() => scene.sampleMotion(1), /1 \(shown\) or 0 \(hidden\)/);
  const plain = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [{ target: { kind: 'node', id: 'shown', property: 'visible' }, expression: { gt: [LEAD_X, 1] } }],
  }));
  plain.sampleMotion(2);
  assert.deepEqual(translationOf(plain, 'shown'), [0, 2, 0]);
});

test('every driver reads the pose from before drivers, so two drivers that read each other never loop', () => {
  const scene = createAgentScene(recipeWith({
    duration: 2, tracks: [LEAD_TRACK],
    drivers: [
      { target: { kind: 'node', id: 'follower', property: 'translation', component: 'x' }, expression: { add: [{ node: 'shown', property: 'translation', component: 'x' }, 1] } },
      { target: { kind: 'node', id: 'shown', property: 'translation', component: 'x' }, expression: { add: [{ node: 'follower', property: 'translation', component: 'x' }, 10] } },
    ],
  }));
  // Both read the rest pose (0 and 0): follower 0 + 1, shown 0 + 10, at any time.
  for (const time of [0, 1, 2]) {
    scene.sampleMotion(time);
    close(translationOf(scene, 'follower')[0], 1);
    close(translationOf(scene, 'shown')[0], 10);
  }
});

test('unknown armatures, bones and nodes are refused with what to pass and the known names', () => {
  const build = target => () => createAgentScene(recipeWith({ duration: 2, tracks: [], drivers: [{ target, expression: 1 }] }));
  assert.throws(build({ kind: 'bone', id: 'rg', bone: 'arm', property: 'rotation', component: 'z' }), /armature was not found: "rg".*\(rig\)/);
  assert.throws(build({ kind: 'bone', id: 'rig', bone: 'hand', property: 'rotation', component: 'z' }), /bone "hand" is not in armature "rig".*\(root, arm\)/);
  assert.throws(build({ kind: 'bone', id: 'rig', bone: 'arm', property: 'visible', component: 'z' }), /visible takes no component/);
  assert.throws(build({ kind: 'bone', id: 'rig', bone: 'arm', property: 'rotation' }), /needs a component/);
  assert.throws(build({ kind: 'node', id: 'rig', bone: 'arm', property: 'rotation', component: 'z' }), /bone only with kind "bone"/);
  assert.throws(build({ kind: 'node', id: 'ghost', property: 'visible' }), /must be a node ID in this recipe/);
  assert.throws(build({ kind: 'node', id: 'shown', property: 'visible', component: 'x' }), /visible takes no component/);
});

test('a driven bone or visible property cannot also have a track', () => {
  const armTrack = { kind: 'node', id: 'rig-arm', property: 'rotation', keyframes: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 0, 0, 1] }] };
  assert.throws(() => createAgentScene(recipeWith({ duration: 2, tracks: [armTrack], drivers: [{ target: boneArm('rotation', 'z'), expression: 0 }] })), /a track on node rig-arm already moves rotation/);
  const visibleTrack = { kind: 'node', id: 'shown', property: 'visible', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 0 }] };
  assert.throws(() => createAgentScene(recipeWith({ duration: 2, tracks: [visibleTrack], drivers: [{ target: { kind: 'node', id: 'shown', property: 'visible' }, expression: 1 }] })), /a track on node shown already moves visible/);
});
