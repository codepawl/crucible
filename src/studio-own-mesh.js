// Giving a node a mesh geometry of its own, shared by edit mode (studio-mesh-edit.js) and the modifier panel
// (studio-modifier-panel.js): both write to a geometry that no other object may use, and neither can write to a plain shape.

// The shapes of the Add menu's Mesh group turn into a mesh on the first Tab or the first modifier. A box and a cylinder lose their bevel
// on the way: as a mesh the bevel is hundreds of tiny faces (a box of 6 faces becomes 1,482), which nobody can pick one by one. A written 0
// is needed: without a bevel field the shape builds with its default one.
// A plane is written back by the recipe as a grid.
export const CONVERTIBLE_PRIMITIVES = new Set(['plane', 'grid', 'box', 'circle', 'sphere', 'icoSphere', 'cylinder', 'cone', 'torus']);
const PRIMITIVES_WITHOUT_BEVEL = new Set(['box', 'cylinder']);
const SCALE_IDENTITY_TOLERANCE = 1e-12;

/** True when a recipe node carries either a shared `geometry` reference or an inline v2 `geo` descriptor. */
export function nodeHasGeometry(node) {
  return Boolean(node && (node.geometry !== undefined || (node.geo !== undefined && node.geo !== null)));
}

/** Resolves a node's geometry descriptor from inline `node.geo` (schemaVersion 2) or `recipe.geometries[]`. */
export function nodeGeometrySpec(recipe, node) {
  if (!node) return null;
  if (node.geo !== undefined && node.geo !== null) return node.geo;
  return (recipe?.geometries ?? []).find(candidate => candidate.id === node.geometry) ?? null;
}

function resolveBoxDimensions(spec) {
  let width = 1;
  let height = 1;
  let depth = 1;
  if (typeof spec.size === 'number') {
    width = spec.size;
    height = spec.size;
    depth = spec.size;
  } else if (Array.isArray(spec.size)) {
    [width, height, depth] = spec.size;
  }
  if (spec.width !== undefined) width = spec.width;
  if (spec.height !== undefined) height = spec.height;
  if (spec.depth !== undefined) depth = spec.depth;
  return [width, height, depth];
}

function resolveTwoDimensions(spec, firstKey, secondKey) {
  let first = 1;
  let second = 1;
  if (typeof spec.size === 'number') {
    first = spec.size;
    second = spec.size;
  } else if (Array.isArray(spec.size)) {
    [first, second] = spec.size;
  }
  if (spec[firstKey] !== undefined) first = spec[firstKey];
  if (spec[secondKey] !== undefined) second = spec[secondKey];
  return [first, second];
}

function buildScaledMesh(base, scale, rotation = null) {
  const needsScale = scale.some(factor => Math.abs(factor - 1) > SCALE_IDENTITY_TOLERANCE);
  if (!needsScale && !rotation) return { type: 'mesh', base };
  const edit = { op: 'transform_selection', select: { all: true }, pivot: [0, 0, 0] };
  if (needsScale) edit.scale = scale;
  if (rotation) edit.rotation = rotation;
  return { type: 'mesh', base, edits: [edit] };
}

function v2PrimitiveToMesh(spec, keepBevel) {
  switch (spec.type) {
    case 'box': {
      const [width, height, depth] = resolveBoxDimensions(spec);
      const rawBevel = keepBevel ? (spec.bevel ?? 0) : 0;
      const minSide = Math.min(width, height, depth);
      const unitBevel = rawBevel > 0 && rawBevel / minSide < 0.5 ? rawBevel / minSide : 0;
      const base = { type: 'box', bevel: unitBevel };
      if (unitBevel > 0 && spec.subdivisions !== undefined) base.subdivisions = spec.subdivisions;
      return buildScaledMesh(base, [width, height, depth]);
    }
    case 'cylinder': {
      const radius = spec.radius ?? 0.5;
      const height = spec.height ?? 1;
      const rawBevel = keepBevel ? (spec.bevel ?? 0) : 0;
      const maxExtent = Math.max(radius, height);
      const unitBevel = rawBevel > 0 && rawBevel / maxExtent <= 0.5 ? rawBevel / maxExtent : 0;
      const base = { type: 'cylinder', segments: spec.segments ?? 64, bevel: unitBevel };
      if (unitBevel > 0 && spec.bevelSegments !== undefined) base.bevelSegments = spec.bevelSegments;
      return buildScaledMesh(base, [radius, height, radius]);
    }
    case 'sphere': {
      const radius = spec.radius ?? 0.5;
      const diameter = Array.isArray(spec.size) ? spec.size : [radius * 2, radius * 2, radius * 2];
      const base = { type: 'sphere', segments: spec.segments ?? 64, rings: spec.rings ?? 40 };
      return buildScaledMesh(base, [diameter[0] / 2, diameter[1] / 2, diameter[2] / 2]);
    }
    case 'icoSphere': {
      const radius = spec.radius ?? 0.5;
      const base = { type: 'icoSphere', subdivisions: spec.subdivisions ?? 2 };
      return buildScaledMesh(base, [radius, radius, radius]);
    }
    case 'cone': {
      const radiusTop = spec.radiusTop ?? 0;
      const radiusBottom = spec.radiusBottom ?? 0.5;
      const height = spec.height ?? 1;
      const base = { type: 'cone', radiusTop, radiusBottom, segments: spec.segments ?? 64 };
      return buildScaledMesh(base, [1, height, 1]);
    }
    case 'torus': {
      const radius = spec.radius ?? 0.5;
      const tubeRadius = spec.tubeRadius ?? Math.min(0.08, radius * 0.5);
      const base = { type: 'torus', tubeRadius: tubeRadius / radius, segments: spec.segments ?? 96, sides: spec.sides ?? 24 };
      if (spec.arc !== undefined) base.arc = spec.arc;
      if (spec.start !== undefined) base.start = spec.start;
      return buildScaledMesh(base, [radius, radius, radius]);
    }
    case 'circle': {
      const radius = spec.radius ?? 0.5;
      const innerRadius = spec.innerRadius ?? 0;
      const base = { type: 'circle', segments: spec.segments ?? 64, innerRadius: innerRadius / radius };
      return buildScaledMesh(base, [radius, radius, 1]);
    }
    case 'grid': {
      const [width, height] = resolveTwoDimensions(spec, 'width', 'height');
      const base = { type: 'grid', segments: spec.segments ?? 16 };
      return buildScaledMesh(base, [width, height, 1]);
    }
    case 'plane': {
      const [width, depth] = resolveTwoDimensions(spec, 'width', 'depth');
      const base = { type: 'grid', segments: spec.segments ?? 1 };
      return buildScaledMesh(base, [width, depth, 1], { axis: [1, 0, 0], angle: -Math.PI / 2 });
    }
    default:
      return null;
  }
}

/** The mesh geometry a shape becomes: its own description as the base, or null for a geometry that is no such shape. */
export function meshGeometryOfPrimitive(geometrySpec, { schemaVersion = 1, keepBevel = false } = {}) {
  if (!geometrySpec || !CONVERTIBLE_PRIMITIVES.has(geometrySpec.type)) return null;
  if (schemaVersion === 2) return v2PrimitiveToMesh(geometrySpec, keepBevel);
  const { id, ...base } = structuredClone(geometrySpec);
  if (!keepBevel && PRIMITIVES_WITHOUT_BEVEL.has(base.type)) base.bevel = 0;
  return { type: 'mesh', base };
}

export function uniqueGeometryId(recipe, wanted) {
  const taken = new Set((recipe?.geometries ?? []).map(geometry => geometry.id));
  let candidate = wanted;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${wanted}-${suffix}`;
  return candidate;
}

/**
 * The scene operations that make the geometry of `nodeId` a mesh no other node uses, and that mesh's id. A geometry another node
 * uses is copied: the edit log and the stack belong to the geometry, so the twin would change too. A shape becomes the mesh of its own
 * description, and the shape itself goes when nothing else uses it. Inline v2 `node.geo` geometries hoist into `geometries[]` with their
 * exact meter dimensions preserved and clear `geo: null` on the node. A node that already owns a shared-table mesh needs no operation.
 */
export function planOwnMesh(recipe, nodeId, { keepBevel = false } = {}) {
  const node = (recipe?.nodes ?? []).find(candidate => candidate.id === nodeId);
  if (!node) {
    throw new RangeError(`Unknown node "${String(nodeId)}".`);
  }
  const hasInlineGeo = node.geo !== undefined && node.geo !== null;
  const spec = nodeGeometrySpec(recipe, node);
  if (!spec) {
    throw new RangeError(`Node "${nodeId}" has no geometry to convert to a mesh.`);
  }
  const sharing = !hasInlineGeo && (recipe.nodes ?? []).filter(candidate => candidate.geometry === node.geometry).length > 1;
  const converted = meshGeometryOfPrimitive(spec, { schemaVersion: recipe.schemaVersion ?? 1, keepBevel });
  if (!hasInlineGeo && !sharing && !converted) return { operations: [], geometryId: spec.id };
  const wantedId = hasInlineGeo
    ? `${nodeId}-mesh`
    : (converted ? `${spec.id}-mesh` : `${spec.id}-${nodeId}`);
  const ownId = uniqueGeometryId(recipe, wantedId);
  const ownGeometry = converted ?? structuredClone(spec);
  delete ownGeometry.id;
  const setNodeOp = hasInlineGeo
    ? { type: 'set-node', id: nodeId, geo: null, geometry: ownId }
    : { type: 'set-node', id: nodeId, geometry: ownId };
  const operations = [{ type: 'add-geometry', geometry: { ...ownGeometry, id: ownId } }, setNodeOp];
  if (!hasInlineGeo && converted && !sharing) operations.push({ type: 'remove-geometry', id: spec.id });
  return { operations, geometryId: ownId };
}
