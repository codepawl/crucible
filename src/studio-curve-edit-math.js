// The curve editor's pure part: hit tests, point and handle moves, a split that adds a point without changing the shape, delete,
// closed or open, and the scene operations that store the result. No DOM and no camera are read here, so a test can drive every
// edit from a list of points. A point is `{ position, handleIn, handleOut }` in the node's own space, the form the Pen writes.
import { mat4, vec3 } from 'gl-matrix';
import { spanSamples } from './studio-pen-curve.js';
import { nodeGeometrySpec } from './studio-own-mesh.js';

export const CURVE_EDIT_MAX_POINTS = 256;
export const CURVE_EDIT_POINT_RADIUS_PIXELS = 10;
export const CURVE_EDIT_HANDLE_RADIUS_PIXELS = 9;
export const CURVE_EDIT_SEGMENT_RADIUS_PIXELS = 7;
const CLOSED_LEAST_POINTS = 3;
const OPEN_LEAST_POINTS = 2;
const STORED_DECIMALS = 1e6;
const SEGMENT_SAMPLES = 24;
const COLLAPSED_EPSILON = 1e-6;

const roundStored = value => Math.round(value * STORED_DECIMALS) / STORED_DECIMALS;
const roundVector = vector => vector.map(roundStored);
const subtract = (first, second) => first.map((value, axis) => value - second[axis]);
const add = (first, second) => first.map((value, axis) => value + second[axis]);
const lerp = (first, second, t) => first.map((value, axis) => value + (second[axis] - value) * t);
const lengthOf = vector => Math.hypot(...vector);
const copyPoint = point => ({ position: [...point.position], handleIn: [...point.handleIn], handleOut: [...point.handleOut] });
const copyPoints = points => points.map(copyPoint);

/** True when a handle sits on its point, so it has no direction and is not drawn. */
export function isHandleCollapsed(point, handleName) {
  return lengthOf(subtract(point[handleName], point.position)) <= COLLAPSED_EPSILON;
}

function handleNameOf(which) {
  if (which !== 'handleIn' && which !== 'handleOut') throw new TypeError(`A handle is "handleIn" or "handleOut"; received ${JSON.stringify(which)}.`);
  return which;
}

function assertIndex(points, index) {
  if (!Number.isInteger(index) || index < 0 || index >= points.length) {
    throw new RangeError(`Point ${index} does not exist; this curve has ${points.length} points, numbered from 0.`);
  }
}

/** Every span of the curve as `[fromIndex, toIndex]`: one fewer than the points when open, one more (the closing span) when closed. */
export function spanIndices(pointCount, closed) {
  const spans = [];
  for (let index = 0; index + 1 < pointCount; index++) spans.push([index, index + 1]);
  if (closed && pointCount >= CLOSED_LEAST_POINTS) spans.push([pointCount - 1, 0]);
  return spans;
}

/** The point moved to `position`; both handles travel with it. */
export function movePoint(points, index, position) {
  assertIndex(points, index);
  const next = copyPoints(points);
  const delta = subtract(position, points[index].position);
  next[index] = { position: [...position], handleIn: add(points[index].handleIn, delta), handleOut: add(points[index].handleOut, delta) };
  return next;
}

/**
 * One handle moved to `position`. A smooth edit (the default) turns the other handle to point the opposite way and keeps its
 * length; `breakAlignment` leaves it alone, which makes a corner. A handle with no length has no direction to keep, so it stays.
 */
export function moveHandle(points, index, which, position, { breakAlignment = false } = {}) {
  assertIndex(points, index);
  const moved = handleNameOf(which);
  const other = moved === 'handleOut' ? 'handleIn' : 'handleOut';
  const next = copyPoints(points);
  const point = next[index];
  point[moved] = [...position];
  const direction = subtract(position, point.position);
  const directionLength = lengthOf(direction);
  const otherLength = lengthOf(subtract(point[other], point.position));
  if (!breakAlignment && directionLength > COLLAPSED_EPSILON && otherLength > COLLAPSED_EPSILON) {
    point[other] = subtract(point.position, direction.map(value => (value / directionLength) * otherLength));
  }
  return next;
}

/** A corner point given an out handle at `position` and an in handle on the other side of the point, as a drag does in the Pen. */
export function pullHandles(points, index, position) {
  assertIndex(points, index);
  const next = copyPoints(points);
  const point = next[index];
  point.handleOut = [...position];
  point.handleIn = subtract(point.position, subtract(position, point.position));
  return next;
}

/**
 * Splits one span at `t` (0 to 1) with de Casteljau's steps and returns the curve with the new point inserted. The new point sits
 * on the old path and the two neighbours get shorter handles, so the shape does not change. Returns `{ points, index }`.
 */
export function splitSpan(points, closed, spanNumber, t) {
  const spans = spanIndices(points.length, closed);
  if (!Number.isInteger(spanNumber) || spanNumber < 0 || spanNumber >= spans.length) {
    throw new RangeError(`Span ${spanNumber} does not exist; this curve has ${spans.length} spans, numbered from 0.`);
  }
  if (!(t > 0 && t < 1)) throw new RangeError(`Split a span at a value between 0 and 1, not at an end; received ${t}.`);
  if (points.length >= CURVE_EDIT_MAX_POINTS) throw new RangeError(`A curve holds at most ${CURVE_EDIT_MAX_POINTS} points; remove one before adding another.`);
  const [fromIndex, toIndex] = spans[spanNumber];
  const from = points[fromIndex];
  const to = points[toIndex];
  const firstLeg = lerp(from.position, from.handleOut, t);
  const middleLeg = lerp(from.handleOut, to.handleIn, t);
  const lastLeg = lerp(to.handleIn, to.position, t);
  const insideFirst = lerp(firstLeg, middleLeg, t);
  const insideLast = lerp(middleLeg, lastLeg, t);
  const created = { position: lerp(insideFirst, insideLast, t), handleIn: insideFirst, handleOut: insideLast };
  const next = copyPoints(points);
  next[fromIndex].handleOut = firstLeg;
  next[toIndex].handleIn = lastLeg;
  const index = fromIndex + 1;
  next.splice(index, 0, created);
  return { points: next, index };
}

/** The curve without one point. Throws what to do instead when too few points would be left. */
export function removePoint(points, closed, index) {
  assertIndex(points, index);
  const leastPoints = closed ? CLOSED_LEAST_POINTS : OPEN_LEAST_POINTS;
  if (points.length - 1 < leastPoints) {
    const reason = closed
      ? `A closed curve needs at least ${CLOSED_LEAST_POINTS} points, so point ${index} stays. Open the curve first, or delete the object.`
      : `A curve needs at least ${OPEN_LEAST_POINTS} points, so point ${index} stays. Delete the object to remove the whole curve.`;
    throw new RangeError(reason);
  }
  const next = copyPoints(points);
  next.splice(index, 1);
  // The new end of an open curve would otherwise keep a handle that bent the span it no longer has.
  if (!closed && index === 0) next[0].handleIn = [...next[0].position];
  if (!closed && index === points.length - 1) next.at(-1).handleOut = [...next.at(-1).position];
  return next;
}

/** Throws what to do when the curve cannot be closed or opened this way. */
export function assertCanSetClosed(pointCount, closed) {
  if (closed && pointCount < CLOSED_LEAST_POINTS) {
    throw new RangeError(`A closed curve needs at least ${CLOSED_LEAST_POINTS} points; this one has ${pointCount}. Click the curve to add a point first.`);
  }
}

function distanceToSegment(pixel, from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const along = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((pixel.x - from.x) * dx + (pixel.y - from.y) * dy) / lengthSquared));
  return { distance: Math.hypot(pixel.x - (from.x + dx * along), pixel.y - (from.y + dy * along)), along };
}

function nearestMark(marks, pixel, radius) {
  let best = null;
  for (const mark of marks) {
    if (!mark.screen || mark.screen.visible === false) continue;
    const distance = Math.hypot(pixel.x - mark.screen.x, pixel.y - mark.screen.y);
    if (distance <= radius && (!best || distance < best.distance)) best = { ...mark, distance };
  }
  return best;
}

function nearestSpan(model, pixel, project, radius) {
  let best = null;
  spanIndices(model.points.length, model.closed).forEach(([fromIndex, toIndex], spanNumber) => {
    const samples = spanSamples(model.points[fromIndex], model.points[toIndex], SEGMENT_SAMPLES).map(project);
    for (let step = 0; step + 1 < samples.length; step++) {
      if (samples[step].visible === false || samples[step + 1].visible === false) continue;
      const { distance, along } = distanceToSegment(pixel, samples[step], samples[step + 1]);
      if (distance <= radius && (!best || distance < best.distance)) best = { kind: 'span', index: spanNumber, t: (step + along) / SEGMENT_SAMPLES, distance };
    }
  });
  return best;
}

/**
 * What lies under `pixel`: a point first, then a handle, then a span, each within its pixel tolerance. `project` maps a point of
 * the curve to `{ x, y, visible }` in viewport pixels. Returns `{ kind: 'point' | 'handleIn' | 'handleOut' | 'span', index, t? }`
 * or null. The ends of a span (within 2 percent) count as its point, so an insert never lands on top of one.
 */
export function hitTestCurve(model, pixel, project, tolerances = {}) {
  const { point = CURVE_EDIT_POINT_RADIUS_PIXELS, handle = CURVE_EDIT_HANDLE_RADIUS_PIXELS, span = CURVE_EDIT_SEGMENT_RADIUS_PIXELS } = tolerances;
  const pointMarks = model.points.map((curvePoint, index) => ({ kind: 'point', index, screen: project(curvePoint.position) }));
  const pointHit = nearestMark(pointMarks, pixel, point);
  if (pointHit) return { kind: 'point', index: pointHit.index };
  const handleMarks = model.points.flatMap((curvePoint, index) => ['handleIn', 'handleOut']
    .filter(name => !isHandleCollapsed(curvePoint, name))
    .map(name => ({ kind: name, index, screen: project(curvePoint[name]) })));
  const handleHit = nearestMark(handleMarks, pixel, handle);
  if (handleHit) return { kind: handleHit.kind, index: handleHit.index };
  const spanHit = nearestSpan(model, pixel, project, span);
  if (!spanHit) return null;
  return { kind: 'span', index: spanHit.index, t: Math.min(0.98, Math.max(0.02, spanHit.t)) };
}

/** The matrix that takes a node's own space to the world, or throws why a curve with a parent is not edited yet. */
export function nodeSpaceOf(node) {
  if (node.parent) {
    throw new RangeError(`Node "${node.id}" is inside "${node.parent}", and the curve editor moves points in the world plane of a node with no parent. Clear its parent first.`);
  }
  const matrix = mat4.fromRotationTranslationScale(mat4.create(), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
  const inverse = mat4.invert(mat4.create(), matrix);
  if (!inverse) throw new RangeError(`Node "${node.id}" has a scale of zero on an axis, so its points cannot be placed. Give it a scale above zero.`);
  return {
    toWorld: point => [...vec3.transformMat4(vec3.create(), point, matrix)],
    toLocal: point => [...vec3.transformMat4(vec3.create(), point, inverse)],
  };
}

/** The node, its curve geometry and its points in the form the editor works on, or throws why this node is not an editable curve. */
export function editableCurveOf(recipe, nodeId) {
  const node = (recipe?.nodes ?? []).find(candidate => candidate.id === nodeId);
  if (!node) throw new RangeError(`No node "${nodeId}" is in the scene. Select a curve part first.`);
  const geometry = nodeGeometrySpec(recipe, node);
  if (geometry?.type !== 'curve') throw new RangeError(`"${nodeId}" is not a curve. Select a curve part, or draw one with the Pen.`);
  if (!Array.isArray(geometry.points) || geometry.points.length === 0) {
    throw new RangeError(`The curve of "${nodeId}" is built from splines or a path, which the editor does not move. Draw a new curve with the Pen to edit its points.`);
  }
  const points = geometry.points.map(point => ({
    position: [...point.position],
    handleIn: [...(point.handleIn ?? point.position)],
    handleOut: [...(point.handleOut ?? point.position)],
  }));
  return { node, geometry, points, closed: geometry.closed === true };
}

function uniqueGeometryId(recipe, wanted) {
  const taken = new Set((recipe.geometries ?? []).map(geometry => geometry.id));
  let candidate = wanted;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${wanted}-${suffix}`;
  return candidate;
}

/**
 * The scene operations that store an edited curve in the form the Pen writes. A curve only this node uses is replaced in place;
 * one other nodes share gets a copy for this node so the others keep their shape. Positions are kept to a micrometre.
 */
export function curveStoreOperations(recipe, nodeId, { points, closed }) {
  const { node, geometry } = editableCurveOf(recipe, nodeId);
  if (points.length > CURVE_EDIT_MAX_POINTS) throw new RangeError(`A curve holds at most ${CURVE_EDIT_MAX_POINTS} points; received ${points.length}.`);
  assertCanSetClosed(points.length, closed);
  if (points.length < OPEN_LEAST_POINTS) throw new RangeError(`A curve needs at least ${OPEN_LEAST_POINTS} points; received ${points.length}.`);
  const stored = points.map(point => ({ position: roundVector(point.position), handleIn: roundVector(point.handleIn), handleOut: roundVector(point.handleOut) }));
  const changed = { ...geometry, points: stored, closed };
  if (node.geo !== undefined && node.geo !== null) return [{ type: 'set-node', id: node.id, geo: changed }];
  const sharing = recipe.nodes.filter(candidate => candidate.geometry === geometry.id).length > 1;
  if (!sharing) return [{ type: 'remove-geometry', id: geometry.id }, { type: 'add-geometry', geometry: changed }];
  const copyId = uniqueGeometryId(recipe, `${geometry.id}-${node.id}`);
  return [{ type: 'add-geometry', geometry: { ...changed, id: copyId } }, { type: 'set-node', id: node.id, geometry: copyId }];
}
