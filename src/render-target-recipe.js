import { drawFor } from './part-display-draw.js';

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

/** The recipe to build for a final render: the same object when no node has render false. */
export function recipeForFinalRender(recipe) {
  const nodes = recipe?.nodes;
  if (!Array.isArray(nodes) || !nodes.some(isSkippedInRender)) return recipe;
  const skippedIds = new Set(nodes.filter(isSkippedInRender).map(node => node.id));
  const result = { ...recipe, nodes: nodes.map(node => (skippedIds.has(node.id) ? emptyNode(node) : node)) };
  if (recipe.motion) result.motion = withoutSurfaceTracks(recipe.motion, skippedIds);
  return result;
}
