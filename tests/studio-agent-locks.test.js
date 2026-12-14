import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };
const FILE = { filePath: '/scenes/room.json', fileName: 'room.json' };

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0 }],
    nodes: [
      { id: 'house', label: 'House', geometry: 'cube', material: 'paint' },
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
  const node = nodeId => studio.exportRecipe().nodes.find(candidate => candidate.id === nodeId);
  const lock = nodeId => studio.controller.applyImportOperations([{ type: 'set-node', id: nodeId, properties: { ...node(nodeId).properties, locked: true } }]);
  const status = () => root.querySelector('.crucible-studio-status').textContent;
  // What a host does after an agent step: write the session's recipe to the watched file and load it as an agent edit.
  const agentWrites = (edit) => {
    const recipe = studio.exportRecipe();
    edit(recipe);
    return studio.loadExternalTextFile(JSON.stringify(recipe), { ...FILE, agent: true });
  };
  const moveTo = (nodeId, translation) => recipe => { recipe.nodes.find(candidate => candidate.id === nodeId).translation = translation; };
  return { studio, node, lock, status, agentWrites, moveTo };
}

test('an agent edit to a locked node is refused, the scene bytes stay, and the person is told how to unlock', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  const bytesBefore = JSON.stringify(ui.studio.exportRecipe());
  await assert.rejects(ui.agentWrites(ui.moveTo('tree', [9, 0, 0])), /"tree" is locked.*unlock the part in the scene list/s);
  assert.equal(JSON.stringify(ui.studio.exportRecipe()), bytesBefore);
  assert.match(ui.status(), /"tree" is locked/);
  assert.match(ui.status(), /unlock the part in the scene list/);
});

test('an agent edit to an unlocked node applies, even while another node is locked', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  await ui.agentWrites(ui.moveTo('house', [0, 0, 3]));
  assert.deepEqual(ui.node('house').translation, [0, 0, 3]);
  assert.deepEqual(ui.node('tree').translation, [4, 0, 0]);
});

test('an agent edit along a locked axis is refused and along a free axis applies', async testContext => {
  const recipe = makeRecipe();
  recipe.nodes[1].properties = { lockedAxes: { translation: 'x' } };
  const ui = mountStudio(testContext, recipe);
  await assert.rejects(ui.agentWrites(ui.moveTo('tree', [9, 0, 0])), /locked/);
  assert.deepEqual(ui.node('tree').translation, [4, 0, 0]);
  await ui.agentWrites(ui.moveTo('tree', [4, 2, 0]));
  assert.deepEqual(ui.node('tree').translation, [4, 2, 0]);
});

test('an agent file that drops a lock the person set is refused', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  await assert.rejects(ui.agentWrites(recipe => { delete recipe.nodes.find(candidate => candidate.id === 'tree').properties; }), /lock/);
  assert.equal(ui.node('tree').properties.locked, true);
});

test('a person edit to a locked node applies, and undo of an agent edit works', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  ui.studio.controller.applyImportOperations([{ type: 'set-node', id: 'tree', translation: [5, 0, 0] }]);
  assert.deepEqual(ui.node('tree').translation, [5, 0, 0]);
  await ui.agentWrites(ui.moveTo('house', [0, 0, 3]));
  assert.deepEqual(ui.node('house').translation, [0, 0, 3]);
  ui.studio.controller.undo();
  assert.deepEqual(ui.node('house').translation, [0, 0, 0]);
  assert.deepEqual(ui.node('tree').translation, [5, 0, 0]);
});

test('a file opened by a person is not an agent edit and may replace locked parts', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  const recipe = ui.studio.exportRecipe();
  recipe.nodes.find(candidate => candidate.id === 'tree').translation = [1, 1, 1];
  await ui.studio.loadExternalTextFile(JSON.stringify(recipe), { ...FILE, agent: false });
  assert.deepEqual(ui.node('tree').translation, [1, 1, 1]);
});

test('redo after undoing an agent load brings the agent edit back', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  await ui.agentWrites(ui.moveTo('house', [0, 0, 3]));
  ui.studio.controller.undo();
  assert.deepEqual(ui.node('house').translation, [0, 0, 0]);
  assert.equal(ui.studio.controller.redo(), true);
  assert.deepEqual(ui.node('house').translation, [0, 0, 3]);
  assert.equal(ui.node('tree').properties.locked, true);
});

test('a refused agent load leaves the undo history and the dirty flag as they were', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  const labelsBefore = [...ui.studio.controller.history.labels];
  const dirtyBefore = ui.studio.dirty;
  await assert.rejects(ui.agentWrites(ui.moveTo('tree', [9, 0, 0])), /locked/);
  assert.deepEqual(ui.studio.controller.history.labels, labelsBefore);
  assert.equal(ui.studio.dirty, dirtyBefore);
});

test('2000 agent loads that each nudge a locked part by 5e-7 leave its bytes identical to the start', async testContext => {
  const ui = mountStudio(testContext);
  ui.lock('tree');
  const startBytes = JSON.stringify(ui.node('tree'));
  for (let step = 0; step < 2000; step += 1) {
    await ui.agentWrites(recipe => { recipe.nodes.find(candidate => candidate.id === 'tree').translation[0] += 5e-7; });
  }
  assert.equal(JSON.stringify(ui.node('tree')), startBytes);
});
