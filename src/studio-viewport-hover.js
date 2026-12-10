import { registerStudioStyle } from './studio-registry.js';

registerStudioStyle(`
.crucible-studio-silhouette-colour[data-layer="hover"] {
  flood-color: color-mix(in srgb, var(--studio-text) 62%, var(--studio-accent) 38%);
  flood-opacity: 0.45;
}
.crucible-studio-hover-outline {
  fill: none;
  stroke: color-mix(in srgb, var(--studio-text) 62%, var(--studio-accent) 38%);
  stroke-opacity: 0.48;
  stroke-width: 1.25;
  stroke-linejoin: round;
  pointer-events: none;
}
`);

/** Draws a subtle hover outline for `hoveredNodeId` unless it is already in the active selection. */
export function appendHoverOutline(documentReference, gizmoSvg, controller, hoveredNodeId, createSvgElement, appendSilhouette) {
  if (!hoveredNodeId || controller.selectedNodeIds.includes(hoveredNodeId)) return;
  const triangles = controller.nodeSilhouette?.(hoveredNodeId);
  if (triangles?.length) {
    appendSilhouette(documentReference, gizmoSvg, triangles, 'hover');
    return;
  }
  const hull = controller.nodeOutline?.(hoveredNodeId);
  if (!hull) return;
  gizmoSvg.append(createSvgElement(documentReference, 'polygon', {
    class: 'crucible-studio-hover-outline',
    points: hull.map(point => `${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(' '),
  }));
}

/** Tracks the unselected viewport object under the pointer and requests an overlay redraw when it changes. */
export function createViewportHover({ controller, viewportElement, localCoordinates, canHover, onChange = () => {} }) {
  const view = viewportElement.ownerDocument?.defaultView ?? globalThis;
  let hoveredNodeId = null;
  let pendingCoords = null;
  let rafId = 0;
  let disposed = false;

  const setHovered = nextId => {
    if (nextId === hoveredNodeId) return;
    hoveredNodeId = nextId;
    onChange(hoveredNodeId);
  };
  const cancelScheduled = () => {
    if (!rafId) return;
    view.cancelAnimationFrame?.(rafId);
    rafId = 0;
  };
  const clear = () => {
    pendingCoords = null;
    cancelScheduled();
    setHovered(null);
  };
  const sampleHover = () => {
    rafId = 0;
    if (disposed || !pendingCoords) return;
    const hit = controller.surfaceHitsAt([[pendingCoords.x, pendingCoords.y]], { pickable: true })[0];
    const nextId = hit && !controller.selectedNodeIds.includes(hit.id) ? hit.id : null;
    setHovered(nextId);
  };
  const onPointerMove = event => {
    if (disposed || !canHover(event)) {
      clear();
      return;
    }
    pendingCoords = localCoordinates(event);
    if (typeof view.requestAnimationFrame === 'function') {
      if (!rafId) rafId = view.requestAnimationFrame(sampleHover);
      return;
    }
    sampleHover();
  };
  const onPointerLeave = () => clear();
  const onPointerDown = () => clear();

  viewportElement.addEventListener('pointermove', onPointerMove);
  viewportElement.addEventListener('pointerleave', onPointerLeave);
  viewportElement.addEventListener('pointerdown', onPointerDown);

  return {
    get hoveredNodeId() { return hoveredNodeId; },
    clear,
    dispose() {
      disposed = true;
      cancelScheduled();
      viewportElement.removeEventListener('pointermove', onPointerMove);
      viewportElement.removeEventListener('pointerleave', onPointerLeave);
      viewportElement.removeEventListener('pointerdown', onPointerDown);
    },
  };
}
