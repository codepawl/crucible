// The workspaces of the Studio top bar, as the person edits them. A workspace is a name, a base kind (build, look, animate
// or export: what the kind allows is defined in studio-workspace-tabs.js) and its own state: the viewport shading, the
// inspector tab and whether mesh edit mode opens with it. The set lives in browser storage across launches and never in
// the scene recipe. The functions here are pure; `createWorkspaceStore` keeps the set, saves it and tells the bar.
import { SHADING_MODES } from './studio-workspace-viewport.js';

export const STUDIO_WORKSPACE_SET_KEY = 'crucible.studio.workspaces';
export const WORKSPACE_KINDS = Object.freeze(['build', 'look', 'animate', 'export']);
export const MAX_WORKSPACES = 12;
export const MAX_WORKSPACE_NAME_LENGTH = 24;

const SHADING_IDS = SHADING_MODES.map(mode => mode.id);

/** The five workspaces a fresh Studio starts with and the "add from a template" menu offers. Each is backed by a real feature. */
export const WORKSPACE_TEMPLATES = Object.freeze([
  Object.freeze({ id: 'layout', name: 'Layout', kind: 'build', icon: 'node', shading: 'solid', editMode: false }),
  Object.freeze({ id: 'modeling', name: 'Modeling', kind: 'build', icon: 'meshFace', shading: 'solid', editMode: true }),
  Object.freeze({ id: 'shading', name: 'Shading', kind: 'look', icon: 'material', shading: 'material', editMode: false }),
  Object.freeze({ id: 'animation', name: 'Animation', kind: 'animate', icon: 'play', shading: 'rendered', editMode: false }),
  Object.freeze({ id: 'rendering', name: 'Rendering', kind: 'export', icon: 'film', shading: 'rendered', editMode: false }),
]);

export const EXTRA_WORKSPACE_TEMPLATES = Object.freeze([
  Object.freeze({ id: 'sculpting', name: 'Sculpting', kind: 'build', icon: 'edit', shading: 'solid', editMode: false, sculptMode: true }),
  Object.freeze({ id: 'uv-editing', name: 'UV Editing', kind: 'build', icon: 'modifierUvUnwrap', shading: 'solid', editMode: true, drawerTab: 'uv' }),
  Object.freeze({ id: 'compositing', name: 'Compositing', kind: 'look', icon: 'film', shading: 'rendered', editMode: false, drawerTab: 'nodes' }),
  Object.freeze({ id: 'sequencer', name: 'Sequencer', kind: 'animate', icon: 'camera', shading: 'rendered', editMode: false, drawerTab: 'sequencer' }),
]);
const ALL_WORKSPACE_TEMPLATES = [...WORKSPACE_TEMPLATES, ...EXTRA_WORKSPACE_TEMPLATES];

// What a saved tab, or the start-workspace preference, named before workspaces were editable.
const FORMER_WORKSPACE_IDS = Object.freeze({ build: 'layout', look: 'shading', animate: 'animation', export: 'rendering' });

function workspaceFromTemplate(template, id = template.id) {
  return {
    id,
    name: template.name,
    kind: template.kind,
    icon: template.icon,
    shading: template.shading,
    tab: null,
    editMode: template.editMode,
    ...(template.drawerTab ? { drawerTab: template.drawerTab } : {}),
    ...(template.sculptMode ? { sculptMode: true } : {}),
  };
}

/** A fresh copy of the five default workspaces. */
export function defaultWorkspaces() {
  return WORKSPACE_TEMPLATES.map(template => workspaceFromTemplate(template));
}

function cleanName(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, MAX_WORKSPACE_NAME_LENGTH) : '';
}

function normalizeWorkspace(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const name = cleanName(entry.name);
  if (typeof entry.id !== 'string' || entry.id.length === 0 || name.length === 0 || !WORKSPACE_KINDS.includes(entry.kind)) return null;
  const kindDefault = WORKSPACE_TEMPLATES.find(template => template.kind === entry.kind);
  const shading = entry.kind === 'export' ? 'rendered' : SHADING_IDS.includes(entry.shading) ? entry.shading : kindDefault.shading;
  return {
    id: entry.id,
    name,
    kind: entry.kind,
    icon: typeof entry.icon === 'string' && entry.icon.length > 0 ? entry.icon : kindDefault.icon,
    shading,
    tab: typeof entry.tab === 'string' && entry.tab.length > 0 ? entry.tab : null,
    editMode: entry.kind === 'build' && entry.editMode === true,
    ...(typeof entry.drawerTab === 'string' && entry.drawerTab.length > 0 ? { drawerTab: entry.drawerTab } : {}),
    ...(entry.kind === 'build' && entry.sculptMode === true ? { sculptMode: true } : {}),
  };
}

/** Checks a stored set: drops what is malformed or repeated, and falls back to the defaults when nothing usable is left. */
export function normalizeWorkspaceSet(raw) {
  const seen = new Set();
  const items = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const workspace = normalizeWorkspace(entry);
    if (workspace && !seen.has(workspace.id) && items.length < MAX_WORKSPACES) {
      seen.add(workspace.id);
      items.push(workspace);
    }
  }
  return items.length > 0 ? items : defaultWorkspaces();
}

/** Reads the saved set; a missing, broken or unavailable store gives the defaults. */
export function loadWorkspaceSet(storage) {
  try {
    const raw = storage?.getItem?.(STUDIO_WORKSPACE_SET_KEY);
    return normalizeWorkspaceSet(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultWorkspaces();
  }
}

/** Saves the set; returns false when the store refuses (full, private mode). */
export function saveWorkspaceSet(storage, items) {
  try {
    storage?.setItem?.(STUDIO_WORKSPACE_SET_KEY, JSON.stringify(items));
    return Boolean(storage?.setItem);
  } catch {
    return false;
  }
}

function uniqueId(base, items) {
  const taken = new Set(items.map(workspace => workspace.id));
  let counter = 2;
  let candidate = base;
  while (taken.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function uniqueName(base, items) {
  const taken = new Set(items.map(workspace => workspace.name.toLowerCase()));
  const trimmedBase = cleanName(base);
  let counter = 2;
  let candidate = trimmedBase;
  while (taken.has(candidate.toLowerCase())) {
    const suffix = ` ${counter}`;
    candidate = `${trimmedBase.slice(0, MAX_WORKSPACE_NAME_LENGTH - suffix.length)}${suffix}`;
    counter += 1;
  }
  return candidate;
}

/** The workspace a saved id, or an id from before workspaces were editable, stands for; null when none matches. */
export function findWorkspaceBySavedId(items, savedId) {
  if (typeof savedId !== 'string') return null;
  const exact = items.find(workspace => workspace.id === savedId);
  if (exact) return exact;
  const former = FORMER_WORKSPACE_IDS[savedId];
  if (!former) return null;
  return items.find(workspace => workspace.id === former) ?? items.find(workspace => workspace.kind === savedId) ?? null;
}

/** The first workspace of a kind, the one a kind name (build, look, animate, export) opens. */
export function firstWorkspaceOfKind(items, kind) {
  return items.find(workspace => workspace.kind === kind) ?? null;
}

/** Adds a copy of a default template at the end. Returns `{ items, added }`; `added` is null when the set is full or the template unknown. */
export function addWorkspaceFromTemplate(items, templateId) {
  const template = ALL_WORKSPACE_TEMPLATES.find(candidate => candidate.id === templateId);
  if (!template || items.length >= MAX_WORKSPACES) return { items, added: null };
  const added = { ...workspaceFromTemplate(template, uniqueId(template.id, items)), name: uniqueName(template.name, items) };
  return { items: [...items, added], added };
}

/** Adds a copy of one workspace, with its state, right after it. */
export function duplicateWorkspace(items, workspaceId) {
  const index = items.findIndex(workspace => workspace.id === workspaceId);
  if (index < 0 || items.length >= MAX_WORKSPACES) return { items, added: null };
  const source = items[index];
  const added = { ...source, id: uniqueId(`${source.id.replace(/-\d+$/, '')}-copy`, items), name: uniqueName(`${source.name} copy`, items) };
  return { items: [...items.slice(0, index + 1), added, ...items.slice(index + 1)], added };
}

/** Renames a workspace; a blank name keeps the old one. */
export function renameWorkspace(items, workspaceId, name) {
  const cleaned = cleanName(name);
  if (cleaned.length === 0) return items;
  return items.map(workspace => (workspace.id === workspaceId ? { ...workspace, name: cleaned } : workspace));
}

/** Removes a workspace; the last one stays. */
export function removeWorkspace(items, workspaceId) {
  if (items.length <= 1) return items;
  return items.filter(workspace => workspace.id !== workspaceId);
}

/** Moves a workspace to a position in the list (clamped). */
export function moveWorkspace(items, workspaceId, targetIndex) {
  const index = items.findIndex(workspace => workspace.id === workspaceId);
  if (index < 0) return items;
  const rest = items.filter(workspace => workspace.id !== workspaceId);
  const position = Math.max(0, Math.min(rest.length, targetIndex));
  rest.splice(position, 0, items[index]);
  return rest;
}

/** Changes the state a workspace remembers (shading, tab, edit mode). A kind that cannot hold a value keeps it normalized. */
export function updateWorkspaceState(items, workspaceId, patch) {
  return items.map(workspace => (workspace.id === workspaceId ? normalizeWorkspace({ ...workspace, ...patch }) ?? workspace : workspace));
}

/**
 * The set the bar shows and the id of the open workspace. `subscribe(listener)` hears every change of the list or of the
 * open one; `patch` saves what a workspace remembers without telling anyone, because nothing on screen changes.
 */
export function createWorkspaceStore(storage) {
  let items = loadWorkspaceSet(storage);
  let activeId = null;
  const listeners = new Set();

  function commit(nextItems) {
    items = nextItems;
    saveWorkspaceSet(storage, items);
    listeners.forEach(listener => listener());
  }

  return {
    items: () => items,
    activeId: () => activeId,
    get: workspaceId => items.find(workspace => workspace.id === workspaceId) ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setActive(workspaceId) {
      if (workspaceId === activeId) return;
      activeId = workspaceId;
      listeners.forEach(listener => listener());
    },
    addFromTemplate(templateId) {
      const result = addWorkspaceFromTemplate(items, templateId);
      if (result.added) commit(result.items);
      return result.added;
    },
    duplicate(workspaceId) {
      const result = duplicateWorkspace(items, workspaceId);
      if (result.added) commit(result.items);
      return result.added;
    },
    rename(workspaceId, name) {
      commit(renameWorkspace(items, workspaceId, name));
    },
    remove(workspaceId) {
      const next = removeWorkspace(items, workspaceId);
      if (next !== items) commit(next);
    },
    move(workspaceId, targetIndex) {
      commit(moveWorkspace(items, workspaceId, targetIndex));
    },
    reset() {
      commit(defaultWorkspaces());
    },
    patch(workspaceId, change) {
      items = updateWorkspaceState(items, workspaceId, change);
      saveWorkspaceSet(storage, items);
    },
  };
}
