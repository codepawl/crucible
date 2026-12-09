import { invalidField } from './field-error.js';
import { bakeHighToLowMaps } from './mesh-map-bake.js';
import { descriptorOf } from './agent-texture-set.js';

// A material's `bakeFrom` bakes a detailed geometry of the recipe onto the part that draws the material, so the low mesh keeps the
// detail as a normal map, an occlusion map and a curvature map. Loads on demand (agent-scene-modules.js, marker "bakeFrom").
// Both meshes are read in their own object space, so a low copy of the high mesh (a retopo result) lines up with it.

const FLAT_NORMAL_BYTE = 128;

const bakesByLowGeometry = new WeakMap();
const viewsByLowGeometry = new WeakMap();

function innerMap(outer, key, create) {
  let inner = outer.get(key);
  if (!inner) {
    inner = create();
    outer.set(key, inner);
  }
  return inner;
}

function bakeKey(bakeFrom) {
  return JSON.stringify([bakeFrom.maps, bakeFrom.resolution, bakeFrom.cage ?? null]);
}

function highGeometryOf(bakeFrom, geometries) {
  const high = geometries.get(bakeFrom.geometry);
  if (high) return high;
  const known = [...geometries.keys()].join(', ');
  throw invalidField('bakeFrom.geometry', bakeFrom.geometry, `the id of a geometry in the recipe (${known || 'none yet'}); add the detailed geometry, or name it here`);
}

function requireUvs(low, nodeId) {
  if (!low.uvs) {
    throw invalidField('bakeFrom', nodeId, `a low mesh with UVs; node ${nodeId} has none, so add UVs to its geometry (a uv mesh edit) before baking onto it`);
  }
}

// A flat bake means the rays met nothing, or only a surface as plain as the low one; it says so instead of drawing a blank map.
function isFlatNormalMap(map) {
  for (let offset = 0; offset < map.data.length; offset += 4) {
    if (Math.abs(map.data[offset] - FLAT_NORMAL_BYTE) > 1 || Math.abs(map.data[offset + 1] - FLAT_NORMAL_BYTE) > 1) return false;
  }
  return true;
}

function bakeOnce(low, high, bakeFrom) {
  const started = performance.now();
  const maps = bakeHighToLowMaps(low, high, { maps: bakeFrom.maps, resolution: bakeFrom.resolution, cage: bakeFrom.cage });
  if (maps.hitTexels === 0 || (maps.normal && isFlatNormalMap(maps.normal))) {
    throw new Error(`The bake from ${bakeFrom.geometry} found no detail: the detailed mesh is out of reach of the low mesh. Move the two meshes so they overlap, raise bakeFrom.cage, or pick the right geometry, then bake again.`);
  }
  return Object.freeze({ ...maps, milliseconds: Math.round(performance.now() - started) });
}

/** The maps of `bakeFrom` for one low geometry, baked once per pair of geometries and options so a rebuild reuses them. */
export function bakedDetailMaps(bakeFrom, low, high) {
  const bakes = innerMap(bakesByLowGeometry, low, () => new WeakMap());
  const options = innerMap(bakes, high, () => new Map());
  const key = bakeKey(bakeFrom);
  if (!options.has(key)) options.set(key, bakeOnce(low, high, bakeFrom));
  return options.get(key);
}

function definePassThrough(output, material) {
  for (const field of Object.keys(material)) {
    Object.defineProperty(output, field, { enumerable: true, configurable: true, get: () => material[field] });
  }
}

/**
 * The material a part of `low` renders with when the material sets `bakeFrom`: the material itself with its normalMap and
 * occlusionMap taken from the baked detail, and `bakedDetail` reporting what was baked. `geometries` maps recipe geometry ids to
 * geometry. Bakes when the part is built, so a missing UV set, an unknown geometry or a high mesh out of reach fails there.
 */
export function bakedDetailView(material, low, nodeId, geometries) {
  const { bakeFrom } = material;
  requireUvs(low, nodeId);
  const maps = bakedDetailMaps(bakeFrom, low, highGeometryOf(bakeFrom, geometries));
  const views = innerMap(viewsByLowGeometry, low, () => new WeakMap());
  const remembered = views.get(material);
  if (remembered?.maps === maps) return remembered.view;
  const output = {};
  definePassThrough(output, material);
  const descriptors = {
    normalMap: maps.normal && descriptorOf(maps.normal, 'linear'),
    occlusionMap: maps.ao && descriptorOf(maps.ao, 'linear'),
    curvatureMap: maps.curvature && descriptorOf(maps.curvature, 'linear'),
  };
  for (const [field, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(output, field, { enumerable: true, configurable: true, value: descriptor });
  }
  const report = Object.freeze({ from: bakeFrom.geometry, maps: bakeFrom.maps, resolution: bakeFrom.resolution, hitTexels: maps.hitTexels, milliseconds: maps.milliseconds });
  Object.defineProperty(output, 'bakedDetail', { enumerable: true, configurable: true, value: report });
  const view = Object.freeze(output);
  views.set(material, { maps, view });
  return view;
}
