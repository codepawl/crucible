import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { SCRUB_THUMB_WIDTH } from '../src/studio-timeline-keys.js';
import { createTimelineLocks, timelineLocksFor } from '../src/studio-timeline-row-toggles.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const TRACK_LEFT = 100;
const TRACK_WIDTH = 414;

const realSetTimeout = setTimeout;
const settle = () => new Promise(resolve => realSetTimeout(resolve, 20));

function mountLockedStudio(testContext) {
  const dom = installStudioDom();
  const container = dom.container;
  container.clientWidth = 0;
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box' }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
  const studio = createStudio(container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = container.firstElementChild;
  const controller = studio.controller;
  controller.selectNode('hero');
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(2);
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(0);
  const track = root.querySelector('.crucible-studio-track');
  track.box = { left: TRACK_LEFT, top: 0, width: TRACK_WIDTH, height: 32, right: TRACK_LEFT + TRACK_WIDTH, bottom: 32 };
  const duration = () => controller.exportRecipe().motion.duration;
  return {
    controller,
    root,
    addKey: root.querySelector('.crucible-studio-timeline-addkey'),
    marker: time => root.querySelectorAll('.crucible-studio-key').find(candidate => candidate.getAttribute('aria-label') === `Key at ${time.toFixed(2)} s`),
    clientXAt: time => TRACK_LEFT + SCRUB_THUMB_WIDTH / 2 + (time / duration()) * (TRACK_WIDTH - SCRUB_THUMB_WIDTH),
    keyTimes: () => controller.nodeKeyframeTimes('hero'),
  };
}

test('isPartLocked is true for a locked part or any locked channel of it, and never for a part with a longer name', () => {
  const locks = createTimelineLocks();
  assert.equal(locks.isPartLocked({ kind: 'node', id: 'hero' }), false);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'scale' });
  assert.equal(locks.isPartLocked({ kind: 'node', id: 'hero' }), true);
  assert.equal(locks.isPartLocked({ kind: 'node', id: 'hero2' }), false);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'scale' });
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  assert.equal(locks.isPartLocked({ kind: 'node', id: 'hero' }), true);
});

test('a locked channel refuses Add key, and unlocking lets it add', async testContext => {
  const ui = mountLockedStudio(testContext);
  const locks = timelineLocksFor(ui.controller);
  const before = JSON.stringify(ui.controller.exportRecipe().motion);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'scale' });
  ui.controller.setMotionTime(1);
  ui.addKey.click();
  await settle();
  assert.equal(JSON.stringify(ui.controller.exportRecipe().motion), before, 'no key was added');
  assert.deepEqual(ui.keyTimes(), [0, 2]);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'scale' });
  ui.addKey.click();
  await settle();
  assert.deepEqual(ui.keyTimes(), [0, 1, 2]);
});

test('a locked part refuses a scrub-bar marker drag, a nudge and a delete, and the keys stay', testContext => {
  const ui = mountLockedStudio(testContext);
  timelineLocksFor(ui.controller).toggleGroup({ kind: 'node', id: 'hero' });
  const marker = ui.marker(2);
  dispatch(marker, 'pointerdown', { clientX: ui.clientXAt(2) });
  dispatch(marker, 'pointermove', { clientX: ui.clientXAt(1) });
  dispatch(marker, 'pointerup', { clientX: ui.clientXAt(1) });
  dispatch(marker, 'keydown', { key: 'ArrowLeft' });
  dispatch(marker, 'keydown', { key: 'Delete' });
  assert.deepEqual(ui.keyTimes(), [0, 2], 'nothing moved and nothing was deleted');
});

test('one locked channel holds the whole scrub-bar diamond, and unlocking frees it', testContext => {
  const ui = mountLockedStudio(testContext);
  const locks = timelineLocksFor(ui.controller);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'rotation' });
  dispatch(ui.marker(2), 'keydown', { key: 'ArrowLeft' });
  assert.deepEqual(ui.keyTimes(), [0, 2]);
  locks.toggleChannel({ kind: 'node', id: 'hero', property: 'rotation' });
  dispatch(ui.marker(2), 'keydown', { key: 'ArrowLeft' });
  assert.notDeepEqual(ui.keyTimes(), [0, 2], 'unlocked, the same nudge moves the key');
});

const HERO_SCALE = { kind: 'node', id: 'hero', property: 'scale' };

function makeGatedController() {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box' }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', label: 'Hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  });
  const controller = createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(2);
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(1);
  return controller;
}

function mountGatedController() {
  const controller = makeGatedController();
  const announced = [];
  const locks = timelineLocksFor(controller, message => announced.push(String(message)));
  return { controller, locks, announced };
}

const PERSON_KEY_WRITERS = {
  'Add key and Anim Pro Key selected': controller => controller.insertNodeKeyframe('hero'),
  'a key move': controller => controller.moveNodeKeyframe('hero', 2, 1),
  'a key delete': controller => controller.deleteNodeKeyframe('hero', 2),
  'the property panel key button': controller => controller.togglePropertyKeyframe('hero', 'scale'),
  'the channel key button': controller => controller.toggleChannelKeyframe(HERO_SCALE),
  'a property key edit': controller => controller.updatePropertyKeyframe('hero', 'scale', 2, { time: 1 }),
  'a channel key edit': controller => controller.updateChannelKeyframe(HERO_SCALE, 2, { time: 1 }),
  'a property key delete': controller => controller.deletePropertyKeyframe('hero', 'scale', 2),
  'a box-select delete': controller => controller.deleteChannelKeyframes([{ target: HERO_SCALE, time: 2 }]),
  'a multi-key move': controller => controller.moveChannelKeyframes([{ target: HERO_SCALE, time: 2, toTime: 1 }]),
  'a curve interpolation change': controller => controller.setTrackInterpolationMode(HERO_SCALE, 'STEP'),
  'a panel motion write (Anim Pro and drawers)': controller => {
    const recipe = controller.exportRecipe();
    const tracks = recipe.motion.tracks.filter(track => track.property !== 'scale');
    controller.assertKeyTracksUnlocked(recipe.motion.tracks, tracks);
  },
};

const LOCK_SHAPES = {
  'a locked part': locks => locks.toggleGroup({ kind: 'node', id: 'hero' }),
  'one locked channel': locks => locks.toggleChannel(HERO_SCALE),
};

for (const [shapeName, lockIt] of Object.entries(LOCK_SHAPES)) {
  for (const [writerName, write] of Object.entries(PERSON_KEY_WRITERS)) {
    test(`${shapeName} refuses ${writerName} and leaves the recipe and undo stack alone`, () => {
      const { controller, locks } = mountGatedController();
      lockIt(locks);
      const recipeBefore = JSON.stringify(controller.exportRecipe());
      const undoBefore = controller.history.position;
      assert.throws(() => write(controller), /is locked, so its keys cannot be/);
      assert.equal(JSON.stringify(controller.exportRecipe()), recipeBefore);
      assert.equal(controller.history.position, undoBefore);
    });
  }
}

test('the lock message names the part by its name', () => {
  const { controller, locks } = mountGatedController();
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  assert.throws(() => controller.insertNodeKeyframe('hero'), /^RangeError: Hero is locked/);
});

test('unlocked rows still take every key edit', () => {
  const { controller, locks } = mountGatedController();
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  controller.insertNodeKeyframe('hero');
  assert.deepEqual(controller.nodeKeyframeTimes('hero'), [0, 1, 2]);
  controller.moveNodeKeyframe('hero', 1, 1.5);
  controller.deleteNodeKeyframe('hero', 1.5);
  assert.deepEqual(controller.nodeKeyframeTimes('hero'), [0, 2]);
});

test('a lock on one channel leaves the other channels editable', () => {
  const { controller, locks } = mountGatedController();
  locks.toggleChannel(HERO_SCALE);
  controller.updatePropertyKeyframe('hero', 'translation', 2, { time: 1.5 });
  const translationKeys = controller.nodePropertyKeys('hero').find(entry => entry.property === 'translation').keys;
  assert.ok(translationKeys.some(key => key.time === 1.5));
});

test('auto-key on a locked part moves the part, writes no key, and says so once per drag', () => {
  const { controller, locks, announced } = mountGatedController();
  controller.setAutoKey(true);
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  const motionBefore = JSON.stringify(controller.exportRecipe().motion);
  controller.setTool('translate');
  const handles = controller.gizmoHandles();
  const pointAt = distance => controller.projectWorldPoint([handles.pivot[0] + handles.handleLength + distance, handles.pivot[1], handles.pivot[2]]);
  const grab = pointAt(0);
  controller.beginGizmoDrag('x', grab.x, grab.y);
  const first = pointAt(0.5);
  const second = pointAt(1);
  controller.updateGizmoDrag(first.x, first.y);
  controller.updateGizmoDrag(second.x, second.y);
  assert.equal(controller.endGizmoDrag(), true);
  assert.equal(JSON.stringify(controller.exportRecipe().motion), motionBefore, 'no key written');
  assert.ok(Math.abs(controller.exportRecipe().nodes[0].translation[0] - 1) < 0.05, 'the part moved');
  assert.equal(announced.filter(message => /no key was written/.test(message)).length, 1);
});

test('a numeric edit with auto-key on a locked part applies and writes no key', () => {
  const { controller, locks, announced } = mountGatedController();
  controller.setAutoKey(true);
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  const motionBefore = JSON.stringify(controller.exportRecipe().motion);
  controller.updateNodeTransform('hero', { translation: [3, 0.5, 0] });
  assert.equal(JSON.stringify(controller.exportRecipe().motion), motionBefore);
  assert.equal(controller.exportRecipe().nodes[0].translation[0], 3);
  assert.equal(announced.length, 1);
});

test('undo and redo of an earlier key edit still work while the row is locked', () => {
  const { controller, locks } = mountGatedController();
  controller.insertNodeKeyframe('hero');
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.nodeKeyframeTimes('hero'), [0, 2]);
  assert.equal(controller.redo(), true);
  assert.deepEqual(controller.nodeKeyframeTimes('hero'), [0, 1, 2]);
});

test('deleting a part drops its lock, so a new part with the same id starts unlocked', testContext => {
  const ui = mountLockedStudio(testContext);
  const locks = timelineLocksFor(ui.controller);
  locks.toggleGroup({ kind: 'node', id: 'hero' });
  ui.controller.selectNode('hero');
  ui.controller.deleteSelected();
  ui.controller.applyImportOperations([{ type: 'add-node', node: { id: 'hero', geometry: 'cube', material: 'paint' } }]);
  ui.controller.selectNode('hero');
  ui.controller.setMotionTime(1);
  ui.controller.setMotionTime(0);
  assert.equal(locks.isPartLocked({ kind: 'node', id: 'hero' }), false);
  ui.controller.insertNodeKeyframe('hero');
  assert.deepEqual(ui.keyTimes(), [0]);
});
