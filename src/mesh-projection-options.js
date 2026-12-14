import { editField } from './mesh-edit-field.js';
import { vertexNormals } from './mesh-normals.js';
import { DISPLACE_DIRECTIONS } from './mesh-field-edits.js';

// The projection options of the shrinkwrap edit (#3752) and the vector direction of the displace edit.
// Shrinkwrap in "project" mode sends a ray from each vertex along `direction` (a vector) or `axis` (x, y, z or the
// vertex's own normal). `positive` sends it forward, `negative` backward, and the nearest hit of either wins.
// `cull` drops hits on the front or back of the target: a ray skips them and carries on to the next surface.

export const SHRINKWRAP_AXES = Object.freeze(['x', 'y', 'z', 'normal']);
/** Fields a shrinkwrap edit takes on top of the registry entry in mesh-operations.js. */
export const SHRINKWRAP_PROJECTION_FIELDS = Object.freeze(['axis', 'positive', 'negative', 'cull']);
export const SHRINKWRAP_CULL = Object.freeze(['none', 'front', 'back']);
const AXIS_VECTORS = Object.freeze({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
const MAX_CULL_SKIPS = 16;
const SKIP_EPSILON = 1e-5;
const MIN_NORMAL_LENGTH = 1e-9;

function booleanField(edit, index, name, fallback) {
  if (edit[name] === undefined) return fallback;
  if (typeof edit[name] !== 'boolean') throw editField(index, name, edit[name], 'true or false');
  return edit[name];
}

/** Validate and fill the projection fields of a shrinkwrap edit. `readVector(value, index, label)` returns three finite numbers. */
export function normalizeShrinkwrapProjection(edit, normalized, index, readVector) {
  const projecting = normalized.mode === 'project';
  for (const name of ['axis', 'positive', 'negative', 'cull']) {
    if (!projecting && edit[name] !== undefined) throw editField(index, name, edit[name], 'left out unless mode is "project"');
  }
  if (!projecting) {
    if (edit.direction !== undefined) throw editField(index, 'direction', edit.direction, 'left out unless mode is "project"');
    return;
  }
  if (edit.axis !== undefined) {
    if (!SHRINKWRAP_AXES.includes(edit.axis)) throw editField(index, 'axis', edit.axis, `one of ${SHRINKWRAP_AXES.join(', ')}`);
    if (edit.direction !== undefined) throw editField(index, 'direction', edit.direction, 'left out when axis is given: pass axis for x, y, z or the vertex normal, or direction for a vector, not both');
    normalized.axis = edit.axis;
  } else {
    normalized.direction = readVector(edit.direction, index, 'direction');
    if (normalized.direction.every(component => component === 0)) throw editField(index, 'direction', normalized.direction, 'a nonzero direction, such as [0, -1, 0]');
  }
  const positive = booleanField(edit, index, 'positive', true);
  const negative = booleanField(edit, index, 'negative', false);
  if (!positive && !negative) throw editField(index, 'positive', false, 'positive true or negative true: at least one of them must be on, or no ray is cast');
  if (edit.positive !== undefined) normalized.positive = positive;
  if (edit.negative !== undefined) normalized.negative = negative;
  if (edit.cull !== undefined) {
    if (!SHRINKWRAP_CULL.includes(edit.cull)) throw editField(index, 'cull', edit.cull, `one of ${SHRINKWRAP_CULL.join(', ')}`);
    normalized.cull = edit.cull;
  }
}

/** The vertex normals when the edit projects along them, else null. */
export function projectionNormals(mesh, edit) {
  return edit.mode === 'project' && edit.axis === 'normal' ? vertexNormals(mesh) : null;
}

function rayBase(edit, normals, vertex) {
  if (normals) {
    const normal = [normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]];
    return Math.hypot(...normal) > MIN_NORMAL_LENGTH ? normal : null;
  }
  return AXIS_VECTORS[edit.axis] ?? edit.direction;
}

export function isCulled(cull, hitNormal, rayDirection) {
  const facing = hitNormal[0] * rayDirection[0] + hitNormal[1] * rayDirection[1] + hitNormal[2] * rayDirection[2];
  return cull === 'back' ? facing > 0 : cull === 'front' ? facing < 0 : false;
}

function castRay(index, origin, rayDirection, edit, remainingTests) {
  const { cull = 'none', maxDistance } = edit;
  let start = origin;
  let travelled = 0;
  let triangleTests = 0;
  for (let skips = 0; skips <= MAX_CULL_SKIPS; skips++) {
    const budget = remainingTests - triangleTests;
    if (budget <= 0) break;
    const reach = maxDistance === undefined ? undefined : maxDistance - travelled;
    if (reach < 0) break;
    const { hit, triangleTests: tests } = index.project({ origin: start, direction: rayDirection, maxDistance: reach, maxTriangleTests: budget });
    triangleTests += tests;
    if (!hit) return { hit: null, triangleTests };
    if (!isCulled(cull, hit.normal, rayDirection)) return { hit: { ...hit, distance: hit.distance + travelled, rayDirection }, triangleTests };
    const length = Math.hypot(...rayDirection);
    const step = hit.distance + SKIP_EPSILON;
    start = start.map((coordinate, axis) => coordinate + rayDirection[axis] / length * step);
    travelled += step;
  }
  return { hit: null, triangleTests };
}

// Two rays that reach surfaces equally far: the hit on the main target beats one on an auxiliary target, whichever ray found it first.
function winsTie(hit, best) {
  return hit.distance === best.distance && hit.source === 'target' && best.source === 'aux';
}

/** The nearest allowed hit of the rays one vertex casts, or { hit: null } when it finds no surface. */
export function projectVertex(index, origin, vertex, edit, normals, remainingTests) {
  const base = rayBase(edit, normals, vertex);
  if (!base) return { hit: null, triangleTests: 0 };
  const { positive = true, negative = false } = edit;
  const rays = [];
  if (positive) rays.push(base);
  if (negative) rays.push(base.map(component => -component));
  let best = null;
  let triangleTests = 0;
  for (const ray of rays) {
    const found = castRay(index, origin, ray, edit, remainingTests - triangleTests);
    triangleTests += found.triangleTests;
    if (found.hit && (!best || found.hit.distance < best.distance || winsTie(found.hit, best))) best = found.hit;
  }
  return { hit: best, triangleTests };
}

/** The `direction` of a displace edit: normal, x, y, z (kept as given) or a vector (validated to a nonzero unit vector). */
export function normalizeDisplaceDirection(direction, index, readVector) {
  if (direction === undefined) return 'normal';
  if (!Array.isArray(direction)) {
    if (!DISPLACE_DIRECTIONS.includes(direction)) throw editField(index, 'direction', direction, `one of ${DISPLACE_DIRECTIONS.join(', ')}, or a vector such as [1, 0, 0]`);
    return direction;
  }
  const vectorValue = readVector(direction, index, 'direction');
  const length = Math.hypot(...vectorValue);
  if (!(length > MIN_NORMAL_LENGTH)) throw editField(index, 'direction', vectorValue, 'a nonzero vector, such as [1, 0, 0], or one of normal, x, y, z');
  return vectorValue.map(component => component / length);
}
