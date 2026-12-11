import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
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
