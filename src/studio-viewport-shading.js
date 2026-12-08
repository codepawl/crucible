import { browserStorage, makeBarMovable } from './studio-movable-bar.js';
import { createShadingChooser, STUDIO_RENDER_PASSES } from './studio-shading-chooser.js';
import { SHADING_MODES, createViewportShading, workspaceShadingIsLocked } from './studio-workspace-viewport.js';

const VALID_RENDER_PASS_IDS = new Set(STUDIO_RENDER_PASSES.map(pass => pass.id).filter(Boolean));

async function defaultLoadRenderPasses() {
  return import('./render-passes.js');
}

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
 * The shading of one Studio window: the state, the switcher, the collapsible Render pass (AOV) selector, and the sync
 * between them. `workspace()` names the open workspace; `announce` tells a screen reader which mode or pass a pick chose.
 * Each frame asks `currentMode()` and optionally `framePassFor(renderer)`, which lazily installs `src/render-passes.js`.
 */
export function createViewportShadingControls({
  documentReference,
  createElement,
  createIconButton,
  requestFrame,
  announce,
  workspace,
  viewportElement,
  onPick = () => {},
  onPickPass = () => {},
  loadRenderPasses = defaultLoadRenderPasses,
}) {
  const shading = createViewportShading({ requestFrame });
  // The mode before the last change, per workspace, so Shift+Z can go back from Wireframe to where the person was.
  const previousModes = new Map();
  // Active diagnostic render pass (AOV) per workspace; null means the normal beauty view.
  const chosenPasses = new Map();
  const renderPassesState = { status: 'idle', installRenderPasses: null };

  function startRenderPassesLoad() {
    renderPassesState.status = 'loading';
    new Promise(resolve => resolve(loadRenderPasses()))
      .then(module => {
        renderPassesState.installRenderPasses = module.installRenderPasses;
        renderPassesState.status = 'ready';
      })
      .catch(() => {
        renderPassesState.status = 'failed';
      })
      .then(requestFrame);
  }

  function validatePassId(passId) {
    if (passId === null || passId === undefined) return null;
    if (!VALID_RENDER_PASS_IDS.has(passId)) {
      throw new RangeError(`Unknown render pass "${String(passId)}". Use null or one of ${[...VALID_RENDER_PASS_IDS].join(', ')}.`);
    }
    return passId;
  }

  function pick(modeId) {
    const before = shading.modeFor(workspace());
    if (before !== modeId) previousModes.set(workspace(), before);
    shading.select(workspace(), modeId);
    onPick(modeId);
    // The switcher shows the pick, so the announcement is for a screen reader only and draws no notice.
    announce(`${SHADING_MODES.find(mode => mode.id === modeId).label} view`, undefined, 'info', { quiet: true });
  }

  function pickPass(passId) {
    const normalized = validatePassId(passId);
    if (workspaceShadingIsLocked(workspace())) return;
    chosenPasses.set(workspace(), normalized);
    onPickPass(normalized);
    requestFrame();
    const label = STUDIO_RENDER_PASSES.find(entry => entry.id === normalized).label;
    announce(normalized ? `${label} pass` : 'Beauty view', undefined, 'info', { quiet: true });
  }

  const switcher = createShadingSwitcher({ documentReference, createElement, createIconButton, onPick: pick });
  const chooser = createShadingChooser({
    documentReference,
    createElement,
    createIconButton,
    modes: SHADING_MODES,
    container: viewportElement,
    onPick: pick,
    onPickPass: pickPass,
  });
  const movable = makeBarMovable({ bar: switcher.element, bounds: viewportElement, key: 'shading', label: 'the shading switcher', documentReference, storage: browserStorage(documentReference) });

  function currentMode() {
    const mode = shading.modeFor(workspace());
    switcher.sync(mode, workspace());
    return mode;
  }

  /** Active diagnostic render pass for the open workspace, or null for the normal beauty image. */
  function currentPass() {
    if (workspaceShadingIsLocked(workspace())) return null;
    return chosenPasses.get(workspace()) ?? null;
  }

  /** Sets the mode the open workspace remembers, without an announcement. A workspace that draws the saved shot keeps Rendered. */
  function setMode(modeId) {
    if (workspaceShadingIsLocked(workspace()) || shading.modeFor(workspace()) === modeId) return;
    shading.select(workspace(), modeId);
  }

  /** Sets the active render pass for the open workspace silently (null returns to Beauty). */
  function setPass(passId) {
    const normalized = validatePassId(passId);
    if (workspaceShadingIsLocked(workspace()) || currentPass() === normalized) return;
    chosenPasses.set(workspace(), normalized);
    requestFrame();
  }

  /** Ensures `src/render-passes.js` is lazily installed on `renderer` and returns `{ pass }` when ready, or `{}`. */
  function framePassFor(renderer) {
    const activePass = currentPass();
    if (!activePass || !renderer) return {};
    if (renderer.passSupport) return { pass: activePass };
    if (renderPassesState.status === 'idle') {
      startRenderPassesLoad();
      return {};
    }
    if (renderPassesState.status === 'loading' || renderPassesState.status === 'failed') {
      return {};
    }
    try {
      renderPassesState.installRenderPasses(renderer);
      return renderer.passSupport ? { pass: activePass } : {};
    } catch {
      renderPassesState.status = 'failed';
      return {};
    }
  }

  /** Shift+Z: Wireframe on, and a second press goes back to the mode before it. */
  function toggleWireframe() {
    if (workspaceShadingIsLocked(workspace())) return;
    const mode = shading.modeFor(workspace());
    pick(mode === 'wireframe' ? previousModes.get(workspace()) ?? 'solid' : 'wireframe');
  }

  /** Z: the pie of modes at the pointer, or at the middle of the viewport when the pointer is elsewhere. */
  function openChooser(pointer) {
    if (workspaceShadingIsLocked(workspace())) return;
    const box = viewportElement.getBoundingClientRect();
    chooser.open(pointer ?? { x: box.width / 2, y: box.height / 2 }, shading.modeFor(workspace()), currentPass());
  }

  return {
    element: switcher.element,
    chooserElement: chooser.element,
    currentMode,
    currentPass,
    setMode,
    setPass,
    selectPass: pickPass,
    framePassFor,
    availablePasses: STUDIO_RENDER_PASSES,
    drawFrame: shading.drawFrame,
    toggleWireframe,
    openChooser,
    handleKey: chooser.handleKey,
    dispose: movable.dispose,
  };
}
