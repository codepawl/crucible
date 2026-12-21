// World bounds of parts as they are drawn. A skinned or morphed part is deformed on the GPU, so the rest geometry the scene
// reports for framing checks sits where the mesh was bound; a callout that aims at it needs where it is now.

import { selectMorphSlots, MAX_MORPH_TARGETS } from './morph.js';
import { skinnedWorldPositions } from './skinning-pose.js';
import { vec3 } from 'gl-matrix';

function morphedPositions(part) {
  const { positions, morphTargets } = part.geometry;
  const weights = part.morph.weights;
  const slotTargets = new Float32Array(MAX_MORPH_TARGETS);
  const slotWeights = new Float32Array(MAX_MORPH_TARGETS);
  const slotCount = selectMorphSlots(weights, slotTargets, slotWeights);
  const moved = Float32Array.from(positions);
  for (let slot = 0; slot < slotCount; slot++) {
    const deltas = morphTargets[slotTargets[slot]]?.positions;
    if (!deltas) continue;
    for (let component = 0; component < moved.length; component++) moved[component] += deltas[component] * slotWeights[slot];
  }
  return moved;
}

export function worldPositionsOf(part, dualSkin) {
  const { geometry, matrix, skin } = part;
  let positions = part.morph?.weights?.length && geometry.morphTargets ? morphedPositions(part) : geometry.positions;
  if (skin?.jointMatrices && geometry.skinIndices && geometry.skinWeights) {
    if (!dualSkin) return skinnedWorldPositions({ ...geometry, positions }, matrix, skin.jointMatrices);
    positions = dualSkin({ ...geometry, positions, normals: undefined }, skin.jointMatrices).positions;
  }
  const world = Float32Array.from(positions);
  for (let offset = 0; offset < world.length; offset += 3) {
    const point = world.subarray(offset, offset + 3);
    vec3.transformMat4(point, point, matrix);
  }
  return world;
}

/** The axis-aligned world bounds { min, max } of a drawn part with its current skin palette and morph weights applied. */
export function posedPartBounds(part) {
  const world = worldPositionsOf(part);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < world.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], world[offset + axis]);
      max[axis] = Math.max(max[axis], world[offset + axis]);
    }
  }
  return { min, max };
}

/**
 * World bounds of the visible parts named in `names`, as { name, min, max }. A rigid part keeps the scene's own bounds; a skinned
 * or morphed one is measured as drawn, so only the deformed parts a callout targets pay for a pass over their vertices.
 */
export function drawnBoundsOf(scene, names) {
  const rigid = scene.worldBounds().filter(bounds => names.has(bounds.name));
  const deformed = new Map();
  for (const part of scene.parts) {
    if (!names.has(part.name) || deformed.has(part.name) || !(part.skin || part.morph) || part.visibility?.visible === false) continue;
    deformed.set(part.name, posedPartBounds(part));
  }
  return rigid.map(bounds => (deformed.has(bounds.name) ? { name: bounds.name, ...deformed.get(bounds.name) } : bounds));
}
