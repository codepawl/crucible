import { vertexGroupNames } from './mesh-data.js';
import { MAX_VERTEX_GROUPS } from './mesh-attribute-edits.js';
import { mirrorBoneName } from './mirror-names.js';
import {
  boundedList, describeValue, groupColumns, readBoundedNumber, readGroups, requireMesh, requireOptions, toolError,
} from './weight-shared.js';
import { finishWithNormalize, prepareAutoNormalize, withoutLocked } from './weight-normalize.js';

const MAX_TOLERANCE_SHARE = 0.1;

function boundsDiagonal(positions) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    low[index % 3] = Math.min(low[index % 3], positions[index]);
    high[index % 3] = Math.max(high[index % 3], positions[index]);
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

// mirrorWeights: copies the weights of one side of a mesh to the other across a plane, swapping the names of paired groups
// by the left/right convention the rig tools already use (mirror-names.js: leftArm/rightArm, Left/Right prefixes, .L/.R, _L/_R).
// Partners are found by position only, within a tolerance. A mesh whose two halves are not the same points needs a
// topology based partner search; that is not built here, and such vertices are reported, never failed on.

const AXES = Object.freeze({ x: 0, y: 1, z: 2 });
const DIRECTIONS = Object.freeze(['+to-', '-to+']);

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

function buildGrid(positions, vertexCount, cellSize) {
  const cells = new Map();
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const key = cellKey(Math.floor(positions[vertex * 3] / cellSize), Math.floor(positions[vertex * 3 + 1] / cellSize), Math.floor(positions[vertex * 3 + 2] / cellSize));
    const list = cells.get(key);
    if (list) list.push(vertex);
    else cells.set(key, [vertex]);
  }
  return cells;
}

/** The nearest vertex to a point within tolerance (lowest index on a tie), or -1. */
function nearestWithin(positions, cells, cellSize, tolerance, point) {
  const base = point.map(value => Math.floor(value / cellSize));
  let best = -1;
  let bestDistance = Infinity;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
    for (const vertex of cells.get(cellKey(base[0] + dx, base[1] + dy, base[2] + dz)) ?? []) {
      const distance = Math.hypot(positions[vertex * 3] - point[0], positions[vertex * 3 + 1] - point[1], positions[vertex * 3 + 2] - point[2]);
      if (distance > tolerance) continue;
      if (distance < bestDistance || (distance === bestDistance && vertex < best)) {
        best = vertex;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** Every named group plus the partner of each paired one; partners the mesh lacks are made empty so the copy has a place to land. */
function groupClosure(names) {
  const all = [...names];
  for (const name of names) {
    const partner = mirrorBoneName(name);
    if (partner && !all.includes(partner)) all.push(partner);
  }
  return all;
}

/**
 * mirrorWeights(mesh, { axis: 'x', direction: '+to-' | '-to+', at, tolerance, groups })
 * direction '+to-' copies the side with positive coordinates on the axis onto the negative side, '-to+' the other way.
 * Target vertices take the weights of their mirror vertex with paired group names swapped (an `arm.L` weight becomes `arm.R`);
 * unpaired groups keep their name. Source vertices are unchanged. Vertices on the plane (within tolerance) become the mean of
 * the two sides for each pair of groups and keep any unpaired group. Defaults: axis x, plane at 0, tolerance 1e-4 (up to 1),
 * groups every group. Returns the usual { mesh, weights, summary }; summary.unpaired is { count, vertices } for off-plane
 * vertices with no mirror vertex within tolerance (the first 16 indices); those vertices are left as they were.
 */
export function mirrorWeights(mesh, options = {}) {
  const tool = 'mirrorWeights';
  requireMesh(tool, mesh);
  requireOptions(tool, options, ['axis', 'direction', 'at', 'tolerance', 'groups', 'lockedGroups', 'autoNormalize']);
  const axisName = options.axis ?? 'x';
  if (!(axisName in AXES)) throw toolError(tool, `axis must be one of ${Object.keys(AXES).join(', ')}; got ${describeValue(options.axis)}.`);
  const direction = options.direction ?? '+to-';
  if (!DIRECTIONS.includes(direction)) throw toolError(tool, `direction must be "+to-" (copy the positive side to the negative) or "-to+"; got ${describeValue(options.direction)}.`);
  const at = readBoundedNumber(tool, 'at', options.at, { minimum: -1e6, maximum: 1e6, fallback: 0 });
  const tolerance = readBoundedNumber(tool, 'tolerance', options.tolerance, { minimum: 1e-6, maximum: 1, fallback: 1e-4 });
  const largest = MAX_TOLERANCE_SHARE * boundsDiagonal(mesh.positions);
  if (tolerance > largest) {
    throw toolError(tool, `tolerance ${tolerance} is more than ${MAX_TOLERANCE_SHARE * 100} percent of the mesh size, which would match unrelated vertices and be slow. Pass at most ${largest}.`);
  }
  const listed = readGroups(tool, mesh, { groups: options.groups }, { required: false, fallbackAll: true });
  if (listed.length === 0) throw toolError(tool, 'the mesh has no vertex groups to mirror. Paint or compute some weights first.');
  const names = groupClosure(listed);
  if (names.length > MAX_VERTEX_GROUPS || new Set([...vertexGroupNames(mesh), ...names]).size > MAX_VERTEX_GROUPS) {
    throw toolError(tool, `mirroring would need more than ${MAX_VERTEX_GROUPS} vertex groups once the missing partner groups are added. Pass fewer groups.`);
  }
  const lock = withoutLocked(tool, mesh, options.lockedGroups, names);
  const auto = prepareAutoNormalize(tool, mesh, options.autoNormalize, lock.names);
  const axis = AXES[axisName];
  const sign = direction === '+to-' ? 1 : -1;
  const existing = new Set(vertexGroupNames(mesh));
  const before = groupColumns(mesh, names.filter(name => existing.has(name)));
  const columns = new Map(names.map(name => [name, before.has(name) ? Float32Array.from(before.get(name)) : new Float32Array(mesh.vertexCount)]));
  const source = (name) => before.get(name) ?? new Float32Array(mesh.vertexCount);
  const cells = buildGrid(mesh.positions, mesh.vertexCount, tolerance);
  const unpaired = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const offset = (mesh.positions[vertex * 3 + axis] - at) * sign;
    const onPlane = Math.abs(offset) <= tolerance;
    const isSource = offset > tolerance;
    const point = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
    if (!onPlane) point[axis] = 2 * at - point[axis];
    const partner = onPlane ? vertex : nearestWithin(mesh.positions, cells, tolerance, tolerance, point);
    if (partner < 0) {
      unpaired.push(vertex);
      continue;
    }
    if (isSource) continue;
    for (const name of names) {
      if (lock.locked.includes(name)) continue;
      const counterpart = mirrorBoneName(name);
      if (onPlane) {
        if (counterpart) columns.get(name)[vertex] = (source(name)[vertex] + source(counterpart)[vertex]) / 2;
      } else {
        columns.get(name)[vertex] = source(counterpart ?? name)[partner];
      }
    }
  }
  const baseline = new Map(names.map(name => [name, source(name)]));
  const extra = { unpaired: boundedList(unpaired), direction, axis: axisName };
  return finishWithNormalize(tool, mesh, baseline, columns, extra, changedVertices(mesh, baseline, columns), auto, lock.locked);
}

function changedVertices(mesh, baseline, columns) {
  const flags = new Uint8Array(mesh.vertexCount);
  for (const [name, column] of columns) {
    const original = baseline.get(name);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) if (column[vertex] !== original[vertex]) flags[vertex] = 1;
  }
  return flags.includes(1) ? flags : null;
}
