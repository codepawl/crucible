// Object ID numbering and readback layout shared by the WebGL2 and WebGPU renderers (#4364). No imports, so the WebGPU
// modules can use it without loading the WebGL2 renderer.

/** Pixel value of the background in an object ID image: red, green, blue, alpha. ID zero means no object. */
export const OBJECT_ID_BACKGROUND = Object.freeze([0, 0, 0, 255]);

/** The alpha at or above which a texel of a blended part writes its ID, as in the WebGL2 ID pass. */
export const OBJECT_ID_BLEND_CUTOFF = 0.5;

/**
 * A shadow-only part joins no colour, depth or ID pass, and an additive part only adds light, so WebGL2 gives it no ID
 * (`takesObjectIds` in renderer.js). Every other part the WebGPU renderer draws takes an ID.
 */
export function partTakesObjectId(part) {
  return part.shadowOnly !== true && part.material?.alphaMode !== 'add';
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
