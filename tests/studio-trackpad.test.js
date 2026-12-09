import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'floor', type: 'box', bevel: 0 },
      { id: 'cube', type: 'box', bevel: 0.04 },
    ],
    materials: [
      { id: 'stone', tag: 'surface', color: [0.3, 0.32, 0.35], roughness: 0.8, metallic: 0 },
      { id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 },
    ],
    nodes: [
      { id: 'ground', geometry: 'floor', material: 'stone', translation: [0, -0.2, 0], scale: [10, 0.4, 10] },
      { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
    ],
    motion: {
      duration: 2,
      tracks: [{ kind: 'node', id: 'hero', property: 'translation', keyframes: [{ time: 0, value: [0, 0.5, 0] }, { time: 2, value: [1, 0.5, 0] }] }],
    },
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

const LEFT = 40;
const TOP = 30;

function mountStudio(testContext, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer(), ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = { left: LEFT, top: TOP, width: 800, height: 600, right: 840, bottom: 630 };
  studio.renderNow();
  const canvas = viewport.querySelector('canvas');
  const viewWidget = viewport.querySelector('.crucible-studio-view-widget');
  const control = name => root.querySelector('.crucible-studio-settings-dialog').descendants().find(element => element.dataset?.setting === name);
  return { dom, studio, controller: studio.controller, root, viewport, canvas, viewWidget, control };
}

function cameraDistance(controller) {
  return Math.hypot(...controller.viewCamera.eye.map((value, axis) => value - controller.viewCamera.target[axis]));
}

test('auto trackpad: two-finger swipe orbits, gesture latch holds through momentum, Shift pans 2D, and notched mouse wheel zooms (#3818)', testContext => {
  const ui = mountStudio(testContext);
  const point = { clientX: LEFT + 400, clientY: TOP + 300 };
  const targetBefore = Array.from(ui.controller.viewCamera.target);
  const eyeBefore = Array.from(ui.controller.viewCamera.eye);

  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 12, deltaY: -8, timeStamp: 1000 });
  assert.notDeepEqual(Array.from(ui.controller.viewCamera.eye), eyeBefore, 'diagonal two-finger scroll orbits the camera');
  assert.deepEqual(Array.from(ui.controller.viewCamera.target), targetBefore, 'orbit leaves camera target unchanged');

  const eyeAfterSwipe = Array.from(ui.controller.viewCamera.eye);
  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 0, deltaY: -65, timeStamp: 1120 });
  assert.notDeepEqual(Array.from(ui.controller.viewCamera.eye), eyeAfterSwipe, 'fast momentum event stays latched as trackpad orbit');
  assert.deepEqual(Array.from(ui.controller.viewCamera.target), targetBefore, 'latched momentum does not switch to zoom');

  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 18, deltaY: -10, shiftKey: true, timeStamp: 1200 });
  assert.notDeepEqual(Array.from(ui.controller.viewCamera.target), targetBefore, 'Shift + two-finger pans camera target in 2D');

  const distanceBeforeMouse = cameraDistance(ui.controller);
  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 0, deltaY: 120, wheelDeltaY: -360, timeStamp: 2500 });
  assert.ok(cameraDistance(ui.controller) > distanceBeforeMouse, 'isolated notched mouse wheel after latch window zooms');
});

test('auto trackpad: integer and fractional Ctrl pinch zoom and Cmd+scroll zoom respect zoomDirection (#3818)', testContext => {
  const ui = mountStudio(testContext);
  const point = { clientX: LEFT + 400, clientY: TOP + 300 };

  let before = cameraDistance(ui.controller);
  dispatch(ui.canvas, 'wheel', { ...point, deltaY: -6, ctrlKey: true, timeStamp: 3000 });
  assert.ok(cameraDistance(ui.controller) < before, 'small integer ctrlKey pinch zooms in');

  before = cameraDistance(ui.controller);
  dispatch(ui.canvas, 'wheel', { ...point, deltaY: -2.5, ctrlKey: true, timeStamp: 3100 });
  assert.ok(cameraDistance(ui.controller) < before, 'fractional ctrlKey pinch zooms in');

  ui.control('zoomDirection').value = 'inverted';
  dispatch(ui.control('zoomDirection'), 'change');
  before = cameraDistance(ui.controller);
  dispatch(ui.canvas, 'wheel', { ...point, deltaY: -6, metaKey: true, timeStamp: 3200 });
  assert.ok(cameraDistance(ui.controller) > before, 'Cmd+two-finger zoom respects inverted zoomDirection');

  const timeBefore = ui.controller.motionTime;
  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 0, deltaY: 15, altKey: true, timeStamp: 3300 });
  assert.ok(ui.controller.motionTime > timeBefore, 'Alt+two-finger steps timeline');
});

test('trackpadNavigation preference switches between trackpad and mouse modes and persists (#3818)', testContext => {
  const saved = new Map();
  const ui = mountStudio(testContext, { preferenceStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } });
  const point = { clientX: LEFT + 400, clientY: TOP + 300 };

  assert.equal(ui.studio.preferences.trackpadNavigation, 'auto');
  ui.control('trackpadNavigation').value = 'trackpad';
  dispatch(ui.control('trackpadNavigation'), 'change');
  assert.equal(ui.studio.preferences.trackpadNavigation, 'trackpad');
  assert.equal(JSON.parse(saved.get('crucible-studio-preferences')).trackpadNavigation, 'trackpad');

  const targetBefore = Array.from(ui.controller.viewCamera.target);
  const eyeBefore = Array.from(ui.controller.viewCamera.eye);
  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 0, deltaY: 120, timeStamp: 4000 });
  assert.notDeepEqual(Array.from(ui.controller.viewCamera.eye), eyeBefore, 'forced trackpad mode orbits even on large integer deltaY');
  assert.deepEqual(Array.from(ui.controller.viewCamera.target), targetBefore);

  ui.control('trackpadNavigation').value = 'mouse';
  dispatch(ui.control('trackpadNavigation'), 'change');
  const distBefore = cameraDistance(ui.controller);
  dispatch(ui.canvas, 'wheel', { ...point, deltaX: 12, deltaY: -14, timeStamp: 4100 });
  assert.ok(cameraDistance(ui.controller) < distBefore, 'forced mouse mode zooms instead of orbiting on two-finger deltas');
});

test('Axis Gizmo orbits when dragged and snaps view when clicked (#3818)', testContext => {
  const ui = mountStudio(testContext);
  ui.studio.setPreference('motion', 'reduced');
  const eyeBefore = Array.from(ui.controller.viewCamera.eye);
  assert.ok(ui.viewWidget.querySelector('[data-view]'), 'view widget renders at least one view snap knob');

  dispatch(ui.viewWidget, 'pointerdown', { button: 0, pointerId: 1, clientX: 700, clientY: 60 });
  dispatch(ui.viewWidget, 'pointermove', { button: 0, pointerId: 1, clientX: 735, clientY: 75 });
  dispatch(ui.viewWidget, 'pointerup', { button: 0, pointerId: 1, clientX: 735, clientY: 75 });
  const eyeAfterDrag = Array.from(ui.controller.viewCamera.eye);
  assert.notDeepEqual(eyeAfterDrag, eyeBefore, 'dragging the Axis Gizmo orbits the camera');

  ui.viewWidget.querySelector('[data-view]').click();
  assert.deepEqual(Array.from(ui.controller.viewCamera.eye), eyeAfterDrag, 'click released right after drag does not snap view');

  dispatch(ui.viewWidget, 'pointerdown', { button: 0, pointerId: 2, clientX: 700, clientY: 60 });
  dispatch(ui.viewWidget, 'pointerup', { button: 0, pointerId: 2, clientX: 701, clientY: 60 });
  ui.viewWidget.querySelector('[data-view]').click();
  assert.notDeepEqual(Array.from(ui.controller.viewCamera.eye), eyeAfterDrag, 'plain click without drag snaps camera to the clicked axis view');
});
