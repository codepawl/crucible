import { createMeshData, DOMAINS } from './mesh-data.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { cornerCycles, cornerFaces, edgeCornerTable, UnionFind } from './mesh-topology.js';
import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { requireFiniteInRange } from './modeling-limits.js';

/** The gap between islands, as a share of the square: NaN gives non-finite uv and 0.5 or more leaves no room. */
export const MAX_UV_MARGIN = 0.2;
export const UV_UNWRAP_METHODS = Object.freeze(['conformal', 'angle_based', 'semantic']);
export const UV_PACK_SHAPES = Object.freeze(['aabb', 'convex', 'concave']);
export const UV_ROTATION_METHODS = Object.freeze(['none', 'axis_aligned', 'cardinal', 'any']);

export function requireUvMargin(functionName, margin) {
  requireFiniteInRange(functionName, 'margin', margin, 0, MAX_UV_MARGIN);
}

let uvUnwrapAccelerator = null;
let semanticUvAccelerator = null;

/** Registers an optional accelerator for `unwrapUv`, returning null to fall back to JavaScript. */
export function setUvUnwrapAccelerator(accelerator) {
  uvUnwrapAccelerator = typeof accelerator === 'function' ? accelerator : null;
}

/** Registers the semantic auto-seam UV accelerator (`method: 'semantic'`). */
export function setSemanticUvAccelerator(accelerator) {
  semanticUvAccelerator = typeof accelerator === 'function' ? accelerator : null;
}

// Automatic UV unwrapping: seams from an edge rule, extra cuts until every island is a disk, least-squares conformal
// maps (LSCM, the "Conformal" method Blender offers) solved per island, area normalisation for an even texel density,
// and shelf packing into the unit square.

const MAX_CUT_ROUNDS = 8;
const MAX_SOLVER_ITERATIONS = 4000;

const subtract = (first, second) => [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
const cross = (first, second) => [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
const length = vector => Math.hypot(vector[0], vector[1], vector[2]);
const normalize = vector => {
  const size = length(vector);
  return size === 0 ? [0, 0, 0] : [vector[0] / size, vector[1] / size, vector[2] / size];
};

function positionOf(mesh, vertex) {
  return [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
}

/**
 * Corner groups that share one UV vertex (corners of one mesh vertex joined across uncut edges) and faces grouped
 * into islands (faces joined across uncut edges). Edges with other than two consistently wound faces always cut.
 */
function groupsAndIslands(mesh, seam, table, nextCorner, facesOfCorners) {
  const corners = new UnionFind(mesh.cornerCount);
  const faces = new UnionFind(mesh.faceCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (seam[edge] || table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const first = table.edgeCorners[table.edgeOffsets[edge]];
    const second = table.edgeCorners[table.edgeOffsets[edge] + 1];
    if (mesh.cornerVertices[first] === mesh.cornerVertices[second]) continue;
    corners.union(first, nextCorner[second]);
    corners.union(nextCorner[first], second);
    faces.union(facesOfCorners[first], facesOfCorners[second]);
  }
  const islandOfRoot = new Map();
  const islands = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    const root = faces.find(face);
    if (!islandOfRoot.has(root)) {
      islandOfRoot.set(root, islands.length);
      islands.push({ faces: [] });
    }
    islands[islandOfRoot.get(root)].faces.push(face);
  }
  return { corners, islands };
}

/** UV vertices, uncut interior edges and boundary loops of one island. */
function describeIsland(mesh, island, corners, nextCorner, seam) {
  const localOf = new Map();
  const vertexOfLocal = [];
  const cornerLocal = new Map();
  const edgeUses = new Map();
  const interiorEdges = new Set();
  for (const face of island.faces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const root = corners.find(corner);
      if (!localOf.has(root)) {
        localOf.set(root, vertexOfLocal.length);
        vertexOfLocal.push(mesh.cornerVertices[corner]);
      }
      cornerLocal.set(corner, localOf.get(root));
    }
  }
  for (const face of island.faces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const from = cornerLocal.get(corner);
      const to = cornerLocal.get(nextCorner[corner]);
      const key = from < to ? `${from},${to}` : `${to},${from}`;
      edgeUses.set(key, (edgeUses.get(key) ?? 0) + 1);
      if (!seam[mesh.cornerEdges[corner]]) interiorEdges.add(mesh.cornerEdges[corner]);
    }
  }
  const boundaryNeighbours = new Map();
  for (const [key, uses] of edgeUses) {
    if (uses !== 1) continue;
    const [from, to] = key.split(',').map(Number);
    if (!boundaryNeighbours.has(from)) boundaryNeighbours.set(from, []);
    if (!boundaryNeighbours.has(to)) boundaryNeighbours.set(to, []);
    boundaryNeighbours.get(from).push(to);
    boundaryNeighbours.get(to).push(from);
  }
  const loops = [];
  const visited = new Set();
  for (const start of boundaryNeighbours.keys()) {
    if (visited.has(start)) continue;
    const loop = [];
    const stack = [start];
    visited.add(start);
    while (stack.length) {
      const vertex = stack.pop();
      loop.push(vertex);
      for (const neighbour of boundaryNeighbours.get(vertex)) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          stack.push(neighbour);
        }
      }
    }
    loops.push(loop);
  }
  const euler = vertexOfLocal.length - edgeUses.size + island.faces.length;
  return { localOf, vertexOfLocal, cornerLocal, interiorEdges, loops, euler, isDisk: loops.length === 1 && euler === 1 };
}

class MinHeap {
  constructor() {
    this.keys = [];
    this.items = [];
  }

  get size() {
    return this.keys.length;
  }

  push(key, item) {
    let index = this.keys.length;
    this.keys.push(key);
    this.items.push(item);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.swap(index, parent);
      index = parent;
    }
  }

  pop() {
    const top = [this.keys[0], this.items[0]];
    const lastKey = this.keys.pop();
    const lastItem = this.items.pop();
    if (this.keys.length) {
      this.keys[0] = lastKey;
      this.items[0] = lastItem;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < this.keys.length && this.keys[left] < this.keys[smallest]) smallest = left;
        if (right < this.keys.length && this.keys[right] < this.keys[smallest]) smallest = right;
        if (smallest === index) break;
        this.swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  }

  swap(first, second) {
    [this.keys[first], this.keys[second]] = [this.keys[second], this.keys[first]];
    [this.items[first], this.items[second]] = [this.items[second], this.items[first]];
  }
}

/** Shortest path along the given edges from any source vertex to any target vertex (Dijkstra by edge length). */
function shortestPath(mesh, edges, sources, targets) {
  const neighbours = new Map();
  for (const edge of edges) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const distance = length(subtract(positionOf(mesh, first), positionOf(mesh, second)));
    if (!neighbours.has(first)) neighbours.set(first, []);
    if (!neighbours.has(second)) neighbours.set(second, []);
    neighbours.get(first).push({ vertex: second, edge, distance });
    neighbours.get(second).push({ vertex: first, edge, distance });
  }
  const best = new Map();
  const previous = new Map();
  const queue = new MinHeap();
  for (const source of sources) {
    best.set(source, 0);
    queue.push(0, source);
  }
  while (queue.size) {
    const [distance, vertex] = queue.pop();
    if (distance > best.get(vertex)) continue;
    if (targets.has(vertex) && !sources.has(vertex)) {
      const path = [];
      let current = vertex;
      while (previous.has(current)) {
        const step = previous.get(current);
        path.push(step.edge);
        current = step.from;
      }
      return { path, end: vertex };
    }
    for (const next of neighbours.get(vertex) ?? []) {
      const candidate = distance + next.distance;
      if (candidate < (best.get(next.vertex) ?? Infinity)) {
        best.set(next.vertex, candidate);
        previous.set(next.vertex, { from: vertex, edge: next.edge });
        queue.push(candidate, next.vertex);
      }
    }
  }
  return null;
}

/** Vertex farthest (along the given edges) from a start vertex. */
function farthestVertex(mesh, edges, start) {
  const all = new Set();
  for (const edge of edges) {
    all.add(mesh.edgeVertices[edge * 2]);
    all.add(mesh.edgeVertices[edge * 2 + 1]);
  }
  let farthest = start;
  let farthestDistance = -1;
  for (const vertex of all) {
    const distance = length(subtract(positionOf(mesh, vertex), positionOf(mesh, start)));
    if (distance > farthestDistance) {
      farthestDistance = distance;
      farthest = vertex;
    }
  }
  return farthest;
}

/**
 * Add cuts until every island is a disk: islands with several boundary loops get a cut along the shortest path
 * joining two loops; closed islands get a slit between two far-apart vertices. Returns the number of edges added.
 */
function cutToDisks(mesh, seam, table, nextCorner, facesOfCorners) {
  let added = 0;
  for (let round = 0; round < MAX_CUT_ROUNDS; round++) {
    const { corners, islands } = groupsAndIslands(mesh, seam, table, nextCorner, facesOfCorners);
    let changed = false;
    for (const island of islands) {
      const description = describeIsland(mesh, island, corners, nextCorner, seam);
      if (description.isDisk || !description.interiorEdges.size) continue;
      let path = null;
      if (description.loops.length >= 2) {
        const sources = new Set(description.loops[0].map(local => description.vertexOfLocal[local]));
        const targets = new Set(description.loops.slice(1).flat().map(local => description.vertexOfLocal[local]));
        path = shortestPath(mesh, description.interiorEdges, sources, targets);
      } else if (description.loops.length === 0) {
        const anyVertex = description.vertexOfLocal[0];
        const first = farthestVertex(mesh, description.interiorEdges, anyVertex);
        const second = farthestVertex(mesh, description.interiorEdges, first);
        path = shortestPath(mesh, description.interiorEdges, new Set([first]), new Set([second]));
      }
      if (!path || !path.path.length) continue;
      for (const edge of path.path) {
        if (!seam[edge]) {
          seam[edge] = 1;
          added++;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return added;
}

/**
 * Least squares by conjugate gradients on the normal equations (CGLS), starting from x. Rows are compressed:
 * rowOffsets, columns and values. Columns are scaled by their norms first (Jacobi preconditioning).
 */
function solveLeastSquares({ rowOffsets, columns, values }, columnCount, rightSide, x) {
  const rowCount = rowOffsets.length - 1;
  const columnScale = new Float64Array(columnCount);
  for (let entry = 0; entry < values.length; entry++) columnScale[columns[entry]] += values[entry] * values[entry];
  for (let column = 0; column < columnCount; column++) columnScale[column] = columnScale[column] > 0 ? 1 / Math.sqrt(columnScale[column]) : 0;
  const scaled = new Float64Array(values.length);
  for (let entry = 0; entry < values.length; entry++) scaled[entry] = values[entry] * columnScale[columns[entry]];
  const multiply = (vector, result) => {
    for (let row = 0; row < rowCount; row++) {
      let sum = 0;
      for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) sum += scaled[entry] * vector[columns[entry]];
      result[row] = sum;
    }
  };
  const multiplyTransposed = (vector, result) => {
    result.fill(0);
    for (let row = 0; row < rowCount; row++) {
      const value = vector[row];
      for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) result[columns[entry]] += scaled[entry] * value;
    }
  };
  const squaredNorm = vector => {
    let sum = 0;
    for (let index = 0; index < vector.length; index++) sum += vector[index] * vector[index];
    return sum;
  };
  // Solve for y = x / scale.
  const y = new Float64Array(columnCount);
  for (let column = 0; column < columnCount; column++) y[column] = columnScale[column] > 0 ? x[column] / columnScale[column] : 0;
  const residual = new Float64Array(rowCount);
  multiply(y, residual);
  for (let row = 0; row < rowCount; row++) residual[row] = rightSide[row] - residual[row];
  const gradient = new Float64Array(columnCount);
  multiplyTransposed(residual, gradient);
  const direction = Float64Array.from(gradient);
  const step = new Float64Array(rowCount);
  let gamma = squaredNorm(gradient);
  const tolerance = gamma * 1e-16;
  for (let iteration = 0; iteration < MAX_SOLVER_ITERATIONS && gamma > tolerance && gamma > 0; iteration++) {
    multiply(direction, step);
    const stepNorm = squaredNorm(step);
    if (stepNorm === 0) break;
    const alpha = gamma / stepNorm;
    for (let column = 0; column < columnCount; column++) y[column] += alpha * direction[column];
    for (let row = 0; row < rowCount; row++) residual[row] -= alpha * step[row];
    multiplyTransposed(residual, gradient);
    const nextGamma = squaredNorm(gradient);
    const beta = nextGamma / gamma;
    for (let column = 0; column < columnCount; column++) direction[column] = gradient[column] + beta * direction[column];
    gamma = nextGamma;
  }
  for (let column = 0; column < columnCount; column++) x[column] = y[column] * columnScale[column];
  return x;
}

/** Project island vertices onto the plane of the island's area-weighted normal (counter-clockwise from the front). */
function planarProjection(mesh, description, triangles, normal) {
  const reference = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const tangent = normalize(cross(reference, normal));
  const bitangent = cross(normal, tangent);
  return description.vertexOfLocal.map(vertex => {
    const point = positionOf(mesh, vertex);
    return [dot(point, tangent), dot(point, bitangent)];
  });
}

function reconstructLscm(description, initial, triangles, pinned, localTriangles) {
  const count = initial.length;
  const columnOf = new Int32Array(count * 2).fill(-1);
  let columns = 0;
  for (let local = 0; local < count; local++) {
    if (pinned.has(local)) continue;
    columnOf[local * 2] = columns++;
    columnOf[local * 2 + 1] = columns++;
  }
  const rowOffsets = [0];
  const rowColumns = [];
  const rowValues = [];
  const rightSide = [];
  const pushRow = (entries, constant) => {
    for (const [column, value] of entries) {
      rowColumns.push(column);
      rowValues.push(value);
    }
    rowOffsets.push(rowColumns.length);
    rightSide.push(constant);
  };
  for (const [vertices, localCoords, weight] of localTriangles) {
    if (!Number.isFinite(weight) || weight <= 0) continue;
    // W_j = (x_{j+2} - x_{j+1}) + i (y_{j+2} - y_{j+1}); sum_j W_j (u_j + i v_j) = 0 for a conformal map.
    const real = [];
    const imaginary = [];
    let realConstant = 0;
    let imaginaryConstant = 0;
    for (let index = 0; index < 3; index++) {
      const next = localCoords[(index + 1) % 3];
      const after = localCoords[(index + 2) % 3];
      const wReal = (after[0] - next[0]) * weight;
      const wImaginary = (after[1] - next[1]) * weight;
      const vertex = vertices[index];
      if (pinned.has(vertex)) {
        const [u, v] = pinned.get(vertex);
        realConstant += wReal * u - wImaginary * v;
        imaginaryConstant += wImaginary * u + wReal * v;
      } else {
        real.push([columnOf[vertex * 2], wReal], [columnOf[vertex * 2 + 1], -wImaginary]);
        imaginary.push([columnOf[vertex * 2], wImaginary], [columnOf[vertex * 2 + 1], wReal]);
      }
    }
    pushRow(real, -realConstant);
    pushRow(imaginary, -imaginaryConstant);
  }
  const x = new Float64Array(columns);
  for (let local = 0; local < count; local++) {
    if (columnOf[local * 2] === -1) continue;
    x[columnOf[local * 2]] = initial[local][0];
    x[columnOf[local * 2 + 1]] = initial[local][1];
  }
  const rows = { rowOffsets: Int32Array.from(rowOffsets), columns: Int32Array.from(rowColumns), values: Float64Array.from(rowValues) };
  solveLeastSquares(rows, columns, rightSide, x);
  return initial.map((point, local) => pinned.has(local) ? pinned.get(local) : [x[columnOf[local * 2]], x[columnOf[local * 2 + 1]]]);
}

function selectConformalPins(mesh, description, initial) {
  const boundary = description.loops[0];
  let pinA = boundary[0];
  let pinB = boundary[0];
  let widest = -1;
  for (const first of boundary) {
    for (const second of boundary) {
      const distance = length(subtract(positionOf(mesh, description.vertexOfLocal[first]), positionOf(mesh, description.vertexOfLocal[second])));
      if (distance > widest) {
        widest = distance;
        pinA = first;
        pinB = second;
      }
    }
    if (boundary.length > 400) break;
  }
  if (pinA === pinB && initial.length >= 2) pinB = pinA === 0 ? 1 : 0;
  return new Map([[pinA, initial[pinA]], [pinB, initial[pinB]]]);
}

function cornerAngle3d(edgeA, edgeB) {
  const lengthA = length(edgeA);
  const lengthB = length(edgeB);
  if (lengthA <= 1e-12 || lengthB <= 1e-12) return Math.PI / 3;
  const cosine = Math.max(-1, Math.min(1, dot(edgeA, edgeB) / (lengthA * lengthB)));
  return Math.max(1e-4, Math.min(Math.PI - 1e-4, Math.acos(cosine)));
}

function solveAbfAngles(mesh, description, triangles) {
  const triangleCount = triangles.length;
  if (!triangleCount) return null;
  const boundarySet = new Set(description.loops[0]);
  const interiorIndex = new Int32Array(description.vertexOfLocal.length).fill(-1);
  let interiorCount = 0;
  for (let local = 0; local < description.vertexOfLocal.length; local++) {
    if (!boundarySet.has(local)) interiorIndex[local] = interiorCount++;
  }
  const rawAngles = new Array(triangleCount);
  const doubleAreas = new Float64Array(triangleCount);
  const angleSums = new Float64Array(interiorCount);
  const interiorCorners = Array.from({ length: interiorCount }, () => []);
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    const [vertex0, vertex1, vertex2] = triangles[triangleIndex];
    const point0 = positionOf(mesh, description.vertexOfLocal[vertex0]);
    const point1 = positionOf(mesh, description.vertexOfLocal[vertex1]);
    const point2 = positionOf(mesh, description.vertexOfLocal[vertex2]);
    const doubleArea = length(cross(subtract(point1, point0), subtract(point2, point0)));
    if (doubleArea <= 1e-18) return null;
    doubleAreas[triangleIndex] = doubleArea;
    const angle0 = cornerAngle3d(subtract(point1, point0), subtract(point2, point0));
    const angle1 = cornerAngle3d(subtract(point0, point1), subtract(point2, point1));
    const angle2 = cornerAngle3d(subtract(point0, point2), subtract(point1, point2));
    const total = angle0 + angle1 + angle2;
    rawAngles[triangleIndex] = [angle0 * Math.PI / total, angle1 * Math.PI / total, angle2 * Math.PI / total];
    for (let cornerInTriangle = 0; cornerInTriangle < 3; cornerInTriangle++) {
      const interiorId = interiorIndex[triangles[triangleIndex][cornerInTriangle]];
      if (interiorId !== -1) {
        angleSums[interiorId] += rawAngles[triangleIndex][cornerInTriangle];
        interiorCorners[interiorId].push([triangleIndex, cornerInTriangle]);
      }
    }
  }
  if (interiorCount === 0) return { angles: rawAngles, doubleAreas };
  const angleCount = triangleCount * 3;
  const beta = new Float64Array(angleCount);
  const invWeight = new Float64Array(angleCount);
  const alpha = new Float64Array(angleCount);
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    for (let cornerInTriangle = 0; cornerInTriangle < 3; cornerInTriangle++) {
      const flatIndex = triangleIndex * 3 + cornerInTriangle;
      const interiorId = interiorIndex[triangles[triangleIndex][cornerInTriangle]];
      const raw = rawAngles[triangleIndex][cornerInTriangle];
      const scaled = interiorId !== -1 && angleSums[interiorId] > 1e-12 ? raw * (2 * Math.PI / angleSums[interiorId]) : raw;
      beta[flatIndex] = Math.max(1e-4, Math.min(Math.PI - 1e-4, scaled));
      invWeight[flatIndex] = beta[flatIndex] * beta[flatIndex] * 0.5;
      alpha[flatIndex] = beta[flatIndex];
    }
  }
  const rowCount = triangleCount + interiorCount * 2;
  for (let step = 0; step < 12; step++) {
    const rowOffsets = [0];
    const rowColumns = [];
    const rowValues = [];
    const residual = new Float64Array(rowCount);
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
      const base = triangleIndex * 3;
      rowColumns.push(base, base + 1, base + 2);
      rowValues.push(1, 1, 1);
      residual[triangleIndex] = Math.PI - (alpha[base] + alpha[base + 1] + alpha[base + 2]);
      rowOffsets.push(rowColumns.length);
    }
    for (let interiorId = 0; interiorId < interiorCount; interiorId++) {
      let sumAngles = 0;
      for (const [triangleIndex, cornerInTriangle] of interiorCorners[interiorId]) {
        const col = triangleIndex * 3 + cornerInTriangle;
        rowColumns.push(col);
        rowValues.push(1);
        sumAngles += alpha[col];
      }
      residual[triangleCount + interiorId * 2] = 2 * Math.PI - sumAngles;
      rowOffsets.push(rowColumns.length);
      let logSineSum = 0;
      for (const [triangleIndex, cornerInTriangle] of interiorCorners[interiorId]) {
        const leftCol = triangleIndex * 3 + (cornerInTriangle + 1) % 3;
        const rightCol = triangleIndex * 3 + (cornerInTriangle + 2) % 3;
        logSineSum += Math.log(Math.sin(alpha[leftCol])) - Math.log(Math.sin(alpha[rightCol]));
        rowColumns.push(leftCol, rightCol);
        rowValues.push(
          Math.max(-1e4, Math.min(1e4, Math.cos(alpha[leftCol]) / Math.sin(alpha[leftCol]))),
          -Math.max(-1e4, Math.min(1e4, Math.cos(alpha[rightCol]) / Math.sin(alpha[rightCol]))),
        );
      }
      residual[triangleCount + interiorId * 2 + 1] = -logSineSum;
      rowOffsets.push(rowColumns.length);
    }
    let normSq = 0;
    for (let row = 0; row < rowCount; row++) normSq += residual[row] * residual[row];
    if (normSq < 1e-14) break;
    const gradient = new Float64Array(angleCount);
    for (let index = 0; index < angleCount; index++) gradient[index] = (alpha[index] - beta[index]) / invWeight[index];
    const rightSide = new Float64Array(rowCount);
    const diag = new Float64Array(rowCount);
    for (let row = 0; row < rowCount; row++) {
      let dotProduct = 0;
      let diagSum = 1e-9;
      for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) {
        const col = rowColumns[entry];
        const value = rowValues[entry];
        dotProduct += value * (alpha[col] - beta[col]);
        diagSum += value * value * invWeight[col];
      }
      rightSide[row] = -(residual[row] + dotProduct);
      diag[row] = 1 / diagSum;
    }
    const lambda = new Float64Array(rowCount);
    const cgResidual = Float64Array.from(rightSide);
    const cgZ = new Float64Array(rowCount);
    let rz = 0;
    for (let row = 0; row < rowCount; row++) {
      cgZ[row] = cgResidual[row] * diag[row];
      rz += cgResidual[row] * cgZ[row];
    }
    const cgP = Float64Array.from(cgZ);
    const scratch = new Float64Array(angleCount);
    const ap = new Float64Array(rowCount);
    const cgTol = rz * 1e-16 + 1e-24;
    for (let cgIter = 0; cgIter < 400 && rz > cgTol; cgIter++) {
      scratch.fill(0);
      for (let row = 0; row < rowCount; row++) {
        const pValue = cgP[row];
        if (!pValue) continue;
        for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) scratch[rowColumns[entry]] += rowValues[entry] * pValue;
      }
      for (let index = 0; index < angleCount; index++) scratch[index] *= invWeight[index];
      let pap = 0;
      for (let row = 0; row < rowCount; row++) {
        let sum = 1e-9 * cgP[row];
        for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) sum += rowValues[entry] * scratch[rowColumns[entry]];
        ap[row] = sum;
        pap += cgP[row] * sum;
      }
      if (pap <= 0) break;
      const stepAlpha = rz / pap;
      let nextRz = 0;
      for (let row = 0; row < rowCount; row++) {
        lambda[row] += stepAlpha * cgP[row];
        cgResidual[row] -= stepAlpha * ap[row];
        cgZ[row] = cgResidual[row] * diag[row];
        nextRz += cgResidual[row] * cgZ[row];
      }
      const stepBeta = nextRz / rz;
      for (let row = 0; row < rowCount; row++) cgP[row] = cgZ[row] + stepBeta * cgP[row];
      rz = nextRz;
    }
    for (let row = 0; row < rowCount; row++) {
      const lam = lambda[row];
      for (let entry = rowOffsets[row]; entry < rowOffsets[row + 1]; entry++) gradient[rowColumns[entry]] += rowValues[entry] * lam;
    }
    const deltaAlpha = new Float64Array(angleCount);
    let maxStep = 1;
    for (let index = 0; index < angleCount; index++) {
      const delta = -invWeight[index] * gradient[index];
      if (!Number.isFinite(delta)) return null;
      deltaAlpha[index] = delta;
      if (delta < -1e-12) maxStep = Math.min(maxStep, Math.max(0, (1e-4 - alpha[index]) / delta) * 0.99);
      else if (delta > 1e-12) maxStep = Math.min(maxStep, Math.max(0, (Math.PI - 1e-4 - alpha[index]) / delta) * 0.99);
    }
    if (maxStep < 1e-6) break;
    for (let index = 0; index < angleCount; index++) alpha[index] = Math.max(1e-4, Math.min(Math.PI - 1e-4, alpha[index] + maxStep * deltaAlpha[index]));
  }
  const outAngles = new Array(triangleCount);
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex++) {
    const base = triangleIndex * 3;
    outAngles[triangleIndex] = [alpha[base], alpha[base + 1], alpha[base + 2]];
  }
  return { angles: outAngles, doubleAreas };
}

/** Least-squares conformal or ABF++ map of one disk island; returns [u, v] per local vertex. */
function conformalMap(mesh, description, triangles, normal, method = 'conformal') {
  const initial = planarProjection(mesh, description, triangles, normal);
  const count = initial.length;
  if (count < 3 || !description.isDisk) return initial;
  const pinned = selectConformalPins(mesh, description, initial);
  const local3d = [];
  for (const [first, second, third] of triangles) {
    const pointA = positionOf(mesh, description.vertexOfLocal[first]);
    const pointB = positionOf(mesh, description.vertexOfLocal[second]);
    const pointC = positionOf(mesh, description.vertexOfLocal[third]);
    const edgeAB = subtract(pointB, pointA);
    const edgeAC = subtract(pointC, pointA);
    const sideLength = length(edgeAB);
    const doubleArea = length(cross(edgeAB, edgeAC));
    if (sideLength === 0 || doubleArea === 0) continue;
    local3d.push([[first, second, third], [[0, 0], [sideLength, 0], [dot(edgeAC, edgeAB) / sideLength, doubleArea / sideLength]], 1 / Math.sqrt(doubleArea)]);
  }
  const conformal = reconstructLscm(description, initial, triangles, pinned, local3d);
  if (method !== 'angle_based') return conformal;
  const abf = solveAbfAngles(mesh, description, triangles);
  if (!abf) return conformal;
  const localAbf = triangles.map((vertices, index) => {
    const [angle0, angle1, angle2] = abf.angles[index];
    const doubleArea = abf.doubleAreas[index];
    const ratio = Math.sin(angle1) / Math.max(Math.sin(angle2), 1e-8);
    const scale = Math.sqrt(doubleArea / Math.max(ratio * Math.sin(angle0), 1e-8));
    return [vertices, [[0, 0], [scale, 0], [scale * ratio * Math.cos(angle0), scale * ratio * Math.sin(angle0)]], 1 / Math.sqrt(doubleArea)];
  });
  const abfPoints = reconstructLscm(description, initial, triangles, pinned, localAbf);
  if (abfPoints.some(([u, v]) => !Number.isFinite(u) || !Number.isFinite(v))) return conformal;
  const countFlipped = pts => {
    let total = 0;
    for (const [first, second, third] of triangles) total += signedArea2d(pts[first], pts[second], pts[third]);
    const sign = total < 0 ? -1 : 1;
    let flips = 0;
    for (const [first, second, third] of triangles) if (signedArea2d(pts[first], pts[second], pts[third]) * sign < 0) flips++;
    return flips;
  };
  return countFlipped(abfPoints) <= countFlipped(conformal) ? abfPoints : conformal;
}

function convexHull(points) {
  const sorted = [...points].sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const turn = (origin, first, second) => (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
  const lower = [];
  for (const point of sorted) {
    while (lower.length >= 2 && turn(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && turn(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function minAreaBoxAngle(points) {
  const hull = convexHull(points);
  if (hull.length < 2) return 0;
  let bestAngle = 0;
  let bestArea = Infinity;
  for (let index = 0; index < hull.length; index++) {
    const next = hull[(index + 1) % hull.length];
    const angle = -Math.atan2(next[1] - hull[index][1], next[0] - hull[index][0]);
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    let minimumX = Infinity;
    let maximumX = -Infinity;
    let minimumY = Infinity;
    let maximumY = -Infinity;
    for (const [x, y] of hull) {
      const rotatedX = x * cosine - y * sine;
      const rotatedY = x * sine + y * cosine;
      minimumX = Math.min(minimumX, rotatedX);
      maximumX = Math.max(maximumX, rotatedX);
      minimumY = Math.min(minimumY, rotatedY);
      maximumY = Math.max(maximumY, rotatedY);
    }
    const area = (maximumX - minimumX) * (maximumY - minimumY);
    if (area < bestArea) {
      bestArea = area;
      bestAngle = angle;
    }
  }
  return bestAngle;
}

function rotatePoints2d(points, angle) {
  if (Math.abs(angle) <= 1e-12) return points.map(([x, y]) => [x, y]);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return points.map(([x, y]) => [x * cosine - y * sine, x * sine + y * cosine]);
}

/** Rotate island coordinates so their bounding box has the least area (tested along every hull edge). */
function rotateToSmallestBox(points) {
  return rotatePoints2d(points, minAreaBoxAngle(points));
}

export function bounds2d(points) {
  let minimumX = Infinity;
  let maximumX = -Infinity;
  let minimumY = Infinity;
  let maximumY = -Infinity;
  for (const [x, y] of points) {
    minimumX = Math.min(minimumX, x);
    maximumX = Math.max(maximumX, x);
    minimumY = Math.min(minimumY, y);
    maximumY = Math.max(maximumY, y);
  }
  return { minimumX, minimumY, width: maximumX - minimumX, height: maximumY - minimumY };
}

function signedArea2d(first, second, third) {
  return ((second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])) / 2;
}

function triangleArea3d(mesh, description, [first, second, third]) {
  const pointA = positionOf(mesh, description.vertexOfLocal[first]);
  const toB = subtract(positionOf(mesh, description.vertexOfLocal[second]), pointA);
  const toC = subtract(positionOf(mesh, description.vertexOfLocal[third]), pointA);
  return length(cross(toB, toC)) / 2;
}

/**
 * Flatten one island: conformal map (or a planar projection when it is not a disk), facing up, scaled so its UV area
 * equals its surface area, rotated to its smallest box. Reports flipped triangles and area distortion.
 */
function flattenIsland(mesh, island, context) {
  const { corners, nextCorner, seam, faceNormal, faceArea, triangleCorners, trianglesOfFace, method = 'conformal', rotationMethod = 'axis_aligned' } = context;
  const description = describeIsland(mesh, island, corners, nextCorner, seam);
  const triangles = [];
  const normalSum = [0, 0, 0];
  let area = 0;
  for (const face of island.faces) {
    area += faceArea[face];
    for (let axis = 0; axis < 3; axis++) normalSum[axis] += faceNormal[face * 3 + axis] * faceArea[face];
    for (const triangle of trianglesOfFace.get(face) ?? []) {
      triangles.push([0, 1, 2].map(offset => description.cornerLocal.get(triangleCorners[triangle * 3 + offset])));
    }
  }
  let points = conformalMap(mesh, description, triangles, normalize(normalSum), method);
  let uvArea = 0;
  for (const [first, second, third] of triangles) uvArea += signedArea2d(points[first], points[second], points[third]);
  if (uvArea < 0) {
    points = points.map(([u, v]) => [-u, v]);
    uvArea = -uvArea;
  }
  const scaleToArea = uvArea > 0 ? Math.sqrt(area / uvArea) : 1;
  points = points.map(([u, v]) => [u * scaleToArea, v * scaleToArea]);
  if (rotationMethod === 'axis_aligned' || rotationMethod === 'any') points = rotateToSmallestBox(points);
  let flipped = 0;
  let distortion = 0;
  for (const triangle of triangles) {
    const area2d = signedArea2d(points[triangle[0]], points[triangle[1]], points[triangle[2]]);
    const area3d = triangleArea3d(mesh, description, triangle);
    if (area2d < 0) flipped++;
    if (area3d > 0) distortion += Math.abs(Math.abs(area2d) / area3d - 1) * area3d;
  }
  return {
    island, description, triangles, points, area, flipped,
    distortion: area > 0 ? distortion / area : 0,
    box: bounds2d(points),
  };
}

/** Shelf layout of island boxes for one row width: offsets per island and the overall extent. */
function shelfLayout(placed, rowWidth, gap) {
  const offsets = [];
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  let layoutWidth = 0;
  for (const item of placed) {
    if (cursorX > 0 && cursorX + item.box.width > rowWidth) {
      cursorX = 0;
      cursorY += rowHeight + gap;
      rowHeight = 0;
    }
    offsets.push([cursorX - item.box.minimumX, cursorY - item.box.minimumY]);
    cursorX += item.box.width + gap;
    rowHeight = Math.max(rowHeight, item.box.height);
    layoutWidth = Math.max(layoutWidth, cursorX - gap);
  }
  return { offsets, extent: Math.max(layoutWidth, cursorY + rowHeight, 1e-12) };
}

function pointToSegmentDistSq2d(point, segmentA, segmentB) {
  const edgeX = segmentB[0] - segmentA[0];
  const edgeY = segmentB[1] - segmentA[1];
  const lengthSq = edgeX * edgeX + edgeY * edgeY;
  if (lengthSq <= 1e-24) return (point[0] - segmentA[0]) ** 2 + (point[1] - segmentA[1]) ** 2;
  const param = Math.max(0, Math.min(1, ((point[0] - segmentA[0]) * edgeX + (point[1] - segmentA[1]) * edgeY) / lengthSq));
  return (point[0] - (segmentA[0] + param * edgeX)) ** 2 + (point[1] - (segmentA[1] + param * edgeY)) ** 2;
}

function segmentsIntersect2d(firstA, firstB, secondA, secondB) {
  const orient = (origin, p1, p2) => (p1[0] - origin[0]) * (p2[1] - origin[1]) - (p1[1] - origin[1]) * (p2[0] - origin[0]);
  const d1 = orient(secondA, secondB, firstA);
  const d2 = orient(secondA, secondB, firstB);
  const d3 = orient(firstA, firstB, secondA);
  const d4 = orient(firstA, firstB, secondB);
  if (((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12))
    && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12))) return true;
  const onSegment = (p1, p2, r) => r[0] >= Math.min(p1[0], p2[0]) - 1e-12 && r[0] <= Math.max(p1[0], p2[0]) + 1e-12
    && r[1] >= Math.min(p1[1], p2[1]) - 1e-12 && r[1] <= Math.max(p1[1], p2[1]) + 1e-12;
  return (Math.abs(d1) <= 1e-12 && onSegment(secondA, secondB, firstA))
    || (Math.abs(d2) <= 1e-12 && onSegment(secondA, secondB, firstB))
    || (Math.abs(d3) <= 1e-12 && onSegment(firstA, firstB, secondA))
    || (Math.abs(d4) <= 1e-12 && onSegment(firstA, firstB, secondB));
}

function segmentDistanceSq2d(firstA, firstB, secondA, secondB) {
  if (segmentsIntersect2d(firstA, firstB, secondA, secondB)) return 0;
  return Math.min(
    pointToSegmentDistSq2d(firstA, secondA, secondB),
    pointToSegmentDistSq2d(firstB, secondA, secondB),
    pointToSegmentDistSq2d(secondA, firstA, firstB),
    pointToSegmentDistSq2d(secondB, firstA, firstB),
  );
}

function pointInTriangle2dExact(point, tri) {
  const sign = (p0, p1, p2) => (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
  const s0 = sign(tri[0], tri[1], point);
  const s1 = sign(tri[1], tri[2], point);
  const s2 = sign(tri[2], tri[0], point);
  return !((s0 < -1e-12 || s1 < -1e-12 || s2 < -1e-12) && (s0 > 1e-12 || s1 > 1e-12 || s2 > 1e-12));
}

function trianglesSeparated2d(triA, triB, offsetA, offsetB, gap, gapSq) {
  const a = triA.map(([x, y]) => [x + offsetA[0], y + offsetA[1]]);
  const b = triB.map(([x, y]) => [x + offsetB[0], y + offsetB[1]]);
  if (Math.max(a[0][0], a[1][0], a[2][0]) + gap <= Math.min(b[0][0], b[1][0], b[2][0])) return true;
  if (Math.max(b[0][0], b[1][0], b[2][0]) + gap <= Math.min(a[0][0], a[1][0], a[2][0])) return true;
  if (Math.max(a[0][1], a[1][1], a[2][1]) + gap <= Math.min(b[0][1], b[1][1], b[2][1])) return true;
  if (Math.max(b[0][1], b[1][1], b[2][1]) + gap <= Math.min(a[0][1], a[1][1], a[2][1])) return true;
  for (let i = 0; i < 3; i++) {
    if (pointInTriangle2dExact(a[i], b) || pointInTriangle2dExact(b[i], a)) return false;
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (segmentDistanceSq2d(a[i], a[(i + 1) % 3], b[j], b[(j + 1) % 3]) < gapSq) return false;
    }
  }
  return true;
}

function convexPolygonsSeparated2d(hullA, hullB, offsetA, offsetB, gap, gapSq) {
  if (hullA.length < 3 || hullB.length < 3) return true;
  const shiftedA = hullA.map(([x, y]) => [x + offsetA[0], y + offsetA[1]]);
  const shiftedB = hullB.map(([x, y]) => [x + offsetB[0], y + offsetB[1]]);
  const projectGap = (poly1, poly2, normalX, normalY) => {
    let min1 = Infinity; let max1 = -Infinity;
    for (const [x, y] of poly1) { const projection = x * normalX + y * normalY; if (projection < min1) min1 = projection; if (projection > max1) max1 = projection; }
    let min2 = Infinity; let max2 = -Infinity;
    for (const [x, y] of poly2) { const projection = x * normalX + y * normalY; if (projection < min2) min2 = projection; if (projection > max2) max2 = projection; }
    return Math.max(min2 - max1, min1 - max2);
  };
  let satSeparated = false;
  for (const [source, other] of [[shiftedA, shiftedB], [shiftedB, shiftedA]]) {
    for (let i = 0; i < source.length; i++) {
      const next = source[(i + 1) % source.length];
      const edgeX = next[0] - source[i][0];
      const edgeY = next[1] - source[i][1];
      const len = Math.hypot(edgeX, edgeY);
      if (len <= 1e-12) continue;
      const axisGap = projectGap(source, other, -edgeY / len, edgeX / len);
      if (axisGap >= gap) return true;
      if (axisGap > 0) satSeparated = true;
    }
  }
  if (!satSeparated) return false;
  if (gap <= 1e-12) return true;
  for (let i = 0; i < shiftedA.length; i++) {
    for (let j = 0; j < shiftedB.length; j++) {
      if (segmentDistanceSq2d(shiftedA[i], shiftedA[(i + 1) % shiftedA.length], shiftedB[j], shiftedB[(j + 1) % shiftedB.length]) < gapSq) return false;
    }
  }
  return true;
}

function buildRotatedExactCandidate(points, triangleIndices, angle, shape) {
  const rotated = rotatePoints2d(points, angle);
  const box = bounds2d(rotated);
  const normalized = rotated.map(([x, y]) => [x - box.minimumX, y - box.minimumY]);
  const hull = shape === 'convex' ? convexHull(normalized) : [];
  const triangles = shape === 'concave'
    ? triangleIndices
      .map(([first, second, third]) => [normalized[first], normalized[second], normalized[third]])
      .filter(tri => Math.abs(signedArea2d(tri[0], tri[1], tri[2])) > 1e-14)
    : [];
  return { points: normalized, width: box.width, height: box.height, hull, triangles };
}

function exactIslandClear(placed, candidate, offset, side, gap, gapSq, shape) {
  if (offset[0] < -1e-9 || offset[1] < -1e-9 || offset[0] + candidate.width > side + 1e-9 || offset[1] + candidate.height > side + 1e-9) return false;
  for (const existing of placed) {
    if (offset[0] + candidate.width + gap <= existing.offset[0]
      || existing.offset[0] + existing.candidate.width + gap <= offset[0]
      || offset[1] + candidate.height + gap <= existing.offset[1]
      || existing.offset[1] + existing.candidate.height + gap <= offset[1]) continue;
    if (shape === 'convex') {
      if (!convexPolygonsSeparated2d(candidate.hull, existing.candidate.hull, offset, existing.offset, gap, gapSq)) return false;
    } else {
      for (const triA of candidate.triangles) {
        for (const triB of existing.candidate.triangles) {
          if (!trianglesSeparated2d(triA, triB, offset, existing.offset, gap, gapSq)) return false;
        }
      }
    }
  }
  return true;
}

function tryPackExactSquare(islandRotations, order, side, gap, shape) {
  const gapSq = gap * gap;
  const placed = [];
  const chosen = new Array(islandRotations.length);
  for (const index of order) {
    let pick = null;
    for (const candidate of islandRotations[index]) {
      const clampX = Math.max(0, side - candidate.width);
      const clampY = Math.max(0, side - candidate.height);
      if (side - candidate.width < -1e-9 || side - candidate.height < -1e-9) continue;
      const xAnchors = [0, clampX];
      const yAnchors = [0, clampY];
      for (const existing of placed) {
        const pushX = existing.offset[0] + existing.candidate.width + gap;
        const pushY = existing.offset[1] + existing.candidate.height + gap;
        if (pushX <= clampX + 1e-9) xAnchors.push(Math.min(pushX, clampX));
        if (pushY <= clampY + 1e-9) yAnchors.push(Math.min(pushY, clampY));
        const exStride = Math.max(1, Math.floor(existing.candidate.points.length / 16));
        for (let ei = 0; ei < existing.candidate.points.length; ei += exStride) {
          const nextX = existing.offset[0] + existing.candidate.points[ei][0] + gap;
          const nextY = existing.offset[1] + existing.candidate.points[ei][1] + gap;
          if (nextX >= 0 && nextX <= clampX) xAnchors.push(nextX);
          if (nextY >= 0 && nextY <= clampY) yAnchors.push(nextY);
        }
      }
      for (let step = 0; step <= 24; step++) {
        xAnchors.push((step / 24) * clampX);
        yAnchors.push((step / 24) * clampY);
      }
      const minSpacing = Math.max(side / 44, 1e-5);
      const dedupAnchors = values => {
        values.sort((a, b) => a - b);
        const out = [];
        for (const value of values) {
          if (!out.length || Math.abs(value - out.at(-1)) > minSpacing) out.push(value);
        }
        return out;
      };
      const uniqueX = dedupAnchors(xAnchors);
      const uniqueY = dedupAnchors(yAnchors);
      for (const y of uniqueY) {
        for (const x of uniqueX) {
          if (exactIslandClear(placed, candidate, [x, y], side, gap, gapSq, shape)) {
            let lowY = 0; let highY = y;
            for (let step = 0; step < 6; step++) {
              const midY = 0.5 * (lowY + highY);
              if (exactIslandClear(placed, candidate, [x, midY], side, gap, gapSq, shape)) highY = midY;
              else lowY = midY;
            }
            let lowX = 0; let highX = x;
            for (let step = 0; step < 6; step++) {
              const midX = 0.5 * (lowX + highX);
              if (exactIslandClear(placed, candidate, [midX, highY], side, gap, gapSq, shape)) highX = midX;
              else lowX = midX;
            }
            pick = { candidate, offset: [highX, highY] };
            break;
          }
        }
        if (pick) break;
      }
      if (pick) break;
    }
    if (!pick) return null;
    chosen[index] = pick;
    placed.push(pick);
  }
  return chosen;
}

/**
 * Pack islands into the unit square: supports `shape` (`aabb`, `convex`, `concave`) and `rotationMethod` (`none`,
 * `axis_aligned`, `cardinal`, `any`) plus legacy boolean third argument (`true` = `axis_aligned`, `false` = `none`).
 */
export function packIslands(placed, margin, rotateOrOptions = true) {
  const options = typeof rotateOrOptions === 'object' && rotateOrOptions !== null
    ? rotateOrOptions
    : { rotate: rotateOrOptions };
  const shape = options.shape ?? 'aabb';
  const rotationMethod = options.rotationMethod ?? (options.rotate === false ? 'none' : 'axis_aligned');
  const originalPoints = placed.map(item => item.points.map(([u, v]) => [u, v]));
  for (const item of placed) {
    if (rotationMethod === 'any') {
      item.points = rotateToSmallestBox(item.points);
      item.box = bounds2d(item.points);
    }
    if (rotationMethod !== 'none' && item.box.height > item.box.width) {
      item.points = item.points.map(([u, v]) => [v, -u]);
      item.box = bounds2d(item.points);
    }
  }
  const order = Array.from({ length: placed.length }, (_, index) => index).sort(
    (left, right) => placed[right].box.height - placed[left].box.height || placed[right].box.width - placed[left].box.width || left - right,
  );
  const orderedPlaced = order.map(index => placed[index]);
  const totalBoxArea = orderedPlaced.reduce((sum, item) => sum + Math.max(item.box.width, 1e-9) * Math.max(item.box.height, 1e-9), 0);
  const gap = margin * Math.sqrt(totalBoxArea) * 1.2;
  const widest = Math.max(...orderedPlaced.map(item => item.box.width));
  let best = null;
  for (let factor = 0.6; factor <= 3; factor += 0.1) {
    const layout = shelfLayout(orderedPlaced, Math.max(widest, Math.sqrt(totalBoxArea) * factor), gap);
    if (!best || layout.extent < best.extent) best = layout;
  }
  order.forEach((originalIndex, sortedIndex) => {
    placed[originalIndex].offset = best.offsets[sortedIndex];
  });
  if (shape === 'aabb' || placed.length <= 1) return (1 - 2 * margin) / best.extent;

  const angleSet = rotationMethod === 'none'
    ? [0]
    : rotationMethod === 'axis_aligned'
      ? [0, Math.PI * 0.5]
      : rotationMethod === 'cardinal'
        ? [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]
        : [0, Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75, Math.PI, Math.PI * 1.25, Math.PI * 1.5, Math.PI * 1.75];
  const islandRotations = placed.map((item, islandIndex) => {
    const base = rotationMethod === 'any' ? rotateToSmallestBox(originalPoints[islandIndex]) : originalPoints[islandIndex];
    const tris = item.triangles ?? [];
    return angleSet.map(angle => buildRotatedExactCandidate(base, tris, angle, shape));
  });
  const totalArea = placed.reduce((sum, item, islandIndex) => {
    if (!item.triangles?.length) return sum + Math.max(item.box.width * item.box.height, 0);
    return sum + item.triangles.reduce((acc, [first, second, third]) => acc + Math.abs(signedArea2d(originalPoints[islandIndex][first], originalPoints[islandIndex][second], originalPoints[islandIndex][third])), 0);
  }, 0);
  let high = best.extent * 1.05;
  let low = Math.min(high, Math.sqrt(Math.max(totalArea, 1e-12)));
  let bestExact = null;
  const marginRatio = margin > 0 ? margin / Math.max(1 - 2 * margin, 1e-6) : 0;
  for (let step = 0; step < 10; step++) {
    const mid = 0.5 * (low + high);
    const chosen = tryPackExactSquare(islandRotations, order, mid, mid * marginRatio, shape);
    if (chosen) {
      bestExact = { chosen, extent: mid };
      high = mid;
    } else {
      low = mid;
    }
  }
  if (bestExact && bestExact.extent <= best.extent + 1e-9) {
    placed.forEach((item, index) => {
      item.points = bestExact.chosen[index].candidate.points;
      item.box = bounds2d(item.points);
      item.offset = bestExact.chosen[index].offset;
    });
    return (1 - 2 * margin) / bestExact.extent;
  }
  return (1 - 2 * margin) / best.extent;
}

/** Mark edges between faces that face different principal axes, inside the given islands. Returns edges added. */
function splitIntoAxisCharts(mesh, islands, seam, table, faceNormal) {
  const axisOfFace = face => {
    let best = 0;
    for (let axis = 1; axis < 3; axis++) {
      if (Math.abs(faceNormal[face * 3 + axis]) > Math.abs(faceNormal[face * 3 + best])) best = axis;
    }
    return best * 2 + (faceNormal[face * 3 + best] < 0 ? 1 : 0);
  };
  const facesOfCorners = cornerFaces(mesh);
  const chosen = new Uint8Array(mesh.faceCount);
  for (const island of islands) for (const face of island.faces) chosen[face] = 1;
  let added = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (seam[edge] || table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const first = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge]]];
    const second = facesOfCorners[table.edgeCorners[table.edgeOffsets[edge] + 1]];
    if (!chosen[first] || !chosen[second] || axisOfFace(first) === axisOfFace(second)) continue;
    seam[edge] = 1;
    added++;
  }
  return added;
}

/**
 * Unwrap the mesh into corner attribute `uv` (and edge attribute `seam`).
 * seams: an edge rule (see selectEdges), default { angle: 60 }. Islands that still are not disks, fold over, or stretch
 * more than maxDistortion are split into charts by the axis their faces face and flattened again.
 * margin: gap between islands and around the square, as a fraction of it. Returns the new mesh and a report:
 * islands, seamEdges (from the rule), cutEdges (added to make disks), chartEdges (added by the split), flatIslands
 * (projected, not disks), flipped triangles, areaDistortion (area-weighted mean of |uv area / mesh area - 1| after one
 * global scale), and utilization (share of the square islands cover).
 */
export function unwrapUv(mesh, { seams, margin = 0.01, maxDistortion = 0.25, method = 'conformal', shape = 'aabb', rotationMethod = 'axis_aligned', fast = false, raysPerEdge = 0 } = {}) {
  requireUvMargin('unwrapUv', margin);
  requireFiniteInRange('unwrapUv', 'maxDistortion', maxDistortion, 0, 100);
  if (!UV_UNWRAP_METHODS.includes(method)) throw new RangeError(`unwrapUv: method was ${method}; pass one of ${UV_UNWRAP_METHODS.join(', ')}.`);
  if (!UV_PACK_SHAPES.includes(shape)) throw new RangeError(`unwrapUv: shape was ${shape}; pass one of ${UV_PACK_SHAPES.join(', ')}.`);
  if (!UV_ROTATION_METHODS.includes(rotationMethod)) throw new RangeError(`unwrapUv: rotationMethod was ${rotationMethod}; pass one of ${UV_ROTATION_METHODS.join(', ')}.`);
  const table = edgeCornerTable(mesh);
  const { nextCorner } = cornerCycles(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const existingSeams = mesh.attributes.edge.seam?.data;
  const hasExistingSeams = seams === undefined && existingSeams && existingSeams.some(flag => flag !== 0);
  if (method === 'semantic') {
    const semanticSeamMask = hasExistingSeams
      ? Uint8Array.from(existingSeams, flag => (flag ? 1 : 0))
      : seams !== undefined
        ? selectEdges(mesh, seams, edgeFaces(mesh))
        : new Uint8Array(mesh.edgeCount);
    if (!semanticUvAccelerator) {
      throw new Error("unwrapUv: method 'semantic' requires registering seam_uv_wasm via setSemanticUvAccelerator or registerSemanticUvWasm.");
    }
    return semanticUvAccelerator(mesh, semanticSeamMask, { margin, maxDistortion, fast, raysPerEdge });
  }
  const seam = hasExistingSeams
    ? Uint8Array.from(existingSeams, flag => (flag ? 1 : 0))
    : selectEdges(mesh, seams ?? { angle: 60 }, edgeFaces(mesh));
  const accelerated = uvUnwrapAccelerator?.(mesh, seam, { method, margin, maxDistortion, shape, rotationMethod });
  if (accelerated) return accelerated;
  let seamEdges = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) seamEdges += seam[edge];
  const { normals: faceNormal, areas: faceArea } = faceNormals(mesh);
  // A closed island (a sphere, a rounded box with no sharp edges) flattens badly from a single slit, so it goes
  // straight to axis charts instead of being solved twice.
  const initial = groupsAndIslands(mesh, seam, table, nextCorner, facesOfCorners);
  const closedIslands = initial.islands.filter(island => !describeIsland(mesh, island, initial.corners, nextCorner, seam).loops.length);
  let chartEdges = closedIslands.length ? splitIntoAxisCharts(mesh, closedIslands, seam, table, faceNormal) : 0;
  let cutEdges = cutToDisks(mesh, seam, table, nextCorner, facesOfCorners);
  const { triangleCorners, triangleFaces } = triangulateMesh(mesh, faceNormal);
  const trianglesOfFace = new Map();
  for (let triangle = 0; triangle < triangleFaces.length; triangle++) {
    const face = triangleFaces[triangle];
    if (!trianglesOfFace.has(face)) trianglesOfFace.set(face, []);
    trianglesOfFace.get(face).push(triangle);
  }
  const flattenAll = () => {
    const { corners, islands } = groupsAndIslands(mesh, seam, table, nextCorner, facesOfCorners);
    const context = { corners, nextCorner, seam, faceNormal, faceArea, triangleCorners, trianglesOfFace, method, rotationMethod };
    return islands.map(island => flattenIsland(mesh, island, context));
  };
  let placed = flattenAll();
  const poor = placed.filter(item => !item.description.isDisk || item.flipped > 0 || item.distortion > maxDistortion);
  if (poor.length) {
    const splitEdges = splitIntoAxisCharts(mesh, poor.map(item => item.island), seam, table, faceNormal);
    chartEdges += splitEdges;
    if (splitEdges) {
      cutEdges += cutToDisks(mesh, seam, table, nextCorner, facesOfCorners);
      placed = flattenAll();
    }
  }
  const islands = placed.map(item => item.island);
  const flatIslands = placed.filter(item => !item.description.isDisk).length;
  const scale = packIslands(placed, margin, { shape, rotationMethod });
  const uv = new Float32Array(mesh.cornerCount * 2);
  let flipped = 0;
  let uvAreaTotal = 0;
  let meshAreaTotal = 0;
  const triangleRatios = [];
  for (const item of placed) {
    const final = item.points.map(([u, v]) => [margin + (u + item.offset[0]) * scale, margin + (v + item.offset[1]) * scale]);
    for (const face of item.island.faces) {
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const [u, v] = final[item.description.cornerLocal.get(corner)];
        uv[corner * 2] = u;
        uv[corner * 2 + 1] = v;
      }
    }
    for (const [first, second, third] of item.triangles) {
      const area2d = signedArea2d(final[first], final[second], final[third]);
      const pointA = positionOf(mesh, item.description.vertexOfLocal[first]);
      const area3d = length(cross(subtract(positionOf(mesh, item.description.vertexOfLocal[second]), pointA), subtract(positionOf(mesh, item.description.vertexOfLocal[third]), pointA))) / 2;
      if (area2d < 0) flipped++;
      uvAreaTotal += Math.abs(area2d);
      meshAreaTotal += area3d;
      triangleRatios.push([Math.abs(area2d), area3d]);
    }
  }
  const globalRatio = meshAreaTotal > 0 ? uvAreaTotal / meshAreaTotal : 1;
  let distortion = 0;
  for (const [area2d, area3d] of triangleRatios) {
    if (area3d > 0) distortion += Math.abs(area2d / (area3d * globalRatio) - 1) * area3d;
  }
  const attributes = {};
  for (const domain of DOMAINS) attributes[domain] = { ...mesh.attributes[domain] };
  attributes.corner.uv = { data: uv, size: 2 };
  const seamData = new Uint8Array(seam);
  attributes.edge.seam = { data: seamData, size: 1 };
  const result = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes,
  });
  return {
    mesh: result,
    islands: islands.length,
    seamEdges,
    cutEdges,
    chartEdges,
    flatIslands,
    flipped,
    areaDistortion: meshAreaTotal > 0 ? distortion / meshAreaTotal : 0,
    utilization: uvAreaTotal,
  };
}
