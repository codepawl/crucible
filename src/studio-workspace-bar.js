// The workspace tabs of the Studio top bar, which the person edits: click to open, double click (or F2) to rename in place,
// drag (or Alt+Arrow) to reorder, right click (or the Menu key) for Rename, Duplicate, Delete and Reset to defaults, and a
// "+" that adds a default workspace or a copy of the open one. Ctrl+PageUp and Ctrl+PageDown cycle the workspaces.
// The list itself is `studio-workspace-set.js`; this file draws it and sends what the person chose back to the store.
import { registerStudioStyle } from './studio-registry.js';
import { EXTRA_WORKSPACE_TEMPLATES, MAX_WORKSPACES, MAX_WORKSPACE_NAME_LENGTH, WORKSPACE_TEMPLATES, createWorkspaceStore } from './studio-workspace-set.js';
import { openPopoverNearPointer, wireMenuKeyboard } from './studio-viewport-context-menu.js';

registerStudioStyle(`
.crucible-studio-workspace-bar { gap: var(--studio-rail-gap, 8px); }
/* Below 1100px the bar shares the top row with a long scene name, so each tab keeps its icon and its name moves to the tooltip. */
@media (max-width: 1100px) {
  .crucible-studio-workspaces .crucible-studio-workspace-label { display: none; }
}
.crucible-studio-workspaces {
  display: flex;
  align-items: center;
  gap: 0;
  min-inline-size: 0;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-menubar::after {
  content: "";
  position: absolute;
  inset: auto 0 0 0;
  block-size: 1px;
  background: var(--studio-border);
  pointer-events: none;
  z-index: 0;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-menubar > * {
  position: relative;
  z-index: 1;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-menubar > .crucible-studio-island:first-child {
  margin-inline-start: 4px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]):not([data-desktop="true"]) .crucible-studio-menubar > .crucible-studio-spacer + .crucible-studio-island,
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-desktop="true"][data-desktop-platform="darwin"] .crucible-studio-menubar > .crucible-studio-spacer + .crucible-studio-island {
  margin-inline-end: 4px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-menubar .crucible-studio-name-editor:not([data-placement="beside"]) .crucible-studio-name-error {
  inset-block-start: calc(100% + var(--studio-space-12));
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspace-bar {
  align-self: flex-end;
  padding: 0;
  margin-block-end: 0;
  gap: 8px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces {
  align-items: flex-end;
}
.crucible-studio .crucible-studio-workspaces button {
  --studio-chrome-tab-bg: transparent;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-block-size: 32px;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 0;
  color: var(--studio-muted);
  transition: background-color 120ms ease, color 120ms ease;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button {
  min-block-size: 36px;
  block-size: 36px;
  padding: 8px 16px;
  border-radius: 10px 10px 0 0;
  background-color: var(--studio-chrome-tab-bg);
}
.crucible-studio .crucible-studio-workspaces button:focus-visible {
  outline-offset: -2px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not(:last-child):not([aria-selected="true"]):not(:hover):not(:has(+ button[aria-selected="true"])):not(:has(+ button:hover)) {
  background-image: linear-gradient(color-mix(in srgb, var(--studio-text) 16%, transparent), color-mix(in srgb, var(--studio-text) 16%, transparent));
  background-size: 1px 16px;
  background-position: right center;
  background-repeat: no-repeat;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button[aria-selected="true"] {
  --studio-chrome-tab-bg: var(--studio-panel);
  background-color: var(--studio-chrome-tab-bg);
  background-image: none;
  color: var(--studio-text);
  z-index: 2;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not([aria-selected="true"]):hover {
  --studio-chrome-tab-bg: color-mix(in srgb, var(--studio-panel) 84%, transparent);
  background-color: var(--studio-chrome-tab-bg);
  background-image: none;
  color: var(--studio-text);
  z-index: 1;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button[aria-selected="true"]::before,
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button[aria-selected="true"]::after,
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not([aria-selected="true"]):hover::before,
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not([aria-selected="true"]):hover::after {
  content: "";
  position: absolute;
  inset-block-end: 0;
  inline-size: 8px;
  block-size: 8px;
  pointer-events: none;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button[aria-selected="true"]::before,
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not([aria-selected="true"]):hover::before {
  inset-inline-start: -8px;
  background: radial-gradient(circle at 0 0, transparent 7.5px, var(--studio-chrome-tab-bg) 8px);
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button[aria-selected="true"]::after,
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspaces button:not([aria-selected="true"]):hover::after {
  inset-inline-end: -8px;
  background: radial-gradient(circle at 100% 0, transparent 7.5px, var(--studio-chrome-tab-bg) 8px);
}
.crucible-studio-workspaces button[data-dragging="true"] { opacity: 0.4; }
.crucible-studio .crucible-studio-workspaces button[data-drop]::before {
  content: "";
  position: absolute;
  inset-block: 4px;
  inline-size: 2px;
  block-size: auto;
  border-radius: 999px;
  background: var(--studio-accent);
  z-index: 4;
}
.crucible-studio .crucible-studio-workspaces button[data-drop="before"]::before { inset-inline-start: -2px; }
.crucible-studio .crucible-studio-workspaces button[data-drop="after"]::before { inset-inline-start: auto; inset-inline-end: -2px; }
.crucible-studio-workspace-name {
  min-block-size: 32px;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--studio-accent);
  border-radius: 8px;
  background: var(--studio-panel);
  color: var(--studio-text);
  font-family: var(--studio-font-heading);
  font-weight: 600;
  font-size: 13px;
  outline: none;
}
.crucible-studio-workspace-add {
  inline-size: 28px;
  min-inline-size: 28px;
  block-size: 28px;
  min-block-size: 28px;
  padding: 0;
  border-radius: 999px;
  color: var(--studio-muted);
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-workspace-add {
  margin-block-end: 4px;
}
.crucible-studio-workspace-menu { min-width: 200px; }
`);

const RENAME_KEY_ACTIONS = new Set(['F2']);

/**
 * Builds the bar over the set kept in `storage`. `onSelectWorkspace(id)` opens one. The returned `element` goes into the
 * menu bar, `store` is the workspace store, `workspaceList` is the tablist, and `handleKey(event)` runs the Ctrl+PageUp and Ctrl+PageDown cycling for the window's key handler (true when it took the key).
 */
export function createWorkspaceBar({ documentReference, createElement, createIcon, storage, onSelectWorkspace }) {
  const store = createWorkspaceStore(storage);
  let renamingId = null;
  let draggedId = null;

  const workspaceList = createElement(documentReference, 'div', { className: 'crucible-studio-workspaces', attributes: { role: 'tablist', 'aria-label': 'Workspace' } });
  const addButton = createElement(
    documentReference,
    'button',
    { type: 'button', className: 'crucible-studio-workspace-add', dataset: { icon: 'add' }, attributes: { 'aria-label': 'Add a workspace', 'aria-haspopup': 'menu', 'aria-expanded': 'false' } },
    createIcon(documentReference, 'add'),
  );
  const menu = createElement(documentReference, 'div', { className: 'crucible-studio-popover crucible-studio-workspace-menu', attributes: { popover: 'auto', role: 'menu' } });
  wireMenuKeyboard(menu);
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-island crucible-studio-workspace-bar' }, workspaceList, addButton, menu);

  function menuRow(label, iconName, onChoose, { disabled = false } = {}) {
    const row = createElement(documentReference, 'button', { type: 'button', textContent: label, attributes: { role: 'menuitem' } });
    row.prepend(createIcon(documentReference, iconName));
    if (disabled) {
      row.setAttribute('aria-disabled', 'true');
    }
    row.addEventListener('click', () => {
      if (disabled) return;
      menu.hidePopover?.();
      onChoose();
    });
    return row;
  }

  function openMenu(rows, clientX, clientY, invoker) {
    menu.replaceChildren(...rows);
    openPopoverNearPointer(documentReference, menu, clientX, clientY);
    menu.dataset.invoker = invoker ?? '';
    rows.find(row => row.getAttribute('aria-disabled') !== 'true')?.focus();
  }

  function startRename(workspaceId) {
    renamingId = workspaceId;
    render();
  }

  function openAddMenu() {
    const box = addButton.getBoundingClientRect();
    const full = store.items().length >= MAX_WORKSPACES;
    const rows = [...WORKSPACE_TEMPLATES, ...EXTRA_WORKSPACE_TEMPLATES].map(template => menuRow(template.name, template.icon, () => addAndOpen(store.addFromTemplate(template.id)), { disabled: full }));
    const activeId = store.activeId();
    rows.push(menuRow('Duplicate current', 'duplicate', () => addAndOpen(store.duplicate(activeId)), { disabled: full || !activeId }));
    openMenu(rows, box.left, box.bottom + 4, 'add');
  }

  function addAndOpen(added) {
    if (added) onSelectWorkspace(added.id);
  }

  function openTabMenu(workspaceId, clientX, clientY) {
    const only = store.items().length <= 1;
    const full = store.items().length >= MAX_WORKSPACES;
    openMenu([
      menuRow('Rename', 'text', () => startRename(workspaceId)),
      menuRow('Duplicate', 'duplicate', () => addAndOpen(store.duplicate(workspaceId)), { disabled: full }),
      menuRow('Delete', 'remove', () => store.remove(workspaceId), { disabled: only }),
      menuRow('Reset to defaults', 'reset', () => store.reset()),
    ], clientX, clientY, workspaceId);
  }

  function dropIndexFor(event, tab, targetIndex) {
    const box = tab.getBoundingClientRect();
    return event.clientX > box.left + box.width / 2 ? targetIndex + 1 : targetIndex;
  }

  function clearDropMarks() {
    workspaceList.querySelectorAll('[data-drop]').forEach(tab => delete tab.dataset.drop);
  }

  function buildTab(workspace, index, activeId) {
    const selected = workspace.id === activeId;
    const tab = createElement(
      documentReference,
      'button',
      {
        type: 'button',
        draggable: true,
        dataset: { workspace: workspace.id, kind: workspace.kind },
        attributes: { role: 'tab', 'aria-selected': selected ? 'true' : 'false', 'aria-label': workspace.name },
      },
      createIcon(documentReference, workspace.icon),
      createElement(documentReference, 'span', { className: 'crucible-studio-workspace-label', textContent: workspace.name }),
    );
    tab.addEventListener('click', () => onSelectWorkspace(workspace.id));
    tab.addEventListener('dblclick', () => startRename(workspace.id));
    tab.addEventListener('contextmenu', event => {
      event.preventDefault();
      const box = tab.getBoundingClientRect();
      openTabMenu(workspace.id, box.left, box.bottom + 4);
    });
    tab.addEventListener('keydown', event => handleTabKey(event, workspace, index));
    tab.addEventListener('dragstart', event => {
      draggedId = workspace.id;
      tab.dataset.dragging = 'true';
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', workspace.name);
      }
    });
    tab.addEventListener('dragend', () => {
      draggedId = null;
      delete tab.dataset.dragging;
      clearDropMarks();
    });
    tab.addEventListener('dragover', event => {
      if (!draggedId || draggedId === workspace.id) return;
      event.preventDefault();
      clearDropMarks();
      tab.dataset.drop = dropIndexFor(event, tab, index) > index ? 'after' : 'before';
    });
    tab.addEventListener('drop', event => {
      if (!draggedId) return;
      event.preventDefault();
      const items = store.items();
      const from = items.findIndex(candidate => candidate.id === draggedId);
      const target = dropIndexFor(event, tab, index);
      const movedId = draggedId;
      draggedId = null;
      clearDropMarks();
      store.move(movedId, from < target ? target - 1 : target);
    });
    return tab;
  }

  function buildRenameInput(workspace) {
    const input = createElement(documentReference, 'input', {
      type: 'text',
      className: 'crucible-studio-workspace-name',
      value: workspace.name,
      maxLength: MAX_WORKSPACE_NAME_LENGTH,
      attributes: { 'aria-label': `Rename ${workspace.name}`, spellcheck: 'false', autocomplete: 'off' },
    });
    input.style.inlineSize = `${Math.max(8, Math.min(MAX_WORKSPACE_NAME_LENGTH, workspace.name.length + 2))}ch`;
    let finished = false;
    const finish = commit => {
      if (finished) return;
      finished = true;
      renamingId = null;
      if (commit) store.rename(workspace.id, input.value);
      render();
      workspaceList.querySelector(`[data-workspace="${workspace.id}"]`)?.focus();
    };
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('input', () => {
      input.style.inlineSize = `${Math.max(8, Math.min(MAX_WORKSPACE_NAME_LENGTH, input.value.length + 2))}ch`;
    });
    return input;
  }

  function handleTabKey(event, workspace, index) {
    const items = store.items();
    if (RENAME_KEY_ACTIONS.has(event.key)) {
      event.preventDefault();
      startRename(workspace.id);
      return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      openTabMenu(workspace.id, box.left, box.bottom + 4);
      return;
    }
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step !== 0 && event.altKey) {
      event.preventDefault();
      store.move(workspace.id, Math.max(0, Math.min(items.length - 1, index + step)));
      workspaceList.querySelector(`[data-workspace="${workspace.id}"]`)?.focus();
      return;
    }
    let target = null;
    if (step !== 0) target = items[(index + step + items.length) % items.length];
    else if (event.key === 'Home') target = items[0];
    else if (event.key === 'End') target = items[items.length - 1];
    if (!target) return;
    event.preventDefault();
    workspaceList.querySelector(`[data-workspace="${target.id}"]`)?.focus();
    onSelectWorkspace(target.id);
  }

  function render() {
    const focusedId = documentReference.activeElement?.dataset?.workspace ?? null;
    const items = store.items();
    const activeId = store.activeId();
    const focusable = items.some(workspace => workspace.id === activeId) ? activeId : items[0]?.id;
    const children = items.map((workspace, index) => {
      if (workspace.id === renamingId) return buildRenameInput(workspace);
      const tab = buildTab(workspace, index, activeId);
      tab.tabIndex = workspace.id === focusable ? 0 : -1;
      return tab;
    });
    workspaceList.replaceChildren(...children);
    workspaceList.querySelector('input')?.focus();
    workspaceList.querySelector('input')?.select();
    if (focusedId && !renamingId) workspaceList.querySelector(`[data-workspace="${focusedId}"]`)?.focus();
  }

  addButton.addEventListener('click', openAddMenu);
  menu.addEventListener('toggle', event => {
    addButton.setAttribute('aria-expanded', event.newState === 'open' && menu.dataset.invoker === 'add' ? 'true' : 'false');
  });

  function cycleWorkspace(event) {
    const onlyControlHeld = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
    if (!onlyControlHeld || (event.key !== 'PageUp' && event.key !== 'PageDown') || renamingId || !element.isConnected) return false;
    const items = store.items();
    if (items.length < 2) return false;
    const index = Math.max(0, items.findIndex(workspace => workspace.id === store.activeId()));
    const step = event.key === 'PageDown' ? 1 : -1;
    event.preventDefault();
    onSelectWorkspace(items[(index + step + items.length) % items.length].id);
    return true;
  }

  store.subscribe(render);
  render();
  return {
    element,
    store,
    workspaceList,
    startRename,
    handleKey: cycleWorkspace,
  };
}
