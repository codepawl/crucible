// A node hidden for a frame also leaves the light bake of a scene that settles its bake in slices (Studio) and of a scene with
// bake.rebake, and the result equals a one-shot bake of the same hidden set (issue 4413).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { closedRoom, freezeBakeClockForFile, lightmapBytesOf } from './support/agent-bake-rooms.mjs';

freezeBakeClockForFile();

const BLOCK = 'block';
const BAKE = { preset: 'draft', texelsPerUnit: 1, probes: false };
const MORE_SAMPLES = { type: 'set-bake', bake: { ...BAKE, samples: 40 } };

function room(blockFields, extra = {}) {
  const recipe = closedRoom({ bake: BAKE, ...extra });
  if (blockFields === null) recipe.nodes = recipe.nodes.filter(node => node.id !== BLOCK);
  else Object.assign(recipe.nodes.find(node => node.id === BLOCK), blockFields);
  return recipe;
}

const floorLight = scene => Array.from(lightmapBytesOf(scene, 'floor'));

function settledAfterEdit(recipe, hideBeforeSettling = null) {
  const scene = createAgentScene(recipe);
  scene.setBakeDeferral('previous');
  scene.apply([MORE_SAMPLES], { expectedRevision: 0 });
  assert.equal(scene.bakePending, true, 'the edit must defer its bake, or the test proves nothing');
  if (hideBeforeSettling) scene.setStageHiddenNodes(hideBeforeSettling);
  scene.settleBake();
  return scene;
}

const oneShot = scene => createAgentScene(scene.exportRecipe());

test('a settled bake leaves a node with visible false out of its lightmaps, like a one-shot bake', () => {
  const settled = settledAfterEdit(room({ visible: false }));
  const expected = oneShot(settled);
  assert.deepEqual(floorLight(settled), floorLight(expected));
  const shown = settledAfterEdit(room({}));
  assert.notDeepEqual(floorLight(shown), floorLight(settled), 'the block must change the floor light, or the test proves nothing');
});

test('a settled bake leaves a hidden collection out of its lightmaps', () => {
  const recipe = room({ collections: ['hiddenSet'] });
  recipe.collections = [{ id: 'hiddenSet', label: 'Hidden', visible: false }];
  const settled = settledAfterEdit(recipe);
  assert.deepEqual(floorLight(settled), floorLight(oneShot(settled)));
  assert.notDeepEqual(floorLight(settled), floorLight(settledAfterEdit(room({}))));
});

test('a shot that hides a node after a settled edit bakes without it and gives the bake back', () => {
  const scene = settledAfterEdit(room({}));
  const shown = floorLight(scene);
  const withoutBlock = floorLight(createAgentScene(room(null, { bake: MORE_SAMPLES.bake })));
  scene.setStageHiddenNodes([BLOCK]);
  assert.deepEqual(floorLight(scene), withoutBlock);
  scene.setStageHiddenNodes([]);
  assert.deepEqual(floorLight(scene), shown);
});

test('a shot that hides a node while the edit bakes lands the bake of the hidden set', () => {
  const settled = settledAfterEdit(room({}), [BLOCK]);
  assert.equal(settled.bakePending, false);
  assert.deepEqual(floorLight(settled), floorLight(createAgentScene(room(null, { bake: MORE_SAMPLES.bake }))));
  settled.setStageHiddenNodes([]);
  assert.deepEqual(floorLight(settled), floorLight(oneShot(settled)));
});

test('a shot that hides a node and shows it again while the edit bakes still lands the bake of the shown set', () => {
  const scene = createAgentScene(room({}));
  scene.setBakeDeferral('previous');
  scene.apply([MORE_SAMPLES], { expectedRevision: 0 });
  assert.equal(scene.bakePending, true);
  scene.setStageHiddenNodes([BLOCK]);
  scene.setStageHiddenNodes([]);
  scene.settleBake();
  assert.equal(scene.bakePending, false);
  assert.deepEqual(floorLight(scene), floorLight(oneShot(scene)));
  scene.setStageHiddenNodes([BLOCK]);
  assert.deepEqual(floorLight(scene), floorLight(createAgentScene(room(null, { bake: MORE_SAMPLES.bake }))));
});

test('a scene with nothing hidden settles to the bytes of a one-shot bake', () => {
  const settled = settledAfterEdit(room({}));
  assert.deepEqual(floorLight(settled), floorLight(oneShot(settled)));
});

const LIGHT_MOVES = { kind: 'light', id: 'point:0', property: 'position', keyframes: [{ time: 0, value: [0, 2, 0] }, { time: 2, value: [1, 2, 0] }] };

function movingRoom(blockFields) {
  const recipe = room(blockFields, { bake: { ...BAKE, rebake: true }, motion: { duration: 2, tracks: [LIGHT_MOVES] } });
  recipe.environment.pointLights = [{ position: [0, 2, 0], intensity: 10 }];
  return recipe;
}

test('bake.rebake leaves a hidden node out of the bake of the sampled pose', () => {
  const scene = createAgentScene(movingRoom({ visible: false }));
  scene.sampleMotion(2);
  const posed = room(null);
  posed.environment.pointLights = [{ position: [1, 2, 0], intensity: 10 }];
  assert.deepEqual(floorLight(scene), floorLight(createAgentScene(posed)));
  const shown = createAgentScene(movingRoom({}));
  shown.sampleMotion(2);
  assert.notDeepEqual(floorLight(shown), floorLight(scene), 'the block must change the floor light, or the test proves nothing');
});

test('bake.rebake bakes without the nodes a shot hides, and without them at a sampled pose', () => {
  const scene = createAgentScene(movingRoom({}));
  scene.setStageHiddenNodes([BLOCK]);
  scene.sampleMotion(2);
  const posed = room(null);
  posed.environment.pointLights = [{ position: [1, 2, 0], intensity: 10 }];
  assert.deepEqual(floorLight(scene), floorLight(createAgentScene(posed)));
  scene.setStageHiddenNodes([]);
  scene.sampleMotion(2);
  const shown = createAgentScene(movingRoom({}));
  shown.sampleMotion(2);
  assert.deepEqual(floorLight(scene), floorLight(shown));
});
