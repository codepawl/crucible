// Hair groom ops on whole strands, library only and loaded on demand: resample to a new point count, coil, braid and
// shrinkwrap. A strand is a polyline of [x, y, z] points, root first. Every op returns new arrays, never changes its
// input and uses no random numbers, so the same input gives the same bytes. The groom strokes of the `particles` recipe
// (trim, resample, straighten, roll) keep a strand's point count and stay the way to straighten or roll inside a scene;
// these ops can change the count and can read the mesh the hair lies on.

import { createMeshCollider, pushOutOfMesh, MESH_COLLIDER_LIMITS } from './cloth-options.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';
import { add, cross, distancesAlong, dot, mix, pointAt, scale, subtract, unit, vectorLength as length } from './hair-groom-shape.js';

export const HAIR_OPS_LIMITS = Object.freeze({
  maxStrands: 16384,
  minPointsPerStrand: 2,
  maxPointsPerStrand: 256,
  maxTotalPoints: 1000000,
  maxTurns: 64,
  maxFrequency: 64,
  maxPushPasses: 8,
});

const COIL_ON_SHORT = ['error', 'clamp', 'skip'];
const BRAID_DEPTH_SHARE = 0.5;
const BRAID_RAMP = 0.15;
const BRAID_PHASE = 0.3;

export function checkedStrands(strands, label) {
  const found = Array.isArray(strands) ? strands.length : strands;
  if (!Array.isArray(strands) || strands.length < 1 || strands.length > HAIR_OPS_LIMITS.maxStrands) {
    throw invalidField(label, found, `a list of 1 to ${HAIR_OPS_LIMITS.maxStrands} strands (it has ${Array.isArray(strands) ? strands.length : 'none'}), each a polyline of [x, y, z] points with the root first`);
  }
  let total = 0;
  strands.forEach((points, index) => {
    if (!Array.isArray(points)) {
      throw invalidField(`${label}[${index}]`, points, 'a list of [x, y, z] points with the root first, such as [[0, 0, 0], [0, 0.1, 0]]');
    }
    const count = points.length;
    if (count < HAIR_OPS_LIMITS.minPointsPerStrand || count > HAIR_OPS_LIMITS.maxPointsPerStrand) {
      throw invalidField(`${label}[${index}]`, count, `a polyline of ${HAIR_OPS_LIMITS.minPointsPerStrand} to ${HAIR_OPS_LIMITS.maxPointsPerStrand} points (this one has ${count}), root first`);
    }
    points.forEach((point, pointIndex) => vectorOfThree(point, `${label}[${index}][${pointIndex}]`, 1e6));
    total += count;
  });
  if (total > HAIR_OPS_LIMITS.maxTotalPoints) {
    throw invalidField(label, total, `at most ${HAIR_OPS_LIMITS.maxTotalPoints} points in all; pass fewer strands or points`);
  }
  return strands;
}

function checkedOptions(options, keys, label) {
  const given = options ?? {};
  knownKeys(given, keys, label);
  return given;
}

export function resampleOne(points, count, segmentLength) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const pointCount = count ?? Math.ceil(total / segmentLength - 1e-9) + 1;
  if (pointCount > HAIR_OPS_LIMITS.maxPointsPerStrand || pointCount < 2) {
    throw invalidField('resample.segmentLength', segmentLength, `a length that gives 2 to ${HAIR_OPS_LIMITS.maxPointsPerStrand} points on every strand (a strand of ${total} m would get ${pointCount}); use a longer segment`);
  }
  return Array.from({ length: pointCount }, (_, ring) => {
    if (ring === 0) return [...points[0]];
    if (ring === pointCount - 1) return [...points.at(-1)];
    const along = count ? (total * ring) / (pointCount - 1) : segmentLength * ring;
    return pointAt(points, distances, along);
  });
}

/**
 * Put every strand on `count` points (2 to 256) or on points `segmentLength` metres apart, evenly along its length. The
 * root and the tip stay exactly where they were; with `segmentLength` the last segment is the short remainder.
 */
export function resampleStrands(strands, options) {
  const { count, segmentLength } = checkedOptions(options, ['count', 'segmentLength'], 'resample');
  if ((count === undefined) === (segmentLength === undefined)) {
    throw invalidField('resample', { count, segmentLength }, 'exactly one of `count` (points per strand, such as 12) or `segmentLength` (metres, such as 0.01)');
  }
  if (count !== undefined && (!Number.isInteger(count) || count < 2 || count > HAIR_OPS_LIMITS.maxPointsPerStrand)) {
    throw invalidField('resample.count', count, `a whole number from 2 to ${HAIR_OPS_LIMITS.maxPointsPerStrand}, such as 12`);
  }
  if (segmentLength !== undefined) finiteNumber(segmentLength, 'resample.segmentLength', 1e-6, 1e4);
  const checked = checkedStrands(strands, 'strands');
  const resampled = checked.map(points => resampleOne(points, count, segmentLength));
  const total = resampled.reduce((sum, points) => sum + points.length, 0);
  if (total > HAIR_OPS_LIMITS.maxTotalPoints) {
    throw invalidField('resample', total, `at most ${HAIR_OPS_LIMITS.maxTotalPoints} points in all; use a longer segmentLength or a smaller count`);
  }
  return resampled;
}

// The direction the strand has at `target` metres from its root: the segment that holds it.
function tangentAt(points, distances, target) {
  let segment = 1;
  while (segment < points.length - 1 && distances[segment] < target) segment++;
  return unit(subtract(points[segment], points[segment - 1]));
}

function coilPlane(tangent, axisHint) {
  let axis = unit(subtract(axisHint, scale(tangent, dot(axisHint, tangent))));
  if (!axis) axis = unit(cross(tangent, Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  return axis;
}

// The turns this strand is wound by: all of them, or fewer when `onShort` is 'clamp', or null to leave it alone ('skip').
function turnsForStrand(coil, index, tipLength) {
  const wound = 2 * Math.PI * Math.abs(coil.turns) * coil.radius;
  if (wound <= tipLength) return coil.turns;
  if (coil.onShort === 'skip') return null;
  if (coil.onShort === 'clamp') return Math.sign(coil.turns) * tipLength / (2 * Math.PI * coil.radius);
  throw invalidField('coil.turns', coil.turns, `a count strands[${index}] can wind: ${coil.turns} turns of radius ${coil.radius} need ${wound.toFixed(4)} m of strand but ${tipLength.toFixed(4)} m remain; pass fewer turns, a smaller radius or a smaller start, or set onShort to 'clamp' or 'skip'`);
}

function coilOne(points, coil, index) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const startDistance = total * coil.start;
  const tipLength = total - startDistance;
  const tangent = total ? tangentAt(points, distances, startDistance) : null;
  const turns = tangent ? turnsForStrand(coil, index, tipLength) : null;
  if (turns === null) return points.map(point => [...point]);
  const angleTotal = 2 * Math.PI * turns;
  const wound = Math.abs(angleTotal) * coil.radius;
  const axis = coilPlane(tangent, coil.axis);
  const bend = cross(axis, tangent);
  const drift = Math.sqrt(Math.max(tipLength * tipLength - wound * wound, 0));
  const origin = pointAt(points, distances, startDistance);
  const centre = add(origin, scale(bend, coil.radius));
  return points.map((point, ring) => {
    if (distances[ring] <= startDistance) return [...point];
    const share = (distances[ring] - startDistance) / tipLength;
    const angle = angleTotal * share;
    const onCircle = add(scale(bend, -Math.cos(angle) * coil.radius), scale(tangent, Math.sin(angle) * coil.radius));
    return add(add(centre, onCircle), scale(axis, drift * share));
  });
}

/**
 * Wind the tip of every strand into a coil. From `start` (0 to 0.99, default 0.7) of its length the strand leaves its
 * path and runs `turns` times (-64 to 64, negative turns the other way) round a circle of `radius` metres. This is not
 * the groom stroke `roll`, which bends the last part of a strand by an angle: the coil is a circle of a size you name.
 * The circle lies in the plane that holds the strand's direction there and is perpendicular to `axis` (default [0, 0, 1];
 * its part along the strand is dropped); length the coil does not need is spent as drift along the axis, so the arc
 * length of the tip is kept. A strand with less length than the turns need follows `onShort`: 'clamp' (default) winds as
 * many turns as its length allows, 'skip' leaves that strand as it was and 'error' refuses the whole set. Points are
 * placed on the coil, so resample the strand to about 12 points a turn first for a smooth one.
 */
export function coilStrands(strands, options) {
  const given = checkedOptions(options, ['radius', 'turns', 'start', 'axis', 'onShort'], 'coil');
  const coil = {
    radius: finiteNumber(given.radius, 'coil.radius', 1e-6, 1e4),
    turns: finiteNumber(given.turns, 'coil.turns', -HAIR_OPS_LIMITS.maxTurns, HAIR_OPS_LIMITS.maxTurns),
    start: finiteNumber(given.start ?? 0.7, 'coil.start', 0, 0.99),
    axis: vectorOfThree(given.axis ?? [0, 0, 1], 'coil.axis', 1000),
    onShort: given.onShort ?? 'clamp',
  };
  if (!COIL_ON_SHORT.includes(coil.onShort)) {
    throw invalidField('coil.onShort', coil.onShort, "'clamp' (as many turns as fit, default), 'skip' (leave a short strand) or 'error'");
  }
  if (!length(coil.axis)) throw invalidField('coil.axis', coil.axis, 'an axis that is not [0, 0, 0], such as [0, 0, 1]');
  return checkedStrands(strands, 'strands').map((points, index) => coilOne(points, coil, index));
}

// A grid over the roots (about one cell per strand) so a nearest-root search reads a few cells, not every strand.
function rootGrid(strands) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  strands.forEach(points => points[0].forEach((value, axis) => {
    low[axis] = Math.min(low[axis], value);
    high[axis] = Math.max(high[axis], value);
  }));
  const extent = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  const perAxis = Math.max(Math.ceil(Math.cbrt(strands.length)), 1);
  const cellSize = extent > 0 ? extent / perAxis : 1;
  const cellOf = point => point.map((value, axis) => Math.min(Math.floor((value - low[axis]) / cellSize), perAxis - 1));
  const cells = new Map();
  strands.forEach((points, index) => {
    const [x, y, z] = cellOf(points[0]);
    const key = (z * perAxis + y) * perAxis + x;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(index);
  });
  return { cells, cellSize, perAxis, cellOf };
}

// The two unused roots nearest to strand `first`, nearest first, ties to the lower index; fewer when fewer are left.
function nearestUnusedRoots(strands, grid, used, first) {
  const { cells, cellSize, perAxis, cellOf } = grid;
  const [cx, cy, cz] = cellOf(strands[first][0]);
  const found = [];
  for (let radius = 0; radius < perAxis; radius++) {
    for (let z = Math.max(cz - radius, 0); z <= Math.min(cz + radius, perAxis - 1); z++) {
      for (let y = Math.max(cy - radius, 0); y <= Math.min(cy + radius, perAxis - 1); y++) {
        for (let x = Math.max(cx - radius, 0); x <= Math.min(cx + radius, perAxis - 1); x++) {
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== radius) continue;
          for (const other of cells.get((z * perAxis + y) * perAxis + x) ?? []) {
            if (!used[other]) found.push({ other, distance: length(subtract(strands[other][0], strands[first][0])) });
          }
        }
      }
    }
    found.sort((a, b) => a.distance - b.distance || a.other - b.other);
    if (found.length >= 2 && found[1].distance < radius * cellSize) break;
  }
  return found.slice(0, 2);
}

// Groups of three strands: each unused strand, in input order, takes the two nearest unused roots (ties go to the lower index).
function groupsOfThree(strands) {
  const used = new Array(strands.length).fill(false);
  const grid = rootGrid(strands);
  const groups = [];
  for (let first = 0; first < strands.length; first++) {
    if (used[first]) continue;
    used[first] = true;
    const nearest = nearestUnusedRoots(strands, grid, used, first);
    if (nearest.length < 2) break;
    const members = [first, nearest[0].other, nearest[1].other];
    members.forEach(member => { used[member] = true; });
    groups.push(members);
  }
  return groups;
}

function braidFrames(centre) {
  const frames = [];
  let side = null;
  for (let ring = 0; ring < centre.length; ring++) {
    const next = centre[Math.min(ring + 1, centre.length - 1)];
    const previous = centre[Math.max(ring - 1, 0)];
    const tangent = unit(subtract(next, previous)) ?? frames.at(-1)?.tangent ?? [0, 1, 0];
    const reference = side ?? (Math.abs(tangent[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
    side = unit(subtract(reference, scale(tangent, dot(reference, tangent)))) ?? side ?? [1, 0, 0];
    frames.push({ tangent, side, depth: cross(tangent, side) });
  }
  return frames;
}

function braidGroup(group, braid) {
  const rings = group[0].length;
  const centre = Array.from({ length: rings }, (_, ring) => scale(add(add(group[0][ring], group[1][ring]), group[2][ring]), 1 / 3));
  const distances = distancesAlong(centre);
  const total = distances.at(-1) || 1;
  const frames = braidFrames(centre);
  return group.map((_, slot) => centre.map((point, ring) => {
    const along = distances[ring] / total;
    const ramp = Math.min(along / BRAID_RAMP, 1);
    const blend = ramp * ramp * (3 - 2 * ramp);
    const width = braid.width * (1 - braid.taper * along);
    const angle = 2 * Math.PI * (braid.frequency * along + slot / 3) + BRAID_PHASE;
    const offset = add(scale(frames[ring].side, Math.cos(angle)), scale(frames[ring].depth, Math.sin(angle) * BRAID_DEPTH_SHARE));
    return add(point, mix(subtract(group[slot][ring], point), scale(offset, width), blend));
  }));
}

/**
 * Weave strands into three-strand plaits. Grouping is fixed by the input: the first strand not yet used takes the two
 * unused strands whose roots are nearest to its own, and a strand or two left over stay as they were. Each group's
 * strands (equal point counts) wind round their shared centre line, the mean of the three, over `frequency` full
 * weaves (0 to 64, default 3) along the strand, never further from it than `width` metres; the strands start at their own
 * roots, which never move, and settle into the weave over the first 15 percent of the length, and `taper` (0 to 1, default 0) narrows it toward the tip. The three
 * strands cross in turn, so their order across the plait changes `2 x frequency` times. Woven strands are longer than
 * their input: resample first so a plait has enough points to read as one. Only the points are kept apart, not the lines
 * between them: at a sample point two strands are at least 0.87 x `width` apart once the weave has settled, but a segment
 * between two points can pass nearer, so choose `width` and the point count for the thickness you draw. Grouping uses a
 * grid on the roots, so 16384 strands group in well under a second.
 */
export function braidStrands(strands, options) {
  const given = checkedOptions(options, ['width', 'frequency', 'taper'], 'braid');
  const braid = {
    width: finiteNumber(given.width, 'braid.width', 1e-6, 100),
    frequency: finiteNumber(given.frequency ?? 3, 'braid.frequency', 0, HAIR_OPS_LIMITS.maxFrequency),
    taper: finiteNumber(given.taper ?? 0, 'braid.taper', 0, 1),
  };
  const checked = checkedStrands(strands, 'strands');
  const rings = checked[0].length;
  checked.forEach((points, index) => {
    if (points.length !== rings) {
      throw invalidField(`strands[${index}]`, points.length, `${rings} points like strands[0] (braid weaves equal strands); pass the strands through resampleStrands with a \`count\` first`);
    }
  });
  const result = checked.map(points => points.map(point => [...point]));
  for (const members of groupsOfThree(checked)) {
    const woven = braidGroup(members.map(member => checked[member]), braid);
    members.forEach((member, slot) => { result[member] = woven[slot]; });
  }
  return result;
}

function meshColliderOf(mesh) {
  if (mesh?.kind === 'mesh' && mesh.grid) return mesh;
  if (!mesh || !mesh.positions || !mesh.triangles) {
    throw invalidField('mesh', mesh, '{ positions, triangles } (flat world-space xyz and triangle indices, counterclockwise from outside) or a collider from createMeshCollider');
  }
  const triangleCount = Math.floor(mesh.triangles.length / 3);
  if (triangleCount > MESH_COLLIDER_LIMITS.maxTriangles) {
    throw invalidField('mesh.triangles', triangleCount, `at most ${MESH_COLLIDER_LIMITS.maxTriangles} triangles (this mesh has ${triangleCount}); pass a coarser mesh`);
  }
  return createMeshCollider(mesh.positions, mesh.triangles);
}

/**
 * Push strand points out of a triangle mesh until none is closer than `distance` metres to its surface (0 to 1, default
 * 0.002). Roots never move. Walking from the root, a point that crossed the surface is put back on the side the strand
 * came from, so hair lying on a head stays outside it; points are not rescaled, so a pushed segment changes length.
 * A root inside the mesh stays where it is, and so do the points after it that are also inside: nothing crosses the
 * surface, so hair that starts inside a mesh is not pulled out. `mesh` is `{ positions, triangles }` in world space (at
 * most 20000 triangles, else an error with the count) or a collider from `createMeshCollider`.
 */
export function shrinkwrapStrands(strands, mesh, options) {
  const given = checkedOptions(options, ['distance'], 'shrinkwrap');
  const distance = finiteNumber(given.distance ?? 0.002, 'shrinkwrap.distance', 0, 1);
  const collider = meshColliderOf(mesh);
  const normal = [0, 0, 0];
  return checkedStrands(strands, 'strands').map(points => {
    const result = [[...points[0]]];
    for (let ring = 1; ring < points.length; ring++) {
      const point = [...points[ring]];
      const origin = result[ring - 1];
      for (let pass = 0; pass < HAIR_OPS_LIMITS.maxPushPasses; pass++) {
        if (!pushOutOfMesh(point, collider, distance, normal, origin)) break;
      }
      result.push(point);
    }
    return result;
  });
}
