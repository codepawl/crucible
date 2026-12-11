import { registerStudioStyle } from './studio-registry.js';

const DRAWER_HEIGHT_STORAGE_KEY = 'crucible.studio.editorDrawerHeight';
const DEFAULT_DRAWER_HEIGHT = 264;
const MIN_DRAWER_HEIGHT = 180;
const MAX_VIEWPORT_FRACTION = 0.72;
const KEYBOARD_HEIGHT_STEP = 24;

registerStudioStyle(`
.crucible-studio-editor-drawer {
  position: absolute;
  inset-block-end: var(--studio-edge);
  inset-inline: 0;
  margin-inline: auto;
  inline-size: fit-content;
  max-inline-size: calc(100% - 2 * var(--studio-edge));
  z-index: 5;
  display: flex;
  flex-direction: column;
  padding: var(--studio-space-4);
  border-radius: 13px;
  border: 1px solid var(--studio-border);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  box-sizing: border-box;
  pointer-events: auto;
}
.crucible-studio-editor-drawer[hidden],
.crucible-studio[data-workspace="export"] .crucible-studio-editor-drawer {
  display: none;
}
.crucible-studio-editor-drawer[data-open="true"] {
  inset-inline: var(--studio-edge);
  margin-inline: 0;
  inline-size: auto;
  block-size: var(--studio-drawer-height, 264px);
  max-block-size: calc(100% - 2 * var(--studio-edge));
  padding: 0;
  overflow: hidden;
}
.crucible-studio-editor-drawer[data-open="true"][data-maximized="true"] {
  inset-block-start: var(--studio-edge);
  block-size: auto;
}
/* Like the properties column, the tool rail goes under an open drawer instead of cutting into its tabs and left controls. */
.crucible-studio[data-drawer-open="true"] .crucible-studio-toolbar {
  z-index: 4;
}
.crucible-studio-drawer-grip {
  flex: none;
  block-size: 8px;
  cursor: row-resize;
  background: transparent;
}
.crucible-studio-drawer-grip[hidden] {
  display: none;
}
.crucible-studio-drawer-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-editor-drawer[data-open="true"] .crucible-studio-drawer-head {
  padding: var(--studio-space-4) var(--studio-space-8);
  border-block-end: 1px solid var(--studio-border);
}
.crucible-studio-drawer-tabs {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}
.crucible-studio .crucible-studio-drawer-tab {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  font-family: var(--studio-font);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.crucible-studio .crucible-studio-drawer-tab[hidden] {
  display: none;
}
.crucible-studio .crucible-studio-drawer-tab .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
}
.crucible-studio .crucible-studio-drawer-tab[aria-selected="true"] {
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
@media (hover: hover) {
  .crucible-studio .crucible-studio-drawer-tab:not([aria-selected="true"]):hover {
    background: transparent;
    color: var(--studio-text);
  }
}
.crucible-studio[data-compact="true"] .crucible-studio-drawer-tab-label {
  display: none;
}
.crucible-studio-drawer-actions {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  margin-inline-start: auto;
}
.crucible-studio-drawer-actions[hidden] {
  display: none;
}
.crucible-studio-drawer-body {
  flex: 1 1 auto;
  min-block-size: 0;
  overflow: auto;
  padding: var(--studio-space-8);
}
.crucible-studio-drawer-body[hidden] {
  display: none;
}
.crucible-studio[data-workspace="animate"]:not([data-drawer-open="true"]) .crucible-studio-bottombar {
  inset-block-end: calc(var(--studio-edge) + var(--studio-drawer-clear, 44px));
}
.crucible-studio[data-workspace="animate"]:not([data-drawer-open="true"]) .crucible-studio-readout {
  inset-block-end: calc(var(--studio-edge) + var(--studio-bar-clear) + var(--studio-drawer-clear, 44px));
}
.crucible-studio[data-drawer-open="true"] .crucible-studio-readout {
  inset-block-end: calc(var(--studio-edge) + var(--studio-drawer-clear, 272px));
}
.crucible-studio[data-floating="false"]:not([data-compact="true"])[data-drawer-open="true"] .crucible-studio-readout {
  inset-inline-start: calc(var(--studio-edge) * 2 + var(--studio-rail));
}
.crucible-studio[data-workspace="animate"][data-drawer-open="true"] .crucible-studio-bottombar {
  display: none;
}
`);

function readStoredHeight(storage) {
  try {
    const parsed = Number(storage?.getItem?.(DRAWER_HEIGHT_STORAGE_KEY));
    return Number.isFinite(parsed) && parsed >= MIN_DRAWER_HEIGHT ? parsed : DEFAULT_DRAWER_HEIGHT;
  } catch {
    return DEFAULT_DRAWER_HEIGHT;
  }
}

function writeStoredHeight(storage, height) {
  try {
    storage?.setItem?.(DRAWER_HEIGHT_STORAGE_KEY, String(height));
  } catch {
    // Height persistence is best-effort only.
  }
}

/**
 * Splits registered tabs into right-column Properties tabs and wide bottom-drawer editor tabs, then builds the
 * collapsible/resizable bottom editor drawer (`Nodes`, `UV Editor`, `Paint`, `Anim Pro`, `Grease Pencil`, `Sequencer`).
 */
export function createEditorDrawer({
  documentReference,
  createElement,
  createIcon,
  createIconButton,
  root,
  viewportElement,
  tabs,
  panelsByTab,
  panelInstances,
  preferenceStorage,
  onSelectDrawerTab,
  onStateChange = () => {},
}) {
  let open = false;
  let maximized = false;
  let activeTab = null;
  let height = readStoredHeight(preferenceStorage);
  let visibleTabIds = tabs.map(tab => tab.id);

  function clampHeight(candidate) {
    const viewportHeight = viewportElement.getBoundingClientRect?.().height || viewportElement.clientHeight || 720;
    const maxHeight = Math.max(MIN_DRAWER_HEIGHT, Math.round(viewportHeight * MAX_VIEWPORT_FRACTION));
    return Math.round(Math.min(maxHeight, Math.max(MIN_DRAWER_HEIGHT, candidate)));
  }

  function syncLayoutVars() {
    root.dataset.drawerOpen = open ? 'true' : 'false';
    const visible = !element.hidden;
    if (!visible) {
      root.style?.setProperty?.('--studio-drawer-clear', '0px');
      return;
    }
    if (!open) {
      root.style?.setProperty?.('--studio-drawer-clear', '44px');
      return;
    }
    const effective = clampHeight(height);
    root.style?.setProperty?.('--studio-drawer-height', `${effective}px`);
    root.style?.setProperty?.('--studio-drawer-clear', `${effective + 8}px`);
  }

  const grip = createElement(documentReference, 'div', {
    className: 'crucible-studio-drawer-grip',
    hidden: true,
    tabIndex: 0,
    attributes: { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize editor drawer' },
  });

  const tabButtons = tabs.map(tab => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      id: `crucible-studio-tab-${tab.id}`,
      className: 'crucible-studio-drawer-tab',
      dataset: { tab: tab.id, placement: 'drawer' },
      attributes: {
        role: 'tab',
        'aria-selected': 'false',
        'aria-controls': `crucible-studio-panel-${tab.id}`,
      },
    }, createIcon(tab.icon), createElement(documentReference, 'span', {
      className: 'crucible-studio-drawer-tab-label',
      textContent: tab.label,
    }));
    button.addEventListener('click', () => {
      if (open && activeTab === tab.id) {
        collapse();
        return;
      }
      onSelectDrawerTab?.(tab.id);
    });
    return button;
  });

  const tabList = createElement(documentReference, 'div', {
    className: 'crucible-studio-drawer-tabs',
    attributes: { role: 'tablist', 'aria-label': 'Editors' },
  }, ...tabButtons);

  const maximizeButton = createIconButton(documentReference, 'frame', 'Maximize editor drawer (Ctrl+Space)');
  const collapseButton = createIconButton(documentReference, 'expand', 'Collapse editor drawer');
  const actions = createElement(documentReference, 'div', { className: 'crucible-studio-drawer-actions', hidden: true }, maximizeButton, collapseButton);

  const head = createElement(documentReference, 'div', { className: 'crucible-studio-drawer-head' }, tabList, actions);
  const body = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-drawer-body crucible-studio-scroll', hidden: true },
    ...tabs.map(tab => panelsByTab[tab.id]),
  );

  const element = createElement(
    documentReference,
    'section',
    {
      className: 'crucible-studio-editor-drawer',
      dataset: { open: 'false', maximized: 'false' },
      attributes: { role: 'region', 'aria-label': 'Editor drawer' },
    },
    grip,
    head,
    body,
  );

  function syncDom() {
    element.dataset.open = open ? 'true' : 'false';
    element.dataset.maximized = maximized ? 'true' : 'false';
    body.hidden = !open;
    actions.hidden = !open;
    grip.hidden = !open || maximized;
    maximizeButton.setAttribute('aria-pressed', maximized ? 'true' : 'false');
    for (const button of tabButtons) {
      const selected = open && button.dataset.tab === activeTab;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    for (const tab of tabs) {
      const panel = panelsByTab[tab.id];
      if (!panel) continue;
      if (open && tab.id === activeTab) {
        panel.removeAttribute('hidden');
        panel.tabIndex = 0;
      } else {
        panel.setAttribute('hidden', 'until-found');
        panel.removeAttribute('tabindex');
      }
    }
    // A maximised drawer covers the whole tool rail, so its buttons must not take focus from under it.
    const toolRail = root.querySelector?.('.crucible-studio-toolbar');
    if (toolRail) toolRail.inert = open && maximized;
    syncLayoutVars();
    onStateChange();
  }

  function openTab(tabId) {
    if (!tabs.some(tab => tab.id === tabId)) return false;
    activeTab = tabId;
    open = true;
    panelInstances[tabId]?.sync?.();
    syncDom();
    return true;
  }

  function collapse() {
    if (!open && !maximized) return;
    open = false;
    maximized = false;
    syncDom();
  }

  function toggleMaximized() {
    if (!open) return;
    maximized = !maximized;
    syncDom();
  }

  function syncWorkspace(workspaceKind, workspaceTabIds, preferredDrawerTab = null) {
    visibleTabIds = workspaceTabIds.filter(id => tabs.some(tab => tab.id === id));
    for (const button of tabButtons) {
      button.toggleAttribute('hidden', !visibleTabIds.includes(button.dataset.tab));
    }
    element.hidden = workspaceKind === 'export' || visibleTabIds.length === 0;
    if (element.hidden) {
      open = false;
      maximized = false;
      activeTab = null;
      syncDom();
      return;
    }
    if (preferredDrawerTab && visibleTabIds.includes(preferredDrawerTab)) {
      openTab(preferredDrawerTab);
      return;
    }
    if (open && activeTab && !visibleTabIds.includes(activeTab)) {
      open = false;
      maximized = false;
      activeTab = null;
    }
    syncDom();
  }

  function syncActivePanel() {
    if (open && activeTab) {
      panelInstances[activeTab]?.sync?.();
    }
  }

  maximizeButton.addEventListener('click', () => toggleMaximized());
  collapseButton.addEventListener('click', () => collapse());

  element.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.code === 'Space' && open) {
      event.preventDefault();
      event.stopPropagation();
      toggleMaximized();
    }
  });

  let dragStart = null;
  grip.addEventListener('pointerdown', event => {
    if (!open || maximized || (event.button ?? 0) !== 0) return;
    event.preventDefault();
    dragStart = { y: event.clientY, height };
    grip.setPointerCapture?.(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (!dragStart) return;
    height = clampHeight(dragStart.height + (dragStart.y - event.clientY));
    syncLayoutVars();
  });
  const finishDrag = () => {
    if (!dragStart) return;
    dragStart = null;
    writeStoredHeight(preferenceStorage, height);
  };
  grip.addEventListener('pointerup', finishDrag);
  grip.addEventListener('pointercancel', finishDrag);
  grip.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    height = clampHeight(height + (event.key === 'ArrowUp' ? KEYBOARD_HEIGHT_STEP : -KEYBOARD_HEIGHT_STEP));
    writeStoredHeight(preferenceStorage, height);
    syncLayoutVars();
  });

  viewportElement.append(element);
  syncDom();

  return {
    element,
    tabButtons,
    isOpen: () => open,
    isMaximized: () => maximized,
    activeTab: () => (open ? activeTab : null),
    visibleTabs: () => [...visibleTabIds],
    openTab,
    collapse,
    toggleMaximized,
    syncWorkspace,
    syncActivePanel,
  };
}

/** Builds panel wrappers + right-column Properties tab strip, splitting drawer vs property tabs cleanly. */
export function createInspectorTabShell({
  documentReference,
  createElement,
  createIconButton,
  inspectorTabs,
  sceneTabIds,
  panelContext,
  initialActiveTab,
}) {
  const panelInstances = {};
  const panelsByTab = {};
  for (const tab of inspectorTabs) {
    const created = tab.createPanel(panelContext);
    const instance = created && typeof created === 'object' && 'element' in created ? created : { element: created };
    panelInstances[tab.id] = instance;
    const body = tab.bodyClassName
      ? createElement(documentReference, 'div', { className: tab.bodyClassName }, instance.element)
      : instance.element;
    const isInitial = tab.id === initialActiveTab;
    panelsByTab[tab.id] = createElement(documentReference, 'div', {
      id: `crucible-studio-panel-${tab.id}`,
      ...(isInitial ? { tabIndex: 0 } : {}),
      attributes: {
        role: 'tabpanel',
        'aria-labelledby': `crucible-studio-tab-${tab.id}`,
        ...(isInitial ? {} : { hidden: 'until-found' }),
      },
    }, body);
  }
  const propertyTabs = inspectorTabs.filter(tab => tab.placement !== 'drawer');
  const drawerTabs = inspectorTabs.filter(tab => tab.placement === 'drawer');
  const tabButtons = propertyTabs.map(tab => createIconButton(documentReference, tab.icon, tab.label, {
    id: `crucible-studio-tab-${tab.id}`,
    dataset: { tab: tab.id, scope: sceneTabIds.includes(tab.id) ? 'scene' : 'object' },
    attributes: {
      'aria-selected': tab.id === initialActiveTab ? 'true' : 'false',
      ...(tab.id === initialActiveTab ? { focusgroupstart: '' } : {}),
    },
  }));
  const tabListElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-tablist', attributes: { focusgroup: 'tablist nomemory', 'aria-label': 'Inspector tabs' } },
    ...tabButtons,
  );
  if (!('focusGroup' in HTMLElement.prototype)) {
    tabListElement.setAttribute('role', 'tablist');
    tabButtons.forEach(button => button.setAttribute('role', 'tab'));
  }
  return { panelInstances, panelsByTab, propertyTabs, drawerTabs, tabButtons, tabListElement };
}

