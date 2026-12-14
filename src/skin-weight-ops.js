import { createSurfaceSampler, createLookup, blendInfluences } from './mesh-import.js';

// Operations on the skin weights of render geometry: `skinIndices` and `skinWeights`, four joints per vertex. Both return a
// new geometry and never change their input. Same input gives the same bytes. A vertex an operation does not need to change
// keeps its slots as they were.

const SLOTS = 4;
const DEFAULT_MAX_VERTICES = 250_000;
const HARD_MAX_VERTICES = 1_000_000;
const EXACT_WEIGHT = 1 - 1e-6;

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function requireSkinned(tool, geometry, role) {
  if (!geometry?.positions || geometry.positions.length === 0 || geometry.positions.length % 3 !== 0) {
    throw fail(tool, `${role} needs geometry with positions (three values per vertex).`);
  }
  const vertexCount = geometry.positions.length / 3;
  if (geometry.skinIndices?.length !== vertexCount * SLOTS || geometry.skinWeights?.length !== vertexCount * SLOTS) {
    throw fail(tool, `${role} needs skinIndices and skinWeights with ${SLOTS} values per vertex (${vertexCount * SLOTS} each). Bind or import the mesh to a skeleton first.`);
  }
  return vertexCount;
}

function readLimit(tool, value) {
  const limit = value ?? SLOTS;
  if (!Number.isInteger(limit) || limit < 1 || limit > SLOTS) {
    throw fail(tool, `maxInfluences must be a whole number from 1 to ${SLOTS} (geometry stores ${SLOTS} joints per vertex); got ${JSON.stringify(value)}.`);
  }
  return limit;
}

function joinInfluences(indices, weights, vertex) {
  const totals = new Map();
  for (let slot = 0; slot < SLOTS; slot++) {
    const weight = weights[vertex * SLOTS + slot];
    if (!(weight > 0)) continue;
    const joint = indices[vertex * SLOTS + slot];
    totals.set(joint, (totals.get(joint) ?? 0) + weight);
  }
  // The heaviest first; equal weights fall to the lower joint index, so the same input always keeps the same joints.
  return [...totals].sort((first, second) => second[1] - first[1] || first[0] - second[0]);
}

/**
 * At most `maxInfluences` (1 to 4, default 4) joints per vertex: the heaviest are kept, equal weights go to the lower joint
 * index, and the kept weights are scaled to sum to 1. A vertex that already has that few joints is left as it is. Returns
 * { geometry, summary: { limitedVertices } }.
 */
export function limitSkinInfluences(geometry, options = {}) {
  const tool = 'limitSkinInfluences';
  const vertexCount = requireSkinned(tool, geometry, 'geometry');
  const limit = readLimit(tool, options.maxInfluences);
  const skinIndices = Uint16Array.from(geometry.skinIndices);
  const skinWeights = Float32Array.from(geometry.skinWeights);
  let limitedVertices = 0;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    let used = 0;
    for (let slot = 0; slot < SLOTS; slot++) if (skinWeights[vertex * SLOTS + slot] > 0) used++;
    if (used === 0) throw fail(tool, `vertex ${vertex} has no weight on any joint. Give it a weight, or remove the skin from this mesh.`);
    if (used <= limit) continue;
    const kept = joinInfluences(geometry.skinIndices, geometry.skinWeights, vertex).slice(0, limit);
    const total = kept.reduce((sum, [, weight]) => sum + weight, 0);
    for (let slot = 0; slot < SLOTS; slot++) {
      const [joint, weight] = kept[slot] ?? [0, 0];
      skinIndices[vertex * SLOTS + slot] = joint;
      skinWeights[vertex * SLOTS + slot] = weight / total;
    }
    limitedVertices++;
  }
  return { geometry: Object.freeze({ ...geometry, skinIndices, skinWeights }), summary: { limitedVertices } };
}

function readJointNames(tool, name, names, geometry) {
  if (!Array.isArray(names) || names.length === 0 || names.some(entry => typeof entry !== 'string' || entry === '')) {
    throw fail(tool, `${name} must list the joint names in joint order, such as ["hips", "spine"].`);
  }
  for (const joint of geometry.skinIndices) {
    if (joint >= names.length) throw fail(tool, `${name} has ${names.length} names but the skin uses joint index ${joint}. List every joint of the skin.`);
  }
  return names;
}

/** For each source joint a vertex really uses, the target joint of the same name. A used joint the target lacks throws. */
function mapJoints(tool, source, sourceJoints, targetJoints) {
  const targetByName = new Map();
  targetJoints.forEach((name, index) => {
    if (!targetByName.has(name)) targetByName.set(name, index);
  });
  const mapping = new Int32Array(sourceJoints.length).fill(-1);
  for (let slot = 0; slot < source.skinIndices.length; slot++) {
    const joint = source.skinIndices[slot];
    if (!(source.skinWeights[slot] > 0) || mapping[joint] >= 0) continue;
    const target = targetByName.get(sourceJoints[joint]);
    if (target === undefined) {
      throw fail(tool, `the target armature has no joint named ${JSON.stringify(sourceJoints[joint])}, which the source mesh is weighted to. Add that bone to the target armature, or pass a targetJoints list that has it.`);
    }
    mapping[joint] = target;
  }
  return mapping;
}

function readVertexLimit(tool, value) {
  const limit = value ?? DEFAULT_MAX_VERTICES;
  if (!Number.isInteger(limit) || limit < 1 || limit > HARD_MAX_VERTICES) {
    throw fail(tool, `maxVertices must be a whole number from 1 to ${HARD_MAX_VERTICES}; got ${JSON.stringify(value)}.`);
  }
  return limit;
}

function remapSource(source, mapping) {
  const indices = new Uint16Array(source.skinIndices.length);
  for (let slot = 0; slot < indices.length; slot++) {
    indices[slot] = source.skinWeights[slot] > 0 ? mapping[source.skinIndices[slot]] : 0;
  }
  return indices;
}

function strongestCorner(weights) {
  let best = 0;
  for (let corner = 1; corner < 3; corner++) if (weights[corner] > weights[best]) best = corner;
  return best;
}

function copyVertex(sourceIndices, sourceWeights, from, targetIndices, targetWeights, to) {
  for (let slot = 0; slot < SLOTS; slot++) {
    targetIndices[to * SLOTS + slot] = sourceIndices[from * SLOTS + slot];
    targetWeights[to * SLOTS + slot] = sourceWeights[from * SLOTS + slot];
  }
}

function normalizeVertex(weights, vertex) {
  let total = 0;
  for (let slot = 0; slot < SLOTS; slot++) total += weights[vertex * SLOTS + slot];
  if (!(total > 0)) return false;
  for (let slot = 0; slot < SLOTS; slot++) weights[vertex * SLOTS + slot] /= total;
  return true;
}

/**
 * Copies the skin weights of `source` onto `target`, which must lie in the same space (move one onto the other first).
 * `sourceJoints` and `targetJoints` list the joint names in joint order; a joint is matched by name, so the two skeletons
 * may order their bones differently. `mode` is `surface` (default: blend the three corners of the nearest source triangle,
 * keep the four heaviest joints) or `vertex` (copy the nearest corner of that triangle as it is). A vertex that lies on a
 * source vertex copies it exactly in both modes. Source needs `indices` (triangles). Returns
 * { geometry, summary: { vertices, farthest } } where farthest is the longest reach to the source surface.
 */
export function transferSkinWeights(source, target, options = {}) {
  const tool = 'transferSkinWeights';
  const sourceCount = requireSkinned(tool, source, 'source');
  if (!target?.positions || target.positions.length === 0 || target.positions.length % 3 !== 0) {
    throw fail(tool, 'target needs geometry with positions (three values per vertex).');
  }
  if (!source.indices || source.indices.length === 0 || source.indices.length % 3 !== 0) {
    throw fail(tool, 'source needs indices (three per triangle) to find the nearest surface point.');
  }
  const mode = options.mode ?? 'surface';
  if (mode !== 'surface' && mode !== 'vertex') throw fail(tool, `mode must be "surface" or "vertex"; got ${JSON.stringify(options.mode)}.`);
  const limit = readVertexLimit(tool, options.maxVertices);
  const targetCount = target.positions.length / 3;
  if (sourceCount > limit || targetCount > limit) {
    throw fail(tool, `source has ${sourceCount} and target ${targetCount} vertices, over maxVertices ${limit}. Pass a larger maxVertices (at most ${HARD_MAX_VERTICES}) or decimate a mesh.`);
  }
  const sourceJoints = readJointNames(tool, 'sourceJoints', options.sourceJoints, source);
  const targetJoints = readJointNames(tool, 'targetJoints', options.targetJoints, { skinIndices: [] });
  const mapping = mapJoints(tool, source, sourceJoints, targetJoints);
  const mappedIndices = remapSource(source, mapping);
  const sampler = createSurfaceSampler(source);
  const lookup = createLookup();
  const skinIndices = new Uint16Array(targetCount * SLOTS);
  const skinWeights = new Float32Array(targetCount * SLOTS);
  const corners = [0, 0, 0];
  let farthest = 0;
  for (let vertex = 0; vertex < targetCount; vertex++) {
    sampler.nearest(target.positions[vertex * 3], target.positions[vertex * 3 + 1], target.positions[vertex * 3 + 2], lookup);
    farthest = Math.max(farthest, lookup.distance);
    for (let corner = 0; corner < 3; corner++) corners[corner] = sampler.triangleVertex(lookup.triangle, corner);
    const strongest = strongestCorner(lookup.weights);
    if (mode === 'vertex' || lookup.weights[strongest] >= EXACT_WEIGHT) {
      copyVertex(mappedIndices, source.skinWeights, corners[strongest], skinIndices, skinWeights, vertex);
      continue;
    }
    blendInfluences(mappedIndices, source.skinWeights, corners, lookup.weights, skinIndices, skinWeights, vertex);
    const weighted = normalizeVertex(skinWeights, vertex);
    if (!weighted) throw fail(tool, `target vertex ${vertex} lands on a source triangle with no weight on any joint. Weight that part of the source first.`);
  }
  return { geometry: Object.freeze({ ...target, skinIndices, skinWeights }), summary: { vertices: targetCount, farthest } };
}
