import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { variationRound } from '../src/studio-assist.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function sceneRecipe({ bevel = 0, height = 0.5 } = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, height, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mountStudio(testContext, { desktop = {}, recipe = sceneRecipe() } = {}) {
  const dom = installStudioDom();
  const renderers = [];
  const createRenderer = () => {
    const renderer = createFakeRenderer();
    renderers.push(renderer);
    return renderer;
  };
  const studio = createStudio(dom.container, { recipe, createRenderer, desktop });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();
  return { dom, root, studio, controller: studio.controller, renderers };
}

const assistCard = ui => ui.root.descendants().find(element => element.dataset.card === 'assist') ?? null;
const bevelOf = controller => controller.exportRecipe().geometries.find(geometry => geometry.id === controller.exportRecipe().nodes[0].geometry).bevel;

test('the Assist card is part of the desktop app only', testContext => {
  assert.ok(assistCard(mountStudio(testContext)), 'the desktop app shows the Assist card');
  assert.equal(assistCard(mountStudio(testContext, { desktop: null })), null, 'the web page keeps its layout');
});

test('a suggestion shows on hover with no history step, and a click keeps it as one named step', testContext => {
  const ui = mountStudio(testContext);
  ui.controller.selectNode('hero');
  const suggestion = byDataset(assistCard(ui), 'suggestion', 'round-edges');
  dispatch(suggestion, 'pointerenter');
  assert.ok(bevelOf(ui.controller) > 0, 'the hover shows rounded edges');
  assert.equal(ui.controller.history.labels.length, 0);
  dispatch(suggestion, 'pointerleave');
  assert.equal(bevelOf(ui.controller), 0, 'leaving puts the scene back');
  dispatch(suggestion, 'pointerenter');
  suggestion.click();
  assert.ok(bevelOf(ui.controller) > 0);
  assert.deepEqual(ui.controller.history.labels, ['Round the edges']);
  ui.controller.undo();
  assert.equal(bevelOf(ui.controller), 0, 'undo takes the whole suggestion back');
});

test('an object that floats is offered a place on the floor', testContext => {
  const ui = mountStudio(testContext, { recipe: sceneRecipe({ bevel: 0.04, height: 2 }) });
  ui.controller.selectNode('hero');
  byDataset(assistCard(ui), 'suggestion', 'rest-on-floor').click();
  assert.ok(Math.abs(ui.controller.nodeBounds('hero').min[1]) < 1e-6, 'the bottom of the object now rests on y 0');
  assert.deepEqual(ui.controller.history.labels, ['Set it on the floor']);
});

test('Try 3 draws three lights as pictures, and a pick is one step that opens the Look panel', testContext => {
  const ui = mountStudio(testContext);
  const card = assistCard(ui);
  const before = ui.controller.exportRecipe();
  byDataset(card, 'assistKind', 'light').click();
  const variations = card.descendants().filter(element => element.dataset.variation !== undefined);
  assert.equal(variations.length, 3);
  assert.ok(variations.every(element => element.dataset.variation !== 'studio'), 'the light in use is not offered again');
  const renderersBefore = ui.renderers.length;
  for (let step = 0; step < 10; step += 1) ui.dom.runTimers();
  assert.ok(ui.renderers.length >= renderersBefore + 3, 'each variation is drawn with its own small renderer');
  assert.deepEqual(ui.controller.exportRecipe(), before, 'drawing the pictures leaves the scene as it was');
  assert.equal(ui.controller.history.labels.length, 0);
  const pick = variations[0];
  const setup = pick.dataset.variation;
  pick.click();
  assert.equal(ui.controller.exportRecipe().environment.setup, setup);
  assert.equal(ui.controller.history.labels.length, 1);
  assert.match(ui.controller.history.labels[0], /^Light: /);
  assert.equal(ui.controller.activeTab, 'look');
});

test('Try 3 for a material is off until the selection has one', testContext => {
  const ui = mountStudio(testContext);
  ui.controller.selectNode(null);
  const materialButton = byDataset(assistCard(ui), 'assistKind', 'material');
  assert.equal(materialButton.disabled, true);
  ui.controller.selectNode('hero');
  assert.equal(materialButton.disabled, false);
});

test('an agent edit is one named step the person keeps or takes back from the Assist card', async testContext => {
  const ui = mountStudio(testContext);
  const before = ui.controller.exportRecipe();
  const edited = structuredClone(before);
  edited.nodes[0].translation = [1, 0.5, 0];
  await ui.studio.loadExternalTextFile(JSON.stringify(edited), { agent: { name: 'Claude' } });
  assert.deepEqual(ui.controller.history.labels, ['Claude edit']);
  const row = assistCard(ui).descendants().find(element => element.getAttribute('aria-label') === 'Agent change');
  assert.equal(row.hasAttribute('hidden'), false);
  row.descendants().find(element => element.ownText === 'Undo').click();
  assert.deepEqual(ui.controller.exportRecipe().nodes[0].translation, before.nodes[0].translation);
  assert.equal(row.hasAttribute('hidden'), true);
});

test('a later edit retires the Keep or Undo row, so Undo never takes back the wrong step', async testContext => {
  const ui = mountStudio(testContext);
  const edited = structuredClone(ui.controller.exportRecipe());
  edited.nodes[0].translation = [1, 0.5, 0];
  await ui.studio.loadExternalTextFile(JSON.stringify(edited), { agent: { name: 'Claude' } });
  ui.controller.updateMaterial('paint', { roughness: 0.9 });
  const row = assistCard(ui).descendants().find(element => element.getAttribute('aria-label') === 'Agent change');
  assert.equal(row.hasAttribute('hidden'), true);
});

test('each round of variations shows the next three options, wrapping around', () => {
  const options = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(variationRound(options, 0), ['a', 'b', 'c']);
  assert.deepEqual(variationRound(options, 1), ['d', 'e', 'a']);
  assert.deepEqual(variationRound(['a', 'b'], 3), ['a', 'b']);
});
