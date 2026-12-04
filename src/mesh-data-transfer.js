import { createMeshData, GROUP_PREFIX, vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { cornerNormals, faceNormals, vertexNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { createVertexNearestIndex } from './mesh-shrinkwrap.js';
import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import { editDefault, editField } from './mesh-edit-field.js';

// Transfers surface or vertex attributes (normals, UVs, vertex groups, vertex colors, and edge marks) from a source
// geometry onto the target mesh by closest surface point (BVH + barycentric interpolation) or closest vertex.

export const DATA_TRANSFER_MAPPINGS = Object.freeze(['nearest_surface', 'nearest_vertex']);
export const DATA_TRANSFER_LAYERS = Object.freeze(['normals', 'uv', 'vertex_group', 'color', 'edge_marks']);
export const DATA_TRANSFER_MIX_MODES = Object.freeze(['replace', 'mix', 'add', 'multiply']);

const EDGE_MARK_ATTRIBUTES = Object.freeze(['sharp', 'seam', 'crease', 'bevel_weight']);
const GROUP_NAME_PATTERN = /^[A-Za-z0-9._-]{1,48}$/;

function clampUnit(value) {
  return Math.max(0, Math.min(1, value));
}

function mixComponent(destination, source, factor, mixMode) {
  if (mixMode === 'add') return destination + source * factor;
  if (mixMode === 'multiply') return destination * (1 - factor) + destination * source * factor;
  return destination + (source - destination) * factor;
}

function normalizedDirection(vector, fallback = [0, 0, 1]) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length > 1e-9 ? [vector[0] / length, vector[1] / length, vector[2] / length] : fallback;
}

function editVector3(value, index, field, finiteNumber, defaultValue) {
  if (value === undefined) return defaultValue;
  if (!Array.isArray(value) || value.length !== 3) {
    throw editField(index, field, value, 'an array of three numbers, such as [0, 0, 0]');
  }
  return value.map(component => finiteNumber(component, index, field));
}

function normalizeSourcePlacement(edit, normalized, index, finiteNumber) {
  normalized.translation = editVector3(edit.translation, index, 'translation', finiteNumber, [0, 0, 0]);
  normalized.scale = editVector3(edit.scale, index, 'scale', finiteNumber, [1, 1, 1]);
  if (normalized.scale.some(component => component <= 0)) {
    throw editField(index, 'scale', normalized.scale, 'three numbers above 0, such as [1, 1, 1]');
  }
  if (edit.rotation === undefined) {
    normalized.rotation = [0, 0, 0, 1];
    return;
  }
  if (!Array.isArray(edit.rotation) || edit.rotation.length !== 4) {
    throw editField(index, 'rotation', edit.rotation, 'an XYZW quaternion of four numbers, such as [0, 0, 0, 1]');
  }
  const rotation = edit.rotation.map(component => finiteNumber(component, index, 'rotation'));
  const length = Math.hypot(...rotation);
  if (length === 0) throw editField(index, 'rotation', rotation, 'a nonzero XYZW quaternion, such as [0, 0, 0, 1]');
  normalized.rotation = rotation.map(component => component / length);
}

function cornerNormalsArray(mesh) {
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

function averageCornerAttributeByVertex(mesh, data, size) {
  const sums = new Float64Array(mesh.vertexCount * size);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    counts[vertex]++;
    for (let component = 0; component < size; component++) {
      sums[vertex * size + component] += data[corner * size + component];
    }
  }
  const result = new Float32Array(mesh.vertexCount * size);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const count = counts[vertex];
    if (count === 0) continue;
    for (let component = 0; component < size; component++) {
      result[vertex * size + component] = sums[vertex * size + component] / count;
    }
  }
  return result;
}

function sampleFromCorners(data, size, sample) {
  const out = new Float64Array(size);
  if (sample.type === 'vertex') {
    for (let component = 0; component < size; component++) {
      out[component] = data[sample.vertex * size + component];
    }
    return out;
  }
  for (let tap = 0; tap < 3; tap++) {
    const weight = sample.barycentric[tap];
    const cornerOffset = sample.sourceCorners[tap] * size;
    for (let component = 0; component < size; component++) {
      out[component] += data[cornerOffset + component] * weight;
    }
  }
  return out;
}

function sampleFromPoints(data, size, sample) {
  const out = new Float64Array(size);
  if (sample.type === 'vertex') {
    for (let component = 0; component < size; component++) {
      out[component] = data[sample.vertex * size + component];
    }
    return out;
  }
  for (let tap = 0; tap < 3; tap++) {
    const weight = sample.barycentric[tap];
    const vertexOffset = sample.sourceVertices[tap] * size;
    for (let component = 0; component < size; component++) {
      out[component] += data[vertexOffset + component] * weight;
    }
  }
  return out;
}

function buildVertexSamples(mesh, sourceMesh, mapping, maxDistance) {
  const samples = new Array(mesh.vertexCount);
  if (mapping === 'nearest_vertex') {
    const nearest = createVertexNearestIndex(sourceMesh.positions);
    if (!nearest) return samples.fill(null);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const origin = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      const hit = nearest(origin, maxDistance);
      samples[vertex] = hit ? { type: 'vertex', vertex: hit.vertex } : null;
    }
    return samples;
  }
  const { triangleCorners } = triangulateMesh(sourceMesh, faceNormals(sourceMesh).normals);
  const indices = new Uint32Array(triangleCorners.length);
  for (let index = 0; index < indices.length; index++) indices[index] = sourceMesh.cornerVertices[triangleCorners[index]];
  const index = createMeshQueryIndex({ positions: new Float32Array(sourceMesh.positions), indices });
  try {
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const origin = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      const result = index.nearest(origin, { maxDistance });
      if (!result.hit) {
        samples[vertex] = null;
        continue;
      }
      const tri = result.hit.triangle;
      const sourceCorners = [triangleCorners[tri * 3], triangleCorners[tri * 3 + 1], triangleCorners[tri * 3 + 2]];
      const sourceVertices = sourceCorners.map(corner => sourceMesh.cornerVertices[corner]);
      samples[vertex] = { type: 'surface', barycentric: result.hit.barycentric, sourceCorners, sourceVertices };
    }
  } finally {
    index.dispose();
  }
  return samples;
}

function edgeMidpoints(mesh) {
  const midpoints = new Float32Array(mesh.edgeCount * 3);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2] * 3;
    const second = mesh.edgeVertices[edge * 2 + 1] * 3;
    for (let axis = 0; axis < 3; axis++) {
      midpoints[edge * 3 + axis] = (mesh.positions[first + axis] + mesh.positions[second + axis]) * 0.5;
    }
  }
  return midpoints;
}

function transferEdgeMarks(mesh, sourceMesh, { mixMode, mixFactor, maxDistance, maskWeights }) {
  const presentNames = EDGE_MARK_ATTRIBUTES.filter(name => Object.hasOwn(sourceMesh.attributes.edge, name));
  if (presentNames.length === 0 || sourceMesh.edgeCount === 0 || mesh.edgeCount === 0) return {};
  const sourceQuery = createVertexNearestIndex(edgeMidpoints(sourceMesh));
  const destMidpoints = edgeMidpoints(mesh);
  const nearestEdges = new Int32Array(mesh.edgeCount).fill(-1);
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const match = sourceQuery([destMidpoints[edge * 3], destMidpoints[edge * 3 + 1], destMidpoints[edge * 3 + 2]], maxDistance);
    if (match) nearestEdges[edge] = match.vertex;
  }
  const edgeAttributes = {};
  for (const name of presentNames) {
    const sourceAttr = sourceMesh.attributes.edge[name];
    const existingAttr = mesh.attributes.edge[name];
    const size = sourceAttr.size;
    const ArrayType = existingAttr ? existingAttr.data.constructor : sourceAttr.data.constructor;
    const data = new ArrayType(mesh.edgeCount * size);
    if (existingAttr) data.set(existingAttr.data);
    const isBinary = data instanceof Uint8Array || data instanceof Uint16Array || data instanceof Uint32Array || data instanceof Int32Array;
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const sourceEdge = nearestEdges[edge];
      if (sourceEdge < 0) continue;
      const firstVertex = mesh.edgeVertices[edge * 2];
      const secondVertex = mesh.edgeVertices[edge * 2 + 1];
      const mask = maskWeights ? 0.5 * (maskWeights[firstVertex] + maskWeights[secondVertex]) : 1;
      const factor = mixFactor * mask;
      if (!(factor > 0)) continue;
      for (let component = 0; component < size; component++) {
        const destVal = data[edge * size + component];
        const srcVal = sourceAttr.data[sourceEdge * size + component];
        if (isBinary) {
          if (factor <= 0.5) continue;
          if (mixMode === 'add') data[edge * size + component] = destVal || srcVal ? 1 : 0;
          else if (mixMode === 'multiply') data[edge * size + component] = destVal && srcVal ? 1 : 0;
          else data[edge * size + component] = srcVal;
        } else {
          data[edge * size + component] = mixComponent(destVal, srcVal, factor, mixMode);
        }
      }
    }
    edgeAttributes[name] = { data, size };
  }
  return edgeAttributes;
}

/**
 * Transfer attributes (`normals`, `uv`, `vertex_group`, `color`, `edge_marks`) from `sourceMesh` onto `mesh`.
 */
export function transferMeshData(mesh, sourceMesh, {
  mapping = 'nearest_surface',
  layers,
  mixMode = 'replace',
  mixFactor = 1,
  group,
  maxDistance,
}) {
  const maskWeights = group === undefined ? null : vertexGroupWeights(mesh, group);
  if (layers.includes('uv') && sourceMesh.attributes.corner.uv?.size !== 2) {
    throw new RangeError('data_transfer source mesh has no corner uv attribute.');
  }
  if (layers.includes('color') && sourceMesh.attributes.corner.color?.size !== 3) {
    throw new RangeError('data_transfer source mesh has no corner color attribute.');
  }
  const sourceGroupNames = vertexGroupNames(sourceMesh);
  if (layers.includes('vertex_group') && sourceGroupNames.length === 0) {
    throw new RangeError('data_transfer source mesh has no vertex groups to transfer.');
  }

  const needsVertexSamples = layers.some(layer => layer !== 'edge_marks');
  const samples = needsVertexSamples ? buildVertexSamples(mesh, sourceMesh, mapping, maxDistance) : null;
  const pointAttributes = { ...mesh.attributes.point };
  const cornerAttributes = { ...mesh.attributes.corner };
  let edgeAttributes = { ...mesh.attributes.edge };

  if (layers.includes('normals')) {
    const destBaseline = cornerNormalsArray(mesh);
    const sourceData = mapping === 'nearest_vertex' ? vertexNormals(sourceMesh) : cornerNormalsArray(sourceMesh);
    const output = new Float32Array(mesh.cornerCount * 3);
    output.set(destBaseline);
    for (let corner = 0; corner < mesh.cornerCount; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const sample = samples[vertex];
      if (!sample) continue;
      const factor = mixFactor * (maskWeights ? maskWeights[vertex] : 1);
      if (!(factor > 0)) continue;
      const sampled = normalizedDirection(sampleFromCorners(sourceData, 3, sample));
      const mixed = [
        mixComponent(destBaseline[corner * 3], sampled[0], factor, mixMode),
        mixComponent(destBaseline[corner * 3 + 1], sampled[1], factor, mixMode),
        mixComponent(destBaseline[corner * 3 + 2], sampled[2], factor, mixMode),
      ];
      const unit = normalizedDirection(mixed, [destBaseline[corner * 3], destBaseline[corner * 3 + 1], destBaseline[corner * 3 + 2]]);
      output[corner * 3] = unit[0];
      output[corner * 3 + 1] = unit[1];
      output[corner * 3 + 2] = unit[2];
    }
    cornerAttributes.normal = { data: output, size: 3 };
  }

  if (layers.includes('uv')) {
    const destBaseline = mesh.attributes.corner.uv?.size === 2 ? mesh.attributes.corner.uv.data : new Float32Array(mesh.cornerCount * 2);
    const sourceRaw = sourceMesh.attributes.corner.uv.data;
    const sourceData = mapping === 'nearest_vertex' ? averageCornerAttributeByVertex(sourceMesh, sourceRaw, 2) : sourceRaw;
    const output = new Float32Array(destBaseline);
    for (let corner = 0; corner < mesh.cornerCount; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const sample = samples[vertex];
      if (!sample) continue;
      const factor = mixFactor * (maskWeights ? maskWeights[vertex] : 1);
      if (!(factor > 0)) continue;
      const sampled = sampleFromCorners(sourceData, 2, sample);
      output[corner * 2] = mixComponent(destBaseline[corner * 2], sampled[0], factor, mixMode);
      output[corner * 2 + 1] = mixComponent(destBaseline[corner * 2 + 1], sampled[1], factor, mixMode);
    }
    cornerAttributes.uv = { data: output, size: 2 };
  }

  if (layers.includes('color')) {
    const destBaseline = mesh.attributes.corner.color?.size === 3
      ? mesh.attributes.corner.color.data
      : new Float32Array(mesh.cornerCount * 3).fill(1);
    const sourceRaw = sourceMesh.attributes.corner.color.data;
    const sourceData = mapping === 'nearest_vertex' ? averageCornerAttributeByVertex(sourceMesh, sourceRaw, 3) : sourceRaw;
    const output = new Float32Array(destBaseline);
    for (let corner = 0; corner < mesh.cornerCount; corner++) {
      const vertex = mesh.cornerVertices[corner];
      const sample = samples[vertex];
      if (!sample) continue;
      const factor = mixFactor * (maskWeights ? maskWeights[vertex] : 1);
      if (!(factor > 0)) continue;
      const sampled = sampleFromCorners(sourceData, 3, sample);
      for (let channel = 0; channel < 3; channel++) {
        output[corner * 3 + channel] = clampUnit(mixComponent(destBaseline[corner * 3 + channel], sampled[channel], factor, mixMode));
      }
    }
    cornerAttributes.color = { data: output, size: 3 };
  }

  if (layers.includes('vertex_group')) {
    for (const groupName of sourceGroupNames) {
      const attrName = GROUP_PREFIX + groupName;
      const sourceWeights = vertexGroupWeights(sourceMesh, groupName);
      const destBaseline = mesh.attributes.point[attrName]?.size === 1
        ? mesh.attributes.point[attrName].data
        : new Float32Array(mesh.vertexCount);
      const output = new Float32Array(destBaseline);
      for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
        const sample = samples[vertex];
        if (!sample) continue;
        const factor = mixFactor * (maskWeights ? maskWeights[vertex] : 1);
        if (!(factor > 0)) continue;
        const sampled = sampleFromPoints(sourceWeights, 1, sample);
        output[vertex] = clampUnit(mixComponent(destBaseline[vertex], sampled[0], factor, mixMode));
      }
      pointAttributes[attrName] = { data: output, size: 1 };
    }
  }

  if (layers.includes('edge_marks')) {
    edgeAttributes = {
      ...edgeAttributes,
      ...transferEdgeMarks(mesh, sourceMesh, { mixMode, mixFactor, maxDistance, maskWeights }),
    };
  }

  const transferredMesh = createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: {
      point: pointAttributes,
      edge: edgeAttributes,
      face: mesh.attributes.face,
      corner: cornerAttributes,
    },
  });
  return { mesh: transferredMesh, result: { layers: [...layers] } };
}

function normalizeDataTransferEdit(edit, normalized, index, { finiteNumber }) {
  const isRecord = edit.source && typeof edit.source === 'object' && !Array.isArray(edit.source);
  const namesGeometry = isRecord && Object.hasOwn(edit.source, 'geometry');
  if (
    !isRecord
    || (namesGeometry && (typeof edit.source.geometry !== 'string' || edit.source.geometry.length === 0 || Object.hasOwn(edit.source, 'type')))
    || (!namesGeometry && typeof edit.source.type !== 'string')
  ) {
    throw editField(index, 'source', edit.source, 'a primitive record such as { "type": "sphere" } or a recipe geometry such as { "geometry": "source_mesh" }');
  }
  normalized.source = edit.source;
  normalizeSourcePlacement(edit, normalized, index, finiteNumber);
  normalized.mapping = editDefault(edit.mapping, 'nearest_surface');
  if (!DATA_TRANSFER_MAPPINGS.includes(normalized.mapping)) {
    throw editField(index, 'mapping', normalized.mapping, `one of ${DATA_TRANSFER_MAPPINGS.join(', ')}`);
  }
  if (!Array.isArray(edit.layers) || edit.layers.length === 0) {
    throw editField(index, 'layers', edit.layers, `a non-empty array of layers from ${DATA_TRANSFER_LAYERS.join(', ')}`);
  }
  const seen = new Set();
  for (const layer of edit.layers) {
    if (!DATA_TRANSFER_LAYERS.includes(layer) || seen.has(layer)) {
      throw editField(index, 'layers', layer, `unique layers from ${DATA_TRANSFER_LAYERS.join(', ')}`);
    }
    seen.add(layer);
  }
  normalized.layers = [...edit.layers];
  normalized.mixMode = editDefault(edit.mixMode, 'replace');
  if (!DATA_TRANSFER_MIX_MODES.includes(normalized.mixMode)) {
    throw editField(index, 'mixMode', normalized.mixMode, `one of ${DATA_TRANSFER_MIX_MODES.join(', ')}`);
  }
  normalized.mixFactor = edit.mixFactor === undefined ? 1 : finiteNumber(edit.mixFactor, index, 'mixFactor', { minimum: 0, maximum: 1 });
  if (edit.maxDistance !== undefined) {
    normalized.maxDistance = finiteNumber(edit.maxDistance, index, 'maxDistance', { minimum: 0 });
  }
  if (edit.group !== undefined) {
    if (typeof edit.group !== 'string' || !GROUP_NAME_PATTERN.test(edit.group)) {
      throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
    }
    normalized.group = edit.group;
  }
}

export function resolveGeometryReference(spec, operationName, fieldName, { resolveJoinMesh, resolveCutter }) {
  if (Object.hasOwn(spec, 'geometry') && resolveJoinMesh) {
    return resolveJoinMesh(spec.geometry);
  }
  if (resolveCutter) {
    return resolveCutter(spec);
  }
  throw new TypeError(`${operationName} needs a ${fieldName} resolver; recipe meshes provide one.`);
}

registerModifierNormalizer('data_transfer', normalizeDataTransferEdit);
registerModifierRunner('data_transfer', (mesh, edit, { resolveJoinMesh, resolveCutter, transformMesh }) => {
  const rawSource = resolveGeometryReference(edit.source, 'data_transfer', 'source', { resolveJoinMesh, resolveCutter });
  const sourceMesh = transformMesh ? transformMesh(rawSource, edit) : rawSource;
  return transferMeshData(mesh, sourceMesh, edit);
});
