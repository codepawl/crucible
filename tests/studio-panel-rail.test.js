import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { railAfterDrag } from '../src/studio-panel-rail.js';
import { STUDIO_PANEL_RAIL, STUDIO_PANEL_WIDTH } from '../src/studio-preferences.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import { STUDIO_CSS } from '../src/studio-styles.js';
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

test('the right column folds to icons from a drag, and any of its icons opens it again; no button folds it', testContext => {
  const ui = mount(testContext);
  const widthGrip = ui.byLabel('Panel width');
  const fold = () => dragBy(widthGrip, 600, 600 + 284 - 150);
  const rail = ui.byLabel('Folded panel');
  assert.equal(ui.root.dataset.panelRailed, 'false');
  assert.equal(ui.byLabel('Fold the panel to icons'), undefined, 'a drag or the cards fold it, so there is no fold button');
  assert.deepEqual(rail.children.map(button => button.getAttribute('aria-label')), ['Scene'], 'and no unfold button: any icon opens it');

  fold();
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

  fold();
  const tabList = ui.byLabel('Inspector tabs');
  const lookTab = ui.find(tabList, element => element.dataset?.tab === 'look');
  lookTab.click();
  assert.equal(ui.root.dataset.panelRailed, 'false', 'a tab icon opens the column');
  assert.equal(lookTab.getAttribute('aria-selected'), 'true', 'on that tab');

  fold();
  dispatch(widthGrip, 'dblclick');
  assert.equal(ui.studio.preferences.panelRailed, false, 'a double click on the edge goes back to the first width, open');
});

test('the left column folds to one icon per card and opens from any of them', testContext => {
  const ui = mount(testContext);
  const element = ui.dom.document.createElement('div');
  const card = ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element, side: 'left' }).element;
  assert.equal(ui.find(card, candidate => candidate.dataset?.panelFold), undefined, 'the card head has no fold button');
  const rail = ui.byLabel('Folded left panel');
  assert.deepEqual(rail.children.map(button => [button.getAttribute('aria-label'), button.dataset.icon]), [['Agent', 'agent']]);

  dragBy(ui.byLabel('Left panel width'), 400, 400 - (284 - 150));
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

test('a folded docked column is as wide as its icons', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\[data-panel-railed="true"\] \{\s*--studio-dock-side: var\(--studio-panel-rail-width\);/);
  assert.match(styles, /\[data-left-panel-railed="true"\] \{\s*--studio-dock-left: var\(--studio-panel-rail-width\);/);
});

test('the right column folds by itself once Scene and Properties are both minimized, and an icon opens that card', testContext => {
  const ui = mount(testContext);
  const rail = ui.byLabel('Folded panel');
  ui.byLabel('Minimize Scene').click();
  assert.equal(ui.root.dataset.panelRailed, 'false', 'one card open keeps the column open');
  ui.byLabel('Minimize Properties').click();
  assert.equal(ui.root.dataset.panelRailed, 'true', 'nothing but heads left: it folds');
  assert.equal(ui.studio.preferences.panelRailed, false, 'the fold follows the cards and is not saved as one');
  ui.find(rail, element => element.getAttribute?.('aria-label') === 'Scene').click();
  assert.equal(ui.root.dataset.panelRailed, 'false');
  assert.equal(ui.studio.preferences.sceneMinimized, false, 'the Scene icon opens the Scene card');
  assert.equal(ui.studio.preferences.propertiesMinimized, true, 'and leaves Properties as it was');

  ui.byLabel('Minimize Scene').click();
  const lookTab = ui.find(ui.byLabel('Inspector tabs'), element => element.dataset?.tab === 'look');
  lookTab.click();
  assert.equal(ui.root.dataset.panelRailed, 'false');
  assert.equal(ui.studio.preferences.propertiesMinimized, false, 'a tab icon opens Properties on that tab');

  ui.byLabel('Minimize Properties').click();
  dragBy(ui.byLabel('Panel width'), 600, 600 - STUDIO_PANEL_RAIL.snapPixels);
  assert.equal(ui.root.dataset.panelRailed, 'false', 'pulled out, the column opens with its cards');
  assert.equal(ui.studio.preferences.sceneMinimized, false);
});

test('the left column folds by itself once its cards are minimized, and the card icon opens it again', testContext => {
  const ui = mount(testContext);
  const card = ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element: ui.dom.document.createElement('div'), side: 'left' }).element;
  ui.find(card, element => element.getAttribute?.('aria-label') === 'Minimize Agent').click();
  assert.equal(ui.root.dataset.leftPanelRailed, 'true');
  ui.byLabel('Folded left panel').children[0].click();
  assert.equal(ui.root.dataset.leftPanelRailed, 'false');
  assert.equal(card.dataset.minimized, 'false', 'the icon opens its card');
});

test('folded rails drop outer boxes and active tab background fill (#3793)', () => {
  const styles = registeredStudioStyles();
  assert.doesNotMatch(styles, /\[data-left-panel-railed="true"\] \.crucible-studio-side-left > \.crucible-studio-panel-rail > button \{\s*background: var\(--studio-panel\);/);
  assert.match(styles, /\[data-panel-railed="true"\] \.crucible-studio-side > \.crucible-studio-inspector \{[^}]*background:\s*transparent;\s*border:\s*0;/);
  assert.match(styles, /\[data-panel-railed="true"\] \.crucible-studio-inspector \.crucible-studio-tablist > button\[aria-selected="true"\] \{[^}]*color:\s*var\(--studio-muted\);\s*background:\s*transparent;/);
  assert.match(STUDIO_CSS, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\) \.crucible-studio-status \{[^}]*max-inline-size:\s*min\(460px,\s*calc\(100%\s*-\s*2 \* var\(--studio-edge\)\)\);/);
  assert.match(STUDIO_CSS, /--studio-rail-gap:\s*var\(--studio-space-8\);/);
  assert.match(STUDIO_CSS, /\.crucible-studio-tablist button,\s*\.crucible-studio-workspaces button/);
  assert.match(styles, /gap:\s*var\(--studio-rail-gap,\s*8px\)/);
});
