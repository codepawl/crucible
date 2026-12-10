import { createImage } from './material-texture-kit.js';
import { skinnedWorldBounds } from './skinning.js';
import { MAX_MORPH_TARGETS, selectMorphSlots } from './morph.js';
import { REFERENCE_PART_PREFIX } from './reference-images.js';

// The planes of the reference images (src/reference-images.js), built only by a preview host: nothing in the scene bundle imports this file.

// Gap between the model and its drawing, as a share of the longest side of the model.
const BEHIND_SHARE = 0.05;
const MINIMUM_BEHIND = 0.01;

// For each view: where the image's right and up go in the world, and the side that faces the viewer.
const VIEW_AXES = Object.freeze({
  front: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1] },
  side: { right: [0, 0, -1], up: [0, 1, 0], toward: [1, 0, 0] },
  top: { right: [1, 0, 0], up: [0, 0, -1], toward: [0, 1, 0] },
});

// The renderer adds the weighted shape key deltas before skinning and the world matrix, so the bounds do too.
function morphedGeometryOf(part) {
  const targets = part.geometry.morphTargets;
  const weights = part.morph?.weights;
  if (!targets?.length || !weights) return part.geometry;
  const slotTargets = new Float32Array(MAX_MORPH_TARGETS);
  const slotWeights = new Float32Array(MAX_MORPH_TARGETS);
  const slotCount = selectMorphSlots(weights, slotTargets, slotWeights);
  if (slotCount === 0) return part.geometry;
  const positions = Float32Array.from(part.geometry.positions);
  for (let slot = 0; slot < slotCount; slot++) {
    const deltas = targets[slotTargets[slot]].positions;
    for (let index = 0; index < positions.length; index++) positions[index] += deltas[index] * slotWeights[slot];
  }
  return { ...part.geometry, positions };
}

function worldBoundsOf(parts) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const bounds = skinnedWorldBounds(morphedGeometryOf(part), part.skin, part.matrix);
    for (let axis = 0; axis < 3; axis++) {
      if (!Number.isFinite(bounds.minimum[axis]) || !Number.isFinite(bounds.maximum[axis])) continue;
      minimum[axis] = Math.min(minimum[axis], bounds.minimum[axis]);
      maximum[axis] = Math.max(maximum[axis], bounds.maximum[axis]);
    }
  }
  return minimum.every(Number.isFinite) ? { minimum, maximum } : { minimum: [0, 0, 0], maximum: [0, 0, 0] };
}

const images = new WeakMap();
function imageOf(frame) {
  if (!images.has(frame)) images.set(frame, createImage(frame.data, frame.width, frame.height));
  return images.get(frame);
}

const QUAD = Object.freeze({
  positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
});

// Column-major matrix that sends the unit quad to the plane: right * width, up * size, facing the viewer, centered on `center`.
function planeMatrix(axes, width, height, center) {
  const { right, up, toward } = axes;
  return new Float32Array([
    right[0] * width, right[1] * width, right[2] * width, 0,
    up[0] * height, up[1] * height, up[2] * height, 0,
    toward[0], toward[1], toward[2], 0,
    center[0], center[1], center[2], 1,
  ]);
}

/**
 * One unlit, see-through plane part per reference image whose decoded image is in `pool` (a Map of catalog image ID to { width, height, data }).
 * The plane sits behind the model for its view: past the far side of the model's bounds along the view axis, centered on the model, moved by `offset`.
 * These parts are for a preview renderer or a viewport only; never add them to the scene's parts.
 */
export function referenceImageParts(entries, pool, sceneParts) {
  if (!entries?.length || !pool) return [];
  const bounds = worldBoundsOf(sceneParts);
  const longest = Math.max(...bounds.maximum.map((high, axis) => high - bounds.minimum[axis]));
  const gap = Math.max(MINIMUM_BEHIND, longest * BEHIND_SHARE);
  const center = bounds.minimum.map((low, axis) => (low + bounds.maximum[axis]) / 2);
  const parts = [];
  for (const entry of entries) {
    const frame = pool.get(entry.image);
    if (!frame) continue;
    const axes = VIEW_AXES[entry.view];
    const along = axes.toward.findIndex(component => component !== 0);
    const position = [...center];
    // A top drawing lies just above the floor the preview draws at the foot of the model, or the floor would hide it.
    position[along] = along === 1 ? bounds.minimum[1] + gap : bounds.minimum[along] - gap;
    const offset = entry.offset ?? [0, 0, 0];
    const placed = position.map((component, axis) => component + offset[axis]);
    parts.push({
      name: `${REFERENCE_PART_PREFIX}${entry.id}`,
      geometry: QUAD,
      matrix: planeMatrix(axes, entry.size * (frame.width / frame.height), entry.size, placed),
      material: { color: [1, 1, 1], metallic: 0, roughness: 1, emission: 0, tag: 'unlit', alphaMode: 'blend', opacity: entry.opacity, doubleSided: true, map: { image: imageOf(frame), colorSpace: 'srgb' } },
      castShadow: false,
      receiveShadow: false,
    });
  }
  return parts;
}

/** A short text that changes when the planes would be drawn differently, so a host rebuilds a renderer only then. */
export function referencePartsKey(entries, parts) {
  return `${JSON.stringify(entries ?? [])}|${parts.map(part => `${part.name}|${Array.from(part.matrix).join(',')}`).join(';')}`;
}
