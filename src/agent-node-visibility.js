import { invalidField } from './field-error.js';

/** Whether any timeline shot hides nodes with `stageOverride.hiddenNodes`: its parts then carry a visibility flag the render toggles per shot. */
export function timelineHidesNodes(recipe) {
  return Boolean(recipe.timeline?.shots?.some(shot => shot.stageOverride?.hiddenNodes?.length > 0));
}

export function recipeUsesVisibility(recipe) {
  return recipe.collections?.some(collection => collection.visible === false) || recipe.nodes.some(node => node.visible !== undefined) || Boolean(recipe.motion?.tracks?.some(track => track.kind === 'node' && track.property === 'visible')) || timelineHidesNodes(recipe);
}

/** Node IDs a node opacity track fades: each tracked node and everything under it. Empty when no track animates opacity. */
export function opacityNodeIds(recipe) {
  return nodesUnderTrack(recipe, 'opacity');
}

/** What each faded node draws at a pose, as a multiple of its material opacity: its own sampled opacity times its parents'. */
export function sampledOpacities(recipe, fadedIds, sampled) {
  const opacities = new Map();
  if (fadedIds.size === 0) return opacities;
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  for (const id of fadedIds) {
    let opacity = 1;
    for (let cursor = byId.get(id), depth = 0; cursor && depth < 256; cursor = byId.get(cursor.parent), depth++) {
      opacity *= sampled?.nodes.get(cursor.id)?.opacity ?? 1;
    }
    opacities.set(id, opacity);
  }
  return opacities;
}

const blendedViews = new WeakMap();

// Own live getters, not a prototype link, so a copy of the view (the renderer's spread, a structured clone) keeps every field.
function blendedView(material) {
  const view = {};
  for (const field of Object.keys(material)) Object.defineProperty(view, field, { enumerable: true, configurable: true, get: () => material[field] });
  Object.defineProperty(view, 'alphaMode', { enumerable: true, value: 'blend' });
  return Object.freeze(view);
}

/** The material a faded part draws with: blend and add materials as they are, an opaque one as a blended view. Shared materials stay untouched. */
export function fadeMaterial(material, nodeId) {
  const alphaMode = material.alphaMode ?? 'opaque';
  if (alphaMode === 'blend' || alphaMode === 'add') return material;
  if (alphaMode === 'mask') throw invalidField(`materials.${material.id}.alphaMode`, alphaMode, `opaque or blend, because node "${nodeId}" has an opacity track and a mask cutout is fixed per batch (or animate scale or visible instead)`);
  if (!blendedViews.has(material)) blendedViews.set(material, blendedView(material));
  return blendedViews.get(material);
}

/** The node IDs a timeline shot hides and everything under them, ignoring every other visibility, for the reflection probes a shot traces without them. */
export function shotHiddenNodeIds(recipe, shotHidden) {
  const hidden = new Set();
  if (shotHidden.size === 0) return hidden;
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  for (const node of recipe.nodes) {
    for (let cursor = node, depth = 0; cursor && depth < 256; cursor = byId.get(cursor.parent), depth++) {
      if (shotHidden.has(cursor.id)) {
        hidden.add(node.id);
        break;
      }
    }
  }
  return hidden;
}

/** Node IDs a node track of `property` animates, and everything under them. */
export function nodesUnderTrack(recipe, property) {
  const tracked = new Set((recipe.motion?.tracks ?? []).filter(track => track.kind === 'node' && track.property === property).map(track => track.id));
  if (tracked.size === 0) return tracked;
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  const under = new Set();
  for (const node of recipe.nodes) {
    for (let cursor = node, depth = 0; cursor && depth < 256; cursor = byId.get(cursor.parent), depth++) {
      if (tracked.has(cursor.id)) {
        under.add(node.id);
        break;
      }
    }
  }
  return under;
}

/**
 * Node IDs hidden at a pose: a node set invisible by its field or a sampled track, and everything under it. `hiddenCollections`
 * holds the hidden collection IDs. `shotHidden` holds the node IDs the playing timeline shot hides; they hide their children too.
 */
export function hiddenNodeIds(recipe, sampled, hiddenCollections, shotHidden = new Set()) {
  const hidden = new Set();
  if (!recipeUsesVisibility(recipe)) return hidden;
  const byId = new Map(recipe.nodes.map(node => [node.id, node]));
  const hiddenOwn = node => {
    if (shotHidden.has(node.id)) return true;
    if (node.collections?.some(id => hiddenCollections.has(id))) return true;
    const keyed = sampled?.nodes.get(node.id)?.visible;
    return keyed === undefined ? node.visible === false : keyed < 0.5;
  };
  for (const node of recipe.nodes) {
    for (let cursor = node, depth = 0; cursor && depth < 256; cursor = byId.get(cursor.parent), depth++) {
      if (hiddenOwn(cursor)) {
        hidden.add(node.id);
        break;
      }
    }
  }
  return hidden;
}
