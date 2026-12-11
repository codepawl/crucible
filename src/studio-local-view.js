// Studio's Local view (#3873): a View menu toggle, its key and one bar that says what is on and takes it off.
// It is view state held in studio-local-view-state.js. They are not in the recipe, the history or the dirty flag.
import { CLIP_REGION_LABEL } from './studio-clip-region-state.js';
import { addToLocalView, enterLocalView, exitLocalView, framePoseForBounds, localViewLabel, unionOfBounds, viewPoseOf } from './studio-local-view-state.js';
import { registerStudioInstanceHook, registerStudioMenuEntry, registerStudioStyle } from './studio-registry.js';

const BAR_CLASS = 'crucible-studio-view-state';
const barsByRoot = new WeakMap();
let clipClearHandler = null;

/** The clip region module gives the bar's clear button its action; it cannot be imported here without a cycle. */
export function setClipClearHandler(handler) {
  clipClearHandler = handler;
}

registerStudioStyle(`
.${BAR_CLASS} {
  position: absolute;
  inset-inline-start: 50%;
  inset-block-start: 64px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--studio-space-16);
  max-inline-size: calc(100% - 48px);
  padding: var(--studio-space-8) var(--studio-space-12);
  z-index: 6;
}
.${BAR_CLASS}[hidden] { display: none; }
.${BAR_CLASS}-group {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  color: var(--studio-text);
  font-family: var(--studio-font);
  font-size: 12px;
  line-height: 1.2;
}
.${BAR_CLASS}-group[hidden] { display: none; }
.crucible-studio .${BAR_CLASS}-exit {
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
  color: var(--studio-text);
  font-weight: 500;
}
@media (hover: hover) {
  .crucible-studio .${BAR_CLASS}-exit:hover { background: color-mix(in srgb, var(--studio-text) 18%, transparent); }
}
`);

function createGroup(documentReference, name, exitLabel, actionId, onExit) {
  const group = documentReference.createElement('div');
  group.className = `${BAR_CLASS}-group`;
  group.dataset.group = name;
  group.hidden = true;
  const label = documentReference.createElement('span');
  const exit = documentReference.createElement('button');
  exit.type = 'button';
  exit.className = `${BAR_CLASS}-exit`;
  exit.textContent = exitLabel;
  exit.dataset.actionId = actionId;
  exit.dataset.exitLabel = exitLabel;
  exit.addEventListener('click', onExit);
  group.append(label, exit);
  return { group, label, exit };
}

function barFor(context) {
  if (barsByRoot.has(context.root)) return barsByRoot.get(context.root);
  const documentReference = context.root.ownerDocument;
  const element = documentReference.createElement('div');
  element.className = `${BAR_CLASS} crucible-studio-island`;
  element.setAttribute('role', 'status');
  element.setAttribute('aria-label', 'View state');
  element.hidden = true;
  const local = createGroup(documentReference, 'local', 'Exit local view', 'view.localView', () => leaveLocalView(context));
  const clip = createGroup(documentReference, 'clip', 'Clear clip region', 'view.clipRegion', () => clipClearHandler?.(context));
  element.append(local.group, clip.group);
  context.root.querySelector('.crucible-studio-viewport')?.append(element);
  const bar = { element, local, clip };
  barsByRoot.set(context.root, bar);
  return bar;
}

// The key comes from the keymap, so a person's own binding shows in the tooltip.
function titleExitButtons(context, bar) {
  for (const { exit } of [bar.local, bar.clip]) {
    const key = context.keyLabelOf?.(exit.dataset.actionId) ?? '';
    exit.title = key ? `${exit.dataset.exitLabel} (${key})` : exit.dataset.exitLabel;
  }
}

function showState(context) {
  const { localView, clipRegion, clipArmed } = context.controller.viewState;
  const bar = barFor(context);
  titleExitButtons(context, bar);
  bar.local.group.hidden = !localView;
  if (localView) bar.local.label.textContent = localViewLabel(localView);
  const clipShown = Boolean(clipRegion || clipArmed);
  bar.clip.group.hidden = !clipShown;
  if (clipShown) bar.clip.label.textContent = clipRegion ? CLIP_REGION_LABEL : 'Drag a box in the viewport';
  bar.element.hidden = !localView && !clipShown;
}

/** Redraws the bar after the local view or the clip region changed. */
export function refreshViewStateBar(context) {
  showState(context);
}

function redraw(context) {
  context.requestFrame?.();
}

function selectedIds(controller) {
  return controller.selectedNodeIds.length > 0 ? controller.selectedNodeIds : (controller.selectedNodeId ? [controller.selectedNodeId] : []);
}

export function enterLocalViewCommand(context) {
  const { controller } = context;
  const ids = selectedIds(controller);
  if (ids.length === 0) {
    context.announceError('Select one or more parts, then open Local view.');
    return;
  }
  const camera = controller.viewCamera;
  const view = enterLocalView(controller.exportRecipe().nodes, ids, viewPoseOf(camera));
  context.controller.viewState.localView = view;
  const bounds = unionOfBounds(ids.map(id => controller.nodeBounds(id)));
  if (bounds) controller.moveViewportCamera(framePoseForBounds(bounds, camera));
  else redraw(context);
  showState(context);
  context.announce(`${localViewLabel(view)}. Press the same key to leave`, undefined, 'info', { quiet: true });
}

export function leaveLocalView(context) {
  const view = context.controller.viewState.localView;
  if (!view) return;
  const { camera } = exitLocalView(view);
  context.controller.viewState.localView = null;
  context.controller.moveViewportCamera(camera);
  showState(context);
  context.announce('Left local view', undefined, 'info', { quiet: true });
}

export function toggleLocalView(context) {
  if (context.controller.viewState.localView) leaveLocalView(context);
  else enterLocalViewCommand(context);
}

registerStudioMenuEntry({ menu: 'view', kind: 'toggle', label: 'Local view', actionId: 'view.localView', icon: 'eye', order: 240, lockInShot: true, isOn: context => Boolean(context.controller.viewState.localView), onChoose: toggleLocalView });

/** Drops the local view without moving the camera, for a scene that was just loaded or a Studio that is closing. */
export function resetLocalView(context) {
  if (!context.controller.viewState.localView) return;
  context.controller.viewState.localView = null;
  showState(context);
  redraw(context);
}

// A part picked in the Scene list that the view hides joins the view, so what is selected is always what is shown.
function joinSelectedParts(context) {
  const view = context.controller.viewState.localView;
  if (!view) return;
  const next = addToLocalView(view, context.controller.exportRecipe().nodes, selectedIds(context.controller));
  if (next === view) return;
  context.controller.viewState.localView = next;
  showState(context);
  redraw(context);
}

registerStudioInstanceHook(context => ({
  keyHandlers: {
    'view.localView': event => {
      event.preventDefault();
      toggleLocalView(context);
    },
  },
  onChange: detail => {
    if (detail.kind === 'load') resetLocalView(context);
    else if (detail.kind === 'selection') joinSelectedParts(context);
  },
  dispose: () => {
    resetLocalView(context);
    barsByRoot.get(context.root)?.element.remove();
    barsByRoot.delete(context.root);
  },
}));
