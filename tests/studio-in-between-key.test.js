import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';

function recipeWithTracks(tracks) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box' }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    motion: { duration: 4, tracks },
  };
}

function translationTrack(easing) {
  return {
    kind: 'node',
    id: 'hero',
    property: 'translation',
    keyframes: [
      { time: 0, value: [0, 0, 0], ...(easing ? { easing } : {}) },
      { time: 2, value: [4, 8, 0] },
    ],
  };
}

function controllerFor(tracks) {
  return createStudioController({ scene: createAgentScene(recipeWithTracks(tracks)), viewportWidth: 800, viewportHeight: 600 });
}

function keysOf(controller, property) {
  const track = controller.exportRecipe().motion.tracks.find(candidate => candidate.property === property);
  return track.keyframes;
}

test('50 percent is the plain midpoint even when the segment is eased', () => {
  const controller = controllerFor([translationTrack('easeInCubic')]);
  controller.insertNodeInBetweenKey('hero', 1);
  assert.deepEqual(keysOf(controller, 'translation').map(key => [key.time, key.value]), [
    [0, [0, 0, 0]],
    [1, [2, 4, 0]],
    [2, [4, 8, 0]],
  ]);
});

test('25 and 75 percent sit that far from the previous key', () => {
  const quarter = controllerFor([translationTrack()]);
  quarter.insertNodeInBetweenKey('hero', 1, 0.25);
  assert.deepEqual(keysOf(quarter, 'translation')[1].value, [1, 2, 0]);
  const threeQuarters = controllerFor([translationTrack()]);
  threeQuarters.insertNodeInBetweenKey('hero', 1, 0.75);
  assert.deepEqual(keysOf(threeQuarters, 'translation')[1].value, [3, 6, 0]);
});

test('rotation blends along the arc', () => {
  const half = Math.SQRT1_2;
  const controller = controllerFor([{
    kind: 'node',
    id: 'hero',
    property: 'rotation',
    keyframes: [
      { time: 0, value: [0, 0, 0, 1] },
      { time: 2, value: [0, half, 0, half] },
    ],
  }]);
  controller.insertNodeInBetweenKey('hero', 1);
  const [x, y, z, w] = keysOf(controller, 'rotation')[1].value;
  assert.ok(Math.abs(y - Math.sin(Math.PI / 8)) < 1e-3);
  assert.ok(Math.abs(w - Math.cos(Math.PI / 8)) < 1e-3);
  assert.equal(x, 0);
  assert.equal(z, 0);
});

test('a key already at the time is replaced', () => {
  const tracks = [translationTrack()];
  tracks[0].keyframes.splice(1, 0, { time: 1, value: [9, 9, 9] });
  const controller = controllerFor(tracks);
  controller.insertNodeInBetweenKey('hero', 1);
  const keys = keysOf(controller, 'translation');
  assert.equal(keys.length, 3);
  assert.deepEqual(keys[1].value, [2, 4, 0]);
});

test('a channel without a key on both sides is left alone', () => {
  const scaleTrack = { kind: 'node', id: 'hero', property: 'scale', keyframes: [{ time: 0, value: [1, 1, 1] }, { time: 0.5, value: [2, 2, 2] }] };
  const controller = controllerFor([translationTrack(), scaleTrack]);
  controller.insertNodeInBetweenKey('hero', 1);
  assert.equal(keysOf(controller, 'scale').length, 2);
  assert.equal(keysOf(controller, 'translation').length, 3);
});

test('throws a RangeError that asks for a key on each side when no channel qualifies', () => {
  const controller = controllerFor([translationTrack()]);
  assert.throws(() => controller.insertNodeInBetweenKey('hero', 3), error => error instanceof RangeError && /key on each side/.test(error.message));
});

test('a factor outside 0 to 1 throws and changes nothing', () => {
  const controller = controllerFor([translationTrack()]);
  assert.throws(() => controller.insertNodeInBetweenKey('hero', 1, 1.5), /factor must be a number from 0 to 1/);
  assert.throws(() => controller.insertNodeInBetweenKey('hero', 1, -0.1), RangeError);
  assert.equal(keysOf(controller, 'translation').length, 2);
});

test('one undo restores the recipe', () => {
  const controller = controllerFor([translationTrack()]);
  const before = structuredClone(controller.exportRecipe());
  controller.insertNodeInBetweenKey('hero', 1);
  controller.undo();
  assert.deepEqual(controller.exportRecipe(), before);
});

test('the timeline strip adds the in-between key at the playhead with its percent field', async testContext => {
  const { createStudio } = await import('../src/studio.js');
  const { byLabel, createFakeRenderer, dispatch, installStudioDom } = await import('./support/studio-dom.mjs');
  const dom = installStudioDom();
  dom.container.clientWidth = 0;
  const studio = createStudio(dom.container, { recipe: recipeWithTracks([translationTrack()]), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');
  studio.controller.setMotionTime(1);
  byLabel(root, 'In-between key percent from the previous key to the next').value = '25';
  dispatch(byLabel(root, 'Add an in-between key at the playhead'), 'click');
  assert.deepEqual(keysOf(studio.controller, 'translation')[1].value, [1, 2, 0]);
});

test('an empty percent field adds no key', async testContext => {
  const { createStudio } = await import('../src/studio.js');
  const { byLabel, createFakeRenderer, dispatch, installStudioDom } = await import('./support/studio-dom.mjs');
  const dom = installStudioDom();
  dom.container.clientWidth = 0;
  const studio = createStudio(dom.container, { recipe: recipeWithTracks([translationTrack()]), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.controller.selectNode('hero');
  studio.controller.setMotionTime(1);
  const keyCountBefore = keysOf(studio.controller, 'translation').length;
  byLabel(root, 'In-between key percent from the previous key to the next').value = '';
  dispatch(byLabel(root, 'Add an in-between key at the playhead'), 'click');
  assert.equal(keysOf(studio.controller, 'translation').length, keyCountBefore);
});
