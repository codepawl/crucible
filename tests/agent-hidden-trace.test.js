// A node hidden for a frame (a shot's hiddenNodes, visible: false, a hidden collection) is absent from the light bake, the floor sky and
// the object reflection probes of that frame, and a crossfade between two shots keeps each set's staging (issue 4396).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { bakesTraced } from '../src/agent-bake.js';
import { traceExcludedNodeIds } from '../src/agent-hidden-trace.js';
import { closedRoom, freezeBakeClockForFile, lightmapBytesOf } from './support/agent-bake-rooms.mjs';

freezeBakeClockForFile();

const BLOCK = 'block';

function room(blockFields) {
  const recipe = closedRoom({ bake: { preset: 'draft', texelsPerUnit: 1, probes: false } });
  if (blockFields === null) recipe.nodes = recipe.nodes.filter(node => node.id !== BLOCK);
  else Object.assign(recipe.nodes.find(node => node.id === BLOCK), blockFields);
  return recipe;
}

const floorLight = scene => lightmapBytesOf(scene, 'floor');

test('a node with visible false leaves the bake: the floor is lit as in a scene without it', () => {
  const withoutBlock = floorLight(createAgentScene(room(null)));
  const shown = floorLight(createAgentScene(room({})));
  assert.notDeepEqual(shown, withoutBlock, 'the block must change the floor light, or the test proves nothing');
  assert.deepEqual(floorLight(createAgentScene(room({ visible: false }))), withoutBlock);
});

test('a node in a hidden collection leaves the bake', () => {
  const recipe = room({ collections: ['hiddenSet'] });
  recipe.collections = [{ id: 'hiddenSet', label: 'Hidden', visible: false }];
  assert.deepEqual(floorLight(createAgentScene(recipe)), floorLight(createAgentScene(room(null))));
});

test('a node with a visible track keeps lighting the scene, as its visibility changes with time', () => {
  const recipe = room({});
  recipe.motion = { duration: 2, tracks: [{ kind: 'node', id: BLOCK, property: 'visible', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 0 }] }] };
  assert.deepEqual(floorLight(createAgentScene(recipe)), floorLight(createAgentScene(room({}))));
});

test('a shot that hides a node bakes without it, and the next shot gets the bake back', () => {
  const scene = createAgentScene(room({}));
  const shown = floorLight(scene);
  const withoutBlock = floorLight(createAgentScene(room(null)));
  scene.setStageHiddenNodes([BLOCK]);
  assert.deepEqual(floorLight(scene), withoutBlock);
  scene.setStageHiddenNodes([]);
  assert.deepEqual(floorLight(scene), shown);
});

test('a crossfade between two hidden sets stages each set once and traces nothing more', () => {
  const scene = createAgentScene(room({}));
  scene.setStageHiddenNodes([BLOCK]);
  const hidingBlock = scene.parts;
  scene.setStageHiddenNodes(['bulb']);
  const hidingBulb = scene.parts;
  assert.notEqual(hidingBlock, hidingBulb);
  const traced = bakesTraced();
  for (let frame = 0; frame < 6; frame++) {
    scene.setStageHiddenNodes([BLOCK]);
    assert.equal(scene.parts, hidingBlock);
    scene.setStageHiddenNodes(['bulb']);
    assert.equal(scene.parts, hidingBulb);
  }
  assert.equal(bakesTraced(), traced);
});

test('swapping back to a cached hidden set leaves no bake-stale diagnostic', () => {
  const recipe = room({});
  recipe.motion = { duration: 2, loop: false, tracks: [{ kind: 'node', id: 'bulb', property: 'translation', keyframes: [{ time: 0, value: [0.9, 2.5, 0.6] }, { time: 2, value: [0.9, 2.5, 0.6] }] }] };
  const scene = createAgentScene(recipe);
  for (const hidden of [[BLOCK], ['bulb'], [BLOCK], []]) {
    scene.setStageHiddenNodes(hidden);
    assert.deepEqual(scene.bakeStaleness(), [], `hidden ${hidden.join()}`);
  }
});

test('more hidden sets than are kept still return to the unhidden frame without a new bake', () => {
  const scene = createAgentScene(room({}));
  const before = scene.parts;
  for (const id of [BLOCK, 'bulb', 'left', 'right', 'back', 'front', 'floor']) scene.setStageHiddenNodes([id]);
  scene.setStageHiddenNodes([]);
  assert.equal(scene.parts, before);
});

test('an unhidden frame keeps the exact parts it had before a shot hid a node', () => {
  const scene = createAgentScene(room({}));
  const before = scene.parts;
  scene.setStageHiddenNodes([BLOCK]);
  scene.setStageHiddenNodes([]);
  assert.equal(scene.parts, before);
});

function stillLife(boxFields) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }, { id: 'ball', type: 'sphere' }],
    materials: [{ id: 'floor', color: [0.6, 0.6, 0.65], roughness: 0.9 }, { id: 'red', color: [0.9, 0.1, 0.1], roughness: 0.5 }, { id: 'chrome', color: [0.95, 0.95, 0.95], metallic: 1, roughness: 0.05 }],
    nodes: [
      { id: 'ground', geometry: 'box', material: 'floor', translation: [0, -0.05, 0], scale: [6, 0.1, 6] },
      ...(boxFields ? [{ id: 'crate', geometry: 'box', material: 'red', translation: [-0.9, 0.4, 0], scale: [0.6, 0.8, 0.6], ...boxFields }] : []),
      { id: 'ball', geometry: 'ball', material: 'chrome', translation: [0.6, 0.5, 0], scale: [0.5, 0.5, 0.5] },
    ],
    camera: { eye: [0, 1.2, 3], target: [0, 0.5, 0], fov: 50, near: 0.05, far: 20 },
    environment: {},
  };
}

const probeOf = scene => scene.parts.find(part => part.name === 'ball').material.environmentProbe;

test('a node with visible false is absent from the reflection of a chrome ball', () => {
  const without = probeOf(createAgentScene(stillLife(null)));
  assert.notDeepEqual(probeOf(createAgentScene(stillLife({}))), without, 'the crate must show in the probe, or the test proves nothing');
  assert.deepEqual(probeOf(createAgentScene(stillLife({ visible: false }))), without);
});

test('a node in a hidden collection is absent from the reflection of a chrome ball', () => {
  const recipe = stillLife({ collections: ['hiddenSet'] });
  recipe.collections = [{ id: 'hiddenSet', label: 'Hidden', visible: false }];
  assert.deepEqual(probeOf(createAgentScene(recipe)), probeOf(createAgentScene(stillLife(null))));
});

test('traceExcludedNodeIds joins what a shot hides with what is hidden all along, and keeps keyed nodes', () => {
  const recipe = stillLife({ visible: false });
  recipe.nodes.push({ id: 'child', parent: 'crate', geometry: 'box', material: 'red' }, { id: 'keyed', geometry: 'box', material: 'red', visible: false });
  recipe.motion = { duration: 1, tracks: [{ kind: 'node', id: 'keyed', property: 'visible', keyframes: [{ time: 0, value: 0 }, { time: 1, value: 1 }] }] };
  assert.deepEqual([...traceExcludedNodeIds(recipe, new Set(), new Set(['ball']))].sort(), ['ball', 'child', 'crate']);
  assert.deepEqual([...traceExcludedNodeIds(stillLife({}), new Set(), new Set())], []);
});

function sunRoom(blockFields) {
  const recipe = room(blockFields);
  delete recipe.bake;
  Object.assign(recipe.environment, { keyIntensity: 3, lightDirection: [0.3, 1, 0.2] });
  Object.assign(recipe.nodes.find(node => node.id === 'ceiling'), { translation: [-0.4, 3.05, 0], scale: [3.2, 0.1, 4] });
  return recipe;
}

const floorColours = scene => Array.from(scene.parts.find(part => part.name === 'floor').geometry.colors ?? []);

test('a hidden node leaves the floor sky trace: the floor is shaded as in a scene without it', () => {
  const without = floorColours(createAgentScene(sunRoom(null)));
  assert.ok(without.length > 0, 'the closed room with a sun must get a traced floor');
  assert.notDeepEqual(floorColours(createAgentScene(sunRoom({}))), without, 'the block must shade the floor, or the test proves nothing');
  assert.deepEqual(floorColours(createAgentScene(sunRoom({ visible: false }))), without);
  const scene = createAgentScene(sunRoom({}));
  scene.setStageHiddenNodes([BLOCK]);
  assert.deepEqual(floorColours(scene), without);
});
