import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import '../src/studio-features.js';
import { createStudio } from '../src/studio.js';
import { createAssetBrowserPanel } from '../src/studio-asset-browser.js';
import { ASSET_BROWSER_CSS } from '../src/studio-asset-browser-styles.js';
import {
  ASSET_PAGE_SIZE, buildAssetOperations, dropPointFromRay, emptySearchText, gatherAssetItems, groupAssetItems, pageAssetItems,
  searchAssetItems,
} from '../src/studio-asset-items.js';
import { hasStudioTab, registeredStudioTabs } from '../src/studio-registry.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const recipe = () => ({
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'g', type: 'box' }],
  materials: [{ id: 'm', color: [1, 1, 1], roughness: 0.5, metallic: 0 }],
  nodes: [{ id: 'crate', label: 'Crate', geometry: 'g', material: 'm', translation: [1, 0.5, 0] }],
  camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
});

test('gatherAssetItems lists shapes, generators and the parts of the scene, each with a source, category and tags', () => {
  const items = gatherAssetItems(recipe());
  const kinds = new Set(items.map(item => item.kind));
  assert.deepEqual([...kinds], ['shape', 'generator', 'part']);
  assert.ok(items.every(item => item.name && item.category && item.source && item.tags.length > 0 && item.icon));
  assert.equal(new Set(items.map(item => item.id)).size, items.length, 'ids are unique');
  assert.equal(items.find(item => item.kind === 'part').nodeId, 'crate');
  assert.equal(gatherAssetItems(null).filter(item => item.kind === 'part').length, 0);
});

test('search matches every word in name, tag or category, ignores case and ranks name hits first', () => {
  const items = gatherAssetItems(recipe());
  assert.deepEqual(searchAssetItems(items, '').map(item => item.id), items.map(item => item.id));
  assert.equal(searchAssetItems(items, 'BOX')[0].id, 'shape:box');
  assert.ok(searchAssetItems(items, 'procedural tree').every(item => item.kind === 'generator'));
  assert.deepEqual(searchAssetItems(items, 'procedural tree').map(item => item.id), ['generator:oakTree']);
  assert.equal(searchAssetItems(items, 'zzzz nothing').length, 0);
  assert.equal(searchAssetItems(items, 'box zzzz').length, 0, 'a word that matches nothing removes the item');
  assert.match(emptySearchText('zzzz'), /Nothing matches "zzzz"/);
});

test('groupAssetItems and pageAssetItems group by source and category and cap the rows', () => {
  const groups = groupAssetItems(gatherAssetItems(recipe()));
  assert.deepEqual(groups.map(group => group.source), ['Shapes', 'Generators', 'Parts in this scene']);
  const many = Array.from({ length: 5000 }, (_, index) => ({ id: `shape:${index}`, kind: 'shape', source: 'Shapes', category: 'Mesh', name: `Item ${index}`, tags: ['mesh'], icon: 'box' }));
  const started = performance.now();
  const found = searchAssetItems(many, 'item 49');
  const elapsed = performance.now() - started;
  assert.ok(found.length > 0 && elapsed < 500, `searching 5000 items took ${elapsed.toFixed(1)} ms`);
  const page = pageAssetItems(many, 1);
  assert.equal(page.shown.length, ASSET_PAGE_SIZE);
  assert.equal(page.hidden, 5000 - ASSET_PAGE_SIZE);
  assert.equal(pageAssetItems(many, 100).hidden, 0);
});

test('every kind of item builds operations that apply through the Studio scene path at the drop point', testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: recipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  const point = [3, 0.25, -2];
  for (const item of gatherAssetItems(controller.exportRecipe())) {
    const before = controller.exportRecipe();
    const snapshot = JSON.stringify(before);
    const { operations, selectNodeId, label } = buildAssetOperations(item, before, point);
    assert.ok(label, `${item.id} has a label`);
    assert.equal(JSON.stringify(before), snapshot, `${item.id} leaves its input recipe alone`);
    assert.doesNotThrow(() => controller.applyImportOperations(operations, { selectNodeId }), `${item.id} applies`);
    const placed = controller.exportRecipe().nodes.find(node => node.id === selectNodeId);
    if (selectNodeId !== null) {
      assert.ok(placed, `${item.id} adds the node it names for selection`);
      if (item.kind !== 'generator') assert.ok(Math.abs(placed.translation[0] - 3) < 1e-9 && Math.abs(placed.translation[2] + 2) < 1e-9, `${item.id} lands at the point`);
      assert.deepEqual(controller.selectedNodeIds, [selectNodeId]);
    } else {
      assert.equal(item.generator, 'explosion');
    }
    controller.undo();
    assert.equal(JSON.stringify(controller.exportRecipe()), snapshot, `${item.id} is one undo step`);
  }
  assert.throws(() => buildAssetOperations({ kind: 'nope' }, recipe()), /one of shape, generator, part/);
  assert.throws(() => buildAssetOperations(gatherAssetItems(recipe())[0], recipe(), [1, 2]), /\[x, y, z\]/);
});

test('dropPointFromRay prefers the surface, then the ground, else nothing', () => {
  assert.deepEqual(dropPointFromRay({ origin: [0, 5, 0], direction: [0, -1, 0] }, { point: [1, 2, 3] }), [1, 2, 3]);
  assert.deepEqual(dropPointFromRay({ origin: [0, 4, 0], direction: [0, -1, 1] }, null).map(value => Math.round(value * 100) / 100), [0, 0, 4]);
  assert.equal(dropPointFromRay({ origin: [0, 4, 0], direction: [0, 1, 0] }, null), null);
  assert.equal(dropPointFromRay({ origin: [0, 4, 0], direction: [1, 0, 0] }, null), null);
});

test('the Assets tab is registered in the drawer', () => {
  assert.ok(hasStudioTab('assets'));
  assert.equal(registeredStudioTabs().find(entry => entry.id === 'assets').placement, 'drawer');
});

test('the panel lists, filters, shows the empty state and adds on Enter and on the Add button as one undo step', async testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: recipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  const createElement = (doc, tag, props = {}, ...children) => {
    const element = doc.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'attributes') Object.entries(value).forEach(([name, item]) => element.setAttribute(name, String(item)));
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else element[key] = value;
    }
    element.append(...children);
    return element;
  };
  const createIcon = doc => doc.createElement('span');
  const panel = createAssetBrowserPanel({ documentReference: dom.document, controller, builders: { createElement, createIcon }, announce: () => {}, announceError: message => assert.fail(message) });
  const rows = () => panel.element.querySelectorAll('.crucible-studio-assets-row');
  assert.ok(rows().length > 10);
  assert.match(panel.element.textContent, /Shapes, Mesh/);
  const search = panel.element.querySelector('.crucible-studio-assets-search');
  search.value = 'sphere';
  dispatch(search, 'input');
  assert.ok(rows().length >= 1 && rows().length < 5);
  search.value = 'zzzz';
  dispatch(search, 'input');
  assert.equal(rows().length, 0);
  assert.match(byDataset(panel.element, 'assetsEmpty', 'true').textContent, /Nothing matches "zzzz"/);
  search.value = 'box';
  dispatch(search, 'input');
  const before = controller.exportRecipe().nodes.length;
  dispatch(panel.element, 'keydown', { key: 'Enter' });
  const afterEnter = controller.exportRecipe();
  assert.equal(afterEnter.nodes.length, before + 1);
  assert.deepEqual(controller.selectedNodeIds, [afterEnter.nodes.at(-1).id]);
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.length, before, 'one undo removes the add');
  dispatch(byDataset(panel.element, 'assetAdd', 'shape:box'), 'click');
  assert.equal(controller.exportRecipe().nodes.length, before + 1);
  dispatch(panel.element, 'keydown', { key: 'ArrowDown' });
  panel.dispose();
});

function mountPanel(testContext, extra = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: recipe(), renderer: createFakeRenderer() });
  const createElement = (doc, tag, props = {}, ...children) => {
    const element = doc.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'attributes') Object.entries(value).forEach(([name, item]) => element.setAttribute(name, String(item)));
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else element[key] = value;
    }
    element.append(...children);
    return element;
  };
  const panel = createAssetBrowserPanel({ documentReference: dom.document, controller: studio.controller, builders: { createElement, createIcon: doc => doc.createElement('span') }, announce: () => {}, announceError: message => assert.fail(message), ...extra });
  dom.container.querySelector('.crucible-studio').append(panel.element);
  panel.sync();
  testContext.after(() => {
    panel.dispose();
    studio.dispose();
    dom.uninstall();
  });
  return { dom, studio, panel };
}

test('arrow keys keep going past the last rendered row by loading the next page', testContext => {
  const { panel } = mountPanel(testContext, { assetPageSize: 5 });
  const rows = () => panel.element.querySelectorAll('.crucible-studio-assets-row');
  assert.equal(rows().length, 5);
  for (let press = 0; press < 7; press += 1) dispatch(panel.element, 'keydown', { key: 'ArrowDown' });
  assert.equal(rows().length, 10, 'the second page loaded when the key moved past row 5');
  assert.equal(rows().findIndex(row => row.dataset.active === 'true'), 7);
});

test('dispose removes the drag listeners from the Studio root, and drag state is per panel', testContext => {
  const first = mountPanel(testContext);
  assert.equal(first.panel.listening(), true);
  first.panel.dispose();
  assert.equal(first.panel.listening(), false, 'the disposed panel holds no listeners');
  const second = mountPanel(testContext);
  assert.equal(second.panel.listening(), true, 'a new panel wires its own');
  const [before] = [second.studio.controller.exportRecipe().nodes.length];
  dispatch(second.studio.controller ? second.dom.container : null, 'drop', {});
  assert.equal(second.studio.controller.exportRecipe().nodes.length, before, 'a drop with no asset drag in this panel places nothing');
});

test('the tab styles use tokens only: no literal colour, no pill radius, no divider rules', () => {
  assert.doesNotMatch(ASSET_BROWSER_CSS, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(ASSET_BROWSER_CSS, /border-radius:\s*(999|9999|50%)/);
  assert.doesNotMatch(ASSET_BROWSER_CSS, /border-(left|top|bottom)\s*:/);
});

test('Enter on an Add button is left to the button, so one press places one item', testContext => {
  const { panel, studio } = mountPanel(testContext);
  const before = studio.controller.exportRecipe().nodes.length;
  dispatch(byDataset(panel.element, 'assetAdd', 'shape:box'), 'keydown', { key: 'Enter' });
  assert.equal(studio.controller.exportRecipe().nodes.length, before, 'the key handler of the list does not also place');
  dispatch(byDataset(panel.element, 'assetAdd', 'shape:box'), 'click');
  assert.equal(studio.controller.exportRecipe().nodes.length, before + 1);
});

test('Down from the search box lands on the active row, and a letter typed on a row goes to the search box', testContext => {
  const { panel } = mountPanel(testContext);
  const search = panel.element.querySelector('.crucible-studio-assets-search');
  const activeIndex = () => [...panel.element.querySelectorAll('.crucible-studio-assets-row')].findIndex(row => row.dataset.active === 'true');
  dispatch(search, 'keydown', { key: 'ArrowDown' });
  assert.equal(activeIndex(), 0, 'the first Down from the search box does not skip row 0');
  dispatch(search, 'keydown', { key: 'ArrowDown' });
  assert.equal(activeIndex(), 0, 'the search box has not moved on by itself');
  const row = panel.element.querySelector('.crucible-studio-assets-row');
  const typed = dispatch(row, 'keydown', { key: 'c' });
  assert.equal(search.value, 'c');
  assert.equal(typed.defaultPrevented, true, 'the letter is added once, not twice');
  assert.ok(panel.element.querySelectorAll('.crucible-studio-assets-row').length < 22, 'the list narrowed to the letter');
  dispatch(row, 'keydown', { key: 'c', metaKey: true });
  assert.equal(search.value, 'c', 'a shortcut with Command is not typed');
});

test('a part whose id is the name of its shape (a node "box" on a "box" geometry) places as a copy that still builds', testContext => {
  const { panel, studio } = mountPanel(testContext);
  studio.controller.applyImportOperations([
    { type: 'add-geometry', geometry: { id: 'box', type: 'box' } },
    { type: 'add-node', node: { id: 'box', label: 'Box', geometry: 'box', material: 'm', translation: [0, 0, 0] } },
  ]);
  panel.sync();
  const placedId = panel.add('part:box', [2, 0, 3]);
  assert.ok(placedId, 'the part was placed, not refused');
  const scene = studio.controller.exportRecipe();
  assert.ok(scene.geometries.every(geometry => geometry.type === 'box'), 'no geometry type was renamed to an id');
  assert.deepEqual(scene.nodes.find(node => node.id === placedId).translation, [2, 0, 3]);
});

test('the active row is tinted by the accent over the panel, the hover stays lighter, and the focus ring sits inside the row', () => {
  assert.match(ASSET_BROWSER_CSS, /\[data-active="true"\]\s*{\s*background: color-mix\(in srgb, var\(--studio-accent\) \d+%, var\(--studio-panel\)\)/);
  assert.match(ASSET_BROWSER_CSS, /\.crucible-studio-assets-row:focus-visible\s*{\s*outline: 2px solid var\(--studio-accent\);\s*outline-offset: -2px/);
});
