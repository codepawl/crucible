// Object ID numbering and readback layout shared by the WebGL2 and WebGPU renderers (#4364). No imports, so the WebGPU
// modules can use it without loading the WebGL2 renderer.

/** Pixel value of the background in an object ID image: red, green, blue, alpha. ID zero means no object. */
export const OBJECT_ID_BACKGROUND = Object.freeze([0, 0, 0, 255]);

/** The alpha at or above which a texel of a blended part writes its ID, as in the WebGL2 ID pass. */
export const OBJECT_ID_BLEND_CUTOFF = 0.5;

/**
 * A shadow-only part joins no colour, depth or ID pass, an additive part only adds light, and a transmissive part draws in
 * the liquid pass, so WebGL2 gives none of them an ID (`takesObjectIds` in renderer.js). Every other part takes an ID.
 */
export function partTakesObjectId(part) {
  return part.shadowOnly !== true && part.material?.alphaMode !== 'add' && !(part.material?.transmission > 0)
    && part.material?.tag !== 'liquid' && part.material?.tag !== 'foam';
}

function isMirrored(matrix) {
  if (!matrix || matrix.length < 11) return false;
  const det = matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9])
    - matrix[4] * (matrix[1] * matrix[10] - matrix[2] * matrix[9])
    + matrix[8] * (matrix[1] * matrix[6] - matrix[2] * matrix[5]);
  return det < 0;
}

function castsShadowForOrder(part) {
  const material = part.material ?? {};
  const alphaMode = material.alphaMode ?? 'opaque';
  const decal = alphaMode === 'blend' && ((part.depthLayer ?? (part.decal ? 1 : 0)) > 0);
  return part.castShadow ?? !(part.shadowCatcher === true || alphaMode === 'add' || decal || material.tag === 'water');
}

function vectorKey(value, fallback) {
  const source = Array.isArray(value) || ArrayBuffer.isView(value) ? value : fallback;
  return `${source[0]},${source[1]},${source[2]}`;
}

/**
 * Synchronous WebGL2-compatible object ID ordering for WebGPU render passes (#4364). Groups parts by the same fields
 * `groupParts` in `src/renderer.js` keys batches on, without importing the WebGL2 renderer into the WebGPU entry.
 */
export function syncObjectIdOrder(parts, batching = true) {
  if (!batching) {
    const order = [];
    for (let index = 0; index < parts.length; index++) {
      if (partTakesObjectId(parts[index])) order.push(index);
    }
    return order;
  }
  const valueIds = new Map();
  const idOf = value => {
    let assigned = valueIds.get(value);
    if (assigned === undefined) {
      assigned = valueIds.size;
      valueIds.set(value, assigned);
    }
    return assigned;
  };
  const batchesByKey = new Map();
  const batches = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const material = part.material ?? {};
    const alphaMode = material.alphaMode ?? 'opaque';
    const alphaCutoff = alphaMode === 'mask' ? (material.alphaCutoff ?? 0.5) : 0;
    const opacity = alphaMode === 'mask' || (alphaMode === 'blend' && material.transmission > 0)
      ? (material.opacity ?? 1) + (material.opacityBias ?? 0)
      : 1;
    const normalScale = material.normalScale ?? [1, 1];
    const values = [
      part.geometry,
      material.map ?? null, material.normalMap ?? null, material.metallicRoughnessMap ?? null,
      material.occlusionMap ?? null, material.emissiveMap ?? null,
      normalScale[0], normalScale[1], material.occlusionStrength ?? 1,
      material.moss ?? 0, vectorKey(material.mossColor, [0.05, 0.085, 0.02]),
      material.boxMapScale ?? 0, material.boxMapAxis ?? 1,
      material.lightMap ?? null, material.lightMap ? (material.lightMapScale ?? 1) : 0,
      material.environmentProbe ?? null, material.wear ?? null,
      material.foamEdge ?? null, material.foamWidth ?? null, material.foamColor ?? null,
      material.foamVeins ?? null, material.waterRamp ?? null, material.ripples ?? null,
      material.heightScale > 0 ? (material.heightMap ?? null) : null,
      material.heightScale > 0 ? material.heightScale : 0,
      material.detailNormalMap ?? null,
      material.clearcoat ?? 0, material.clearcoatRoughness ?? 0.1,
      vectorKey(material.sheenColor, [0, 0, 0]), material.sheenRoughness ?? 0.5,
      material.specular ?? 1, vectorKey(material.specularColor, [1, 1, 1]), material.ior ?? 1.5,
      material.transmission ?? 0, material.subsurface ?? null, material.lightMask ?? null,
      part.skin ?? null, part.morph ?? null, part.crowd ?? null,
      castsShadowForOrder(part), part.receiveShadow !== false,
      part.holdout === true ? 1 : part.shadowCatcher === true ? 2 : 0,
      part.shadowOnly === true, part.depthLayer ?? (part.decal ? 1 : 0),
      part.lods ?? null, part.shadowLods ?? null, isMirrored(part.matrix), part.clipPlanes ?? null,
      material.transmission > 0 || material.tag === 'liquid' || material.tag === 'foam' ? 'liquid' : 'opaque',
      alphaMode, alphaCutoff, opacity, Boolean(material.doubleSided), material.depthTest !== false,
      Boolean(material.throughGlass),
      material.aovMap ?? null, material.transmissionMap ?? null, vectorKey(material.aov, [0, 0, 0]),
    ];
    const key = values.map(idOf).join(',');
    let batch = batchesByKey.get(key);
    if (!batch) {
      batch = [];
      batchesByKey.set(key, batch);
      batches.push(batch);
    }
    batch.push(index);
  }
  const order = [];
  for (const batch of batches) {
    for (const index of batch) {
      if (partTakesObjectId(parts[index])) order.push(index);
    }
  }
  return order;
}

/** Deterministic non-zero float ID in [1/255, 1] for Cryptomatte object/material IDs, matching cryptoHash() in GLSL/WGSL. */
export function cryptomatteValue(id) {
  let hash = Math.imul(id >>> 0, 0x9e3779b9) >>> 0;
  hash = (hash ^ (hash >>> 16)) >>> 0;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash = (hash ^ (hash >>> 13)) >>> 0;
  return ((hash % 255) + 1) / 255;
}

/** Deterministic 8-hex-character FNV-1a manifest hash for a Cryptomatte object or material name. */
export function cryptomatteHashHex(name) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index++) {
    hash = Math.imul(hash ^ name.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Material table keyed by `material.id ?? material.name ?? material` in object-ID part order, matching src/render-passes.js. */
export function materialTableOf(orderedParts) {
  const table = new Map();
  for (const part of orderedParts) {
    const material = part.material ?? {};
    const key = material.id ?? material.name ?? material;
    if (!table.has(key)) {
      const id = table.size + 1;
      const name = typeof key === 'string' ? key : `material-${id}`;
      table.set(key, { id, name });
    }
  }
  return table;
}

/** Cryptomatte manifest `{ objects, materials }` matching `passSupport.cryptomatteManifest()` on WebGL2. */
export function cryptomatteManifestOf(orderedParts) {
  const objects = Object.fromEntries(
    orderedParts.map((part, index) => [part.name, { id: index + 1, hash: cryptomatteHashHex(part.name), value: cryptomatteValue(index + 1) }]),
  );
  const materials = Object.fromEntries(
    [...materialTableOf(orderedParts).values()].map(({ id, name }) => [name, { id, hash: cryptomatteHashHex(name), value: cryptomatteValue(id) }]),
  );
  return { objects, materials };
}

/**
 * The scene indices of `parts` in object ID order: ID n is entry n - 1. WebGL2 numbers parts by batch (the order of
 * `groupParts`), then by position inside the batch, so the WebGPU renderer asks the same function and its IDs agree.
 */
export function objectIdOrder(parts, groupParts, batching = true) {
  const positions = new Map();
  parts.forEach((part, index) => {
    if (!positions.has(part)) positions.set(part, []);
    positions.get(part).push(index);
  });
  const order = [];
  for (const batch of groupParts(parts, batching)) {
    for (const part of batch) {
      if (partTakesObjectId(part)) order.push(positions.get(part).shift());
    }
  }
  return order;
}

/** Part names by object ID minus one. */
export function objectNamesOf(orderedParts) {
  return orderedParts.map(part => part.name);
}

/**
 * Object IDs by owning node, so a prop made of several parts reads as one entry. A part of a placed asset names its
 * placement in `group`; any other part is its own node. No prototype, so a node named "constructor" is an ordinary entry.
 */
export function objectNodesOf(orderedParts) {
  const nodes = Object.create(null);
  orderedParts.forEach((part, index) => {
    const key = part.group ?? part.name;
    if (!nodes[key]) nodes[key] = [];
    nodes[key].push(index + 1);
  });
  return nodes;
}

/** Splits an object ID into the red, green and blue bytes the ID pass writes. */
export function encodeObjectId(identifier) {
  return [identifier & 255, (identifier >>> 8) & 255, (identifier >>> 16) & 255];
}

/**
 * Turns a GPU texture copy (rows padded to `bytesPerRow`, top row first) into the layout `gl.readPixels` returns: tightly
 * packed RGBA8 with the bottom row first, which is what `decodeObjectIdAtScreen` in agent-overlays.js reads.
 */
export function bottomUpPixels(padded, width, height, bytesPerRow) {
  const rowBytes = width * 4;
  if (!(padded.length >= bytesPerRow * (height - 1) + rowBytes)) {
    throw new RangeError(`Readback holds ${padded.length} bytes, fewer than ${height} rows of ${rowBytes} bytes at stride ${bytesPerRow}.`);
  }
  const pixels = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row++) {
    const source = (height - 1 - row) * bytesPerRow;
    pixels.set(padded.subarray(source, source + rowBytes), row * rowBytes);
  }
  return pixels;
}

/** Bytes per row of a GPU texture copy: WebGPU wants a multiple of 256. */
export function paddedBytesPerRow(width) {
  return Math.ceil((width * 4) / 256) * 256;
}

/**
 * The factor the WebGL2 ID pass multiplies texture alpha by before the cutoff test: a mask part uses its material opacity, a
 * blend part (drawn as a cutout) its material opacity times its opacity scale, every other part 1. Vertex alpha is refused on WebGPU.
 */
export function idPassAlphaFactor(part) {
  const material = part.material ?? {};
  const opacity = (material.opacity ?? 1) + (material.opacityBias ?? 0);
  if (material.alphaMode === 'mask') return opacity;
  if (material.alphaMode === 'blend') return opacity * (part.opacityScale?.value ?? 1);
  return 1;
}
