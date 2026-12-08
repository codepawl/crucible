import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { normalizeStudioPreferences } from '../src/studio-preferences.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function mount(testContext) {
  const dom = installStudioDom();
  const saved = new Map();
  const studio = createStudio(dom.container, {
    preferenceStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    recipe: { format: 'crucible.scene', schemaVersion: 1, camera: { eye: [4, 3, 5], target: [0, 0, 0], fov: 45 }, geometries: [{ id: 'cube', type: 'box' }], materials: [{ id: 'paint', color: [0.5, 0.5, 0.5] }], nodes: [{ id: 'hero', geometry: 'cube', material: 'paint' }] },
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  studio.renderNow();
  const root = dom.container.firstElementChild;
  const strip = root.querySelector('.crucible-studio-tablist');
  const moreButton = strip.querySelector('.crucible-studio-tablist-more');
  const menu = strip.querySelector('.crucible-studio-visible-tabs');
  const tabButtons = () => strip.descendants().filter(element => element.dataset?.tab);
  const tabButton = id => tabButtons().find(button => button.dataset.tab === id);
  const row = id => menu.descendants().find(element => element.dataset?.visibleTab === id);
  const savedPreferences = () => JSON.parse(saved.get('crucible-studio-preferences'));
  return { tabButtons, savedPreferences, studio, root, strip, moreButton, menu, tabButton, row };
}

test('the down-arrow at the foot of the tab strip lists the open workspace tabs, each ticked', testContext => {
  const ui = mount(testContext);
  assert.equal(ui.strip.children.at(-2), ui.moreButton, 'the arrow sits after the tabs');
  dispatch(ui.moreButton, 'click');
  assert.equal(ui.menu.popoverOpen, true);
  assert.equal(ui.moreButton.getAttribute('aria-expanded'), 'true');
  const rows = ui.menu.querySelectorAll('[role="menuitemcheckbox"]');
  const shownTabs = ui.tabButtons().filter(button => !button.hasAttribute('hidden')).map(button => button.dataset.tab);
  assert.deepEqual(rows.map(row => row.dataset.visibleTab), shownTabs);
  assert.ok(rows.every(row => row.getAttribute('aria-checked') === 'true'));
});

test('unticking a tab hides it from the strip and keeps the choice; ticking brings it back', testContext => {
  const ui = mount(testContext);
  dispatch(ui.moreButton, 'click');
  const [first, second] = ui.menu.querySelectorAll('[role="menuitemcheckbox"]').map(row => row.dataset.visibleTab);
  ui.row(second).click();
  assert.equal(ui.tabButton(second).hasAttribute('hidden'), true);
  assert.equal(ui.row(second).getAttribute('aria-checked'), 'false');
  assert.equal(ui.menu.popoverOpen, true, 'the menu stays open for the next tick');
  assert.ok(ui.savedPreferences().hiddenTabs.includes(second));
  ui.row(second).click();
  assert.equal(ui.tabButton(second).hasAttribute('hidden'), false);
  assert.equal(ui.tabButton(first).hasAttribute('hidden'), false);
});

test('switching off the open tab moves to the first shown tab, and the last tab on cannot be switched off', testContext => {
  const ui = mount(testContext);
  dispatch(ui.moreButton, 'click');
  const ids = ui.menu.querySelectorAll('[role="menuitemcheckbox"]').map(row => row.dataset.visibleTab);
  const open = ui.studio.controller.activeTab;
  ui.row(open).click();
  assert.notEqual(ui.studio.controller.activeTab, open);
  assert.equal(ui.tabButton(ui.studio.controller.activeTab).hasAttribute('hidden'), false, 'the strip opens a tab it shows');
  for (const id of ids.slice(0, -1).filter(id => id !== open)) ui.row(id).click();
  const last = ids.at(-1);
  assert.equal(ui.row(last).getAttribute('aria-disabled'), 'true');
  ui.row(last).click();
  assert.equal(ui.tabButton(last).hasAttribute('hidden'), false, 'one tab always stays');
});

test('the saved list keeps only tab ids', () => {
  assert.deepEqual(normalizeStudioPreferences({ hiddenTabs: ['look', 'look', 3, 'Bad Id', 'camera'] }).hiddenTabs, ['look', 'camera']);
  assert.deepEqual(normalizeStudioPreferences({ hiddenTabs: 'look' }).hiddenTabs, []);
});
