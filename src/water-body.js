// The water body of a scene and the water defaults both renderers read. It holds no shader code, so the WebGPU renderer can import
// it without the WebGL2 world material shader (src/world-material-shader.js re-exports everything here).
import { resolveWaterMaterial } from './water-presets.js';

// A water part counts as one level when it is this flat: thickness against its wider side.
const WATER_MAXIMUM_THICKNESS_RATIO = 0.02;

export const WATER_RIPPLE_DEFAULTS = Object.freeze({ strength: 1, speed: 1 });
export const WATER_FOAM_VEIN_DEFAULTS = Object.freeze({ amount: 0.6, scale: 1 });
export const WATER_FOAM_COLOR_DEFAULT = Object.freeze([1, 1, 1]);

/** The `waterRipples` uniform: strength, speed, 1 when the ripples follow the wind, and the direction they travel in radians. No `ripples` sends the defaults, which is the unchanged look. */
export function waterRipplesUniform(ripples) {
  const strength = ripples?.strength ?? WATER_RIPPLE_DEFAULTS.strength;
  const speed = ripples?.speed ?? WATER_RIPPLE_DEFAULTS.speed;
  if (ripples?.windDirection === undefined) {
    return [strength, speed, 0, 0];
  }
  return [strength, speed, 1, ripples.windDirection * Math.PI / 180];
}

function partBounds(part) {
  const { positions } = part.geometry;
  const { matrix } = part;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < positions.length; vertex += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = matrix[axis] * positions[vertex] + matrix[4 + axis] * positions[vertex + 1] + matrix[8 + axis] * positions[vertex + 2] + matrix[12 + axis];
      minimum[axis] = Math.min(minimum[axis], value);
      maximum[axis] = Math.max(maximum[axis], value);
    }
  }
  return { minimum, maximum };
}

const boundsCache = new WeakMap();

// A part's bounds are read again only when its matrix changed.
function cachedBounds(part) {
  const cached = boundsCache.get(part);
  if (cached && cached.matrix.every((value, index) => value === part.matrix[index])) {
    return cached.bounds;
  }
  const bounds = partBounds(part);
  boundsCache.set(part, { matrix: Float32Array.from(part.matrix), bounds });
  return bounds;
}

// How many flat water parts the shader tints beneath, each inside its own horizontal footprint.
export const WATER_VOLUME_LIMIT = 8;

let warnedDroppedVolumeCount = 0;

// findWaterBody runs every frame, so a given count of dropped sheets is reported once.
function warnAboutDroppedVolumes(droppedCount) {
  if (droppedCount <= 0 || droppedCount === warnedDroppedVolumeCount) {
    return;
  }
  warnedDroppedVolumeCount = droppedCount;
  console.warn(`Crucible: ${droppedCount} water sheet${droppedCount === 1 ? '' : 's'} beyond the ${WATER_VOLUME_LIMIT} widest keep no underwater tint. Merge small sheets or keep to ${WATER_VOLUME_LIMIT} flat water parts.`);
}

/**
 * The water body of a set of parts, or null: the largest flat part with the water tag sets the level (its top) and the optics.
 * `volumes` lists every flat water part (widest first, up to WATER_VOLUME_LIMIT) with its level and footprint: the tint under
 * the water applies only to a surface inside one of them, so dry ground beside a pond keeps its own colour.
 * A water mesh that is not flat (a stream following the terrain) has no single level, so it sets none.
 */
export function findWaterBody(parts) {
  let best = null;
  const volumes = [];
  for (const part of parts) {
    if (part.material.tag !== 'water') {
      continue;
    }
    const { minimum, maximum } = cachedBounds(part);
    const wider = Math.max(maximum[0] - minimum[0], maximum[2] - minimum[2]);
    const footprint = (maximum[0] - minimum[0]) * (maximum[2] - minimum[2]);
    const flat = wider > 0 && maximum[1] - minimum[1] <= wider * WATER_MAXIMUM_THICKNESS_RATIO;
    if (flat) {
      volumes.push({ footprint, level: maximum[1], minimumX: minimum[0], minimumZ: minimum[2], maximumX: maximum[0], maximumZ: maximum[2] });
    }
    if (flat && (!best || footprint > best.footprint)) {
      best = { footprint, level: maximum[1], material: part.material, refractive: part.material.alphaMode === 'blend' };
    }
  }
  if (!best) {
    return null;
  }
  const { absorption, turbidity } = resolveWaterMaterial(best.material);
  // Only the widest bodies count: the shader holds a fixed number of volumes.
  volumes.sort((first, second) => second.footprint - first.footprint);
  warnAboutDroppedVolumes(volumes.length - WATER_VOLUME_LIMIT);
  return { level: best.level, absorption, turbidity, refractive: best.refractive, caustics: best.material.caustics ?? null, volumes: volumes.slice(0, WATER_VOLUME_LIMIT) };
}
