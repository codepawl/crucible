import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createInputMethodGuard } from '../src/studio-keyboard-guards.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [{ id: 'base', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function mount(testContext) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: RECIPE, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const canvas = dom.container.firstElementChild.querySelector('.crucible-studio-canvas');
  const press = (key, extra = {}) => dispatch(canvas, 'keydown', { key, ...extra });
  const hasBase = () => studio.controller.exportRecipe().nodes.some(node => node.id === 'base');
  return { dom, studio, press, hasBase, canvas, root: dom.container.firstElementChild };
}

test('a Telex rewrite of "aa" (Backspace, then "â" at once) deletes nothing, and a real Backspace still deletes', testContext => {
  const ui = mount(testContext);
  ui.studio.controller.selectNode('base');
  ui.press('Backspace');
  ui.press('â');
  ui.dom.runTimers();
  assert.ok(ui.hasBase(), 'the input method replaced a letter; the object stays');
  ui.studio.controller.selectNode('base');
  ui.press('Backspace');
  assert.ok(ui.hasBase(), 'it waits a moment for a character that would mean an input method sent it');
  ui.dom.runTimers();
  assert.equal(ui.hasBase(), false);
});

test('a key still being composed by an input method is no shortcut', testContext => {
  const ui = mount(testContext);
  ui.studio.controller.selectNode('base');
  ui.press('x', { isComposing: true });
  ui.press('Delete', { keyCode: 229 });
  assert.ok(ui.hasBase());
});

test('the guard drops a waiting delete on dispose', () => {
  const waiting = [];
  const guard = createInputMethodGuard({ wait: callback => waiting.push(callback), cancel: () => waiting.splice(0) });
  let deletes = 0;
  guard.deleteAfterBackspace(() => deletes++);
  guard.dispose();
  assert.equal(waiting.length, 0);
  assert.equal(deletes, 0);
});

test('the viewport shows its focus ring after a Tab, not after a click', testContext => {
  const ui = mount(testContext);
  delete ui.root.dataset.input;
  dispatch(ui.canvas, 'focus');
  assert.equal(ui.canvas.dataset.focusFrom, 'keyboard', 'focus given before any input shows the ring');
  ui.root.dataset.input = 'pointer';
  dispatch(ui.canvas, 'focus');
  assert.equal(ui.canvas.dataset.focusFrom, 'pointer', 'a click focused it');
  ui.root.dataset.input = 'keyboard';
  dispatch(ui.canvas, 'focus');
  assert.equal(ui.canvas.dataset.focusFrom, 'keyboard');
});
