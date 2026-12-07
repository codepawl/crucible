import { hasStudioTab, registerStudioTab } from './studio-registry.js';

// The tabs of the Properties card, drawn as a column of icons down its left edge the way the Properties editor of a desktop 3D suite
// does: the scene-wide tabs first (Render, Looks, World, Effects), a gap, then the tabs of the selected object (Object,
// Modifiers, Camera, Material). Every tab is in every workspace except Export; a workspace only picks the tab it opens on.

const PROPERTY_WORKSPACES = Object.freeze(['build', 'look', 'animate']);
const OPENING_TAB_BY_WORKSPACE = Object.freeze({ build: 'node', look: 'looks', animate: 'camera' });

/** The tabs that describe the whole scene; the icon column leaves a gap after the last of them. */
export const SCENE_TAB_IDS = Object.freeze(['render', 'looks', 'look', 'effects']);

/** The workspaces entry of a property tab: in all of them, first in the one that opens on it. */
export function everyPropertyWorkspace(tabId, order) {
  return PROPERTY_WORKSPACES.map(workspaceId => ({ id: workspaceId, order: OPENING_TAB_BY_WORKSPACE[workspaceId] === tabId ? 0 : order }));
}

// The panels studio.js builds itself, handed over as `inlinePanels`; Looks and Modifiers register in their own modules.
const CORE_PROPERTY_TABS = [
  { id: 'render', label: 'Render', icon: 'image', order: 5, panel: 'render', syncs: 'look' },
  { id: 'look', label: 'World', icon: 'globe', order: 12, panel: 'look', syncs: 'look' },
  { id: 'effects', label: 'Effects', icon: 'film', order: 14, panel: 'effects', syncs: 'look' },
  { id: 'node', label: 'Object', icon: 'node', order: 30, panel: 'node' },
  { id: 'camera', label: 'Camera', icon: 'camera', order: 34, panel: 'camera', syncs: 'camera' },
  { id: 'material', label: 'Material', icon: 'material', order: 36, panel: 'material', bodyClassName: 'crucible-studio-panel-body crucible-studio-material-tab' },
];

function syncOf(syncs, { syncLookPanels, syncCameraPanel }) {
  if (syncs === 'look') return syncLookPanels;
  if (syncs === 'camera') return syncCameraPanel;
  return undefined;
}

/** Registers the property tabs whose panels studio.js builds. Safe to call more than once. */
export function registerCorePropertyTabs() {
  for (const tab of CORE_PROPERTY_TABS) {
    if (hasStudioTab(tab.id)) continue;
    registerStudioTab({
      id: tab.id,
      label: tab.label,
      icon: tab.icon,
      order: tab.order,
      bodyClassName: tab.bodyClassName,
      workspaces: everyPropertyWorkspace(tab.id, tab.order),
      createPanel: context => ({ element: context.inlinePanels[tab.panel], sync: syncOf(tab.syncs, context) }),
    });
  }
}
