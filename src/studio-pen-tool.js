import { buildPenCurveOperations, isClosingClick, isFinishingClick, isSamePoint, penHint, penPointsOf, penPreview, PEN_MAX_POINTS, rayOnHeightPlane, snapPenPosition } from './studio-pen-curve.js';
import { createCurveEditor } from './studio-curve-edit-tool.js';
import { registerStudioStyle } from './studio-registry.js';
import { snapIsActive } from './studio-snapping.js';

// The Pen tool: a person draws a curve point by point in the viewport. A click makes a corner, a press and drag makes a smooth
// point, and Enter, a double click or a click on the last point finishes. Nothing enters the recipe until it finishes, and then
// it is one undoable step that selects the new curve. The geometry rules live in `src/studio-pen-curve.js`.

const CLICK_LEAST_PIXELS = 4;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

registerStudioStyle(`
.crucible-studio-pen-marks {
  position: absolute;
  inset: 0;
  z-index: 3;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-pen-marks[hidden] { display: none; }
.crucible-studio-pen-marks polyline {
  fill: none;
  stroke: var(--studio-accent);
  stroke-width: 2;
  stroke-linejoin: round;
}
.crucible-studio-pen-marks polyline[data-band] { stroke-dasharray: 8 6; stroke-linecap: round; opacity: 0.6; }
.crucible-studio-pen-marks line { stroke: var(--studio-text); stroke-width: 1.5; opacity: 0.85; }
.crucible-studio-pen-marks circle { fill: var(--studio-accent); stroke: var(--studio-panel); stroke-width: 2; }
.crucible-studio-pen-marks circle[data-handle] { fill: var(--studio-panel); stroke: var(--studio-text); stroke-width: 2; }
.crucible-studio-pen-bar {
  position: absolute;
  inset-block-end: 76px;
  inset-inline-start: 50%;
  transform: translateX(-50%);
  z-index: 4;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  color: var(--studio-text);
}
.crucible-studio-pen-bar[hidden] { display: none; }
.crucible-studio-pen-bar span { white-space: nowrap; }
.crucible-studio[data-pen-tool="on"] .crucible-studio-viewport canvas { cursor: crosshair; }
`);

/**
 * Builds the Pen button, its hint bar and the viewport handling. `controller` is the Studio controller, `localCoordinates(event)`
 * gives viewport pixels, and `onActiveChange(active)` lets the page show the other tools as off.
 */
export function createPenTool({ controller, documentReference, createElement, createIconButton, root, viewportElement, localCoordinates, announce, onActiveChange = () => {} }) {
  const button = createIconButton(documentReference, 'pen', 'Pen', { dataset: { penTool: 'true' }, attributes: { 'aria-pressed': 'false' } });
  const marks = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  marks.setAttribute('class', 'crucible-studio-pen-marks');
  marks.setAttribute('aria-hidden', 'true');
  marks.toggleAttribute('hidden', true);
  viewportElement.append(marks);
  const hint = createElement(documentReference, 'span', { attributes: { role: 'status' } });
  const finishButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Finish', attributes: { 'aria-label': 'Finish the curve' } });
  const cancelButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Cancel', attributes: { 'aria-label': 'Cancel the curve' } });
  const editButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Edit curve', attributes: { 'aria-label': 'Edit the points and handles of the selected curve' } });
  const bar = createElement(documentReference, 'div', { className: 'crucible-studio-island crucible-studio-pen-bar', attributes: { hidden: '' } }, hint, finishButton, cancelButton, editButton);
  viewportElement.append(bar);
  const view = documentReference.defaultView;
  let active = false;
  let gestures = [];
  let pixels = [];
  let press = null;
  let pointerWorld = null;
  let frameId = 0;
  // The editor changes a drawn curve in place. The Pen stays the active tool while it is open, so the other tools stay off.
  const editor = createCurveEditor({ controller, documentReference, createElement, root, viewportElement, localCoordinates, announce, onLeave: () => bar.toggleAttribute('hidden', !active) });

  const removers = [];
  function listenOnViewport(type, handler) {
    viewportElement.addEventListener(type, handler, true);
    removers.push(() => viewportElement.removeEventListener(type, handler, true));
  }
  // A scene that was opened, or a step undone, while drawing makes the points stale, so the draw is dropped.
  const sceneStamp = () => `${controller.history.position}|${controller.history.labels.at(-1) ?? ''}`;
  let drawStamp = '';
  const planeHeight = () => gestures[0]?.position[1] ?? 0;

  // A handle drag stays on the plane through its point, so a smooth point never tilts out of it by chance of what lies behind.
  function worldPointAt(event, height = planeHeight(), { onSurface = true } = {}) {
    const { x, y } = localCoordinates(event);
    const [hit] = onSurface ? controller.surfaceHitsAt([[x, y]]) : [];
    const raw = hit?.point ?? rayOnHeightPlane(controller.screenRay(x, y), height);
    if (!raw) return null;
    const { snapEnabled, moveSnapStep } = controller.interactionSettings;
    return snapPenPosition(raw, { active: snapIsActive(snapEnabled, event.ctrlKey || event.metaKey), step: moveSnapStep });
  }

  function showHint() {
    hint.textContent = penHint(gestures.length, gestures.length >= 3);
    finishButton.disabled = gestures.length < 2;
  }

  function shapeOf(tagName, attributes) {
    const shape = documentReference.createElementNS(SVG_NAMESPACE, tagName);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, String(value));
    return shape;
  }

  const pointsAttribute = (project, worldPoints) => worldPoints.map(point => {
    const pixel = project(point);
    return `${Math.round(pixel.x)},${Math.round(pixel.y)}`;
  }).join(' ');

  function draw() {
    frameId = 0;
    if (!active || (gestures.length === 0 && !press)) return;
    if (sceneStamp() !== drawStamp) {
      reset();
      announce('The scene changed, so the curve was dropped.');
      return;
    }
    const project = controller.worldPointProjector();
    const points = penPointsOf(press ? [...gestures, { position: press.position, dragTo: press.dragTo }] : gestures);
    const { drawn, rubberBand } = penPreview(points, press ? null : pointerWorld);
    const shapes = [];
    if (drawn.length > 1) shapes.push(shapeOf('polyline', { points: pointsAttribute(project, drawn) }));
    if (rubberBand.length > 1) shapes.push(shapeOf('polyline', { points: pointsAttribute(project, rubberBand), 'data-band': '' }));
    for (const point of points) {
      const anchor = project(point.position);
      if (point.handleOut.some((value, axis) => value !== point.position[axis])) {
        for (const handle of [point.handleIn, point.handleOut]) {
          const end = project(handle);
          shapes.push(shapeOf('line', { x1: Math.round(anchor.x), y1: Math.round(anchor.y), x2: Math.round(end.x), y2: Math.round(end.y) }));
          shapes.push(shapeOf('circle', { cx: Math.round(end.x), cy: Math.round(end.y), r: 4.5, 'data-handle': '' }));
        }
      }
      shapes.push(shapeOf('circle', { cx: Math.round(anchor.x), cy: Math.round(anchor.y), r: 5 }));
    }
    marks.replaceChildren(...shapes);
    marks.toggleAttribute('hidden', false);
    scheduleDraw();
  }

  // The marks follow the camera and the pointer, so they are redrawn each frame while a curve is being drawn.
  function scheduleDraw() {
    if (frameId || !active || !view?.requestAnimationFrame || (gestures.length === 0 && !press)) return;
    frameId = view.requestAnimationFrame(draw);
  }

  function redraw() {
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    draw();
  }

  function reset() {
    gestures = [];
    pixels = [];
    press = null;
    pointerWorld = null;
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    marks.replaceChildren();
    marks.toggleAttribute('hidden', true);
    showHint();
  }

  function finish(closed = false) {
    if (gestures.length < 2) {
      announce('A curve needs at least 2 points. Click a second point, or press Esc to cancel.');
      return;
    }
    if (sceneStamp() !== drawStamp) {
      reset();
      announce('The scene changed, so the curve was dropped.');
      return;
    }
    const points = penPointsOf(gestures);
    const { nodeId, label, operations } = buildPenCurveOperations(controller.exportRecipe(), { points, closed });
    controller.changeAsStep(label, () => controller.applyImportOperations(operations, { selectNodeId: nodeId, detail: { kind: 'topology' } }));
    setActive(false);
    controller.setTool('translate');
    announce('Curve added and selected. Drag the handles to move it.');
  }

  function addPoint(event) {
    const { x, y } = localCoordinates(event);
    const pixel = { x, y };
    if (gestures.length >= 1 && isFinishingClick({ pointCount: gestures.length, lastPixel: pixels.at(-1), pixel })) {
      finish(false);
      return;
    }
    if (isClosingClick({ pointCount: gestures.length, firstPixel: pixels[0], pixel })) {
      finish(true);
      return;
    }
    if (gestures.length >= PEN_MAX_POINTS) {
      announce(`A curve holds at most ${PEN_MAX_POINTS} points. Press Enter to finish it.`);
      return;
    }
    return pixel;
  }

  function setActive(next) {
    active = Boolean(next);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    root.dataset.penTool = active ? 'on' : 'off';
    // The key listener lives only while the Pen is on, so an idle Studio adds nothing to the page.
    documentReference.removeEventListener('keydown', onKeyDown, true);
    if (active) documentReference.addEventListener('keydown', onKeyDown, true);
    bar.toggleAttribute('hidden', !active);
    if (!active) editor.leave();
    reset();
    onActiveChange(active);
  }

  listenOnViewport('pointerdown', event => {
    if (!active || editor.isEditing() || event.button !== 0 || bar.contains(event.target)) return;
    if (root.dataset.workspace === 'export') {
      setActive(false);
      return;
    }
    if (event.target?.closest?.('button, input, select, [role="menu"], [popover]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const pixel = addPoint(event);
    if (!pixel || !active) return;
    const position = worldPointAt(event);
    if (position && gestures.length > 0 && isSamePoint(position, gestures.at(-1).position)) return;
    if (!position) {
      announce('That point is off the ground. Click lower in the view, or on an object.');
      return;
    }
    if (gestures.length === 0) drawStamp = sceneStamp();
    press = { pointerId: event.pointerId, pixel, position, dragTo: null };
    try { viewportElement.setPointerCapture?.(event.pointerId); } catch { /* a synthetic pointer cannot be captured */ }
  }, true);
  listenOnViewport('pointermove', event => {
    if (!active || editor.isEditing()) return;
    if (press && event.pointerId === press.pointerId) {
      const { x, y } = localCoordinates(event);
      if (Math.hypot(x - press.pixel.x, y - press.pixel.y) > CLICK_LEAST_PIXELS) {
        press.dragTo = worldPointAt(event, press.position[1], { onSurface: false }) ?? press.dragTo;
      }
      redraw();
      return;
    }
    pointerWorld = worldPointAt(event);
    if (gestures.length > 0) redraw();
  }, true);
  listenOnViewport('pointerup', event => {
    if (editor.isEditing() || !press || event.pointerId !== press.pointerId) return;
    event.stopImmediatePropagation();
    gestures = [...gestures, { position: press.position, dragTo: press.dragTo }];
    pixels = [...pixels, press.pixel];
    press = null;
    pointerWorld = worldPointAt(event);
    showHint();
    redraw();
  }, true);
  listenOnViewport('pointercancel', () => { press = null; }, true);
  finishButton.addEventListener('click', () => finish(false));
  cancelButton.addEventListener('click', () => setActive(false));
  editButton.addEventListener('click', () => {
    if (!active || gestures.length > 0 || press) {
      announce('Finish or cancel the curve you are drawing, then edit.');
      return;
    }
    if (editor.enter()) bar.toggleAttribute('hidden', true);
  });

  // Captured on the document, ahead of Studio's own key handler, so Backspace and Esc end here and never reach Delete or Deselect.
  const onKeyDown = event => {
    if (!active || editor.isEditing() || event.target?.closest?.('input, select, textarea, dialog')) return;
    if (event.key === 'Escape') setActive(false);
    else if (event.key === 'Enter') finish(false);
    else if (event.key === 'Backspace') {
      gestures = gestures.slice(0, -1);
      pixels = pixels.slice(0, -1);
      showHint();
      redraw();
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  button.addEventListener('click', () => setActive(!active));
  root.dataset.penTool = 'off';
  const workspaceWatcher = view?.MutationObserver ? new view.MutationObserver(() => { if (active && root.dataset.workspace === 'export') setActive(false); }) : null;
  workspaceWatcher?.observe(root, { attributes: true, attributeFilter: ['data-workspace'] });
  showHint();
  function dispose() {
    active = false;
    reset();
    removers.forEach(remove => remove());
    editor.dispose();
    marks.remove();
    bar.remove();
    root.dataset.penTool = 'off';
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    workspaceWatcher?.disconnect();
    documentReference.removeEventListener('keydown', onKeyDown, true);
  }
  return { button, isActive: () => active, setActive, clear: reset, dispose };
}
