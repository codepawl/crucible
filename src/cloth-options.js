// Cloth options that sit beside the solver in cloth.js: a triangle mesh collider, sewing and pin weights.
// Everything here is deterministic: cells and pairs are visited in a fixed order and nothing uses random numbers.

import { closestPointOnTriangle, triangleNormal } from './triangle-math.js';

export const MESH_COLLIDER_LIMITS = Object.freeze({
  maxTriangles: 20000,
  maxCellsPerAxis: 48,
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
 * A particle that went deeper than one grid cell (about the mesh size over the cube root of its triangle count) in a
 * single substep is not found, so keep the cloth speed and substep length small next to the mesh.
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
  const perAxis = Math.min(MESH_COLLIDER_LIMITS.maxCellsPerAxis, Math.max(1, Math.ceil(Math.cbrt(triangleCount / 2))));
  const cellSize = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    cellSize[axis] = Math.max((upper[axis] - lower[axis]) / perAxis, 1e-6);
  }
  const lists = Array.from({ length: perAxis ** 3 }, () => []);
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
    const from = minimum.map((value, axis) => cellOf(value, lower[axis], cellSize[axis], perAxis));
    const to = maximum.map((value, axis) => cellOf(value, lower[axis], cellSize[axis], perAxis));
    for (let z = from[2]; z <= to[2]; z++) {
      for (let y = from[1]; y <= to[1]; y++) {
        for (let x = from[0]; x <= to[0]; x++) lists[(z * perAxis + y) * perAxis + x].push(triangle);
      }
    }
  }
  return { lower, upper, cellSize, perAxis, lists, reach: Math.max(...cellSize) };
}

function cellOf(value, lower, size, perAxis) {
  return Math.min(Math.max(Math.floor((value - lower) / size), 0), perAxis - 1);
}

const closest = [0, 0, 0];

function nearestTriangle(point, collider, searchRadius) {
  const { lower, upper, cellSize, perAxis, lists } = collider.grid;
  const from = [0, 0, 0];
  const to = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    if (point[axis] < lower[axis] - searchRadius || point[axis] > upper[axis] + searchRadius) return -1;
    from[axis] = cellOf(point[axis] - searchRadius, lower[axis], cellSize[axis], perAxis);
    to[axis] = cellOf(point[axis] + searchRadius, lower[axis], cellSize[axis], perAxis);
  }
  let best = -1;
  let bestSquared = Infinity;
  const bestPoint = [0, 0, 0];
  for (let z = from[2]; z <= to[2]; z++) {
    for (let y = from[1]; y <= to[1]; y++) {
      for (let x = from[0]; x <= to[0]; x++) {
        for (const triangle of lists[(z * perAxis + y) * perAxis + x]) {
          closestPointOnTriangle(point, collider.views[triangle], closest);
          const squared = (point[0] - closest[0]) ** 2 + (point[1] - closest[1]) ** 2 + (point[2] - closest[2]) ** 2;
          if (squared < bestSquared) {
            bestSquared = squared;
            best = triangle;
            bestPoint[0] = closest[0];
            bestPoint[1] = closest[1];
            bestPoint[2] = closest[2];
          }
        }
      }
    }
  }
  closest[0] = bestPoint[0];
  closest[1] = bestPoint[1];
  closest[2] = bestPoint[2];
  return best;
}

/** Same contract as the ball, capsule and box pushes in cloth.js: move `point` out, write the outward normal, return whether it moved. */
export function pushOutOfMesh(point, collider, thickness, normal) {
  if (!collider.grid) {
    throw new TypeError("Cloth collider { kind: 'mesh' } must come from createMeshCollider(positions, triangles).");
  }
  const reach = thickness + collider.margin;
  const triangle = nearestTriangle(point, collider, reach + collider.grid.reach);
  if (triangle < 0) return false;
  const faceX = collider.normals[triangle * 3];
  const faceY = collider.normals[triangle * 3 + 1];
  const faceZ = collider.normals[triangle * 3 + 2];
  const offsetX = point[0] - closest[0];
  const offsetY = point[1] - closest[1];
  const offsetZ = point[2] - closest[2];
  const distance = Math.hypot(offsetX, offsetY, offsetZ);
  const outside = offsetX * faceX + offsetY * faceY + offsetZ * faceZ >= -OUTSIDE_EPSILON;
  if (outside && distance >= reach) return false;
  const useOffset = outside && distance > 1e-12;
  normal[0] = useOffset ? offsetX / distance : faceX;
  normal[1] = useOffset ? offsetY / distance : faceY;
  normal[2] = useOffset ? offsetZ / distance : faceZ;
  for (let axis = 0; axis < 3; axis++) {
    point[axis] = closest[axis] + normal[axis] * reach;
  }
  return true;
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
  pairs.forEach((pair, index) => {
    const [first, second] = pair ?? [];
    for (const particle of [first, second]) {
      if (!Number.isInteger(particle) || particle < 0 || particle >= particleCount) {
        throw new RangeError(`Cloth sewing pair ${index} uses particle ${particle}; the sheet has ${particleCount}. Pass whole particle numbers.`);
      }
    }
    if (first === second) throw new RangeError(`Cloth sewing pair ${index} joins particle ${first} to itself; pass two different particles.`);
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
