import { createMeshData, TAG_PREFIX, GROUP_PREFIX } from './mesh-data.js';
import { mirrorMesh } from './mesh-stack.js';
import { mirrorMeshAxes } from './mesh-reshape.js';
import { editField, editBoolean, editVector3 } from './mesh-edit-field.js';
import { mirrorAboutNodePlanes, checkWorldMatrix } from './mesh-mirror-node-plane.js';

// Options of the mirror edit and stack node beyond the registry entry in mesh-operations.js (#3752), kept here so the core bundle
// does not carry their names. With none of them the edit is exactly `mirrorMeshAxes`.
//
// The plane: `center` is a point on it, or `translation` and `rotation` (an XYZW quaternion) place the plane's frame, so the mesh
// mirrors about another object's frame. The plane is perpendicular to the frame's `axis`. `clipping` holds the vertices that sit
// on the far side of the plane onto it before mirroring (the positive side is the source, the negative side with `flip`).
// `mirrorU` and `mirrorV` turn u or v into 1 - u or 1 - v on the mirrored half. `mirrorGroups` carries vertex groups over and swaps
// the side suffix of a group name on the mirrored half (arm.L to arm.R, arm_l to arm_r) for the x plane.
// `planeNode` names another node of the scene whose world origin holds the plane, perpendicular to that node's own `axis`; the scene
// build turns it into `planeMatrices` ({ mesh, reference }, two column-major world matrices), which a library call may also pass.

export const MIRROR_OPTION_FIELDS = Object.freeze(['center', 'translation', 'rotation', 'clipping', 'mirrorU', 'mirrorV', 'mirrorGroups', 'planeNode', 'planeMatrices']);
const MIRROR_FLAGS = Object.freeze(['clipping', 'mirrorU', 'mirrorV', 'mirrorGroups']);
const FRAME_FIELDS = Object.freeze(['center', 'translation', 'rotation']);
const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const SIDE_SWAPS = Object.freeze([['.L', '.R'], ['.l', '.r'], ['_L', '_R'], ['_l', '_r']]);

/** Validate the extra mirror fields of one edit and copy the ones that are set onto `normalized`. */
export function normalizeMirrorOptions(edit, normalized, index, finiteNumber) {
  normalizeNodePlane(edit, normalized, index);
  if (edit.center !== undefined && edit.translation !== undefined) {
    throw editField(index, 'translation', edit.translation, 'left out when center is given: pass center for a plane through a point, or translation and rotation for another frame, not both');
  }
  if (edit.center !== undefined) normalized.center = editVector3(edit.center, index, 'center', finiteNumber);
  if (edit.translation !== undefined) normalized.translation = editVector3(edit.translation, index, 'translation', finiteNumber);
  if (edit.rotation !== undefined) {
    if (!Array.isArray(edit.rotation) || edit.rotation.length !== 4) throw editField(index, 'rotation', edit.rotation, 'an XYZW quaternion of four numbers, such as [0, 0, 0, 1]');
    const rotation = edit.rotation.map(component => finiteNumber(component, index, 'rotation'));
    const length = Math.hypot(...rotation);
    if (length === 0) throw editField(index, 'rotation', rotation, 'a nonzero XYZW quaternion, such as [0, 0, 0, 1]');
    normalized.rotation = rotation.map(component => component / length);
  }
  for (const flag of MIRROR_FLAGS) {
    if (editBoolean(edit[flag], index, flag)) normalized[flag] = true;
  }
  if (normalized.clipping && normalized.bisect) {
    throw editField(index, 'clipping', true, 'left out when bisect is true, because bisect already cuts away the far side of the plane; remove clipping or bisect');
  }
  if (normalized.mirrorGroups && normalized.bisect) {
    throw editField(index, 'mirrorGroups', true, 'left out when bisect is true, because a bisect rebuilds the kept half without vertex groups; remove mirrorGroups or bisect');
  }
}

const MAX_NODE_ID_LENGTH = 128;

function normalizeNodePlane(edit, normalized, index) {
  if (edit.planeNode === undefined && edit.planeMatrices === undefined) return;
  const given = edit.planeNode === undefined ? 'planeMatrices' : 'planeNode';
  for (const field of FRAME_FIELDS) {
    if (edit[field] !== undefined) throw editField(index, field, edit[field], `left out when ${given} is given, because the plane comes from that node: remove ${field} or ${given}`);
  }
  if (edit.planeNode !== undefined && edit.planeMatrices !== undefined) {
    throw editField(index, 'planeMatrices', edit.planeMatrices, 'left out when planeNode is given: the scene build fills it in from the node; pass planeNode in a recipe or planeMatrices in a library call, not both');
  }
  if (edit.planeNode !== undefined) {
    if (typeof edit.planeNode !== 'string' || edit.planeNode === '' || edit.planeNode.length > MAX_NODE_ID_LENGTH) {
      throw editField(index, 'planeNode', edit.planeNode, `the ID of another node in this scene, 1 to ${MAX_NODE_ID_LENGTH} characters, such as "mirror_plane"`);
    }
    normalized.planeNode = edit.planeNode;
    return;
  }
  const matrices = edit.planeMatrices;
  if (!matrices || typeof matrices !== 'object' || Array.isArray(matrices)) {
    throw editField(index, 'planeMatrices', matrices, 'a record { mesh, reference } of two column-major 4x4 world matrices (16 numbers each)');
  }
  const check = field => checkWorldMatrix(`edits[${index}].planeMatrices.${field}`, matrices[field]);
  normalized.planeMatrices = { mesh: Array.from(check('mesh')), reference: Array.from(check('reference')) };
}

const hasOptions = edit => MIRROR_OPTION_FIELDS.some(field => edit[field] !== undefined);

function rotateByQuaternion([x, y, z, w], [px, py, pz]) {
  const tx = 2 * (y * pz - z * py);
  const ty = 2 * (z * px - x * pz);
  const tz = 2 * (x * py - y * px);
  return [px + w * tx + (y * tz - z * ty), py + w * ty + (z * tx - x * tz), pz + w * tz + (x * ty - y * tx)];
}

function framePlacement(edit) {
  if (!FRAME_FIELDS.some(field => edit[field] !== undefined)) return null;
  return { origin: edit.translation ?? edit.center ?? [0, 0, 0], rotation: edit.rotation ?? null };
}

function withPositions(mesh, positions) {
  return createMeshData({
    positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes: mesh.attributes,
  });
}

// Moves the mesh into (or, with `inverse`, out of) the plane's frame, where the plane passes through the origin.
function convertFrame(mesh, { origin, rotation }, inverse) {
  const positions = new Float32Array(mesh.positions.length);
  const conjugate = rotation && [-rotation[0], -rotation[1], -rotation[2], rotation[3]];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    let point = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
    if (inverse && rotation) point = rotateByQuaternion(rotation, point);
    for (let axis = 0; axis < 3; axis++) point[axis] += inverse ? origin[axis] : -origin[axis];
    if (!inverse && rotation) point = rotateByQuaternion(conjugate, point);
    positions.set(point, vertex * 3);
  }
  return withPositions(mesh, positions);
}

function clipToPlane(mesh, axis, flip) {
  const positions = Float32Array.from(mesh.positions);
  let keptOffPlane = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const at = vertex * 3 + AXIS_INDEX[axis];
    if (flip ? positions[at] > 0 : positions[at] < 0) positions[at] = 0;
    else if (positions[at] !== 0) keptOffPlane++;
  }
  if (keptOffPlane === 0) {
    throw new RangeError(`mirror clipping held every vertex on the ${axis} plane, because the mesh lies on the ${flip ? 'positive' : 'negative'} side of it. Set flip to ${!flip}, move center, or remove clipping.`);
  }
  return withPositions(mesh, positions);
}

function oppositeSide(name) {
  for (const [left, right] of SIDE_SWAPS) {
    if (name.endsWith(left)) return name.slice(0, -left.length) + right;
    if (name.endsWith(right)) return name.slice(0, -right.length) + left;
  }
  return null;
}

function flipUvOnFaces(corner, mesh, mirroredFaces, flags) {
  const uv = corner.uv;
  if (!uv || uv.size !== 2) return corner;
  const data = Float32Array.from(uv.data);
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!mirroredFaces[face]) continue;
    for (let at = mesh.faceOffsets[face]; at < mesh.faceOffsets[face + 1]; at++) {
      if (flags.mirrorU) data[at * 2] = 1 - data[at * 2];
      if (flags.mirrorV) data[at * 2 + 1] = 1 - data[at * 2 + 1];
    }
  }
  return { ...corner, uv: { data, size: 2 } };
}

// A vertex belongs to the mirrored half when every face that uses it was made by this pass (bit 1 set, bit 2 clear).
function vertexSides(mesh, mirroredFaces) {
  const sides = new Uint8Array(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let at = mesh.faceOffsets[face]; at < mesh.faceOffsets[face + 1]; at++) {
      sides[mesh.cornerVertices[at]] |= mirroredFaces[face] ? 1 : 2;
    }
  }
  return sides;
}

function swapGroupSides(point, mesh, mirroredFaces) {
  const names = Object.keys(point).filter(name => name.startsWith(GROUP_PREFIX) && point[name].size === 1);
  const next = { ...point };
  const sides = vertexSides(mesh, mirroredFaces);
  const done = new Set();
  for (const name of names) {
    const partner = oppositeSide(name.slice(GROUP_PREFIX.length));
    if (partner === null || done.has(name)) continue;
    const partnerKey = GROUP_PREFIX + partner;
    const own = point[name].data;
    const other = point[partnerKey]?.data ?? new Float32Array(mesh.vertexCount);
    const ownData = Float32Array.from(own);
    const otherData = Float32Array.from(other);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (sides[vertex] !== 1) continue;
      ownData[vertex] = other[vertex];
      otherData[vertex] = own[vertex];
    }
    next[name] = { data: ownData, size: 1 };
    next[partnerKey] = { data: otherData, size: 1 };
    done.add(name).add(partnerKey);
  }
  return next;
}

// UV and group work needs to know which faces this pass mirrored, so the pass runs under its own tag name and the tag is folded
// back into `<name>.mirrored` afterwards, which keeps the tags the same as without the options.
function mirrorOnePlane(mesh, axis, edit) {
  const name = edit.name ?? 'mirror';
  const current = edit.clipping ? clipToPlane(mesh, axis, edit.flip === true) : mesh;
  const plain = { axes: [axis], bisect: edit.bisect, flip: edit.flip, merge: edit.merge };
  if (!edit.mirrorU && !edit.mirrorV && !edit.mirrorGroups) return mirrorMeshAxes(current, { ...plain, name });
  const passName = `${name}.pass`;
  const mirrored = edit.mirrorGroups
    ? mirrorMesh(current, { axis, merge: edit.merge, name: passName, carryPoints: true })
    : mirrorMeshAxes(current, { ...plain, name: passName });
  const passTag = `${TAG_PREFIX}${passName}.mirrored`;
  const finalTag = `${TAG_PREFIX}${name}.mirrored`;
  const mirroredFaces = mirrored.attributes.face[passTag]?.data ?? new Uint8Array(mirrored.faceCount);
  const { [passTag]: removedPassTag, ...face } = mirrored.attributes.face;
  const folded = new Uint8Array(mirrored.faceCount);
  for (let index = 0; index < folded.length; index++) {
    folded[index] = mirroredFaces[index] || face[finalTag]?.data[index] ? 1 : 0;
  }
  face[finalTag] = { data: folded, size: 1 };
  let corner = mirrored.attributes.corner;
  if (edit.mirrorU || edit.mirrorV) corner = flipUvOnFaces(corner, mirrored, mirroredFaces, edit);
  let point = mirrored.attributes.point;
  if (edit.mirrorGroups && axis === 'x') point = swapGroupSides(point, mirrored, mirroredFaces);
  return createMeshData({
    positions: mirrored.positions, faceOffsets: mirrored.faceOffsets, cornerVertices: mirrored.cornerVertices,
    edgeVertices: mirrored.edgeVertices, cornerEdges: mirrored.cornerEdges,
    attributes: { point, edge: mirrored.attributes.edge, face, corner },
  });
}

/** The mirror edit: `mirrorMeshAxes` when no extra option is set, else the same mirror about the chosen plane with the options applied per axis. */
export function mirrorWithOptions(mesh, edit) {
  const axes = edit.axes ?? [edit.axis];
  if (edit.planeNode !== undefined) {
    throw new RangeError(`mirror planeNode ${JSON.stringify(edit.planeNode)}: only a scene recipe can look up a node. Build the mesh inside a recipe, or pass planeMatrices (the mesh node's and the reference's world matrices) in a library call.`);
  }
  if (edit.planeMatrices !== undefined) return mirrorAboutNodePlanes(mesh, edit, mirrorWithOptions);
  if (!hasOptions(edit)) return mirrorMeshAxes(mesh, { ...edit, axes });
  const placement = framePlacement(edit);
  let current = placement ? convertFrame(mesh, placement, false) : mesh;
  for (const axis of axes) current = mirrorOnePlane(current, axis, edit);
  return placement ? convertFrame(current, placement, true) : current;
}
