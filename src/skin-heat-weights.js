import { mat4 } from 'gl-matrix';
import { computeSkinWeights } from './rig.js';
import { buildTriangleBvh, rayBoxDistance, traverseTriangleBvh } from './triangle-bvh.js';

// Skin weights by heat diffusion. For each bone j the surface weight w_j solves (L + M H) w_j = M H p_j, where L is the
// cotangent Laplacian with every triangle term clamped to zero or more, M the lumped vertex area, H = c / d^2 with d the
// distance to the nearest visible bone (0 where the mesh hides every bone) and p_j = 1 where bone j is that bone. Because
// L has zero row sums, the weights of all bones add to 1 wherever heat reaches. The area factor makes the heat term
// independent of the mesh density. Output layout is that of `computeSkinWeights` in rig.js (four slots per vertex).

const SLOTS = 4;
const MAX_VERTICES = 400_000;
const MAX_TRIANGLES = 800_000;
const MAX_BONES = 128;
// Vertices x bones x iteration cap. One unit costs about 0.03 microseconds, and a hidden vertex and bone pair about 4 microseconds (docs/skinning.md).
const MAX_SOLVER_WORK = 100_000_000;
const MAX_VISIBILITY_PAIRS = 500_000;
const DEFAULT_ITERATION_CAP = 300;
const DEFAULT_TOLERANCE = 1e-7;
const DEFAULT_MIN_WEIGHT = 0.01;
const MIN_DISTANCE_OF_SPAN = 1e-3;
const HIT_EPSILON = 1e-6;
const PARALLEL_EPSILON = 1e-12;
// About 30 ns per triangle visit, so one call stays near 5 s even when many triangles share one leaf.
const MAX_TRIANGLE_VISITS = 150_000_000;
const SOFTNESS_OF_SPAN = 0.02;
// A rig of zero-length bones at one point has span 0; the falloff ratio needs a positive softness.
const MIN_FALLBACK_SOFTNESS = 1e-9;
// Bones this close (relative) to the nearest visible one share the vertex equally, so a mirrored rig stays mirrored.
const TIE_TOLERANCE = 1e-6;
const OPTION_NAMES = ['heat', 'maxInfluences', 'minWeight', 'tolerance', 'maxIterations', 'maxWork', 'maxTriangleVisits'];

// The solver squares distances and multiplies three of them, so coordinates past this overflow to Infinity and give NaN weights.
const MAX_COORDINATE = 1e30;

function fail(message) {
  return new RangeError(`computeHeatSkinWeights: ${message}`);
}

function checkMesh(mesh) {
  if (!mesh || typeof mesh !== 'object') throw fail('mesh must be { positions, indices } with three values per vertex and three indices per triangle.');
  const { positions, indices } = mesh;
  if (!positions || !(positions.length > 0) || positions.length % 3 !== 0) throw fail('mesh.positions must hold three finite numbers per vertex (at least one vertex).');
  if (!indices || !(indices.length > 0) || indices.length % 3 !== 0) throw fail('mesh.indices must hold three vertex numbers per triangle (at least one triangle).');
  const vertexCount = positions.length / 3;
  const triangleCount = indices.length / 3;
  if (vertexCount > MAX_VERTICES) throw fail(`${vertexCount} vertices is over the limit of ${MAX_VERTICES}. Pass a mesh with fewer vertices, or bind a lower resolution copy.`);
  if (triangleCount > MAX_TRIANGLES) throw fail(`${triangleCount} triangles is over the limit of ${MAX_TRIANGLES}. Pass a mesh with fewer triangles.`);
  for (let index = 0; index < positions.length; index++) {
    if (!Number.isFinite(positions[index])) throw fail(`mesh.positions[${index}] is ${positions[index]}; every position must be a finite number.`);
    if (Math.abs(positions[index]) > MAX_COORDINATE) throw fail(`mesh.positions[${index}] is ${positions[index]}, past the limit of ${MAX_COORDINATE} where squared distances overflow; pass a mesh and rig in smaller units.`);
  }
  for (let index = 0; index < indices.length; index++) {
    const vertex = indices[index];
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) throw fail(`mesh.indices[${index}] is ${vertex}; it must be a whole number from 0 to ${vertexCount - 1}.`);
  }
  return { positions, indices, vertexCount, triangleCount };
}

function checkBones(bones) {
  if (!Array.isArray(bones) || bones.length === 0) throw fail('bones must be a non-empty array of { head: [x, y, z], tail: [x, y, z] } in the same space as the mesh.');
  if (bones.length > MAX_BONES) throw fail(`${bones.length} bones is over the limit of ${MAX_BONES}. Pass fewer bones.`);
  return bones.map((bone, index) => {
    for (const end of ['head', 'tail']) {
      const point = bone?.[end];
      if (!point || point.length !== 3 || !Array.from(point).every(Number.isFinite)) throw fail(`bones[${index}].${end} must be three finite numbers [x, y, z].`);
      if (Array.from(point).some(coordinate => Math.abs(coordinate) > MAX_COORDINATE)) throw fail(`bones[${index}].${end} has a coordinate past the limit of ${MAX_COORDINATE} where squared distances overflow; pass a mesh and rig in smaller units.`);
    }
    return { head: Array.from(bone.head), tail: Array.from(bone.tail) };
  });
}

function checkNumber(name, value, fallback, minimum, maximum, whole) {
  const chosen = value ?? fallback;
  const valid = Number.isFinite(chosen) && chosen >= minimum && chosen <= maximum && (!whole || Number.isInteger(chosen));
  if (!valid) throw fail(`${name} must be ${whole ? 'a whole number' : 'a number'} from ${minimum} to ${maximum}; got ${JSON.stringify(value)}.`);
  return chosen;
}

function checkOptions(options) {
  if (!options || typeof options !== 'object') throw fail('options must be an object or left out.');
  for (const name of Object.keys(options)) {
    if (!OPTION_NAMES.includes(name)) throw fail(`unknown option ${JSON.stringify(name)}. Options are ${OPTION_NAMES.join(', ')}.`);
  }
  return {
    heat: checkNumber('heat', options.heat, 1, 1e-6, 1e6, false),
    maxInfluences: checkNumber('maxInfluences', options.maxInfluences, SLOTS, 1, SLOTS, true),
    minWeight: checkNumber('minWeight', options.minWeight, DEFAULT_MIN_WEIGHT, 0, 0.5, false),
    tolerance: checkNumber('tolerance', options.tolerance, DEFAULT_TOLERANCE, 1e-12, 1e-2, false),
    maxIterations: checkNumber('maxIterations', options.maxIterations, DEFAULT_ITERATION_CAP, 1, 5000, true),
    maxWork: checkNumber('maxWork', options.maxWork, MAX_SOLVER_WORK, 1, MAX_SOLVER_WORK, true),
    maxTriangleVisits: checkNumber('maxTriangleVisits', options.maxTriangleVisits, MAX_TRIANGLE_VISITS, 1, MAX_TRIANGLE_VISITS, true),
  };
}

function refuseOversizedCall(vertexCount, boneCount, settings) {
  const pairs = vertexCount * boneCount;
  if (pairs > MAX_VISIBILITY_PAIRS) {
    throw fail(`${vertexCount} vertices x ${boneCount} bones is ${pairs} pairs, over the limit of ${MAX_VISIBILITY_PAIRS}. Lower the vertex count or the bone count.`);
  }
  const work = pairs * settings.maxIterations;
  if (work > settings.maxWork) {
    throw fail(`estimated solver work ${work} (${vertexCount} vertices x ${boneCount} bones x ${settings.maxIterations} iterations) is over the limit of ${settings.maxWork}. Lower the vertex count, the bone count or maxIterations.`);
  }
  return work;
}

function spanOf(bones) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { head, tail } of bones) {
    for (const point of [head, tail]) {
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], point[axis]);
        high[axis] = Math.max(high[axis], point[axis]);
      }
    }
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
}

function nearestPointOnBone(positions, vertex, bone, out) {
  const px = positions[vertex * 3];
  const py = positions[vertex * 3 + 1];
  const pz = positions[vertex * 3 + 2];
  const dx = bone.tail[0] - bone.head[0];
  const dy = bone.tail[1] - bone.head[1];
  const dz = bone.tail[2] - bone.head[2];
  const lengthSquared = dx * dx + dy * dy + dz * dz;
  const along = lengthSquared === 0 ? 0 : ((px - bone.head[0]) * dx + (py - bone.head[1]) * dy + (pz - bone.head[2]) * dz) / lengthSquared;
  const clamped = Math.min(1, Math.max(0, along));
  out[0] = bone.head[0] + dx * clamped;
  out[1] = bone.head[1] + dy * clamped;
  out[2] = bone.head[2] + dz * clamped;
  return Math.hypot(out[0] - px, out[1] - py, out[2] - pz);
}

// Moller-Trumbore on the segment origin + t * direction, t in (0, 1). Triangles that own the origin vertex are skipped.
function segmentHitsTriangle(positions, indices, triangle, vertex, origin, direction) {
  const cornerA = indices[triangle * 3];
  const cornerB = indices[triangle * 3 + 1];
  const cornerC = indices[triangle * 3 + 2];
  if (cornerA === vertex || cornerB === vertex || cornerC === vertex) return false;
  const ax = positions[cornerA * 3];
  const ay = positions[cornerA * 3 + 1];
  const az = positions[cornerA * 3 + 2];
  const e1x = positions[cornerB * 3] - ax;
  const e1y = positions[cornerB * 3 + 1] - ay;
  const e1z = positions[cornerB * 3 + 2] - az;
  const e2x = positions[cornerC * 3] - ax;
  const e2y = positions[cornerC * 3 + 1] - ay;
  const e2z = positions[cornerC * 3 + 2] - az;
  const px = direction[1] * e2z - direction[2] * e2y;
  const py = direction[2] * e2x - direction[0] * e2z;
  const pz = direction[0] * e2y - direction[1] * e2x;
  const determinant = e1x * px + e1y * py + e1z * pz;
  // Relative to the edge and segment lengths, so a mesh at any scale keeps its blocking triangles.
  const scaleSquared = (e1x * e1x + e1y * e1y + e1z * e1z) * (e2x * e2x + e2y * e2y + e2z * e2z) * (direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]);
  if (determinant * determinant <= PARALLEL_EPSILON * PARALLEL_EPSILON * scaleSquared) return false;
  const inverse = 1 / determinant;
  const tx = origin[0] - ax;
  const ty = origin[1] - ay;
  const tz = origin[2] - az;
  const u = (tx * px + ty * py + tz * pz) * inverse;
  if (u < -1e-9 || u > 1 + 1e-9) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (direction[0] * qx + direction[1] * qy + direction[2] * qz) * inverse;
  if (v < -1e-9 || u + v > 1 + 1e-9) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inverse;
  return t > HIT_EPSILON && t < 1 - HIT_EPSILON;
}

function segmentIsBlocked(bvh, vertex, origin, direction, budget) {
  const { positions, indices } = bvh;
  return traverseTriangleBvh(
    bvh,
    (bounds, offset) => rayBoxDistance(origin, direction, bounds, offset),
    score => score <= 1,
    triangle => {
      budget.visits++;
      if (budget.visits > budget.limit) {
        throw fail(`the visibility tests visited over ${budget.limit} triangles. Triangles that overlap in one place cannot be split by the hierarchy: remove duplicate triangles or pass fewer vertices or bones.`);
      }
      return segmentHitsTriangle(positions, indices, triangle, vertex, origin, direction);
    },
  );
}

/** Per vertex the nearest bone it can see (-1 for none) and the distance to it. Costs one BVH segment query per bone tried. */
function findVisibleBones(bvh, positions, vertexCount, bones, minimumDistance, referenced, maxTriangleVisits) {
  const budget = { visits: 0, limit: maxTriangleVisits };
  const owner = new Int32Array(vertexCount).fill(-1);
  const ties = new Map();
  const distance = new Float64Array(vertexCount);
  const boneDistance = new Float64Array(bones.length);
  const nearestPoints = bones.map(() => [0, 0, 0]);
  const order = bones.map((_, bone) => bone);
  const origin = [0, 0, 0];
  const direction = [0, 0, 0];
  let blockedBoneTests = 0;
  let tieLimit = -1;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    // A vertex in no triangle never heats anything: skip its queries (it takes the distance fallback).
    if (!referenced[vertex]) continue;
    origin[0] = positions[vertex * 3];
    origin[1] = positions[vertex * 3 + 1];
    origin[2] = positions[vertex * 3 + 2];
    for (let bone = 0; bone < bones.length; bone++) boneDistance[bone] = nearestPointOnBone(positions, vertex, bones[bone], nearestPoints[bone]);
    order.sort((first, second) => boneDistance[first] - boneDistance[second] || first - second);
    const tied = [];
    for (const bone of order) {
      if (owner[vertex] >= 0 && boneDistance[bone] > tieLimit) break;
      const point = nearestPoints[bone];
      direction[0] = point[0] - origin[0];
      direction[1] = point[1] - origin[1];
      direction[2] = point[2] - origin[2];
      if (boneDistance[bone] > 0 && segmentIsBlocked(bvh, vertex, origin, direction, budget)) {
        blockedBoneTests++;
        continue;
      }
      if (owner[vertex] < 0) {
        owner[vertex] = bone;
        distance[vertex] = Math.max(boneDistance[bone], minimumDistance);
        tieLimit = boneDistance[bone] + Math.max(boneDistance[bone], minimumDistance) * TIE_TOLERANCE;
      }
      tied.push(bone);
    }
    tieLimit = -1;
    if (tied.length > 1) ties.set(vertex, tied);
  }
  return { owner, ties, distance, blockedBoneTests, triangleVisits: budget.visits };
}

function cornerCotangent(positions, apex, first, second) {
  const ux = positions[first * 3] - positions[apex * 3];
  const uy = positions[first * 3 + 1] - positions[apex * 3 + 1];
  const uz = positions[first * 3 + 2] - positions[apex * 3 + 2];
  const vx = positions[second * 3] - positions[apex * 3];
  const vy = positions[second * 3 + 1] - positions[apex * 3 + 1];
  const vz = positions[second * 3 + 2] - positions[apex * 3 + 2];
  const crossLength = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  if (crossLength < 1e-18) return { cotangent: 0, area: 0 };
  return { cotangent: Math.max(0, (ux * vx + uy * vy + uz * vz) / crossLength), area: crossLength / 2 };
}

/** Clamped cotangent weights as a sorted CSR matrix, with the lumped vertex areas and the triangle-connected components. */
function buildSurfaceOperator(positions, indices, vertexCount) {
  const edgeWeights = new Map();
  const area = new Float64Array(vertexCount);
  const parent = Int32Array.from({ length: vertexCount }, (_, vertex) => vertex);
  const find = vertex => {
    let root = vertex;
    while (parent[root] !== root) root = parent[root];
    while (parent[vertex] !== root) [parent[vertex], vertex] = [root, parent[vertex]];
    return root;
  };
  const addWeight = (first, second, weight) => {
    if (first === second || weight === 0) return;
    const key = Math.min(first, second) * vertexCount + Math.max(first, second);
    edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + weight);
  };
  for (let triangle = 0; triangle < indices.length / 3; triangle++) {
    const corners = [indices[triangle * 3], indices[triangle * 3 + 1], indices[triangle * 3 + 2]];
    for (let corner = 0; corner < 3; corner++) {
      const apex = corners[corner];
      const first = corners[(corner + 1) % 3];
      const second = corners[(corner + 2) % 3];
      const { cotangent, area: triangleArea } = cornerCotangent(positions, apex, first, second);
      addWeight(first, second, cotangent / 2);
      if (corner === 0) {
        for (const vertex of corners) area[vertex] += triangleArea / 3;
      }
    }
    parent[find(corners[1])] = find(corners[0]);
    parent[find(corners[2])] = find(corners[0]);
  }
  const rowCounts = new Int32Array(vertexCount + 1);
  for (const key of edgeWeights.keys()) {
    rowCounts[Math.floor(key / vertexCount) + 1]++;
    rowCounts[(key % vertexCount) + 1]++;
  }
  for (let vertex = 0; vertex < vertexCount; vertex++) rowCounts[vertex + 1] += rowCounts[vertex];
  const columns = new Int32Array(rowCounts[vertexCount]);
  const values = new Float64Array(rowCounts[vertexCount]);
  const fill = rowCounts.slice(0, vertexCount);
  const laplacianDiagonal = new Float64Array(vertexCount);
  for (const [key, weight] of edgeWeights) {
    const low = Math.floor(key / vertexCount);
    const high = key % vertexCount;
    columns[fill[low]] = high;
    values[fill[low]++] = -weight;
    columns[fill[high]] = low;
    values[fill[high]++] = -weight;
    laplacianDiagonal[low] += weight;
    laplacianDiagonal[high] += weight;
  }
  const component = Int32Array.from({ length: vertexCount }, (_, vertex) => find(vertex));
  return { rowStart: rowCounts, columns, values, laplacianDiagonal, area, component };
}

function multiply(operator, diagonal, input, output) {
  const { rowStart, columns, values } = operator;
  for (let row = 0; row < output.length; row++) {
    let sum = diagonal[row] * input[row];
    for (let entry = rowStart[row]; entry < rowStart[row + 1]; entry++) sum += values[entry] * input[columns[entry]];
    output[row] = sum;
  }
}

/** Jacobi-preconditioned conjugate gradient from a zero start. Stops at relative residual `tolerance` or `maxIterations`. */
function solvePreconditioned(operator, diagonal, rhs, tolerance, maxIterations) {
  const count = rhs.length;
  const solution = new Float64Array(count);
  const residual = Float64Array.from(rhs);
  const preconditioned = new Float64Array(count);
  const direction = new Float64Array(count);
  const product = new Float64Array(count);
  let rhsNorm = 0;
  for (let index = 0; index < count; index++) rhsNorm += rhs[index] * rhs[index];
  rhsNorm = Math.sqrt(rhsNorm);
  if (rhsNorm === 0) return { solution, iterations: 0, residual: 0 };
  let rho = 0;
  for (let index = 0; index < count; index++) {
    preconditioned[index] = residual[index] / diagonal[index];
    direction[index] = preconditioned[index];
    rho += residual[index] * preconditioned[index];
  }
  let iterations = 0;
  let residualNorm = rhsNorm;
  while (iterations < maxIterations && residualNorm > tolerance * rhsNorm) {
    multiply(operator, operator.systemDiagonal, direction, product);
    let curvature = 0;
    for (let index = 0; index < count; index++) curvature += direction[index] * product[index];
    if (!(curvature > 0)) break;
    const step = rho / curvature;
    let squared = 0;
    let nextRho = 0;
    for (let index = 0; index < count; index++) {
      solution[index] += step * direction[index];
      residual[index] -= step * product[index];
      squared += residual[index] * residual[index];
      preconditioned[index] = residual[index] / diagonal[index];
      nextRho += residual[index] * preconditioned[index];
    }
    residualNorm = Math.sqrt(squared);
    const beta = nextRho / rho;
    rho = nextRho;
    for (let index = 0; index < count; index++) direction[index] = preconditioned[index] + beta * direction[index];
    iterations++;
  }
  return { solution, iterations, residual: residualNorm / rhsNorm };
}

function pickInfluences(weightsByBone, vertex, boneCount, settings) {
  const candidates = [];
  for (let bone = 0; bone < boneCount; bone++) {
    const weight = weightsByBone[bone][vertex];
    if (weight > 0) candidates.push([bone, weight]);
  }
  candidates.sort((first, second) => second[1] - first[1] || first[0] - second[0]);
  const kept = candidates.slice(0, settings.maxInfluences).filter(([, weight], slot) => slot === 0 || weight >= settings.minWeight);
  const total = kept.reduce((sum, [, weight]) => sum + weight, 0);
  return { kept, total };
}

/**
 * Skin weights by heat diffusion on the mesh surface. `mesh` is { positions, indices } (triangles) and `bones` are
 * { head, tail } segments in the same space. Returns the layout of `computeSkinWeights`: { indices, weights, boneTotals,
 * unweighted } with four slots per vertex, heaviest first, plus `report`: { vertices, bones, fallbackVertices (indices
 * weighted by bone distance because no bone can see their mesh island), unreferencedVertices (in no triangle, also weighted
 * by bone distance), hiddenBoneTests, triangleVisits, solves: [{ bone, iterations,
 * residual }], unconverged, work }. Options: `heat` (c, default 1), `maxInfluences` (1 to 4), `minWeight` (default 0.01),
 * `tolerance` (relative residual, default 1e-7), `maxIterations` (default 300), `maxWork` and `maxTriangleVisits` (lower the refusal caps).
 * Cost: one BVH segment query per vertex and bone tried, then one solve per bone (iterations x vertices x about 7).
 */
export function computeHeatSkinWeights(mesh, bones, options = {}) {
  const { positions, indices, vertexCount } = checkMesh(mesh);
  const segments = checkBones(bones);
  const settings = checkOptions(options);
  const work = refuseOversizedCall(vertexCount, segments.length, settings);
  const span = spanOf(segments);
  const bvh = buildTriangleBvh(positions, indices);
  const referenced = new Uint8Array(vertexCount);
  for (let index = 0; index < indices.length; index++) referenced[indices[index]] = 1;
  const visible = findVisibleBones(bvh, positions, vertexCount, segments, Math.max(span, 1e-9) * MIN_DISTANCE_OF_SPAN, referenced, settings.maxTriangleVisits);
  const operator = buildSurfaceOperator(positions, indices, vertexCount);
  const heatsComponent = new Uint8Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (visible.owner[vertex] >= 0) heatsComponent[operator.component[vertex]] = 1;
  }
  const solvable = Uint8Array.from({ length: vertexCount }, (_, vertex) => referenced[vertex] && heatsComponent[operator.component[vertex]]);
  const systemDiagonal = new Float64Array(vertexCount);
  const heatTerm = new Float64Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (!solvable[vertex]) {
      systemDiagonal[vertex] = 1;
      continue;
    }
    if (visible.owner[vertex] >= 0) heatTerm[vertex] = settings.heat * operator.area[vertex] / (visible.distance[vertex] ** 2);
    systemDiagonal[vertex] = operator.laplacianDiagonal[vertex] + heatTerm[vertex];
    // A zero diagonal (a vertex of only zero-area triangles) would divide by zero in the preconditioner and poison every solve.
    if (!(systemDiagonal[vertex] > 0)) {
      solvable[vertex] = 0;
      systemDiagonal[vertex] = 1;
    }
  }
  operator.systemDiagonal = systemDiagonal;
  const weightsByBone = [];
  const solves = [];
  for (let bone = 0; bone < segments.length; bone++) {
    const rhs = new Float64Array(vertexCount);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const tied = visible.ties.get(vertex);
      if (tied) {
        if (tied.includes(bone)) rhs[vertex] = heatTerm[vertex] / tied.length;
      } else if (visible.owner[vertex] === bone) {
        rhs[vertex] = heatTerm[vertex];
      }
    }
    const { solution, iterations, residual } = solvePreconditioned(operator, systemDiagonal, rhs, settings.tolerance, settings.maxIterations);
    weightsByBone.push(solution);
    solves.push({ bone, iterations, residual });
  }
  let fallback = null;
  const result = {
    indices: new Uint16Array(vertexCount * SLOTS),
    weights: new Float32Array(vertexCount * SLOTS),
    boneTotals: new Float64Array(segments.length),
    unweighted: [],
  };
  const fallbackVertices = [];
  const unreferencedVertices = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const { kept, total } = solvable[vertex] ? pickInfluences(weightsByBone, vertex, segments.length, settings) : { kept: [], total: 0 };
    if (!(total > 0)) {
      (referenced[vertex] ? fallbackVertices : unreferencedVertices).push(vertex);
      fallback ??= fallbackWeights(positions, segments, span, settings);
      pruneFallback(fallback, vertex, settings.minWeight).forEach(([bone, weight], slot) => {
        result.indices[vertex * SLOTS + slot] = bone;
        result.weights[vertex * SLOTS + slot] = weight;
        result.boneTotals[bone] += weight;
      });
      continue;
    }
    kept.forEach(([bone, weight], slot) => {
      result.indices[vertex * SLOTS + slot] = bone;
      result.weights[vertex * SLOTS + slot] = weight / total;
      result.boneTotals[bone] += weight / total;
    });
  }
  const report = {
    vertices: vertexCount,
    bones: segments.length,
    fallbackVertices,
    unreferencedVertices,
    hiddenBoneTests: visible.blockedBoneTests,
    triangleVisits: visible.triangleVisits,
    solves,
    unconverged: solves.filter(({ iterations, residual }) => residual > settings.tolerance).length,
    work,
  };
  return { ...result, report };
}

function fallbackWeights(positions, segments, span, settings) {
  return computeSkinWeights({
    positions,
    meshMatrix: mat4.create(),
    segments,
    maxInfluences: settings.maxInfluences,
    maxDistance: Infinity,
    softness: Math.max(span * SOFTNESS_OF_SPAN, MIN_FALLBACK_SOFTNESS),
  });
}

// Keeps the heaviest influence and drops the others under minWeight, then scales the rest to 1, as the solved weights are.
function pruneFallback(fallback, vertex, minWeight) {
  const slots = [];
  for (let slot = 0; slot < SLOTS; slot++) {
    const weight = fallback.weights[vertex * SLOTS + slot];
    if (weight > 0 && (slots.length === 0 || weight >= minWeight)) slots.push([fallback.indices[vertex * SLOTS + slot], weight]);
  }
  const total = slots.reduce((sum, [, weight]) => sum + weight, 0);
  return slots.map(([bone, weight]) => [bone, total > 0 ? weight / total : weight]);
}
