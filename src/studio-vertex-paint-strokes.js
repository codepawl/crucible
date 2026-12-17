// Vertex colour strokes dragged in the viewport (#3875): each drag becomes one `vertex_color` mesh edit with a `brush`
// (mesh-vertex-brush.js), written through the scene's operations so it is one undo step and saved with the recipe. The
// colours live on the mesh as its corner attribute "color", the one a vertex_color edit, a GLB export and the renderer use.
import { MAX_MESH_EDITS } from './mesh-operations.js';
import { CONVERTIBLE_PRIMITIVES, planOwnMesh } from './studio-own-mesh.js';
import { hexToLinearRgb } from './studio-controller.js';

const COLOR_PRECISION = 10000;
export const VERTEX_COLOR_DEFAULT = Object.freeze([1, 1, 1]);

function refusal(message) {
  return { ok: false, message };
}

function geometryOfNode(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const geometry = recipe.geometries.find(candidate => candidate.id === node?.geometry);
  return { node, geometry };
}

function isBrushEdit(edit) {
  return edit?.op === 'vertex_color' && edit.brush !== undefined;
}

/** How many vertex colour strokes the geometry of a node holds. */
export function vertexStrokeCount(recipe, nodeId) {
  const { geometry } = geometryOfNode(recipe, nodeId);
  return (geometry?.edits ?? []).filter(isBrushEdit).length;
}

/** The brush edit a drag is stored as: the stroke's points, brush and optional modes, with the colour in linear RGB. */
export function vertexBrushEdit(stroke) {
  const color = hexToLinearRgb(stroke.color).map(channel => Math.round(channel * COLOR_PRECISION) / COLOR_PRECISION);
  const { points, radius, strength, hardness, blend, symmetry, projection, direction } = stroke;
  const brush = { points, radius, strength, hardness, color };
  if (blend && blend !== 'normal') brush.blend = blend;
  if (symmetry?.length) brush.symmetry = symmetry;
  if (projection === 'surface' || projection === 'camera') {
    brush.projection = projection;
    if (direction) brush.direction = direction;
  }
  return { op: 'vertex_color', brush };
}

/**
 * The scene operations that add one vertex colour stroke to the mesh of a node, or `{ ok: false, message }` saying what to do
 * instead. A shape becomes a mesh of its own first, and a mesh other objects use is copied, so painting one leaves the others.
 */
export function planVertexPaintStroke(recipe, nodeId, stroke) {
  const { node, geometry } = geometryOfNode(recipe, nodeId);
  if (!node || !geometry) return refusal('Select an object with a mesh to paint on.');
  if (geometry.type !== 'mesh' && !CONVERTIBLE_PRIMITIVES.has(geometry.type)) {
    return refusal(`A ${geometry.type} has no vertices to colour. Paint a mesh or a basic shape instead.`);
  }
  if (geometry.stack?.length) {
    return refusal('This mesh has modifiers, so a stroke on the result would land on a different mesh. Apply its modifiers, then paint again.');
  }
  const holds = geometry.type === 'mesh' ? (geometry.edits ?? []).length : 0;
  if (holds >= MAX_MESH_EDITS) {
    return refusal(`This mesh holds ${MAX_MESH_EDITS} edits, the most one mesh takes, so this stroke was not added. Undo an edit to make room.`);
  }
  const own = planOwnMesh(recipe, nodeId);
  return {
    ok: true,
    strokeCount: vertexStrokeCount(recipe, nodeId) + 1,
    operations: [...own.operations, { type: 'edit-mesh', geometry: own.geometryId, edits: [vertexBrushEdit(stroke)] }],
  };
}

function isWhite(color) {
  return (color ?? VERTEX_COLOR_DEFAULT).every(channel => channel === 1);
}

/** The one calm line the panel shows when the material's tint changes how painted colours look, or null when they show as painted. */
export function vertexColorNote(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const material = recipe.materials.find(candidate => candidate.id === node?.material);
  if (!material || isWhite(material.color)) return null;
  return 'This material tints vertex colors, so painted colors show multiplied by it.';
}

function uniqueMaterialId(recipe, baseId) {
  const taken = new Set(recipe.materials.map(material => material.id));
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${baseId}-white${suffix > 1 ? suffix : ''}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The scene operations that set a node's material tint to white; a material several nodes share is copied first. */
export function planWhiteTint(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const material = recipe.materials.find(candidate => candidate.id === node?.material);
  if (!material) return [];
  const sharers = recipe.nodes.filter(candidate => candidate.material === material.id);
  if (sharers.length < 2) return [{ type: 'set-material', id: material.id, color: [1, 1, 1] }];
  const copyId = uniqueMaterialId(recipe, material.id);
  const { id: _id, ...fields } = material;
  return [{ type: 'add-material', material: { ...fields, color: [1, 1, 1], id: copyId } }, { type: 'set-node', id: nodeId, material: copyId }];
}
