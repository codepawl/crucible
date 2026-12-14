import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { registeredStudioTabs } from '../src/studio-registry.js';
import { addWorkspaceFromTemplate, defaultWorkspaces, EXTRA_WORKSPACE_TEMPLATES } from '../src/studio-workspace-set.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'daylight', lightDirection: [-2, 5, 3] },
  };
}

test('wide 2D/graph/timeline editors register in drawer placement while Properties keeps focused scene/object tabs (#3833)', testContext => {
  const tabs = registeredStudioTabs();
  const drawerIds = tabs.filter(tab => tab.placement === 'drawer').map(tab => tab.id).sort();
  assert.deepEqual(drawerIds, ['animPro', 'assets', 'greasePencil', 'maps', 'nodes', 'paint', 'sequencer', 'uv']);

  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  const root = dom.container.firstElementChild;
  const drawer = root.querySelector('.crucible-studio-editor-drawer');
  assert.ok(drawer, 'bottom editor drawer mounts inside viewport');
  assert.equal(drawer.dataset.open, 'false', 'drawer starts collapsed so viewport stays unobstructed');

  const inspectorTabIds = [...root.querySelectorAll('.crucible-studio-tablist > button[data-tab]')].map(button => button.dataset.tab);
  for (const id of drawerIds) {
    assert.equal(inspectorTabIds.includes(id), false, `${id} does not bloat the right Properties column`);
  }

  // Opening a drawer tab expands the drawer without replacing the Properties active tab.
  byDataset(root, 'tab', 'uv').click();
  assert.equal(drawer.dataset.open, 'true');
  assert.equal(studio.controller.activeTab, 'node', 'right Properties tab remains on Object');
  assert.equal(root.querySelector('#crucible-studio-panel-uv').hasAttribute('hidden'), false);

  // Ctrl+Space maximizes and restores the open drawer, and clicking Collapse closes it cleanly.
  dispatch(drawer, 'keydown', { code: 'Space', ctrlKey: true });
  assert.equal(drawer.dataset.maximized, 'true');
  dispatch(drawer, 'keydown', { code: 'Space', ctrlKey: true });
  assert.equal(drawer.dataset.maximized, 'false');

  byDataset(root, 'tab', 'uv').click();
  assert.equal(drawer.dataset.open, 'false', 'clicking active drawer tab collapses drawer');

  // Keyboard resize persists drawer height across operations.
  byDataset(root, 'tab', 'nodes').click();
  const grip = drawer.querySelector('.crucible-studio-drawer-grip');
  dispatch(grip, 'keydown', { key: 'ArrowUp' });
  assert.ok(Number.parseInt(root.style.getPropertyValue('--studio-drawer-height'), 10) >= 264);

  // Export workspace hides the drawer cleanly.
  studio.setWorkspace('export');
  assert.equal(drawer.hidden, true);
  assert.equal(drawer.dataset.open, 'false');
});

test('extra Blender workspace templates appear in addWorkspaceFromTemplate and auto-open their editor (#3833)', () => {
  assert.deepEqual(
    EXTRA_WORKSPACE_TEMPLATES.map(template => template.id),
    ['sculpting', 'uv-editing', 'compositing', 'sequencer'],
  );
  const { added } = addWorkspaceFromTemplate(defaultWorkspaces(), 'uv-editing');
  assert.equal(added.name, 'UV Editing');
  assert.equal(added.drawerTab, 'uv');
  assert.equal(added.editMode, true);
});

test('bottom editor drawer uses solid Studio panel token and crisp 13px island radius (#3920)', async () => {
  const { registeredStudioStyles } = await import('../src/studio-registry.js');
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-editor-drawer\s*\{[^}]*border-radius:\s*13px;[^}]*background:\s*var\(--studio-panel\);/);
  assert.doesNotMatch(styles, /\.crucible-studio-editor-drawer\s*\{[^}]*(--studio-panel-blur|--studio-radius-island)/);
});

test('a press on the bottom drawer grip never reaches the viewport camera drag (#4017)', async () => {
  const { createViewportTargetFilter } = await import('../src/studio-mouse-input.js');
  const makeNode = (tagName, className, parentNode) => ({ tagName, className, parentNode, getAttribute: () => null });
  const viewport = makeNode('DIV', 'crucible-studio-viewport', null);
  const drawer = makeNode('DIV', 'crucible-studio-editor-drawer', viewport);
  const grip = makeNode('DIV', 'crucible-studio-drawer-grip', drawer);
  const canvas = makeNode('CANVAS', '', viewport);
  const passesThrough = createViewportTargetFilter(viewport, {});
  assert.equal(passesThrough(grip), false, 'the grip belongs to the drawer');
  assert.equal(passesThrough(canvas), true, 'the canvas still belongs to the viewport');
});
