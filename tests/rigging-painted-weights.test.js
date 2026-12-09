import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { computeSkinWeights } from '../src/rig.js';

function paintedDogRecipe(edits) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 }, edits }],
    materials: [{ id: 'paint' }],
    armatures: [{ id: 'dog', preset: 'quadruped', fit: { bounds: { min: [-0.2, 0, -0.6], max: [0.2, 0.8, 0.6] } } }],
    nodes: [{ id: 'body', geometry: 'block', material: 'paint', translation: [0, 0.4, 0], scale: [0.4, 0.8, 1.2], skin: { armature: 'dog' } }],
  };
}

function skinOfBody(scene) {
  const part = scene.parts.find(candidate => candidate.name === 'body');
  return { indices: part.geometry.skinIndices, weights: part.geometry.skinWeights, groups: part.geometry.vertexGroups ?? {} };
}

function boneShare(skin, vertex, bone) {
  let share = 0;
  for (let slot = 0; slot < 4; slot++) {
    if (skin.indices[vertex * 4 + slot] === bone) share += skin.weights[vertex * 4 + slot];
  }
  return share;
}

test('a vertex group named after a bone sets its share of the skin, and 0 keeps the automatic weights (#3835)', () => {
  const automatic = skinOfBody(createAgentScene(paintedDogRecipe([{ op: 'vertex_group', select: { all: true }, name: 'unrelated', weight: 1 }])));
  // The sequence Studio Weight Paint sends: the group starts at 0 everywhere, then one dab paints some faces.
  const paintedScene = createAgentScene(paintedDogRecipe([
    { op: 'vertex_group', select: { all: true }, name: 'head', weight: 0 },
    { op: 'vertex_group', select: { faces: [0] }, name: 'head', weight: 1 },
  ]));
  const painted = skinOfBody(paintedScene);
  const headBone = paintedScene.exportRecipe().armatures[0].bones.findIndex(bone => bone.name === 'head');
  assert.ok(headBone >= 0);
  const group = painted.groups.head;
  assert.equal(group.length, painted.weights.length / 4);
  let paintedVertices = 0;
  for (let vertex = 0; vertex < group.length; vertex++) {
    if (group[vertex] === 1) {
      paintedVertices += 1;
      assert.ok(Math.abs(boneShare(painted, vertex, headBone) - 1) < 1e-6, `painted vertex ${vertex} follows only the head`);
      continue;
    }
    for (let slot = 0; slot < 4; slot++) {
      assert.equal(painted.indices[vertex * 4 + slot], automatic.indices[vertex * 4 + slot]);
      assert.equal(painted.weights[vertex * 4 + slot], automatic.weights[vertex * 4 + slot]);
    }
  }
  assert.ok(paintedVertices >= 3 && paintedVertices < group.length);
  assert.deepEqual(paintedScene.inspect().rig[0].skinned[0].paintedBones, ['head']);

  const half = skinOfBody(createAgentScene(paintedDogRecipe([{ op: 'vertex_group', select: { all: true }, name: 'head', weight: 0.5 }])));
  for (let vertex = 0; vertex < group.length; vertex++) {
    let total = 0;
    for (let slot = 0; slot < 4; slot++) total += half.weights[vertex * 4 + slot];
    assert.ok(Math.abs(total - 1) < 1e-6);
    assert.ok(Math.abs(boneShare(half, vertex, headBone) - 0.5) < 1e-6, "a painted share is exact");
  }
});

test('painted shares above one in total are scaled down, and a far vertex painted in full is not unweighted', () => {
  const segments = [{ head: [0, 0, 0], tail: [0, 1, 0] }, { head: [1, 0, 0], tail: [1, 1, 0] }];
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const options = { positions: [0, 0.5, 0, 9, 0.5, 0], meshMatrix: identity, segments, maxDistance: 0.5, softness: 0.05 };
  const result = computeSkinWeights({ ...options, paintedWeights: [new Float32Array([1, 0]), new Float32Array([1, 1])] });
  assert.deepEqual(Array.from(result.weights.slice(0, 2)), [0.5, 0.5]);
  assert.equal(result.indices[4], 1);
  assert.equal(result.weights[4], 1);
  assert.deepEqual(result.unweighted, []);
  assert.deepEqual(computeSkinWeights(options).unweighted, [1]);
});

test('a painted bone keeps its exact share and its slot, and the rest goes to the bones not painted there', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const twin = { head: [0, 0, 0], tail: [0, 1, 0] };
  const twins = computeSkinWeights({ positions: [0.1, 0.5, 0], meshMatrix: identity, segments: [twin, twin], maxDistance: 1, softness: 0.05, paintedWeights: [new Float32Array([0.5])] });
  assert.deepEqual(Array.from(twins.weights.slice(0, 2)), [0.5, 0.5]);

  const near = [0, 1, 2, 3].map(index => ({ head: [0.01 * index, 0, 0], tail: [0.01 * index, 1, 0] }));
  const far = { head: [50, 0, 0], tail: [50, 1, 0] };
  const crowded = computeSkinWeights({ positions: [0, 0.5, 0], meshMatrix: identity, segments: [...near, far], maxDistance: 1, softness: 0.05, paintedWeights: [undefined, undefined, undefined, undefined, new Float32Array([0.1])] });
  const farSlot = Array.from(crowded.indices.slice(0, 4)).indexOf(4);
  assert.ok(farSlot >= 0, "the painted bone keeps a slot against four nearer bones");
  assert.ok(Math.abs(crowded.weights[farSlot] - 0.1) < 1e-6);

  const allPainted = computeSkinWeights({ positions: [0.1, 0.5, 0], meshMatrix: identity, segments: [twin, twin], maxDistance: 1, softness: 0.05, paintedWeights: [new Float32Array([0.2]), new Float32Array([0.2])] });
  assert.deepEqual(Array.from(allPainted.weights.slice(0, 2)), [0.5, 0.5]);
});

test('a bone named like a built-in property keeps automatic weights when no group carries its name', () => {
  const recipe = paintedDogRecipe([{ op: 'vertex_group', select: { all: true }, name: 'unrelated', weight: 1 }]);
  recipe.armatures = [{ id: 'dog', bones: [{ name: 'toString', parent: null, head: [0, 0, 0], tail: [0, 0.5, 0] }] }];
  const scene = createAgentScene(recipe);
  assert.equal(scene.inspect().rig[0].skinned[0].paintedBones, undefined);
});
