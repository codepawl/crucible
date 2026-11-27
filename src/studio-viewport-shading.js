import { SHADING_MODES, createViewportShading, workspaceShadingIsLocked } from './studio-workspace-viewport.js';

/**
 * The shading switcher of the viewport: one icon button per mode, the open mode filled. It only reports a pick through
 * `onPick(modeId)`; the mode itself lives in createViewportShading. `sync(mode, workspaceId)` shows the open mode and
 * hides the switcher where the workspace keeps the full look.
 */
export function createShadingSwitcher({ documentReference, createElement, createIconButton, onPick }) {
  const buttons = SHADING_MODES.map(mode => {
    const button = createIconButton(documentReference, mode.icon, mode.label, { attributes: { 'aria-pressed': 'false' }, dataset: { shading: mode.id } });
    button.addEventListener('click', () => onPick(mode.id));
    return button;
  });
  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-shading crucible-studio-island', attributes: { role: 'group', 'aria-label': 'Viewport shading' } },
    ...buttons,
  );

  let shown = '';
  function sync(mode, workspaceId) {
    const key = `${mode}|${workspaceId}`;
    if (key === shown) {
      return;
    }
    shown = key;
    element.hidden = workspaceShadingIsLocked(workspaceId);
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.shading === mode));
    }
  }

  return { element, buttons, sync };
}

/**
 * The shading of one Studio window: the state, the switcher and the sync between them. `workspace()` names the open
 * workspace; `announce` tells a screen reader which mode a pick chose. Each frame asks `currentMode()`, which also keeps
 * the switcher in step with the workspace tab.
 */
export function createViewportShadingControls({ documentReference, createElement, createIconButton, requestFrame, announce, workspace }) {
  const shading = createViewportShading({ requestFrame });
  const switcher = createShadingSwitcher({
    documentReference,
    createElement,
    createIconButton,
    onPick: modeId => {
      shading.select(workspace(), modeId);
      announce(`${SHADING_MODES.find(mode => mode.id === modeId).label} view`);
    },
  });
  function currentMode() {
    const mode = shading.modeFor(workspace());
    switcher.sync(mode, workspace());
    return mode;
  }
  return { element: switcher.element, currentMode, drawFrame: shading.drawFrame };
}
