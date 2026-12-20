// Pure puddle mask registry and ground XZ footprint bounds, shared by WebGL2 (src/wetness-puddles.js)
// and WebGPU (src/glaze-webgpu-puddles.js) with zero shader-registry side effects.
import { createImage } from './material-texture-kit.js';
import { geometryBoundingSphere } from './render-culling.js';

const ASSET_ID = /^[a-f0-9]{64}$/;
const CLAMP_TO_EDGE = 33071;
const FLAT_THICKNESS_RATIO = 0.02;
const LEVEL_TOLERANCE = 0.05;

const registeredMasks = new Map();
const maskDescriptors = new Map();
const rawFrameDescriptors = new WeakMap();

/** Registers a decoded catalog mask image (`{ width, height, data }`) under its 64-character asset ID. */
export function registerPuddleMask(id, decoded) {
  if (typeof id !== 'string') return;
  const normalized = id.toLowerCase();
  if (!ASSET_ID.test(normalized) || !decoded) return;
  registeredMasks.set(normalized, decoded);
}

/** Registers a mask ID from a decoded sequence/catalog pool (`Map`) when present. */
export function registerMaskFromPool(id, pool) {
  if (typeof id !== 'string' || !pool) return;
  const normalized = id.toLowerCase();
  const decoded = pool.get(normalized);
  if (decoded) registerPuddleMask(normalized, decoded);
}

function partWorldBounds(part) {
  if (part.skin || part.morph || part.crowd || !part.matrix) return null;
  const box = geometryBoundingSphere(part.geometry);
  const matrix = part.matrix;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? box.maximum[0] : box.minimum[0];
    const y = corner & 2 ? box.maximum[1] : box.minimum[1];
    const z = corner & 4 ? box.maximum[2] : box.minimum[2];
    for (let axis = 0; axis < 3; axis++) {
      const world = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
      minimum[axis] = Math.min(minimum[axis], world);
      maximum[axis] = Math.max(maximum[axis], world);
    }
  }
  return [...minimum, ...maximum].every(Number.isFinite) ? { minimum, maximum } : null;
}

/** World XZ footprint `[minX, minZ, maxX, maxZ]` of the ground plane for mapping `environment.puddles.mask`. */
export function groundMaskBounds(parts) {
  let widestFootprint = 0;
  let widestBounds = null;
  const entries = [];
  for (const part of parts) {
    const bounds = partWorldBounds(part);
    if (!bounds) continue;
    const widthX = bounds.maximum[0] - bounds.minimum[0];
    const widthZ = bounds.maximum[2] - bounds.minimum[2];
    const footprint = widthX * widthZ;
    const wider = Math.max(widthX, widthZ);
    const flat = wider > 0 && (bounds.maximum[1] - bounds.minimum[1]) <= wider * FLAT_THICKNESS_RATIO;
    entries.push({ bounds, footprint, flat });
    if (footprint > widestFootprint) {
      widestFootprint = footprint;
      widestBounds = bounds;
    }
  }
  if (!widestBounds) return [-1, -1, 1, 1];
  const groundHeight = widestBounds.maximum[1];
  let minX = widestBounds.minimum[0];
  let minZ = widestBounds.minimum[2];
  let maxX = widestBounds.maximum[0];
  let maxZ = widestBounds.maximum[2];
  for (const { bounds, flat } of entries) {
    if (!flat || Math.abs(bounds.maximum[1] - groundHeight) > LEVEL_TOLERANCE) continue;
    minX = Math.min(minX, bounds.minimum[0]);
    minZ = Math.min(minZ, bounds.minimum[2]);
    maxX = Math.max(maxX, bounds.maximum[0]);
    maxZ = Math.max(maxZ, bounds.maximum[2]);
  }
  if (maxX <= minX) {
    minX -= 1;
    maxX += 1;
  }
  if (maxZ <= minZ) {
    minZ -= 1;
    maxZ += 1;
  }
  return [minX, minZ, maxX, maxZ];
}

/** Resolves a puddle mask ID or descriptor into a WebGL2/WebGPU texture descriptor. */
export function resolvePuddleMaskDescriptor(mask) {
  if (typeof mask === 'string') {
    const normalized = mask.toLowerCase();
    const frame = registeredMasks.get(normalized);
    if (!frame) {
      throw new Error(`environment.puddles.mask (${normalized.slice(0, 12)}) was not loaded. The host decodes catalog images before createAgentScene or apply (or call registerPuddleMask).`);
    }
    const cached = maskDescriptors.get(normalized);
    if (cached && cached.frame === frame) return cached.descriptor;
    const descriptor = { image: createImage(frame.data, frame.width, frame.height), colorSpace: 'linear', wrapS: CLAMP_TO_EDGE, wrapT: CLAMP_TO_EDGE };
    maskDescriptors.set(normalized, { frame, descriptor });
    return descriptor;
  }
  if (mask && typeof mask === 'object') {
    if (mask.image) return mask;
    if (Number.isInteger(mask.width) && Number.isInteger(mask.height) && mask.data) {
      let descriptor = rawFrameDescriptors.get(mask);
      if (!descriptor) {
        descriptor = { image: createImage(mask.data, mask.width, mask.height), colorSpace: 'linear', wrapS: CLAMP_TO_EDGE, wrapT: CLAMP_TO_EDGE };
        rawFrameDescriptors.set(mask, descriptor);
      }
      return descriptor;
    }
  }
  throw new TypeError('environment.puddles.mask must be a loaded 64-character catalog image ID or texture descriptor.');
}
