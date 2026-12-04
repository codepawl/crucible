import { createMeshData, GROUP_PREFIX, vertexGroupWeights } from './mesh-data.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { createVertexNearestIndex } from './mesh-shrinkwrap.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import {
  clampUnit,
  editBoolean,
  editDefault,
  editField,
  editGeometrySource,
  editGroupName,
  normalizePlacement,
} from './mesh-edit-field.js';
import { resolveGeometryReference } from './mesh-data-transfer.js';

// Vertex weight modifiers: vertex_weight_edit (falloff remap + thresholds), vertex_weight_mix (combine two vertex
// groups with arithmetic/set filters), and vertex_weight_proximity (distance to object origin or target geometry).

export const WEIGHT_FALLOFF_TYPES = Object.freeze(['linear', 'step', 'smooth', 'sphere', 'root', 'sharp']);
export const WEIGHT_MIX_MODES = Object.freeze(['replace', 'add', 'subtract', 'multiply', 'divide', 'difference', 'average', 'minimum', 'maximum']);
export const WEIGHT_MIX_SETS = Object.freeze(['all', 'a', 'b', 'or', 'and']);
export const WEIGHT_PROXIMITY_MODES = Object.freeze(['object', 'geometry']);
export const WEIGHT_PROXIMITY_GEOMETRIES = Object.freeze(['vertex', 'edge', 'face']);

const EDGE_LEAF_SIZE = 16;

function applyFalloff(weight, falloff, invertFalloff) {
  const unit = clampUnit(weight);
  let mapped = unit;
  if (falloff === 'step') mapped = unit >= 0.5 ? 1 : 0;
  else if (falloff === 'smooth') mapped = 3 * unit * unit - 2 * unit * unit * unit;
  else if (falloff === 'sphere') mapped = Math.sqrt(Math.max(0, 2 * unit - unit * unit));
  else if (falloff === 'root') mapped = Math.sqrt(Math.max(0, unit));
  else if (falloff === 'sharp') mapped = unit * unit;
  return invertFalloff ? 1 - mapped : mapped;
}

function normalizeWeightsRange(weights) {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let index = 0; index < weights.length; index++) {
    const value = weights[index];
    if (value < minimum) minimum = value;
    if (value > maximum) maximum = value;
  }
  const span = maximum - minimum;
  if (!(span > 1e-9)) return;
  for (let index = 0; index < weights.length; index++) {
    weights[index] = clampUnit((weights[index] - minimum) / span);
  }
}

function withVertexGroup(mesh, group, weights) {
  return createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: {
      ...mesh.attributes,
      point: {
        ...mesh.attributes.point,
        [GROUP_PREFIX + group]: { data: weights, size: 1 },
      },
    },
  });
}

function maskArray(mesh, mask, maskConstant) {
  if (mask === undefined) return null;
  const maskWeights = vertexGroupWeights(mesh, mask);
  if (maskConstant === 1) return maskWeights;
  const scaled = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    scaled[vertex] = clampUnit(maskWeights[vertex] * maskConstant);
  }
  return scaled;
}

function mixModeValue(first, second, mode) {
  if (mode === 'replace') return second;
  if (mode === 'add') return first + second;
  if (mode === 'subtract') return first - second;
  if (mode === 'multiply') return first * second;
  if (mode === 'divide') return second > 1e-7 ? first / second : 1;
  if (mode === 'difference') return Math.abs(first - second);
  if (mode === 'average') return 0.5 * (first + second);
  if (mode === 'minimum') return Math.min(first, second);
  return Math.max(first, second);
}

function pointToSegmentDistanceSquared(point, start, end) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const lengthSq = dx * dx + dy * dy + dz * dz;
  if (!(lengthSq > 1e-18)) {
    const px = point[0] - start[0];
    const py = point[1] - start[1];
    const pz = point[2] - start[2];
    return px * px + py * py + pz * pz;
  }
  const projection = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy + (point[2] - start[2]) * dz) / lengthSq;
  const t = clampUnit(projection);
  const cx = start[0] + dx * t - point[0];
  const cy = start[1] + dy * t - point[1];
  const cz = start[2] + dz * t - point[2];
  return cx * cx + cy * cy + cz * cz;
}

function boxDistanceSquared(point, min, max) {
  let distanceSquared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const coordinate = point[axis];
    if (coordinate < min[axis]) distanceSquared += (min[axis] - coordinate) ** 2;
    else if (coordinate > max[axis]) distanceSquared += (coordinate - max[axis]) ** 2;
  }
  return distanceSquared;
}

function buildEdgeTree(positions, edgeVertices, edgeIndices, midpoints, start, end) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = start; index < end; index++) {
    const edge = edgeIndices[index];
    const first = edgeVertices[edge * 2] * 3;
    const second = edgeVertices[edge * 2 + 1] * 3;
    for (let axis = 0; axis < 3; axis++) {
      const a = positions[first + axis];
      const b = positions[second + axis];
      if (a < min[axis]) min[axis] = a;
      if (b < min[axis]) min[axis] = b;
      if (a > max[axis]) max[axis] = a;
      if (b > max[axis]) max[axis] = b;
    }
  }
  if (end - start <= EDGE_LEAF_SIZE) return { leaf: true, min, max, start, end };
  const spans = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const axis = spans[0] >= spans[1] && spans[0] >= spans[2] ? 0 : spans[1] >= spans[2] ? 1 : 2;
  const sorted = Array.from(edgeIndices.subarray(start, end)).sort((first, second) => midpoints[first * 3 + axis] - midpoints[second * 3 + axis]);
  edgeIndices.set(sorted, start);
  const middle = (start + end) >> 1;
  return {
    leaf: false,
    min,
    max,
    left: buildEdgeTree(positions, edgeVertices, edgeIndices, midpoints, start, middle),
    right: buildEdgeTree(positions, edgeVertices, edgeIndices, midpoints, middle, end),
  };
}

function createEdgeNearestDistance(targetMesh) {
  if (targetMesh.edgeCount === 0) return () => Infinity;
  const positions = targetMesh.positions;
  const edgeVertices = targetMesh.edgeVertices;
  const midpoints = new Float32Array(targetMesh.edgeCount * 3);
  const edgeIndices = Uint32Array.from({ length: targetMesh.edgeCount }, (_, index) => index);
  for (let edge = 0; edge < targetMesh.edgeCount; edge++) {
    const first = edgeVertices[edge * 2] * 3;
    const second = edgeVertices[edge * 2 + 1] * 3;
    for (let axis = 0; axis < 3; axis++) {
      midpoints[edge * 3 + axis] = 0.5 * (positions[first + axis] + positions[second + axis]);
    }
  }
  const root = buildEdgeTree(positions, edgeVertices, edgeIndices, midpoints, 0, edgeIndices.length);
  return origin => {
    let bestDistSq = Infinity;
    const visit = node => {
      if (boxDistanceSquared(origin, node.min, node.max) >= bestDistSq) return;
      if (node.leaf) {
        for (let index = node.start; index < node.end; index++) {
          const edge = edgeIndices[index];
          const first = edgeVertices[edge * 2] * 3;
          const second = edgeVertices[edge * 2 + 1] * 3;
          const distSq = pointToSegmentDistanceSquared(
            origin,
            [positions[first], positions[first + 1], positions[first + 2]],
            [positions[second], positions[second + 1], positions[second + 2]],
          );
          if (distSq < bestDistSq) bestDistSq = distSq;
        }
        return;
      }
      const leftDist = boxDistanceSquared(origin, node.left.min, node.left.max);
      const rightDist = boxDistanceSquared(origin, node.right.min, node.right.max);
      if (leftDist <= rightDist) {
        visit(node.left);
        visit(node.right);
      } else {
        visit(node.right);
        visit(node.left);
      }
    };
    visit(root);
    return Math.sqrt(bestDistSq);
  };
}

/**
 * Vertex Weight Edit: remaps a vertex group's weights using a falloff curve, optional normalization, add/remove
 * thresholds, and influence masking.
 */
export function editVertexWeights(mesh, {
  group,
  defaultWeight = 0,
  falloff = 'linear',
  invertFalloff = false,
  normalize = false,
  addThreshold,
  removeThreshold,
  mask,
  maskConstant = 1,
}) {
  const attributeKey = GROUP_PREFIX + group;
  const existingAttr = mesh.attributes.point[attributeKey];
  const existing = existingAttr?.size === 1 ? existingAttr.data : new Float32Array(mesh.vertexCount).fill(defaultWeight);
  const masks = maskArray(mesh, mask, maskConstant);
  const edited = new Float32Array(mesh.vertexCount);

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const baseWeight = existing[vertex];
    const candidate = baseWeight > 0 ? baseWeight : defaultWeight;
    let value = applyFalloff(candidate, falloff, invertFalloff);
    if (addThreshold !== undefined && baseWeight === 0 && value < addThreshold) value = 0;
    if (removeThreshold !== undefined && value <= removeThreshold) value = 0;
    edited[vertex] = value;
  }

  if (normalize) normalizeWeightsRange(edited);

  const output = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const factor = masks ? masks[vertex] : maskConstant;
    output[vertex] = clampUnit(existing[vertex] + (edited[vertex] - existing[vertex]) * factor);
  }
  return { mesh: withVertexGroup(mesh, group, output), result: { group } };
}

/**
 * Vertex Weight Mix: combines vertex group B into vertex group A with arithmetic/min/max modes and set filters.
 */
export function mixVertexWeights(mesh, {
  groupA,
  groupB,
  defaultA = 0,
  defaultB = 0,
  mode = 'replace',
  set = 'all',
  invertA = false,
  invertB = false,
  mask,
  maskConstant = 1,
}) {
  const attrA = mesh.attributes.point[GROUP_PREFIX + groupA];
  const attrB = mesh.attributes.point[GROUP_PREFIX + groupB];
  const rawA = attrA?.size === 1 ? attrA.data : new Float32Array(mesh.vertexCount);
  const rawB = attrB?.size === 1 ? attrB.data : new Float32Array(mesh.vertexCount);
  const masks = maskArray(mesh, mask, maskConstant);
  const output = new Float32Array(rawA);

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const inA = rawA[vertex] > 0;
    const inB = rawB[vertex] > 0;
    const active = set === 'all'
      || (set === 'a' && inA)
      || (set === 'b' && inB)
      || (set === 'or' && (inA || inB))
      || (set === 'and' && inA && inB);
    if (!active) continue;
    let first = inA ? rawA[vertex] : defaultA;
    let second = inB ? rawB[vertex] : defaultB;
    if (invertA) first = 1 - clampUnit(first);
    if (invertB) second = 1 - clampUnit(second);
    const mixed = clampUnit(mixModeValue(first, second, mode));
    const factor = masks ? masks[vertex] : maskConstant;
    output[vertex] = clampUnit(rawA[vertex] + (mixed - rawA[vertex]) * factor);
  }
  return { mesh: withVertexGroup(mesh, groupA, output), result: { group: groupA } };
}

function measureDistances(mesh, targetMesh, { mode, geometry, translation }) {
  const distances = new Float32Array(mesh.vertexCount);
  if (mode === 'object') {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      distances[vertex] = Math.hypot(
        mesh.positions[vertex * 3] - translation[0],
        mesh.positions[vertex * 3 + 1] - translation[1],
        mesh.positions[vertex * 3 + 2] - translation[2],
      );
    }
    return distances;
  }

  if (geometry === 'vertex') {
    const nearest = createVertexNearestIndex(targetMesh.positions);
    if (!nearest) return distances.fill(Infinity);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const origin = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      const hit = nearest(origin);
      if (!hit) {
        distances[vertex] = Infinity;
        continue;
      }
      const offset = hit.vertex * 3;
      distances[vertex] = Math.hypot(
        origin[0] - targetMesh.positions[offset],
        origin[1] - targetMesh.positions[offset + 1],
        origin[2] - targetMesh.positions[offset + 2],
      );
    }
    return distances;
  }

  if (geometry === 'edge') {
    const edgeDistance = createEdgeNearestDistance(targetMesh);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      distances[vertex] = edgeDistance([mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]]);
    }
    return distances;
  }

  const { triangleCorners } = triangulateMesh(targetMesh, faceNormals(targetMesh).normals);
  const indices = new Uint32Array(triangleCorners.length);
  for (let index = 0; index < indices.length; index++) indices[index] = targetMesh.cornerVertices[triangleCorners[index]];
  const index = createMeshQueryIndex({ positions: new Float32Array(targetMesh.positions), indices });
  try {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const origin = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      const result = index.nearest(origin);
      distances[vertex] = result.hit ? result.hit.distance : Infinity;
    }
  } finally {
    index.dispose();
  }
  return distances;
}

/**
 * Vertex Weight Proximity: sets a vertex group's weights by distance to an object origin or target mesh vertices/edges/faces.
 */
export function proximityVertexWeights(mesh, targetMesh, {
  group,
  mode = 'geometry',
  geometry = 'face',
  translation = [0, 0, 0],
  minDistance = 0,
  maxDistance = 1,
  falloff = 'linear',
  invertFalloff = false,
  normalize = false,
  mask,
  maskConstant = 1,
}) {
  const existingAttr = mesh.attributes.point[GROUP_PREFIX + group];
  const existing = existingAttr?.size === 1 ? existingAttr.data : new Float32Array(mesh.vertexCount);
  const masks = maskArray(mesh, mask, maskConstant);
  const distances = measureDistances(mesh, targetMesh, { mode, geometry, translation });
  const span = maxDistance - minDistance;
  const mapped = new Float32Array(mesh.vertexCount);

  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const distance = distances[vertex];
    const ratio = Number.isFinite(distance) ? clampUnit((distance - minDistance) / span) : 1;
    mapped[vertex] = applyFalloff(ratio, falloff, invertFalloff);
  }
  if (normalize) normalizeWeightsRange(mapped);

  const output = new Float32Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const factor = masks ? masks[vertex] : maskConstant;
    output[vertex] = clampUnit(existing[vertex] + (mapped[vertex] - existing[vertex]) * factor);
  }
  return { mesh: withVertexGroup(mesh, group, output), result: { group } };
}

function normalizeMaskOptions(edit, normalized, index, finiteNumber) {
  if (edit.mask !== undefined) normalized.mask = editGroupName(edit.mask, index, 'mask', 'mask');
  normalized.maskConstant = edit.maskConstant === undefined
    ? 1
    : finiteNumber(edit.maskConstant, index, 'maskConstant', { minimum: 0, maximum: 1 });
}

function normalizeVertexWeightEdit(edit, normalized, index, { finiteNumber }) {
  normalized.group = editGroupName(edit.group, index, 'group', 'weights');
  normalized.defaultWeight = edit.defaultWeight === undefined
    ? 0
    : finiteNumber(edit.defaultWeight, index, 'defaultWeight', { minimum: 0, maximum: 1 });
  normalized.falloff = editDefault(edit.falloff, 'linear');
  if (!WEIGHT_FALLOFF_TYPES.includes(normalized.falloff)) {
    throw editField(index, 'falloff', normalized.falloff, `one of ${WEIGHT_FALLOFF_TYPES.join(', ')}`);
  }
  normalized.invertFalloff = editBoolean(edit.invertFalloff, index, 'invertFalloff') ?? false;
  normalized.normalize = editBoolean(edit.normalize, index, 'normalize') ?? false;
  if (edit.addThreshold !== undefined) {
    normalized.addThreshold = finiteNumber(edit.addThreshold, index, 'addThreshold', { minimum: 0, maximum: 1 });
  }
  if (edit.removeThreshold !== undefined) {
    normalized.removeThreshold = finiteNumber(edit.removeThreshold, index, 'removeThreshold', { minimum: 0, maximum: 1 });
  }
  normalizeMaskOptions(edit, normalized, index, finiteNumber);
}

function normalizeVertexWeightMix(edit, normalized, index, { finiteNumber }) {
  normalized.groupA = editGroupName(edit.groupA, index, 'groupA', 'weightsA');
  normalized.groupB = editGroupName(edit.groupB, index, 'groupB', 'weightsB');
  normalized.defaultA = edit.defaultA === undefined
    ? 0
    : finiteNumber(edit.defaultA, index, 'defaultA', { minimum: 0, maximum: 1 });
  normalized.defaultB = edit.defaultB === undefined
    ? 0
    : finiteNumber(edit.defaultB, index, 'defaultB', { minimum: 0, maximum: 1 });
  normalized.mode = editDefault(edit.mode, 'replace');
  if (!WEIGHT_MIX_MODES.includes(normalized.mode)) {
    throw editField(index, 'mode', normalized.mode, `one of ${WEIGHT_MIX_MODES.join(', ')}`);
  }
  normalized.set = editDefault(edit.set, 'all');
  if (!WEIGHT_MIX_SETS.includes(normalized.set)) {
    throw editField(index, 'set', normalized.set, `one of ${WEIGHT_MIX_SETS.join(', ')}`);
  }
  normalized.invertA = editBoolean(edit.invertA, index, 'invertA') ?? false;
  normalized.invertB = editBoolean(edit.invertB, index, 'invertB') ?? false;
  normalizeMaskOptions(edit, normalized, index, finiteNumber);
}

function normalizeVertexWeightProximity(edit, normalized, index, { finiteNumber }) {
  normalized.group = editGroupName(edit.group, index, 'group', 'proximity');
  normalized.mode = editDefault(edit.mode, 'geometry');
  if (!WEIGHT_PROXIMITY_MODES.includes(normalized.mode)) {
    throw editField(index, 'mode', normalized.mode, `one of ${WEIGHT_PROXIMITY_MODES.join(', ')}`);
  }
  if (normalized.mode === 'geometry' || edit.target !== undefined) {
    normalized.target = editGeometrySource(edit.target, index, 'target');
  }
  normalizePlacement(edit, normalized, index, finiteNumber);
  normalized.geometry = editDefault(edit.geometry, 'face');
  if (!WEIGHT_PROXIMITY_GEOMETRIES.includes(normalized.geometry)) {
    throw editField(index, 'geometry', normalized.geometry, `one of ${WEIGHT_PROXIMITY_GEOMETRIES.join(', ')}`);
  }
  normalized.minDistance = edit.minDistance === undefined
    ? 0
    : finiteNumber(edit.minDistance, index, 'minDistance', { minimum: 0, maximum: 1e6 });
  normalized.maxDistance = edit.maxDistance === undefined
    ? 1
    : finiteNumber(edit.maxDistance, index, 'maxDistance', { minimum: 0, maximum: 1e6 });
  if (normalized.minDistance === normalized.maxDistance) {
    throw editField(index, 'maxDistance', normalized.maxDistance, 'a number different from minDistance, such as 1');
  }
  normalized.falloff = editDefault(edit.falloff, 'linear');
  if (!WEIGHT_FALLOFF_TYPES.includes(normalized.falloff)) {
    throw editField(index, 'falloff', normalized.falloff, `one of ${WEIGHT_FALLOFF_TYPES.join(', ')}`);
  }
  normalized.invertFalloff = editBoolean(edit.invertFalloff, index, 'invertFalloff') ?? false;
  normalized.normalize = editBoolean(edit.normalize, index, 'normalize') ?? false;
  normalizeMaskOptions(edit, normalized, index, finiteNumber);
}

registerModifierNormalizer('vertex_weight_edit', normalizeVertexWeightEdit);
registerModifierRunner('vertex_weight_edit', (mesh, edit) => editVertexWeights(mesh, edit));

registerModifierNormalizer('vertex_weight_mix', normalizeVertexWeightMix);
registerModifierRunner('vertex_weight_mix', (mesh, edit) => mixVertexWeights(mesh, edit));

registerModifierNormalizer('vertex_weight_proximity', normalizeVertexWeightProximity);
registerModifierRunner('vertex_weight_proximity', (mesh, edit, { resolveJoinMesh, resolveCutter, transformMesh }) => {
  if (edit.mode === 'object') {
    return proximityVertexWeights(mesh, null, edit);
  }
  const rawTarget = resolveGeometryReference(edit.target, 'vertex_weight_proximity', 'target', { resolveJoinMesh, resolveCutter });
  const targetMesh = transformMesh ? transformMesh(rawTarget, edit) : rawTarget;
  return proximityVertexWeights(mesh, targetMesh, edit);
});
