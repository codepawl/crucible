import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { STUDIO_CSS } from '../src/studio-styles.js';
import { STUDIO_SETTING_SECTIONS } from '../src/studio-settings.js';
import { registeredStudioStyles, registeredStudioWorkspaces } from '../src/studio-registry.js';
import { BASE_STUDIO_WORKSPACES, createWorkspaceTabController } from '../src/studio-workspace-tabs.js';
import { createWorkspaceStore, EXTRA_WORKSPACE_TEMPLATES } from '../src/studio-workspace-set.js';
import '../src/studio-collections-panel.js';
import '../src/studio-timeline-dock-styles.js';
import { byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.7, 0.3, 0.2], roughness: 0.5, metallic: 0 }],
    nodes: [
      { id: 'hero', label: 'Hero', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] },
    ],
    environment: { setup: 'daylight', lightDirection: [-3, 6, 4] },
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function mount(testContext) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, {
    recipe: makeRecipe(),
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  return { dom, studio, root: dom.container.firstElementChild };
}

test('Settings > Open in displays real workspace names instead of internal kind ids', () => {
  const interfaceSection = STUDIO_SETTING_SECTIONS.find(section => section.id === 'interface');
  const startRow = interfaceSection.rows.find(row => row[0] === 'startWorkspace');
  const format = startRow[2];
  assert.equal(format('build'), 'Layout');
  assert.equal(format('look'), 'Shading');
  assert.equal(format('animate'), 'Animation');
});

test('Scene search input and menu search input keep specificity above generic input[type="search"]', () => {
  assert.match(STUDIO_CSS, /\.crucible-studio \.crucible-studio-filter input\[type="search"\]/);
  assert.match(STUDIO_CSS, /\.crucible-studio \.crucible-studio-menu-search input\[type="search"\]/);
});

test('Collections header inherits --studio-collection-column and Timeline quiet buttons collapse by 1120px', () => {
  const allStyles = registeredStudioStyles();
  assert.match(allStyles, /\.crucible-studio-collections\s*\{[^}]*--studio-collection-column:\s*26px;/);
  assert.match(allStyles, /@container \(max-width:\s*1120px\)/);
});

test('Play button keeps its canonical accessible name and explains via Studio tooltip hint when no keyframes exist', testContext => {
  const { dom, root } = mount(testContext);
  const playButton = root.descendants().find(element => element.dataset?.icon === 'play');
  assert.ok(playButton, 'Play button exists');
  assert.equal(playButton.getAttribute('aria-label'), 'Play (Space)');
  assert.equal(playButton.title, '');
  playButton.box = { left: 400, top: 10, width: 32, height: 32, right: 432, bottom: 42 };
  dispatch(playButton, 'pointerover', { pointerType: 'mouse' });
  dom.runTimers();
  const tip = root.querySelector('.crucible-studio-tooltip');
  assert.ok(tip, 'Studio tooltip renders on hover');
  assert.match(tip.querySelector('.crucible-studio-tooltip-hint').textContent, /Add a keyframe first/i);
});

test('clicking a hover-switched top-bar menu keeps it open and viewport pointerdown ignores open popovers', testContext => {
  const { dom, studio, root } = mount(testContext);
  const originalNow = Date.now;
  let now = 10000;
  Date.now = () => now;
  testContext.after(() => {
    Date.now = originalNow;
  });

  const menuButtons = root.descendants().filter(element => element.className?.includes('crucible-studio-menu-button'));
  const fileButton = menuButtons.find(element => element.textContent === 'File');
  const editButton = menuButtons.find(element => element.textContent === 'Edit');
  const filePopover = dom.document.getElementById('crucible-studio-pop-new');
  const editPopover = dom.document.getElementById('crucible-studio-pop-edit');
  assert.ok(fileButton && editButton && filePopover && editPopover);

  filePopover.showPopover();
  dispatch(editButton, 'pointerenter');
  assert.equal(Boolean(editPopover.popoverOpen), true, 'hover switches to Edit popover');

  now += 50;
  let defaultPrevented = false;
  dispatch(editButton, 'click', {
    preventDefault() {
      defaultPrevented = true;
    },
  });
  assert.equal(defaultPrevented, true, 'immediate click after hover-switch does not toggle menu closed');

  studio.selectNode('hero');
  assert.equal(studio.controller.selectedNodeId, 'hero');
  const viewport = root.descendants().find(element => element.className?.includes('crucible-studio-viewport'));
  const canvas = viewport.descendants().find(element => element.tagName === 'CANVAS');
  dispatch(viewport, 'pointerdown', { button: 0, target: canvas, clientX: 5, clientY: 5 });
  dispatch(viewport, 'pointerup', { button: 0, target: canvas, clientX: 5, clientY: 5 });
  assert.equal(studio.controller.selectedNodeId, 'hero', 'clicking viewport while popover is open keeps object selected');
});

test('leaving Modeling clears the stale Edit mode banner', async testContext => {
  const { studio, root } = mount(testContext);
  studio.selectNode('hero');
  studio.setWorkspace('modeling');
  for (let tick = 0; tick < 8; tick += 1) {
    await Promise.resolve();
  }

  const statusRegion = root.descendants().find(element => element.className === 'crucible-studio-status');
  assert.ok(statusRegion, 'status region exists');
  statusRegion.textContent = 'Edit mode: pick a vertex, edge or face.';
  studio.setWorkspace('shading');
  assert.equal(statusRegion.textContent.startsWith('Edit mode:'), false, 'Edit mode banner clears when leaving Modeling');
});

test('switching away from a sculpting workspace leaves active sculpt mode', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const root = dom.document.createElement('div');
  const tabListElement = dom.document.createElement('div');
  const outlinerDock = dom.document.createElement('section');
  const panel = dom.document.createElement('div');
  const workspaceStore = createWorkspaceStore({ storage: null });
  const sculptingTemplate = EXTRA_WORKSPACE_TEMPLATES.find(item => item.id === 'sculpting');
  const sculpting = workspaceStore.addFromTemplate(sculptingTemplate.id);

  let sculptActive = false;
  let leaveCalls = 0;
  const tabController = createWorkspaceTabController({
    root,
    controller: { activeTab: 'node', selectedNodeId: 'hero', setActiveTab() {} },
    workspaces: registeredStudioWorkspaces(BASE_STUDIO_WORKSPACES),
    workspaceStore,
    tabButtons: [],
    tabListElement,
    panelsByTab: { node: panel, look: panel, render: panel, camera: panel },
    outlinerDock,
    getExportPanel: () => null,
    getMeshEditor: () => null,
    leaveMeshEdit: () => {},
    enterMeshEdit: () => {},
    setShading: () => {},
    showInspectorTitle: () => {},
    syncPropertyPanels: () => {},
    requestFrame: () => {},
    getToolbarControls: () => ({
      toolButtons: [],
      toolGroup: dom.document.createElement('div'),
      addMenuButton: dom.document.createElement('button'),
      seeThroughButton: dom.document.createElement('button'),
      shotLockedControls: [],
      gridButton: null,
      frameGuideButton: null,
    }),
    preferenceStorage: null,
    getFileContext: () => ({ filePath: null, fileName: '' }),
    getSculptMode: () => ({ active: sculptActive }),
    leaveSculptMode: () => {
      leaveCalls += 1;
      sculptActive = false;
    },
    onEnterSculptMode: () => {
      sculptActive = true;
    },
  });

  tabController.selectWorkspace(sculpting.id);
  assert.equal(sculptActive, true, 'entering Sculpting activates sculpt mode');
  tabController.selectWorkspace('animation');
  assert.equal(leaveCalls, 1, 'leaving Sculpting calls leaveSculptMode');
  assert.equal(sculptActive, false, 'sculpt mode is inactive in Animation');
});

test('adding a primitive scrolls its Scene list row into view', async testContext => {
  const { dom, root } = mount(testContext);
  const addPopover = dom.document.getElementById('crucible-studio-pop-add');
  const sphereButton = addPopover.descendants().find(element => element.tagName === 'BUTTON' && element.textContent?.includes('Sphere'));
  assert.ok(sphereButton, 'Add Sphere menu button exists');

  let scrolledRow = null;
  const outlinerTree = byLabel(root, 'Scene hierarchy');
  const elementPrototype = Object.getPrototypeOf(outlinerTree);
  const originalScrollIntoView = elementPrototype.scrollIntoView;
  elementPrototype.scrollIntoView = function recordScroll() {
    scrolledRow = this;
  };
  testContext.after(() => {
    elementPrototype.scrollIntoView = originalScrollIntoView;
  });

  dispatch(sphereButton, 'click');
  for (let tick = 0; tick < 8; tick += 1) {
    await Promise.resolve();
  }
  assert.ok(scrolledRow, 'newly added primitive row called scrollIntoView');
  assert.match(scrolledRow.textContent || '', /Sphere/i);
});
