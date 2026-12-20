// In-place GPU buffer updates for live geometries (cloth, particles, wave sheets) on WebGPU (#4364).
// Mirrors src/update-part-vertices.js so rigid parts without LODs rewrite their existing GPU buffers directly.
import { isLiveGeometry, isReindexedGeometry, markLiveGeometry } from './live-geometry.js';
import { forgetGeometryBoundingSphere, geometryBoundingSphere } from './render-culling.js';
import { ensureFloat32Buffer, ensureUint32Indices } from './glaze-webgpu-resources.js';
import { skyVisibilityOf } from './glaze-webgpu-sky-visibility.js';
import { packTangentCodes } from './glaze-webgpu-tangents.js';
import { packVertexColorData } from './glaze-webgpu-vertex-colors.js';

function checkLiveVertices(name, values, expectedLength, label) {
  if (!(values instanceof Float32Array) || values.length !== expectedLength) {
    throw new TypeError(`updatePartVertices ${name} must be a Float32Array of ${expectedLength} numbers (3 per vertex, the vertex count of ${label}).`);
  }
  for (let index = 0; index < values.length; index++) {
    if (!Number.isFinite(values[index])) throw new RangeError(`updatePartVertices ${name}[${index}] is ${values[index]}; pass finite numbers.`);
  }
}

/**
 * Re-uploads any GPU vertex/index buffers of a batch whose geometry is marked live (`markLiveGeometry`).
 * Returns true when buffers were written, so the caller can invalidate shadows and skip stale culling.
 */
export function uploadLiveGeometry(renderer, batch) {
  const geometry = batch.parts[0]?.geometry;
  if (!geometry || !isLiveGeometry(geometry)) return false;
  const { queue } = renderer.device;
  const count = Math.floor(geometry.positions.length / 3);
  queue.writeBuffer(batch.positionBuffer, 0, ensureFloat32Buffer(geometry.positions, count, 3));
  queue.writeBuffer(batch.normalBuffer, 0, ensureFloat32Buffer(geometry.normals, count, 3));
  if (isReindexedGeometry(geometry) || batch.water?.surface) {
    queue.writeBuffer(batch.indexBuffer, 0, ensureUint32Indices(geometry));
  }
  if (batch.skyVisibilityBuffer) {
    queue.writeBuffer(batch.skyVisibilityBuffer, 0, skyVisibilityOf(geometry, count));
  }
  if (batch.hasTangents && batch.tangentBuffer && geometry.tangents) {
    queue.writeBuffer(batch.tangentBuffer, 0, packTangentCodes(geometry));
  }
  if (batch.hasVertexColors && batch.colorBuffer) {
    queue.writeBuffer(batch.colorBuffer, 0, packVertexColorData(geometry));
  }
  forgetGeometryBoundingSphere(geometry);
  batch.bounds = geometryBoundingSphere(geometry);
  batch.sortCenter = batch.bounds.center;
  if (renderer.shadowCascades && isReindexedGeometry(geometry)) renderer.shadowCascades.forgetFits();
  return true;
}

/**
 * WebGPU counterpart to updatePartVertices (src/update-part-vertices.js): validates and writes new vertex
 * positions, normals, sky visibility and triangle indices directly into the batch's existing GPU buffers.
 */
export function updateWebGpuPartVertices(renderer, part, positions, normals, { skyVisibility, indices } = {}) {
  const batch = renderer.batches?.find(candidate => candidate.parts.includes(part));
  if (!batch) throw new Error(`Unknown part identity: ${part?.name}`);
  const geometry = batch.geometry;
  if (part.geometry !== geometry) throw new Error(`Geometry changes require replaceParts: ${part.name}`);
  if (batch.deformed || part.skin || part.morph || part.crowd || part.lods?.length) {
    throw new Error(`updatePartVertices takes rigid parts without level-of-detail sets: ${part.name}`);
  }
  checkLiveVertices('positions', positions, geometry.positions.length, part.name);
  if (normals !== undefined) checkLiveVertices('normals', normals, geometry.normals.length, part.name);
  if (skyVisibility) {
    if (!geometry.skyVisibility || geometry.surfaceMasks || !batch.skyVisibilityBuffer) {
      throw new Error(`updatePartVertices skyVisibility needs a geometry with sky visibility and no surface masks: ${part.name}`);
    }
    if (!(skyVisibility instanceof Float32Array) || skyVisibility.length !== geometry.skyVisibility.length) {
      throw new TypeError(`updatePartVertices skyVisibility must be a Float32Array of ${geometry.skyVisibility.length} numbers (1 per vertex of ${part.name}).`);
    }
  }
  if (indices && (indices.constructor !== geometry.indices.constructor || indices.length !== geometry.indices.length)) {
    throw new TypeError(`updatePartVertices indices must be a ${geometry.indices.constructor.name} of ${geometry.indices.length} numbers (the triangle count of ${part.name}).`);
  }
  const { queue } = renderer.device;
  const count = Math.floor(geometry.positions.length / 3);
  if (positions !== geometry.positions) geometry.positions.set(positions);
  queue.writeBuffer(batch.positionBuffer, 0, ensureFloat32Buffer(geometry.positions, count, 3));
  if (normals !== undefined) {
    if (normals !== geometry.normals) geometry.normals.set(normals);
    queue.writeBuffer(batch.normalBuffer, 0, ensureFloat32Buffer(geometry.normals, count, 3));
    if (batch.hasTangents && batch.tangentBuffer && geometry.tangents) {
      queue.writeBuffer(batch.tangentBuffer, 0, packTangentCodes(geometry));
    }
  }
  if (skyVisibility) {
    if (skyVisibility !== geometry.skyVisibility) geometry.skyVisibility.set(skyVisibility);
    queue.writeBuffer(batch.skyVisibilityBuffer, 0, skyVisibilityOf(geometry, count));
  }
  if (indices) {
    if (indices !== geometry.indices) geometry.indices.set(indices);
    queue.writeBuffer(batch.indexBuffer, 0, ensureUint32Indices(geometry));
  }
  markLiveGeometry(geometry, { reindexed: Boolean(indices) });
  forgetGeometryBoundingSphere(geometry);
  batch.bounds = geometryBoundingSphere(geometry);
  batch.sortCenter = batch.bounds.center;
  batch.liveGeometry = true;
  if (renderer.shadowCascades && indices) renderer.shadowCascades.forgetFits();
  renderer.shadowsDirty = true;
  renderer.cachedShadowKey = null;
  return part;
}
