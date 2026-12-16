import { invalidField } from './field-error.js';
import { bakeHighToLowMaps, createSurfaceIndex, meshExtent, prepareSurface, triangleCorners, triangleNormals } from './mesh-map-bake.js';
import { bakeHighMeshMaps, CHANNEL_MAP_NAMES, DEFAULT_MATERIAL } from './mesh-map-bake-channels.js';
import { packOrmTexture } from './game-ready-pack.js';
import { descriptorOf, normalizeBakeFrom, repackMetallicRoughness } from './agent-texture-set.js';

export { normalizeBakeFrom };

// A material's `bakeFrom` bakes one or more detailed geometries of the recipe (or an edited imported part's own unedited
// source) onto the part that draws the material, so the low mesh keeps the detail as normal, occlusion, curvature, packed
// ORM, channel and carried colour maps. Loads on demand (agent-scene-modules.js, marker "bakeFrom"). Both meshes are read
// in their own object space, so a low copy of the high mesh (a retopo result) lines up with it.

const FLAT_NORMAL_BYTE = 128;
const DETAIL_FOUND_SHARE = 0.9;
const NO_SOURCE_TEXTURE = Object.freeze({});
const CHANNEL_MAP_SET = new Set(CHANNEL_MAP_NAMES);
const DEFAULT_CHANNEL_BLEED = 4;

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

function clampUnit(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function clampColor(value, fallback) {
  if (!Array.isArray(value) || value.length < 3) return [...fallback];
  return [clampUnit(value[0], fallback[0]), clampUnit(value[1], fallback[1]), clampUnit(value[2], fallback[2])];
}

function channelMaterialOf(sourceMaterial) {
  if (!sourceMaterial || typeof sourceMaterial !== 'object') {
    return {
      color: [...DEFAULT_MATERIAL.color],
      roughness: DEFAULT_MATERIAL.roughness,
      metallic: DEFAULT_MATERIAL.metallic,
      emissionColor: [...DEFAULT_MATERIAL.emissionColor],
    };
  }
  const color = clampColor(sourceMaterial.color, DEFAULT_MATERIAL.color);
  const emissionStrength = typeof sourceMaterial.emission === 'number' && Number.isFinite(sourceMaterial.emission) ? Math.max(0, sourceMaterial.emission) : 0;
  const rawEmission = sourceMaterial.emissiveColor ?? (emissionStrength > 0 ? color : DEFAULT_MATERIAL.emissionColor);
  const emissionColor = emissionStrength > 0
    ? clampColor(rawEmission.map(channel => channel * emissionStrength), DEFAULT_MATERIAL.emissionColor)
    : clampColor(sourceMaterial.emissiveColor, DEFAULT_MATERIAL.emissionColor);
  return {
    color,
    roughness: clampUnit(sourceMaterial.roughness, DEFAULT_MATERIAL.roughness),
    metallic: clampUnit(sourceMaterial.metallic, DEFAULT_MATERIAL.metallic),
    emissionColor,
  };
}

function bakeKey(bakeFrom, extraKey = '') {
  return JSON.stringify([
    bakeFrom.maps,
    bakeFrom.resolution,
    bakeFrom.cage ?? null,
    bakeFrom.rayDistance ?? null,
    bakeFrom.bleed ?? null,
    bakeFrom.rays ?? null,
    bakeFrom.seed ?? null,
    bakeFrom.heightRange ?? null,
    bakeFrom.idBy ?? null,
    extraKey,
  ]);
}

function fromLabelOf(bakeFrom) {
  if (bakeFrom.source) return 'source';
  if (bakeFrom.geometries) return bakeFrom.geometries.join(', ');
  return bakeFrom.geometry;
}

function sourceMaterialForGeometry(geometryId, context, materials) {
  if (context?.sourceMaterials?.has(geometryId)) return context.sourceMaterials.get(geometryId);
  if (context?.sourceMaterial && !context?.sourceMaterials) return context.sourceMaterial;
  const nodes = context?.nodes;
  const materialMap = materials ?? context?.materials;
  if (!nodes || !materialMap || !geometryId) return null;
  for (const candidate of nodes) {
    if (candidate.geometry !== geometryId) continue;
    const handle = materialMap.get(candidate.material);
    const output = handle?.output ?? handle;
    if (output) return output;
  }
  return null;
}

function highEntriesOf(bakeFrom, geometries, nodeId, context, materials) {
  if (bakeFrom.source) {
    if (!context?.sourceGeometry) {
      throw invalidField('bakeFrom.source', true, `an edited imported part; node ${nodeId} has no unedited imported source mesh, so pass bakeFrom.geometry with the id of a detailed geometry in the recipe`);
    }
    return [{ id: 'source', geometry: context.sourceGeometry, material: context.sourceMaterial ?? null }];
  }
  if (bakeFrom.geometries) {
    const known = geometries ? [...geometries.keys()].join(', ') : '';
    return bakeFrom.geometries.map(id => {
      const high = geometries?.get(id);
      if (!high) {
        throw invalidField('bakeFrom.geometries', id, `the id of a geometry in the recipe (${known || 'none yet'}); add the detailed geometry, or name it here`);
      }
      return { id, geometry: high, material: sourceMaterialForGeometry(id, context, materials) };
    });
  }
  if (context?.sourceGeometry) {
    return [{ id: bakeFrom.geometry, geometry: context.sourceGeometry, material: context.sourceMaterial ?? null }];
  }
  const high = geometries?.get(bakeFrom.geometry);
  if (!high) {
    const known = geometries ? [...geometries.keys()].join(', ') : '';
    throw invalidField('bakeFrom.geometry', bakeFrom.geometry, `the id of a geometry in the recipe (${known || 'none yet'}); add the detailed geometry, or name it here`);
  }
  return [{ id: bakeFrom.geometry, geometry: high, material: sourceMaterialForGeometry(bakeFrom.geometry, context, materials) }];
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

function sourceTextureForEntry(entry, required) {
  if (!entry.geometry.uvs) {
    if (!required) return null;
    throw invalidField('bakeFrom.maps', 'color', `a high mesh with UVs; ${entry.id} has none, so add UVs to it or remove "color" from bakeFrom.maps`);
  }
  if (!entry.material?.map?.image) {
    if (!required) return null;
    throw invalidField('bakeFrom.maps', 'color', `a high mesh whose material carries a colour texture (colorMap or an imported asset texture); ${entry.id} has none, so give it one or remove "color" from bakeFrom.maps`);
  }
  return readImagePixels(entry.material.map.image, `bakeFrom (${entry.id} colour texture)`);
}

function mergeHighGeometries(entries) {
  if (entries.length === 1) return entries[0].geometry;
  let totalVertices = 0;
  let totalIndices = 0;
  const allHaveNormals = entries.every(entry => entry.geometry.normals instanceof Float32Array && entry.geometry.normals.length === entry.geometry.positions.length);
  const cornerLists = entries.map(entry => triangleCorners(entry.geometry));
  for (let index = 0; index < entries.length; index++) {
    totalVertices += entries[index].geometry.positions.length / 3;
    totalIndices += cornerLists[index].length;
  }
  const positions = new Float32Array(totalVertices * 3);
  const indices = new Uint32Array(totalIndices);
  const normals = allHaveNormals ? new Float32Array(totalVertices * 3) : undefined;
  let vertexOffset = 0;
  let indexOffset = 0;
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
    const geometry = entries[entryIndex].geometry;
    const corners = cornerLists[entryIndex];
    positions.set(geometry.positions, vertexOffset * 3);
    if (normals) normals.set(geometry.normals, vertexOffset * 3);
    for (let corner = 0; corner < corners.length; corner++) {
      indices[indexOffset + corner] = corners[corner] + vertexOffset;
    }
    vertexOffset += geometry.positions.length / 3;
    indexOffset += corners.length;
  }
  return normals ? { positions, indices, normals } : { positions, indices };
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

function redChannelBytes(map) {
  const pixelCount = map.width * map.height;
  const channel = new Uint8Array(pixelCount);
  for (let pixel = 0; pixel < pixelCount; pixel++) channel[pixel] = map.data[pixel * 4];
  return channel;
}

function measureHighHits(low, mergedHigh, bakeFrom) {
  const surface = prepareSurface(low, 'height', { resolution: bakeFrom.resolution });
  const lowNormals = triangleNormals(low.positions, surface.corners);
  const { index } = createSurfaceIndex(mergedHigh, triangleCorners(mergedHigh));
  const cage = bakeFrom.cage ?? meshExtent(low.positions) * 0.1;
  const reach = bakeFrom.rayDistance === undefined ? cage * 2 : cage + bakeFrom.rayDistance;
  let coveredTexels = 0;
  let hitTexels = 0;
  try {
    for (let texel = 0; texel < surface.triangleOf.length; texel++) {
      const triangle = surface.triangleOf[texel];
      if (triangle < 0) continue;
      coveredTexels++;
      const normal = [lowNormals[triangle * 3], lowNormals[triangle * 3 + 1], lowNormals[triangle * 3 + 2]];
      if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) continue;
      const origin = [0, 1, 2].map(axis => surface.points[texel * 3 + axis] + normal[axis] * cage);
      if (index.firstHit(origin, normal.map(value => -value), reach)) hitTexels++;
    }
  } finally {
    index.dispose();
  }
  return { coveredTexels, hitTexels };
}

function bakeOnce(low, entries, bakeFrom, singleSourceTexture = null) {
  const started = performance.now();
  const label = fromLabelOf(bakeFrom);
  const wantOrm = bakeFrom.maps.includes('orm');
  const wantColor = bakeFrom.maps.includes('color');
  const multiHighColor = wantColor && entries.length > 1;
  const detailMapNames = [];
  if (bakeFrom.maps.includes('normal')) detailMapNames.push('normal');
  if (bakeFrom.maps.includes('ao') || wantOrm) detailMapNames.push('ao');
  if (bakeFrom.maps.includes('curvature')) detailMapNames.push('curvature');
  if (wantColor && !multiHighColor) detailMapNames.push('color');

  const channelMapNames = bakeFrom.maps.filter(name => CHANNEL_MAP_SET.has(name));
  if (wantOrm) {
    if (!channelMapNames.includes('roughness')) channelMapNames.push('roughness');
    if (!channelMapNames.includes('metallic')) channelMapNames.push('metallic');
  }
  if (multiHighColor) channelMapNames.push('texture');

  const mergedHigh = mergeHighGeometries(entries);
  const sharedOptions = {
    resolution: bakeFrom.resolution,
    ...(bakeFrom.cage === undefined ? {} : { cage: bakeFrom.cage }),
    ...(bakeFrom.rayDistance === undefined ? {} : { rayDistance: bakeFrom.rayDistance }),
    ...(bakeFrom.bleed === undefined ? {} : { bleed: bakeFrom.bleed }),
    ...(bakeFrom.rays === undefined ? {} : { rays: bakeFrom.rays }),
    ...(bakeFrom.seed === undefined ? {} : { seed: bakeFrom.seed }),
  };

  let hitTexels = 0;
  let coveredTexels = 0;
  const baked = {};

  if (detailMapNames.length > 0) {
    const highInput = wantColor && !multiHighColor ? { ...mergedHigh, texture: singleSourceTexture } : mergedHigh;
    const detail = bakeHighToLowMaps(low, highInput, { ...sharedOptions, maps: detailMapNames });
    hitTexels = detail.hitTexels;
    coveredTexels = detail.coveredTexels;
    if (hitTexels === 0) {
      throw new Error(`The bake from ${label} found no detail: the detailed mesh is out of reach of the low mesh. Move the two meshes so they overlap, raise bakeFrom.cage, or pick the right geometry, then bake again.`);
    }
    if (detail.normal && isFlatNormalMap(detail.normal)) {
      throw new Error(`The bake from ${label} found nothing to bake: its shape matches the low mesh, so every normal stays flat. Use a high mesh with more detail than the low one.`);
    }
    if (detail.normal) baked.normal = detail.normal;
    if (detail.ao) baked.ao = unoccludedShare(detail.ao);
    if (detail.curvature) baked.curvature = detail.curvature;
    if (detail.color) baked.color = detail.color;
  } else {
    const measured = measureHighHits(low, mergedHigh, bakeFrom);
    hitTexels = measured.hitTexels;
    coveredTexels = measured.coveredTexels;
    if (hitTexels === 0) {
      throw new Error(`The bake from ${label} found no detail: the detailed mesh is out of reach of the low mesh. Move the two meshes so they overlap, raise bakeFrom.cage, or pick the right geometry, then bake again.`);
    }
  }

  if (channelMapNames.length > 0) {
    const highParts = entries.map(entry => ({
      positions: entry.geometry.positions,
      ...(entry.geometry.indices ? { indices: entry.geometry.indices } : {}),
      ...(entry.geometry.uvs ? { uvs: entry.geometry.uvs } : {}),
      ...(entry.geometry.colors ? { colors: entry.geometry.colors } : {}),
      material: channelMaterialOf(entry.material),
      ...(entry.texture ? { texture: entry.texture } : {}),
    }));
    const channelOptions = {
      resolution: bakeFrom.resolution,
      bleed: bakeFrom.bleed ?? DEFAULT_CHANNEL_BLEED,
      ...(bakeFrom.cage === undefined ? {} : { cage: bakeFrom.cage }),
      ...(bakeFrom.rayDistance === undefined ? {} : { rayDistance: bakeFrom.rayDistance }),
      ...(bakeFrom.heightRange === undefined ? {} : { heightRange: bakeFrom.heightRange }),
      ...(bakeFrom.idBy === undefined ? {} : { idBy: bakeFrom.idBy }),
    };
    const channels = bakeHighMeshMaps(low, highParts, channelMapNames, channelOptions);
    for (const name of channelMapNames) {
      if (name === 'texture') baked.color = channels.texture;
      else if (bakeFrom.maps.includes(name)) baked[name] = channels[name];
    }
    if (wantOrm) {
      const packed = packOrmTexture({
        occlusion: redChannelBytes(baked.ao),
        roughness: redChannelBytes(channels.roughness),
        metallic: redChannelBytes(channels.metallic),
        width: bakeFrom.resolution,
        height: bakeFrom.resolution,
      });
      baked.orm = Object.freeze({ width: packed.width, height: packed.height, data: new Uint8ClampedArray(packed.pixels) });
      if (!bakeFrom.maps.includes('ao')) delete baked.ao;
    }
  }

  baked.hitTexels = hitTexels;
  baked.coveredTexels = coveredTexels;
  baked.milliseconds = Math.round(performance.now() - started);
  return Object.freeze(baked);
}

function detailNote(maps, from) {
  if (maps.hitTexels >= maps.coveredTexels * DETAIL_FOUND_SHARE) return undefined;
  return `Only ${maps.hitTexels} of ${maps.coveredTexels} covered texels found detail on ${from}: the rest sit out of reach of the low mesh and stay flat. Raise bakeFrom.cage or line the two meshes up.`;
}

function entriesCacheKey(entries) {
  return JSON.stringify(entries.map(entry => ({
    id: entry.id,
    material: entry.material ? channelMaterialOf(entry.material) : null,
    hasTexture: Boolean(entry.texture),
  })));
}

/** The maps of `bakeFrom` for one low geometry, baked once per pair of geometries, texture and options so a rebuild reuses them. */
export function bakedDetailMaps(bakeFrom, low, high, sourceTexture = null) {
  const bakes = innerMap(bakesByLowGeometry, low, () => new WeakMap());
  const entries = Array.isArray(high) ? high : [{ id: bakeFrom.geometry ?? 'high', geometry: high, material: null, texture: sourceTexture }];
  const primaryHigh = entries[0].geometry;
  const byTexture = innerMap(bakes, primaryHigh, () => new WeakMap());
  const textureKey = entries.length === 1 ? (entries[0].texture?.data ?? NO_SOURCE_TEXTURE) : NO_SOURCE_TEXTURE;
  const options = innerMap(byTexture, textureKey, () => new Map());
  const key = bakeKey(bakeFrom, entries.length > 1 || entries[0].material ? entriesCacheKey(entries) : '');
  // Multi-high bakes check every secondary geometry identity so swapping one high mesh invalidates the cache.
  const cached = options.get(key);
  if (cached && cached.highGeometries.length === entries.length && cached.highGeometries.every((geometry, index) => geometry === entries[index].geometry)
    && cached.textures.every((texture, index) => texture === (entries[index].texture?.data ?? null))) {
    return cached.maps;
  }
  const maps = bakeOnce(low, entries, bakeFrom, entries.length === 1 ? (entries[0].texture ?? null) : null);
  options.set(key, {
    highGeometries: entries.map(entry => entry.geometry),
    textures: entries.map(entry => entry.texture?.data ?? null),
    maps,
  });
  return maps;
}

function definePassThrough(output, material) {
  for (const field of Object.keys(material)) {
    Object.defineProperty(output, field, { enumerable: true, configurable: true, get: () => material[field] });
  }
}

/**
 * The material a part of `low` renders with when the material sets `bakeFrom`: the material itself with its baked
 * normalMap, occlusionMap, metallicRoughnessMap, ormMap, curvatureMap, heightMap, emissiveMap, objectNormalMap,
 * positionMap, idMap and carried colour `map` taken from the baked detail, and `bakedDetail` reporting what was baked.
 * `geometries` maps recipe geometry ids to geometry; `context` supplies recipe nodes/materials or an imported part's
 * unedited source geometry and material. Bakes when the part is built, so a missing UV set, an unknown geometry or a
 * high mesh out of reach fails there.
 */
export function bakedDetailView(material, low, nodeId, geometries, context = {}, materials = undefined) {
  const bakeFrom = context?.bakeFrom ?? material.bakeFrom;
  requireUvs(low, nodeId);
  const rawEntries = highEntriesOf(bakeFrom, geometries, nodeId, context, materials);
  const label = fromLabelOf(bakeFrom);
  for (const entry of rawEntries) {
    if (entry.geometry === low) {
      const field = bakeFrom.source ? 'bakeFrom.source' : (bakeFrom.geometries ? 'bakeFrom.geometries' : 'bakeFrom.geometry');
      const value = bakeFrom.source ? true : entry.id;
      throw invalidField(field, value, `a different, more detailed mesh: node ${nodeId} already draws ${entry.id}, so the bake would read the mesh it bakes onto`);
    }
  }
  const wantColor = bakeFrom.maps.includes('color');
  const entries = rawEntries.map(entry => ({
    ...entry,
    texture: wantColor ? sourceTextureForEntry(entry, rawEntries.length === 1) : null,
  }));
  if (wantColor && entries.length > 1 && !entries.some(entry => entry.texture !== null)) {
    throw invalidField('bakeFrom.maps', 'color', `at least one high mesh with UVs and a colour texture (colorMap or an imported asset texture); none of ${label} has one`);
  }
  const maps = bakedDetailMaps(bakeFrom, low, entries);
  const views = innerMap(viewsByLowGeometry, low, () => new WeakMap());
  const remembered = views.get(material);
  if (remembered?.maps === maps) return remembered.view;
  const output = {};
  definePassThrough(output, material);
  const ormDescriptor = maps.orm ? descriptorOf(maps.orm, 'linear') : undefined;
  const metallicRoughnessDescriptor = ormDescriptor
    ?? ((maps.roughness || maps.metallic) ? descriptorOf(repackMetallicRoughness(maps.roughness, maps.metallic), 'linear') : undefined);
  const descriptors = {
    map: (maps.color && descriptorOf(maps.color, 'srgb')) ?? (maps.albedo && descriptorOf(maps.albedo, 'srgb')),
    normalMap: maps.normal && descriptorOf(maps.normal, 'linear'),
    occlusionMap: ormDescriptor ?? (maps.ao && descriptorOf(maps.ao, 'linear')),
    metallicRoughnessMap: metallicRoughnessDescriptor,
    emissiveMap: maps.emission && descriptorOf(maps.emission, 'srgb'),
    heightMap: maps.height && descriptorOf(maps.height, 'linear'),
    curvatureMap: maps.curvature && descriptorOf(maps.curvature, 'linear'),
    ormMap: ormDescriptor,
    objectNormalMap: maps.objectNormal && descriptorOf(maps.objectNormal, 'linear'),
    positionMap: maps.position && descriptorOf(maps.position, 'linear'),
    idMap: maps.id && descriptorOf(maps.id, 'srgb'),
  };
  for (const [field, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(output, field, { enumerable: true, configurable: true, value: descriptor });
  }
  const note = detailNote(maps, label);
  const report = Object.freeze({
    from: label,
    maps: bakeFrom.maps,
    resolution: bakeFrom.resolution,
    hitTexels: maps.hitTexels,
    coveredTexels: maps.coveredTexels,
    milliseconds: maps.milliseconds,
    ...(maps.orm ? { packedOrm: true } : {}),
    ...(note ? { note } : {}),
  });
  if (context?.bakeFrom) Object.defineProperty(output, 'bakeFrom', { enumerable: true, configurable: true, value: bakeFrom });
  Object.defineProperty(output, 'bakedDetail', { enumerable: true, configurable: true, value: report });
  const view = Object.freeze(output);
  views.set(material, { maps, view });
  return view;
}
