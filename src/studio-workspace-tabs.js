import { registerStudioStyle } from './studio-registry.js';
import { WORKSPACE_TEMPLATES, findWorkspaceBySavedId, firstWorkspaceOfKind } from './studio-workspace-set.js';

export const STUDIO_SCENE_TABS_KEY = 'crucible.studio.sceneTabs';
const MAX_SAVED_SCENE_TABS = 32;

// The work runs left to right: build the scene, give it its look, set it in motion, then write it out. Each workspace
// defines a fixed set of panels (via studio-registry) and tools on the left rail. Mesh editing is a mode inside Build.
export const BASE_STUDIO_WORKSPACES = Object.freeze([
  Object.freeze({
    id: 'build',
    label: 'Build',
    icon: 'node',
    tools: Object.freeze(['select', 'translate', 'rotate', 'scale', 'add', 'undo', 'redo', 'grid', 'seeThrough', 'panels']),
    allowsMeshEdit: true,
    showsOutliner: true,
    showsTimeline: false,
  }),
  Object.freeze({
    id: 'look',
    label: 'Look',
    icon: 'material',
    tools: Object.freeze(['select', 'translate', 'add', 'undo', 'redo', 'grid', 'panels']),
    allowsMeshEdit: false,
    showsOutliner: true,
    showsTimeline: false,
  }),
  Object.freeze({
    id: 'animate',
    label: 'Animate',
    icon: 'play',
    tools: Object.freeze(['select', 'translate', 'rotate', 'scale', 'add', 'undo', 'redo', 'grid', 'panels']),
    allowsMeshEdit: false,
    showsOutliner: true,
    showsTimeline: true,
  }),
  Object.freeze({
    id: 'export',
    label: 'Export',
    icon: 'export',
    tools: Object.freeze(['undo', 'redo', 'grid', 'panels']),
    allowsMeshEdit: false,
    showsOutliner: false,
    showsTimeline: false,
  }),
]);

registerStudioStyle(`
.crucible-studio-panel-empty {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12.5px;
  line-height: 1.45;
}
.crucible-studio-panel-controls {
  display: grid;
  gap: 12px;
}
.crucible-studio-panel-empty[hidden],
.crucible-studio-panel-controls[hidden] {
  display: none;
}
`);

/** Updates left-rail tool visibility and shot-mode lock state for the active workspace. */
export function syncWorkspaceToolbar(workspace, controls) {
  if (!workspace || typeof workspace !== 'object' || !Array.isArray(workspace.tools)) {
    throw new TypeError('syncWorkspaceToolbar requires a workspace definition with a tools array.');
  }
  const allowedTools = new Set(workspace.tools);
  const inExport = workspace.id === 'export';
  for (const button of controls.toolButtons) {
    button.toggleAttribute('hidden', !allowedTools.has(button.dataset.tool));
  }
  controls.toolGroup.toggleAttribute('hidden', controls.toolButtons.every(button => button.hasAttribute('hidden')));
  controls.addMenuButton.toggleAttribute('hidden', !allowedTools.has('add'));
  controls.seeThroughButton.toggleAttribute('hidden', !allowedTools.has('seeThrough'));
  for (const control of [...controls.shotLockedControls, controls.gridButton, controls.frameGuideButton].filter(Boolean)) {
    control.setAttribute('aria-disabled', inExport ? 'true' : 'false');
  }
}

/** Storage key for remembering a scene's last active workspace and inspector tab. */
export function sceneWorkspaceStorageKey({ filePath = null, fileName = '' } = {}) {
  if (typeof filePath === 'string' && filePath.trim().length > 0) {
    return `path:${filePath.trim()}`;
  }
  if (typeof fileName === 'string' && fileName.trim().length > 0) {
    return `name:${fileName.trim()}`;
  }
  return null;
}

function readSceneTabMap(storage) {
  if (!storage?.getItem) {
    return {};
  }
  try {
    const raw = storage.getItem(STUDIO_SCENE_TABS_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

/** Loads the saved `{ workspace, activeTab }` for `sceneKey`, or null when none is stored. */
export function loadSceneWorkspaceTab(storage, sceneKey) {
  if (!sceneKey || typeof sceneKey !== 'string') {
    return null;
  }
  const entry = readSceneTabMap(storage)[sceneKey];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }
  if (typeof entry.workspace !== 'string' || entry.workspace.length === 0) {
    return null;
  }
  const activeTab = typeof entry.activeTab === 'string' && entry.activeTab.length > 0 ? entry.activeTab : null;
  return { workspace: entry.workspace, activeTab };
}

/** Persists `{ workspace, activeTab }` under `sceneKey` in bounded browser storage. */
export function saveSceneWorkspaceTab(storage, sceneKey, state) {
  if (!storage?.setItem || !sceneKey || typeof sceneKey !== 'string') {
    return false;
  }
  if (!state || typeof state.workspace !== 'string' || state.workspace.length === 0) {
    return false;
  }
  const current = readSceneTabMap(storage);
  const nextEntries = Object.entries(current).filter(([key]) => key !== sceneKey);
  const record = { workspace: state.workspace };
  if (typeof state.activeTab === 'string' && state.activeTab.length > 0) {
    record.activeTab = state.activeTab;
  }
  nextEntries.push([sceneKey, record]);
  const trimmed = nextEntries.slice(-MAX_SAVED_SCENE_TABS);
  try {
    storage.setItem(STUDIO_SCENE_TABS_KEY, JSON.stringify(Object.fromEntries(trimmed)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Picks the workspace and tab a scene opens in: its saved one when it still exists (a saved id from before workspaces were
 * editable stands for the matching default), else the one `startWorkspace` names, else the first. `workspaceItems` is the
 * person's list of workspaces and `workspaces` the base kinds.
 */
export function resolveInitialWorkspaceState({ preferenceStorage, sceneKey, startWorkspace, workspaces, workspaceItems }) {
  const saved = loadSceneWorkspaceTab(preferenceStorage, sceneKey);
  const savedWorkspace = saved ? findWorkspaceBySavedId(workspaceItems, saved.workspace) : null;
  if (savedWorkspace) {
    const kind = workspaces.find(candidate => candidate.id === savedWorkspace.kind);
    const activeTab = saved.activeTab && kind.tabs.includes(saved.activeTab) ? saved.activeTab : kind.tabs[0];
    return { workspace: savedWorkspace.id, activeTab, restored: true };
  }
  const start = findWorkspaceBySavedId(workspaceItems, startWorkspace) ?? workspaceItems[0];
  return { workspace: start.id, activeTab: null, restored: false };
}

/** Manages the open workspace and inspector tab, toolbar visibility, and per-scene tab persistence. */
export function createWorkspaceTabController({
  root,
  controller,
  workspaces,
  workspaceStore,
  tabButtons,
  tabListElement,
  panelsByTab,
  outlinerDock,
  getExportPanel,
  getMeshEditor,
  leaveMeshEdit,
  enterMeshEdit,
  setShading,
  showInspectorTitle,
  syncPropertyPanels,
  requestFrame,
  getToolbarControls,
  preferenceStorage,
  getFileContext,
  isTabHidden = () => false,
  drawerTabIds = [],
  onSyncDrawerWorkspace = () => {},
  onOpenDrawerTab = () => false,
  getSculptMode = () => null,
  leaveSculptMode = () => {},
  onEnterSculptMode = () => {},
}) {
  let persistenceReady = false;
  const drawerTabSet = new Set(drawerTabIds);

  function persistCurrent() {
    if (!persistenceReady) {
      return;
    }
    const { filePath, fileName } = getFileContext();
    const key = sceneWorkspaceStorageKey({ filePath, fileName });
    saveSceneWorkspaceTab(preferenceStorage, key, { workspace: workspaceStore.activeId(), activeTab: controller.activeTab });
  }

  function showInspectorTab(nextTab) {
    controller.setActiveTab(nextTab);
    showInspectorTitle(root.dataset.workspace === 'export', nextTab);
    syncPropertyPanels();
    for (const button of tabButtons) {
      const selected = button.dataset.tab === nextTab;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.toggleAttribute('focusgroupstart', selected);
    }
    for (const [tab, panel] of Object.entries(panelsByTab)) {
      if (drawerTabSet.has(tab)) continue;
      if (tab === nextTab) {
        panel.removeAttribute('hidden');
        panel.tabIndex = 0;
      } else {
        panel.setAttribute('hidden', 'until-found');
        panel.removeAttribute('tabindex');
      }
    }
    persistCurrent();
  }

  // A workspace opens with the shading it remembers and its edit mode: Build kinds leave edit mode unless the workspace asks for it.
  function applyWorkspaceState(workspace) {
    setShading(workspace.shading);
    if (workspace.editMode && controller.selectedNodeId && !getMeshEditor()?.active) {
      enterMeshEdit();
    } else if (!workspace.editMode && getMeshEditor()?.active) {
      leaveMeshEdit();
    }
  }

  function visibleTabsOf(workspace) {
    const propertyIds = workspace.tabs.filter(tab => !drawerTabSet.has(tab));
    const shown = propertyIds.filter(tab => !isTabHidden(tab));
    return shown.length > 0 ? shown : propertyIds.slice(0, 1);
  }

  /** The property tabs of the open workspace, for the Visible Tabs menu. */
  function openWorkspaceTabs() {
    return (workspaces.find(candidate => candidate.id === root.dataset.workspace)?.tabs ?? []).filter(tab => !drawerTabSet.has(tab));
  }

  /** Draws the strip again after the person switched a tab on or off; a switched-off open tab hands over to the first shown one. */
  function refreshTabs() {
    const open = workspaceStore.get(workspaceStore.activeId());
    if (open) openWorkspace(open);
  }

  function openWorkspace(userWorkspace, preferredTab) {
    const workspace = workspaces.find(candidate => candidate.id === userWorkspace.kind);
    const sameWorkspace = workspaceStore.activeId() === userWorkspace.id;
    const kindWasOpen = root.dataset.workspace === workspace.id;
    const firstWorkspace = root.dataset.workspace === undefined;
    root.dataset.workspace = workspace.id;
    workspaceStore.setActive(userWorkspace.id);
    const inExport = workspace.id === 'export';
    if (!firstWorkspace && !workspace.allowsMeshEdit) {
      leaveMeshEdit();
    }
    if (!sameWorkspace && !userWorkspace.sculptMode && getSculptMode()?.active) {
      leaveSculptMode();
    }
    if (!inExport) {
      getExportPanel()?.clearResults();
    }
    outlinerDock.inert = inExport;
    syncWorkspaceToolbar(workspace, getToolbarControls());
    showInspectorTitle(inExport);
    if (!kindWasOpen && !firstWorkspace) {
      requestFrame();
    }
    // A tab the person switched off (Visible Tabs) leaves the strip; the workspace keeps at least one tab on it.
    const shownTabs = visibleTabsOf(workspace);
    for (const button of tabButtons) {
      button.toggleAttribute('hidden', !shownTabs.includes(button.dataset.tab));
    }
    tabListElement.toggleAttribute('hidden', workspace.tabs.length < 2);
    const requestedDrawer = drawerTabSet.has(preferredTab) ? preferredTab : !sameWorkspace ? userWorkspace.drawerTab ?? null : null;
    const requestedProperty = preferredTab && !drawerTabSet.has(preferredTab) ? preferredTab : null;
    const rememberedTab = userWorkspace.tab && shownTabs.includes(userWorkspace.tab) ? userWorkspace.tab : shownTabs[0];
    const keptTab = sameWorkspace && shownTabs.includes(controller.activeTab) ? controller.activeTab : rememberedTab;
    showInspectorTab(requestedProperty ?? keptTab);
    onSyncDrawerWorkspace(workspace.id, workspace.tabs, requestedDrawer);
    if (!sameWorkspace) {
      applyWorkspaceState(userWorkspace);
      if (userWorkspace.sculptMode) onEnterSculptMode();
    } else if (requestedDrawer) {
      onOpenDrawerTab(requestedDrawer);
    }
  }

  // A workspace id opens that workspace. A kind (build, look, animate, export) keeps the open workspace when it is of that
  // kind, else opens the first of that kind, and adds the default one when the person has none of it.
  function selectWorkspace(workspaceOrKind, preferredTab) {
    const items = workspaceStore.items();
    let target = items.find(candidate => candidate.id === workspaceOrKind);
    if (!target) {
      if (!workspaces.some(candidate => candidate.id === workspaceOrKind)) {
        throw new RangeError(`Unknown Studio workspace "${String(workspaceOrKind)}". Use one of ${items.map(candidate => candidate.id).join(', ')}.`);
      }
      const open = workspaceStore.get(workspaceStore.activeId());
      target = open?.kind === workspaceOrKind ? open : firstWorkspaceOfKind(items, workspaceOrKind);
      target ??= workspaceStore.addFromTemplate(WORKSPACE_TEMPLATES.find(template => template.kind === workspaceOrKind).id);
    }
    openWorkspace(target, preferredTab);
  }

  function selectInspectorTab(nextTab) {
    const holdsTab = workspace => workspace.tabs.includes(nextTab);
    const openKind = workspaces.find(workspace => workspace.id === root.dataset.workspace);
    const owner = openKind && holdsTab(openKind) ? openKind : workspaces.find(holdsTab) ?? workspaces[0];
    selectWorkspace(owner.id, nextTab);
  }

  // A tab the person picked is the one its workspace opens on next time; a panel opened for them (a picked object) is not.
  function chooseInspectorTab(nextTab) {
    selectInspectorTab(nextTab);
    workspaceStore.patch(workspaceStore.activeId(), { tab: nextTab });
  }

  function restoreForFile(filePath, fileName) {
    const saved = loadSceneWorkspaceTab(preferenceStorage, sceneWorkspaceStorageKey({ filePath, fileName }));
    const workspace = saved ? findWorkspaceBySavedId(workspaceStore.items(), saved.workspace) : null;
    if (!workspace) {
      return false;
    }
    const kind = workspaces.find(candidate => candidate.id === workspace.kind);
    const tab = saved.activeTab && kind.tabs.includes(saved.activeTab) ? saved.activeTab : kind.tabs[0];
    openWorkspace(workspace, tab);
    return true;
  }

  function initialize(startWorkspace) {
    const { filePath, fileName } = getFileContext();
    const initial = resolveInitialWorkspaceState({
      preferenceStorage,
      sceneKey: sceneWorkspaceStorageKey({ filePath, fileName }),
      startWorkspace,
      workspaces,
      workspaceItems: workspaceStore.items(),
    });
    const target = workspaceStore.get(initial.workspace);
    if (initial.restored) {
      openWorkspace(target, initial.activeTab);
    } else if (target.kind !== 'build') {
      openWorkspace(target);
    } else {
      openWorkspace(target, controller.activeTab);
    }
    persistenceReady = true;
  }

  // The bar edits the list: when the open workspace is gone (deleted, or the defaults came back), open the one at its place.
  let lastOpenIndex = 0;
  workspaceStore.subscribe(() => {
    const items = workspaceStore.items();
    const openId = workspaceStore.activeId();
    if (!openId) {
      return;
    }
    const index = items.findIndex(candidate => candidate.id === openId);
    if (index >= 0) {
      lastOpenIndex = index;
      return;
    }
    openWorkspace(items[Math.min(lastOpenIndex, items.length - 1)]);
  });

  return {
    selectWorkspace,
    selectInspectorTab,
    chooseInspectorTab,
    persistCurrent,
    restoreForFile,
    initialize,
    openWorkspaceTabs,
    refreshTabs,
  };
}
