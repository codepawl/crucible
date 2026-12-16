import { attachBarPopover } from './studio-bar-popover.js';
import { registerStudioStyle } from './studio-registry.js';

export const STUDIO_VIEWPORT_MODES = Object.freeze([
  Object.freeze({ id: 'object', label: 'Object', icon: 'node' }),
  Object.freeze({ id: 'edit', label: 'Edit', icon: 'meshFace' }),
  Object.freeze({ id: 'sculpt', label: 'Sculpt', icon: 'edit' }),
  Object.freeze({ id: 'paint', label: 'Paint', icon: 'material' }),
  Object.freeze({ id: 'draw', label: 'Draw', icon: 'note' }),
]);

registerStudioStyle(`
.crucible-studio .crucible-studio-transform-bar button[data-transform-bar="mode"] {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  inline-size: auto;
  padding-inline: var(--studio-space-4);
}
.crucible-studio-mode-label {
  color: var(--studio-text);
  font-size: 12px;
  font-weight: 500;
}
`);

/**
 * Adds a Blender-style Viewport Mode Switcher (`Object`, `Edit`, `Sculpt`, `Paint`, `Draw`) as the first group of the
 * transform bar. Mode changes invoke `onChooseMode(modeId)` and `sync()` reflects the active state cleanly.
 */
export function createModeSwitcherGroup({ createElement, createIconButton, createIcon, getCurrentMode, onChooseMode }) {
  return ({ documentReference, bar }) => {
    const label = createElement(documentReference, 'span', { className: 'crucible-studio-mode-label', textContent: 'Object' });
    const chevron = createIcon('expand');
    const button = createIconButton(documentReference, 'node', 'Viewport mode', {
      dataset: { transformBar: 'mode' },
      attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    });
    button.append(label, chevron);

    const panel = documentReference.createElement('div');
    panel.className = 'crucible-studio-bar-popover crucible-studio-island';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', 'Viewport mode');
    const popover = attachBarPopover({ documentReference, bar, button, panel, opens: 'below' });

    const choices = STUDIO_VIEWPORT_MODES.map(mode => {
      const choice = documentReference.createElement('button');
      choice.type = 'button';
      choice.className = 'crucible-studio-bar-choice';
      choice.dataset.modeChoice = mode.id;
      choice.setAttribute('role', 'menuitemradio');
      choice.setAttribute('aria-pressed', 'false');
      choice.setAttribute('aria-checked', 'false');
      const text = documentReference.createElement('span');
      text.textContent = mode.label;
      choice.append(createIcon(mode.icon), text);
      choice.addEventListener('click', () => {
        popover.setOpen(false);
        void onChooseMode(mode.id);
      });
      panel.append(choice);
      return { mode, choice };
    });

    let shownMode = null;
    function sync() {
      const current = getCurrentMode?.() ?? 'object';
      if (current === shownMode) return;
      shownMode = current;
      const spec = STUDIO_VIEWPORT_MODES.find(item => item.id === current) ?? STUDIO_VIEWPORT_MODES[0];
      label.textContent = spec.label;
      const replacement = createIcon(spec.icon);
      if (replacement) button.replaceChildren(replacement, label, chevron);
      button.setAttribute('aria-label', `Viewport mode: ${spec.label}`);
      button.title = `Viewport mode (${spec.label})`;
      for (const { mode, choice } of choices) {
        const active = mode.id === current;
        choice.setAttribute('aria-pressed', String(active));
        choice.setAttribute('aria-checked', String(active));
      }
    }

    return { elements: [button, panel], sync, dispose: () => popover.dispose() };
  };
}

/** Coordinates Viewport Mode Switcher transitions across Object, Edit, Sculpt, Paint, and Grease Pencil modes. */
export function createStudioModeActions({ getSculptActive, getMeshEditActive, getDrawerTab, getInspectorTab = () => null, enterMeshEdit, leaveMeshEdit, enterSculptMode, leaveSculptMode, selectInspectorTab, collapseDrawer, syncUi }) {
  return {
    getCurrentMode() {
      if (getSculptActive()) return 'sculpt';
      if (getMeshEditActive()) return 'edit';
      const drawerTab = getDrawerTab();
      if (drawerTab === 'greasePencil') return 'draw';
      if (getInspectorTab() === 'paint' || drawerTab === 'paint') return 'paint';
      return 'object';
    },
    async onChooseMode(modeId) {
      if (modeId !== 'sculpt' && getSculptActive()) leaveSculptMode();
      if (modeId !== 'edit' && getMeshEditActive()) leaveMeshEdit();
      if (modeId === 'object') {
        collapseDrawer();
        if (getInspectorTab() === 'paint') selectInspectorTab('node');
      } else if (modeId === 'edit') await enterMeshEdit();
      else if (modeId === 'sculpt') await enterSculptMode();
      else if (modeId === 'paint') {
        collapseDrawer();
        selectInspectorTab('paint');
      } else if (modeId === 'draw') {
        if (getInspectorTab() === 'paint') selectInspectorTab('node');
        selectInspectorTab('greasePencil');
      }
      syncUi();
    },
  };
}
