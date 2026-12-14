import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { formatPrintLength } from '../src/studio-print-check.js';
import { countOpenEdges } from '../src/mesh-print-check.js';
import { sceneLengthUnit } from '../src/studio-units.js';
import { registeredStudioTabs } from '../src/studio-registry.js';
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

function mount(testContext, recipe, studioOptions = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer(), ...studioOptions });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.renderNow();
  studio.controller.selectNode(recipe.nodes[0].id);
  studio.setActiveTab('print');
  const panel = root.querySelector('.crucible-studio-print');
  return { dom, studio, controller: studio.controller, root, panel };
}

async function finishCheck(ui) {
  ui.dom.runAnimationFrames(0);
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

test('with no scene unit the row reads Auto and the unit in effect, and choosing it clears output.units in one undo step', () => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: recipeWith(TWENTY_MILLIMETRES), renderer: createFakeRenderer(), preferences: { lengthUnit: 'cm' } });
  try {
    studio.renderNow();
    studio.setActiveTab('render');
    const select = byLabel(dom.container, 'Scene unit');
    assert.equal(select.value, '');
    assert.equal(select.querySelectorAll('option').find(option => option.value === '').textContent, 'Auto (cm)');
    select.value = 'in';
    dispatch(select, 'change');
    assert.equal(studio.controller.exportRecipe().output.units, 'in');
    select.value = '';
    dispatch(select, 'change');
    assert.equal(studio.controller.exportRecipe().output.units, undefined);
    studio.controller.undo();
    assert.equal(studio.controller.exportRecipe().output.units, 'in');
    assert.equal(select.querySelectorAll('option').find(option => option.value === '').textContent, 'Auto (cm)');
  } finally {
    studio.dispose();
    dom.uninstall();
  }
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
  assert.match(row.textContent, /thinner than 0\.8\smm/);
  assert.match(row.textContent, /thinnest wall is 0\.4\smm/);
});

test('the same thin wall reads in metres when the scene has no unit', async testContext => {
  const ui = mount(testContext, recipeWith([0.02, 0.0004, 0.02]));
  await runCheck(ui);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'thinWalls');
  assert.match(row.textContent, /0\.0004\sm/);
  assert.equal(formatPrintLength(0.4, 'in'), '0.0157\u00a0in');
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
  assert.equal(rowsOf(ui).length > 0, true, 'flying the view keeps the result');
});

function groupRecipe() {
  const recipe = recipeWith(TWENTY_MILLIMETRES, { units: 'mm' });
  recipe.nodes = [
    { id: 'group', label: 'Pair' },
    { id: 'left', geometry: 'part', material: 'grey', parent: 'group', scale: [0.02, 0.0004, 0.02], translation: [-0.03, 0, 0] },
    { id: 'right', geometry: 'part', material: 'grey', parent: 'group', scale: [0.02, 0.0004, 0.02], translation: [0.03, 0, 0] },
  ];
  return recipe;
}

test('the busy state is painted before the check starts: a timer alone does not finish it', async testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'mm' }));
  dispatch(ui.panel.querySelector('.crucible-studio-print-check'), 'click');
  ui.dom.runTimers();
  await ui.dom.settle();
  assert.equal(ui.panel.dataset.busy, 'true', 'no frame has painted yet, so the check has not run');
  await finishCheck(ui);
  assert.equal(ui.panel.dataset.busy, 'false');
  assert.equal(rowsOf(ui).length, 1);
});

test('the minimum wall follows the Settings unit when the scene sets none', testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES), { preferences: { lengthUnit: 'cm' } });
  assert.equal(byLabel(ui.panel, 'Minimum wall').value, '0.08');
  assert.match(ui.panel.textContent, /Minimum wall \(cm\)/);
});

test('the default minimum wall reads 0.0315 in inches', testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'in' }));
  assert.equal(byLabel(ui.panel, 'Minimum wall').value, '0.0315');
});

for (const unit of ['mm', 'cm', 'm', 'ft', 'in']) {
  test(`the untouched default wall is 0.0008 m in ${unit}`, async testContext => {
    // A wall of exactly 0.8 mm passes only when the check ran with 0.8 mm, not with a rounded copy of the typed text.
    const ui = mount(testContext, recipeWith([0.02, 0.0008, 0.02], { units: unit }));
    await runCheck(ui);
    assert.equal(rowsOf(ui).some(candidate => candidate.dataset.check === 'thinWalls'), false);
  });
}

test('a group with mesh children is checked through its descendants', async testContext => {
  const ui = mount(testContext, groupRecipe());
  ui.controller.selectNode('group');
  await runCheck(ui);
  const row = rowsOf(ui).find(candidate => candidate.dataset.check === 'thinWalls');
  assert.ok(row, 'the children are measured together');
  assert.match(row.textContent, /thinnest wall is 0\.4\smm/);
  assert.match(ui.panel.querySelector('.crucible-studio-print-check').textContent, /Check Pair/);
});

test('the Check button names the object, and a multi-selection says which one it checks', testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'mm' }));
  assert.equal(ui.panel.querySelector('.crucible-studio-print-check').textContent, 'Check Part');
  const second = mount(testContext, groupRecipe());
  second.controller.selectNodes(['left', 'right'], { active: 'right' });
  second.studio.setActiveTab('print');
  const note = second.panel.querySelectorAll('.crucible-studio-print-facts').find(candidate => !candidate.hidden);
  assert.match(note.textContent, /one object at a time: right/);
});

test('an edit that keeps the topology clears the stale result', async testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { units: 'mm' }));
  await runCheck(ui);
  assert.equal(rowsOf(ui).length, 1);
  const topology = ui.controller.scene.topologyRevision;
  ui.controller.applyImportOperations([{ type: 'edit-mesh', geometry: 'part', edits: [{ op: 'translate', select: { tag: 'top' }, offset: [0, 0.1, 0] }] }], { detail: { kind: 'topology', nodeId: 'part' } });
  assert.ok(ui.controller.scene.topologyRevision >= topology);
  assert.equal(rowsOf(ui).length, 0, 'the old verdict is gone');
  assert.match(ui.panel.querySelector('.crucible-studio-print-empty').textContent, /Press Check/);
});

test('moving a later child of a group clears the group result', async testContext => {
  const ui = mount(testContext, groupRecipe());
  await runCheck(ui);
  assert.ok(rowsOf(ui).length > 0);
  ui.controller.applyImportOperations([{ type: 'set-node', id: 'right', translation: [0.05, 0, 0] }], { detail: { kind: 'transformCommit', nodeId: 'right' } });
  assert.equal(rowsOf(ui).length, 0);
});

test('an open mesh shows no volume line and a value keeps its unit on one line', async testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES, { open: true, units: 'mm' }));
  await runCheck(ui);
  const facts = ui.panel.querySelectorAll('.crucible-studio-print-facts').find(candidate => !candidate.hidden);
  assert.doesNotMatch(facts.textContent, /Volume/);
  assert.match(facts.textContent, /\d mm/);
});

test('changing the scene unit leaves the Measure tool on', testContext => {
  const ui = mount(testContext, recipeWith(TWENTY_MILLIMETRES));
  const measure = ui.root.querySelectorAll('button').find(button => button.dataset.measureTool === 'true');
  measure.click();
  assert.equal(measure.getAttribute('aria-pressed'), 'true');
  ui.studio.setActiveTab('render');
  const select = byLabel(ui.root, 'Scene unit');
  select.value = 'cm';
  dispatch(select, 'change');
  assert.equal(ui.controller.interactionSettings.lengthUnit, 'cm');
  assert.equal(measure.getAttribute('aria-pressed'), 'true', 'a unit change is not a tool change');
});

test('the Print check tab shows in Build only', () => {
  const tab = registeredStudioTabs().find(candidate => candidate.id === 'print');
  assert.deepEqual(tab.workspaces.map(workspace => workspace.id), ['build']);
});
