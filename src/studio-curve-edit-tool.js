import { CURVE_EDIT_POINT_RADIUS_PIXELS, assertCanSetClosed, curveStoreOperations, editableCurveOf, hitTestCurve, isHandleCollapsed, movePoint, moveHandle, nodeSpaceOf, pullHandles, removePoint, spanIndices, splitSpan } from './studio-curve-edit-math.js';
import { rayOnHeightPlane, snapPenPosition, spanSamples } from './studio-pen-curve.js';
import { registerStudioStyle } from './studio-registry.js';
import { snapIsActive } from './studio-snapping.js';

// The curve editor: with a curve part selected, its points and their two handles show in the viewport. Drag a point or a handle,
// click the curve to add a point, Delete removes the selected point. Each finished drag, insert or delete is one undo step. The
// geometry rules live in `src/studio-curve-edit-math.js`. Pointer and key listeners exist only while the editor is open.

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const DRAG_LEAST_PIXELS = 4;
// A rebuild costing c ms is followed by a rest of 3c ms, so the part is rebuilt at most a quarter of the time; a rebuild slower
// than the give-up limit stops the live view for that drag and the old shape is drawn faint beside the new one instead.
const LIVE_REBUILD_REST_FACTOR = 3;
const LIVE_REBUILD_GIVE_UP_MS = 250;

registerStudioStyle(`
.crucible-studio-curve-edit-marks {
  position: absolute;
  inset: 0;
  z-index: 3;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-curve-edit-marks[hidden] { display: none; }
.crucible-studio-curve-edit-marks polyline { fill: none; stroke: var(--studio-accent); stroke-width: 2; stroke-linejoin: round; }
.crucible-studio-curve-edit-marks polyline[data-faint] { stroke-dasharray: 6 5; opacity: 0.4; }
.crucible-studio-curve-edit-marks line { stroke: var(--studio-trace); stroke-width: 1.5; }
.crucible-studio-curve-edit-marks line[data-under] { stroke: var(--studio-trace-edge); stroke-width: 3.5; }
.crucible-studio-curve-edit-marks circle { fill: var(--studio-accent); stroke: var(--studio-trace-edge); stroke-width: 2; }
.crucible-studio-curve-edit-marks circle[data-handle] { fill: none; stroke: var(--studio-trace); stroke-width: 2; }
.crucible-studio-curve-edit-marks circle[data-handle-under] { fill: none; stroke: var(--studio-trace-edge); stroke-width: 5; }
.crucible-studio-curve-edit-marks circle[data-selected] { fill: var(--studio-trace); stroke: var(--studio-trace-edge); }
.crucible-studio-curve-edit-marks circle[data-ring] { fill: none; stroke: var(--studio-accent); stroke-width: 3; }
.crucible-studio[data-curve-edit="on"] .crucible-studio-gizmo [data-gizmo-axis] { display: none; }
.crucible-studio-curve-edit-bar {
  position: absolute;
  inset-block-end: 76px;
  inset-inline-start: 50%;
  transform: translateX(-50%);
  z-index: 4;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  color: var(--studio-text);
}
.crucible-studio-curve-edit-bar[hidden] { display: none; }
.crucible-studio-curve-edit-bar span { white-space: nowrap; }
.crucible-studio[data-curve-edit="on"] .crucible-studio-viewport canvas { cursor: crosshair; }
`);

export const CURVE_EDIT_HINT = 'Drag a point or handle. Click the curve to add a point. Alt breaks a handle.';

/** Builds the editor's marks and bar. `onLeave()` runs after the editor closes by itself (Done, Esc or a changed selection). */
export function createCurveEditor({ controller, documentReference, createElement, root, viewportElement, localCoordinates, announce, onLeave = () => {} }) {
  const view = documentReference.defaultView;
  const marks = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  marks.setAttribute('class', 'crucible-studio-curve-edit-marks');
  marks.setAttribute('aria-hidden', 'true');
  marks.toggleAttribute('hidden', true);
  viewportElement.append(marks);
  const hint = createElement(documentReference, 'span', { textContent: CURVE_EDIT_HINT, attributes: { role: 'status' } });
  const closedButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Closed', attributes: { 'aria-label': 'Close or open the curve', 'aria-pressed': 'false' } });
  const deleteButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Delete point', attributes: { 'aria-label': 'Delete the selected point' } });
  const doneButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Done', attributes: { 'aria-label': 'Leave curve editing and keep the edits' } });
  const bar = createElement(documentReference, 'div', { className: 'crucible-studio-island crucible-studio-curve-edit-bar', attributes: { hidden: '' } }, hint, closedButton, deleteButton, doneButton);
  viewportElement.append(bar);

  let editing = false;
  let nodeId = null;
  let selectedIndex = null;
  let drag = null;
  let frameId = 0;
  const removers = [];

  const currentCurve = () => editableCurveOf(controller.exportRecipe(), nodeId);

  function projectorFor(node) {
    const space = nodeSpaceOf(node);
    const project = controller.worldPointProjector();
    return { space, project: point => project(space.toWorld(point)) };
  }

  function rawPointOnPlane(event, height) {
    const { x, y } = localCoordinates(event);
    return rayOnHeightPlane(controller.screenRay(x, y), height);
  }

  // The grab offset keeps the point under the pointer where it was grabbed instead of jumping its centre to the pointer.
  function worldPointOnPlane(event, height, offset = [0, 0, 0]) {
    const raw = rawPointOnPlane(event, height);
    if (!raw) return null;
    const { snapEnabled, moveSnapStep } = controller.interactionSettings;
    const shifted = raw.map((value, axis) => value - offset[axis]);
    return snapPenPosition(shifted, { active: snapIsActive(snapEnabled, event.ctrlKey || event.metaKey), step: moveSnapStep });
  }

  function commit(label, points, closed) {
    try {
      const operations = curveStoreOperations(controller.exportRecipe(), nodeId, { points, closed });
      controller.changeAsStep(label, () => controller.applyImportOperations(operations, { detail: { kind: 'topology' } }));
      return true;
    } catch (error) {
      announce(error.message);
      return false;
    }
  }

  function shapeOf(tagName, attributes) {
    const shape = documentReference.createElementNS(SVG_NAMESPACE, tagName);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, String(value));
    return shape;
  }

  function draw() {
    frameId = 0;
    if (!editing) return;
    if (controller.selectedNodeId !== nodeId) {
      leave();
      onLeave();
      return;
    }
    let curve;
    let projection;
    try {
      curve = currentCurve();
      projection = projectorFor(curve.node);
    } catch (error) {
      announce(error.message);
      leave();
      onLeave();
      return;
    }
    showDraftInScene(curve);
    const points = drag?.draft ?? curve.points;
    if (selectedIndex !== null && selectedIndex >= points.length) selectedIndex = null;
    const pixelText = point => {
      const pixel = projection.project(point);
      return `${Math.round(pixel.x)},${Math.round(pixel.y)}`;
    };
    const shapes = [];
    if (drag?.draft && !drag.live) {
      for (const [fromIndex, toIndex] of spanIndices(drag.base.length, curve.closed)) {
        shapes.push(shapeOf('polyline', { points: spanSamples(drag.base[fromIndex], drag.base[toIndex]).map(pixelText).join(' '), 'data-faint': '' }));
      }
    }
    for (const [fromIndex, toIndex] of spanIndices(points.length, curve.closed)) {
      shapes.push(shapeOf('polyline', { points: spanSamples(points[fromIndex], points[toIndex]).map(pixelText).join(' ') }));
    }
    points.forEach((point, index) => {
      const anchor = projection.project(point.position);
      for (const name of ['handleIn', 'handleOut']) {
        if (isHandleCollapsed(point, name)) continue;
        const end = projection.project(point[name]);
        const lineEnds = { x1: Math.round(anchor.x), y1: Math.round(anchor.y), x2: Math.round(end.x), y2: Math.round(end.y) };
        shapes.push(shapeOf('line', { ...lineEnds, 'data-under': '' }), shapeOf('line', lineEnds));
        const handleCentre = { cx: Math.round(end.x), cy: Math.round(end.y) };
        shapes.push(shapeOf('circle', { ...handleCentre, r: 5, 'data-handle-under': '' }), shapeOf('circle', { ...handleCentre, r: 5, 'data-handle': '' }));
      }
      const pointCentre = { cx: Math.round(anchor.x), cy: Math.round(anchor.y) };
      if (index === selectedIndex) shapes.push(shapeOf('circle', { ...pointCentre, r: 10, 'data-ring': '' }));
      shapes.push(shapeOf('circle', { ...pointCentre, r: 5.5, ...(index === selectedIndex ? { 'data-selected': '' } : {}) }));
    });
    marks.replaceChildren(...shapes);
    closedButton.setAttribute('aria-pressed', curve.closed ? 'true' : 'false');
    deleteButton.disabled = selectedIndex === null;
    scheduleDraw();
  }

  // The marks follow the camera, so they are redrawn each frame while the editor is open.
  function scheduleDraw() {
    if (frameId || !editing || !view?.requestAnimationFrame) return;
    frameId = view.requestAnimationFrame(draw);
  }

  function redraw() {
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    draw();
  }

  function draftFor(event) {
    const { node } = currentCurve();
    const space = nodeSpaceOf(node);
    const world = worldPointOnPlane(event, drag.height, drag.offset);
    if (!world) return drag.draft;
    const local = space.toLocal(world);
    const breakAlignment = event.altKey === true;
    if (drag.kind === 'point') return movePoint(drag.base, drag.index, local);
    if (drag.kind === 'pull') return pullHandles(drag.base, drag.index, local);
    return moveHandle(drag.base, drag.index, drag.kind, local, { breakAlignment });
  }

  function startDrag(event, hit, curve) {
    const { x, y } = localCoordinates(event);
    const space = nodeSpaceOf(curve.node);
    const anchor = hit.kind === 'point' ? curve.points[hit.index].position : curve.points[hit.index][hit.kind];
    const kind = hit.kind === 'point' && event.altKey ? 'pull' : hit.kind;
    const anchorWorld = space.toWorld(anchor);
    const grabbed = kind === 'pull' ? null : rawPointOnPlane(event, anchorWorld[1]);
    const offset = grabbed ? grabbed.map((value, axis) => value - anchorWorld[axis]) : [0, 0, 0];
    drag = { kind, index: hit.index, pointerId: event.pointerId, pixel: { x, y }, moved: false, base: curve.points, baseRecipe: controller.exportRecipe(), draft: null, height: anchorWorld[1], offset, live: true, shown: null, restUntil: 0 };
  }

  // The part follows the drag as a trial (no history step), at most once a frame, unless a rebuild is too slow for that.
  function showDraftInScene(curve) {
    if (!drag?.draft || !drag.live || drag.shown === drag.draft) return;
    const started = performance.now();
    if (started < drag.restUntil) {
      scheduleDraw();
      return;
    }
    drag.shown = drag.draft;
    try {
      const operations = curveStoreOperations(drag.baseRecipe, nodeId, { points: drag.draft, closed: curve.closed });
      controller.tryChange(() => controller.applyImportOperations(operations, { detail: { kind: 'topology' } }));
    } catch {
      drag.live = false;
      controller.endTrial();
      return;
    }
    const cost = performance.now() - started;
    drag.restUntil = started + cost * (1 + LIVE_REBUILD_REST_FACTOR);
    if (cost > LIVE_REBUILD_GIVE_UP_MS) {
      drag.live = false;
      controller.endTrial();
    }
  }

  function insertAt(spanNumber, t) {
    const curve = currentCurve();
    try {
      const split = splitSpan(curve.points, curve.closed, spanNumber, t);
      if (commit('Add a curve point', split.points, curve.closed)) selectedIndex = split.index;
    } catch (error) {
      announce(error.message);
    }
  }

  function deleteSelected() {
    if (selectedIndex === null) {
      announce('Click a point to select it, then delete it.');
      return;
    }
    const curve = currentCurve();
    try {
      const points = removePoint(curve.points, curve.closed, selectedIndex);
      if (commit('Delete a curve point', points, curve.closed)) selectedIndex = null;
    } catch (error) {
      announce(error.message);
    }
    redraw();
  }

  function toggleClosed() {
    const curve = currentCurve();
    try {
      assertCanSetClosed(curve.points.length, !curve.closed);
    } catch (error) {
      announce(error.message);
      return;
    }
    commit(curve.closed ? 'Open the curve' : 'Close the curve', curve.points, !curve.closed);
    redraw();
  }

  function onPointerDown(event) {
    if (!editing || event.button !== 0 || bar.contains(event.target)) return;
    if (event.target?.closest?.('button, input, select, [role="menu"], [popover]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    let curve;
    let projection;
    try {
      curve = currentCurve();
      projection = projectorFor(curve.node);
    } catch (error) {
      announce(error.message);
      return;
    }
    const { x, y } = localCoordinates(event);
    const hit = hitTestCurve({ points: curve.points, closed: curve.closed }, { x, y }, point => projection.project(point));
    if (!hit) {
      selectedIndex = null;
    } else if (hit.kind === 'span') {
      drag = { kind: 'span', index: hit.index, t: hit.t, pointerId: event.pointerId, pixel: { x, y }, moved: false, draft: null };
    } else {
      selectedIndex = hit.index;
      startDrag(event, hit, curve);
    }
    if (drag) {
      try { viewportElement.setPointerCapture?.(event.pointerId); } catch { /* a synthetic pointer cannot be captured */ }
    }
    redraw();
  }

  function onPointerMove(event) {
    if (!editing || !drag || event.pointerId !== drag.pointerId) return;
    const { x, y } = localCoordinates(event);
    if (!drag.moved && Math.hypot(x - drag.pixel.x, y - drag.pixel.y) <= DRAG_LEAST_PIXELS) return;
    drag.moved = true;
    if (drag.kind === 'span') return;
    drag.draft = draftFor(event);
    redraw();
  }

  function onPointerUp(event) {
    if (!editing) return;
    event.stopImmediatePropagation();
    if (!drag || event.pointerId !== drag.pointerId) return;
    const finished = drag;
    drag = null;
    controller.endTrial();
    const { x, y } = localCoordinates(event);
    const travelled = Math.hypot(x - finished.pixel.x, y - finished.pixel.y);
    if (finished.kind === 'span') {
      if (!finished.moved) insertAt(finished.index, finished.t);
    } else if (finished.draft && travelled > CURVE_EDIT_POINT_RADIUS_PIXELS) {
      const curve = currentCurve();
      const label = finished.kind === 'point' ? 'Move a curve point' : 'Move a curve handle';
      commit(label, finished.draft, curve.closed);
    }
    redraw();
  }

  function cancelDrag() {
    drag = null;
    controller.endTrial();
    redraw();
  }

  function swallowClick(event) {
    if (!editing || bar.contains(event.target) || event.target?.closest?.('button, input, select, [role="menu"], [popover]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onKeyDown(event) {
    if (!editing || event.target?.closest?.('input, select, textarea, dialog')) return;
    if (event.key === 'Escape') {
      if (drag) cancelDrag();
      else {
        leave();
        onLeave();
      }
    } else if (event.key === 'Delete' || event.key === 'Backspace') deleteSelected();
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function listenOnViewport(type, handler) {
    viewportElement.addEventListener(type, handler, true);
    removers.push(() => viewportElement.removeEventListener(type, handler, true));
  }

  function enter() {
    const selected = controller.selectedNodeId;
    try {
      const curve = editableCurveOf(controller.exportRecipe(), selected);
      nodeSpaceOf(curve.node);
    } catch (error) {
      announce(error.message);
      return false;
    }
    editing = true;
    nodeId = selected;
    selectedIndex = null;
    drag = null;
    root.dataset.curveEdit = 'on';
    marks.toggleAttribute('hidden', false);
    bar.toggleAttribute('hidden', false);
    listenOnViewport('pointerdown', onPointerDown);
    listenOnViewport('pointermove', onPointerMove);
    listenOnViewport('pointerup', onPointerUp);
    listenOnViewport('pointercancel', cancelDrag);
    listenOnViewport('click', swallowClick);
    documentReference.addEventListener('keydown', onKeyDown, true);
    redraw();
    return true;
  }

  function leave() {
    if (drag) controller.endTrial();
    editing = false;
    drag = null;
    nodeId = null;
    selectedIndex = null;
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    removers.splice(0).forEach(remove => remove());
    documentReference.removeEventListener('keydown', onKeyDown, true);
    marks.replaceChildren();
    marks.toggleAttribute('hidden', true);
    bar.toggleAttribute('hidden', true);
    root.dataset.curveEdit = 'off';
  }

  closedButton.addEventListener('click', () => { if (editing) toggleClosed(); });
  deleteButton.addEventListener('click', () => { if (editing) deleteSelected(); });
  doneButton.addEventListener('click', () => {
    leave();
    onLeave();
  });
  root.dataset.curveEdit = 'off';

  function dispose() {
    leave();
    marks.remove();
    bar.remove();
  }
  return { isEditing: () => editing, enter, leave, dispose };
}
