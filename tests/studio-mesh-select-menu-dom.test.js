import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { SELECT_BY_ENTRIES } from '../src/studio-mesh-select-entries.js';
import { byText, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

// The Select by menu in the real Studio DOM (#3873): rows exist, a row that does not fit is dimmed with its reason, a pick changes the selection and the status.
const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  materials: [{ id: 'grey', color: [0.6, 0.6, 0.6] }],
  geometries: [{ id: 'shape', type: 'mesh', base: { type: 'box', bevel: 0 } }],
  nodes: [{ id: 'hero', geometry: 'shape', material: 'grey' }],
  camera: { eye: [0.8, 1.4, 4.5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
};

function mount(testContext) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: RECIPE, renderer: createFakeRenderer(), preferences: { motion: 'reduced' } });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };
  studio.renderNow();
  studio.controller.selectNode('hero');
  const press = (key, properties = {}) => dispatch(dom.document, 'keydown', { key, ...properties });
  return { dom, root, press };
}

async function untilEditing(ui) {
  for (let attempt = 0; attempt < 2000 && ui.root.dataset.meshEdit !== 'true'; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(ui.root.dataset.meshEdit, 'true');
}

async function untilStatus(ui, text) {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (ui.root.querySelector('.crucible-studio-status')?.textContent.includes(text)) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(`The status line never said "${text}".`);
}

test('Select by lists every rule, dims the ones that do not fit and selects through the real menu', async testContext => {
  const ui = mount(testContext);
  const popover = ui.root.querySelector('#crucible-studio-pop-mesh-select-by');
  assert.ok(popover);
  const rows = () => popover.querySelectorAll('button').filter(row => row.dataset.selectBy);
  const rowOf = id => rows().find(row => row.dataset.selectBy === id);
  assert.equal(rows().length, SELECT_BY_ENTRIES.length);

  ui.press('Tab');
  await untilEditing(ui);
  ui.press('3');
  byText(ui.root.querySelector('#crucible-studio-pop-mesh-tools'), 'Select by…').click();
  assert.equal(rowOf('direction:up').getAttribute('aria-disabled'), 'false');
  assert.equal(rowOf('along:x').getAttribute('aria-disabled'), 'true');
  assert.match(rowOf('along:x').title, /edge mode; this is face mode/);
  assert.match(rowOf('linked').title, /Select faces first/);

  rowOf('direction:up').click();
  await untilStatus(ui, '1 face selected');
  dispatch(rowOf('direction:down'), 'click', { shiftKey: true });
  await untilStatus(ui, '2 faces selected');

  ui.press('2');
  byText(ui.root.querySelector('#crucible-studio-pop-mesh-tools'), 'Select by…').click();
  assert.equal(rowOf('along:x').getAttribute('aria-disabled'), 'false');
  rowOf('along:x').click();
  await untilStatus(ui, '4 edges selected');
});
