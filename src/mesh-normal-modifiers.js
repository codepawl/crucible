import { createMeshData, vertexGroupWeights } from './mesh-data.js';
import { faceNormals, cornerNormals, recalculateNormals } from './mesh-normals.js';
import { edgeCornerTable, cornerFaces, cornerCycles } from './mesh-topology.js';
import { editBoolean, editDefault, editField } from './mesh-edit-field.js';

// Modifiers that decide how a mesh is shaded without moving it. smooth_by_angle writes the edge attributes `sharp` and
// `smooth` that corner normals read, weighted_normal writes one normal per corner that the render extraction uses as is.

export const DEFAULT_NORMAL_ANGLE = 30;
export const MAXIMUM_NORMAL_WEIGHT = 100;
export const WEIGHTED_NORMAL_MODES = Object.freeze(['face_area', 'corner_angle', 'face_area_and_angle']);
const WEIGHT_REFERENCE = 50;
const ANGLE_TOLERANCE = 1e-6;
const GROUP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

function withAttributes(mesh, { edge = {}, corner = {} }) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: {
      ...mesh.attributes,
      edge: { ...mesh.attributes.edge, ...edge },
      corner: { ...mesh.attributes.corner, ...corner },
    },
  });
}

function cornerAngleRadians(positions, previousVertex, currentVertex, nextVertex) {
  const prevOffset = previousVertex * 3;
  const currOffset = currentVertex * 3;
  const nextOffset = nextVertex * 3;
  const ax = positions[prevOffset] - positions[currOffset];
  const ay = positions[prevOffset + 1] - positions[currOffset + 1];
  const az = positions[prevOffset + 2] - positions[currOffset + 2];
  const bx = positions[nextOffset] - positions[currOffset];
  const by = positions[nextOffset + 1] - positions[currOffset + 1];
  const bz = positions[nextOffset + 2] - positions[currOffset + 2];
  const al = Math.hypot(ax, ay, az);
  const bl = Math.hypot(bx, by, bz);
  if (!(al > 0) || !(bl > 0)) return 0;
  const cosine = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (al * bl)));
  return Math.acos(cosine);
}

/**
 * Blender's Smooth by Angle: an edge shared by two faces whose normals differ by more than `angle` degrees is marked
 * sharp, and every other such edge is marked smooth, which overrides the angle the geometry would otherwise use. Edges
 * already marked sharp stay sharp unless `ignoreSharp` is set. Edges on a boundary or shared by three faces are not touched.
 */
export function smoothByAngle(mesh, { angle, ignoreSharp }) {
  const normals = faceNormals(mesh).normals;
  const table = edgeCornerTable(mesh);
  const faces = cornerFaces(mesh);
  const limit = Math.cos(angle * Math.PI / 180) - ANGLE_TOLERANCE;
  const sharp = new Uint8Array(mesh.edgeCount);
  const smooth = new Uint8Array(mesh.edgeCount);
  const previousSharp = mesh.attributes.edge.sharp?.data;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const wasSharp = Boolean(previousSharp?.[edge]);
    if (table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) {
      sharp[edge] = wasSharp ? 1 : 0;
      continue;
    }
    const first = faces[table.edgeCorners[table.edgeOffsets[edge]]] * 3;
    const second = faces[table.edgeCorners[table.edgeOffsets[edge] + 1]] * 3;
    const alignment = normals[first] * normals[second] + normals[first + 1] * normals[second + 1] + normals[first + 2] * normals[second + 2];
    const bends = alignment < limit;
    sharp[edge] = bends || (wasSharp && !ignoreSharp) ? 1 : 0;
    smooth[edge] = sharp[edge] ? 0 : 1;
  }
  return withAttributes(mesh, { edge: { sharp: { data: sharp, size: 1 }, smooth: { data: smooth, size: 1 } } });
}

/**
 * Blender's Weighted Normal: the corners around a vertex that stay smoothed together (not across a sharp edge or one
 * bending more than `angle` degrees unless `keepSharp` is false) share one normal weighted by face area, corner angle,
 * or both, optionally filtered by `face_strength` and blended by vertex `group`. Stored as corner attribute `normal`.
 */
export function weightedNormals(mesh, { angle, weight, mode = 'face_area', keepSharp = true, faceInfluence = false, group }) {
  const groupWeights = group === undefined ? null : vertexGroupWeights(mesh, group);
  let normalInputMesh = mesh;
  if (!keepSharp && mesh.attributes.edge.sharp) {
    const edgeAttrs = { ...mesh.attributes.edge };
    delete edgeAttrs.sharp;
    normalInputMesh = { ...mesh, attributes: { ...mesh.attributes, edge: edgeAttrs } };
  }
  const { groupNormals, groupOfCorner, groupCount } = cornerNormals(normalInputMesh, { sharpAngle: angle * Math.PI / 180 });
  const { normals, areas } = faceNormals(mesh);
  const faces = cornerFaces(mesh);
  const needAngle = mode === 'corner_angle' || mode === 'face_area_and_angle';
  const cycles = needAngle ? cornerCycles(mesh) : null;
  const faceStrength = faceInfluence ? mesh.attributes.face.face_strength?.data : null;
  const maxStrengthByGroup = faceStrength ? new Float64Array(groupCount).fill(-Infinity) : null;
  if (faceStrength) {
    for (let corner = 0; corner < mesh.cornerCount; corner++) {
      const smoothGroup = groupOfCorner[corner];
      const strength = faceStrength[faces[corner]];
      if (strength > maxStrengthByGroup[smoothGroup]) maxStrengthByGroup[smoothGroup] = strength;
    }
  }
  const exponent = weight / WEIGHT_REFERENCE;
  const sums = new Float64Array(groupCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const smoothGroup = groupOfCorner[corner];
    const face = faces[corner];
    if (faceStrength && faceStrength[face] < maxStrengthByGroup[smoothGroup]) continue;
    let rawWeight = areas[face];
    if (needAngle) {
      const cornerAngle = cornerAngleRadians(
        mesh.positions,
        mesh.cornerVertices[cycles.previousCorner[corner]],
        mesh.cornerVertices[corner],
        mesh.cornerVertices[cycles.nextCorner[corner]],
      );
      rawWeight = mode === 'corner_angle' ? cornerAngle : areas[face] * cornerAngle;
    }
    const scale = Math.pow(Math.max(rawWeight, 0), exponent);
    for (let axis = 0; axis < 3; axis++) sums[smoothGroup * 3 + axis] += normals[face * 3 + axis] * scale;
  }
  const data = new Float32Array(mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const smoothGroup = groupOfCorner[corner];
    const groupOffset = smoothGroup * 3;
    const length = Math.hypot(sums[groupOffset], sums[groupOffset + 1], sums[groupOffset + 2]);
    const faceOffset = faces[corner] * 3;
    const faceLength = Math.hypot(normals[faceOffset], normals[faceOffset + 1], normals[faceOffset + 2]);
    const weighted = [0, 0, 1];
    for (let axis = 0; axis < 3; axis++) {
      if (length > 0) weighted[axis] = sums[groupOffset + axis] / length;
      else if (faceLength > 0) weighted[axis] = normals[faceOffset + axis];
      else weighted[axis] = axis === 2 ? 1 : 0;
    }
    const blend = groupWeights ? groupWeights[mesh.cornerVertices[corner]] : 1;
    if (blend === 1) {
      data[corner * 3] = weighted[0];
      data[corner * 3 + 1] = weighted[1];
      data[corner * 3 + 2] = weighted[2];
    } else if (blend <= 0) {
      data[corner * 3] = groupNormals[groupOffset];
      data[corner * 3 + 1] = groupNormals[groupOffset + 1];
      data[corner * 3 + 2] = groupNormals[groupOffset + 2];
    } else {
      const bx = groupNormals[groupOffset] * (1 - blend) + weighted[0] * blend;
      const by = groupNormals[groupOffset + 1] * (1 - blend) + weighted[1] * blend;
      const bz = groupNormals[groupOffset + 2] * (1 - blend) + weighted[2] * blend;
      const blendedLength = Math.hypot(bx, by, bz) || 1;
      data[corner * 3] = bx / blendedLength;
      data[corner * 3 + 1] = by / blendedLength;
      data[corner * 3 + 2] = bz / blendedLength;
    }
  }
  return withAttributes(mesh, { corner: { normal: { data, size: 3 } } });
}

export function normalizeNormalEdit(edit, normalized, index, { finiteNumber }) {
  if (edit.op === 'recalc_normals') {
    normalized.inside = editBoolean(edit.inside, index, 'inside') ?? false;
    return;
  }
  normalized.angle = edit.angle === undefined ? DEFAULT_NORMAL_ANGLE : finiteNumber(edit.angle, index, 'angle', { minimum: 0, maximum: 180 });
  if (edit.op === 'smooth_by_angle') {
    normalized.ignoreSharp = editBoolean(edit.ignoreSharp, index, 'ignoreSharp') ?? false;
    return;
  }
  normalized.weight = edit.weight === undefined ? WEIGHT_REFERENCE : finiteNumber(edit.weight, index, 'weight', { minimum: 1, maximum: MAXIMUM_NORMAL_WEIGHT });
  normalized.mode = editDefault(edit.mode, 'face_area');
  if (!WEIGHTED_NORMAL_MODES.includes(normalized.mode)) {
    throw editField(index, 'mode', normalized.mode, `one of ${WEIGHTED_NORMAL_MODES.join(', ')}`);
  }
  normalized.keepSharp = editBoolean(edit.keepSharp, index, 'keepSharp') ?? true;
  normalized.faceInfluence = editBoolean(edit.faceInfluence, index, 'faceInfluence') ?? false;
  if (edit.group !== undefined) {
    if (typeof edit.group !== 'string' || !GROUP_NAME_PATTERN.test(edit.group)) {
      throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
    }
    normalized.group = edit.group;
  }
}

export const NORMAL_RUNNERS = Object.freeze({
  smooth_by_angle: (mesh, edit) => ({ mesh: smoothByAngle(mesh, edit), result: {} }),
  weighted_normal: (mesh, edit) => ({ mesh: weightedNormals(mesh, edit), result: {} }),
  recalc_normals: (mesh, edit) => {
    const { mesh: recalculated, flippedCount } = recalculateNormals(mesh, { inside: edit.inside });
    return { mesh: recalculated, result: { flippedFaces: flippedCount } };
  },
});
