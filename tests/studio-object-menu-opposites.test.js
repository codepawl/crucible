import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [
    { id: 'base', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
    { id: 'lid', geometry: 'cube', material: 'paint', translation: [0, 1.5, 0], parent: 'base' },
  ],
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
  const menu = dom.container.firstElementChild.querySelector('#crucible-studio-pop-object');
  const shownRows = () => {
    dispatch(menu, 'beforetoggle', { newState: 'open' });
    return menu.children.filter(row => !row.hidden).map(row => row.textContent);
  };
  const row = label => menu.children.find(candidate => candidate.textContent === label);
  return { studio, controller: studio.controller, shownRows, row };
}

test('a hidden object offers Show where Hide was, and Show brings it back', testContext => {
  const ui = mount(testContext);
  ui.controller.selectNode('base');
  assert.ok(ui.shownRows().includes('Hide'));
  assert.ok(!ui.shownRows().includes('Show'));
  ui.row('Hide').click();
  const rows = ui.shownRows();
  assert.ok(rows.includes('Show') && !rows.includes('Hide'), 'the hidden object now offers Show');
  ui.row('Show').click();
  assert.notEqual(ui.controller.exportRecipe().nodes.find(node => node.id === 'base').visible, false);
  assert.ok(ui.shownRows().includes('Hide'));
});

test('one object with a parent offers Clear parent where Parent was', testContext => {
  const ui = mount(testContext);
  ui.controller.selectNode('lid');
  const rows = ui.shownRows();
  assert.ok(rows.includes('Clear parent') && !rows.includes('Parent'));
  ui.row('Clear parent').click();
  assert.ok(!ui.controller.exportRecipe().nodes.find(node => node.id === 'lid').parent);
  assert.ok(ui.shownRows().includes('Parent'), 'without a parent it offers Parent again');
});
