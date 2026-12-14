import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createMeshEditor } from '../src/studio-mesh-edit.js';
import { selectByProblem } from '../src/mesh-select-problems.js';
import { problemRows } from '../src/studio-mesh-problems.js';
import { registeredStudioTabs } from '../src/studio-registry.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
// A box has the edge between vertices 0 and 1 in two faces; a triangle on it makes three faces meet there.
const THIRD_FACE_ON_AN_EDGE = { op: 'make_face', vertices: [0, 1, 6] };

function recipeOf(edits = []) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'box', bevel: 0 }, edits }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'grey' }],
    camera: CAMERA,
  };
}

function mount(testContext, recipe) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.renderNow();
  studio.controller.selectNode('hero');
  studio.setActiveTab('mesh-problems');
  const panel = root.querySelector('.crucible-studio-problems');
  return { dom, studio, controller: studio.controller, root, panel };
}

async function finishCheck(ui) {
  ui.dom.runAnimationFrames(0);
  ui.dom.runTimers();
  await ui.dom.settle();
}

const rowsOf = ui => ui.panel.querySelectorAll('.crucible-studio-problems-row');
const rowOf = (ui, code) => rowsOf(ui).find(row => row.dataset.code === code);
const countOf = row => row.querySelector('.crucible-studio-problems-count').textContent;

test('the tab is registered for Build', () => {
  const tab = registeredStudioTabs().find(candidate => candidate.id === 'mesh-problems');
  assert.equal(tab.label, 'Mesh problems');
  assert.deepEqual(tab.workspaces.map(workspace => workspace.id), ['build']);
});

test('a mesh with one edge shared by three faces shows one row with count 1, and a click selects its 3 faces in Edit mode', async testContext => {
  const ui = mount(testContext, recipeOf([THIRD_FACE_ON_AN_EDGE]));
  assert.equal(rowsOf(ui).length, 0, 'nothing is measured before the mesh rests');
  await finishCheck(ui);
  const row = rowOf(ui, 'non-manifold-edge');
  assert.equal(row.tagName, 'BUTTON');
  assert.equal(countOf(row), '1');
  assert.equal(rowsOf(ui).filter(candidate => candidate.dataset.code === 'non-manifold-edge').length, 1);
  dispatch(row, 'click');
  await ui.dom.settleUntil(() => ui.root.dataset.meshEdit === 'true' && /Selected/.test(ui.root.querySelector('.crucible-studio-status').textContent));
  assert.equal(ui.root.dataset.meshEdit, 'true');
  assert.match(ui.root.querySelector('.crucible-studio-status').textContent, /Selected 3 faces for edges shared by three or more faces/);
});

test('the editor holds exactly the 3 faces of the problem after the selection is set', () => {
  const controller = createStudioController({ scene: createAgentScene(recipeOf([THIRD_FACE_ON_AN_EDGE])), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const editor = createMeshEditor({ controller, announce: () => {}, getRenderer: () => ({}), updatePart: () => {} });
  assert.equal(editor.enter().ok, true);
  const mask = selectByProblem(editor.cage.mesh, { problem: 'non-manifold-edge' }, 'faces');
  const faces = [...mask.keys()].filter(face => mask[face]);
  assert.equal(editor.selectElements('face', faces), 3);
  assert.deepEqual(editor.selection, { mode: 'face', indices: faces });
  assert.equal(editor.selectElements('vertex', [0]), 1);
  assert.deepEqual(editor.selection, { mode: 'vertex', indices: [0] });
});

test('a clean cube shows one calm line and no button', async testContext => {
  const ui = mount(testContext, recipeOf());
  await finishCheck(ui);
  assert.equal(rowsOf(ui).length, 1);
  assert.equal(rowsOf(ui)[0].querySelector('.crucible-studio-problems-title').textContent, 'No problems found.');
  assert.equal(ui.panel.querySelectorAll('button').length, 0);
});

test('the list follows an edit and its undo', async testContext => {
  const ui = mount(testContext, recipeOf());
  await finishCheck(ui);
  assert.equal(rowOf(ui, 'non-manifold-edge'), undefined);
  ui.controller.applyImportOperations([{ type: 'edit-mesh', geometry: 'shape', edits: [THIRD_FACE_ON_AN_EDGE] }], { detail: { kind: 'topology', nodeId: 'hero' } });
  await finishCheck(ui);
  assert.equal(countOf(rowOf(ui, 'non-manifold-edge')), '1');
  ui.controller.undo();
  await finishCheck(ui);
  assert.equal(rowOf(ui, 'non-manifold-edge'), undefined);
  assert.equal(rowsOf(ui)[0].dataset.code, 'ok');
});

test('with nothing selected the tab says to select a mesh', testContext => {
  const ui = mount(testContext, recipeOf());
  ui.controller.selectNode(null);
  ui.studio.setActiveTab('mesh-problems');
  assert.equal(ui.panel.querySelector('.crucible-studio-problems-empty').textContent, 'Select a mesh to look for problems.');
});

test('a problem that cannot be selected is a plain row with its count, and one that can is a button', () => {
  const rows = problemRows([
    { kind: 'thin-wall', severity: 'warning', count: 5 },
    { kind: 'loose-vertex', severity: 'warning', count: 2 },
    { kind: 'inconsistent-winding', severity: 'error', count: 9, flipFaces: [1, 2, 3] },
  ]);
  assert.deepEqual(rows.map(row => [row.code, row.count, row.selectAs]), [['thin-wall', 5, null], ['loose-vertex', 2, 'verts'], ['inconsistent-winding', 3, 'faces']]);
  assert.equal(rows[0].title, 'Thin walls');
});
