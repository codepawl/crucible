// Studio's Local view (#3873): a View menu toggle, its key and one bar that says what is on and takes it off.
// It is view state held in studio-local-view-state.js. They are not in the recipe, the history or the dirty flag.
import { addToLocalView, enterLocalView, exitLocalView, framePoseForBounds, localViewLabel, setViewStateOfPage, unionOfBounds, viewPoseOf, viewStateOfPage } from './studio-local-view-state.js';
import { registerStudioInstanceHook, registerStudioMenuEntry, registerStudioStyle } from './studio-registry.js';

const BAR_CLASS = 'crucible-studio-view-state';
const barsByRoot = new WeakMap();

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
.${BAR_CLASS}-exit {
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: transparent;
  color: var(--studio-text);
  font: inherit;
  padding: var(--studio-space-4) var(--studio-space-8);
  cursor: pointer;
}
.${BAR_CLASS}-exit:hover,
.${BAR_CLASS}-exit:focus-visible {
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
`);

function createGroup(documentReference, name, exitLabel, onExit) {
  const group = documentReference.createElement('div');
  group.className = `${BAR_CLASS}-group`;
  group.dataset.group = name;
  group.hidden = true;
  const label = documentReference.createElement('span');
  const exit = documentReference.createElement('button');
  exit.type = 'button';
  exit.className = `${BAR_CLASS}-exit`;
  exit.textContent = exitLabel;
  exit.addEventListener('click', onExit);
  group.append(label, exit);
  return { group, label };
}

function barFor(context) {
  if (barsByRoot.has(context.root)) return barsByRoot.get(context.root);
  const documentReference = context.root.ownerDocument;
  const element = documentReference.createElement('div');
  element.className = `${BAR_CLASS} crucible-studio-island`;
  element.setAttribute('role', 'status');
  element.setAttribute('aria-label', 'View state');
  element.hidden = true;
  const local = createGroup(documentReference, 'local', 'Exit local view', () => leaveLocalView(context));
  element.append(local.group);
  context.root.querySelector('.crucible-studio-viewport')?.append(element);
  const bar = { element, local };
  barsByRoot.set(context.root, bar);
  return bar;
}

function showState(context) {
  const { localView } = viewStateOfPage();
  const bar = barFor(context);
  bar.local.group.hidden = !localView;
  if (localView) bar.local.label.textContent = localViewLabel(localView);
  bar.element.hidden = !localView;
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
  setViewStateOfPage({ localView: view });
  const bounds = unionOfBounds(ids.map(id => controller.nodeBounds(id)));
  if (bounds) controller.moveViewportCamera(framePoseForBounds(bounds, camera));
  else redraw(context);
  showState(context);
  context.announce(`${localViewLabel(view)}. Press the same key to leave`, undefined, 'info', { quiet: true });
}

export function leaveLocalView(context) {
  const view = viewStateOfPage().localView;
  if (!view) return;
  const { camera } = exitLocalView(view);
  setViewStateOfPage({ localView: null });
  context.controller.moveViewportCamera(camera);
  showState(context);
  context.announce('Left local view', undefined, 'info', { quiet: true });
}

export function toggleLocalView(context) {
  if (viewStateOfPage().localView) leaveLocalView(context);
  else enterLocalViewCommand(context);
}

registerStudioMenuEntry({ menu: 'view', kind: 'toggle', label: 'Local view', actionId: 'view.localView', icon: 'eye', order: 240, lockInShot: true, isOn: () => Boolean(viewStateOfPage().localView), onChoose: toggleLocalView });

/** Drops the local view without moving the camera, for a scene that was just loaded or a Studio that is closing. */
export function resetLocalView(context) {
  if (!viewStateOfPage().localView) return;
  setViewStateOfPage({ localView: null });
  showState(context);
  redraw(context);
}

// A part picked in the Scene list that the view hides joins the view, so what is selected is always what is shown.
function joinSelectedParts(context) {
  const view = viewStateOfPage().localView;
  if (!view) return;
  const next = addToLocalView(view, context.controller.exportRecipe().nodes, selectedIds(context.controller));
  if (next === view) return;
  setViewStateOfPage({ localView: next });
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
