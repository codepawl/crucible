import { createMeshData, TAG_PREFIX } from './mesh-data.js';
import { triangulateMesh } from './mesh-render.js';
import { faceNormals } from './mesh-normals.js';
import { buildPolygonMesh, edgeFaces, faceOfCorner, facePolygons, vertexNeighbors } from './mesh-polygons.js';
import { edgeCornerTable } from './mesh-topology.js';
import { unsubdivideMesh } from './mesh-unsubdivide.js';
import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';
import { requireFiniteInRange } from './modeling-limits.js';
import { checkCollapseOptions, collapseWeights, mirrorVertices } from './mesh-decimate-options.js';

// Quadric edge collapse (Garland and Heckbert), planar dissolve (flat faces within an angle limit plus optional
// delimiters), and unsubdivide (iterative Catmull-Clark reversal and checkerboard quad step).

export const MIN_DECIMATED_TRIANGLES = 4;
export const DECIMATE_MODES = Object.freeze(['collapse', 'planar', 'unsubdivide']);
export const DECIMATE_DELIMITERS = Object.freeze(['normal', 'material', 'seam', 'sharp', 'uv']);
const CONSTRAINT_WEIGHT = 100;
const MINIMUM_NORMAL_AGREEMENT = 0.2;
const MAXIMUM_DRIFT_IN_EDGE_LENGTHS = 1.5;
const UV_DELIMITER_TOLERANCE = 1e-5;

let decimateAccelerator = null;

/** Registers an optional native/WASM accelerator for collapse decimation, or pass null to clear. */
export function setDecimateAccelerator(accelerator) {
  if (accelerator !== null && typeof accelerator !== 'function') {
    throw new TypeError('Decimate accelerator must be a function or null.');
  }
  decimateAccelerator = accelerator;
}

function triangleCountOf(mesh) {
  return mesh.cornerCount - mesh.faceCount * 2;
}

class MinHeap {
  constructor() {
    this.entries = [];
  }

  get size() {
    return this.entries.length;
  }

  push(entry) {
    const entries = this.entries;
    let index = entries.length;
    entries.push(entry);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (entries[parent].cost <= entry.cost) break;
      entries[index] = entries[parent];
      index = parent;
    }
    entries[index] = entry;
  }

  pop() {
    const entries = this.entries;
    const top = entries[0];
    const last = entries.pop();
    if (entries.length) {
      let index = 0;
      for (;;) {
        let child = index * 2 + 1;
        if (child >= entries.length) break;
        if (child + 1 < entries.length && entries[child + 1].cost < entries[child].cost) child++;
        if (entries[child].cost >= last.cost) break;
        entries[index] = entries[child];
        index = child;
      }
      entries[index] = last;
    }
    return top;
  }
}

// A quadric is the symmetric 4x4 matrix of a plane sum, stored as ten numbers: aa ab ac ad bb bc bd cc cd dd.
function addPlane(quadrics, vertex, nx, ny, nz, planeOffset, weight) {
  const base = vertex * 10;
  quadrics[base] += weight * nx * nx;
  quadrics[base + 1] += weight * nx * ny;
  quadrics[base + 2] += weight * nx * nz;
  quadrics[base + 3] += weight * nx * planeOffset;
  quadrics[base + 4] += weight * ny * ny;
  quadrics[base + 5] += weight * ny * nz;
  quadrics[base + 6] += weight * ny * planeOffset;
  quadrics[base + 7] += weight * nz * nz;
  quadrics[base + 8] += weight * nz * planeOffset;
  quadrics[base + 9] += weight * planeOffset * planeOffset;
}

function quadricError(quadric, x, y, z) {
  return quadric[0] * x * x + 2 * quadric[1] * x * y + 2 * quadric[2] * x * z + 2 * quadric[3] * x +
    quadric[4] * y * y + 2 * quadric[5] * y * z + 2 * quadric[6] * y +
    quadric[7] * z * z + 2 * quadric[8] * z + quadric[9];
}

/** The point minimising the quadric, or null when the system is nearly singular. */
function optimalPoint(quadric) {
  const [aa, ab, ac, ad, bb, bc, bd, cc, cd] = quadric;
  const determinant = aa * (bb * cc - bc * bc) - ab * (ab * cc - bc * ac) + ac * (ab * bc - bb * ac);
  const scale = Math.abs(aa) * Math.abs(bb) * Math.abs(cc);
  if (Math.abs(determinant) <= 1e-9 * scale || scale === 0) return null;
  const x = -(ad * (bb * cc - bc * bc) - ab * (bd * cc - bc * cd) + ac * (bd * bc - bb * cd)) / determinant;
  const y = -(aa * (bd * cc - bc * cd) - ad * (ab * cc - bc * ac) + ac * (ab * cd - bd * ac)) / determinant;
  const z = -(aa * (bb * cd - bd * bc) - ab * (ab * cd - bd * ac) + ad * (ab * bc - bb * ac)) / determinant;
  return [x, y, z];
}

// Math.hypot is several times slower than this in the collapse loop.
function vectorLength(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

function edgeKey(first, second, vertexCount) {
  return first < second ? first * vertexCount + second : second * vertexCount + first;
}

function faceSignatures(mesh) {
  const tags = Object.entries(mesh.attributes.face).filter(([name]) => name.startsWith(TAG_PREFIX)).map(([, attribute]) => attribute.data);
  return Uint32Array.from({ length: mesh.faceCount }, (value, face) => {
    let signature = 0;
    tags.forEach((data, index) => {
      signature = (signature * 31 + (data[face] ? index + 1 : 0)) >>> 0;
    });
    return signature;
  });
}

class Decimator {
  constructor(mesh, { group, invertGroup, symmetry } = {}) {
    this.mesh = mesh;
    this.vertexWeights = group === undefined ? null : collapseWeights(mesh, { group, invertGroup });
    this.mirror = symmetry === undefined ? null : mirrorVertices(mesh, symmetry);
    this.symmetryAxis = symmetry === undefined ? -1 : 'xyz'.indexOf(symmetry);
    this.vertexCount = mesh.vertexCount;
    this.positions = Float64Array.from(mesh.positions);
    this.cornerBuffer = new Float64Array(9);
    this.combinedQuadric = new Float64Array(10);
    const { triangleCorners, triangleFaces } = triangulateMesh(mesh, faceNormals(mesh).normals);
    this.triangleCount = triangleFaces.length;
    this.sourceFaces = triangleFaces;
    this.triangles = Int32Array.from(triangleCorners, corner => mesh.cornerVertices[corner]);
    this.alive = new Uint8Array(this.triangleCount).fill(1);
    this.aliveCount = this.triangleCount;
    this.vertexAlive = new Uint8Array(this.vertexCount).fill(1);
    this.vertexTriangles = Array.from({ length: this.vertexCount }, () => []);
    for (let triangle = 0; triangle < this.triangleCount; triangle++) {
      for (let corner = 0; corner < 3; corner++) this.vertexTriangles[this.triangles[triangle * 3 + corner]].push(triangle);
    }
    this.quadrics = new Float64Array(this.vertexCount * 10);
    this.constrainedVertex = new Uint8Array(this.vertexCount);
    this.constraintEdges = new Set();
    this.buildQuadrics();
  }

  /** Unnormalised normal of a triangle, with one vertex optionally moved to `replacement`. */
  triangleNormal(triangle, replaced = -1, replacement = null) {
    const corners = this.cornerBuffer;
    for (let corner = 0; corner < 3; corner++) {
      const vertex = this.triangles[triangle * 3 + corner];
      const source = vertex === replaced ? replacement : this.positions;
      const offset = vertex === replaced ? 0 : vertex * 3;
      corners[corner * 3] = source[offset];
      corners[corner * 3 + 1] = source[offset + 1];
      corners[corner * 3 + 2] = source[offset + 2];
    }
    const ux = corners[3] - corners[0];
    const uy = corners[4] - corners[1];
    const uz = corners[5] - corners[2];
    const vx = corners[6] - corners[0];
    const vy = corners[7] - corners[1];
    const vz = corners[8] - corners[2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }

  buildQuadrics() {
    const signatures = faceSignatures(this.mesh);
    const edgeFacesMap = new Map();
    for (let triangle = 0; triangle < this.triangleCount; triangle++) {
      const normal = this.triangleNormal(triangle);
      const length = Math.hypot(...normal);
      if (length > 0) {
        const unit = normal.map(value => value / length);
        const first = this.triangles[triangle * 3] * 3;
        const planeDistance = -(unit[0] * this.positions[first] + unit[1] * this.positions[first + 1] + unit[2] * this.positions[first + 2]);
        for (let corner = 0; corner < 3; corner++) addPlane(this.quadrics, this.triangles[triangle * 3 + corner], unit[0], unit[1], unit[2], planeDistance, length / 2);
      }
      for (let corner = 0; corner < 3; corner++) {
        const key = edgeKey(this.triangles[triangle * 3 + corner], this.triangles[triangle * 3 + (corner + 1) % 3], this.vertexCount);
        if (!edgeFacesMap.has(key)) edgeFacesMap.set(key, []);
        edgeFacesMap.get(key).push(triangle);
      }
    }
    for (const [key, triangles] of edgeFacesMap) {
      const sameSignature = triangles.every(triangle => signatures[this.sourceFaces[triangle]] === signatures[this.sourceFaces[triangles[0]]]);
      if (triangles.length === 2 && sameSignature) continue;
      this.constraintEdges.add(key);
      const first = Math.floor(key / this.vertexCount);
      const second = key - first * this.vertexCount;
      this.constrainedVertex[first] = 1;
      this.constrainedVertex[second] = 1;
      for (const triangle of triangles) this.addConstraintPlane(first, second, triangle);
    }
  }

  addConstraintPlane(first, second, triangle) {
    const edge = [0, 1, 2].map(axis => this.positions[second * 3 + axis] - this.positions[first * 3 + axis]);
    const face = this.triangleNormal(triangle);
    const normal = [edge[1] * face[2] - edge[2] * face[1], edge[2] * face[0] - edge[0] * face[2], edge[0] * face[1] - edge[1] * face[0]];
    const length = Math.hypot(...normal);
    if (length === 0) return;
    const unit = normal.map(value => value / length);
    const planeDistance = -(unit[0] * this.positions[first * 3] + unit[1] * this.positions[first * 3 + 1] + unit[2] * this.positions[first * 3 + 2]);
    const weight = CONSTRAINT_WEIGHT * (edge[0] ** 2 + edge[1] ** 2 + edge[2] ** 2);
    addPlane(this.quadrics, first, unit[0], unit[1], unit[2], planeDistance, weight);
    addPlane(this.quadrics, second, unit[0], unit[1], unit[2], planeDistance, weight);
  }

  neighbors(vertex) {
    const found = new Set();
    for (const triangle of this.vertexTriangles[vertex]) {
      for (let corner = 0; corner < 3; corner++) found.add(this.triangles[triangle * 3 + corner]);
    }
    found.delete(vertex);
    return found;
  }

  /** The collapse of `second` into `first`: its target point and cost, or null when it would break the surface. */
  evaluate(first, second, forcedPoint = null) {
    const shared = this.vertexTriangles[first].filter(triangle => this.vertexTriangles[second].includes(triangle));
    if (!shared.length) return null;
    const firstConstrained = this.constrainedVertex[first] === 1;
    const secondConstrained = this.constrainedVertex[second] === 1;
    if (firstConstrained && secondConstrained && !this.constraintEdges.has(edgeKey(first, second, this.vertexCount))) return null;
    const secondNeighbors = this.neighbors(second);
    const common = [...this.neighbors(first)].filter(vertex => secondNeighbors.has(vertex));
    if (common.length !== shared.length) return null;
    const target = forcedPoint ? { point: forcedPoint, cost: 0 } : this.chooseTarget(first, second, firstConstrained, secondConstrained);
    if (!this.keepsOrientation(first, second, shared, target.point)) return null;
    return target;
  }

  /** The collapse cost scaled by the vertex group: a vertex with weight 0 is never collapsed. */
  weightedCost(first, second, cost) {
    if (!this.vertexWeights) return cost;
    const weight = Math.min(this.vertexWeights[first], this.vertexWeights[second]);
    return weight > 0 ? cost / weight : Infinity;
  }

  collapseOrPair(first, second, point) {
    if (this.mirror) return this.collapseSymmetric(first, second, point);
    this.collapse(first, second, point);
    return [first];
  }

  /**
   * Collapse an edge and, when it is not on the symmetry plane, its mirror edge with the mirrored point, so a
   * symmetric mesh stays symmetric. Returns the kept vertices, or null when the pair cannot collapse together.
   */
  collapseSymmetric(first, second, point) {
    const mirrorFirst = this.mirror[first];
    const mirrorSecond = this.mirror[second];
    if (mirrorFirst < 0 || mirrorSecond < 0) {
      this.collapse(first, second, point);
      return [first];
    }
    const touchesPlane = mirrorFirst === first || mirrorFirst === second;
    const landing = point.slice();
    if (touchesPlane) landing[this.symmetryAxis] = 0;
    if (!this.evaluate(first, second, landing)) return null;
    const crossesPlane = mirrorFirst === second;
    if (crossesPlane || (mirrorFirst === first && mirrorSecond === second)) {
      this.collapse(first, second, landing);
      this.mirror[first] = first;
      return [first];
    }
    const partnerPoint = landing.slice();
    if (!touchesPlane) partnerPoint[this.symmetryAxis] = -partnerPoint[this.symmetryAxis];
    if (mirrorSecond === second || mirrorSecond === first) return null;
    const near = new Set([...this.neighbors(first), ...this.neighbors(second)]);
    if (near.has(mirrorSecond) || (mirrorFirst !== first && near.has(mirrorFirst))) return null;
    if (this.weightedCost(mirrorFirst, mirrorSecond, 1) === Infinity) return null;
    if (!this.evaluate(mirrorFirst, mirrorSecond, partnerPoint)) return null;
    this.collapse(first, second, landing);
    this.collapse(mirrorFirst, mirrorSecond, partnerPoint);
    return [first, mirrorFirst];
  }

  chooseTarget(first, second, firstConstrained, secondConstrained) {
    const combined = this.combinedQuadric;
    for (let slot = 0; slot < 10; slot++) combined[slot] = this.quadrics[first * 10 + slot] + this.quadrics[second * 10 + slot];
    const at = vertex => [this.positions[vertex * 3], this.positions[vertex * 3 + 1], this.positions[vertex * 3 + 2]];
    const start = at(first);
    const end = at(second);
    const candidates = [];
    if (firstConstrained !== secondConstrained) {
      candidates.push(firstConstrained ? start : end);
    } else {
      const middle = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
      candidates.push(start, end, middle);
      const optimal = firstConstrained ? null : optimalPoint(combined);
      const drift = optimal && vectorLength(optimal[0] - middle[0], optimal[1] - middle[1], optimal[2] - middle[2]);
      if (optimal && drift <= MAXIMUM_DRIFT_IN_EDGE_LENGTHS * vectorLength(start[0] - end[0], start[1] - end[1], start[2] - end[2])) {
        candidates.push(optimal);
      }
    }
    let best = null;
    for (const point of candidates) {
      const cost = quadricError(combined, point[0], point[1], point[2]);
      if (!best || cost < best.cost) best = { point, cost: Math.max(cost, 0) };
    }
    return best;
  }

  keepsOrientation(first, second, shared, point) {
    for (const vertex of [first, second]) {
      for (const triangle of this.vertexTriangles[vertex]) {
        if (shared.includes(triangle)) continue;
        const before = this.triangleNormal(triangle);
        const after = this.triangleNormal(triangle, vertex, point);
        const lengths = vectorLength(before[0], before[1], before[2]) * vectorLength(after[0], after[1], after[2]);
        if (lengths === 0) return false;
        const agreement = (before[0] * after[0] + before[1] * after[1] + before[2] * after[2]) / lengths;
        if (agreement < MINIMUM_NORMAL_AGREEMENT) return false;
      }
    }
    return true;
  }

  collapse(first, second, point) {
    for (const triangle of [...this.vertexTriangles[second]]) {
      const corners = [0, 1, 2].map(corner => this.triangles[triangle * 3 + corner]);
      if (corners.includes(first)) {
        this.alive[triangle] = 0;
        this.aliveCount--;
        for (const vertex of corners) this.dropTriangle(vertex, triangle);
        continue;
      }
      this.triangles[triangle * 3 + corners.indexOf(second)] = first;
      this.vertexTriangles[first].push(triangle);
    }
    this.moveConstraintEdges(first, second);
    this.positions.set(point, first * 3);
    for (let slot = 0; slot < 10; slot++) this.quadrics[first * 10 + slot] += this.quadrics[second * 10 + slot];
    this.constrainedVertex[first] ||= this.constrainedVertex[second];
    if (this.vertexWeights) this.vertexWeights[first] = Math.min(this.vertexWeights[first], this.vertexWeights[second]);
    this.vertexAlive[second] = 0;
    this.vertexTriangles[second] = [];
  }

  moveConstraintEdges(first, second) {
    if (!this.constrainedVertex[second]) return;
    for (const other of this.neighbors(second)) {
      const key = edgeKey(second, other, this.vertexCount);
      if (!this.constraintEdges.has(key)) continue;
      this.constraintEdges.delete(key);
      if (other !== first) this.constraintEdges.add(edgeKey(first, other, this.vertexCount));
    }
  }

  dropTriangle(vertex, triangle) {
    const list = this.vertexTriangles[vertex];
    const index = list.indexOf(triangle);
    if (index >= 0) {
      list[index] = list[list.length - 1];
      list.pop();
    }
  }

  run(targetTriangles) {
    const heap = new MinHeap();
    // Queued costs are estimates: validity is decided when an entry is popped, which keeps the setup cheap.
    const queue = (first, second) => {
      const firstConstrained = this.constrainedVertex[first] === 1;
      const secondConstrained = this.constrainedVertex[second] === 1;
      if (firstConstrained && secondConstrained && !this.constraintEdges.has(edgeKey(first, second, this.vertexCount))) return;
      const cost = this.weightedCost(first, second, this.chooseTarget(first, second, firstConstrained, secondConstrained).cost);
      if (cost !== Infinity) heap.push({ cost, first, second });
    };
    for (let triangle = 0; triangle < this.triangleCount; triangle++) {
      for (let corner = 0; corner < 3; corner++) {
        const first = this.triangles[triangle * 3 + corner];
        const second = this.triangles[triangle * 3 + (corner + 1) % 3];
        if (first < second || !this.hasTriangleOnOtherSide(first, second, triangle)) queue(first, second);
      }
    }
    while (this.aliveCount > targetTriangles && heap.size) {
      const entry = heap.pop();
      const { cost } = entry;
      let { first, second } = entry;
      if (!this.vertexAlive[first] || !this.vertexAlive[second]) continue;
      // The vertex on the symmetry plane must be the one that stays.
      if (this.mirror && this.mirror[second] === second && this.mirror[first] !== first) [first, second] = [second, first];
      const target = this.evaluate(first, second);
      if (!target) continue;
      const weightedCost = this.weightedCost(first, second, target.cost);
      if (weightedCost > cost * 1.0001 + 1e-18) {
        if (weightedCost !== Infinity) heap.push({ cost: weightedCost, first, second });
        continue;
      }
      const kept = this.collapseOrPair(first, second, target.point);
      if (!kept) continue;
      for (const vertex of kept) for (const neighbor of this.neighbors(vertex)) queue(vertex, neighbor);
    }
  }

  hasTriangleOnOtherSide(first, second, triangle) {
    return this.vertexTriangles[first].some(other => other !== triangle && this.vertexTriangles[second].includes(other));
  }

  result() {
    const vertexMap = new Int32Array(this.vertexCount).fill(-1);
    const keptTriangles = [];
    for (let triangle = 0; triangle < this.triangleCount; triangle++) if (this.alive[triangle]) keptTriangles.push(triangle);
    const positions = [];
    const cornerVertices = new Uint32Array(keptTriangles.length * 3);
    keptTriangles.forEach((triangle, slot) => {
      for (let corner = 0; corner < 3; corner++) {
        const vertex = this.triangles[triangle * 3 + corner];
        if (vertexMap[vertex] < 0) {
          vertexMap[vertex] = positions.length / 3;
          positions.push(this.positions[vertex * 3], this.positions[vertex * 3 + 1], this.positions[vertex * 3 + 2]);
        }
        cornerVertices[slot * 3 + corner] = vertexMap[vertex];
      }
    });
    const faceOffsets = Uint32Array.from({ length: keptTriangles.length + 1 }, (value, index) => index * 3);
    const face = {};
    for (const [name, attribute] of Object.entries(this.mesh.attributes.face)) {
      if (!name.startsWith(TAG_PREFIX)) continue;
      face[name] = { data: Uint8Array.from(keptTriangles, triangle => attribute.data[this.sourceFaces[triangle]]), size: 1 };
    }
    return createMeshData({ positions: Float32Array.from(positions), faceOffsets, cornerVertices, attributes: { face } });
  }
}

function findRoot(parents, node) {
  let root = node;
  while (parents[root] !== root) root = parents[root];
  while (parents[node] !== root) {
    const next = parents[node];
    parents[node] = root;
    node = next;
  }
  return root;
}

function edgeUvContinuous(mesh, cornerA, cornerB, uvData) {
  const faceA = faceOfCorner(mesh, cornerA);
  const faceB = faceOfCorner(mesh, cornerB);
  const nextA = cornerA + 1 === mesh.faceOffsets[faceA + 1] ? mesh.faceOffsets[faceA] : cornerA + 1;
  const nextB = cornerB + 1 === mesh.faceOffsets[faceB + 1] ? mesh.faceOffsets[faceB] : cornerB + 1;
  if (mesh.cornerVertices[cornerA] === mesh.cornerVertices[cornerB]) return false;
  const deltaStartU = Math.abs(uvData[cornerA * 2] - uvData[nextB * 2]);
  const deltaStartV = Math.abs(uvData[cornerA * 2 + 1] - uvData[nextB * 2 + 1]);
  const deltaEndU = Math.abs(uvData[nextA * 2] - uvData[cornerB * 2]);
  const deltaEndV = Math.abs(uvData[nextA * 2 + 1] - uvData[cornerB * 2 + 1]);
  return deltaStartU <= UV_DELIMITER_TOLERANCE
    && deltaStartV <= UV_DELIMITER_TOLERANCE
    && deltaEndU <= UV_DELIMITER_TOLERANCE
    && deltaEndV <= UV_DELIMITER_TOLERANCE;
}

function buildGroupPolygon(mesh, faces, dissolved, original) {
  const outgoing = new Map();
  let boundaryCount = 0;
  for (const face of faces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      if (dissolved[mesh.cornerEdges[corner]]) continue;
      const vertex = mesh.cornerVertices[corner];
      if (outgoing.has(vertex)) return null;
      outgoing.set(vertex, corner);
      boundaryCount++;
    }
  }
  if (boundaryCount < 3) return null;
  const lowestFace = Math.min(...faces);
  const basePolygon = original[lowestFace];
  const polygon = {
    vertices: [],
    sourceFace: basePolygon.sourceFace,
    sourceCorners: [],
    sourceEdges: [],
    keepTags: basePolygon.keepTags,
    tags: [...basePolygon.tags],
  };
  const start = outgoing.values().next().value;
  let corner = start;
  do {
    polygon.vertices.push(mesh.cornerVertices[corner]);
    polygon.sourceCorners.push(corner);
    polygon.sourceEdges.push(mesh.cornerEdges[corner]);
    const face = faceOfCorner(mesh, corner);
    const nextCorner = corner + 1 === mesh.faceOffsets[face + 1] ? mesh.faceOffsets[face] : corner + 1;
    corner = outgoing.get(mesh.cornerVertices[nextCorner]);
  } while (corner !== undefined && corner !== start);
  if (polygon.vertices.length !== boundaryCount || polygon.vertices.length < 3) return null;
  return polygon;
}

function edgeUnitDirection(mesh, fromVertex, toVertex) {
  const dx = mesh.positions[toVertex * 3] - mesh.positions[fromVertex * 3];
  const dy = mesh.positions[toVertex * 3 + 1] - mesh.positions[fromVertex * 3 + 1];
  const dz = mesh.positions[toVertex * 3 + 2] - mesh.positions[fromVertex * 3 + 2];
  const length = Math.hypot(dx, dy, dz) || 1;
  return [dx / length, dy / length, dz / length];
}

function decimatePlanar(mesh, { angleLimit = 5, delimit = [], allBoundaries = false } = {}) {
  requireFiniteInRange('decimateMesh', 'angleLimit', angleLimit, 0, 180);
  if (!Array.isArray(delimit)) {
    throw new TypeError('decimateMesh: delimit must be an array of delimiter names.');
  }
  for (const name of delimit) {
    if (!DECIMATE_DELIMITERS.includes(name)) {
      throw new RangeError(`decimateMesh: unknown delimiter "${name}". Expected one of ${DECIMATE_DELIMITERS.join(', ')}.`);
    }
  }
  if (typeof allBoundaries !== 'boolean') {
    throw new TypeError('decimateMesh: allBoundaries must be a boolean.');
  }

  const delimitSet = new Set(delimit);
  const table = edgeFaces(mesh);
  const cornerTable = (delimitSet.has('normal') || delimitSet.has('uv')) ? edgeCornerTable(mesh) : null;
  const { normals } = faceNormals(mesh);
  const limit = Math.cos((angleLimit * Math.PI) / 180) - 1e-9;
  const seamData = mesh.attributes.edge.seam?.data;
  const sharpData = mesh.attributes.edge.sharp?.data;
  const materialData = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  const uvData = mesh.attributes.corner.uv?.data;

  const flatEdges = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const faces = table.faces[edge];
    if (faces.length !== 2) continue;
    const [firstFace, secondFace] = faces;
    const cosine = normals[firstFace * 3] * normals[secondFace * 3]
      + normals[firstFace * 3 + 1] * normals[secondFace * 3 + 1]
      + normals[firstFace * 3 + 2] * normals[secondFace * 3 + 2];
    if (cosine < limit) continue;

    if (delimitSet.has('seam') && seamData && seamData[edge]) continue;
    if (delimitSet.has('sharp') && sharpData && sharpData[edge]) continue;
    if (delimitSet.has('material') && materialData && materialData[firstFace] !== materialData[secondFace]) continue;

    if (cornerTable) {
      const edgeStart = cornerTable.edgeOffsets[edge];
      const cornerA = cornerTable.edgeCorners[edgeStart];
      const cornerB = cornerTable.edgeCorners[edgeStart + 1];
      if (delimitSet.has('normal') && mesh.cornerVertices[cornerA] === mesh.cornerVertices[cornerB]) continue;
      if (delimitSet.has('uv') && uvData && !edgeUvContinuous(mesh, cornerA, cornerB, uvData)) continue;
    }
    flatEdges[edge] = 1;
  }

  const parents = Array.from({ length: mesh.faceCount }, (_, face) => face);
  const dissolved = new Uint8Array(mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!flatEdges[edge]) continue;
    const [firstFace, secondFace] = table.faces[edge];
    parents[findRoot(parents, firstFace)] = findRoot(parents, secondFace);
    dissolved[edge] = 1;
  }

  const members = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    const root = findRoot(parents, face);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(face);
  }

  const original = facePolygons(mesh);
  const polygons = [];
  for (const faces of members.values()) {
    if (faces.length === 1) {
      polygons.push(original[faces[0]]);
      continue;
    }
    const merged = buildGroupPolygon(mesh, faces, dissolved, original);
    if (merged) {
      polygons.push(merged);
    } else {
      for (const face of faces) polygons.push(original[face]);
    }
  }

  const boundaryVertices = new Set();
  if (!allBoundaries) {
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (table.faces[edge].length !== 2) {
        boundaryVertices.add(mesh.edgeVertices[edge * 2]);
        boundaryVertices.add(mesh.edgeVertices[edge * 2 + 1]);
      }
    }
  }

  const neighbors = vertexNeighbors(polygons);
  const straight = new Set();
  for (const [vertex, around] of neighbors) {
    if (around.size !== 2 || (!allBoundaries && boundaryVertices.has(vertex))) continue;
    const [firstNeighbor, secondNeighbor] = [...around];
    const incoming = edgeUnitDirection(mesh, firstNeighbor, vertex);
    const outgoing = edgeUnitDirection(mesh, vertex, secondNeighbor);
    const cosine = incoming[0] * outgoing[0] + incoming[1] * outgoing[1] + incoming[2] * outgoing[2];
    if (cosine >= limit) straight.add(vertex);
  }

  for (const polygon of polygons) {
    const removing = polygon.vertices.filter(vertex => straight.has(vertex)).length;
    if (polygon.vertices.length - removing < 3) {
      for (const vertex of polygon.vertices) straight.delete(vertex);
    }
  }
  for (const polygon of polygons) {
    const keepMask = polygon.vertices.map(vertex => !straight.has(vertex));
    if (keepMask.every(Boolean)) continue;
    polygon.vertices = polygon.vertices.filter((_, index) => keepMask[index]);
    polygon.sourceCorners = polygon.sourceCorners.filter((_, index) => keepMask[index]);
    polygon.sourceEdges = polygon.sourceEdges.filter((_, index) => keepMask[index]);
  }

  const reduced = polygons.length === mesh.faceCount && straight.size === 0
    ? mesh
    : buildPolygonMesh(mesh, polygons);

  return {
    mesh: reduced,
    faces: { before: mesh.faceCount, after: reduced.faceCount },
    triangles: { before: triangleCountOf(mesh), after: triangleCountOf(reduced) },
    reachedTarget: true,
    mode: 'planar',
  };
}

function unsubdivideCheckerboardStep(mesh) {
  for (let face = 0; face < mesh.faceCount; face++) {
    if (mesh.faceOffsets[face + 1] - mesh.faceOffsets[face] !== 4) return null;
  }
  const neighbors = Array.from({ length: mesh.vertexCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    neighbors[first].push(second);
    neighbors[second].push(first);
  }
  const vertexFaces = Array.from({ length: mesh.vertexCount }, () => []);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      vertexFaces[mesh.cornerVertices[corner]].push(face);
    }
  }

  const color = new Int8Array(mesh.vertexCount).fill(-1);
  const boundary = new Uint8Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (vertexFaces[vertex].length !== neighbors[vertex].length) boundary[vertex] = 1;
  }

  const originalPolygons = facePolygons(mesh);
  const outPolygons = [];
  for (let seed = 0; seed < mesh.vertexCount; seed++) {
    if (color[seed] !== -1 || neighbors[seed].length === 0) continue;
    const piece = [seed];
    color[seed] = 0;
    for (let index = 0; index < piece.length; index++) {
      const vertex = piece[index];
      for (const other of neighbors[vertex]) {
        if (color[other] === -1) {
          color[other] = 1 - color[vertex];
          piece.push(other);
        } else if (color[other] === color[vertex]) {
          return null;
        }
      }
    }

    let chosenClass = -1;
    for (const candidate of [0, 1]) {
      const members = piece.filter(vertex => color[vertex] === candidate);
      if (members.length > 0 && members.every(vertex => !boundary[vertex] && vertexFaces[vertex].length >= 3)) {
        chosenClass = candidate;
        break;
      }
    }
    if (chosenClass < 0) return null;

    for (const vertex of piece) {
      if (color[vertex] !== chosenClass) continue;
      const quads = vertexFaces[vertex].map(face => {
        const corners = originalPolygons[face].vertices;
        const pos = corners.indexOf(vertex);
        return {
          face,
          prevVert: corners[(pos + 3) % 4],
          nextVert: corners[(pos + 1) % 4],
          prevCorner: originalPolygons[face].sourceCorners[(pos + 3) % 4],
        };
      });
      const byNext = new Map(quads.map(item => [item.nextVert, item]));
      if (byNext.size !== quads.length) return null;
      const loop = [];
      const cornerSources = [];
      let entry = quads[0];
      do {
        loop.push(entry.nextVert);
        cornerSources.push(entry.prevCorner);
        entry = byNext.get(entry.prevVert);
      } while (entry && entry !== quads[0] && loop.length <= quads.length);
      if (entry !== quads[0] || loop.length !== quads.length || new Set(loop).size !== loop.length) return null;
      const basePoly = originalPolygons[quads[0].face];
      outPolygons.push({
        vertices: loop,
        sourceFace: basePoly.sourceFace,
        sourceCorners: cornerSources,
        sourceEdges: loop.map(() => -1),
        keepTags: true,
        tags: [...basePoly.tags],
      });
    }
  }
  if (outPolygons.length < 2) return null;
  return buildPolygonMesh(mesh, outPolygons);
}

function decimateUnsubdivide(mesh, { iterations = 2 } = {}) {
  requireFiniteInRange('decimateMesh', 'iterations', iterations, 1, 16, true);
  let current = mesh;
  let iterationsApplied = 0;
  let reachedTarget = true;

  while (iterationsApplied + 2 <= iterations) {
    try {
      current = unsubdivideMesh(current).mesh;
      iterationsApplied += 2;
    } catch {
      reachedTarget = false;
      break;
    }
  }

  if (reachedTarget && iterations - iterationsApplied === 1) {
    const stepped = unsubdivideCheckerboardStep(current);
    if (stepped) {
      current = stepped;
      iterationsApplied += 1;
    } else {
      reachedTarget = false;
    }
  }

  return {
    mesh: current,
    faces: { before: mesh.faceCount, after: current.faceCount },
    triangles: { before: triangleCountOf(mesh), after: triangleCountOf(current) },
    iterationsApplied,
    reachedTarget: iterationsApplied === iterations,
    mode: 'unsubdivide',
  };
}

/**
 * Reduce or simplify a mesh using one of three modes:
 * - `collapse` (default): quadric edge collapse toward `ratio` of input triangles.
 * - `planar`: dissolve coplanar edges within `angleLimit` degrees respecting optional `delimit` borders.
 * - `unsubdivide`: reverse Catmull-Clark subdivision levels (`iterations`).
 */
export function decimateMesh(mesh, options = {}) {
  const mode = options.mode ?? 'collapse';
  if (!DECIMATE_MODES.includes(mode)) {
    throw new RangeError(`decimateMesh: mode was "${mode}"; pass one of ${DECIMATE_MODES.join(', ')}.`);
  }
  if (mode !== 'collapse' && (options.symmetry !== undefined || options.group !== undefined || options.invertGroup !== undefined)) {
    throw new RangeError(`decimateMesh: symmetry, group and invertGroup work in collapse mode only, and mode was "${mode}"; drop them or pass mode: 'collapse'.`);
  }
  if (mode === 'planar') return decimatePlanar(mesh, options);
  if (mode === 'unsubdivide') return decimateUnsubdivide(mesh, options);

  const { ratio } = options;
  if (typeof ratio !== 'number' || !(ratio > 0) || ratio > 1) throw new RangeError('ratio must be above 0 and at most 1.');
  checkCollapseOptions(options);
  const needsSymmetryOrGroup = options.symmetry !== undefined || options.group !== undefined;
  const accelerated = needsSymmetryOrGroup ? null : decimateAccelerator?.(mesh, ratio);
  if (accelerated) return accelerated;

  const decimator = new Decimator(mesh, options);
  const before = decimator.aliveCount;
  const target = Math.max(MIN_DECIMATED_TRIANGLES, Math.ceil(before * ratio));
  decimator.run(target);
  const reduced = decimator.result();
  return { mesh: reduced, triangles: { before, after: reduced.faceCount }, reachedTarget: reduced.faceCount <= target };
}
