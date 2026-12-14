import { vertexGroupWeights, MAX_MESH_VERTICES } from './mesh-data.js';
import { MATERIAL_SLOT_ATTRIBUTE, MAX_MATERIAL_SLOTS } from './mesh-operations.js';
import { MeshBuilder } from './mesh-stack.js';
import { edgeCornerTable, cornerFaces, UnionFind } from './mesh-topology.js';
import { assertNoCoincidentFaces, measureShellOverlap, meshDiagonal } from './mesh-solidify-checks.js';
import { registerSolidifyComplex } from './solidify-complex-hooks.js';

// Solidify, complex mode: every face becomes a slab whose two sides are offset planes. Around an edge shared by any
// number of faces the sides that face the same gap join into one shell vertex line, so the result is the boundary of
// the union of the slabs: closed, manifold and with nothing inside, even for a T-shaped sheet.

export const SOLIDIFY_THICKNESS_MODES = Object.freeze(['fixed', 'even', 'constraints']);
export const DEFAULT_MAX_REACH = 3;
const OPTION_NAMES = Object.freeze(['mode', 'thickness', 'offset', 'thicknessMode', 'maxReach', 'group', 'groupFactor', 'rim', 'materialOffset', 'rimMaterialOffset', 'name', 'maxVertices', 'maxFaces']);
const MIN_EVEN_COSINE = 0.25;
const SAME_PLANE_DOT = 1 - 1e-12;
const OUTER = 0;
const INNER = 1;

/**
 * Shell vertex offset from the planes of its faces. Each plane i asks for `normals[i] . offset = distances[i]`, where the normal
 * points out of the solid. One, two or three distinct planes are solved directly, more by least squares, and a
 * singular set (parallel or coplanar normals) falls back to the least squares answer of smallest length.
 * The offset is cut to `maxReach` times the largest distance asked, so a very sharp corner does not shoot away.
 * Returns { offset: [x, y, z], clamped }.
 */
export function solveShellOffset(normals, distances, maxReach = DEFAULT_MAX_REACH) {
  const planes = distinctPlanes(normals, distances);
  let offset = solvePlanes(planes);
  const reach = maxReach * Math.max(0, ...distances.map(Math.abs));
  const length = Math.hypot(offset[0], offset[1], offset[2]);
  const clamped = length > reach;
  if (clamped) offset = offset.map(value => value * reach / length);
  return { offset, clamped };
}

function distinctPlanes(normals, distances) {
  const planes = [];
  normals.forEach((normal, index) => {
    const same = planes.some(plane => dot(plane.normal, normal) > SAME_PLANE_DOT && Math.abs(plane.distance - distances[index]) <= 1e-12 + 1e-9 * Math.abs(distances[index]));
    if (!same) planes.push({ normal, distance: distances[index] });
  });
  return planes;
}

function solvePlanes(planes) {
  if (planes.length === 0) return [0, 0, 0];
  if (planes.length === 1) return planes[0].normal.map(value => value * planes[0].distance);
  if (planes.length <= 3) {
    const gram = planes.map(first => planes.map(second => dot(first.normal, second.normal)));
    const coefficients = solveSquare(gram, planes.map(plane => plane.distance), 1e-9);
    if (coefficients) return combine(planes, coefficients);
  }
  return leastSquares(planes);
}

function combine(planes, coefficients) {
  const offset = [0, 0, 0];
  planes.forEach((plane, index) => {
    for (let axis = 0; axis < 3; axis++) offset[axis] += plane.normal[axis] * coefficients[index];
  });
  return offset;
}

function leastSquares(planes) {
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const right = [0, 0, 0];
  for (const { normal, distance } of planes) {
    for (let row = 0; row < 3; row++) {
      right[row] += normal[row] * distance;
      for (let column = 0; column < 3; column++) matrix[row][column] += normal[row] * normal[column];
    }
  }
  const ridge = 1e-10 * planes.length;
  for (let axis = 0; axis < 3; axis++) matrix[axis][axis] += ridge;
  return solveSquare(matrix, right, 0) ?? [0, 0, 0];
}

/** Gaussian elimination with partial pivoting; null when the determinant is not above `minDeterminant`. */
function solveSquare(matrix, right, minDeterminant) {
  const size = right.length;
  const rows = matrix.map((row, index) => [...row, right[index]]);
  let determinant = 1;
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    if (rows[pivot][column] === 0) return null;
    if (pivot !== column) {
      [rows[pivot], rows[column]] = [rows[column], rows[pivot]];
      determinant = -determinant;
    }
    determinant *= rows[column][column];
    for (let row = column + 1; row < size; row++) {
      const factor = rows[row][column] / rows[column][column];
      for (let index = column; index <= size; index++) rows[row][index] -= factor * rows[column][index];
    }
  }
  if (Math.abs(determinant) <= minDeterminant) return null;
  const solution = new Array(size).fill(0);
  for (let row = size - 1; row >= 0; row--) {
    let value = rows[row][size];
    for (let column = row + 1; column < size; column++) value -= rows[row][column] * solution[column];
    solution[row] = value / rows[row][row];
  }
  return solution;
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function validateOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('solidifyMeshComplex needs options like { thickness: 0.1 }.');
  }
  const unknown = Object.keys(options).filter(key => !OPTION_NAMES.includes(key));
  if (unknown.length) throw new RangeError(`solidify does not know the option ${unknown.map(key => JSON.stringify(key)).join(', ')}. Valid options: ${OPTION_NAMES.join(', ')}.`);
  const { mode = 'complex', thickness, offset = -1, thicknessMode = 'constraints', maxReach = DEFAULT_MAX_REACH, groupFactor = 0, maxVertices = 250_000, maxFaces = 250_000, materialOffset = 0, rimMaterialOffset = 0 } = options;
  if (mode !== 'complex') throw new RangeError(`solidifyMeshComplex runs mode "complex", not ${JSON.stringify(mode)}. Pass mode: "complex" or leave it out; the default simple mode is solidifyMesh.`);
  if (!Number.isFinite(thickness) || thickness <= 0) throw new RangeError(`solidify thickness must be a finite number above 0, got ${thickness}. Pass a wall thickness such as 0.05.`);
  if (!Number.isFinite(offset) || offset < -1 || offset > 1) throw new RangeError(`solidify offset must be a number from -1 to 1, got ${offset}. Pass -1 (inward), 0 (centred) or 1 (outward).`);
  if (!SOLIDIFY_THICKNESS_MODES.includes(thicknessMode)) throw new RangeError(`solidify thicknessMode must be one of ${SOLIDIFY_THICKNESS_MODES.join(', ')}, got ${JSON.stringify(thicknessMode)}.`);
  if (!Number.isFinite(maxReach) || maxReach < 1 || maxReach > 100) throw new RangeError(`solidify maxReach must be a number from 1 to 100, got ${maxReach}. The default is ${DEFAULT_MAX_REACH}.`);
  if (!Number.isFinite(groupFactor) || groupFactor < 0 || groupFactor > 1) throw new RangeError(`solidify groupFactor must be a number from 0 to 1, got ${groupFactor}.`);
  if (options.rim !== undefined && typeof options.rim !== 'boolean') throw new RangeError(`solidify rim must be true or false, got ${JSON.stringify(options.rim)}. Pass true to close open borders with side quads or false to leave them open.`);
  for (const [label, value] of [['materialOffset', materialOffset], ['rimMaterialOffset', rimMaterialOffset]]) {
    if (!Number.isInteger(value) || value < 0 || value >= MAX_MATERIAL_SLOTS) throw new RangeError(`solidify ${label} must be a whole number from 0 to ${MAX_MATERIAL_SLOTS - 1}, got ${value}.`);
  }
  for (const [label, value] of [['maxVertices', maxVertices], ['maxFaces', maxFaces]]) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_MESH_VERTICES) throw new RangeError(`solidify ${label} must be a whole number from 1 to ${MAX_MESH_VERTICES}, got ${value}.`);
  }
  return { ...options, offset, thicknessMode, maxReach, groupFactor, maxVertices, maxFaces, materialOffset, rimMaterialOffset };
}

/** Float64 unit normal of every face (zeros for a degenerate one) and the count of degenerate faces. */
function faceFrames(mesh) {
  const positions = mesh.positions;
  const normals = new Float64Array(mesh.faceCount * 3);
  const degenerate = new Uint8Array(mesh.faceCount);
  const scale = meshDiagonal(mesh);
  const minimumLength = 1e-12 * scale * scale;
  let count = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let x = 0;
    let y = 0;
    let z = 0;
    for (let corner = start; corner < end; corner++) {
      const current = mesh.cornerVertices[corner] * 3;
      const next = mesh.cornerVertices[corner + 1 === end ? start : corner + 1] * 3;
      x += (positions[current + 1] - positions[next + 1]) * (positions[current + 2] + positions[next + 2]);
      y += (positions[current + 2] - positions[next + 2]) * (positions[current] + positions[next]);
      z += (positions[current] - positions[next]) * (positions[current + 1] + positions[next + 1]);
    }
    const length = Math.hypot(x, y, z);
    if (!(length > minimumLength)) {
      degenerate[face] = 1;
      count++;
      continue;
    }
    normals.set([x / length, y / length, z / length], face * 3);
  }
  return { normals, degenerate, count };
}

function cornerAngles(mesh) {
  const positions = mesh.positions;
  const angles = new Float64Array(mesh.cornerCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const previous = mesh.cornerVertices[corner === start ? end - 1 : corner - 1] * 3;
      const current = mesh.cornerVertices[corner] * 3;
      const next = mesh.cornerVertices[corner + 1 === end ? start : corner + 1] * 3;
      const first = [0, 1, 2].map(axis => positions[previous + axis] - positions[current + axis]);
      const second = [0, 1, 2].map(axis => positions[next + axis] - positions[current + axis]);
      const cross = [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
      angles[corner] = Math.atan2(Math.hypot(...cross), dot(first, second));
    }
  }
  return angles;
}

/**
 * Join the face sides that look into the same gap around every edge. A node is a face corner and a side (0 outer, along the face
 * normal; 1 inner, against it). Faces around an edge are sorted by angle; the side of a face that turns toward the next face
 * joins the side of that face that turns back, so each pair of neighbours gets its own wall.
 */
function joinSides(mesh, table, frames, groups, faceOfCorner, splitKeys) {
  const sets = new UnionFind(mesh.cornerCount * 4);
  const nextOf = corner => nextCorner(mesh, faceOfCorner, corner);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    for (const side of [OUTER, INNER]) {
      if (!splitKeys.has(corner * 2 + side)) sets.union(halfNode(corner, 0, side), halfNode(corner, 1, side));
    }
  }
  const positions = mesh.positions;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const corners = Array.from(table.edgeCorners.subarray(table.edgeOffsets[edge], table.edgeOffsets[edge + 1]));
    if (corners.length === 1) {
      boundaryEdges++;
      continue;
    }
    if (corners.length > 2) nonManifoldEdges++;
    const from = mesh.edgeVertices[edge * 2] * 3;
    const to = mesh.edgeVertices[edge * 2 + 1] * 3;
    const axis = normalize([positions[to] - positions[from], positions[to + 1] - positions[from + 1], positions[to + 2] - positions[from + 2]]);
    const entries = corners.map(corner => {
      const startsAtFrom = mesh.cornerVertices[corner] * 3 === from;
      const startHalf = corner * 2;
      const endHalf = nextOf(corner) * 2 + 1;
      return { corner, face: faceOfCorner[corner], atFrom: startsAtFrom ? startHalf : endHalf, atTo: startsAtFrom ? endHalf : startHalf, away: awayFromEdge(frames, faceOfCorner[corner], axis, startsAtFrom ? 1 : -1) };
    });
    const reference = entries.find(entry => entry.away) ?? null;
    const side = reference ? cross(axis, reference.away) : null;
    for (const entry of entries) entry.angle = entry.away ? (Math.atan2(dot(entry.away, side), dot(entry.away, reference.away)) + 2 * Math.PI) % (2 * Math.PI) : 0;
    entries.sort((first, second) => first.angle - second.angle || first.face - second.face);
    entries.forEach((entry, index) => {
      const following = entries[(index + 1) % entries.length];
      const first = sideFacing(entry.away && cross(axis, entry.away), entry.face, frames);
      const second = sideFacing(following.away && cross(axis, following.away).map(value => -value), following.face, frames);
      for (const [firstHalf, secondHalf] of [[entry.atFrom, following.atFrom], [entry.atTo, following.atTo]]) sets.union(firstHalf * 2 + first, secondHalf * 2 + second);
    });
  }
  groups.boundaryEdges = boundaryEdges;
  groups.nonManifoldEdges = nonManifoldEdges;
  return sets;
}

/** A face corner has two halves: slot 0 for the edge that leaves it and slot 1 for the edge that arrives. */
const halfNode = (corner, slot, side) => (corner * 2 + slot) * 2 + side;

function nextCorner(mesh, faceOfCorner, corner) {
  const face = faceOfCorner[corner];
  return corner + 1 === mesh.faceOffsets[face + 1] ? mesh.faceOffsets[face] : corner + 1;
}

function previousCorner(mesh, faceOfCorner, corner) {
  const face = faceOfCorner[corner];
  return corner === mesh.faceOffsets[face] ? mesh.faceOffsets[face + 1] - 1 : corner - 1;
}

/**
 * Ends of a free edge (a wall that stops inside a surface) whose outer and inner side were joined into one shell vertex, which
 * happens when the surface closes around that vertex: the wall would pinch to a point.
 */
function pinchedEnds(mesh, table, sets, faceOfCorner) {
  const ends = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 1) continue;
    const corner = table.edgeCorners[table.edgeOffsets[edge]];
    for (const [wallCorner, slot] of [[corner, 0], [nextCorner(mesh, faceOfCorner, corner), 1]]) {
      const root = sets.find(halfNode(wallCorner, slot, OUTER));
      if (root === sets.find(halfNode(wallCorner, slot, INNER))) ends.push({ edge, wallCorner, slot, root, splitKeys: new Set() });
    }
  }
  return ends;
}

/** Corners (as corner * 2 + side) of the faces on the shared edge that leaves a pinched wall end, on the joined side, with no free edge. */
function splitCandidates(mesh, table, sets, faceOfCorner, end) {
  const { wallCorner, slot } = end;
  const vertex = mesh.cornerVertices[wallCorner];
  const sharedEdge = slot === 0 ? mesh.cornerEdges[previousCorner(mesh, faceOfCorner, wallCorner)] : mesh.cornerEdges[wallCorner];
  const isFree = edge => table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] === 1;
  const keys = [];
  for (const edgeCorner of table.edgeCorners.subarray(table.edgeOffsets[sharedEdge], table.edgeOffsets[sharedEdge + 1])) {
    const corner = mesh.cornerVertices[edgeCorner] === vertex ? edgeCorner : nextCorner(mesh, faceOfCorner, edgeCorner);
    if (isFree(mesh.cornerEdges[corner]) || isFree(mesh.cornerEdges[previousCorner(mesh, faceOfCorner, corner)])) continue;
    for (const side of [OUTER, INNER]) {
      if (sets.find(halfNode(corner, 0, side)) === end.root || sets.find(halfNode(corner, 1, side)) === end.root) keys.push(corner * 2 + side);
    }
  }
  return keys;
}

function wallEndError(mesh, end) {
  const from = mesh.edgeVertices[end.edge * 2];
  const to = mesh.edgeVertices[end.edge * 2 + 1];
  const vertex = mesh.cornerVertices[end.wallCorner];
  return new RangeError(`solidify complex cannot close the end of the wall edge ${from}-${to} at vertex ${vertex}: the surface around that vertex closes behind it. Make the wall start on the border of the surface, or split the surface along the wall.`);
}

/**
 * Join the sides. Where a wall ends inside a closed fan of faces, the faces on the wall's edge get a second corner at that vertex (one
 * for the wall side, one for the rest of the fan) so the end of the wall has shell vertices of its own.
 */
function joinWithWallEnds(mesh, table, frames, counts, faceOfCorner, rim) {
  const splitKeys = new Set();
  const known = new Map();
  for (let round = 0; ; round++) {
    const sets = joinSides(mesh, table, frames, counts, faceOfCorner, splitKeys);
    const ends = rim ? pinchedEnds(mesh, table, sets, faceOfCorner) : [];
    if (!ends.length) return { sets, wallEnds: [...known.values()] };
    let added = false;
    for (const end of ends) {
      const record = known.get(`${end.wallCorner}:${end.slot}`) ?? end;
      known.set(`${end.wallCorner}:${end.slot}`, record);
      for (const key of splitCandidates(mesh, table, sets, faceOfCorner, end)) {
        record.splitKeys.add(key);
        if (!splitKeys.has(key)) added = true;
        splitKeys.add(key);
      }
    }
    if (!added || round > 8) throw wallEndError(mesh, ends[0]);
  }
}

/** The side of a face (outer along its normal, inner against it) that looks toward `direction`. */
function sideFacing(direction, face, frames) {
  if (!direction || frames.degenerate[face]) return OUTER;
  return dot(direction, frames.normals.subarray(face * 3, face * 3 + 3)) < 0 ? INNER : OUTER;
}

/**
 * Unit direction from the edge into the face, perpendicular to the edge: the interior lies to the left of the way the face walks the
 * edge (normal x walking direction), so a concave face is read at the edge and not from the mean of its corners. `walk` is 1 when the
 * face walks the edge along `axis`, -1 against it. Null for a face with no area or one that lies along the edge.
 */
function awayFromEdge(frames, face, axis, walk) {
  if (frames.degenerate[face]) return null;
  const normal = frames.normals.subarray(face * 3, face * 3 + 3);
  const away = cross(normal, axis.map(value => value * walk));
  const length = Math.hypot(...away);
  return length > 1e-12 ? away.map(value => value / length) : null;
}

function normalize(vector) {
  const length = Math.hypot(...vector);
  return length > 0 ? vector.map(value => value / length) : [0, 0, 0];
}

function cross(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

/** Offset of one shell vertex from the sides that joined into it. */
function shellOffset(nodes, context) {
  const { mesh, frames, angles, faceOfCorner, shifts, thicknessMode, maxReach, vertexScale } = context;
  const normals = [];
  const distances = [];
  const weights = [];
  const seen = new Set();
  for (const node of nodes) {
    const corner = node >> 2;
    const side = node & 1;
    if (seen.has(corner * 2 + side)) continue;
    seen.add(corner * 2 + side);
    const face = faceOfCorner[corner];
    if (frames.degenerate[face]) continue;
    const sign = side === OUTER ? 1 : -1;
    const normal = [0, 1, 2].map(axis => sign * frames.normals[face * 3 + axis]);
    normals.push(normal);
    distances.push(shifts[side] * vertexScale(mesh.cornerVertices[corner]));
    weights.push(angles[corner]);
  }
  if (thicknessMode === 'constraints') return solveShellOffset(normals, distances, maxReach);
  const planes = distinctPlanes(normals, distances);
  const direction = normalize(normals.reduce((sum, normal, index) => sum.map((value, axis) => value + normal[axis] * weights[index]), [0, 0, 0]));
  const lead = direction.some(Boolean) ? direction : (normals[0] ?? [0, 0, 0]);
  const mean = planes.reduce((sum, plane) => sum + plane.distance, 0) / Math.max(1, planes.length);
  let scale = 1;
  if (thicknessMode === 'even' && planes.length) scale = 1 / Math.max(MIN_EVEN_COSINE, planes.reduce((sum, plane) => sum + dot(plane.normal, lead), 0) / planes.length);
  const reach = maxReach * Math.max(0, ...distances.map(Math.abs));
  const length = Math.abs(mean * scale);
  const limited = length > reach;
  const factor = limited ? reach / length : 1;
  return { offset: lead.map(value => value * mean * scale * factor), clamped: limited };
}

/**
 * Close the hole that rim quads leave where a wall of three or more sheets ends: the rim edges that join an outer and an inner shell
 * vertex and are used by one quad only form a loop, and one face over each loop closes it.
 */
function capLoops(rimQuads) {
  const uses = new Map();
  for (const quad of rimQuads) {
    for (const [from, to] of quad.endEdges) {
      if (from === to) continue;
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      const entry = uses.get(key) ?? { count: 0, from, to, face: quad.face };
      entry.count++;
      uses.set(key, entry);
    }
  }
  const outgoing = new Map();
  const sourceOf = new Map();
  for (const entry of uses.values()) {
    if (entry.count !== 1) continue;
    outgoing.set(entry.to, [...(outgoing.get(entry.to) ?? []), entry.from]);
    sourceOf.set(entry.to, entry.face);
  }
  const loops = [];
  let unclosed = 0;
  for (const start of [...outgoing.keys()].sort((a, b) => a - b)) {
    if (!outgoing.get(start)?.length) continue;
    const loop = [start];
    let current = outgoing.get(start).shift();
    while (current !== start && loop.length <= uses.size) {
      loop.push(current);
      const options = outgoing.get(current);
      if (!options?.length) break;
      current = options.shift();
    }
    if (current === start && loop.length >= 3) loops.push({ vertices: loop, face: sourceOf.get(start) });
    else unclosed += loop.length;
  }
  return { loops, unclosed };
}

function shiftSlots(mesh, innerStart, rimStart, innerShift, rimShift) {
  const attribute = mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE];
  if (!attribute) return;
  for (let face = innerStart; face < mesh.faceCount; face++) {
    const slot = attribute.data[face] + (face >= rimStart ? rimShift : innerShift);
    if (slot >= MAX_MATERIAL_SLOTS) throw new RangeError(`solidify material offset gives slot ${slot}, over the last slot ${MAX_MATERIAL_SLOTS - 1}. Pass a smaller offset.`);
    attribute.data[face] = slot;
  }
}

const WELD_TOLERANCE = 1e-6;

const cornerAtVertex = (mesh, faceOfCorner, corner, vertex) => (mesh.cornerVertices[corner] === vertex ? corner : nextCorner(mesh, faceOfCorner, corner));

/** Groups the corners that sit at one source vertex and are linked by faces sharing an edge there (one group per fan of faces). */
function cornerFans(mesh, table, faceOfCorner) {
  const fans = new UnionFind(mesh.cornerCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = table.edgeOffsets[edge];
    const last = table.edgeOffsets[edge + 1];
    if (last - first < 2) continue;
    for (let end = 0; end < 2; end++) {
      const vertex = mesh.edgeVertices[edge * 2 + end];
      const anchor = cornerAtVertex(mesh, faceOfCorner, table.edgeCorners[first], vertex);
      for (let slot = first + 1; slot < last; slot++) fans.union(anchor, cornerAtVertex(mesh, faceOfCorner, table.edgeCorners[slot], vertex));
    }
  }
  return fans;
}

/**
 * Shell vertices of one source vertex that land on the same point (two walls that meet there leave gaps whose sides all touch the
 * surface at that vertex) are the same vertex of the solid. Only shell vertices in the same fan of faces around the source vertex merge:
 * two faces that touch at that vertex alone stay apart, or the solid would pinch there. Returns the shell vertices to keep and, for every shell vertex, its index
 * among them.
 */
function weldCoincidentShellVertices(mesh, shellSources, shellShifts, shellFans) {
  const tolerance = WELD_TOLERANCE * meshDiagonal(mesh);
  const bySource = new Map();
  const indexOf = new Uint32Array(shellSources.length);
  const kept = [];
  for (let shellVertex = 0; shellVertex < shellSources.length; shellVertex++) {
    const peerKey = `${shellSources[shellVertex]}:${shellFans[shellVertex]}`;
    const peers = bySource.get(peerKey) ?? [];
    bySource.set(peerKey, peers);
    const twin = peers.find(peer => Math.hypot(shellShifts[peer * 3] - shellShifts[shellVertex * 3], shellShifts[peer * 3 + 1] - shellShifts[shellVertex * 3 + 1], shellShifts[peer * 3 + 2] - shellShifts[shellVertex * 3 + 2]) <= tolerance);
    if (twin === undefined) {
      peers.push(shellVertex);
      indexOf[shellVertex] = kept.length;
      kept.push(shellVertex);
    } else {
      indexOf[shellVertex] = indexOf[twin];
    }
  }
  return { kept, indexOf };
}

/** Add a face after dropping the corners that repeat the corner before them; a face left with fewer than three corners is not added. */
function addCollapsedFace(builder, vertices, options, sourceCorners = null, sourceEdges = null) {
  const keep = vertices.map((vertex, index) => vertex !== vertices[(index + 1) % vertices.length]);
  if (keep.filter(Boolean).length < 3) return;
  const pick = list => (list ? list.filter((_, index) => keep[index]) : null);
  builder.addFace(pick(vertices), { ...options, sourceCorners: pick(sourceCorners), sourceEdges: pick(sourceEdges) });
}

function sameVertexSet(mesh, first, second) {
  const start = mesh.faceOffsets[first];
  const count = mesh.faceOffsets[first + 1] - start;
  if (count !== mesh.faceOffsets[second + 1] - mesh.faceOffsets[second]) return false;
  const sortedVertices = face => Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1])).sort((a, b) => a - b);
  const firstVertices = sortedVertices(first);
  const secondVertices = sortedVertices(second);
  return firstVertices.every((vertex, index) => vertex === secondVertices[index]);
}

/**
 * True when an earlier face has the same vertices as this one, in any order. Faces are hashed by their vertex set (a sum, so the order
 * does not matter) and the sets are compared only when two hashes meet; the face is remembered for the faces after it.
 */
function repeatsEarlierFace(mesh, face, seen) {
  let hash = 0;
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    const vertex = mesh.cornerVertices[corner];
    hash = (hash + Math.imul(vertex + 1, 0x9e3779b1) + Math.imul(vertex ^ 0x5bd1e995, 0x85ebca6b)) | 0;
  }
  const earlier = seen.get(hash);
  if (earlier === undefined) {
    seen.set(hash, face);
    return false;
  }
  const candidates = Array.isArray(earlier) ? earlier : [earlier];
  if (candidates.some(other => sameVertexSet(mesh, face, other))) return true;
  seen.set(hash, [...candidates, face]);
  return false;
}

/**
 * The cheap topology check on the finished solid: no face with a repeated vertex or no area, and every edge used by exactly two faces
 * in opposite directions. Returns a message naming the first source edge or vertex and what to change, or null when the solid is sound.
 */
function findSolidFlaw({ result, resultSources, faceSources }, degenerateFaces, closedRequired) {
  const positions = result.positions;
  const minimumLength = 1e-12 * meshDiagonal(result) ** 2;
  const advice = 'Walls this close together cannot be told apart at this thickness: set offset to 0, lower thickness, or separate the walls.';
  const sourceEdgeName = (first, second) => (first === second ? `vertex ${first}` : `edge ${Math.min(first, second)}-${Math.max(first, second)}`);
  const vertexCount = result.vertexCount;
  const uses = new Map();
  const faceKeys = new Map();
  for (let face = 0; face < result.faceCount; face++) {
    const start = result.faceOffsets[face];
    const end = result.faceOffsets[face + 1];
    if (repeatsEarlierFace(result, face, faceKeys)) return `solidify complex built two faces on the same points next to source vertex ${resultSources[result.cornerVertices[start]]}: the wall has no thickness there. A vertex group that is 0 there with groupFactor 0 does this: raise groupFactor, or give the group a weight above 0.`;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let corner = start; corner < end; corner++) {
      const current = result.cornerVertices[corner];
      const next = result.cornerVertices[corner + 1 === end ? start : corner + 1];
      if (current === next) return `solidify complex built a face with a repeated vertex at source ${sourceEdgeName(resultSources[current], resultSources[next])}. ${advice}`;
      const from = current * 3;
      const to = next * 3;
      x += (positions[from + 1] - positions[to + 1]) * (positions[from + 2] + positions[to + 2]);
      y += (positions[from + 2] - positions[to + 2]) * (positions[from] + positions[to]);
      z += (positions[from] - positions[to]) * (positions[from + 1] + positions[to + 1]);
      const key = Math.min(current, next) * vertexCount + Math.max(current, next);
      uses.set(key, (uses.get(key) ?? 0) + (current < next ? 1 : 1024));
    }
    if (!(Math.hypot(x, y, z) > minimumLength) && !degenerateFaces[faceSources[face]]) {
      const vertex = resultSources[result.cornerVertices[start]];
      return `solidify complex built a face with no area next to source vertex ${vertex}. ${advice}`;
    }
  }
  for (let face = 0; face < result.faceCount; face++) {
    for (let corner = result.faceOffsets[face]; corner < result.faceOffsets[face + 1]; corner++) {
      const next = result.cornerVertices[corner + 1 === result.faceOffsets[face + 1] ? result.faceOffsets[face] : corner + 1];
      const current = result.cornerVertices[corner];
      const useCount = uses.get(Math.min(current, next) * vertexCount + Math.max(current, next));
      if (useCount === 1025 || (!closedRequired && (useCount === 1 || useCount === 1024))) continue;
      const total = uses.get(Math.min(current, next) * vertexCount + Math.max(current, next));
      const description = `${total % 1024} forward and ${Math.floor(total / 1024)} backward faces`;
      return `solidify complex cannot build a closed solid at source ${sourceEdgeName(resultSources[current], resultSources[next])}: an edge there has ${description} where it needs one each. ${advice}`;
    }
  }
  return null;
}

/** A corner whose two halves ended up in different shell vertices adds a second vertex to the face, in the order the face is walked. */
function addShellFace(builder, mesh, face, shellVertices, side, tags) {
  const corners = [];
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) corners.push(corner);
  const inner = side === INNER;
  if (inner) corners.reverse();
  const vertices = [];
  const sourceCorners = [];
  const sourceEdges = [];
  corners.forEach((corner, index) => {
    const leaving = shellVertices[halfNode(corner, 0, side)];
    const arriving = shellVertices[halfNode(corner, 1, side)];
    const walked = inner ? [leaving, arriving] : [arriving, leaving];
    const nextEdge = inner ? mesh.cornerEdges[corners[(index + 1) % corners.length]] : mesh.cornerEdges[corner];
    if (walked[0] !== walked[1]) {
      vertices.push(walked[0]);
      sourceCorners.push(corner);
      sourceEdges.push(-1);
    }
    vertices.push(walked[1]);
    sourceCorners.push(corner);
    sourceEdges.push(nextEdge);
  });
  addCollapsedFace(builder, vertices, { sourceFace: face, keepTags: !inner, tags }, sourceCorners, sourceEdges);
}

/** The shell vertex that sits between the outer and inner vertex of a wall end, by wall corner and slot, where the wall stops inside a fan. */
function wallEndMiddles(wallEnds, shellVertices) {
  const middles = new Map();
  for (const end of wallEnds) {
    const outer = shellVertices[halfNode(end.wallCorner, end.slot, OUTER)];
    const inner = shellVertices[halfNode(end.wallCorner, end.slot, INNER)];
    const found = new Set();
    for (const key of end.splitKeys) {
      for (const slot of [0, 1]) found.add(shellVertices[halfNode(key >> 1, slot, key & 1)]);
    }
    found.delete(outer);
    found.delete(inner);
    if (found.size === 1) middles.set(`${end.wallCorner}:${end.slot}`, [...found][0]);
  }
  return middles;
}

/** The side quad of a free edge, with the middle vertex of a wall end added where there is one; `endEdges` are the edges that cap loops may close. */
function rimQuad(mesh, shellVertices, middles, corner, next, face) {
  const vertex = (at, slot, side) => shellVertices[halfNode(at, slot, side)];
  const startMiddle = middles.get(`${corner}:0`);
  const endMiddle = middles.get(`${next}:1`);
  const vertices = [vertex(next, 1, OUTER), vertex(corner, 0, OUTER)];
  if (startMiddle !== undefined) vertices.push(startMiddle);
  vertices.push(vertex(corner, 0, INNER), vertex(next, 1, INNER));
  if (endMiddle !== undefined) vertices.push(endMiddle);
  const endEdges = [];
  if (startMiddle === undefined) endEdges.push([vertex(corner, 0, OUTER), vertex(corner, 0, INNER)]);
  if (endMiddle === undefined) endEdges.push([vertex(next, 1, INNER), vertex(next, 1, OUTER)]);
  return { vertices, face, endEdges };
}

/** Build the shell faces, rim quads and caps from the joined shell vertices; with `weld`, shell vertices on one point are merged first. */
function assembleSolid(shell, weld) {
  const { mesh, table, faceOfCorner, shellSources, shellShifts, shellFans, wallEnds, rim, name } = shell;
  const builder = new MeshBuilder(mesh);
  const identity = Uint32Array.from(shellSources, (_, index) => index);
  const welded = weld ? weldCoincidentShellVertices(mesh, shellSources, shellShifts, shellFans) : { kept: Array.from(identity), indexOf: identity };
  const resultSources = [];
  welded.kept.forEach(shellVertex => {
    const vertex = shellSources[shellVertex] * 3;
    resultSources.push(shellSources[shellVertex]);
    builder.addVertex(mesh.positions[vertex] + shellShifts[shellVertex * 3], mesh.positions[vertex + 1] + shellShifts[shellVertex * 3 + 1], mesh.positions[vertex + 2] + shellShifts[shellVertex * 3 + 2]);
  });
  const shellVertices = shell.shellVertices.map(shellVertex => welded.indexOf[shellVertex]);
  for (let face = 0; face < mesh.faceCount; face++) addShellFace(builder, mesh, face, shellVertices, OUTER, []);
  for (let face = 0; face < mesh.faceCount; face++) addShellFace(builder, mesh, face, shellVertices, INNER, [`${name}.inner`]);
  const rimQuads = [];
  const middles = wallEndMiddles(wallEnds, shellVertices);
  if (rim) {
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 1) continue;
      const corner = table.edgeCorners[table.edgeOffsets[edge]];
      rimQuads.push(rimQuad(mesh, shellVertices, middles, corner, nextCorner(mesh, faceOfCorner, corner), faceOfCorner[corner]));
    }
  }
  for (const quad of rimQuads) addCollapsedFace(builder, quad.vertices, { sourceFace: quad.face, keepTags: false, tags: [`${name}.rim`] });
  const { loops, unclosed } = capLoops(rimQuads);
  for (const loop of loops) addCollapsedFace(builder, loop.vertices, { sourceFace: loop.face, keepTags: false, tags: [`${name}.rim`] });
  return { result: builder.build(), resultSources, faceSources: builder.faceSources, loops, unclosed };
}

/**
 * Give a surface thickness in complex mode, for meshes that simple solidify gets wrong: an edge shared by three or more faces
 * and sharp corners. Returns { mesh, report }.
 * Options: thickness (above 0), offset (-1 inward, the default, 0 centred, 1 outward), thicknessMode ("constraints", the default, solves the planes
 * of the faces at each corner so every wall keeps the requested thickness; "even" scales the vertex normal by the angle between the faces; "fixed"
 * moves along the vertex normal), maxReach (largest offset as a multiple of the wall distance, default 3), group and groupFactor (per vertex
 * thickness), rim (default true; open borders get side quads), materialOffset, rimMaterialOffset, name, maxVertices, maxFaces.
 * report: degenerateFaces (skipped when solving), boundaryEdges, nonManifoldEdges, clampedVertices, capFaces, unclosedRimEdges.
 */
export function solidifyMeshComplex(mesh, options) {
  const settings = validateOptions(options);
  const { thickness, offset, thicknessMode, maxReach, group, groupFactor, rim = true, name = 'solidify' } = settings;
  if (!(mesh.positions instanceof Float32Array) || mesh.positions.some(value => !Number.isFinite(value))) {
    throw new RangeError('solidifyMeshComplex needs a mesh with finite positions. Clean the mesh with a weld or delete edit first.');
  }
  if (mesh.faceCount * 2 > settings.maxFaces) {
    throw new RangeError(`solidify complex would make at least ${mesh.faceCount * 2} faces (an outer and an inner face for each of ${mesh.faceCount}), over the limit of ${settings.maxFaces} faces. Use a simpler mesh or raise maxFaces.`);
  }
  assertNoCoincidentFaces(mesh);
  const table = edgeCornerTable(mesh);
  const frames = faceFrames(mesh);
  const counts = {};
  const faceOfCorner = cornerFaces(mesh);
  const { sets, wallEnds } = joinWithWallEnds(mesh, table, frames, counts, faceOfCorner, rim);
  const shellVertices = new Uint32Array(mesh.cornerCount * 4);
  const roots = new Map();
  const members = [];
  for (let node = 0; node < mesh.cornerCount * 4; node++) {
    const root = sets.find(node);
    if (!roots.has(root)) {
      roots.set(root, members.length);
      members.push([]);
    }
    shellVertices[node] = roots.get(root);
    members[roots.get(root)].push(node);
  }
  const rimCount = rim ? counts.boundaryEdges : 0;
  if (members.length > settings.maxVertices || mesh.faceCount * 2 + rimCount > settings.maxFaces) {
    throw new RangeError(`solidify complex would make ${members.length} vertices and ${mesh.faceCount * 2 + rimCount} faces, over the limit of ${settings.maxVertices} vertices or ${settings.maxFaces} faces. Use a simpler mesh or raise maxVertices and maxFaces.`);
  }
  const groupScale = group === undefined ? null : vertexGroupWeights(mesh, group);
  const context = {
    mesh, frames, angles: cornerAngles(mesh), faceOfCorner, thicknessMode, maxReach,
    shifts: [thickness * (offset + 1) / 2, -thickness * (offset - 1) / 2],
    vertexScale: vertex => (groupScale ? groupFactor + (1 - groupFactor) * Math.min(1, Math.max(0, groupScale[vertex])) : 1),
  };
  for (let face = 0; face < mesh.faceCount && groupScale; face++) {
    let weighted = false;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) weighted ||= context.vertexScale(mesh.cornerVertices[corner]) !== 0;
    if (!weighted && !frames.degenerate[face]) {
      throw new RangeError(`solidify complex would build two faces on the same points at face ${face}: the wall has no thickness there, because every corner has group weight 0 and groupFactor is 0: raise groupFactor, or give the corners of that face a weight above 0.`);
    }
  }
  let clampedVertices = 0;
  const shellShifts = new Float64Array(members.length * 3);
  const shellSources = new Uint32Array(members.length);
  members.forEach((nodes, shellVertex) => {
    const { offset: shift, clamped } = shellOffset(nodes, context);
    if (clamped) clampedVertices++;
    shellShifts.set(shift, shellVertex * 3);
    shellSources[shellVertex] = mesh.cornerVertices[nodes[0] >> 2];
  });
  const fans = cornerFans(mesh, table, faceOfCorner);
  const shellFans = Uint32Array.from(members, nodes => fans.find(nodes[0] >> 2));
  const shell = { mesh, table, faceOfCorner, shellVertices, shellSources, shellShifts, shellFans, wallEnds, rim, name };
  let assembled = assembleSolid(shell, false);
  let flaw = findSolidFlaw(assembled, frames.degenerate, rim);
  if (flaw) {
    assembled = assembleSolid(shell, true);
    flaw = findSolidFlaw(assembled, frames.degenerate, rim);
  }
  if (flaw) throw new RangeError(flaw);
  const { result, loops, unclosed } = assembled;
  if (result.vertexCount > settings.maxVertices || result.faceCount > settings.maxFaces) {
    throw new RangeError(`solidify complex made ${result.vertexCount} vertices and ${result.faceCount} faces, over the limit of ${settings.maxVertices} vertices or ${settings.maxFaces} faces. Use a simpler mesh or raise maxVertices and maxFaces.`);
  }
  if (settings.materialOffset !== 0 || settings.rimMaterialOffset !== 0) shiftSlots(result, mesh.faceCount, mesh.faceCount * 2, settings.materialOffset, settings.rimMaterialOffset);
  const report = {
    degenerateFaces: frames.count, boundaryEdges: counts.boundaryEdges, nonManifoldEdges: counts.nonManifoldEdges,
    clampedVertices, capFaces: loops.length, unclosedRimEdges: unclosed,
    ...measureShellOverlap(mesh, shellSources, shellShifts),
  };
  return { mesh: result, report };
}

registerSolidifyComplex(solidifyMeshComplex);
