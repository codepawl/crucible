import { createMeshData, TAG_PREFIX } from './mesh-data.js';
import { bevelEdges } from './mesh-bevel.js';
import { profileCurveProblem } from './mesh-bevel-profile.js';
import { editBoolean, editField, editInteger } from './mesh-edit-field.js';
import { faceNormals, cornerNormals } from './mesh-normals.js';
import { cornerFaces as faceOfCorner, edgeCornerTable } from './mesh-topology.js';
import { MATERIAL_SLOT_ATTRIBUTE, MAX_MATERIAL_SLOTS } from './mesh-operations.js';

// Options of the bevel edit and stack node beyond the registry entry in mesh-operations.js (#3752), kept here so the core
// bundle does not carry their names. With none of them the edit is exactly `bevelEdges`.
//
// `profile` may be a list of points (a custom curve, see mesh-bevel-profile.js); `profileCurve` is the same list under a name
// the MCP schema lets through, because it types `profile` as a number. `material` is the slot the new faces point at.
// `faceStrength` writes the `face_strength` face attribute that `weighted_normal` with `faceInfluence` reads: faces that
// existed before the bevel are strong (2), the new faces weak (0). `hardenNormals` writes the corner attribute `normal`:
// a flat face keeps its face normal up to the bevel, and each new face blends from the normal of the face it meets.

export const BEVEL_OPTION_FIELDS = Object.freeze(['profileCurve', 'hardenNormals', 'faceStrength', 'material']);
export const FACE_STRENGTH_STRONG = 2;
export const FACE_STRENGTH_WEAK = 0;
const PINNED_MINIMUM_ALIGNMENT = 0.05;
const PLANAR_TOLERANCE = 1e-6;

/** Validate the extra bevel fields of one edit and copy the ones that are set onto `normalized`. */
export function normalizeBevelOptions(edit, normalized, index) {
  if (Array.isArray(edit.profile) && edit.profileCurve !== undefined) {
    throw editField(index, 'profileCurve', edit.profileCurve, 'left out when profile is a list of points: pass the curve once, as profile or as profileCurve');
  }
  const curve = Array.isArray(edit.profile) ? edit.profile : edit.profileCurve;
  if (curve !== undefined) {
    const problem = profileCurveProblem(curve);
    if (problem) throw editField(index, Array.isArray(edit.profile) ? 'profile' : 'profileCurve', curve, `${problem}; or pass profile as a number from 0 to 1`);
    normalized.profileCurve = curve.map(point => [point[0], point[1]]);
  }
  for (const flag of ['hardenNormals', 'faceStrength']) {
    if (editBoolean(edit[flag], index, flag)) normalized[flag] = true;
  }
  if (edit.material !== undefined) normalized.material = editInteger(edit.material, index, 'material', 0, MAX_MATERIAL_SLOTS - 1);
}

function withAttributes(mesh, domain, name, attribute) {
  return createMeshData({
    positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, [domain]: { ...mesh.attributes[domain], [name]: attribute } },
  });
}

/** One byte per face, 1 for the faces the bevel made (its strip and corner tags). */
function bevelFaceFlags(mesh, name) {
  const flags = new Uint8Array(mesh.faceCount);
  for (const tag of [`${TAG_PREFIX}${name}.strip`, `${TAG_PREFIX}${name}.corner`]) {
    const attribute = mesh.attributes.face[tag];
    if (!attribute) continue;
    for (let face = 0; face < mesh.faceCount; face++) if (attribute.data[face]) flags[face] = 1;
  }
  return flags;
}

function normalize(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length > 1e-12 ? [vector[0] / length, vector[1] / length, vector[2] / length] : null;
}

function faceNormalAt(normals, face) {
  return [normals[face * 3], normals[face * 3 + 1], normals[face * 3 + 2]];
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

/** Sums of the unit normals of the flagged faces around each vertex. */
function normalSumsByVertex(mesh, normals, flags) {
  const sums = new Float64Array(mesh.vertexCount * 3);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!flags[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      for (let axis = 0; axis < 3; axis++) sums[mesh.cornerVertices[corner] * 3 + axis] += normals[face * 3 + axis];
    }
  }
  return sums;
}

function isPlanarFace(mesh, normals, face) {
  const first = mesh.cornerVertices[mesh.faceOffsets[face]] * 3;
  for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
    const offset = mesh.cornerVertices[corner] * 3;
    let distance = 0;
    for (let axis = 0; axis < 3; axis++) distance += (mesh.positions[offset + axis] - mesh.positions[first + axis]) * normals[face * 3 + axis];
    if (Math.abs(distance) > PLANAR_TOLERANCE) return false;
  }
  return true;
}

/**
 * The old face each bevel vertex sits on, or -1. Across an edge of a new face, an old face counts when its normal is within
 * about 87 degrees of the new face's own, and the closest one wins. The cap face at the end of a bevel is perpendicular to
 * the new faces, so it never wins, and a vertex that only touches the cap lies inside the bevel and blends instead.
 */
function pinnedOldFaces(mesh, normals, isBevelFace) {
  const faceOfEachCorner = faceOfCorner(mesh);
  const table = edgeCornerTable(mesh);
  const pinned = new Int32Array(mesh.vertexCount).fill(-1);
  const best = new Float64Array(mesh.vertexCount).fill(PINNED_MINIMUM_ALIGNMENT);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!isBevelFace[face]) continue;
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const edge = mesh.cornerEdges[corner];
      const endpoints = [mesh.cornerVertices[corner], mesh.cornerVertices[corner + 1 === end ? start : corner + 1]];
      for (let slot = table.edgeOffsets[edge]; slot < table.edgeOffsets[edge + 1]; slot++) {
        const other = faceOfEachCorner[table.edgeCorners[slot]];
        if (isBevelFace[other]) continue;
        const alignment = dot(faceNormalAt(normals, face), faceNormalAt(normals, other));
        for (const vertex of endpoints) {
          if (alignment <= best[vertex]) continue;
          best[vertex] = alignment;
          pinned[vertex] = other;
        }
      }
    }
  }
  return pinned;
}

/**
 * Corner normals that keep the flat faces flat: a face that existed before the bevel keeps its face normal, so the shading
 * stays flat up to the bevel; a vertex of the bevel that sits on an old face takes that face's normal, and a vertex inside the
 * bevel takes the average of the new faces around it, so the new faces blend from one old face to the other. A curved old
 * face keeps the smooth normal it has without the bevel.
 */
function hardenedCornerNormals(mesh, isBevelFace) {
  const { normals } = faceNormals(mesh);
  const faceOfEachCorner = faceOfCorner(mesh);
  const pinned = pinnedOldFaces(mesh, normals, isBevelFace);
  const newSums = normalSumsByVertex(mesh, normals, isBevelFace);
  const smoothFallback = cornerNormals(mesh);
  const data = new Float32Array(mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const face = faceOfEachCorner[corner];
    const vertex = mesh.cornerVertices[corner];
    let chosen = null;
    if (!isBevelFace[face]) {
      if (isPlanarFace(mesh, normals, face)) chosen = faceNormalAt(normals, face);
    } else if (pinned[vertex] >= 0) {
      chosen = faceNormalAt(normals, pinned[vertex]);
    } else {
      chosen = normalize([newSums[vertex * 3], newSums[vertex * 3 + 1], newSums[vertex * 3 + 2]]);
    }
    if (!chosen) {
      const group = smoothFallback.groupOfCorner[corner] * 3;
      chosen = [smoothFallback.groupNormals[group], smoothFallback.groupNormals[group + 1], smoothFallback.groupNormals[group + 2]];
    }
    data.set(chosen, corner * 3);
  }
  return data;
}

/** `bevelEdges` plus the opt-in options above. The result has the shape of `bevelEdges`. */
export function bevelWithOptions(mesh, edgeRule, edit) {
  const outcome = bevelEdges(mesh, edgeRule, edit);
  if (edit.material === undefined && !edit.faceStrength && !edit.hardenNormals) return outcome;
  const isBevelFace = bevelFaceFlags(outcome.mesh, edit.name ?? 'bevel');
  let result = outcome.mesh;
  if (edit.material !== undefined) {
    const slots = new Uint8Array(result.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data ?? result.faceCount);
    for (let face = 0; face < result.faceCount; face++) if (isBevelFace[face]) slots[face] = edit.material;
    result = withAttributes(result, 'face', MATERIAL_SLOT_ATTRIBUTE, { data: slots, size: 1 });
  }
  if (edit.faceStrength) {
    const strength = Uint8Array.from(isBevelFace, flag => (flag ? FACE_STRENGTH_WEAK : FACE_STRENGTH_STRONG));
    result = withAttributes(result, 'face', 'face_strength', { data: strength, size: 1 });
  }
  if (edit.hardenNormals) result = withAttributes(result, 'corner', 'normal', { data: hardenedCornerNormals(result, isBevelFace), size: 3 });
  return { ...outcome, mesh: result };
}
