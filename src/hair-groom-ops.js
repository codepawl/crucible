// Hair groom ops on whole strands, library only and loaded on demand: resample, straighten, roll, braid and shrinkwrap.
// A strand is a polyline of [x, y, z] points, root first. Every op returns new arrays, never changes its input and uses
// no random numbers, so the same input gives the same bytes. The groom strokes of the `particles` recipe keep a strand's
// point count; these ops can change it and can read the mesh the hair lies on.

import { createMeshCollider, pushOutOfMesh } from './cloth-options.js';
import { invalidField } from './field-error.js';
import { finiteNumber, knownKeys, vectorOfThree } from './agent-recipe-checks.js';

export const HAIR_OPS_LIMITS = Object.freeze({
  maxStrands: 16384,
  minPointsPerStrand: 2,
  maxPointsPerStrand: 256,
  maxTotalPoints: 1000000,
  maxTurns: 64,
  maxFrequency: 64,
  maxPushPasses: 8,
});

const BRAID_DEPTH_SHARE = 0.5;
const BRAID_RAMP = 0.15;
const BRAID_PHASE = 0.3;
const MINIMUM_LENGTH = 1e-12;

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, factor) => [a[0] * factor, a[1] * factor, a[2] * factor];
const mix = (a, b, amount) => [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);

function unit(vector) {
  const size = length(vector);
  return size > MINIMUM_LENGTH ? scale(vector, 1 / size) : null;
}

function checkedStrands(strands, label) {
  const found = Array.isArray(strands) ? strands.length : strands;
  if (!Array.isArray(strands) || strands.length < 1 || strands.length > HAIR_OPS_LIMITS.maxStrands) {
    throw invalidField(label, found, `a list of 1 to ${HAIR_OPS_LIMITS.maxStrands} strands (it has ${Array.isArray(strands) ? strands.length : 'none'}), each a polyline of [x, y, z] points with the root first`);
  }
  let total = 0;
  strands.forEach((points, index) => {
    const count = Array.isArray(points) ? points.length : -1;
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

function distancesAlong(points) {
  const distances = [0];
  for (let ring = 1; ring < points.length; ring++) {
    distances.push(distances[ring - 1] + length(subtract(points[ring], points[ring - 1])));
  }
  return distances;
}

function pointAtDistance(points, distances, target) {
  let segment = 1;
  while (segment < points.length - 1 && distances[segment] < target) segment++;
  const span = distances[segment] - distances[segment - 1];
  return mix(points[segment - 1], points[segment], span > 0 ? Math.min(Math.max((target - distances[segment - 1]) / span, 0), 1) : 0);
}

function resampleOne(points, count, segmentLength) {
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
    return pointAtDistance(points, distances, along);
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

function straightenOne(points, amount, toward, preserveLength) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const root = points[0];
  const direction = unit(subtract(toward === 'tip' ? points.at(-1) : points[1], root));
  if (!direction || !total) return points.map(point => [...point]);
  const reach = toward === 'tip' && !preserveLength ? length(subtract(points.at(-1), root)) : total;
  const blended = points.map((point, ring) => mix(point, add(root, scale(direction, (distances[ring] / total) * reach)), amount));
  if (!preserveLength) return blended;
  const result = [[...root]];
  for (let ring = 1; ring < points.length; ring++) {
    const step = unit(subtract(blended[ring], blended[ring - 1])) ?? direction;
    result.push(add(result[ring - 1], scale(step, distances[ring] - distances[ring - 1])));
  }
  return result;
}

/**
 * Blend every strand toward the straight line from its root, `amount` 0 (unchanged) to 1 (straight, default 1). The line
 * runs along the first segment (`toward: 'root-direction'`, default) or to the tip (`toward: 'tip'`). `preserveLength`
 * (default true) keeps every segment length, so a strand straightened by 1 is a line as long as it was.
 */
export function straightenStrands(strands, options) {
  const given = checkedOptions(options, ['amount', 'toward', 'preserveLength'], 'straighten');
  const amount = finiteNumber(given.amount ?? 1, 'straighten.amount', 0, 1);
  const toward = given.toward ?? 'root-direction';
  if (toward !== 'root-direction' && toward !== 'tip') {
    throw invalidField('straighten.toward', toward, "'root-direction' (along the first segment) or 'tip' (root to tip)");
  }
  const preserveLength = given.preserveLength ?? true;
  if (typeof preserveLength !== 'boolean') throw invalidField('straighten.preserveLength', preserveLength, 'true or false');
  return checkedStrands(strands, 'strands').map(points => straightenOne(points, amount, toward, preserveLength));
}

// The direction the strand has at `target` metres from its root: the segment that holds it.
function tangentAt(points, distances, target) {
  let segment = 1;
  while (segment < points.length - 1 && distances[segment] < target) segment++;
  return unit(subtract(points[segment], points[segment - 1]));
}

function rollPlane(tangent, axisHint) {
  let axis = unit(subtract(axisHint, scale(tangent, dot(axisHint, tangent))));
  if (!axis) axis = unit(cross(tangent, Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  return axis;
}

function rollOne(points, roll) {
  const distances = distancesAlong(points);
  const total = distances.at(-1);
  const startDistance = total * roll.start;
  const tipLength = total - startDistance;
  const tangent = total ? tangentAt(points, distances, startDistance) : null;
  if (!tangent) return points.map(point => [...point]);
  const angleTotal = 2 * Math.PI * roll.turns;
  const wound = Math.abs(angleTotal) * roll.radius;
  if (wound > tipLength) {
    throw invalidField('roll.turns', roll.turns, `a count the strand can wind: ${roll.turns} turns of radius ${roll.radius} need ${wound.toFixed(4)} m of strand but ${tipLength.toFixed(4)} m remain; pass fewer turns, a smaller radius or a smaller start`);
  }
  const axis = rollPlane(tangent, roll.axis);
  const bend = cross(axis, tangent);
  const drift = Math.sqrt(Math.max(tipLength * tipLength - wound * wound, 0));
  const origin = pointAtDistance(points, distances, startDistance);
  const centre = add(origin, scale(bend, roll.radius));
  return points.map((point, ring) => {
    if (distances[ring] <= startDistance) return [...point];
    const share = (distances[ring] - startDistance) / tipLength;
    const angle = angleTotal * share;
    const onCircle = add(scale(bend, -Math.cos(angle) * roll.radius), scale(tangent, Math.sin(angle) * roll.radius));
    return add(add(centre, onCircle), scale(axis, drift * share));
  });
}

/**
 * Wind the tip of every strand into a roll. From `start` (0 to 0.99, default 0.7) of its length the strand leaves its
 * path and runs `turns` times (-64 to 64, negative turns the other way) round a circle of `radius` metres. The circle
 * lies in the plane that holds the strand's direction there and is perpendicular to `axis` (default [0, 0, 1]; its part
 * along the strand is dropped); length the roll does not need is spent as drift along the axis, so the arc length of the
 * tip is kept. A roll that needs more strand than remains is refused. Points are placed on the roll, so resample the
 * strand to about 12 points a turn first for a smooth one.
 */
export function rollStrands(strands, options) {
  const given = checkedOptions(options, ['radius', 'turns', 'start', 'axis'], 'roll');
  const roll = {
    radius: finiteNumber(given.radius, 'roll.radius', 1e-6, 1e4),
    turns: finiteNumber(given.turns, 'roll.turns', -HAIR_OPS_LIMITS.maxTurns, HAIR_OPS_LIMITS.maxTurns),
    start: finiteNumber(given.start ?? 0.7, 'roll.start', 0, 0.99),
    axis: vectorOfThree(given.axis ?? [0, 0, 1], 'roll.axis', 1000),
  };
  if (!length(roll.axis)) throw invalidField('roll.axis', roll.axis, 'an axis that is not [0, 0, 0], such as [0, 0, 1]');
  return checkedStrands(strands, 'strands').map(points => rollOne(points, roll));
}

// Groups of three strands: each unused strand, in input order, takes the two nearest unused roots (ties go to the lower index).
function groupsOfThree(strands) {
  const used = new Array(strands.length).fill(false);
  const groups = [];
  for (let first = 0; first < strands.length; first++) {
    if (used[first]) continue;
    used[first] = true;
    const nearest = [];
    for (let other = first + 1; other < strands.length; other++) {
      if (!used[other]) nearest.push({ other, distance: length(subtract(strands[other][0], strands[first][0])) });
    }
    nearest.sort((a, b) => a.distance - b.distance || a.other - b.other);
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
 * their input: resample first so a plait has enough points to read as one.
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
  return createMeshCollider(mesh.positions, mesh.triangles);
}

/**
 * Push strand points out of a triangle mesh until none is closer than `distance` metres to its surface (0 to 1, default
 * 0.002). Roots never move. Walking from the root, a point that crossed the surface is put back on the side the strand
 * came from, so hair lying on a head stays outside it; points are not rescaled, so a pushed segment changes length.
 * `mesh` is `{ positions, triangles }` in world space (at most 20000 triangles) or a collider from `createMeshCollider`.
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
