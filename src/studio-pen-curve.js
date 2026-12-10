// The Pen tool's pure part: pointer gestures in, a curve out. No DOM and no camera are read here, so a test can draw a curve
// from a list of gestures and see the recipe change the Studio would commit.
//
// A gesture is `{ position: [x, y, z], dragTo?: [x, y, z] }`. A click has no `dragTo` and makes a corner point. A press, drag
// and release has one, and makes a smooth point whose out handle sits on the drag and whose in handle mirrors it.

export const PEN_MAX_POINTS = 256;
// A click this close (in pixels) to the first point closes the curve, and this close to the last point finishes it.
export const PEN_CLICK_RADIUS_PIXELS = 10;
const CLOSE_LEAST_POINTS = 3;
const POSITION_DECIMALS = 1e4;
const DEFAULT_RADIUS = 0.05;
const SPAN_SAMPLES = 12;
// Two points closer than this (metres) are one point: a click that snapped onto the point before it adds nothing.
const SAME_POINT_EPSILON = 1e-4;

const roundNumber = value => Math.round(value * POSITION_DECIMALS) / POSITION_DECIMALS;
const roundVector = vector => vector.map(roundNumber);
const subtract = (first, second) => first.map((value, axis) => value - second[axis]);

function assertVector(value, name) {
  if (!Array.isArray(value) || value.length !== 3 || value.some(component => !Number.isFinite(component))) {
    throw new TypeError(`${name} must be three finite numbers [x, y, z]; received ${JSON.stringify(value)}.`);
  }
}

/** True when two world positions are the same point within a tenth of a millimetre. */
export function isSamePoint(first, second) {
  return first.every((value, axis) => Math.abs(value - second[axis]) <= SAME_POINT_EPSILON);
}

/** One recipe curve point from one gesture: handles are absolute positions, a corner has both on its position. */
export function penPointOf({ position, dragTo = null }) {
  assertVector(position, 'A pen point position');
  if (dragTo === null) return { position: [...position], handleIn: [...position], handleOut: [...position] };
  assertVector(dragTo, 'A pen point drag');
  return { position: [...position], handleIn: position.map((value, axis) => 2 * value - dragTo[axis]), handleOut: [...dragTo] };
}

/** The curve points of a list of gestures, in order. */
export function penPointsOf(gestures) {
  if (gestures.length > PEN_MAX_POINTS) {
    throw new RangeError(`A pen curve holds at most ${PEN_MAX_POINTS} points; finish this one and draw another.`);
  }
  return gestures.map(penPointOf);
}

/** True when a click at `pixel` lands on the first point of a curve that already has enough points to close. */
export function isClosingClick({ pointCount, firstPixel, pixel, radius = PEN_CLICK_RADIUS_PIXELS }) {
  return pointCount >= CLOSE_LEAST_POINTS && Math.hypot(pixel.x - firstPixel.x, pixel.y - firstPixel.y) <= radius;
}

/** True when a click lands on the point just placed, which is how a double click (or a click on the end) finishes. */
export function isFinishingClick({ pointCount, lastPixel, pixel, radius = PEN_CLICK_RADIUS_PIXELS }) {
  return pointCount >= 1 && Math.hypot(pixel.x - lastPixel.x, pixel.y - lastPixel.y) <= radius;
}

/** Where a ray meets the horizontal plane `height`, or null when the ray is level or points away from it. */
export function rayOnHeightPlane({ origin, direction }, height) {
  if (Math.abs(direction[1]) < 1e-9) return null;
  const distance = (height - origin[1]) / direction[1];
  if (!(distance > 0)) return null;
  return origin.map((value, axis) => value + direction[axis] * distance);
}

/** The position snapped to `step` on every axis when snapping is active, else unchanged. */
export function snapPenPosition(position, { active, step }) {
  if (!active || !(step > 0)) return position;
  return position.map(value => Math.round(value / step) * step);
}

function cubicAt(from, fromHandle, toHandle, to, t) {
  const inverse = 1 - t;
  return from.map((value, axis) => inverse ** 3 * value
    + 3 * inverse ** 2 * t * fromHandle[axis]
    + 3 * inverse * t ** 2 * toHandle[axis]
    + t ** 3 * to[axis]);
}

/** Points along the span from one curve point to the next, both ends included. */
export function spanSamples(from, to, samples = SPAN_SAMPLES) {
  return Array.from({ length: samples + 1 }, (_, step) => cubicAt(from.position, from.handleOut, to.handleIn, to.position, step / samples));
}

/** The drawn curve so far as one polyline, plus the rubber band from the last point to `pointer` (a corner) as its own. */
export function penPreview(points, pointer = null, { closed = false } = {}) {
  const drawn = [];
  for (let index = 1; index < points.length; index++) drawn.push(...spanSamples(points[index - 1], points[index]));
  if (closed && points.length >= CLOSE_LEAST_POINTS) drawn.push(...spanSamples(points.at(-1), points[0]));
  const rubberBand = pointer && points.length > 0 ? spanSamples(points.at(-1), penPointOf({ position: pointer })) : [];
  return { drawn, rubberBand };
}

/** The sentence that says the next action in plain words. */
export function penHint(pointCount, closable = false) {
  if (pointCount === 0) return 'Click a point. Drag for a smooth one.';
  if (pointCount === 1) return 'Click the next point. Esc cancels.';
  return closable ? 'Click to add or close. Enter finishes.' : 'Click to add. Enter finishes.';
}

function nextFreeId(taken, base) {
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function relativePoint(point, origin) {
  return {
    position: roundVector(subtract(point.position, origin)),
    handleIn: roundVector(subtract(point.handleIn, origin)),
    handleOut: roundVector(subtract(point.handleOut, origin)),
  };
}

/**
 * The scene operations that add a drawn curve: one `curve` geometry, one node standing at the first point (so the move handle
 * sits on the curve) and a material when the scene has none. Returns `{ nodeId, label, operations }`. Fewer than two points is
 * an error, and the caller commits nothing; a closed curve needs three.
 */
export function buildPenCurveOperations(recipe, { points: drawnPoints, closed = false, radius = DEFAULT_RADIUS }) {
  const points = drawnPoints.filter((point, index) => index === 0 || !isSamePoint(point.position, drawnPoints[index - 1].position));
  if (points.length < 2) throw new RangeError(`A curve needs at least 2 different points; received ${points.length}. Click a second point somewhere else.`);
  if (closed && points.length < CLOSE_LEAST_POINTS) throw new RangeError(`A closed curve needs at least ${CLOSE_LEAST_POINTS} points; received ${points.length}.`);
  const takenNodeIds = new Set((recipe?.nodes ?? []).map(node => node.id));
  const takenGeometryIds = new Set((recipe?.geometries ?? []).map(geometry => geometry.id));
  const takenMaterialIds = new Set((recipe?.materials ?? []).map(material => material.id));
  const nodeId = nextFreeId(takenNodeIds, 'curve');
  const geometryId = nextFreeId(takenGeometryIds, 'geo-curve');
  const origin = roundVector(points[0].position);
  const operations = [];
  let materialId = recipe?.materials?.[0]?.id ?? null;
  if (!materialId || !takenMaterialIds.has(materialId)) {
    materialId = nextFreeId(takenMaterialIds, 'clay');
    operations.push({ type: 'add-material', material: { id: materialId, tag: 'surface', color: [0.62, 0.62, 0.64], roughness: 0.7, metallic: 0 } });
  }
  operations.push({ type: 'add-geometry', geometry: { id: geometryId, type: 'curve', points: points.map(point => relativePoint(point, origin)), closed, radius } });
  operations.push({ type: 'add-node', node: { id: nodeId, label: 'Curve', geometry: geometryId, material: materialId, translation: origin, rotation: [0, 0, 0, 1], scale: [1, 1, 1] } });
  return { nodeId, label: 'Draw a curve', operations };
}
