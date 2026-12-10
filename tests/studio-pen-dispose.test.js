import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'stone', tag: 'surface', color: [0.3, 0.32, 0.35], roughness: 0.8, metallic: 0 }],
  nodes: [{ id: 'hero', geometry: 'cube', material: 'stone', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

test('disposing the whole Studio mid-draw removes the Pen marks and gives Escape, Enter and Backspace back', () => {
  const dom = installStudioDom();
  try {
    const studio = createStudio(dom.container, { recipe: structuredClone(RECIPE), renderer: createFakeRenderer() });
    const root = dom.container.firstElementChild;
    const viewport = root.querySelector('.crucible-studio-viewport');
    viewport.box = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };
    studio.renderNow();
    byLabel(root, 'Pen').click();
    const click = { button: 0, pointerId: 1, clientX: 140, clientY: 500 };
    assert.equal(dispatch(viewport, 'pointerdown', click).defaultPrevented, true, 'the Pen is on and takes the click');
    dispatch(viewport, 'pointerup', click);
    assert.ok(dom.document.querySelector('.crucible-studio-pen-bar'), 'the hint bar is there while drawing');
    assert.equal(dispatch(dom.document, 'keydown', { key: 'Backspace' }).defaultPrevented, true, 'a point is placed and the Pen takes Backspace');

    studio.dispose();

    assert.equal(dom.document.querySelector('.crucible-studio-pen-bar'), null, 'the hint bar is gone');
    assert.equal(dom.document.querySelector('.crucible-studio-pen-marks'), null, 'the overlay is gone');
    for (const key of ['Escape', 'Enter', 'Backspace']) {
      assert.equal(dispatch(dom.document, 'keydown', { key }).defaultPrevented, false, `${key} is the page's again`);
    }
  } finally {
    dom.uninstall();
  }
});
