import { createMeshData } from './mesh-data.js';
import { faceNormals, vertexNormals, recalculateNormals } from './mesh-normals.js';
import { buildPolygonMesh, facePolygons, boundaryLoops } from './mesh-polygons.js';
import { mergeByDistance } from './mesh-ops.js';
import { fillHoles } from './mesh-dissolve.js';
import { deleteLoose } from './mesh-reshape-more.js';

// Small mesh edits that move or mark a selection: to_sphere, shear, shrink_fatten, randomize, shade_flat, shade_smooth,
// duplicate_elements and repair. Every edit visits elements in index order, so the same input gives the same bytes.

export const SHEAR_AXES = Object.freeze(['x', 'y', 'z']);
export const MAX_RANDOMIZE_AMOUNT = 1000;
export const REPAIR_MERGE_DISTANCE = 1e-4;
const NO_VERTEX_MESSAGE = 'The rule selects no vertex. Use { "all": true } or { "vertices": [0, 1, 2, 3] }.';
const EVEN_NORMAL_FLOOR = 0.2;
const POSITION_HASH_SCALE = 1e5;

function withPositions(mesh, positions) {
  return createMeshData({
    positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes: mesh.attributes,
  });
}

function selectedCentroid(mesh, vertexMask) {
  const centroid = [0, 0, 0];
  let count = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    count++;
    for (let axis = 0; axis < 3; axis++) centroid[axis] += mesh.positions[vertex * 3 + axis];
  }
  if (count === 0) throw new RangeError(NO_VERTEX_MESSAGE);
  return { centroid: centroid.map(value => value / count), count };
}

/**
 * Move the selected vertices toward the sphere around their centroid whose radius is their mean distance from it.
 * `factor` 1 lands every vertex on the sphere and 0 changes nothing. A vertex at the centroid has no direction and stays.
 */
export function toSphere(mesh, vertexMask, { factor = 1 } = {}) {
  const { centroid, count } = selectedCentroid(mesh, vertexMask);
  let radiusSum = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    radiusSum += Math.hypot(...[0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] - centroid[axis]));
  }
  const radius = radiusSum / count;
  if (!(radius > 0)) throw new RangeError('The selected vertices all sit at one point, so there is no sphere to move toward. Select vertices that are spread apart.');
  const positions = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    const offset = [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] - centroid[axis]);
    const distance = Math.hypot(...offset);
    if (!(distance > 0)) continue;
    for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] += (offset[axis] / distance * radius - offset[axis]) * factor;
  }
  return { mesh: withPositions(mesh, positions), movedVertices: count };
}

/**
 * Slide the selected vertices along `axis` by `factor` times their distance from the selection centre along `along`,
 * so a box leans over like a deck of cards. The centre is `pivot` (mesh local space) or the average of the selected vertices.
 */
export function shearVertices(mesh, vertexMask, { axis, along, factor, pivot }) {
  const selected = selectedCentroid(mesh, vertexMask);
  const centroid = pivot ?? selected.centroid;
  const count = selected.count;
  const moved = SHEAR_AXES.indexOf(axis);
  const reference = SHEAR_AXES.indexOf(along);
  const positions = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    positions[vertex * 3 + moved] += (mesh.positions[vertex * 3 + reference] - centroid[reference]) * factor;
  }
  return { mesh: withPositions(mesh, positions), shearedVertices: count };
}

// With `even`, a vertex where faces meet at an angle moves farther so each face plane shifts by `distance`.
function evenScales(mesh, normals) {
  const face = faceNormals(mesh).normals;
  const dotSums = new Float64Array(mesh.vertexCount);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let faceIndex = 0; faceIndex < mesh.faceCount; faceIndex++) {
    for (let corner = mesh.faceOffsets[faceIndex]; corner < mesh.faceOffsets[faceIndex + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      for (let axis = 0; axis < 3; axis++) dotSums[vertex] += normals[vertex * 3 + axis] * face[faceIndex * 3 + axis];
      counts[vertex]++;
    }
  }
  return Float64Array.from(dotSums, (sum, vertex) => (counts[vertex] ? 1 / Math.max(sum / counts[vertex], EVEN_NORMAL_FLOOR) : 1));
}

/** Move the selected vertices `distance` along their vertex normals (negative shrinks). `even` keeps face planes `distance` apart. */
export function shrinkFatten(mesh, vertexMask, { distance, even = false }) {
  const { count } = selectedCentroid(mesh, vertexMask);
  const normals = vertexNormals(mesh);
  const scales = even ? evenScales(mesh, normals) : null;
  const positions = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    const step = distance * (scales ? scales[vertex] : 1);
    for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] += normals[vertex * 3 + axis] * step;
  }
  return { mesh: withPositions(mesh, positions), movedVertices: count };
}

function mixBits(value) {
  let mixed = value >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function unitFromHash(hash) {
  return hash / 4294967296;
}

// Keyed by position, so vertices a seam keeps apart at one spot still get one offset.
function offsetFor(mesh, vertex, seed, axis) {
  let hash = mixBits(seed + axis * 0x9e3779b1);
  for (let component = 0; component < 3; component++) {
    hash = mixBits(hash ^ Math.round(mesh.positions[vertex * 3 + component] * POSITION_HASH_SCALE));
  }
  return unitFromHash(hash) * 2 - 1;
}

/**
 * Offset every selected vertex by a uniform random amount from -amount to amount on each axis, or with `alongNormals` by one
 * signed distance along its vertex normal. The same seed and position give the same offset.
 */
export function randomizeVertices(mesh, vertexMask, { amount, seed = 0, alongNormals = false }) {
  const { count } = selectedCentroid(mesh, vertexMask);
  const normals = alongNormals ? vertexNormals(mesh) : null;
  const positions = Float32Array.from(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    if (!vertexMask[vertex]) continue;
    const alongNormal = normals ? offsetFor(mesh, vertex, seed, 0) * amount : 0;
    for (let axis = 0; axis < 3; axis++) {
      positions[vertex * 3 + axis] += normals ? normals[vertex * 3 + axis] * alongNormal : offsetFor(mesh, vertex, seed, axis) * amount;
    }
  }
  return { mesh: withPositions(mesh, positions), movedVertices: count };
}

function edgesOfFaces(mesh, faceMask) {
  const edgeMask = new Uint8Array(mesh.edgeCount);
  let faces = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!faceMask[face]) continue;
    faces++;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) edgeMask[mesh.cornerEdges[corner]] = 1;
  }
  return { edgeMask, faces };
}

/**
 * Shade the selected faces flat or smooth through the edge marks that corner normals read: flat marks every edge of the
 * face sharp, smooth clears the mark and sets `smooth` so the edge shades smooth whatever angle the faces meet at.
 */
export function shadeFaces(mesh, faceMask, { smooth }) {
  const { edgeMask, faces } = edgesOfFaces(mesh, faceMask);
  const sharp = new Uint8Array(mesh.attributes.edge.sharp?.data ?? mesh.edgeCount);
  const smoothMarks = new Uint8Array(mesh.attributes.edge.smooth?.data ?? mesh.edgeCount);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (!edgeMask[edge]) continue;
    sharp[edge] = smooth ? 0 : 1;
    smoothMarks[edge] = smooth ? 1 : 0;
  }
  const shaded = createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, edge: { ...mesh.attributes.edge, sharp: { data: sharp, size: 1 }, smooth: { data: smoothMarks, size: 1 } } },
  });
  return { mesh: shaded, shadedFaces: faces };
}

/** Copy the selected faces in place as new faces on new vertices, moved by `offset`. The copies carry the tag `<name>.copy`. */
export function duplicateFaces(mesh, faceMask, { offset = [0, 0, 0], name = 'duplicate' } = {}) {
  const polygons = facePolygons(mesh);
  const result = [...polygons];
  const extraPositions = [];
  const extraSources = [];
  const copyOf = new Map();
  let copied = 0;
  polygons.forEach((polygon, face) => {
    if (!faceMask[face]) return;
    const vertices = polygon.vertices.map(vertex => {
      if (!copyOf.has(vertex)) {
        copyOf.set(vertex, mesh.vertexCount + extraPositions.length);
        extraPositions.push([0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis] + offset[axis]));
        extraSources.push(vertex);
      }
      return copyOf.get(vertex);
    });
    result.push({ ...polygon, vertices, tags: [`${name}.copy`] });
    copied++;
  });
  if (copied === 0) throw new RangeError('The selection holds no face to duplicate. Use a rule such as { "all": true } or { "tag": "top" }.');
  return { mesh: buildPolygonMesh(mesh, result, extraPositions, extraSources), duplicatedFaces: copied, addedVertices: extraPositions.length };
}

/** How many faces and vertices duplicate_elements would add, so the caller can refuse before it allocates. */
export function duplicateSize(mesh, faceMask) {
  const used = new Set();
  let faces = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!faceMask[face]) continue;
    faces++;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) used.add(mesh.cornerVertices[corner]);
  }
  return { faces, vertices: used.size };
}

/**
 * Clean a mesh in a fixed order: merge vertices closer than 0.0001, drop loose vertices, fill closed boundary loops, then
 * recalculate normals so faces wind outward. Each step reports its own count; a step with nothing to do reports 0.
 */
export function repairMesh(mesh) {
  const merged = mergeByDistance(mesh, REPAIR_MERGE_DISTANCE);
  // A merge that found nothing still renumbers vertices, so keep the mesh as it came in that case.
  const mergedAnything = merged.removedVertices > 0 || merged.removedFaces > 0;
  let current = mergedAnything ? merged.mesh : mesh;
  const used = new Uint8Array(current.vertexCount);
  for (const vertex of current.cornerVertices) used[vertex] = 1;
  const loose = used.reduce((count, flag) => count + (flag ? 0 : 1), 0);
  if (loose > 0) current = deleteLoose(current).mesh;
  const holes = boundaryLoops(current).filter(loop => loop.closed).length;
  let filled = 0;
  if (holes > 0) {
    const outcome = fillHoles(current, { name: 'repair' });
    current = outcome.mesh;
    filled = outcome.filled;
  }
  const { mesh: recalculated, flippedCount } = recalculateNormals(current);
  const changed = mergedAnything || loose > 0 || filled > 0 || flippedCount > 0;
  return {
    mesh: changed ? recalculated : mesh,
    result: {
      mergedVertices: merged.removedVertices,
      removedFaces: merged.removedFaces,
      removedLooseVertices: loose,
      filledHoles: filled,
      flippedFaces: flippedCount,
    },
  };
}
