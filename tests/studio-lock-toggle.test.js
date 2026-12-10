import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { lockOperationFor, lockOwnersOf, lockStateOf } from '../src/studio-lock-toggle.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes: [
      { id: 'house', label: 'House', geometry: 'cube', material: 'paint' },
      { id: 'door', label: 'Door', geometry: 'cube', material: 'paint', parent: 'house', translation: [1, 0, 0] },
      { id: 'tree', label: 'Tree', geometry: 'cube', material: 'paint', translation: [4, 0, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function mountStudio(testContext, recipe = makeRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();
  const lockButton = nodeId => root.querySelectorAll('.crucible-studio-tree-row')
    .find(row => row.dataset.sceneObject === undefined
      && row.querySelector('.crucible-studio-tree-label').textContent === nodeId)
    .querySelector('.crucible-studio-tree-lock');
  const node = nodeId => studio.exportRecipe().nodes.find(candidate => candidate.id === nodeId);
  return { studio, lockButton, node };
}

test('the lock operation sets properties.locked and removes the key to unlock, keeping other properties', () => {
  const locked = lockOperationFor({ id: 'a', properties: { note: 'x' } }, true);
  assert.deepEqual(locked, { type: 'set-node', id: 'a', properties: { note: 'x', locked: true } });
  const unlocked = lockOperationFor({ id: 'a', properties: { note: 'x', locked: true } }, false);
  assert.deepEqual(unlocked.properties, { note: 'x' });
  assert.equal('locked' in lockOperationFor({ id: 'b', properties: { locked: true } }, false).properties, false);
});

test('a node under a locked ancestor reports the nearest locked ancestor as its owner', () => {
  const nodes = [
    { id: 'a', properties: { locked: true } },
    { id: 'b', parent: 'a' },
    { id: 'c', parent: 'b' },
    { id: 'd' },
  ];
  const owners = lockOwnersOf(nodes);
  assert.equal(lockStateOf(nodes[0], owners), 'own');
  assert.equal(lockStateOf(nodes[2], owners), 'inherited');
  assert.equal(owners.get('c'), 'a');
  assert.equal(lockStateOf(nodes[3], owners), 'none');
});

test('the lock button writes properties.locked, clears the key, and undo restores each step (#3887)', testContext => {
  const ui = mountStudio(testContext);
  const button = ui.lockButton('Tree');
  assert.equal(button.getAttribute('aria-label'), 'Lock Tree against agent changes');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  button.click();
  assert.equal(ui.node('tree').properties.locked, true);
  assert.equal(ui.studio.dirty, true);
  const pressed = ui.lockButton('Tree');
  assert.equal(pressed.getAttribute('aria-pressed'), 'true');
  assert.equal(pressed.getAttribute('aria-label'), 'Unlock Tree');
  pressed.click();
  assert.equal(ui.node('tree').properties === undefined || !('locked' in ui.node('tree').properties), true, 'no locked key is left behind');
  ui.studio.controller.undo();
  assert.equal(ui.node('tree').properties.locked, true);
  ui.studio.controller.undo();
  assert.equal(ui.node('tree').properties?.locked, undefined);
});

test('a child of a locked node shows a dimmed, inert lock that names the ancestor', testContext => {
  const ui = mountStudio(testContext);
  ui.lockButton('House').click();
  const inherited = ui.lockButton('Door');
  assert.equal(inherited.dataset.lock, 'inherited');
  assert.equal(inherited.getAttribute('aria-disabled'), 'true');
  assert.equal(inherited.getAttribute('aria-pressed'), null);
  assert.match(inherited.getAttribute('title'), /House/);
  inherited.click();
  assert.equal(ui.node('door').properties?.locked, undefined, 'a click on an inherited lock changes nothing');
  assert.equal(ui.lockButton('Tree').dataset.lock, 'none');
});

test('an agent edit to a node is refused after the person locks it, and allowed after unlocking', testContext => {
  const ui = mountStudio(testContext);
  const move = { type: 'set-node', id: 'tree', translation: [9, 0, 0] };
  ui.lockButton('Tree').click();
  const scene = ui.studio.scene;
  assert.throws(() => scene.apply([move], { expectedRevision: scene.revision, actor: 'agent' }), /locked/);
  assert.deepEqual(ui.node('tree').translation, [4, 0, 0]);
  ui.lockButton('Tree').click();
  scene.apply([move], { expectedRevision: scene.revision, actor: 'agent' });
  assert.deepEqual(ui.node('tree').translation, [9, 0, 0]);
});

test('locking a node that has lockedAxes and another property keeps both, and unlocking removes only the lock', testContext => {
  const recipe = makeRecipe();
  recipe.nodes[2].properties = { lockedAxes: { translation: 'y' }, note: 'keep' };
  const ui = mountStudio(testContext, recipe);
  ui.lockButton('Tree').click();
  assert.deepEqual(ui.node('tree').properties, { lockedAxes: { translation: 'y' }, note: 'keep', locked: true });
  ui.lockButton('Tree').click();
  assert.deepEqual(ui.node('tree').properties, { lockedAxes: { translation: 'y' }, note: 'keep' });
});

test('lock then unlock on a node with no properties returns the recipe bytes of the start', testContext => {
  const ui = mountStudio(testContext);
  const start = JSON.stringify(ui.studio.exportRecipe());
  ui.lockButton('Tree').click();
  ui.lockButton('Tree').click();
  assert.equal(JSON.stringify(ui.studio.exportRecipe()), start);
  assert.equal('properties' in ui.node('tree'), false);
});

test('the undo step is named Lock <name> or Unlock <name>', testContext => {
  const ui = mountStudio(testContext);
  ui.lockButton('Tree').click();
  ui.lockButton('Tree').click();
  const { labels } = ui.studio.controller.history;
  assert.deepEqual(labels.slice(-2), ['Lock Tree', 'Unlock Tree']);
});

test('renaming the locking ancestor refreshes the title of its child', testContext => {
  const ui = mountStudio(testContext);
  ui.lockButton('House').click();
  assert.match(ui.lockButton('Door').getAttribute('title'), /House/);
  ui.studio.controller.updateNodeTransform('house', { label: 'Villa' });
  assert.match(ui.lockButton('Door').getAttribute('title'), /Villa/);
});
