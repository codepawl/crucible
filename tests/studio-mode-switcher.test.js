import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { byDataset, createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'daylight', lightDirection: [-2, 5, 3] },
  };
}

test('viewport Mode Switcher switches cleanly between Object, Edit, Paint, and Draw modes (#3833)', async testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  const root = dom.container.firstElementChild;
  const modeButton = byDataset(root, 'transformBar', 'mode');
  assert.ok(modeButton, 'mode switcher mounts in transform bar');
  assert.equal(modeButton.querySelector('.crucible-studio-mode-label').textContent, 'Object');

  studio.controller.selectNode('hero');
  byDataset(root, 'modeChoice', 'edit').click();
  await dom.settle();
  assert.equal(root.dataset.meshEdit, 'true');
  assert.equal(modeButton.querySelector('.crucible-studio-mode-label').textContent, 'Edit');

  byDataset(root, 'modeChoice', 'paint').click();
  await dom.settle();
  assert.equal(root.dataset.meshEdit, 'false');
  assert.equal(studio.controller.activeTab, 'paint');
  assert.equal(root.dataset.drawerOpen, 'false');
  assert.equal(modeButton.querySelector('.crucible-studio-mode-label').textContent, 'Paint');

  byDataset(root, 'modeChoice', 'draw').click();
  await dom.settle();
  assert.equal(modeButton.querySelector('.crucible-studio-mode-label').textContent, 'Draw');

  byDataset(root, 'modeChoice', 'object').click();
  await dom.settle();
  assert.equal(root.dataset.drawerOpen, 'false');
  assert.equal(modeButton.querySelector('.crucible-studio-mode-label').textContent, 'Object');
});
