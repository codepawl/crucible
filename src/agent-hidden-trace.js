import { hiddenNodeIds, nodesUnderTrack, shotHiddenNodeIds } from './agent-node-visibility.js';

// Hidden nodes and the traces: a node hidden for a frame (a timeline shot's hiddenNodes, visible: false, a hidden collection) is left
// out of the light bake, the floor sky and the object reflection probes of that frame, so it leaves no bounce light, no contact
// shading and no reflection. The scene loads this code only when its recipe can hide a node.

const STAGED_REST_VARIANTS_KEPT = 6;
const FLOOR_SKY_SETS_KEPT = 8;

/**
 * The node IDs every trace leaves out: what a timeline shot hides plus what is hidden for the whole render, with everything
 * under them. A node a `visible` track keys changes with time, so it stays in the traces. Empty when nothing is hidden, which
 * leaves every trace as it was.
 */
export function traceExcludedNodeIds(recipe, hiddenCollections, shotHidden) {
  const excluded = shotHiddenNodeIds(recipe, shotHidden);
  const atRest = hiddenNodeIds(recipe, null, hiddenCollections ?? new Set());
  if (atRest.size === 0) return excluded;
  const keyed = nodesUnderTrack(recipe, 'visible');
  for (const id of atRest) {
    if (!keyed.has(id)) excluded.add(id);
  }
  return excluded;
}

/** The parts a trace sees: `parts` without those named in `excludedIds`. */
export function partsWithoutExcluded(parts, excludedIds) {
  return parts.filter(part => !excludedIds.has(part.name));
}

/** The world matrices of the parts a trace sees. */
export function matricesWithoutExcluded(worldMatrices, excludedIds) {
  return new Map([...worldMatrices].filter(([name]) => !excludedIds.has(name)));
}

/** A trace's result for `partsWithoutExcluded(parts, ...)`, put back in `parts` order with the left-out parts as they were. */
export function restoreExcludedParts(parts, excludedIds, tracedParts) {
  let next = 0;
  const restored = parts.map(part => (excludedIds.has(part.name) ? part : tracedParts[next++]));
  if (next !== tracedParts.length) throw new RangeError(`A trace returned ${tracedParts.length} parts for ${next} it was given; it must return one part for each.`);
  return Object.freeze(restored);
}

const floorSkyLists = new WeakMap();

/**
 * The floor sky of `parts` traced without the excluded nodes. The shorter list and the restored one are kept per parts and per
 * set, so the trace's own cache and the identity the scene stages both hold when a crossfade swaps between two sets.
 */
export function stageFloorSkyWithout(parts, excluded, traceFloorSky) {
  const bySet = floorSkyLists.get(parts) ?? new Map();
  floorSkyLists.set(parts, bySet);
  const setKey = [...excluded].sort().join('\n');
  const kept = bySet.get(setKey) ?? { without: partsWithoutExcluded(parts, excluded), restored: new WeakMap() };
  bySet.delete(setKey);
  bySet.set(setKey, kept);
  if (bySet.size > FLOOR_SKY_SETS_KEPT) bySet.delete(bySet.keys().next().value);
  const traced = traceFloorSky(kept.without);
  if (!kept.restored.has(traced)) kept.restored.set(traced, restoreExcludedParts(parts, excluded, traced));
  return kept.restored.get(traced);
}

/** The key a set of hidden nodes is kept under. */
export function hiddenSetKey(nodeIds) {
  return [...nodeIds].sort().join('\n');
}

/**
 * The rest parts staged for the set of nodes a shot hides: kept per set (the last few), staged by `stage` on the first request,
 * so a crossfade between two shots swaps the parts instead of staging them every frame.
 */
export function stagedRestFor(stagedRests, nodeIds, stage) {
  const setKey = hiddenSetKey(nodeIds);
  const kept = stagedRests.get(setKey) ?? stage();
  // Least recently used leaves first, and the set with nothing hidden stays: every shot without a hidden node returns to it.
  stagedRests.delete(setKey);
  stagedRests.set(setKey, kept);
  if (stagedRests.size > STAGED_REST_VARIANTS_KEPT) {
    const oldest = [...stagedRests.keys()].find(key => key !== '' && key !== setKey);
    stagedRests.delete(oldest);
  }
  return kept;
}
