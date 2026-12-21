// Frustum culling and level-of-detail selection for instanced batches (issue 37).
//
// Everything here is a pure function of the geometry, the instance matrices, the view-projection matrix and the
// canvas height. It keeps no state between frames, so a frame drawn after a seek to any time picks the same
// instances and the same levels as one drawn in sequence.

const PLANE_COUNT = 6;
const MINIMUM_DEPTH = 1e-6;

/** Pixel error that a level may cause before the next finer level is used. */
export const DEFAULT_LOD_PIXEL_ERROR = 1;

// Triangles per pixel above which `denseSamples` replaces `samples`: past one triangle per pixel every pixel is shaded about once per sample anyway, so the extra samples cost fragment work and buy little edge quality (#1163).
export const DENSE_TRIANGLES_PER_PIXEL = 1;

export function samplesForDensity(parts, canvas, pixelRatio, samples, denseSamples) {
  if (!Number.isInteger(denseSamples) || denseSamples < 1) throw new Error('denseSamples must be a positive integer or null.');
  let triangles = 0;
  for (const part of parts) triangles += part.geometry.indices.length / 3;
  const pixels = Math.max(1, canvas.clientWidth) * Math.max(1, canvas.clientHeight) * pixelRatio * pixelRatio;
  return triangles / pixels > DENSE_TRIANGLES_PER_PIXEL ? Math.min(samples, denseSamples) : samples;
}

const boundingSpheres = new WeakMap();

/** Drops the remembered sphere of a geometry whose positions were rewritten in place, so the next ask measures them again. */
export function forgetGeometryBoundingSphere(geometry) {
  boundingSpheres.delete(geometry);
}

/** Smallest sphere around the geometry's vertices that is centred on the middle of their bounding box. */
export function geometryBoundingSphere(geometry) {
  const cached = boundingSpheres.get(geometry);
  if (cached) return cached;
  const positions = geometry.positions;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], positions[index + axis]);
      maximum[axis] = Math.max(maximum[axis], positions[index + axis]);
    }
  }
  const center = minimum.map((value, axis) => (value + maximum[axis]) / 2);
  let radiusSquared = 0;
  for (let index = 0; index < positions.length; index += 3) {
    const dx = positions[index] - center[0];
    const dy = positions[index + 1] - center[1];
    const dz = positions[index + 2] - center[2];
    radiusSquared = Math.max(radiusSquared, dx * dx + dy * dy + dz * dz);
  }
  const sphere = Object.freeze({ center: Object.freeze(center), radius: Math.sqrt(radiusSquared), minimum, maximum });
  boundingSpheres.set(geometry, sphere);
  return sphere;
}

/**
 * Fills `planes` (6 x 4 numbers, normalised, normals pointing inside) from a column-major view-projection matrix,
 * so a point is inside when every plane gives a distance of zero or more.
 */
export function extractFrustumPlanes(viewProjection, planes) {
  for (let plane = 0; plane < PLANE_COUNT; plane++) {
    const axis = plane >> 1;
    const sign = plane % 2 === 0 ? 1 : -1;
    for (let component = 0; component < 4; component++) {
      planes[plane * 4 + component] = viewProjection[component * 4 + 3] + sign * viewProjection[component * 4 + axis];
    }
    const length = Math.hypot(planes[plane * 4], planes[plane * 4 + 1], planes[plane * 4 + 2]);
    for (let component = 0; component < 4; component++) planes[plane * 4 + component] /= length || 1;
  }
  return planes;
}

function largestColumnLength(matrix, offset) {
  const first = matrix[offset] ** 2 + matrix[offset + 1] ** 2 + matrix[offset + 2] ** 2;
  const second = matrix[offset + 4] ** 2 + matrix[offset + 5] ** 2 + matrix[offset + 6] ** 2;
  const third = matrix[offset + 8] ** 2 + matrix[offset + 9] ** 2 + matrix[offset + 10] ** 2;
  return Math.sqrt(Math.max(first, second, third));
}

// A long or flat mesh can touch a plane with its sphere even when the box is entirely outside.
// Project the three transformed half axes only for those planes. Leave a margin for float rounding.
function outsideBox(planes, plane, distance, matrix, offset, halfSize, margin) {
  const x = planes[plane];
  const y = planes[plane + 1];
  const z = planes[plane + 2];
  let support = margin;
  for (let axis = 0; axis < 3; axis++) {
    const column = offset + axis * 4;
    support += halfSize[axis] * Math.abs(x * matrix[column] + y * matrix[column + 1] + z * matrix[column + 2]);
  }
  return distance < -support;
}

function isOutsideFrustum(planes, x, y, z, radius, matrix, index, halfSize, margin) {
  for (let plane = 0; plane < PLANE_COUNT; plane++) {
    const offset = plane * 4;
    const distance = planes[offset] * x + planes[offset + 1] * y + planes[offset + 2] * z + planes[offset + 3];
    if (distance < -radius) return true;
    if (halfSize && distance < -margin && outsideBox(planes, offset, distance, matrix, index, halfSize, margin)) return true;
  }
  return false;
}

/** The coarsest level whose error, at this size on screen, stays within `pixelError`. Level 0 is always allowed. */
export function chooseLevel(levelErrors, worldScale, pixelsPerUnit, pixelError) {
  let chosen = 0;
  for (let level = 1; level < levelErrors.length; level++) {
    if (levelErrors[level] * worldScale * pixelsPerUnit > pixelError) break;
    chosen = level;
  }
  return chosen;
}

/** Instance indices of one batch, split by level, reused between frames. */
export class InstanceSelection {
  constructor(instanceCount, levelCount) {
    this.indices = Array.from({ length: levelCount }, () => new Uint32Array(instanceCount));
    this.counts = new Uint32Array(levelCount);
    this.visibleCount = 0;
  }

  /** True when every instance is drawn at level 0, so the batch can use its full instance buffer as it is. */
  get isEverything() {
    return this.visibleCount === this.indices[0].length && this.counts[0] === this.visibleCount;
  }
}

// A sphere around a flat rock can reach the water even when every transformed corner
// is below the mirror's clip plane. Include the same wind and rounding margin as the frustum.
function belowMirror(y, plane, matrix, offset, halfSize, padding) {
  const top = y + Math.abs(matrix[offset + 1]) * halfSize[0]
    + Math.abs(matrix[offset + 5]) * halfSize[1] + Math.abs(matrix[offset + 9]) * halfSize[2];
  return top + padding < plane;
}

/**
 * Splits a batch's instances into the ones that touch the frustum, by level. `bounds` is the geometry's bounding
 * sphere, `levelErrors` the error of each level in geometry units (level 0 is 0), and `pixelsPerUnit` the pixels
 * that one world unit covers at depth 1 (half the canvas height times projection[5]). `margin` widens every sphere by that many
 * world units, for vertices that move away from their geometry (wind sway). `belowHeight` drops an instance whose sphere lies wholly under
 * that world height, and `minimumPixelRadius` one whose sphere covers a smaller radius than that on screen (the water mirror uses both).
 */
export function selectInstances(selection, { instanceData, instanceCount, stride, bounds, margin = 0, levelErrors, planes, viewProjection, pixelsPerUnit, pixelError = DEFAULT_LOD_PIXEL_ERROR, belowHeight = -Infinity, minimumPixelRadius = 0, assemblyAmount = 0, assemblyOffsetSlot = -1, assemblyDetailSlot = -1 }) {
  selection.counts.fill(0);
  selection.visibleCount = 0;
  const hasLevels = levelErrors.length > 1;
  const [centerX, centerY, centerZ] = bounds.center;
  const applyAssembly = assemblyAmount > 0 && assemblyOffsetSlot >= 0;
  let detailAmount = 0;
  if (applyAssembly) {
    const detailProgress = Math.max(0, Math.min(1, (assemblyAmount - 0.3) / 0.7));
    detailAmount = detailProgress * detailProgress * (3 - 2 * detailProgress);
  }
  for (let index = 0; index < instanceCount; index++) {
    const offset = index * stride;
    let x = instanceData[offset] * centerX + instanceData[offset + 4] * centerY + instanceData[offset + 8] * centerZ + instanceData[offset + 12];
    let y = instanceData[offset + 1] * centerX + instanceData[offset + 5] * centerY + instanceData[offset + 9] * centerZ + instanceData[offset + 13];
    let z = instanceData[offset + 2] * centerX + instanceData[offset + 6] * centerY + instanceData[offset + 10] * centerZ + instanceData[offset + 14];
    if (applyAssembly) {
      x += instanceData[offset + assemblyOffsetSlot] * assemblyAmount + (assemblyDetailSlot >= 0 ? instanceData[offset + assemblyDetailSlot] * detailAmount : 0);
      y += instanceData[offset + assemblyOffsetSlot + 1] * assemblyAmount + (assemblyDetailSlot >= 0 ? instanceData[offset + assemblyDetailSlot + 1] * detailAmount : 0);
      z += instanceData[offset + assemblyOffsetSlot + 2] * assemblyAmount + (assemblyDetailSlot >= 0 ? instanceData[offset + assemblyDetailSlot + 2] * detailAmount : 0);
    }
    const worldScale = largestColumnLength(instanceData, offset);
    const reach = bounds.radius * worldScale + margin;
    const padding = margin + 1e-5 * (1 + reach + Math.abs(x) + Math.abs(y) + Math.abs(z));
    const box = hasLevels ? null : bounds.halfSize;
    if (y + reach < belowHeight || (box && y < belowHeight && belowMirror(y, belowHeight, instanceData, offset, box, padding))) continue;
    if (isOutsideFrustum(planes, x, y, z, reach, instanceData, offset, box, padding)) continue;
    let level = 0;
    if (hasLevels || minimumPixelRadius > 0) {
      const depth = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
      if (depth > MINIMUM_DEPTH && reach * pixelsPerUnit / depth < minimumPixelRadius) continue;
      level = hasLevels && depth > MINIMUM_DEPTH ? chooseLevel(levelErrors, worldScale, pixelsPerUnit / depth, pixelError) : 0;
    }
    selection.indices[level][selection.counts[level]++] = index;
    selection.visibleCount++;
  }
  return selection;
}

export function validateLods(part, levels) {
  if (!Array.isArray(levels) || levels.length < 2 || levels[0].geometry !== part.geometry) {
    throw new TypeError(`lods must list level 0 (the own geometry of the part) and at least one coarser level: ${part.name}`);
  }
  levels.forEach((level, index) => {
    if (!level.geometry?.positions || !level.geometry.indices) throw new TypeError(`Every lods entry needs a geometry: ${part.name}`);
    if (!Number.isFinite(level.error) || level.error < 0 || (index > 0 && level.error < levels[index - 1].error)) {
      throw new RangeError(`lods errors must be finite and not decrease from level to level: ${part.name}`);
    }
  });
}
