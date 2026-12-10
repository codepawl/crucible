import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { formatPrintLength } from '../src/studio-print-check.js';
import { countOpenEdges } from '../src/mesh-print-check.js';
import { sceneLengthUnit } from '../src/studio-units.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0.08, 0.06, 0.12], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.01, far: 10 };
const TWENTY_MILLIMETRES = [0.02, 0.02, 0.02];

function recipeWith(nodeScale, { open = false, units } = {}) {
  const base = { type: 'box', bevel: 0 };
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    ...(units ? { output: { width: 1920, height: 1080, fps: 24, units } } : {}),
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'part', type: 'mesh', base, edits: open ? [{ op: 'delete', select: { tag: 'top' } }] : [] }],
    nodes: [{ id: 'part', geometry: 'part', material: 'grey', label: 'Part', scale: nodeScale }],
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
  studio.controller.selectNode('part');
  studio.setActiveTab('print');
  const panel = root.querySelector('.crucible-studio-print');
  return { dom, studio, controller: studio.controller, root, panel };
}

async function finishCheck(ui) {
  ui.dom.runTimers();
  await ui.dom.settle();
}

async function runCheck(ui) {
  const button = ui.panel.querySelector('.crucible-studio-print-check');
  dispatch(button, 'click');
  assert.equal(ui.panel.dataset.busy, 'true', 'the panel shows its busy state while the check runs');
  await finishCheck(ui);
  assert.equal(ui.panel.dataset.busy, 'false');
}

const rowsOf = ui => ui.panel.querySelectorAll('.crucible-studio-print-row');

test('the Scene unit row writes output.units as one undo step and undo restores it', testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES));
  assert.equal(ui.controller.exportRecipe().output, undefined);
  ui.studio.setActiveTab('render');
  const select = byLabel(ui.root, 'Scene unit');
  select.value = 'mm';
  dispatch(select, 'change');
  assert.equal(ui.controller.exportRecipe().output.units, 'mm');
  assert.equal(ui.controller.interactionSettings.lengthUnit, 'mm', 'drag labels follow the scene unit');
  ui.controller.undo();
  assert.equal(ui.controller.exportRecipe().output, undefined);
  assert.equal(ui.controller.interactionSettings.lengthUnit, 'm');
});

test('a scene unit wins over the Settings unit, and a scene with none keeps the Settings unit', () => {
  assert.equal(sceneLengthUnit({ units: 'in' }, 'cm'), 'in');
  assert.equal(sceneLengthUnit(undefined, 'cm'), 'cm');
  assert.equal(sceneLengthUnit({ width: 64 }, 'bogus'), 'm');
});

test('a closed box reports all good', async testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'mm' }));
  assert.match(ui.panel.querySelector('.crucible-studio-print-empty').textContent, /Press Check/);
  await runCheck(ui);
  const rows = rowsOf(ui);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dataset.outcome, 'pass');
  assert.match(rows[0].textContent, /Ready to print/);
});

test('a box with a removed face lists its open edges with the right count', async testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { open: true, units: 'mm' }));
  await runCheck(ui);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'closed');
  assert.ok(row, 'an open surface row is listed');
  assert.match(row.textContent, /4 open edges/);
  const part = ui.controller.scene.parts.find(candidate => candidate.name === 'part');
  assert.equal(countOpenEdges(part.geometry, part.matrix), 4);
});

test('a thin wall fails the minimum wall and its value shows in the scene unit', async testContext => {
  const ui = mount(testContext, recipeWith([0.02, 0.0004, 0.02], { units: 'mm' }));
  await runCheck(ui);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'thinWalls');
  assert.ok(row, 'a thin walls row is listed');
  assert.match(row.textContent, /thinner than 0\.8 mm/);
  assert.match(row.textContent, /thinnest wall is 0\.4 mm/);
});

test('the same thin wall reads in metres when the scene has no unit', async testContext => {
  const ui = mount(testContext, recipeWith([0.02, 0.0004, 0.02]));
  await runCheck(ui);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'thinWalls');
  assert.match(row.textContent, /0\.0004 m/);
  assert.equal(formatPrintLength(0.4, 'in'), '0.0157 in');
});

test('a bed too small fails and a bed with only some sizes is refused', async testContext => {
  const messages = [];
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'mm' }));
  const bed = ['Bed width', 'Bed depth', 'Bed height'].map(label => byLabel(ui.panel, label));
  bed[0].value = '10';
  dispatch(ui.panel.querySelector('.crucible-studio-print-check'), 'click');
  await finishCheck(ui);
  assert.equal(rowsOf(ui).length, 0, 'a half-filled bed runs no check');
  assert.equal(messages.length, 0);
  bed.forEach(input => { input.value = '10'; });
  await runCheck(ui);
  assert.ok(rowsOf(ui).some(candidate => candidate.dataset.check === 'bed'));
});

test('choosing a failing row selects the part and flies to the first sample triangle', async testContext => {
  const ui = mount(testContext, recipeWith([0.02, 0.0004, 0.02], { units: 'mm' }));
  await runCheck(ui);
  assert.deepEqual(ui.controller.viewCamera.target, [0, 0, 0]);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'thinWalls');
  dispatch(row, 'click');
  assert.equal(ui.controller.selectedNodeId, 'part');
  const { target } = ui.controller.viewCamera;
  assert.notDeepEqual(target, [0, 0, 0], 'the viewport moved to the sample');
  assert.ok(target.every(value => Math.abs(value) <= 0.02), 'the viewport looks at a point on the part, in metres');
});
