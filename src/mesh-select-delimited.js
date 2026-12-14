import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';
import { cornerFaces, edgeCornerTable } from './mesh-topology.js';
import { faceNormals } from './mesh-normals.js';

// Two face selection rules that need a second look at the mesh (mesh-select-rules.js registers them):
//
//   { "side": rule, "axis": "x", "mode": "greater", "threshold": 0.0001 }
//       the active face is the one face the inner rule selects; "greater" and "less" pick the faces whose centre lies past it
//       on the axis by more than the threshold, "aligned" the faces whose centre is within the threshold of it (the active one too)
//   { "linked": rule, "delimit": "seam", "angle": 30 }
//       the faces joined to a selected face through shared edges, never crossing an edge of a named kind
//       (seam, sharp, material, uv or angle); without "delimit" the linked rule joins through shared vertices

export const SIDE_MODES = Object.freeze(['greater', 'less', 'aligned']);
export const SIDE_AXES = Object.freeze(['x', 'y', 'z']);
export const LINK_DELIMITERS = Object.freeze(['seam', 'sharp', 'material', 'uv', 'angle']);
export const DEFAULT_SIDE_THRESHOLD = 1e-4;
export const MAX_SIDE_THRESHOLD = 1e6;
export const DEFAULT_LINK_ANGLE = 30;
const UV_MATCH_TOLERANCE = 1e-6;

export const DELIMITED_SELECTION_NOTES = `{"side":rule,"axis":"x","mode":"greater"} (the one face the inner rule selects is the active face; mode ${SIDE_MODES.join(', ')} picks the faces whose centres lie past it, before it or level with it on that axis; threshold ${DEFAULT_SIDE_THRESHOLD} to ${MAX_SIDE_THRESHOLD} is the slack, default ${DEFAULT_SIDE_THRESHOLD}). {"linked":rule,"delimit":"seam"} also takes one name or a list of ${LINK_DELIMITERS.join(', ')} (angle takes "angle" degrees, default ${DEFAULT_LINK_ANGLE}): the part grows across shared edges and stops at those borders.`;

function ruleError(name, message) {
  return new TypeError(`Selection rule ${name}: ${message}`);
}

function describeValue(value) {
  return JSON.stringify(value) ?? String(value);
}

function countOf(mask) {
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) count += mask[index] ? 1 : 0;
  return count;
}

/** The mask of a `side` rule; `inner` selects the active element and `centroids` holds three numbers per element. `noun` and `example` word the error for edges and vertices. */
export function sideMask(inner, node, centroids, noun = 'face', example = '{"faces":[3]}') {
  const extra = Object.keys(node).filter(key => !['side', 'axis', 'mode', 'threshold'].includes(key));
  if (extra.length) throw ruleError('side', `unknown fields ${extra.join(', ')}; this rule takes side, axis, mode, threshold.`);
  const axisIndex = SIDE_AXES.indexOf(node.axis ?? 'x');
  if (axisIndex === -1) throw ruleError('side', `axis must be one of ${SIDE_AXES.join(', ')}; got ${describeValue(node.axis)}.`);
  const mode = node.mode ?? 'greater';
  if (!SIDE_MODES.includes(mode)) throw ruleError('side', `mode must be one of ${SIDE_MODES.join(', ')}; got ${describeValue(node.mode)}.`);
  const threshold = node.threshold ?? DEFAULT_SIDE_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > MAX_SIDE_THRESHOLD) {
    throw ruleError('side', `threshold must be a number from 0 to ${MAX_SIDE_THRESHOLD}; got ${describeValue(node.threshold)}.`);
  }
  const selectedCount = countOf(inner);
  if (selectedCount !== 1) {
    throw ruleError('side', `the active ${noun} is the one ${noun} the inner rule selects, but it selects ${selectedCount}; name one, for example ${example}.`);
  }
  const active = inner.indexOf(1);
  const origin = centroids[active * 3 + axisIndex];
  const mask = new Uint8Array(inner.length);
  for (let element = 0; element < inner.length; element += 1) {
    const offset = centroids[element * 3 + axisIndex] - origin;
    const picked = mode === 'greater' ? offset > threshold : mode === 'less' ? -offset > threshold : Math.abs(offset) <= threshold;
    if (picked) mask[element] = 1;
  }
  return mask;
}

function delimiterNames(node) {
  if (node.delimit === undefined) throw ruleError('linked', 'angle only goes with delimit "angle"; add delimit or remove angle.');
  const names = Array.isArray(node.delimit) ? node.delimit : [node.delimit];
  if (names.length === 0 || names.length > LINK_DELIMITERS.length) {
    throw ruleError('linked', `delimit takes one name or a list of at most ${LINK_DELIMITERS.length} from ${LINK_DELIMITERS.join(', ')}; got ${describeValue(node.delimit)}.`);
  }
  for (const name of names) {
    if (!LINK_DELIMITERS.includes(name)) throw ruleError('linked', `delimit must be one of ${LINK_DELIMITERS.join(', ')}; got ${describeValue(name)}.`);
  }
  return new Set(names);
}

function angleLimitOf(node, names) {
  if (node.angle !== undefined && !names.has('angle')) throw ruleError('linked', 'angle only goes with delimit "angle"; add it to delimit or remove angle.');
  const degrees = node.angle ?? DEFAULT_LINK_ANGLE;
  if (!Number.isFinite(degrees) || degrees < 0 || degrees > 180) throw ruleError('linked', `angle is degrees from 0 to 180; got ${describeValue(node.angle)}.`);
  return degrees;
}

function markColumn(mesh, name) {
  const column = mesh.attributes.edge?.[name]?.data;
  if (!column) throw ruleError('linked', `delimit "${name}" needs ${name} marks on the mesh edges and this mesh has none; mark edges first, or delimit by another border.`);
  return column;
}

function nextCorner(mesh, corner, face) {
  return corner + 1 === mesh.faceOffsets[face + 1] ? mesh.faceOffsets[face] : corner + 1;
}

function uvAtVertex(mesh, uv, corner, face, vertex) {
  const holder = mesh.cornerVertices[corner] === vertex ? corner : nextCorner(mesh, corner, face);
  return [uv[holder * 2], uv[holder * 2 + 1]];
}

function uvContinuous(mesh, uv, edge, cornerA, faceA, cornerB, faceB) {
  for (let end = 0; end < 2; end += 1) {
    const vertex = mesh.edgeVertices[edge * 2 + end];
    const first = uvAtVertex(mesh, uv, cornerA, faceA, vertex);
    const second = uvAtVertex(mesh, uv, cornerB, faceB, vertex);
    if (Math.abs(first[0] - second[0]) > UV_MATCH_TOLERANCE || Math.abs(first[1] - second[1]) > UV_MATCH_TOLERANCE) return false;
  }
  return true;
}

function findRoot(parents, face) {
  let root = face;
  while (parents[root] !== root) root = parents[root];
  while (parents[face] !== root) {
    const next = parents[face];
    parents[face] = root;
    face = next;
  }
  return root;
}

/** The part id (union-find root) of every face once the borders a `linked` rule names in `delimit` and `angle` cut the mesh apart. */
export function delimitedFaceParts(mesh, node) {
  const extra = Object.keys(node).filter(key => !['linked', 'delimit', 'angle'].includes(key));
  if (extra.length) throw ruleError('linked', `unknown fields ${extra.join(', ')}; this rule takes linked, delimit, angle.`);
  const names = delimiterNames(node);
  const degrees = angleLimitOf(node, names);
  const seams = names.has('seam') ? markColumn(mesh, 'seam') : null;
  const sharps = names.has('sharp') ? markColumn(mesh, 'sharp') : null;
  const slots = names.has('material') ? mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data : null;
  const uv = names.has('uv') ? mesh.attributes.corner?.uv?.data : null;
  if (names.has('uv') && !uv) throw ruleError('linked', 'delimit "uv" needs UV coordinates and this mesh has none; unwrap it first, or delimit by another border.');
  const minimumCosine = Math.cos(degrees * Math.PI / 180) - 1e-6;
  const normals = names.has('angle') ? faceNormals(mesh).normals : null;
  const table = edgeCornerTable(mesh);
  const facesOfCorners = cornerFaces(mesh);
  const parents = Array.from({ length: mesh.faceCount }, (_, face) => face);
  for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
    const start = table.edgeOffsets[edge];
    const end = table.edgeOffsets[edge + 1];
    if (end - start < 2) continue;
    if (seams?.[edge] > 0 || sharps?.[edge] > 0) continue;
    for (let first = start; first < end - 1; first += 1) {
      const cornerA = table.edgeCorners[first];
      const faceA = facesOfCorners[cornerA];
      for (let other = first + 1; other < end; other += 1) {
        const cornerB = table.edgeCorners[other];
        const faceB = facesOfCorners[cornerB];
        if (slots && slots[faceA] !== slots[faceB]) continue;
        if (uv && !uvContinuous(mesh, uv, edge, cornerA, faceA, cornerB, faceB)) continue;
        if (normals && normals[faceA * 3] * normals[faceB * 3] + normals[faceA * 3 + 1] * normals[faceB * 3 + 1] + normals[faceA * 3 + 2] * normals[faceB * 3 + 2] < minimumCosine) continue;
        parents[findRoot(parents, faceA)] = findRoot(parents, faceB);
      }
    }
  }
  const parts = new Uint32Array(mesh.faceCount);
  for (let face = 0; face < mesh.faceCount; face += 1) parts[face] = findRoot(parents, face);
  return parts;
}

/** The mask of a `linked` rule with `delimit`: faces joined to a seed face through shared edges that no named border cuts. */
export function delimitedLinkedMask(mesh, inner, node) {
  const parts = delimitedFaceParts(mesh, node);
  const seedParts = new Set();
  for (let face = 0; face < mesh.faceCount; face += 1) if (inner[face]) seedParts.add(parts[face]);
  const mask = new Uint8Array(mesh.faceCount);
  if (seedParts.size === 0) return mask;
  for (let face = 0; face < mesh.faceCount; face += 1) if (seedParts.has(parts[face])) mask[face] = 1;
  return mask;
}
