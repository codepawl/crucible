import { drawFor } from './part-display-draw.js';
import { inheritedFlagOwner, nodeUnrenderedCollectionId, unrenderedCollectionIds } from './scene-collections.js';

// The recipe a final render (a render job) draws: each node with properties.render false (src/part-display.js) becomes an empty
// transform node, so the scene is built as if that part were deleted. Ground placement, auto framing, the shadow and cascade
// fit, reflection probes and traced bounces all derive from the parts, so none of them can see the skipped part. Children stay
// where they are, because the node keeps its transform and parent. A recipe with no such node is returned as it is.

// The fields that place a node and keep its links; every field that makes a part (geometry, material, flags) is dropped.
const KEPT_FIELDS = ['id', 'translation', 'rotation', 'scale', 'pivot', 'parent', 'label', 'properties', 'relations', 'ports', 'collections', 'visible'];
// A track on a skipped node keeps what moves the node; a track of a surface property has nothing left to drive.
const KEPT_TRACK_PROPERTIES = new Set(['translation', 'rotation', 'scale', 'visible']);

const isSkippedInRender = node => drawFor(node, 'render') === 'skip';

function emptyNode(node) {
  return Object.fromEntries(KEPT_FIELDS.filter(field => node[field] !== undefined).map(field => [field, node[field]]));
}

function withoutSurfaceTracks(motion, skippedIds) {
  if (!motion?.tracks) return motion;
  const tracks = motion.tracks.filter(track => track.kind !== 'node' || !skippedIds.has(track.id) || KEPT_TRACK_PROPERTIES.has(track.property));
  return tracks.length === motion.tracks.length ? motion : { ...motion, tracks };
}

// Where a skipped node's ID may appear without needing its geometry: its own definition, as a parent, on a motion track, or in a
// collection. Anything else (a relation, a physics body, a particle emitter or surface, a light face) reads the real mesh.
const HARMLESS_PATHS = [/^nodes\.\d+\.(id|parent)$/, /^motion\.tracks\.\d+\.id$/, /^collections\./, /^environment\.(pointLights|spotLights)\.\d+\.parent$/];

// Only a field that names a node counts. A material, a label or a text that happens to equal the node's ID is not a reference.
const NODE_REFERENCE_KEY = /(^|\.)(node|nodes|surface|surfaces|parent|to|target|targets|part|parts|emitter|collider|colliders|anchor|follow|lookAt|from)(\.\d+)?$/;

function referencesTo(value, skippedIds, path = '', found = []) {
  if (typeof value === 'string') {
    if (skippedIds.has(value) && NODE_REFERENCE_KEY.test(path) && !HARMLESS_PATHS.some(pattern => pattern.test(path))) found.push({ id: value, path });
  } else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) referencesTo(inner, skippedIds, path ? `${path}.${key}` : key, found);
  }
  return found;
}

function refuseReferencedNodes(recipe, skippedNodes, reasonById) {
  const skippedIds = new Set(skippedNodes.map(node => node.id));
  const own = skippedNodes.filter(node => node.relations).map(node => ({ id: node.id, path: `nodes.${node.id}.relations` }));
  const others = referencesTo({ ...recipe, nodes: recipe.nodes.map(node => (skippedIds.has(node.id) ? { id: node.id } : node)) }, skippedIds);
  const [first] = [...own, ...others];
  if (!first) return;
  const owner = reasonById.get(first.id);
  if (owner) {
    throw new RangeError(`Node "${first.id}" is skipped in renders by collection "${owner.id}", and ${first.path} still needs its mesh, so the final render cannot leave it out. Remove that reference, hide the collection with visible: false, or set render back to true on "${owner.id}", then submit again.`);
  }
  throw new RangeError(`Node "${first.id}" has render: false, and ${first.path} still needs its mesh, so the final render cannot leave it out. Remove that reference, or hide the node with visible: false, or set render back to true, then submit again.`);
}

/** The recipe to build for a final render: the same object when no node or collection has render false. */
export function recipeForFinalRender(recipe) {
  const nodes = recipe?.nodes;
  if (!Array.isArray(nodes)) return recipe;
  const unrenderedIds = unrenderedCollectionIds(recipe.collections);
  const hasOwnSkip = nodes.some(isSkippedInRender);
  if (!hasOwnSkip && unrenderedIds.size === 0) return recipe;
  const nodesById = unrenderedIds.size > 0 ? new Map(nodes.map(node => [node.id, node])) : undefined;
  const reasonById = new Map();
  const skippedNodes = [];
  for (const node of nodes) {
    if (isSkippedInRender(node)) {
      reasonById.set(node.id, null);
      skippedNodes.push(node);
      continue;
    }
    const collectionId = nodeUnrenderedCollectionId(node, unrenderedIds, nodesById);
    if (!collectionId) continue;
    reasonById.set(node.id, inheritedFlagOwner(recipe.collections, collectionId, 'render') ?? { id: collectionId });
    skippedNodes.push(node);
  }
  if (skippedNodes.length === 0) return recipe;
  refuseReferencedNodes(recipe, skippedNodes, reasonById);
  const result = { ...recipe, nodes: nodes.map(node => (reasonById.has(node.id) ? emptyNode(node) : node)) };
  if (recipe.motion) result.motion = withoutSurfaceTracks(recipe.motion, new Set(reasonById.keys()));
  return result;
}
