// Studio's Clip region (#3873): a View menu toggle and its key. Turning it on lets the next drag in the viewport draw a box, and the view then
// shows only what is inside it. Turning it off clears the box. It is view state (studio-clip-region-state.js): the scene, the history,
// saved files, renders and exports are untouched, and the bar of the local view (studio-local-view.js) says while it is on.
import { CLIP_REGION_LABEL, clipPlanesForDrag, createClipRegion, isClipDrag } from './studio-clip-region-state.js';
import { refreshViewStateBar, setClipClearHandler } from './studio-local-view.js';
import { nodeIsOutsideLocalView, unionOfBounds } from './studio-local-view-state.js';
import { registerStudioInstanceHook, registerStudioMenuEntry } from './studio-registry.js';

const BOX_CLASS = 'crucible-studio-clip-drag';
const BOX_STYLE = 'position:absolute;pointer-events:none;box-sizing:border-box;z-index:5;border:1px solid var(--studio-accent);background:color-mix(in srgb, var(--studio-accent) 14%, transparent);';
const dragsByRoot = new WeakMap();

function visibleBoundsCorners(controller) {
  const ids = controller.exportRecipe().nodes
    .filter(node => node.visible !== false && !nodeIsOutsideLocalView(controller.viewState.localView, node.id))
    .map(node => node.id);
  const bounds = unionOfBounds(ids.map(id => controller.nodeBounds(id)));
  if (!bounds) return [];
  const corners = [];
  for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]]) corners.push([x, y, z]);
  return corners;
}

function regionForRectangle(controller, rectangle) {
  const { left, right, top, bottom } = rectangle;
  const rays = [[left, top], [right, top], [right, bottom], [left, bottom]].map(([x, y]) => controller.screenRay(x, y));
  return createClipRegion(clipPlanesForDrag(rays, visibleBoundsCorners(controller)));
}

/** Drops the box and the waiting for a drag, without announcing. */
export function resetClipRegion(context) {
  const { viewState } = context.controller;
  dragsByRoot.get(context.root)?.stop();
  if (!viewState.clipRegion && !viewState.clipArmed) return;
  viewState.clipRegion = null;
  viewState.clipArmed = false;
  refreshViewStateBar(context);
  context.requestFrame?.();
}

function armClipRegion(context) {
  const { controller, root } = context;
  const viewport = root.querySelector('.crucible-studio-viewport');
  if (!viewport) return;
  const documentReference = root.ownerDocument;
  let box = null;
  let start = null;
  const local = event => {
    const rectangle = viewport.getBoundingClientRect();
    return { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top };
  };
  const rectangleOf = point => ({ left: Math.min(start.x, point.x), right: Math.max(start.x, point.x), top: Math.min(start.y, point.y), bottom: Math.max(start.y, point.y) });
  const onDown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    start = local(event);
    viewport.setPointerCapture?.(event.pointerId);
    box = documentReference.createElement('div');
    box.className = BOX_CLASS;
    box.style.cssText = BOX_STYLE;
    viewport.append(box);
  };
  const onMove = event => {
    if (!start) return;
    event.stopPropagation();
    const { left, right, top, bottom } = rectangleOf(local(event));
    Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  };
  const onUp = event => {
    if (!start) return;
    event.stopPropagation();
    const end = local(event);
    const dragged = isClipDrag(start.x, start.y, end.x, end.y);
    const rectangle = rectangleOf(end);
    stop();
    if (!dragged) {
      context.announceError('Drag a box at least a few pixels wide and tall to clip the view.');
      controller.viewState.clipArmed = false;
      refreshViewStateBar(context);
      return;
    }
    controller.viewState.clipRegion = regionForRectangle(controller, rectangle);
    controller.viewState.clipArmed = false;
    refreshViewStateBar(context);
    context.requestFrame?.();
    context.announce(`${CLIP_REGION_LABEL}. Press the same key to clear it`, undefined, 'info', { quiet: true });
  };
  const onKey = event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    clearClipRegion(context);
  };
  function stop() {
    viewport.removeEventListener('pointerdown', onDown, true);
    viewport.removeEventListener('pointermove', onMove, true);
    viewport.removeEventListener('pointerup', onUp, true);
    documentReference.removeEventListener('keydown', onKey, true);
    box?.remove();
    box = null;
    start = null;
    viewport.style.cursor = '';
    dragsByRoot.delete(root);
  }
  dragsByRoot.get(root)?.stop();
  viewport.addEventListener('pointerdown', onDown, true);
  viewport.addEventListener('pointermove', onMove, true);
  viewport.addEventListener('pointerup', onUp, true);
  documentReference.addEventListener('keydown', onKey, true);
  viewport.style.cursor = 'crosshair';
  dragsByRoot.set(root, { stop });
  controller.viewState.clipArmed = true;
  refreshViewStateBar(context);
  context.announce('Drag a box over the part of the scene to keep. Esc cancels', undefined, 'info', { quiet: true });
}

export function clearClipRegion(context) {
  const { viewState } = context.controller;
  if (!viewState.clipRegion && !viewState.clipArmed) return;
  resetClipRegion(context);
  context.announce('Cleared the clip region', undefined, 'info', { quiet: true });
}

setClipClearHandler(context => clearClipRegion(context));

export function toggleClipRegion(context) {
  const { viewState } = context.controller;
  if (viewState.clipRegion || viewState.clipArmed) clearClipRegion(context);
  else armClipRegion(context);
}

registerStudioMenuEntry({ menu: 'view', kind: 'toggle', label: 'Clip region', actionId: 'view.clipRegion', icon: 'eye', order: 245, lockInShot: true, isOn: context => Boolean(context.controller.viewState.clipRegion || context.controller.viewState.clipArmed), onChoose: toggleClipRegion });

registerStudioInstanceHook(context => ({
  keyHandlers: {
    'view.clipRegion': event => {
      event.preventDefault();
      toggleClipRegion(context);
    },
  },
  onChange: detail => {
    if (detail.kind === 'load') resetClipRegion(context);
  },
  dispose: () => {
    dragsByRoot.get(context.root)?.stop();
    Object.assign(context.controller.viewState, { clipRegion: null, clipArmed: false });
  },
}));
