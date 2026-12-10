import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { changeNodeSize, measuredSizeOfNode } from '../src/studio-size-fields.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const QUARTER_TURN_ABOUT_Y = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

function recipeOf(nodes, geometryType = 'box') {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
    geometries: [{ id: 'shape', type: geometryType }],
    nodes,
    camera: CAMERA,
  };
}

function mount(testContext, recipe, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer(), ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  studio.renderNow();
  const controller = studio.controller;
  controller.selectNode('hero');
  const everything = () => root.descendants();
  const field = axis => everything().find(element => element.dataset.sizeAxis === axis);
  const type = (axis, text) => {
    const input = field(axis);
    input.value = text;
    dispatch(input, 'change');
  };
  const heroSize = () => measuredSizeOfNode(controller, 'hero');
  const status = () => root.querySelector('.crucible-studio-status').textContent;
  const lock = () => everything().find(element => element.dataset.sizeLock === 'true');
  const section = () => everything().find(element => element.dataset.sizeFields === 'true');
  const problem = () => everything().find(element => element.dataset.sizeProblem === 'true');
  return { root, section, controller, field, type, heroSize, status, lock, problem };
}

function closeTo(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} is not ${expected}`);
}

const PLANK = { id: 'hero', geometry: 'shape', material: 'grey', scale: [2, 0.5, 3] };

test('the fields show the measured size, and typing a width sets it as one undo step', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  assert.equal(ui.section().hidden, false);
  const [width, height, depth] = ui.heroSize();
  assert.equal(ui.field('width').value, String(Math.round(width * 1000) / 1000));
  const undoDepthBefore = ui.controller.canUndo;
  ui.type('width', '0.8');
  const after = ui.heroSize();
  closeTo(after[0], 0.8, 'width');
  closeTo(after[1], height, 'height stays');
  closeTo(after[2], depth, 'depth stays');
  assert.equal(ui.controller.undo(), true);
  closeTo(ui.heroSize()[0], width, 'one undo brings the width back');
  assert.equal(undoDepthBefore, ui.controller.canUndo, 'no second step was left behind');
});

test('with the lock on the other two axes scale with the typed one', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  const [width, height, depth] = ui.heroSize();
  ui.lock().click();
  assert.equal(ui.lock().getAttribute('aria-pressed'), 'true');
  ui.type('height', String(height * 2));
  const after = ui.heroSize();
  closeTo(after[0], width * 2, 'width follows');
  closeTo(after[1], height * 2, 'height');
  closeTo(after[2], depth * 2, 'depth follows');
});

test('a turned node under a scaled parent gets the typed width along its own axis', testContext => {
  const ui = mount(testContext, recipeOf([
    { id: 'frame', translation: [1, 0, 0], rotation: QUARTER_TURN_ABOUT_Y, scale: [2, 1, 1] },
    { id: 'hero', parent: 'frame', geometry: 'shape', material: 'grey' },
  ]));
  closeTo(ui.heroSize()[0], 2, 'the parent stretches the width');
  ui.type('width', '4');
  closeTo(ui.heroSize()[0], 4, 'width');
  closeTo(ui.heroSize()[1], 1, 'height');
  closeTo(ui.heroSize()[2], 1, 'depth');
  const hero = ui.controller.exportRecipe().nodes.find(node => node.id === 'hero');
  closeTo(hero.scale[0], 2, 'the child scale solves for the parent stretch');
});

test('the fields read and take the scene display unit: 120 mm', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]), { preferences: { lengthUnit: 'mm' } });
  const [width] = ui.heroSize();
  assert.equal(ui.field('width').value, String(Math.round(width * 1000 * 1000) / 1000));
  ui.type('width', '120');
  closeTo(ui.heroSize()[0], 0.12, 'a bare number is millimetres');
  ui.type('depth', '0.05 m');
  closeTo(ui.heroSize()[2], 0.05, 'a unit suffix wins');
  assert.equal(ui.field('width').value, '120');
});

test('a refused size shows its message and changes nothing', testContext => {
  const ui = mount(testContext, recipeOf([{ id: 'hero', geometry: 'shape', material: 'grey', rotation: [0, 0, 0, 1] }], 'plane'));
  const flat = ['width', 'height', 'depth'].find(axis => ui.field(axis).value === '0');
  assert.ok(flat, 'a plane has one axis with no extent');
  const before = JSON.stringify(ui.controller.exportRecipe());
  ui.type(flat, '50');
  assert.match(ui.problem().textContent, /measures 0/u);
  assert.equal(JSON.stringify(ui.controller.exportRecipe()), before);
  assert.equal(ui.field(flat).value, '0', 'the field goes back to the measured size');
  ui.type('width', 'wide');
  assert.match(ui.problem().textContent, /Width must be a length/u);
  ui.type('width', '-3');
  assert.match(ui.problem().textContent, /Width must be a length above zero/u);
  assert.equal(JSON.stringify(ui.controller.exportRecipe()), before);
});

test('a refusal shows under the row once, marks the field invalid until the next edit and leaves the toast empty', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  const toastBefore = ui.status();
  assert.equal(ui.problem().hidden, true);
  ui.type('width', 'wide');
  assert.equal(ui.problem().hidden, false);
  assert.equal(ui.problem().getAttribute('role'), 'alert');
  assert.equal(ui.field('width').getAttribute('aria-invalid'), 'true');
  assert.equal(ui.status(), toastBefore, 'the message is not announced a second time as a toast');
  dispatch(ui.field('width'), 'input');
  assert.equal(ui.problem().hidden, true);
  assert.equal(ui.field('width').getAttribute('aria-invalid'), 'false');
});

test('Escape puts the shown size back, so leaving the field commits nothing', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  const shown = ui.field('width').value;
  const before = JSON.stringify(ui.controller.exportRecipe());
  ui.field('width').value = '9';
  dispatch(ui.field('width'), 'keydown', { key: 'Escape' });
  assert.equal(ui.field('width').value, shown);
  dispatch(ui.field('width'), 'change');
  assert.equal(JSON.stringify(ui.controller.exportRecipe()), before);
  assert.equal(ui.field('width').value, shown);
});

test('pressing the lock with a half-typed value toggles first, then the value commits proportionally', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  const [width, height, depth] = ui.heroSize();
  ui.field('width').value = String(width * 2);
  const press = dispatch(ui.lock(), 'mousedown');
  if (!press.defaultPrevented) dispatch(ui.field('width'), 'change');
  ui.lock().click();
  dispatch(ui.field('width'), 'change');
  const after = ui.heroSize();
  closeTo(after[0], width * 2, 'width');
  closeTo(after[1], height * 2, 'height follows');
  closeTo(after[2], depth * 2, 'depth follows');
});

test('a comma decimal is a number, and a size that would show 0 shows its digits', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  ui.type('width', '12,5 mm');
  closeTo(ui.heroSize()[0], 0.0125, 'width');
  ui.type('height', '0,4 mm');
  closeTo(ui.heroSize()[1], 0.0004, 'height');
  assert.equal(ui.field('height').value, '0.0004');
  assert.equal(ui.problem().hidden, true);
  ui.type('depth', '1,2,3');
  assert.match(ui.problem().textContent, /Depth must be a length/u);
});

test('a size outside 1 micrometre to 1000 km is refused with the range in the display unit', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]), { preferences: { lengthUnit: 'mm' } });
  const before = JSON.stringify(ui.controller.exportRecipe());
  ui.type('width', '0.0005');
  assert.match(ui.problem().textContent, /Width must be from 0\.001 to 1000000000 mm\./u);
  ui.type('width', '2000000 m');
  assert.match(ui.problem().textContent, /from 0\.001 to 1000000000 mm/u);
  assert.equal(JSON.stringify(ui.controller.exportRecipe()), before);
});

test('the row says which axes it measures and every field keeps its own name', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  assert.match(ui.section().title, /Size along the object's own X, Y and Z/u);
  const names = ['width', 'height', 'depth'].map(axis => ui.field(axis).getAttribute('aria-label'));
  assert.deepEqual(names, ['Object width', 'Object height', 'Object depth']);
});

test('a node with relations is refused in plain words and stays as it was', testContext => {
  const recipe = recipeOf([
    { id: 'base', geometry: 'shape', material: 'grey' },
    { id: 'hero', geometry: 'shape', material: 'grey', translation: [2, 0, 0], relations: [{ kind: 'attach', to: 'base', side: '+x' }] },
  ]);
  const ui = mount(testContext, recipe);
  const before = JSON.stringify(ui.controller.exportRecipe());
  const shown = ui.field('width').value;
  ui.type('width', '3');
  assert.match(ui.problem().textContent, /relations/u);
  assert.equal(JSON.stringify(ui.controller.exportRecipe()), before);
  assert.equal(ui.field('width').value, shown);
});

test('the fields are hidden with no selection, with several objects and for a group', testContext => {
  const ui = mount(testContext, recipeOf([
    PLANK,
    { id: 'other', geometry: 'shape', material: 'grey', translation: [3, 0, 0] },
    { id: 'group' },
  ]));
  const section = ui.section;
  assert.equal(section().hidden, false);
  ui.controller.selectNodes(['hero', 'other']);
  assert.equal(ui.controller.selectedNodeIds.length, 2);
  assert.equal(section().hidden, true, 'several objects');
  ui.controller.selectNode('group');
  assert.equal(section().hidden, true, 'a group has no size');
  ui.controller.selectNodes([]);
  assert.equal(section().hidden, true, 'nothing selected');
});

test('changeNodeSize names the axes it accepts', testContext => {
  const ui = mount(testContext, recipeOf([PLANK]));
  assert.throws(() => changeNodeSize(ui.controller, 'hero', 'length', 1), /width, height or depth/u);
  assert.throws(() => changeNodeSize(ui.controller, 'hero', 'width', 0), /above zero/u);
});
