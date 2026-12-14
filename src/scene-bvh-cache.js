import { localBounds, orientedSize } from './oriented-size.js';
import { createMeshQueryIndex, withoutDegenerateTriangles } from './mesh-query.js';
import { buildTriangleBvh } from './triangle-bvh.js';
import { createTracer } from './ray-query.js';

// Revision-keyed shared BVH and spatial query cache over pure-CPU math and BVH kernels.
// Keeps zero DOM/WebGL imports so Node tooling and packages/linter share one single source of truth with src/.

export const DEFAULT_MAX_WORLD_TRIANGLES = 400_000;
export const DEFAULT_MAX_PART_TRIANGLES = 200_000;
const RAY_STEP_EPSILON = 1e-4;

function validatePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

function validateRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new RangeError(`SceneBvhCache revision must be a non-negative safe integer, got ${String(revision)}.`);
  }
  return revision;
}

function partKeyOf(part, index) {
  if (part.materialSlot !== undefined) {
    return `${part.name}#slot-${part.materialSlot}`;
  }
  return part.name ?? `part-${index}`;
}

function transformPositionsToWorld(source, matrix) {
  const vertexCount = source.length / 3;
  const worldPositions = new Float64Array(source.length);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * 3;
    const x = source[offset];
    const y = source[offset + 1];
    const z = source[offset + 2];
    for (let axis = 0; axis < 3; axis++) {
      const value = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
      worldPositions[offset + axis] = value;
      if (value < min[axis]) {
        min[axis] = value;
      }
      if (value > max[axis]) {
        max[axis] = value;
      }
    }
  }
  return { positions: worldPositions, bounds: { min, max } };
}

function buildCombinedWorld(parts, maxWorldTriangles) {
  const drawable = parts.filter(part => part?.geometry?.positions?.length > 0 && part.geometry.indices?.length > 0 && part.matrix);
  let vertexTotal = 0;
  let indexTotal = 0;
  for (const part of drawable) {
    vertexTotal += part.geometry.positions.length / 3;
    indexTotal += part.geometry.indices.length;
  }
  const triangleCount = indexTotal / 3;
  if (triangleCount === 0 || triangleCount > maxWorldTriangles) {
    return null;
  }
  const positions = new Float64Array(vertexTotal * 3);
  const indices = new Uint32Array(indexTotal);
  const triangleOwner = new Uint32Array(triangleCount);
  const partNames = [];
  const bounds = [];
  let vertexOffset = 0;
  let triangleOffset = 0;
  drawable.forEach((part, partIndex) => {
    const source = part.geometry.positions;
    const sourceIndices = part.geometry.indices;
    const matrix = part.matrix;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const vertexCount = source.length / 3;
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const sourceOffset = vertex * 3;
      const targetOffset = (vertexOffset + vertex) * 3;
      const x = source[sourceOffset];
      const y = source[sourceOffset + 1];
      const z = source[sourceOffset + 2];
      for (let axis = 0; axis < 3; axis++) {
        const value = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
        positions[targetOffset + axis] = value;
        if (value < min[axis]) {
          min[axis] = value;
        }
        if (value > max[axis]) {
          max[axis] = value;
        }
      }
    }
    const partTriangleCount = sourceIndices.length / 3;
    for (let slot = 0; slot < sourceIndices.length; slot++) {
      indices[triangleOffset * 3 + slot] = sourceIndices[slot] + vertexOffset;
    }
    triangleOwner.fill(partIndex, triangleOffset, triangleOffset + partTriangleCount);
    partNames.push(part.name ?? `part-${partIndex}`);
    bounds.push({ min, max });
    vertexOffset += vertexCount;
    triangleOffset += partTriangleCount;
  });
  const bvh = buildTriangleBvh(positions, indices);
  return { positions, indices, triangleOwner, partNames, bounds, bvh, triangleCount };
}

/**
 * Create a revision-keyed BVH cache for a scene.
 * World and per-part entries invalidate automatically whenever `revision` changes.
 * Local geometry `MeshQueryIndex` entries stay keyed by immutable geometry object in a WeakMap.
 */
export function createSceneBvhCache({
  maxWorldTriangles = DEFAULT_MAX_WORLD_TRIANGLES,
  maxPartTriangles = DEFAULT_MAX_PART_TRIANGLES,
} = {}) {
  const worldTriangleCap = validatePositiveInteger(maxWorldTriangles, 'maxWorldTriangles');
  const partTriangleCap = validatePositiveInteger(maxPartTriangles, 'maxPartTriangles');

  let cachedRevision = null;
  let worldEntry = undefined;
  let worldTracer = undefined;
  let partBoundsCache = null;
  const partBvhCache = new Map();
  const localIndexCache = new WeakMap();

  let worldBuilds = 0;
  let tracerBuilds = 0;
  let partBuilds = 0;
  let localIndexBuilds = 0;
  let invalidations = 0;

  function clearRevisionEntries() {
    worldEntry = undefined;
    worldTracer = undefined;
    partBoundsCache = null;
    partBvhCache.clear();
  }

  function invalidate() {
    const hadEntries = cachedRevision !== null || worldEntry !== undefined || partBvhCache.size > 0 || partBoundsCache !== null;
    clearRevisionEntries();
    cachedRevision = null;
    if (hadEntries) {
      invalidations++;
    }
  }

  function syncRevision(revision) {
    validateRevision(revision);
    if (cachedRevision === revision) {
      return false;
    }
    const hadRevision = cachedRevision !== null;
    clearRevisionEntries();
    cachedRevision = revision;
    if (hadRevision) {
      invalidations++;
    }
    return hadRevision;
  }

  function getPartBounds(revision, parts) {
    syncRevision(revision);
    if (partBoundsCache) {
      return partBoundsCache;
    }
    const result = new Map();
    parts.forEach((part, index) => {
      if (!part?.geometry?.positions?.length || !part.matrix) {
        return;
      }
      const key = partKeyOf(part, index);
      const local = localBounds(part.geometry.positions);
      const size = orientedSize(part.geometry.positions, part.matrix);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let corner = 0; corner < 8; corner++) {
        const x = (corner & 1) ? local.max[0] : local.min[0];
        const y = (corner & 2) ? local.max[1] : local.min[1];
        const z = (corner & 4) ? local.max[2] : local.min[2];
        for (let axis = 0; axis < 3; axis++) {
          const value = part.matrix[axis] * x + part.matrix[4 + axis] * y + part.matrix[8 + axis] * z + part.matrix[12 + axis];
          if (value < min[axis]) {
            min[axis] = value;
          }
          if (value > max[axis]) {
            max[axis] = value;
          }
        }
      }
      result.set(key, { name: part.name ?? key, partKey: key, min, max, size });
    });
    partBoundsCache = result;
    return result;
  }

  function getPartBvh(revision, part) {
    syncRevision(revision);
    if (!part?.geometry?.positions?.length || !part.geometry.indices?.length || !part.matrix) {
      return null;
    }
    const key = partKeyOf(part, 0);
    if (partBvhCache.has(key)) {
      return partBvhCache.get(key);
    }
    const triangleCount = part.geometry.indices.length / 3;
    if (triangleCount === 0 || triangleCount > partTriangleCap) {
      partBvhCache.set(key, null);
      return null;
    }
    const { positions, bounds } = transformPositionsToWorld(part.geometry.positions, part.matrix);
    const indices = part.geometry.indices;
    const bvh = buildTriangleBvh(positions, indices);
    partBuilds++;
    const entry = { name: part.name ?? key, partKey: key, positions, indices, bvh, bounds, triangleCount };
    partBvhCache.set(key, entry);
    return entry;
  }

  function getLocalMeshIndex(geometry, options = {}) {
    if (!geometry || typeof geometry !== 'object' || !geometry.positions?.length || !geometry.indices?.length) {
      return null;
    }
    const cached = localIndexCache.get(geometry);
    if (cached !== undefined) {
      return cached;
    }
    const cleaned = withoutDegenerateTriangles(geometry);
    if (cleaned.indices.length === 0) {
      localIndexCache.set(geometry, null);
      return null;
    }
    const index = createMeshQueryIndex(cleaned, options);
    localIndexBuilds++;
    localIndexCache.set(geometry, index);
    return index;
  }

  function getWorldBvh(revision, parts) {
    syncRevision(revision);
    if (worldEntry !== undefined) {
      return worldEntry;
    }
    worldEntry = buildCombinedWorld(parts, worldTriangleCap);
    if (worldEntry) {
      worldBuilds++;
    }
    return worldEntry;
  }

  function getWorldTracer(revision, parts) {
    syncRevision(revision);
    if (worldTracer !== undefined) {
      return worldTracer;
    }
    const world = getWorldBvh(revision, parts);
    if (!world) {
      worldTracer = null;
      return null;
    }
    const tracer = createTracer(world);
    tracerBuilds++;
    worldTracer = {
      trace: tracer.trace,
      triangleOwner: world.triangleOwner,
      partNames: world.partNames,
      bounds: world.bounds,
      world,
    };
    return worldTracer;
  }

  function raycast(revision, parts, origin, direction, {
    maxDistance = Infinity,
    stopAtAnyHit = false,
    ignorePartNames = null,
    maxIgnoredHits = 16,
  } = {}) {
    const tracer = getWorldTracer(revision, parts);
    if (!tracer) {
      return { hit: false, distance: Infinity, triangle: -1, partIndex: -1, partName: null, point: null };
    }
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    if (!(length > 0)) {
      throw new RangeError('SceneBvhCache.raycast requires a non-zero direction vector.');
    }
    const dirX = direction[0] / length;
    const dirY = direction[1] / length;
    const dirZ = direction[2] / length;
    const ignored = ignorePartNames ? (ignorePartNames instanceof Set ? ignorePartNames : new Set(ignorePartNames)) : null;

    let traveled = 0;
    let remaining = maxDistance;
    for (let attempt = 0; attempt <= maxIgnoredHits; attempt++) {
      const startX = origin[0] + dirX * traveled;
      const startY = origin[1] + dirY * traveled;
      const startZ = origin[2] + dirZ * traveled;
      const state = tracer.trace(startX, startY, startZ, dirX, dirY, dirZ, remaining, stopAtAnyHit && !ignored);
      if (state.nearestTriangle < 0) {
        return { hit: false, distance: Infinity, triangle: -1, partIndex: -1, partName: null, point: null };
      }
      const partIndex = tracer.triangleOwner[state.nearestTriangle];
      const partName = tracer.partNames[partIndex];
      const hitDistance = traveled + state.nearestDistance;
      if (!ignored || !ignored.has(partName)) {
        return {
          hit: true,
          distance: hitDistance,
          triangle: state.nearestTriangle,
          partIndex,
          partName,
          point: [
            origin[0] + dirX * hitDistance,
            origin[1] + dirY * hitDistance,
            origin[2] + dirZ * hitDistance,
          ],
        };
      }
      const step = state.nearestDistance + RAY_STEP_EPSILON;
      traveled += step;
      remaining -= step;
      if (!(remaining > 0)) {
        break;
      }
    }
    return { hit: false, distance: Infinity, triangle: -1, partIndex: -1, partName: null, point: null };
  }

  return Object.freeze({
    get revision() {
      return cachedRevision;
    },
    invalidate,
    syncRevision,
    getPartBounds,
    getPartBvh,
    getLocalMeshIndex,
    getWorldBvh,
    getWorldTracer,
    raycast,
    stats() {
      return {
        revision: cachedRevision,
        worldBuilds,
        tracerBuilds,
        partBuilds,
        localIndexBuilds,
        invalidations,
      };
    },
  });
}
