import { createMeshData, vertexGroupWeights } from './mesh-data.js';
import { faceNormals, cornerNormals, recalculateNormals } from './mesh-normals.js';
import { edgeCornerTable, cornerFaces, cornerCycles } from './mesh-topology.js';
import { clampUnit, editBoolean, editDefault, editField, editGroupName, editInteger, editRuleObject, editVector3 } from './mesh-edit-field.js';
import { selectFaces } from './mesh-select.js';
import { selectVertices } from './mesh-dissolve.js';
import { MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { requireCustomNormalOps } from './mesh-custom-normals-hooks.js';

// Modifiers that decide how a mesh is shaded without moving it. smooth_by_angle writes the edge attributes `sharp` and
// `smooth` that corner normals read, weighted_normal and normal_edit write one normal per corner that rendering uses as is.

export const DEFAULT_NORMAL_ANGLE = 30;
export const MAXIMUM_NORMAL_WEIGHT = 100;
export const WEIGHTED_NORMAL_MODES = Object.freeze(['face_area', 'corner_angle', 'face_area_and_angle']);
export const NORMAL_EDIT_MODES = Object.freeze(['radial', 'directional']);
export const CUSTOM_NORMAL_EDIT_MODES = Object.freeze(['set_from_faces', 'average', 'point_at', 'smooth', 'paste', 'reset', 'flip']);
export const NORMAL_EDIT_EXTRA_FIELDS = Object.freeze(['select', 'verts', 'weight', 'smoothAngle', 'away', 'factor', 'iterations']);
const AVERAGE_NORMAL_WEIGHTS = Object.freeze(['area', 'angle', 'plain']);
const MAX_NORMAL_SMOOTH_ITERATIONS = 64;
export const NORMAL_EDIT_MIX_MODES = Object.freeze(['copy', 'add', 'subtract', 'multiply']);
const WEIGHT_REFERENCE = 50;
const ANGLE_TOLERANCE = 1e-6;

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

function normalizeVec3(x, y, z, fallback = [0, 0, 1]) {
  const length = Math.hypot(x, y, z);
  return length > 1e-9 ? [x / length, y / length, z / length] : fallback;
}

function baselineCornerNormals(mesh) {
  const existing = mesh.attributes.corner.normal;
  if (existing && existing.size === 3) return existing.data;
  const { groupNormals, groupOfCorner } = cornerNormals(mesh);
  const expanded = new Float32Array(mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const groupOffset = groupOfCorner[corner] * 3;
    expanded[corner * 3] = groupNormals[groupOffset];
    expanded[corner * 3 + 1] = groupNormals[groupOffset + 1];
    expanded[corner * 3 + 2] = groupNormals[groupOffset + 2];
  }
  return expanded;
}

function meshBoundsOriginAndExtent(mesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = mesh.positions[vertex * 3 + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return {
    center: [0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])],
    halfExtent: [
      Math.max(0.5 * (max[0] - min[0]), 1e-6),
      Math.max(0.5 * (max[1] - min[1]), 1e-6),
      Math.max(0.5 * (max[2] - min[2]), 1e-6),
    ],
  };
}

function rotateVectorByAngle(from, toward, angleRadians) {
  if (!(angleRadians > 1e-9)) return from;
  const dot = Math.max(-1, Math.min(1, from[0] * toward[0] + from[1] * toward[1] + from[2] * toward[2]));
  let axisX = from[1] * toward[2] - from[2] * toward[1];
  let axisY = from[2] * toward[0] - from[0] * toward[2];
  let axisZ = from[0] * toward[1] - from[1] * toward[0];
  let axisLen = Math.hypot(axisX, axisY, axisZ);
  if (!(axisLen > 1e-9)) {
    if (dot > 0) return from;
    const reference = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    axisX = from[1] * reference[2] - from[2] * reference[1];
    axisY = from[2] * reference[0] - from[0] * reference[2];
    axisZ = from[0] * reference[1] - from[1] * reference[0];
    axisLen = Math.hypot(axisX, axisY, axisZ) || 1;
  }
  const ux = axisX / axisLen;
  const uy = axisY / axisLen;
  const uz = axisZ / axisLen;
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const crossX = uy * from[2] - uz * from[1];
  const crossY = uz * from[0] - ux * from[2];
  const crossZ = ux * from[1] - uy * from[0];
  const uDotFrom = ux * from[0] + uy * from[1] + uz * from[2];
  return normalizeVec3(
    from[0] * cos + crossX * sin + ux * uDotFrom * (1 - cos),
    from[1] * cos + crossY * sin + uy * uDotFrom * (1 - cos),
    from[2] * cos + crossZ * sin + uz * uDotFrom * (1 - cos),
    toward,
  );
}

function mixNormalDirections(baseline, target, mixMode) {
  if (mixMode === 'add') return normalizeVec3(baseline[0] + target[0], baseline[1] + target[1], baseline[2] + target[2], baseline);
  if (mixMode === 'subtract') return normalizeVec3(baseline[0] - target[0], baseline[1] - target[1], baseline[2] - target[2], baseline);
  if (mixMode === 'multiply') {
    return normalizeVec3(baseline[0] * target[0], baseline[1] * target[1], baseline[2] * target[2], baseline);
  }
  return target;
}

/**
 * Blender's Normal Edit: aims custom corner normals radially out from an ellipsoid center or directionally toward a
 * target/direction, then blends them with existing normals via mixMode, mixFactor, angle mixLimit, and optional group.
 */
export function editNormals(mesh, {
  mode = 'radial',
  center,
  offset = [0, 0, 0],
  target,
  direction,
  parallel,
  mixMode = 'copy',
  mixFactor = 1,
  mixLimit = 180,
  group,
  invertGroup = false,
} = {}) {
  const baseline = baselineCornerNormals(mesh);
  const groupWeights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const { center: boundsCenter, halfExtent } = meshBoundsOriginAndExtent(mesh);
  const resolvedCenter = center ?? boundsCenter;
  const origin = [resolvedCenter[0] + offset[0], resolvedCenter[1] + offset[1], resolvedCenter[2] + offset[2]];
  const isParallel = parallel ?? (direction !== undefined || target === undefined);
  const parallelDirection = isParallel
    ? (direction
      ? normalizeVec3(direction[0], direction[1], direction[2])
      : target
        ? normalizeVec3(target[0] - origin[0], target[1] - origin[1], target[2] - origin[2])
        : [0, 1, 0])
    : null;
  const limitRadians = (mixLimit * Math.PI) / 180;
  const output = new Float32Array(mesh.cornerCount * 3);

  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    const baseNormal = normalizeVec3(baseline[corner * 3], baseline[corner * 3 + 1], baseline[corner * 3 + 2]);
    const px = mesh.positions[vertex * 3];
    const py = mesh.positions[vertex * 3 + 1];
    const pz = mesh.positions[vertex * 3 + 2];

    let targetNormal;
    if (mode === 'radial') {
      targetNormal = normalizeVec3(
        (px - origin[0]) / halfExtent[0],
        (py - origin[1]) / halfExtent[1],
        (pz - origin[2]) / halfExtent[2],
        baseNormal,
      );
    } else if (isParallel) {
      targetNormal = parallelDirection;
    } else {
      targetNormal = normalizeVec3(target[0] - px, target[1] - py, target[2] - pz, baseNormal);
    }

    const combined = mixNormalDirections(baseNormal, targetNormal, mixMode);
    const rawGroup = groupWeights ? clampUnit(groupWeights[vertex]) : 1;
    const weight = mixFactor * (groupWeights && invertGroup ? 1 - rawGroup : rawGroup);
    const dot = Math.max(-1, Math.min(1, baseNormal[0] * combined[0] + baseNormal[1] * combined[1] + baseNormal[2] * combined[2]));
    const fullAngle = Math.acos(dot);
    const appliedAngle = Math.min(fullAngle * weight, limitRadians);
    const rotated = rotateVectorByAngle(baseNormal, combined, appliedAngle);

    output[corner * 3] = rotated[0];
    output[corner * 3 + 1] = rotated[1];
    output[corner * 3 + 2] = rotated[2];
  }

  return withAttributes(mesh, { corner: { normal: { data: output, size: 3 } } });
}

function normalizeVertexSelectionField(verts, index) {
  const rule = editRuleObject(verts, index, 'verts', 'a vertex rule such as { "vertices": [0, 1, 2] }');
  const listed = rule.vertices;
  if (Array.isArray(listed) && (listed.length < 1 || listed.length > MAX_SELECTED_ELEMENTS || !listed.every(vertex => Number.isInteger(vertex) && vertex >= 0))) {
    throw editField(index, 'verts.vertices', listed, `an array of 1 to ${MAX_SELECTED_ELEMENTS} whole vertex indices, such as [0, 1, 2]`);
  }
  return rule;
}

function normalizeCustomNormalOp(edit, normalized, index, { finiteNumber }) {
  if (edit.select !== undefined && edit.verts !== undefined) {
    throw editField(index, 'verts', edit.verts, 'left out when select is set; pass select (faces) or verts (vertices), not both');
  }
  if (edit.select !== undefined) {
    normalized.select = editRuleObject(edit.select, index, 'select', 'a face rule such as { "faces": [0] } or { "all": true }');
  }
  if (edit.verts !== undefined) {
    normalized.verts = normalizeVertexSelectionField(edit.verts, index);
  }
  if (edit.smoothAngle !== undefined) {
    normalized.smoothAngle = finiteNumber(edit.smoothAngle, index, 'smoothAngle', { minimum: 0, maximum: 180 });
  }
  if (normalized.mode === 'average') {
    const weight = editDefault(edit.weight, 'angle');
    if (!AVERAGE_NORMAL_WEIGHTS.includes(weight)) {
      throw editField(index, 'weight', weight, `one of ${AVERAGE_NORMAL_WEIGHTS.join(', ')}`);
    }
    normalized.weight = weight;
  } else if (normalized.mode === 'point_at') {
    if (edit.target === undefined) {
      throw editField(index, 'target', edit.target, 'three numbers [x, y, z] naming the target point');
    }
    normalized.target = editVector3(edit.target, index, 'target', finiteNumber, [0, 0, 0]);
    if (edit.away !== undefined) normalized.away = editBoolean(edit.away, index, 'away');
  } else if (normalized.mode === 'smooth') {
    normalized.factor = edit.factor === undefined ? 0.5 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
    normalized.iterations = edit.iterations === undefined ? 1 : editInteger(edit.iterations, index, 'iterations', 1, MAX_NORMAL_SMOOTH_ITERATIONS);
  } else if (normalized.mode === 'paste') {
    if (edit.direction === undefined) {
      throw editField(index, 'direction', edit.direction, 'a non-zero 3D vector such as [0, 1, 0]');
    }
    const vector = editVector3(edit.direction, index, 'direction', finiteNumber, [0, 1, 0]);
    if (Math.hypot(vector[0], vector[1], vector[2]) <= 1e-9) {
      throw editField(index, 'direction', edit.direction, 'a non-zero 3D vector such as [0, 1, 0]');
    }
    normalized.direction = vector;
  }
}

function customNormalSelection(mesh, edit) {
  if (edit.verts !== undefined) {
    const mask = selectVertices(mesh, edit.verts);
    const vertices = [];
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (mask[vertex]) vertices.push(vertex);
    }
    return { vertices };
  }
  if (edit.select !== undefined) {
    const mask = selectFaces(mesh, edit.select);
    const faces = [];
    for (let face = 0; face < mesh.faceCount; face++) {
      if (mask[face]) faces.push(face);
    }
    return { faces };
  }
  return { faces: Array.from({ length: mesh.faceCount }, (_, faceIndex) => faceIndex) };
}

function runCustomNormalEdit(mesh, edit) {
  const operations = requireCustomNormalOps(edit.mode);
  const selection = customNormalSelection(mesh, edit);
  const smoothAngle = edit.smoothAngle ?? DEFAULT_NORMAL_ANGLE;
  let outcome;
  if (edit.mode === 'set_from_faces') outcome = operations.setNormalsFromFaces(mesh, selection, { smoothAngle });
  else if (edit.mode === 'average') outcome = operations.averageNormals(mesh, selection, { weight: edit.weight, smoothAngle });
  else if (edit.mode === 'point_at') outcome = operations.pointNormalsAt(mesh, selection, edit.target, { away: Boolean(edit.away), smoothAngle });
  else if (edit.mode === 'smooth') outcome = operations.smoothNormals(mesh, selection, { factor: edit.factor, iterations: edit.iterations, smoothAngle });
  else if (edit.mode === 'paste') outcome = operations.pasteNormal(mesh, selection, edit.direction, { smoothAngle });
  else if (edit.mode === 'flip') outcome = operations.flipNormals(mesh, selection, { smoothAngle });
  else outcome = operations.resetNormals(mesh, selection, { smoothAngle });
  return { mesh: outcome.mesh, result: outcome.report };
}

function normalizeNormalEditOp(edit, normalized, index, { finiteNumber }) {
  normalized.mode = editDefault(edit.mode, 'radial');
  if (CUSTOM_NORMAL_EDIT_MODES.includes(normalized.mode)) {
    normalizeCustomNormalOp(edit, normalized, index, { finiteNumber });
    return;
  }
  if (!NORMAL_EDIT_MODES.includes(normalized.mode)) {
    throw editField(index, 'mode', normalized.mode, `one of ${[...NORMAL_EDIT_MODES, ...CUSTOM_NORMAL_EDIT_MODES].join(', ')}`);
  }
  if (edit.center !== undefined) normalized.center = editVector3(edit.center, index, 'center', finiteNumber, [0, 0, 0]);
  normalized.offset = editVector3(edit.offset, index, 'offset', finiteNumber, [0, 0, 0]);
  if (edit.target !== undefined) normalized.target = editVector3(edit.target, index, 'target', finiteNumber, [0, 0, 0]);
  if (edit.direction !== undefined) {
    const vector = editVector3(edit.direction, index, 'direction', finiteNumber, [0, 1, 0]);
    if (Math.hypot(vector[0], vector[1], vector[2]) <= 1e-9) {
      throw editField(index, 'direction', edit.direction, 'a non-zero 3D vector such as [0, 1, 0]');
    }
    normalized.direction = vector;
  }
  if (edit.parallel !== undefined) normalized.parallel = editBoolean(edit.parallel, index, 'parallel');
  normalized.mixMode = editDefault(edit.mixMode, 'copy');
  if (!NORMAL_EDIT_MIX_MODES.includes(normalized.mixMode)) {
    throw editField(index, 'mixMode', normalized.mixMode, `one of ${NORMAL_EDIT_MIX_MODES.join(', ')}`);
  }
  normalized.mixFactor = edit.mixFactor === undefined
    ? 1
    : finiteNumber(edit.mixFactor, index, 'mixFactor', { minimum: 0, maximum: 1 });
  normalized.mixLimit = edit.mixLimit === undefined
    ? 180
    : finiteNumber(edit.mixLimit, index, 'mixLimit', { minimum: 0, maximum: 180 });
  if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'mask');
  normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup') ?? false;
}

export function normalizeNormalEdit(edit, normalized, index, { finiteNumber }) {
  if (edit.op === 'recalc_normals') {
    normalized.inside = editBoolean(edit.inside, index, 'inside') ?? false;
    return;
  }
  if (edit.op === 'normal_edit') {
    normalizeNormalEditOp(edit, normalized, index, { finiteNumber });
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
  if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'mask');
}

export const NORMAL_RUNNERS = Object.freeze({
  smooth_by_angle: (mesh, edit) => ({ mesh: smoothByAngle(mesh, edit), result: {} }),
  weighted_normal: (mesh, edit) => ({ mesh: weightedNormals(mesh, edit), result: {} }),
  normal_edit: (mesh, edit) => (CUSTOM_NORMAL_EDIT_MODES.includes(edit.mode) ? runCustomNormalEdit(mesh, edit) : { mesh: editNormals(mesh, edit), result: {} }),
  recalc_normals: (mesh, edit) => {
    const { mesh: recalculated, flippedCount } = recalculateNormals(mesh, { inside: edit.inside });
    return { mesh: recalculated, result: { flippedFaces: flippedCount } };
  },
});
