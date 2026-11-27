import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { railAfterDrag } from '../src/studio-panel-rail.js';
import { STUDIO_PANEL_RAIL, STUDIO_PANEL_WIDTH } from '../src/studio-preferences.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function mount(testContext, options = {}) {
  const dom = installStudioDom();
  const saved = new Map();
  const preferenceStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const studio = createStudio(dom.container, { renderer: createFakeRenderer(), preferenceStorage, ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const find = (scope, predicate) => scope.descendants().find(predicate);
  const byLabel = label => find(root, element => element.getAttribute?.('aria-label') === label);
  return { dom, studio, root, saved, find, byLabel };
}

const dragBy = (grip, from, to) => {
  dispatch(grip, 'pointerdown', { clientX: from });
  dispatch(grip, 'pointermove', { clientX: to });
  dispatch(grip, 'pointerup', { clientX: to });
};

test('a drag folds a column once it goes the snap distance past the narrowest width, and keeps the width for later', () => {
  const least = STUDIO_PANEL_WIDTH.least;
  const snap = STUDIO_PANEL_RAIL.snapPixels;
  assert.deepEqual(railAfterDrag({ width: 300, railed: false }, -60), { railed: false, width: 240 });
  assert.deepEqual(railAfterDrag({ width: 300, railed: false }, least - snap - 300 + 1), { railed: false, width: least - snap + 1 }, 'just short of the fold');
  assert.deepEqual(railAfterDrag({ width: 300, railed: false }, least - snap - 300 - 1), { railed: true, width: 300 }, 'past it the column folds and keeps 300');
  assert.deepEqual(railAfterDrag({ width: 300, railed: true }, snap - 1), { railed: true, width: 300 });
  assert.deepEqual(railAfterDrag({ width: 300, railed: true }, snap), { railed: false, width: 300 }, 'pulled out far enough it opens at its old width');
});

test('the right column folds to icons from the Scene head or a drag, and any of its icons opens it again', testContext => {
  const ui = mount(testContext);
  const widthGrip = ui.byLabel('Panel width');
  const foldButton = ui.byLabel('Fold the panel to icons');
  const rail = ui.byLabel('Folded panel');
  assert.equal(ui.root.dataset.panelRailed, 'false');
  assert.ok(foldButton.parentNode.className.includes('crucible-studio-dock-head'), 'the fold button is in the Scene head');

  foldButton.click();
  assert.equal(ui.root.dataset.panelRailed, 'true');
  assert.equal(JSON.parse(ui.saved.get('crucible-studio-preferences')).panelRailed, true, 'the fold is kept for the next visit');
  ui.find(rail, element => element.getAttribute?.('aria-label') === 'Scene').click();
  assert.equal(ui.root.dataset.panelRailed, 'false', 'the Scene icon opens it');

  // The column is on the right: moving its inner edge right makes it narrower.
  dispatch(widthGrip, 'pointerdown', { clientX: 600 });
  dispatch(widthGrip, 'pointermove', { clientX: 600 + 284 - 150 });
  assert.equal(ui.root.dataset.panelRailed, 'true', 'the drag shows the fold before the pointer lets go');
  dispatch(widthGrip, 'pointerup', { clientX: 600 + 284 - 150 });
  assert.equal(ui.studio.preferences.panelRailed, true);
  assert.equal(ui.studio.preferences.panelWidth, 284, 'the width is kept for when it opens');

  dragBy(widthGrip, 600, 600 - STUDIO_PANEL_RAIL.snapPixels + 10);
  assert.equal(ui.studio.preferences.panelRailed, true, 'a short pull leaves it folded');
  dragBy(widthGrip, 600, 600 - STUDIO_PANEL_RAIL.snapPixels);
  assert.equal(ui.studio.preferences.panelRailed, false, 'a long one opens it');

  foldButton.click();
  const tabList = ui.byLabel('Inspector tabs');
  const lookTab = ui.find(tabList, element => element.dataset?.tab === 'look');
  lookTab.click();
  assert.equal(ui.root.dataset.panelRailed, 'false', 'a tab icon opens the column');
  assert.equal(lookTab.getAttribute('aria-selected'), 'true', 'on that tab');

  foldButton.click();
  dispatch(widthGrip, 'dblclick');
  assert.equal(ui.studio.preferences.panelRailed, false, 'a double click on the edge goes back to the first width, open');
});

test('the left column folds to one icon per card and opens from any of them', testContext => {
  const ui = mount(testContext);
  const element = ui.dom.document.createElement('div');
  const card = ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element, side: 'left' }).element;
  const foldButton = ui.find(card, candidate => candidate.dataset?.panelFold === 'left');
  const rail = ui.byLabel('Folded left panel');
  assert.deepEqual(rail.children.map(button => [button.getAttribute('aria-label'), button.dataset.icon]), [['Agent', 'agent']]);

  foldButton.click();
  assert.equal(ui.root.dataset.leftPanelRailed, 'true');
  rail.children[0].click();
  assert.equal(ui.root.dataset.leftPanelRailed, 'false');

  const widthGrip = ui.byLabel('Left panel width');
  dragBy(widthGrip, 400, 400 - (284 - 150));
  assert.equal(ui.studio.preferences.leftPanelRailed, true, 'pushing the inner edge left past the fold folds it');
  assert.equal(ui.studio.preferences.leftPanelWidth, 284);
  dragBy(widthGrip, 400, 400 + STUDIO_PANEL_RAIL.snapPixels);
  assert.equal(ui.studio.preferences.leftPanelRailed, false);
});

test('a folded docked column is as wide as its icons, and floating or compact layouts have no fold', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\[data-panel-railed="true"\] \{\s*--studio-dock-side: var\(--studio-panel-rail-width\);/);
  assert.match(styles, /\[data-left-panel-railed="true"\] \{\s*--studio-dock-left: var\(--studio-panel-rail-width\);/);
  assert.match(styles, /\[data-floating="true"\] \[data-panel-fold\],\s*\.crucible-studio\[data-compact="true"\] \[data-panel-fold\] \{ display: none; \}/);
});
