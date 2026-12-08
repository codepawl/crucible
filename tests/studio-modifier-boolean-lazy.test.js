import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { meshBooleansLoaded, setManifoldModuleLoader } from '../src/agent-scene.js';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [2, 2, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function mount(testContext) {
  const dom = installStudioDom();
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'hero-geo', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    nodes: [{ id: 'hero', label: 'Hero', geometry: 'hero-geo', material: 'grey' }],
    camera: CAMERA,
  };
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.renderNow();
  studio.controller.selectNode('hero');
  studio.setActiveTab('modifiers');
  return { dom, studio, root, panel: root.querySelector('.crucible-studio-modifiers') };
}

function clickAddBoolean(panel) {
  dispatch(panel.querySelector('.crucible-studio-modifier-add'), 'click');
  const row = panel.querySelector('.crucible-studio-modifier-add-menu').descendants().find(item => item.dataset.modifier === 'boolean');
  dispatch(row, 'click');
}

test('Adding Boolean from Add Modifier lazy-loads manifold-3d and reports loader errors cleanly', async testContext => {
  assert.equal(meshBooleansLoaded(), false);
  const ui = mount(testContext);

  // Failure path: loader rejects, error is announced and stack remains empty.
  setManifoldModuleLoader(() => Promise.reject(new Error('manifold offline')));
  clickAddBoolean(ui.panel);
  await ui.dom.settleUntil(() => /manifold offline/.test(ui.root.querySelector('.crucible-studio-status').textContent));
  assert.equal(meshBooleansLoaded(), false);
  assert.equal(ui.studio.exportRecipe().geometries[0].stack, undefined);

  // Rejection path on viewport context menu reports error cleanly when booleans are not loaded yet
  setManifoldModuleLoader(() => Promise.reject(new Error('context manifold offline')));
  const contextBoolean = ui.root.querySelector('#crucible-studio-pop-add-modifier').descendants().find(item => item.textContent === 'Boolean');
  assert.ok(contextBoolean);
  ui.studio.selectNode(null);
  dispatch(contextBoolean, 'click');
  assert.match(ui.root.querySelector('.crucible-studio-status').textContent, /Select a shape or a mesh/);
  ui.studio.selectNode('hero');
  dispatch(contextBoolean, 'click');
  await ui.dom.settleUntil(() => /context manifold offline/.test(ui.root.querySelector('.crucible-studio-status').textContent));
  assert.equal(meshBooleansLoaded(), false);

  // Success path: real loader loads manifold-3d and appends the Boolean modifier from viewport context menu
  setManifoldModuleLoader(() => import('manifold-3d'));
  dispatch(contextBoolean, 'click');
  await ui.dom.settleUntil(() => (ui.studio.exportRecipe().geometries[0].stack?.length ?? 0) === 1);
  assert.equal(meshBooleansLoaded(), true);
  assert.equal(ui.studio.exportRecipe().geometries[0].stack[0].op, 'boolean');

  // Panel path also succeeds when booleans are already loaded
  const ui2 = mount(testContext);
  clickAddBoolean(ui2.panel);
  await ui2.dom.settleUntil(() => (ui2.studio.exportRecipe().geometries[0].stack?.length ?? 0) === 1);
  assert.equal(ui2.studio.exportRecipe().geometries[0].stack[0].op, 'boolean');
});
