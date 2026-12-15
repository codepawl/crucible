import { invalidField } from './field-error.js';
import { bakeHighToLowMaps } from './mesh-map-bake.js';
import { descriptorOf, normalizeBakeFrom } from './agent-texture-set.js';

export { normalizeBakeFrom };

// A material's `bakeFrom` bakes a detailed geometry of the recipe (or an edited imported part's own unedited source) onto
// the part that draws the material, so the low mesh keeps the detail as normal, occlusion, curvature and carried colour
// maps. Loads on demand (agent-scene-modules.js, marker "bakeFrom"). Both meshes are read in their own object space, so
// a low copy of the high mesh (a retopo result) lines up with it.

const FLAT_NORMAL_BYTE = 128;
const DETAIL_FOUND_SHARE = 0.9;
const NO_SOURCE_TEXTURE = Object.freeze({});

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

function fromLabelOf(bakeFrom) {
  return bakeFrom.source ? 'source' : bakeFrom.geometry;
}

function highGeometryOf(bakeFrom, geometries, nodeId, context) {
  if (bakeFrom.source) {
    if (context?.sourceGeometry) return context.sourceGeometry;
    throw invalidField('bakeFrom.source', true, `an edited imported part; node ${nodeId} has no unedited imported source mesh, so pass bakeFrom.geometry with the id of a detailed geometry in the recipe`);
  }
  if (context?.sourceGeometry) return context.sourceGeometry;
  const high = geometries?.get(bakeFrom.geometry);
  if (high) return high;
  const known = geometries ? [...geometries.keys()].join(', ') : '';
  throw invalidField('bakeFrom.geometry', bakeFrom.geometry, `the id of a geometry in the recipe (${known || 'none yet'}); add the detailed geometry, or name it here`);
}

function requireUvs(low, nodeId) {
  if (!low.uvs) {
    throw invalidField('bakeFrom', nodeId, `a low mesh with UVs; node ${nodeId} has none, so add UVs to its geometry (a uv mesh edit) before baking onto it`);
  }
}

function readImagePixels(image, label) {
  if (image?.compressed) {
    throw invalidField(label, 'a GPU-compressed texture', 'an RGBA8 PNG or JPEG colour texture; GPU-compressed (KTX2) textures cannot be sampled on the CPU');
  }
  if (image?.data && image.width > 0 && image.height > 0 && image.data.length >= image.width * image.height * 4) {
    const expected = image.width * image.height * 4;
    const data = image.data.length === expected ? image.data : image.data.subarray(0, expected);
    return { width: image.width, height: image.height, data };
  }
  if (image?.width > 0 && image?.height > 0 && typeof OffscreenCanvas === 'function') {
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    const read = context.getImageData(0, 0, image.width, image.height);
    return { width: read.width, height: read.height, data: read.data };
  }
  throw invalidField(label, 'an unreadable colour image', 'a decoded RGBA8 image ({ width, height, data }) on the source material');
}

function sourceMaterialFor(bakeFrom, context, materials) {
  if (context?.sourceMaterial) return context.sourceMaterial;
  const nodes = context?.nodes;
  const materialMap = materials ?? context?.materials;
  if (!nodes || !materialMap || !bakeFrom.geometry) return null;
  for (const candidate of nodes) {
    if (candidate.geometry !== bakeFrom.geometry) continue;
    const handle = materialMap.get(candidate.material);
    const output = handle?.output ?? handle;
    if (output?.map?.image) return output;
  }
  return null;
}

function sourceTextureFor(bakeFrom, high, context, materials) {
  if (!bakeFrom.maps.includes('color')) return null;
  const label = fromLabelOf(bakeFrom);
  if (!high.uvs) {
    throw invalidField('bakeFrom.maps', 'color', `a high mesh with UVs; ${label} has none, so add UVs to it or remove "color" from bakeFrom.maps`);
  }
  const sourceMaterial = sourceMaterialFor(bakeFrom, context, materials);
  if (!sourceMaterial?.map?.image) {
    throw invalidField('bakeFrom.maps', 'color', `a high mesh whose material carries a colour texture (colorMap or an imported asset texture); ${label} has none, so give it one or remove "color" from bakeFrom.maps`);
  }
  return readImagePixels(sourceMaterial.map.image, `bakeFrom (${label} colour texture)`);
}

// A flat bake means the rays met nothing, or only a surface as plain as the low one; it says so instead of drawing a blank map.
function isFlatNormalMap(map) {
  for (let offset = 0; offset < map.data.length; offset += 4) {
    if (Math.abs(map.data[offset] - FLAT_NORMAL_BYTE) > 1 || Math.abs(map.data[offset + 1] - FLAT_NORMAL_BYTE) > 1) return false;
  }
  return true;
}

// The bake counts the share of rays that hit (0 on an open texel); the renderer and glTF read occlusion as 1 = unoccluded.
function unoccludedShare(map) {
  const data = new Uint8ClampedArray(map.data.length);
  for (let offset = 0; offset < data.length; offset += 4) {
    for (let channel = 0; channel < 3; channel++) data[offset + channel] = 255 - map.data[offset + channel];
    data[offset + 3] = map.data[offset + 3];
  }
  return Object.freeze({ width: map.width, height: map.height, data });
}

function bakeOnce(low, high, bakeFrom, sourceTexture) {
  const started = performance.now();
  const label = fromLabelOf(bakeFrom);
  const highInput = bakeFrom.maps.includes('color') ? { ...high, texture: sourceTexture } : high;
  const maps = bakeHighToLowMaps(low, highInput, { maps: bakeFrom.maps, resolution: bakeFrom.resolution, cage: bakeFrom.cage });
  if (maps.hitTexels === 0) {
    throw new Error(`The bake from ${label} found no detail: the detailed mesh is out of reach of the low mesh. Move the two meshes so they overlap, raise bakeFrom.cage, or pick the right geometry, then bake again.`);
  }
  if (maps.normal && isFlatNormalMap(maps.normal)) {
    throw new Error(`The bake from ${label} found nothing to bake: its shape matches the low mesh, so every normal stays flat. Use a high mesh with more detail than the low one.`);
  }
  const baked = { ...maps, milliseconds: Math.round(performance.now() - started) };
  if (baked.ao) baked.ao = unoccludedShare(baked.ao);
  return Object.freeze(baked);
}

function detailNote(maps, from) {
  if (maps.hitTexels >= maps.coveredTexels * DETAIL_FOUND_SHARE) return undefined;
  return `Only ${maps.hitTexels} of ${maps.coveredTexels} covered texels found detail on ${from}: the rest sit out of reach of the low mesh and stay flat. Raise bakeFrom.cage or line the two meshes up.`;
}

/** The maps of `bakeFrom` for one low geometry, baked once per pair of geometries, texture and options so a rebuild reuses them. */
export function bakedDetailMaps(bakeFrom, low, high, sourceTexture = null) {
  const bakes = innerMap(bakesByLowGeometry, low, () => new WeakMap());
  const byTexture = innerMap(bakes, high, () => new WeakMap());
  const textureKey = sourceTexture?.data ?? NO_SOURCE_TEXTURE;
  const options = innerMap(byTexture, textureKey, () => new Map());
  const key = bakeKey(bakeFrom);
  if (!options.has(key)) options.set(key, bakeOnce(low, high, bakeFrom, sourceTexture));
  return options.get(key);
}

function definePassThrough(output, material) {
  for (const field of Object.keys(material)) {
    Object.defineProperty(output, field, { enumerable: true, configurable: true, get: () => material[field] });
  }
}

/**
 * The material a part of `low` renders with when the material sets `bakeFrom`: the material itself with its normalMap,
 * occlusionMap, curvatureMap and carried colour `map` taken from the baked detail, and `bakedDetail` reporting what was
 * baked. `geometries` maps recipe geometry ids to geometry; `context` supplies recipe nodes/materials or an imported
 * part's unedited source geometry and material. Bakes when the part is built, so a missing UV set, an unknown geometry
 * or a high mesh out of reach fails there.
 */
export function bakedDetailView(material, low, nodeId, geometries, context = {}, materials = undefined) {
  const bakeFrom = context?.bakeFrom ?? material.bakeFrom;
  requireUvs(low, nodeId);
  const high = highGeometryOf(bakeFrom, geometries, nodeId, context);
  const label = fromLabelOf(bakeFrom);
  if (high === low) {
    throw invalidField(bakeFrom.source ? 'bakeFrom.source' : 'bakeFrom.geometry', bakeFrom.source ? true : bakeFrom.geometry, `a different, more detailed mesh: node ${nodeId} already draws ${label}, so the bake would read the mesh it bakes onto`);
  }
  const sourceTexture = sourceTextureFor(bakeFrom, high, context, materials);
  const maps = bakedDetailMaps(bakeFrom, low, high, sourceTexture);
  const views = innerMap(viewsByLowGeometry, low, () => new WeakMap());
  const remembered = views.get(material);
  if (remembered?.maps === maps) return remembered.view;
  const output = {};
  definePassThrough(output, material);
  const descriptors = {
    map: maps.color && descriptorOf(maps.color, 'srgb'),
    normalMap: maps.normal && descriptorOf(maps.normal, 'linear'),
    occlusionMap: maps.ao && descriptorOf(maps.ao, 'linear'),
    curvatureMap: maps.curvature && descriptorOf(maps.curvature, 'linear'),
  };
  for (const [field, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(output, field, { enumerable: true, configurable: true, value: descriptor });
  }
  const note = detailNote(maps, label);
  const report = Object.freeze({ from: label, maps: bakeFrom.maps, resolution: bakeFrom.resolution, hitTexels: maps.hitTexels, coveredTexels: maps.coveredTexels, milliseconds: maps.milliseconds, ...(note ? { note } : {}) });
  if (context?.bakeFrom) Object.defineProperty(output, 'bakeFrom', { enumerable: true, configurable: true, value: bakeFrom });
  Object.defineProperty(output, 'bakedDetail', { enumerable: true, configurable: true, value: report });
  const view = Object.freeze(output);
  views.set(material, { maps, view });
  return view;
}
