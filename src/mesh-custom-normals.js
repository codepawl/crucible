import { createMeshData } from './mesh-data.js';
import { registerCustomNormalOps } from './mesh-custom-normals-hooks.js';
import { cornerNormals, faceNormals } from './mesh-normals.js';
import { cornerCycles, cornerFaces } from './mesh-topology.js';
// The recipe default of 30 degrees lives in agent-scene-capabilities.js, which this lazy module must not pull in; a test keeps them equal.
export const MESH_SMOOTH_ANGLE_DEFAULT = 30;

// Editing the stored corner normals of a mesh selection. The normals live in the corner attribute `normal` (three floats
// per corner), which extractRender and so the viewer and the GLB export use as written. A corner without a custom normal
// reads the automatic one, so the first edit writes the automatic normal for every corner it does not touch.

export const AVERAGE_NORMAL_WEIGHTS = Object.freeze(['area', 'angle', 'plain']);
export const MAX_NORMAL_SMOOTH_ITERATIONS = 64;
const UNIT_TOLERANCE = 1e-6;
const TINY_LENGTH = 1e-150;
const HUGE_LENGTH = 1e150;

function assertMesh(mesh, name) {
  if (mesh === null || typeof mesh !== 'object' || !(mesh.positions instanceof Float32Array) || !Number.isInteger(mesh.cornerCount)) {
    throw new TypeError(`${name} needs a mesh from createMeshData or meshFromGeometry as its first argument.`);
  }
}

function indexList(value, label, limit) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) {
    throw new TypeError(`selection.${label} must be an array of integer indices such as [0, 1, 2], got ${typeof value}.`);
  }
  const mask = new Uint8Array(limit);
  for (const index of value) {
    if (!Number.isInteger(index) || index < 0 || index >= limit) {
      throw new RangeError(`selection.${label} holds ${index}; pass integers from 0 to ${limit - 1}.`);
    }
    mask[index] = 1;
  }
  return mask;
}

/** Mask of the corners a selection `{ faces: [...] }` or `{ vertices: [...] }` covers. Throws when it covers none. */
function selectedCornerMask(mesh, selection) {
  const keys = selection !== null && typeof selection === 'object' ? Object.keys(selection).filter(key => selection[key] !== undefined) : [];
  if (keys.length !== 1 || !['faces', 'vertices'].includes(keys[0])) {
    throw new TypeError('Pass a selection with exactly one of faces or vertices, such as { faces: [0, 1] } or { vertices: [3] }.');
  }
  const mask = new Uint8Array(mesh.cornerCount);
  let count = 0;
  if (keys[0] === 'faces') {
    const faceMask = indexList(selection.faces, 'faces', mesh.faceCount);
    const faces = cornerFaces(mesh);
    for (let corner = 0; corner < mesh.cornerCount; corner++) mask[corner] = faceMask[faces[corner]];
  } else {
    const vertexMask = indexList(selection.vertices, 'vertices', mesh.vertexCount);
    for (let corner = 0; corner < mesh.cornerCount; corner++) mask[corner] = vertexMask[mesh.cornerVertices[corner]];
  }
  for (const flag of mask) count += flag;
  if (count === 0) throw new RangeError('The selection covers no corner. Pass faces or vertices that the mesh uses, such as { faces: [0] }.');
  return { mask, count };
}

function resolveSmoothAngle(smoothAngle) {
  if (!Number.isFinite(smoothAngle) || smoothAngle < 0 || smoothAngle > 180) {
    throw new RangeError(`smoothAngle is ${smoothAngle}; pass degrees from 0 to 180 (default ${MESH_SMOOTH_ANGLE_DEFAULT}).`);
  }
  return smoothAngle * Math.PI / 180;
}

function automaticCornerNormals(mesh, smoothAngle) {
  const { groupNormals, groupOfCorner } = cornerNormals(mesh, { sharpAngle: resolveSmoothAngle(smoothAngle) });
  const expanded = new Float32Array(mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    expanded.set(groupNormals.subarray(groupOfCorner[corner] * 3, groupOfCorner[corner] * 3 + 3), corner * 3);
  }
  return expanded;
}

/** Every corner's current normal as a unit vector: the stored one when it is usable, else the automatic one. */
function currentCornerNormals(mesh, smoothAngle) {
  const automatic = automaticCornerNormals(mesh, smoothAngle);
  const stored = mesh.attributes.corner.normal;
  if (!stored || stored.size !== 3) return { automatic, current: Float32Array.from(automatic) };
  const current = Float32Array.from(stored.data);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const length = Math.hypot(current[corner * 3], current[corner * 3 + 1], current[corner * 3 + 2]);
    if (!(length > 0) || !Number.isFinite(length)) {
      current.set(automatic.subarray(corner * 3, corner * 3 + 3), corner * 3);
    } else if (Math.abs(length - 1) > UNIT_TOLERANCE) {
      for (let axis = 0; axis < 3; axis++) current[corner * 3 + axis] /= length;
    }
  }
  return { automatic, current };
}

function withNormals(mesh, data) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, corner: { ...mesh.attributes.corner, normal: { data, size: 3 } } },
  });
}

function withoutNormals(mesh) {
  const { normal, ...rest } = mesh.attributes.corner;
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, corner: rest },
  });
}

/** Write unit `vector` to the corner, or the automatic normal when the vector has no length. Returns true on a fallback. */
function writeOrFallback(target, corner, x, y, z, automatic) {
  let length = Math.hypot(x, y, z);
  if (!(length > TINY_LENGTH && length < HUGE_LENGTH)) {
    // A length this small or this large loses the ratio between the parts, so scale by the largest part first.
    const peak = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    if (peak > 0 && Number.isFinite(peak)) return writeOrFallback(target, corner, x / peak, y / peak, z / peak, automatic);
    length = 0;
  }
  if (length > 0) {
    target[corner * 3] = x / length;
    target[corner * 3 + 1] = y / length;
    target[corner * 3 + 2] = z / length;
    return false;
  }
  target.set(automatic.subarray(corner * 3, corner * 3 + 3), corner * 3);
  return true;
}

// Corners outside the selection keep exactly what the mesh stored, even a normal that is not unit length.
function restoreUnselected(mesh, data, mask) {
  const stored = mesh.attributes.corner.normal;
  if (!stored || stored.size !== 3) return;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (mask[corner]) continue;
    for (let axis = 0; axis < 3; axis++) data[corner * 3 + axis] = stored.data[corner * 3 + axis];
  }
}

function finish(mesh, data, mask, report) {
  restoreUnselected(mesh, data, mask);
  return { mesh: withNormals(mesh, data), report };
}

function unitVector(value, label) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value) || value.length !== 3 || !Array.from(value).every(Number.isFinite)) {
    throw new TypeError(`${label} must be three finite numbers such as [0, 0, 1].`);
  }
  return [value[0], value[1], value[2]];
}

/**
 * Drop the custom normals of the selected corners so the automatic ones return. Resetting every corner removes the
 * attribute, which makes the mesh build exactly as one that never had custom normals. A partial reset writes the
 * automatic normal (smoothed across edges that bend less than `smoothAngle` degrees) into the selected corners.
 */
export function resetNormals(mesh, selection, { smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'resetNormals');
  const { mask, count } = selectedCornerMask(mesh, selection);
  const stored = mesh.attributes.corner.normal;
  const report = { selectedCorners: count, changedCorners: stored ? count : 0, fallbackCorners: 0, degenerateFaces: 0 };
  if (!stored) return { mesh, report };
  if (count === mesh.cornerCount) return { mesh: withoutNormals(mesh), report };
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (mask[corner]) current.set(automatic.subarray(corner * 3, corner * 3 + 3), corner * 3);
  }
  return finish(mesh, current, mask, report);
}

/**
 * One normal per selected vertex: the sum of the face normals of the selected faces around it, weighted by face `area`,
 * by the face's `angle` at the vertex or `plain` (each face counts once). Every selected corner of the vertex takes it.
 * A vertex whose faces cancel out or are all degenerate keeps its automatic normal and counts as a fallback.
 */
export function averageNormals(mesh, selection, { weight = 'angle', smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'averageNormals');
  if (!AVERAGE_NORMAL_WEIGHTS.includes(weight)) {
    throw new RangeError(`weight is ${JSON.stringify(weight)}; pass one of ${AVERAGE_NORMAL_WEIGHTS.join(', ')}.`);
  }
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  const { normals, areas } = faceNormals(mesh);
  const faces = cornerFaces(mesh);
  const { nextCorner, previousCorner } = cornerCycles(mesh);
  const sums = new Float64Array(mesh.vertexCount * 3);
  const degenerate = new Set();
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!mask[corner]) continue;
    const face = faces[corner];
    if (!(areas[face] > 0)) {
      degenerate.add(face);
      continue;
    }
    const factor = weight === 'area' ? areas[face] : weight === 'plain' ? 1 : interiorAngle(mesh, previousCorner[corner], corner, nextCorner[corner], normals.subarray(face * 3, face * 3 + 3));
    const vertex = mesh.cornerVertices[corner];
    for (let axis = 0; axis < 3; axis++) sums[vertex * 3 + axis] += normals[face * 3 + axis] * factor;
  }
  let fallbackCorners = 0;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!mask[corner]) continue;
    const vertex = mesh.cornerVertices[corner] * 3;
    if (writeOrFallback(current, corner, sums[vertex], sums[vertex + 1], sums[vertex + 2], automatic)) fallbackCorners++;
  }
  return finish(mesh, current, mask, { selectedCorners: count, changedCorners: count - fallbackCorners, fallbackCorners, degenerateFaces: degenerate.size });
}

// Reaches past 180 degrees at a reflex corner, found by the turn running against the face normal.
function interiorAngle(mesh, previousCorner, corner, nextCorner, faceNormal) {
  const at = mesh.cornerVertices[corner] * 3;
  const before = mesh.cornerVertices[previousCorner] * 3;
  const after = mesh.cornerVertices[nextCorner] * 3;
  const first = [0, 1, 2].map(axis => mesh.positions[before + axis] - mesh.positions[at + axis]);
  const second = [0, 1, 2].map(axis => mesh.positions[after + axis] - mesh.positions[at + axis]);
  const cross = [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
  const angle = Math.atan2(Math.hypot(...cross), first[0] * second[0] + first[1] * second[1] + first[2] * second[2]);
  const turn = cross[0] * faceNormal[0] + cross[1] * faceNormal[1] + cross[2] * faceNormal[2];
  return turn > 0 ? 2 * Math.PI - angle : angle;
}

/** Each selected corner takes the normal of its own face: a hard look without splitting any vertex. Degenerate faces keep the automatic normal. */
export function setNormalsFromFaces(mesh, selection, { smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'setNormalsFromFaces');
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  const { normals, areas } = faceNormals(mesh);
  const faces = cornerFaces(mesh);
  const degenerate = new Set();
  let fallbackCorners = 0;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!mask[corner]) continue;
    const face = faces[corner];
    if (!(areas[face] > 0)) {
      degenerate.add(face);
      current.set(automatic.subarray(corner * 3, corner * 3 + 3), corner * 3);
      fallbackCorners++;
      continue;
    }
    current.set(normals.subarray(face * 3, face * 3 + 3), corner * 3);
  }
  return finish(mesh, current, mask, { selectedCorners: count, changedCorners: count - fallbackCorners, fallbackCorners, degenerateFaces: degenerate.size });
}

/**
 * Read one normal to paste later: `{ corner }` gives that corner's normal, `{ vertex }` the normalised sum of the normals
 * of every corner at the vertex. Returns [x, y, z], unit length.
 */
export function copyNormal(mesh, source, { smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'copyNormal');
  const keys = source !== null && typeof source === 'object' ? Object.keys(source) : [];
  if (keys.length !== 1 || !['corner', 'vertex'].includes(keys[0])) {
    throw new TypeError('Pass a source with exactly one of corner or vertex, such as { corner: 0 } or { vertex: 3 }.');
  }
  const limit = keys[0] === 'corner' ? mesh.cornerCount : mesh.vertexCount;
  const index = source[keys[0]];
  if (!Number.isInteger(index) || index < 0 || index >= limit) {
    throw new RangeError(`source.${keys[0]} is ${index}; pass an integer from 0 to ${limit - 1}.`);
  }
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  if (keys[0] === 'corner') return Array.from(current.subarray(index * 3, index * 3 + 3));
  const sum = [0, 0, 0];
  let first = -1;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (mesh.cornerVertices[corner] !== index) continue;
    if (first < 0) first = corner;
    for (let axis = 0; axis < 3; axis++) sum[axis] += current[corner * 3 + axis];
  }
  if (first < 0) throw new RangeError(`Vertex ${index} belongs to no face, so it has no normal to copy. Pass a vertex that a face uses.`);
  const scratch = new Float32Array(3);
  writeOrFallback(scratch, 0, sum[0], sum[1], sum[2], automatic.subarray(first * 3, first * 3 + 3));
  return Array.from(scratch);
}

/** Write one direction to every selected corner. A zero-length direction is rejected, since it points nowhere. */
export function pasteNormal(mesh, selection, normal, { smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'pasteNormal');
  const [x, y, z] = unitVector(normal, 'normal');
  if (!(Math.hypot(x, y, z) > 0)) throw new RangeError('normal has zero length; pass a direction such as [0, 0, 1].');
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (mask[corner]) writeOrFallback(current, corner, x, y, z, automatic);
  }
  return finish(mesh, current, mask, { selectedCorners: count, changedCorners: count, fallbackCorners: 0, degenerateFaces: 0 });
}

registerCustomNormalOps({
  averageNormals,
  flipNormals,
  pasteNormal,
  pointNormalsAt,
  resetNormals,
  setNormalsFromFaces,
  smoothNormals,
});

/** Every selected normal points at `target` (or straight away from it with `away: true`). A corner exactly at the target keeps its automatic normal. */
export function pointNormalsAt(mesh, selection, target, { away = false, smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'pointNormalsAt');
  const [targetX, targetY, targetZ] = unitVector(target, 'target');
  if (typeof away !== 'boolean') throw new TypeError(`away must be true or false, got ${typeof away}.`);
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { automatic, current } = currentCornerNormals(mesh, smoothAngle);
  const direction = away ? -1 : 1;
  let fallbackCorners = 0;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!mask[corner]) continue;
    const vertex = mesh.cornerVertices[corner] * 3;
    const missed = writeOrFallback(
      current, corner,
      direction * (targetX - mesh.positions[vertex]),
      direction * (targetY - mesh.positions[vertex + 1]),
      direction * (targetZ - mesh.positions[vertex + 2]),
      automatic,
    );
    if (missed) fallbackCorners++;
  }
  return finish(mesh, current, mask, { selectedCorners: count, changedCorners: count - fallbackCorners, fallbackCorners, degenerateFaces: 0 });
}

function vertexNeighbours(mesh) {
  const lists = Array.from({ length: mesh.vertexCount }, () => []);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    lists[first].push(second);
    lists[second].push(first);
  }
  return lists;
}

/**
 * Blend each selected normal toward the average normal of the vertices one edge away: `factor` 0 changes nothing, 1
 * takes the neighbours' average. `iterations` repeats it (up to 64), each pass reading the previous pass. Unselected
 * corners are read but never written. A blend that cancels to zero keeps the corner's normal and counts as a fallback.
 */
export function smoothNormals(mesh, selection, { factor = 0.5, iterations = 1, smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'smoothNormals');
  if (!Number.isFinite(factor) || factor < 0 || factor > 1) throw new RangeError(`factor is ${factor}; pass a number from 0 to 1.`);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_NORMAL_SMOOTH_ITERATIONS) {
    throw new RangeError(`iterations is ${iterations}; pass an integer from 1 to ${MAX_NORMAL_SMOOTH_ITERATIONS}.`);
  }
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { current } = currentCornerNormals(mesh, smoothAngle);
  const neighbours = vertexNeighbours(mesh);
  const cornersOfVertex = Array.from({ length: mesh.vertexCount }, () => []);
  for (let corner = 0; corner < mesh.cornerCount; corner++) cornersOfVertex[mesh.cornerVertices[corner]].push(corner);
  const fallbackSet = new Set();
  let source = current;
  for (let pass = 0; pass < iterations; pass++) {
    const vertexNormals = new Float64Array(mesh.vertexCount * 3);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const sum = [0, 0, 0];
      for (const corner of cornersOfVertex[vertex]) for (let axis = 0; axis < 3; axis++) sum[axis] += source[corner * 3 + axis];
      const length = Math.hypot(...sum);
      if (length > 0) for (let axis = 0; axis < 3; axis++) vertexNormals[vertex * 3 + axis] = sum[axis] / length;
    }
    const next = Float32Array.from(source);
    for (let corner = 0; corner < mesh.cornerCount; corner++) {
      if (!mask[corner]) continue;
      const around = [0, 0, 0];
      for (const neighbour of neighbours[mesh.cornerVertices[corner]]) for (let axis = 0; axis < 3; axis++) around[axis] += vertexNormals[neighbour * 3 + axis];
      const reach = Math.hypot(...around);
      if (!(reach > 0)) {
        fallbackSet.add(corner);
        continue;
      }
      const blend = [0, 1, 2].map(axis => (1 - factor) * source[corner * 3 + axis] + factor * around[axis] / reach);
      if (writeOrFallback(next, corner, blend[0], blend[1], blend[2], source)) fallbackSet.add(corner);
    }
    source = next;
  }
  return finish(mesh, source, mask, { selectedCorners: count, changedCorners: count - fallbackSet.size, fallbackCorners: fallbackSet.size, degenerateFaces: 0 });
}

/** Turn every selected normal around to point the other way. */
export function flipNormals(mesh, selection, { smoothAngle = MESH_SMOOTH_ANGLE_DEFAULT } = {}) {
  assertMesh(mesh, 'flipNormals');
  const { mask, count } = selectedCornerMask(mesh, selection);
  const { current } = currentCornerNormals(mesh, smoothAngle);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    if (!mask[corner]) continue;
    for (let axis = 0; axis < 3; axis++) current[corner * 3 + axis] = -current[corner * 3 + axis];
  }
  return finish(mesh, current, mask, { selectedCorners: count, changedCorners: count, fallbackCorners: 0, degenerateFaces: 0 });
}

registerCustomNormalOps({
  averageNormals,
  flipNormals,
  pasteNormal,
  pointNormalsAt,
  resetNormals,
  setNormalsFromFaces,
  smoothNormals,
});
