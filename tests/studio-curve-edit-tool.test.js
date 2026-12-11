import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio } from '../src/studio.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };
const EDIT_LABEL = 'Edit the points and handles of the selected curve';
const corner = position => ({ position, handleIn: [...position], handleOut: [...position] });

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [
    { id: 'geo-curve', type: 'curve', radius: 0.05, closed: false, points: [corner([-1.5, 0, 0]), { position: [0, 0, 0], handleIn: [-0.6, 0, 0.2], handleOut: [0.6, 0, -0.2] }, corner([1.5, 0, 0])] },
    { id: 'cube', type: 'box', bevel: 0 },
  ],
  materials: [{ id: 'clay', tag: 'surface', color: [0.5, 0.5, 0.5], roughness: 0.8, metallic: 0 }],
  nodes: [
    { id: 'curve', geometry: 'geo-curve', material: 'clay', translation: [0, 0, 0] },
    { id: 'box', geometry: 'cube', material: 'clay', translation: [3, 0.5, 0] },
  ],
  camera: { eye: [0, 6, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function mount(testContext) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const studio = createStudio(dom.container, { recipe: structuredClone(RECIPE), renderer: createFakeRenderer() });
  testContext.after(() => studio.dispose());
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = BOX;
  studio.renderNow();
  const controller = studio.controller;
  const pointOf = world => {
    const pixel = controller.projectWorldPoint(world);
    return { clientX: Math.round(pixel.x) + BOX.left, clientY: Math.round(pixel.y) + BOX.top };
  };
  const curvePoints = () => studio.exportRecipe().geometries.find(geometry => geometry.id === 'geo-curve').points;
  const keydownListeners = () => dom.document.listeners.filter(entry => entry.type === 'keydown').length;
  return { dom, studio, root, viewport, controller, pointOf, curvePoints, keydownListeners };
}

function openEditor(ui) {
  ui.controller.selectNode('curve');
  byLabel(ui.root, 'Pen').click();
  byLabel(ui.root, EDIT_LABEL).click();
}

function drag(ui, from, to) {
  dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...from });
  dispatch(ui.viewport, 'pointermove', { pointerId: 1, ...to });
  dispatch(ui.viewport, 'pointerup', { pointerId: 1, ...to });
}

test('the editor opens from the Pen on a curve, drags a point as one undo step, and undo restores it', t => {
  const ui = mount(t);
  const idleKeydown = ui.keydownListeners();
  openEditor(ui);
  assert.equal(ui.root.dataset.curveEdit, 'on');
  assert.equal(ui.keydownListeners(), idleKeydown + 2, 'the Pen and the editor each add one document key listener while they are open');
  assert.ok(ui.viewport.querySelectorAll('.crucible-studio-curve-edit-marks circle').length >= 5, 'points and handles are drawn');

  const before = structuredClone(ui.curvePoints());
  const steps = ui.controller.history.position;
  const middle = ui.pointOf([0, 0, 0]);
  const target = ui.pointOf([0, 0, 1]);
  drag(ui, middle, target);
  const after = ui.curvePoints();
  assert.equal(ui.controller.history.position, steps + 1, 'one drag is one undo step');
  assert.ok(after[1].position[2] > 0.5, `the point moved on the plane: ${after[1].position}`);
  assert.ok(Math.abs(after[1].position[1]) < 1e-6, 'it stays on the plane it was drawn on');
  assert.ok(Math.abs(after[1].handleOut[2] - after[1].position[2] - -0.2) < 1e-6, 'its handles moved with it');
  assert.deepEqual(after[0], before[0], 'the other points are not touched');
  assert.deepEqual(JSON.parse(JSON.stringify(after)), after, 'stored as plain numbers, the form the Pen writes');

  ui.controller.undo();
  assert.deepEqual(ui.curvePoints(), before);
});

test('a handle drag keeps the other handle aligned, and Escape cancels a drag', t => {
  const ui = mount(t);
  openEditor(ui);
  const handle = ui.pointOf([0.6, 0, -0.2]);
  const steps = ui.controller.history.position;
  dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...handle });
  dispatch(ui.viewport, 'pointermove', { pointerId: 1, ...ui.pointOf([0.6, 0, 0.8]) });
  const key = dispatch(ui.root, 'keydown', { key: 'Escape' });
  dispatch(ui.viewport, 'pointerup', { pointerId: 1, ...ui.pointOf([0.6, 0, 0.8]) });
  assert.equal(key.defaultPrevented, true);
  assert.equal(ui.root.dataset.curveEdit, 'on', 'Escape during a drag cancels the drag and stays in the editor');
  assert.equal(ui.controller.history.position, steps, 'nothing was stored');

  drag(ui, handle, ui.pointOf([0.6, 0, 0.8]));
  const [, middle] = ui.curvePoints();
  const outward = middle.handleOut.map((value, axis) => value - middle.position[axis]);
  const inward = middle.handleIn.map((value, axis) => value - middle.position[axis]);
  assert.ok(outward[2] > 0.5);
  assert.ok(Math.abs(outward[0] * inward[2] - outward[2] * inward[0]) < 1e-4, 'the two handles stay on one line');
  assert.ok(outward[0] * inward[0] + outward[2] * inward[2] < 0, 'and point opposite ways');
});

test('a click on the curve adds a point, Delete removes the selected one and the last two points stay', t => {
  const ui = mount(t);
  openEditor(ui);
  const shapeBefore = ui.curvePoints().length;
  const click = ui.pointOf([-0.975, 0, 0.075]);
  dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...click });
  dispatch(ui.viewport, 'pointerup', { pointerId: 1, ...click });
  assert.equal(ui.curvePoints().length, shapeBefore + 1, 'the click inserted a point');

  const deleted = dispatch(ui.root, 'keydown', { key: 'Delete' });
  assert.equal(deleted.defaultPrevented, true);
  assert.equal(ui.curvePoints().length, shapeBefore, 'the inserted point was selected, so Delete removed it');

  for (const index of [0, 1]) {
    const point = ui.curvePoints()[index === 0 ? 0 : 1].position;
    const pixel = ui.pointOf(point);
    dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...pixel });
    dispatch(ui.viewport, 'pointerup', { pointerId: 1, ...pixel });
    dispatch(ui.root, 'keydown', { key: 'Delete' });
  }
  assert.equal(ui.curvePoints().length, 2, 'a curve keeps at least two points');
  const text = ui.root.querySelector('.crucible-studio-status').textContent;
  assert.match(text, /at least 2 points/);
});

test('the Closed button toggles the curve, and leaving keeps the edits and gives the keys back', t => {
  const ui = mount(t);
  const idleKeydown = ui.keydownListeners();
  openEditor(ui);
  byLabel(ui.root, 'Close or open the curve').click();
  assert.equal(ui.studio.exportRecipe().geometries.find(geometry => geometry.id === 'geo-curve').closed, true);
  byLabel(ui.root, 'Leave curve editing and keep the edits').click();
  assert.equal(ui.root.dataset.curveEdit, 'off');
  assert.equal(ui.root.dataset.penTool, 'on', 'the Pen stays on after Done');
  dispatch(ui.root, 'keydown', { key: 'Escape' });
  assert.equal(ui.studio.exportRecipe().geometries.find(geometry => geometry.id === 'geo-curve').closed, true, 'the edit stays');
  assert.equal(ui.keydownListeners(), idleKeydown, 'no document listener is left');
});

test('a part that is not a curve is refused with the reason, and disposing mid-edit frees the page', t => {
  const ui = mount(t);
  const idleKeydown = ui.keydownListeners();
  ui.controller.selectNode('box');
  byLabel(ui.root, 'Pen').click();
  byLabel(ui.root, EDIT_LABEL).click();
  assert.equal(ui.root.dataset.curveEdit, 'off');
  assert.match(ui.root.querySelector('.crucible-studio-status').textContent, /not a curve/);

  ui.controller.selectNode('curve');
  byLabel(ui.root, EDIT_LABEL).click();
  assert.equal(ui.keydownListeners(), idleKeydown + 2);
  ui.studio.dispose();
  assert.equal(ui.keydownListeners(), 0);
  assert.equal(ui.dom.document.querySelector('.crucible-studio-curve-edit-marks'), null);
  assert.equal(ui.dom.document.querySelector('.crucible-studio-curve-edit-bar'), null);
});

test('Esc leaves the editor and keeps the Pen on, and one more Esc turns the Pen off', t => {
  const ui = mount(t);
  const idleKeydown = ui.keydownListeners();
  openEditor(ui);
  dispatch(ui.root, 'keydown', { key: 'Escape' });
  assert.equal(ui.root.dataset.curveEdit, 'off', 'the first Escape leaves the editor');
  assert.equal(ui.root.dataset.penTool, 'on', 'and stays in the Pen');
  assert.equal(ui.keydownListeners(), idleKeydown + 1, 'only the Pen listener is left');
  dispatch(ui.root, 'keydown', { key: 'Escape' });
  assert.equal(ui.root.dataset.penTool, 'off');
  assert.equal(ui.keydownListeners(), idleKeydown, 'the next Escape leaves the Pen and no listener is left');
});

test('a click on empty space keeps the part selected and the editor open, and Delete with no point selected removes nothing', t => {
  const ui = mount(t);
  openEditor(ui);
  const empty = { clientX: BOX.left + 700, clientY: BOX.top + 100 };
  const canvas = ui.viewport.querySelector('canvas');
  dispatch(canvas, 'pointerdown', { button: 0, pointerId: 1, ...empty });
  dispatch(canvas, 'pointerup', { pointerId: 1, ...empty });
  dispatch(canvas, 'click', { button: 0, ...empty });
  assert.equal(ui.controller.selectedNodeId, 'curve');
  assert.equal(ui.root.dataset.curveEdit, 'on');
  const steps = ui.controller.history.position;
  dispatch(ui.root, 'keydown', { key: 'Delete' });
  assert.equal(ui.studio.exportRecipe().nodes.some(node => node.id === 'curve'), true, 'the part is still there');
  assert.equal(ui.controller.history.position, steps);
  assert.match(ui.root.querySelector('.crucible-studio-status').textContent, /Click a point to select it/);
});

test('a drag keeps its grab offset, and a drag that ends within the hit tolerance writes no step', t => {
  const ui = mount(t);
  openEditor(ui);
  const centre = ui.pointOf([0, 0, 0]);
  const grab = { clientX: centre.clientX + 9, clientY: centre.clientY };
  const steps = ui.controller.history.position;
  drag(ui, grab, { clientX: grab.clientX + 4, clientY: grab.clientY + 5 });
  assert.equal(ui.controller.history.position, steps, 'a short drag stores nothing');
  drag(ui, grab, { clientX: grab.clientX, clientY: grab.clientY + 40 });
  const [, middle] = ui.curvePoints();
  assert.ok(Math.abs(middle.position[0]) < 0.02, `the point did not jump to the pointer: x = ${middle.position[0]}`);
  assert.ok(middle.position[2] > 0.2);
});

test('a cancelled pointer drops the drag and leaves the part as it was', t => {
  const ui = mount(t);
  openEditor(ui);
  const before = structuredClone(ui.curvePoints());
  const centre = ui.pointOf([0, 0, 0]);
  dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...centre });
  dispatch(ui.viewport, 'pointermove', { pointerId: 1, clientX: centre.clientX, clientY: centre.clientY + 60 });
  ui.dom.runAnimationFrames(16);
  dispatch(ui.viewport, 'pointercancel', { pointerId: 1 });
  assert.deepEqual(ui.curvePoints(), before);
});

test('an edited curve rebuilt from the stored scene gives the same geometry', t => {
  const ui = mount(t);
  openEditor(ui);
  drag(ui, ui.pointOf([0, 0, 0]), ui.pointOf([0, 0, 1]));
  const stored = JSON.parse(JSON.stringify(ui.studio.exportRecipe()));
  const rebuilt = createAgentScene(structuredClone(stored)).exportRecipe();
  const geometryOf = recipe => recipe.geometries.find(geometry => geometry.id === 'geo-curve');
  assert.deepEqual(geometryOf(rebuilt), geometryOf(stored));
  assert.equal(JSON.stringify(geometryOf(rebuilt)), JSON.stringify(geometryOf(stored)), 'byte for byte');
});

test('no document listener is left after the part is deleted mid-edit or the tool is switched', t => {
  const ui = mount(t);
  const idleKeydown = ui.keydownListeners();
  ui.dom.document.defaultView.requestAnimationFrame = globalThis.requestAnimationFrame;
  ui.dom.document.defaultView.cancelAnimationFrame = globalThis.cancelAnimationFrame;
  openEditor(ui);
  ui.controller.deleteSelected();
  ui.dom.runAnimationFrames(16);
  assert.equal(ui.root.dataset.curveEdit, 'off', 'the editor closes when its part is gone');
  assert.equal(ui.keydownListeners(), idleKeydown + 1, 'only the Pen listener is left');

  ui.controller.undo();
  ui.controller.selectNode('curve');
  byLabel(ui.root, EDIT_LABEL).click();
  assert.equal(ui.root.dataset.curveEdit, 'on');
  ui.root.querySelectorAll('button').find(button => button.dataset.tool === 'select').click();
  assert.equal(ui.root.dataset.curveEdit, 'off');
  assert.equal(ui.keydownListeners(), idleKeydown, 'switching the tool leaves no listener');
});

test('the part follows a drag as a trial with no history step, and a rest after a rebuild skips the next one', t => {
  const ui = mount(t);
  openEditor(ui);
  const centre = ui.pointOf([0, 0, 0]);
  const steps = ui.controller.history.position;
  dispatch(ui.viewport, 'pointerdown', { button: 0, pointerId: 1, ...centre });
  dispatch(ui.viewport, 'pointermove', { pointerId: 1, clientX: centre.clientX, clientY: centre.clientY + 40 });
  const [, shown] = ui.curvePoints();
  assert.ok(shown.position[2] > 0.2, `the scene shows the dragged point before release: z = ${shown.position[2]}`);
  assert.equal(ui.controller.history.position, steps, 'a trial adds no history step');
  dispatch(ui.viewport, 'pointermove', { pointerId: 1, clientX: centre.clientX, clientY: centre.clientY + 80 });
  dispatch(ui.viewport, 'pointerup', { pointerId: 1, clientX: centre.clientX, clientY: centre.clientY + 80 });
  assert.equal(ui.controller.history.position, steps + 1, 'the release stores one step');
  const [, final] = ui.curvePoints();
  assert.ok(final.position[2] > shown.position[2], 'the stored point is the latest draft, even when a rest skipped the last live rebuild');
});
