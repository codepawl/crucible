// Box, lasso and line gestures for Studio sculpt mode: drag a shape over the mesh and mask, clear the mask or
// make a face set of the faces under it, in one move. A face counts when the centre of its corners, seen from the camera,
// falls inside the box or lasso, or on the left of the line's drag direction. Faces that point away from the camera are
// skipped by default. Occlusion is not tested: a face behind another face is taken when it is inside the shape.
// Mask, clear mask and face set commit ONE `sculpt` edit (a `select` rule of the chosen faces plus one whole-mesh stroke),
// so they are one undo step and a reload or an agent reads the same stored recipe. Hide and show are not offered: hidden faces
// cannot be drawn without changing the real render path, so a gesture with no visible effect is not shipped.
import { SCULPT_ASSIST_CSS, wholeMeshCoverage } from './studio-sculpt-assist.js';
import { MASK_OVERLAY_CSS } from './studio-sculpt-overlay.js';

export const GESTURE_SHAPES = Object.freeze(['off', 'box', 'lasso', 'line']);
export const GESTURE_ACTIONS = Object.freeze(['mask', 'clearMask', 'faceSet']);
export const MAX_LASSO_POINTS = 256;
export const MIN_LASSO_SPACING_PIXELS = 3;
export const MIN_GESTURE_EXTENT_PIXELS = 2;
const HALF_PLANE_EXTENT_PIXELS = 4000;

const SHAPE_LABELS = { off: 'Off (brush)', box: 'Box', lasso: 'Lasso', line: 'Line' };
const ACTION_LABELS = { mask: 'Mask', clearMask: 'Clear mask', faceSet: 'Face set' };
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** True when `point` lies inside `box` ({ left, right, top, bottom }), edges included. */
export function pointInBox(point, box) {
  return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
}

/** Even-odd test against a polygon of { x, y } points. The last point joins the first, so a lasso closes itself. */
export function pointInPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index];
    const before = polygon[previous];
    const crosses = (current.y > point.y) !== (before.y > point.y);
    if (!crosses) continue;
    const crossingX = ((before.x - current.x) * (point.y - current.y)) / (before.y - current.y) + current.x;
    if (point.x < crossingX) inside = !inside;
  }
  return inside;
}

/** Positive when `point` is on the left of the drag from `start` to `end` as the person sees the screen (y grows downward), negative on the right, 0 on the line. */
export function sideOfLine(point, start, end) {
  return (end.y - start.y) * (point.x - start.x) - (end.x - start.x) * (point.y - start.y);
}

/** True when a face with this world `normal` at `position` turns toward the viewer. `viewer` is { eye } for a perspective camera or { direction } (the way the camera looks) for an orthographic one. */
export function isFrontFacing(normal, position, viewer) {
  if (viewer.eye) {
    return normal[0] * (viewer.eye[0] - position[0]) + normal[1] * (viewer.eye[1] - position[1]) + normal[2] * (viewer.eye[2] - position[2]) > 0;
  }
  return normal[0] * viewer.direction[0] + normal[1] * viewer.direction[1] + normal[2] * viewer.direction[2] < 0;
}

/**
 * Records a lasso without ever losing the end of the drag. A point is stored when it is far enough from the last stored one;
 * when MAX_LASSO_POINTS are stored, every second one is dropped and the spacing doubles, so the polygon keeps the whole shape
 * at a coarser step. `points()` is the stored points plus the latest pointer position.
 */
export function createLassoRecorder() {
  let stored = [];
  let spacing = MIN_LASSO_SPACING_PIXELS;
  let tail = null;
  function thin() {
    stored = stored.filter((_, index) => index % 2 === 0);
    spacing *= 2;
  }
  return Object.freeze({
    add(point) {
      tail = { x: point.x, y: point.y };
      const last = stored[stored.length - 1];
      if (last && Math.hypot(point.x - last.x, point.y - last.y) < spacing) return false;
      if (stored.length >= MAX_LASSO_POINTS) thin();
      stored.push({ x: point.x, y: point.y });
      return true;
    },
    points() {
      const last = stored[stored.length - 1];
      return tail && last && (tail.x !== last.x || tail.y !== last.y) ? [...stored, tail] : stored.slice();
    },
  });
}

export function boxOfPoints(first, second) {
  return { left: Math.min(first.x, second.x), right: Math.max(first.x, second.x), top: Math.min(first.y, second.y), bottom: Math.max(first.y, second.y) };
}

/** Clip a polygon of [x, y] pairs to the rectangle 0..width by 0..height (Sutherland-Hodgman), so the side fill stays inside the viewport. */
export function clipPolygonToRectangle(polygon, width, height) {
  const edges = [
    { inside: point => point[0] >= 0, cross: (from, to) => [0, from[1] + ((to[1] - from[1]) * (0 - from[0])) / (to[0] - from[0])] },
    { inside: point => point[0] <= width, cross: (from, to) => [width, from[1] + ((to[1] - from[1]) * (width - from[0])) / (to[0] - from[0])] },
    { inside: point => point[1] >= 0, cross: (from, to) => [from[0] + ((to[0] - from[0]) * (0 - from[1])) / (to[1] - from[1]), 0] },
    { inside: point => point[1] <= height, cross: (from, to) => [from[0] + ((to[0] - from[0]) * (height - from[1])) / (to[1] - from[1]), height] },
  ];
  let output = polygon;
  for (const edge of edges) {
    const input = output;
    output = [];
    for (let index = 0; index < input.length; index++) {
      const current = input[index];
      const previous = input[(index + input.length - 1) % input.length];
      if (edge.inside(current)) {
        if (!edge.inside(previous)) output.push(edge.cross(previous, current));
        output.push(current);
      } else if (edge.inside(previous)) {
        output.push(edge.cross(previous, current));
      }
    }
  }
  return output;
}

function polygonArea(points) {
  let doubled = 0;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    doubled += points[previous].x * points[index].y - points[index].x * points[previous].y;
  }
  return Math.abs(doubled) / 2;
}

/**
 * The test for a finished gesture: a function (x, y) => boolean, or null when the gesture has no area to act on
 * (a click, a box thinner than two pixels, a lasso with fewer than three points or no area, a line shorter than two pixels).
 */
export function gestureTest(shape, points) {
  if (shape === 'box') {
    if (points.length < 2) return null;
    const box = boxOfPoints(points[0], points[points.length - 1]);
    if (box.right - box.left < MIN_GESTURE_EXTENT_PIXELS || box.bottom - box.top < MIN_GESTURE_EXTENT_PIXELS) return null;
    return (x, y) => pointInBox({ x, y }, box);
  }
  if (shape === 'lasso') {
    if (points.length < 3 || polygonArea(points) < MIN_GESTURE_EXTENT_PIXELS ** 2) return null;
    const polygon = points.slice();
    return (x, y) => pointInPolygon({ x, y }, polygon);
  }
  if (shape === 'line') {
    if (points.length < 2) return null;
    const start = points[0];
    const end = points[points.length - 1];
    if (Math.hypot(end.x - start.x, end.y - start.y) < MIN_GESTURE_EXTENT_PIXELS) return null;
    return (x, y) => sideOfLine({ x, y }, start, end) > 0;
  }
  return null;
}

/**
 * The indices whose projected position `test` accepts. `positions` holds x, y pairs (NaN for a point that cannot be
 * projected); `frontFacing`, when given, is one byte per index and a 0 skips that index. Returns a Uint32Array in order.
 */
export function selectIndicesFromProjected(positions, test, frontFacing = null) {
  const count = positions.length / 2;
  const chosen = new Uint32Array(count);
  let length = 0;
  for (let index = 0; index < count; index++) {
    if (frontFacing && !frontFacing[index]) continue;
    const x = positions[index * 2];
    const y = positions[index * 2 + 1];
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    if (test(x, y)) chosen[length++] = index;
  }
  return chosen.slice(0, length);
}

function worldCorners(mesh, matrix) {
  const world = new Float64Array(mesh.vertexCount * 3);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const x = mesh.positions[vertex * 3];
    const y = mesh.positions[vertex * 3 + 1];
    const z = mesh.positions[vertex * 3 + 2];
    const weight = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15] || 1;
    world[vertex * 3] = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / weight;
    world[vertex * 3 + 1] = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / weight;
    world[vertex * 3 + 2] = (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) / weight;
  }
  return world;
}

/**
 * The faces of `mesh` that the gesture takes, as a sorted Uint32Array of face indices. `matrix` is the mesh's world matrix,
 * `project(worldPoint)` returns { x, y, visible }, `viewer` is as in isFrontFacing and `frontOnly` skips back faces.
 * Work is one projection per vertex and one pass over the corners, so it grows with the mesh and not with the gesture.
 */
export function facesInGesture(mesh, { matrix, project, viewer, test, frontOnly = true }) {
  const world = worldCorners(mesh, matrix);
  const screen = new Float64Array(mesh.vertexCount * 2).fill(Number.NaN);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const projected = project([world[vertex * 3], world[vertex * 3 + 1], world[vertex * 3 + 2]]);
    if (!projected.visible) continue;
    screen[vertex * 2] = projected.x;
    screen[vertex * 2 + 1] = projected.y;
  }
  const centres = new Float64Array(mesh.faceCount * 2).fill(Number.NaN);
  const front = frontOnly ? new Uint8Array(mesh.faceCount) : null;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let sumX = 0;
    let sumY = 0;
    let normalX = 0;
    let normalY = 0;
    let normalZ = 0;
    let centreWorldX = 0;
    let centreWorldY = 0;
    let centreWorldZ = 0;
    let seen = true;
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const next = mesh.cornerVertices[corner + 1 < end ? corner + 1 : start];
      if (Number.isNaN(screen[vertex * 2])) {
        seen = false;
        break;
      }
      sumX += screen[vertex * 2];
      sumY += screen[vertex * 2 + 1];
      const ax = world[vertex * 3];
      const ay = world[vertex * 3 + 1];
      const az = world[vertex * 3 + 2];
      const bx = world[next * 3];
      const by = world[next * 3 + 1];
      const bz = world[next * 3 + 2];
      normalX += (ay - by) * (az + bz);
      normalY += (az - bz) * (ax + bx);
      normalZ += (ax - bx) * (ay + by);
      centreWorldX += ax;
      centreWorldY += ay;
      centreWorldZ += az;
    }
    if (!seen) continue;
    const cornerCount = end - start;
    centres[face * 2] = sumX / cornerCount;
    centres[face * 2 + 1] = sumY / cornerCount;
    if (front) {
      const centreWorld = [centreWorldX / cornerCount, centreWorldY / cornerCount, centreWorldZ / cornerCount];
      front[face] = isFrontFacing([normalX, normalY, normalZ], centreWorld, viewer) ? 1 : 0;
    }
  }
  return selectIndicesFromProjected(centres, test, front);
}

/** The camera as isFrontFacing wants it, read from two screen rays: one shared origin is a perspective eye, otherwise the ray direction. */
export function viewerOf(controller) {
  const first = controller.screenRay?.(0, 0);
  const second = controller.screenRay?.(64, 64);
  if (!first || !second) return null;
  const sameOrigin = Math.hypot(first.origin[0] - second.origin[0], first.origin[1] - second.origin[1], first.origin[2] - second.origin[2]) < 1e-6;
  return sameOrigin ? { eye: first.origin } : { direction: first.direction };
}

function faceIsHidden(mesh, face, hiddenMask) {
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    if (hiddenMask[mesh.cornerVertices[corner]]) return true;
  }
  return false;
}

/** The `sculpt` edit that applies a mask, clear mask or face set action to exactly `faces`. */
export function gestureEdit(mesh, action, faces, faceSetId) {
  const { center, radius } = wholeMeshCoverage(mesh);
  const stroke = { center, radius, falloff: 'constant' };
  if (action === 'mask') Object.assign(stroke, { type: 'mask', strength: 1 });
  else if (action === 'clearMask') Object.assign(stroke, { type: 'mask', strength: -1 });
  else Object.assign(stroke, { type: 'faceSet', strength: faceSetId });
  return { op: 'sculpt', select: { faces: Array.from(faces) }, strokes: [stroke] };
}

/**
 * The gesture state machine behind the sculpt bar. `host` gives it the sculpt mode's own parts:
 * `target()` ({ mesh, worldMatrix } or null), `ready()` (null or a refusal), `commit(edits, message)`, `hiddenMask()` (faces touching a hidden vertex are skipped) and `activeFaceSet()`.
 */
export function createSculptGestures({ controller, announce = () => {}, host }) {
  let shape = 'off';
  let action = 'mask';
  let frontOnly = true;
  let points = null;
  let lasso = null;
  let dragListener = () => {};

  function currentPoints() {
    return lasso ? lasso.points() : points;
  }

  function setDragging(dragging) {
    if (!dragging) {
      points = null;
      lasso = null;
    }
    dragListener(dragging);
  }

  function apply(faces) {
    const target = host.target();
    const { mesh } = target;
    const hidden = host.hiddenMask();
    const blocked = host.ready();
    if (blocked) return blocked;
    const open = hidden ? faces.filter(face => !faceIsHidden(mesh, face, hidden)) : faces;
    if (open.length === 0) {
      const message = 'Every face under the gesture is hidden, so nothing changed.';
      announce(message);
      return { ok: false, message };
    }
    const faceSetId = host.activeFaceSet();
    const edit = gestureEdit(mesh, action, open, faceSetId);
    const verb = { mask: 'Masked', clearMask: 'Cleared the mask on', faceSet: `Put in face set ${faceSetId}` }[action];
    return host.commit([edit], `${verb} ${open.length} ${open.length === 1 ? 'face' : 'faces'}`, { faceCount: open.length });
  }

  function finish() {
    const drawn = currentPoints();
    setDragging(false);
    const test = gestureTest(shape, drawn);
    if (!test) return false;
    const target = host.target();
    const project = controller.worldPointProjector?.();
    const viewer = viewerOf(controller);
    if (!target || !project || !viewer) return false;
    const faces = Array.from(facesInGesture(target.mesh, { matrix: target.worldMatrix, project, viewer, test, frontOnly }));
    if (faces.length === 0) {
      announce(frontOnly ? 'No front-facing faces under the gesture.' : 'No faces under the gesture.');
      return false;
    }
    return apply(faces).ok === true;
  }

  function update(pixelX, pixelY) {
    const point = { x: pixelX, y: pixelY };
    if (lasso) lasso.add(point);
    else points[1] = point;
  }

  function appendSvg(documentReference, svg, tag, className, attributes) {
    const element = documentReference.createElementNS(SVG_NAMESPACE, tag);
    element.setAttribute('class', className);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    svg.append(element);
  }

  // A thin contrasting stroke goes under the accent stroke so the shape reads on a light or a dark surface.
  function appendOutlined(documentReference, svg, tag, attributes) {
    appendSvg(documentReference, svg, tag, 'crucible-studio-sculpt-gesture-under', attributes);
    appendSvg(documentReference, svg, tag, 'crucible-studio-sculpt-gesture', attributes);
  }

  function draw(documentReference, svg) {
    const points = currentPoints();
    if (!points || points.length === 0) return;
    const last = points[points.length - 1];
    if (shape === 'box' && points.length > 1) {
      const box = boxOfPoints(points[0], last);
      appendOutlined(documentReference, svg, 'rect', { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top });
    } else if (shape === 'lasso') {
      const listed = points.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
      appendOutlined(documentReference, svg, 'polygon', { points: listed });
    } else if (shape === 'line' && points.length > 1) {
      const start = points[0];
      const length = Math.hypot(last.x - start.x, last.y - start.y);
      if (length === 0) return;
      const along = { x: (last.x - start.x) / length, y: (last.y - start.y) / length };
      const left = { x: along.y, y: -along.x };
      const far = HALF_PLANE_EXTENT_PIXELS;
      const corners = [
        [start.x - along.x * far, start.y - along.y * far],
        [last.x + along.x * far, last.y + along.y * far],
        [last.x + along.x * far + left.x * far, last.y + along.y * far + left.y * far],
        [start.x - along.x * far + left.x * far, start.y - along.y * far + left.y * far],
      ];
      const clipped = clipPolygonToRectangle(corners, svg.clientWidth || far, svg.clientHeight || far);
      if (clipped.length >= 3) appendSvg(documentReference, svg, 'polygon', 'crucible-studio-sculpt-gesture-side', { points: clipped.map(corner => corner.join(',')).join(' ') });
      appendOutlined(documentReference, svg, 'line', { x1: start.x, y1: start.y, x2: last.x, y2: last.y });
    }
  }

  return Object.freeze({
    begin(pixelX, pixelY) {
      if (shape === 'off' || !host.target()) return false;
      points = [{ x: pixelX, y: pixelY }];
      if (shape === 'lasso') {
        lasso = createLassoRecorder();
        lasso.add(points[0]);
      }
      dragListener(true);
      return true;
    },
    move(pixelX, pixelY) {
      if (!points) return false;
      update(pixelX, pixelY);
      return true;
    },
    end() {
      if (!points) return false;
      return finish();
    },
    cancel() {
      const wasDragging = points !== null;
      if (wasDragging) setDragging(false);
      return wasDragging;
    },
    draw,
    onDragChange(listener) {
      dragListener = listener;
    },
    setShape(value) {
      if (!GESTURE_SHAPES.includes(value)) throw new RangeError(`Gesture shape must be one of ${GESTURE_SHAPES.join(', ')}; got ${JSON.stringify(value)}.`);
      if (points !== null) setDragging(false);
      shape = value;
      return shape;
    },
    setAction(value) {
      if (!GESTURE_ACTIONS.includes(value)) throw new RangeError(`Gesture action must be one of ${GESTURE_ACTIONS.join(', ')}; got ${JSON.stringify(value)}.`);
      action = value;
      return action;
    },
    setFrontOnly(value) {
      frontOnly = Boolean(value);
      return frontOnly;
    },
    get shape() { return shape; },
    get action() { return action; },
    get frontOnly() { return frontOnly; },
    get active() { return shape !== 'off'; },
    get dragging() { return points !== null; },
  });
}

function labelledSelect(documentReference, text, ariaLabel, dataKey, options, labels) {
  const select = documentReference.createElement('select');
  select.className = 'crucible-studio-sculpt-select';
  select.dataset[dataKey] = 'true';
  select.setAttribute('aria-label', ariaLabel);
  for (const value of options) {
    const option = documentReference.createElement('option');
    option.value = value;
    option.textContent = labels[value];
    select.append(option);
  }
  const label = documentReference.createElement('label');
  label.className = 'crucible-studio-sculpt-field';
  const caption = documentReference.createElement('span');
  caption.textContent = text;
  label.append(caption, select);
  return { label, select };
}

/** The Gesture row of the sculpt bar: shape, action and Front faces only. Escape cancels a drag before anything else sees it. */
export function createSculptGestureControls({ documentReference, gestures, onUpdate = () => {} }) {
  ensureStyles(documentReference);
  const shapeField = labelledSelect(documentReference, 'Gesture', 'Sculpt gesture shape', 'sculptGestureShape', GESTURE_SHAPES, SHAPE_LABELS);
  const actionField = labelledSelect(documentReference, 'Action', 'Sculpt gesture action', 'sculptGestureAction', GESTURE_ACTIONS, ACTION_LABELS);
  actionField.select.title = 'Mask adds to the faces already masked. Clear mask removes the mask from the faces under the shape.';
  const frontInput = documentReference.createElement('input');
  frontInput.type = 'checkbox';
  frontInput.checked = gestures.frontOnly;
  frontInput.dataset.sculptGestureFront = 'true';
  frontInput.setAttribute('aria-label', 'Gesture takes front faces only');
  const frontLabel = documentReference.createElement('label');
  frontLabel.className = 'crucible-studio-sculpt-field';
  const frontCaption = documentReference.createElement('span');
  frontCaption.textContent = 'Front faces only';
  frontLabel.append(frontInput, frontCaption);

  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-sculpt-group crucible-studio-sculpt-gesture-controls';
  element.append(shapeField.label, actionField.label, frontLabel);

  function sync() {
    shapeField.select.value = gestures.shape;
    actionField.select.value = gestures.action;
    frontInput.checked = gestures.frontOnly;
    actionField.select.disabled = !gestures.active;
    frontInput.disabled = !gestures.active;
  }
  shapeField.select.addEventListener('change', () => {
    gestures.setShape(shapeField.select.value);
    sync();
    onUpdate();
  });
  actionField.select.addEventListener('change', () => {
    gestures.setAction(actionField.select.value);
    onUpdate();
  });
  frontInput.addEventListener('change', () => {
    gestures.setFrontOnly(frontInput.checked);
    onUpdate();
  });
  const dropOnEscape = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    gestures.cancel();
    onUpdate();
  };
  gestures.onDragChange(dragging => {
    if (dragging) documentReference.addEventListener('keydown', dropOnEscape, true);
    else documentReference.removeEventListener('keydown', dropOnEscape, true);
  });
  sync();
  return Object.freeze({ element, sync, fields: [shapeField.label, actionField.label, frontLabel] });
}

const GESTURE_CSS = `${MASK_OVERLAY_CSS}
.crucible-studio-sculpt-gesture-under {
  fill: none;
  stroke: var(--studio-trace-edge);
  stroke-width: 4.5;
  stroke-opacity: 0.55;
  pointer-events: none;
}
.crucible-studio-sculpt-gesture {
  fill: color-mix(in srgb, var(--studio-accent) 16%, transparent);
  stroke: var(--studio-accent);
  stroke-width: 2;
  pointer-events: none;
}
.crucible-studio-sculpt-gesture-side {
  fill: color-mix(in srgb, var(--studio-accent) 12%, transparent);
  stroke: none;
  pointer-events: none;
}
.crucible-studio-sculpt-bar {
  inline-size: max-content;
}
.crucible-studio-sculpt-gesture-controls {
  gap: var(--studio-space-12);
}
`;

// This module loads when sculpt mode first opens, after Studio has read the registered styles, so the one place that styles the
// sculpt bar's extra rows (the gesture row, the mask picture and the assist row) adds them once.
function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-gestures]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptGestures = 'true';
  style.textContent = `${SCULPT_ASSIST_CSS}\n${GESTURE_CSS}`;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}
