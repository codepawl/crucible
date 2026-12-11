import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import {
  MAX_WORKSPACES,
  STUDIO_WORKSPACE_SET_KEY,
  addWorkspaceFromTemplate,
  createWorkspaceStore,
  defaultWorkspaces,
  duplicateWorkspace,
  findWorkspaceBySavedId,
  loadWorkspaceSet,
  moveWorkspace,
  normalizeWorkspaceSet,
  removeWorkspace,
  renameWorkspace,
  saveWorkspaceSet,
} from '../src/studio-workspace-set.js';
import { STUDIO_SCENE_TABS_KEY } from '../src/studio-workspace-tabs.js';
import { byDataset, byText, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function memoryStorage() {
  const entries = new Map();
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key),
  };
}

const names = items => items.map(workspace => workspace.name);

test('the default workspaces are the five that real features back, with Rendering locked to Rendered', () => {
  const items = defaultWorkspaces();
  assert.deepEqual(names(items), ['Layout', 'Modeling', 'Shading', 'Animation', 'Rendering']);
  assert.deepEqual(items.map(workspace => workspace.kind), ['build', 'build', 'look', 'animate', 'export']);
  assert.deepEqual(items.map(workspace => workspace.shading), ['solid', 'solid', 'material', 'rendered', 'rendered']);
  assert.deepEqual(items.map(workspace => workspace.editMode), [false, true, false, false, false]);
});

test('ids saved before workspaces were editable open the matching default', () => {
  const items = defaultWorkspaces();
  assert.equal(findWorkspaceBySavedId(items, 'build').name, 'Layout');
  assert.equal(findWorkspaceBySavedId(items, 'look').name, 'Shading');
  assert.equal(findWorkspaceBySavedId(items, 'animate').name, 'Animation');
  assert.equal(findWorkspaceBySavedId(items, 'export').name, 'Rendering');
  assert.equal(findWorkspaceBySavedId(items, 'modeling').name, 'Modeling');
  assert.equal(findWorkspaceBySavedId(items, 'nonsense'), null);
  const withoutLayout = items.filter(workspace => workspace.id !== 'layout');
  assert.equal(findWorkspaceBySavedId(withoutLayout, 'build').name, 'Modeling', 'a deleted default falls back to the first of its kind');
});

test('adding, duplicating, renaming, moving and removing keep the list valid', () => {
  let items = defaultWorkspaces();
  const added = addWorkspaceFromTemplate(items, 'modeling');
  assert.equal(added.added.name, 'Modeling 2');
  assert.equal(added.added.id, 'modeling-2');
  assert.equal(addWorkspaceFromTemplate(items, 'nope').added, null);
  items = added.items;

  const copy = duplicateWorkspace(items, 'shading');
  assert.equal(copy.added.name, 'Shading copy');
  assert.equal(copy.added.shading, 'material', 'a copy keeps the state of its source');
  assert.deepEqual(names(copy.items).slice(2, 4), ['Shading', 'Shading copy'], 'the copy sits right after its source');
  items = copy.items;

  assert.equal(names(renameWorkspace(items, 'layout', '  My   layout '))[0], 'My layout');
  assert.equal(names(renameWorkspace(items, 'layout', '   '))[0], 'Layout', 'a blank name keeps the old one');
  assert.equal(renameWorkspace(items, 'layout', 'x'.repeat(80))[0].name.length, 24);

  assert.deepEqual(moveWorkspace(items, 'rendering', 0).map(workspace => workspace.id)[0], 'rendering');
  assert.equal(moveWorkspace(items, 'layout', 99).at(-1).id, 'layout');
  assert.equal(removeWorkspace(items, 'layout').length, items.length - 1);
  assert.equal(removeWorkspace([items[0]], items[0].id).length, 1, 'the last workspace stays');

  let full = defaultWorkspaces();
  while (full.length < MAX_WORKSPACES) full = addWorkspaceFromTemplate(full, 'layout').items;
  assert.equal(addWorkspaceFromTemplate(full, 'layout').added, null, 'the list is bounded');
});

test('the saved set is validated on load and falls back to the defaults', () => {
  assert.deepEqual(normalizeWorkspaceSet(null), defaultWorkspaces());
  assert.deepEqual(normalizeWorkspaceSet([{ id: 'x', name: '', kind: 'build' }, 7, { id: 'y', name: 'Y', kind: 'bogus' }]), defaultWorkspaces());
  const [kept] = normalizeWorkspaceSet([
    { id: 'a', name: 'A', kind: 'export', shading: 'wireframe', editMode: true },
    { id: 'a', name: 'Repeated', kind: 'build' },
  ]);
  assert.equal(kept.shading, 'rendered', 'Rendering stays locked to Rendered');
  assert.equal(kept.editMode, false, 'only a build workspace opens in edit mode');

  const storage = memoryStorage();
  storage.setItem(STUDIO_WORKSPACE_SET_KEY, '{broken');
  assert.deepEqual(loadWorkspaceSet(storage), defaultWorkspaces());
  const refusing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
  assert.deepEqual(loadWorkspaceSet(refusing), defaultWorkspaces());
  assert.equal(saveWorkspaceSet(refusing, defaultWorkspaces()), false);
});

test('the store saves every change and patch saves quietly', () => {
  const storage = memoryStorage();
  const store = createWorkspaceStore(storage);
  let heard = 0;
  store.subscribe(() => { heard += 1; });
  store.rename('layout', 'Blocking');
  assert.equal(heard, 1);
  store.patch('layout', { shading: 'wireframe', tab: 'modifiers' });
  assert.equal(heard, 1, 'a remembered state change does not redraw the bar');
  assert.equal(createWorkspaceStore(storage).get('layout').name, 'Blocking');
  assert.equal(createWorkspaceStore(storage).get('layout').shading, 'wireframe');
  store.reset();
  assert.deepEqual(names(createWorkspaceStore(storage).items()), names(defaultWorkspaces()));
});

function mount(testContext, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { renderer: createFakeRenderer(), ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const tabs = () => root.querySelectorAll('.crucible-studio-workspaces button');
  return { dom, studio, root, tabs, labels: () => tabs().map(tab => tab.textContent.trim()) };
}

test('the top bar shows the five workspaces and the active one follows the tab', testContext => {
  const ui = mount(testContext);
  assert.deepEqual(ui.labels(), ['Layout', 'Modeling', 'Shading', 'Animation', 'Rendering']);
  assert.equal(ui.tabs().filter(tab => tab.getAttribute('aria-selected') === 'true').length, 1);
  assert.equal(ui.tabs()[0].getAttribute('aria-selected'), 'true');
  assert.equal(ui.tabs()[0].tabIndex, 0);
  assert.equal(ui.tabs()[1].tabIndex, -1, 'only the open tab is in the tab order');
  ui.tabs()[2].click();
  assert.equal(ui.studio.activeWorkspace, 'look');
  assert.equal(ui.tabs()[2].getAttribute('aria-selected'), 'true');
  assert.equal(ui.tabs()[0].getAttribute('aria-selected'), 'false');
});

test('each workspace remembers its own shading and inspector tab across launches', testContext => {
  const storage = memoryStorage();
  const first = mount(testContext, { preferenceStorage: storage });
  first.tabs()[0].click();
  first.tabs()[1].click();
  assert.equal(first.studio.activeWorkspace, 'build');
  first.tabs()[2].click();
  byDataset(first.root, 'tab', 'modifiers').click();
  const second = mount(testContext, { preferenceStorage: storage });
  const shading = createWorkspaceStore(storage).get('shading');
  assert.equal(shading.tab, 'modifiers');
  assert.equal(second.labels().length, 5);
});

test('rename in place: Enter keeps the name, Escape drops it', testContext => {
  const storage = memoryStorage();
  const ui = mount(testContext, { preferenceStorage: storage });
  dispatch(ui.tabs()[0], 'dblclick');
  let input = ui.root.querySelector('.crucible-studio-workspace-name');
  assert.ok(input, 'double click turns the tab into a text field');
  input.value = 'Blocking';
  dispatch(input, 'keydown', { key: 'Enter' });
  assert.equal(ui.root.querySelector('.crucible-studio-workspace-name'), null);
  assert.deepEqual(ui.labels().slice(0, 2), ['Blocking', 'Modeling']);
  assert.equal(createWorkspaceStore(storage).get('layout').name, 'Blocking');

  dispatch(ui.tabs()[0], 'dblclick');
  input = ui.root.querySelector('.crucible-studio-workspace-name');
  input.value = 'Never kept';
  dispatch(input, 'keydown', { key: 'Escape' });
  assert.equal(ui.labels()[0], 'Blocking');
});

test('the plus menu adds a template or a copy of the open workspace; the context menu deletes but never the last', testContext => {
  const storage = memoryStorage();
  const ui = mount(testContext, { preferenceStorage: storage });
  const addButton = byLabelIn(ui.root, 'Add a workspace');
  assert.equal(addButton.getAttribute('aria-haspopup'), 'menu');
  addButton.click();
  const menu = ui.root.querySelector('.crucible-studio-workspace-menu');
  assert.deepEqual(menu.querySelectorAll('button').map(row => row.textContent.trim()), ['Layout', 'Modeling', 'Shading', 'Animation', 'Rendering', 'Sculpting', 'UV Editing', 'Compositing', 'Sequencer', 'Duplicate current']);
  byText(menu, 'Duplicate current').click();
  assert.equal(ui.labels().length, 6);
  assert.equal(ui.labels()[1], 'Layout copy');
  assert.equal(byDataset(ui.root, 'workspace', 'layout-copy').getAttribute('aria-selected'), 'true', 'the copy opens');

  addButton.click();
  byText(menu, 'Animation').click();
  assert.equal(ui.labels().at(-1), 'Animation 2');
  assert.equal(ui.studio.activeWorkspace, 'animate');

  dispatch(byDataset(ui.root, 'workspace', 'animation-2'), 'contextmenu', { clientX: 400, clientY: 20 });
  assert.deepEqual(menu.querySelectorAll('button').map(row => row.textContent.trim()), ['Rename', 'Duplicate', 'Delete', 'Reset to defaults']);
  byText(menu, 'Delete').click();
  assert.equal(ui.labels().length, 6);
  assert.equal(ui.studio.activeWorkspace, 'export', 'deleting the open workspace opens the one that took its place');
  assert.equal(createWorkspaceStore(storage).items().length, 6);

  dispatch(ui.tabs()[0], 'contextmenu', { clientX: 100, clientY: 20 });
  byText(menu, 'Reset to defaults').click();
  assert.deepEqual(ui.labels(), ['Layout', 'Modeling', 'Shading', 'Animation', 'Rendering']);

  for (let remaining = 4; remaining >= 1; remaining -= 1) {
    dispatch(ui.tabs()[0], 'contextmenu', { clientX: 100, clientY: 20 });
    byText(menu, 'Delete').click();
  }
  assert.equal(ui.labels().length, 1);
  dispatch(ui.tabs()[0], 'contextmenu', { clientX: 100, clientY: 20 });
  assert.equal(byText(menu, 'Delete').getAttribute('aria-disabled'), 'true', 'the last workspace cannot be deleted');
});

function byLabelIn(root, label) {
  return root.querySelectorAll('button').find(button => button.getAttribute('aria-label') === label);
}

test('Ctrl+PageDown and Ctrl+PageUp cycle the workspaces', testContext => {
  const ui = mount(testContext);
  const open = () => ui.tabs().findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  dispatch(ui.dom.document, 'keydown', { key: 'PageDown', ctrlKey: true });
  assert.equal(open(), 1);
  dispatch(ui.dom.document, 'keydown', { key: 'PageUp', ctrlKey: true });
  dispatch(ui.dom.document, 'keydown', { key: 'PageUp', ctrlKey: true });
  assert.equal(open(), 4, 'it wraps round');
  assert.equal(ui.studio.activeWorkspace, 'export');
});

test('arrow keys move between tabs, Alt+Arrow reorders, and tabs reorder by drag', testContext => {
  const storage = memoryStorage();
  const ui = mount(testContext, { preferenceStorage: storage });
  ui.tabs()[0].focus?.();
  dispatch(ui.tabs()[0], 'keydown', { key: 'ArrowRight' });
  assert.equal(ui.tabs()[1].getAttribute('aria-selected'), 'true', 'focus follows selection');
  dispatch(ui.tabs()[1], 'keydown', { key: 'ArrowLeft', altKey: true });
  assert.deepEqual(ui.labels().slice(0, 2), ['Modeling', 'Layout']);

  const dataTransfer = { setData() {}, effectAllowed: '' };
  dispatch(ui.tabs()[0], 'dragstart', { dataTransfer });
  dispatch(ui.tabs()[3], 'dragover', { clientX: 0 });
  dispatch(ui.tabs()[3], 'drop', { clientX: 0 });
  assert.equal(ui.labels()[2], 'Modeling', 'a tab dropped on another takes its place');
  assert.deepEqual(createWorkspaceStore(storage).items().map(workspace => workspace.name), ui.labels());
});

test('docked Chrome workspace tabs seat cleanly onto the continuous workspace shell without a white strip', async () => {
  const { registeredStudioStyles } = await import('../src/studio-registry.js');
  const { STUDIO_CSS } = await import('../src/studio-styles.js');
  const workspaceStyles = registeredStudioStyles();
  assert.match(workspaceStyles, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\)\s*\.crucible-studio-menubar::after[\s\S]*block-size:\s*1px;[\s\S]*background:\s*var\(--studio-border\)/);
  assert.match(workspaceStyles, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\)\s*\.crucible-studio-workspace-bar[\s\S]*align-self:\s*flex-end;[\s\S]*margin-block-end:\s*0;/);
  assert.match(STUDIO_CSS, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\)\s*\{[\s\S]*background:\s*var\(--studio-panel\);/);
  assert.match(workspaceStyles, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\)\s*\.crucible-studio-workspaces button\[aria-selected="true"\][\s\S]*background-color:\s*var\(--studio-chrome-tab-bg\)/);
  assert.match(workspaceStyles, /\.crucible-studio\[data-floating="false"\]:not\(\[data-compact="true"\]\)\s*\.crucible-studio-workspaces button:not\(\[aria-selected="true"\]\):hover[\s\S]*background-color:\s*var\(--studio-chrome-tab-bg\)/);
});

test('workspaces stay out of the scene recipe and old per-scene tab ids still open', testContext => {
  const storage = memoryStorage();
  storage.setItem(STUDIO_SCENE_TABS_KEY, JSON.stringify({ 'name:castle.scene.json': { workspace: 'animate', activeTab: 'camera' } }));
  const ui = mount(testContext, { preferenceStorage: storage, fileName: 'castle.scene.json' });
  assert.equal(ui.studio.activeWorkspace, 'animate');
  assert.equal(ui.tabs()[3].getAttribute('aria-selected'), 'true', 'an animate tab opens Animation');
  assert.equal(JSON.stringify(ui.studio.exportRecipe()).includes('Animation'), false);
});
