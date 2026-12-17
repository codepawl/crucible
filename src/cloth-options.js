// Cloth options that sit beside the solver in cloth.js: a triangle mesh collider, sewing and pin weights.
// Everything here is deterministic: cells and pairs are visited in a fixed order and nothing uses random numbers.

import { closestPointOnTriangle, triangleNormal } from './triangle-math.js';

export const MESH_COLLIDER_LIMITS = Object.freeze({
  maxTriangles: 20000,
  maxCellsPerAxis: 128,
  maxCells: 65536,
});
export const SEWING_LIMITS = Object.freeze({
  maxPairs: 5000,
  maxSteps: 100000,
});

const TRIANGLE_FLOATS = 9;
const OUTSIDE_EPSILON = 1e-9;

/**
 * A static triangle mesh the cloth cannot enter. Pass it in `colliders` of `createCloth`.
 * `positions` are world-space (3 numbers per vertex), `triangles` index them counterclockwise seen from outside.
 * Particles are pushed to the closest point of the surface plus the cloth `thickness` plus `margin` (metres, default 0).
 * Each substep the path of a particle from where it stood to where it went is tested against the triangles it crosses,
 * so a fast particle cannot pass a thin wall: it is put back on the side it came from. A particle that starts inside
 * the mesh, never having crossed a face, is not found.
 */
export function createMeshCollider(positions, triangles, { margin = 0 } = {}) {
  const triangleCount = triangles.length / 3;
  checkMeshInput(positions, triangles, triangleCount, margin);
  const corners = new Float64Array(triangleCount * TRIANGLE_FLOATS);
  const normals = new Float64Array(triangleCount * 3);
  const views = [];
  const normal = [0, 0, 0];
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const source = triangles[triangle * 3 + corner] * 3;
      corners.set([positions[source], positions[source + 1], positions[source + 2]], triangle * TRIANGLE_FLOATS + corner * 3);
    }
    const view = corners.subarray(triangle * TRIANGLE_FLOATS, (triangle + 1) * TRIANGLE_FLOATS);
    views.push(view);
    triangleNormal(view, normal);
    normals.set(normal, triangle * 3);
  }
  return Object.freeze({ kind: 'mesh', margin, triangleCount, views, normals, grid: buildGrid(corners, triangleCount) });
}

function checkMeshInput(positions, triangles, triangleCount, margin) {
  if (triangles.length % 3 || triangleCount < 1) {
    throw new RangeError('Cloth mesh collider needs at least one triangle and 3 indices per triangle.');
  }
  if (triangleCount > MESH_COLLIDER_LIMITS.maxTriangles) {
    throw new RangeError(`Cloth mesh collider has ${triangleCount} triangles; the limit is ${MESH_COLLIDER_LIMITS.maxTriangles}. Pass a coarser mesh.`);
  }
  if (!(margin >= 0 && margin <= 1)) {
    throw new RangeError(`Cloth mesh collider margin must be a number from 0 to 1 metre; found ${margin}.`);
  }
  const vertexCount = positions.length / 3;
  for (let corner = 0; corner < triangles.length; corner++) {
    if (!(triangles[corner] >= 0 && triangles[corner] < vertexCount && Number.isInteger(triangles[corner]))) {
      throw new RangeError(`Cloth mesh collider triangle ${Math.floor(corner / 3)} uses vertex ${triangles[corner]}; the mesh has ${vertexCount}. Pass whole vertex numbers.`);
    }
  }
  for (let index = 0; index < positions.length; index++) {
    if (!Number.isFinite(positions[index])) throw new RangeError(`Cloth mesh collider position ${index} is ${positions[index]}; pass finite numbers.`);
  }
}

function buildGrid(corners, triangleCount) {
  const lower = [Infinity, Infinity, Infinity];
  const upper = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < corners.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      lower[axis] = Math.min(lower[axis], corners[index + axis]);
      upper[axis] = Math.max(upper[axis], corners[index + axis]);
    }
  }
  const { counts, cellSize } = chooseCells(corners, triangleCount, lower, upper);
  const lists = Array.from({ length: counts[0] * counts[1] * counts[2] }, () => []);
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const minimum = [Infinity, Infinity, Infinity];
    const maximum = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = corners[triangle * TRIANGLE_FLOATS + corner * 3 + axis];
        minimum[axis] = Math.min(minimum[axis], value);
        maximum[axis] = Math.max(maximum[axis], value);
      }
    }
    const from = minimum.map((value, axis) => cellOf(value, lower[axis], cellSize[axis], counts[axis]));
    const to = maximum.map((value, axis) => cellOf(value, lower[axis], cellSize[axis], counts[axis]));
    for (let z = from[2]; z <= to[2]; z++) {
      for (let y = from[1]; y <= to[1]; y++) {
        for (let x = from[0]; x <= to[0]; x++) lists[(z * counts[1] + y) * counts[0] + x].push(triangle);
      }
    }
  }
  return { lower, upper, cellSize, counts, lists };
}

// A cell is about one triangle across, so a query that reaches a few millimetres around a particle meets a handful of
// triangles however many the mesh has. A flat mesh gets one layer of cells instead of a cube of mostly empty ones.
function chooseCells(corners, triangleCount, lower, upper) {
  let longestSum = 0;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    let longest = 0;
    for (let axis = 0; axis < 3; axis++) {
      const base = triangle * TRIANGLE_FLOATS + axis;
      const values = [corners[base], corners[base + 3], corners[base + 6]];
      longest = Math.max(longest, Math.max(...values) - Math.min(...values));
    }
    longestSum += longest;
  }
  let target = Math.max(longestSum / triangleCount, 1e-6);
  for (;;) {
    const counts = [0, 1, 2].map(axis => Math.min(MESH_COLLIDER_LIMITS.maxCellsPerAxis, Math.max(1, Math.ceil((upper[axis] - lower[axis]) / target))));
    if (counts[0] * counts[1] * counts[2] <= MESH_COLLIDER_LIMITS.maxCells) {
      const cellSize = counts.map((count, axis) => Math.max((upper[axis] - lower[axis]) / count, 1e-6));
      return { counts, cellSize };
    }
    target *= 1.5;
  }
}

function cellOf(value, lower, size, count) {
  return Math.min(Math.max(Math.floor((value - lower) / size), 0), count - 1);
}

const closest = [0, 0, 0];
const hit = [0, 0, 0];
const nearestPoint = [0, 0, 0];
const cellFrom = [0, 0, 0];
const cellTo = [0, 0, 0];

// The cells the segment from `origin` to `point` and the reach around it touch; false when that box misses the grid.
function cellRangeOfSegment(grid, origin, point, reach) {
  for (let axis = 0; axis < 3; axis++) {
    const low = Math.min(origin[axis], point[axis]) - reach;
    const high = Math.max(origin[axis], point[axis]) + reach;
    if (high < grid.lower[axis] || low > grid.upper[axis]) return false;
    cellFrom[axis] = cellOf(low, grid.lower[axis], grid.cellSize[axis], grid.counts[axis]);
    cellTo[axis] = cellOf(high, grid.lower[axis], grid.cellSize[axis], grid.counts[axis]);
  }
  return true;
}

function planeDistanceOf(view, normals, triangle, position) {
  return (position[0] - view[0]) * normals[triangle * 3] + (position[1] - view[1]) * normals[triangle * 3 + 1] + (position[2] - view[2]) * normals[triangle * 3 + 2];
}

// Where the segment origin to point crosses the triangle, as a share of the segment, or -1 when it stays on one side
// of the plane or passes outside the triangle's edges.
function segmentCrossing(view, normals, triangle, origin, point) {
  const before = planeDistanceOf(view, normals, triangle, origin);
  const after = planeDistanceOf(view, normals, triangle, point);
  if (!((before >= 0 && after < 0) || (before <= 0 && after > 0))) return -1;
  const share = before / (before - after);
  for (let axis = 0; axis < 3; axis++) hit[axis] = origin[axis] + (point[axis] - origin[axis]) * share;
  const normalX = normals[triangle * 3];
  const normalY = normals[triangle * 3 + 1];
  const normalZ = normals[triangle * 3 + 2];
  for (let corner = 0; corner < 3; corner++) {
    const start = corner * 3;
    const end = ((corner + 1) % 3) * 3;
    const edgeX = view[end] - view[start];
    const edgeY = view[end + 1] - view[start + 1];
    const edgeZ = view[end + 2] - view[start + 2];
    const toX = hit[0] - view[start];
    const toY = hit[1] - view[start + 1];
    const toZ = hit[2] - view[start + 2];
    const turn = (edgeY * toZ - edgeZ * toY) * normalX + (edgeZ * toX - edgeX * toZ) * normalY + (edgeX * toY - edgeY * toX) * normalZ;
    if (turn < -OUTSIDE_EPSILON) return -1;
  }
  return share;
}

/**
 * Same contract as the ball, capsule and box pushes in cloth.js: move `point` out, write the outward normal, return
 * whether it moved. `origin` is where the particle stood before this substep: a move that crosses a triangle is put
 * back on the side it came from, so a thin wall cannot be passed. Without a crossing, a particle within the reach of
 * the surface is pushed along the line from its closest point.
 */
export function pushOutOfMesh(point, collider, thickness, normal, origin = point) {
  if (!collider.grid) {
    throw new TypeError("Cloth collider { kind: 'mesh' } must come from createMeshCollider(positions, triangles).");
  }
  const reach = thickness + collider.margin;
  const { grid, views, normals: faceNormals } = collider;
  if (!cellRangeOfSegment(grid, origin, point, reach)) return false;
  let crossingShare = Infinity;
  let crossingTriangle = -1;
  let nearestSquared = reach * reach;
  let nearestTriangle = -1;
  for (let z = cellFrom[2]; z <= cellTo[2]; z++) {
    for (let y = cellFrom[1]; y <= cellTo[1]; y++) {
      for (let x = cellFrom[0]; x <= cellTo[0]; x++) {
        for (const triangle of grid.lists[(z * grid.counts[1] + y) * grid.counts[0] + x]) {
          const view = views[triangle];
          const share = segmentCrossing(view, faceNormals, triangle, origin, point);
          if (share >= 0) {
            if (share < crossingShare) {
              crossingShare = share;
              crossingTriangle = triangle;
            }
            continue;
          }
          if (Math.abs(planeDistanceOf(view, faceNormals, triangle, point)) >= reach) continue;
          closestPointOnTriangle(point, view, closest);
          const squared = (point[0] - closest[0]) ** 2 + (point[1] - closest[1]) ** 2 + (point[2] - closest[2]) ** 2;
          if (squared < nearestSquared) {
            nearestSquared = squared;
            nearestTriangle = triangle;
            nearestPoint[0] = closest[0];
            nearestPoint[1] = closest[1];
            nearestPoint[2] = closest[2];
          }
        }
      }
    }
  }
  if (crossingTriangle >= 0) return putBackOnOriginSide(point, collider, crossingTriangle, crossingShare, origin, reach, normal);
  if (nearestTriangle < 0) return false;
  return pushAlongOffset(point, collider, nearestTriangle, origin, reach, normal);
}

function sideOfOrigin(collider, triangle, origin) {
  return planeDistanceOf(collider.views[triangle], collider.normals, triangle, origin) >= 0 ? 1 : -1;
}

function putBackOnOriginSide(point, collider, triangle, share, origin, reach, normal) {
  const side = sideOfOrigin(collider, triangle, origin);
  for (let axis = 0; axis < 3; axis++) {
    normal[axis] = collider.normals[triangle * 3 + axis] * side;
    point[axis] = origin[axis] + (point[axis] - origin[axis]) * share + normal[axis] * reach;
  }
  return true;
}

function pushAlongOffset(point, collider, triangle, origin, reach, normal) {
  const offsetX = point[0] - nearestPoint[0];
  const offsetY = point[1] - nearestPoint[1];
  const offsetZ = point[2] - nearestPoint[2];
  const distance = Math.hypot(offsetX, offsetY, offsetZ);
  if (distance > 1e-12) {
    normal[0] = offsetX / distance;
    normal[1] = offsetY / distance;
    normal[2] = offsetZ / distance;
  } else {
    const side = sideOfOrigin(collider, triangle, origin);
    for (let axis = 0; axis < 3; axis++) normal[axis] = collider.normals[triangle * 3 + axis] * side;
  }
  for (let axis = 0; axis < 3; axis++) {
    point[axis] = nearestPoint[axis] + normal[axis] * reach;
  }
  return true;
}

function pushOutOfBall(point, ball, thickness, normal) {
  const dx = point[0] - ball.center[0];
  const dy = point[1] - ball.center[1];
  const dz = point[2] - ball.center[2];
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const reach = ball.radius + thickness;
  if (distance >= reach) return false;
  if (distance > 1e-12) {
    normal[0] = dx / distance;
    normal[1] = dy / distance;
    normal[2] = dz / distance;
  } else {
    normal[0] = 0;
    normal[1] = 1;
    normal[2] = 0;
  }
  for (let axis = 0; axis < 3; axis++) {
    point[axis] = ball.center[axis] + normal[axis] * reach;
  }
  return true;
}

const capsuleBall = { center: [0, 0, 0], radius: 0 };

function pushOutOfCapsule(point, capsule, thickness, normal) {
  const { start, end } = capsule;
  const axisX = end[0] - start[0];
  const axisY = end[1] - start[1];
  const axisZ = end[2] - start[2];
  const lengthSquared = axisX * axisX + axisY * axisY + axisZ * axisZ;
  const along = (point[0] - start[0]) * axisX + (point[1] - start[1]) * axisY + (point[2] - start[2]) * axisZ;
  const fraction = lengthSquared > 0 ? Math.min(Math.max(along / lengthSquared, 0), 1) : 0;
  const centerX = start[0] + axisX * fraction;
  const centerY = start[1] + axisY * fraction;
  const centerZ = start[2] + axisZ * fraction;
  const reach = capsule.radius + thickness;
  const offsetX = point[0] - centerX;
  const offsetY = point[1] - centerY;
  const offsetZ = point[2] - centerZ;
  if (offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ >= reach * reach) return false;
  capsuleBall.center[0] = centerX;
  capsuleBall.center[1] = centerY;
  capsuleBall.center[2] = centerZ;
  capsuleBall.radius = capsule.radius;
  return pushOutOfBall(point, capsuleBall, thickness, normal);
}

function pushOutOfBox(point, box, thickness, normal) {
  const { center, axes, halfExtents } = box;
  const offset = [point[0] - center[0], point[1] - center[1], point[2] - center[2]];
  const local = axes.map(axis => offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]);
  const closest = local.map((value, index) => Math.min(Math.max(value, -halfExtents[index]), halfExtents[index]));
  const delta = local.map((value, index) => value - closest[index]);
  const distance = Math.hypot(...delta);
  const pushed = [...local];
  const localNormal = [0, 0, 0];
  if (distance > 1e-12) {
    if (distance >= thickness) return false;
    for (let index = 0; index < 3; index++) {
      localNormal[index] = delta[index] / distance;
      pushed[index] = closest[index] + localNormal[index] * thickness;
    }
  } else {
    let shallowest = 0;
    for (let index = 1; index < 3; index++) {
      if (halfExtents[index] - Math.abs(local[index]) < halfExtents[shallowest] - Math.abs(local[shallowest])) shallowest = index;
    }
    const sign = local[shallowest] >= 0 ? 1 : -1;
    localNormal[shallowest] = sign;
    pushed[shallowest] = sign * (halfExtents[shallowest] + thickness);
  }
  for (let axis = 0; axis < 3; axis++) {
    normal[axis] = 0;
    point[axis] = center[axis];
    for (let index = 0; index < 3; index++) {
      normal[axis] += axes[index][axis] * localNormal[index];
      point[axis] += axes[index][axis] * pushed[index];
    }
  }
  return true;
}

const PUSH_OUT = { ball: pushOutOfBall, capsule: pushOutOfCapsule, box: pushOutOfBox, mesh: pushOutOfMesh };
export const CLOTH_COLLIDER_KINDS = Object.freeze(Object.keys(PUSH_OUT));

export function collide(state, previous, colliders, thickness, friction, contactNormals, staticFriction = 0) {
  const { positions, inverseMasses, particleCount } = state;
  const point = [0, 0, 0];
  const normal = [0, 0, 0];
  const origin = [0, 0, 0];
  for (let particle = 0; particle < particleCount; particle++) {
    if (inverseMasses[particle] === 0) continue;
    const offset = particle * 3;
    origin[0] = previous[offset];
    origin[1] = previous[offset + 1];
    origin[2] = previous[offset + 2];
    point[0] = positions[offset];
    point[1] = positions[offset + 1];
    point[2] = positions[offset + 2];
    for (const collider of colliders) {
      const beforeX = point[0];
      const beforeY = point[1];
      const beforeZ = point[2];
      const touched = PUSH_OUT[collider.kind](point, collider, thickness, normal, origin);
      if (!touched) continue;
      if (contactNormals) {
        contactNormals[offset] = normal[0];
        contactNormals[offset + 1] = normal[1];
        contactNormals[offset + 2] = normal[2];
      }
      const travel = [point[0] - previous[offset], point[1] - previous[offset + 1], point[2] - previous[offset + 2]];
      const along = travel[0] * normal[0] + travel[1] * normal[1] + travel[2] * normal[2];
      const depth = Math.hypot(point[0] - beforeX, point[1] - beforeY, point[2] - beforeZ);
      const sideways = Math.hypot(travel[0] - along * normal[0], travel[1] - along * normal[1], travel[2] - along * normal[2]);
      const held = staticFriction > 0 && sideways <= staticFriction * depth;
      const grip = held ? 1 : friction;
      for (let axis = 0; axis < 3; axis++) {
        point[axis] -= (travel[axis] - along * normal[axis]) * grip;
      }
    }
    positions[offset] = point[0];
    positions[offset + 1] = point[1];
    positions[offset + 2] = point[2];
  }
}


/** Checks the sewing option and returns the springs, or null when there is none. */
export function createSewing(sewing, positions, particleCount, substeps) {
  if (sewing === undefined || sewing === null) return null;
  const { pairs, steps } = sewing;
  if (!Array.isArray(pairs) || pairs.length === 0 || pairs.length > SEWING_LIMITS.maxPairs) {
    throw new RangeError(`Cloth sewing.pairs must be a list of 1 to ${SEWING_LIMITS.maxPairs} [particle, particle] pairs; found ${Array.isArray(pairs) ? pairs.length : typeof pairs}.`);
  }
  if (!Number.isInteger(steps) || steps < 1 || steps > SEWING_LIMITS.maxSteps) {
    throw new RangeError(`Cloth sewing.steps must be a whole number of steps from 1 to ${SEWING_LIMITS.maxSteps}, over which the seam closes; found ${steps}.`);
  }
  const stiffness = sewing.stiffness ?? 0.5;
  if (!(stiffness > 0 && stiffness <= 1)) {
    throw new RangeError(`Cloth sewing.stiffness must be above 0 and at most 1; found ${stiffness}.`);
  }
  const firsts = new Int32Array(pairs.length);
  const seconds = new Int32Array(pairs.length);
  const startLengths = new Float64Array(pairs.length);
  const seen = new Set();
  pairs.forEach((pair, index) => {
    const [first, second] = pair ?? [];
    for (const particle of [first, second]) {
      if (!Number.isInteger(particle) || particle < 0 || particle >= particleCount) {
        throw new RangeError(`Cloth sewing pair ${index} uses particle ${particle}; the sheet has ${particleCount}. Pass whole particle numbers.`);
      }
    }
    if (first === second) throw new RangeError(`Cloth sewing pair ${index} joins particle ${first} to itself; pass two different particles.`);
    const key = `${Math.min(first, second)},${Math.max(first, second)}`;
    if (seen.has(key)) throw new RangeError(`Cloth sewing pair ${index} repeats particles ${first} and ${second}, in either order; list each pair once.`);
    seen.add(key);
    firsts[index] = first;
    seconds[index] = second;
    startLengths[index] = Math.hypot(
      positions[first * 3] - positions[second * 3],
      positions[first * 3 + 1] - positions[second * 3 + 1],
      positions[first * 3 + 2] - positions[second * 3 + 2],
    );
  });
  const totalSubsteps = steps * substeps;
  return {
    pairCount: pairs.length,
    // The share of the starting length that is left after `substepsDone` substeps; it reaches 0 at `steps` steps.
    remaining: substepsDone => Math.max(0, 1 - substepsDone / totalSubsteps),
    solve(positions, inverseMasses, remaining) {
      for (let pair = 0; pair < firsts.length; pair++) {
        const a = firsts[pair] * 3;
        const b = seconds[pair] * 3;
        const weight = inverseMasses[firsts[pair]] + inverseMasses[seconds[pair]];
        if (weight === 0) continue;
        const dx = positions[b] - positions[a];
        const dy = positions[b + 1] - positions[a + 1];
        const dz = positions[b + 2] - positions[a + 2];
        const length = Math.hypot(dx, dy, dz);
        if (length < 1e-12) continue;
        const scale = (length - startLengths[pair] * remaining) / length * stiffness / weight;
        const first = inverseMasses[firsts[pair]] * scale;
        const second = inverseMasses[seconds[pair]] * scale;
        positions[a] += dx * first;
        positions[a + 1] += dy * first;
        positions[a + 2] += dz * first;
        positions[b] -= dx * second;
        positions[b + 1] -= dy * second;
        positions[b + 2] -= dz * second;
      }
    },
  };
}

/** One 0 to 1 weight per particle, or null. A pin of weight 1 is the hard pin; a lower weight holds with that strength. */
export function checkPinWeights(weights, particleCount) {
  if (weights === undefined || weights === null) return null;
  if (weights.length !== particleCount) {
    throw new RangeError(`Cloth pinWeights has ${weights.length} numbers; pass one 0 to 1 weight per particle (${particleCount}).`);
  }
  for (let particle = 0; particle < particleCount; particle++) {
    if (!(weights[particle] >= 0 && weights[particle] <= 1)) {
      throw new RangeError(`Cloth pinWeights must all be between 0 and 1; particle ${particle} has ${weights[particle]}.`);
    }
  }
  return Float64Array.from(weights);
}

/** A pinned particle with a weight below 1 stays simulated; this is where it stands after a substep. */
export function isSoftPin(pinWeights, particle) {
  return pinWeights !== null && pinWeights[particle] < 1;
}

/** Blends each soft pin from its simulated position toward its target by its weight, once per substep. */
export function blendSoftPins(positions, pinned, pinWeights, pinTargets, stepStart, progress) {
  for (let particle = 0; particle < pinned.length; particle++) {
    if (!pinned[particle] || !isSoftPin(pinWeights, particle)) continue;
    const weight = pinWeights[particle];
    for (let axis = 0; axis < 3; axis++) {
      const index = particle * 3 + axis;
      const target = stepStart[index] + (pinTargets[index] - stepStart[index]) * progress;
      positions[index] += (target - positions[index]) * weight;
    }
  }
}
