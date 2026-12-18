// Drops the largest mip levels of a KTX2 file, so an image encoded at its own size comes out at most a given edge. The Basis
// Universal build has no resampler, and its mip chain is already filtered (and renormalised for normal maps), so the smaller
// levels it wrote are what a resized source would have given. Plain bytes in and out: this runs in Node and in a browser.

const IDENTIFIER = Object.freeze([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEADER_BYTES = 80;
const LEVEL_INDEX_ENTRY_BYTES = 24;
const SUPERCOMPRESSION_BASIS_LZ = 1;
const SUPERCOMPRESSION_ZSTANDARD = 2;
const BASIS_LZ_GLOBAL_HEADER_BYTES = 20;
const BASIS_LZ_IMAGE_DESCRIPTION_BYTES = 20;
const MAXIMUM_LEVELS = 32;

function requireKtx2(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER_BYTES || IDENTIFIER.some((value, index) => bytes[index] !== value)) {
    throw new TypeError('trimKtx2Levels needs the bytes of one KTX2 file as a Uint8Array.');
  }
}

function readSafeInteger(view, offset) {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('The KTX2 file holds an offset too large to read.');
  return Number(value);
}

function readHeader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = {
    view,
    pixelWidth: view.getUint32(20, true),
    pixelHeight: view.getUint32(24, true),
    pixelDepth: view.getUint32(28, true),
    layerCount: view.getUint32(32, true),
    faceCount: view.getUint32(36, true),
    levelCount: view.getUint32(40, true),
    supercompressionScheme: view.getUint32(44, true),
    dfdByteOffset: view.getUint32(48, true),
    dfdByteLength: view.getUint32(52, true),
    kvdByteOffset: view.getUint32(56, true),
    kvdByteLength: view.getUint32(60, true),
    sgdByteOffset: readSafeInteger(view, 64),
    sgdByteLength: readSafeInteger(view, 72),
  };
  if (header.levelCount < 1 || header.levelCount > MAXIMUM_LEVELS) throw new RangeError(`The KTX2 file has ${header.levelCount} mip levels; trimming needs a full mip chain of 1 to ${MAXIMUM_LEVELS}.`);
  if (header.pixelDepth > 1) throw new RangeError('The KTX2 file is a 3D texture; trimming takes 2D textures only.');
  if (header.supercompressionScheme !== SUPERCOMPRESSION_BASIS_LZ && header.supercompressionScheme !== SUPERCOMPRESSION_ZSTANDARD) {
    throw new RangeError(`The KTX2 file uses supercompression scheme ${header.supercompressionScheme}; trimming takes BasisLZ (1) or Zstandard (2), which is what this encoder writes.`);
  }
  return header;
}

function readLevels(bytes, header) {
  const levels = [];
  for (let level = 0; level < header.levelCount; level++) {
    const entry = HEADER_BYTES + level * LEVEL_INDEX_ENTRY_BYTES;
    const byteOffset = readSafeInteger(header.view, entry);
    const byteLength = readSafeInteger(header.view, entry + 8);
    if (byteOffset + byteLength > bytes.length) throw new RangeError(`Mip level ${level} lies outside the KTX2 file.`);
    levels.push({ byteOffset, byteLength, uncompressedByteLength: readSafeInteger(header.view, entry + 16) });
  }
  return levels;
}

// KHR_texture_basisu needs both edges of the top level to be a multiple of 4.
function isMultipleOfFour(width, height) {
  return width % 4 === 0 && height % 4 === 0;
}

/**
 * How many of the largest levels to drop so the long edge is at most `maximumEdge`. The new top level must have both edges a
 * multiple of 4 (KHR_texture_basisu needs them); the dropped levels need not. When no such level fits under the cap it keeps the
 * smallest one that does have them, so a 1000 px image capped at 256 keeps its 500 px level.
 */
export function levelsAboveEdge(width, height, levelCount, maximumEdge) {
  if (Math.max(width, height) <= maximumEdge) return 0;
  let smallestLegal = 0;
  for (let dropped = 1; dropped < levelCount; dropped++) {
    const levelWidth = Math.max(1, width >> dropped);
    const levelHeight = Math.max(1, height >> dropped);
    if (!isMultipleOfFour(levelWidth, levelHeight)) continue;
    smallestLegal = dropped;
    if (Math.max(levelWidth, levelHeight) <= maximumEdge) return dropped;
  }
  return smallestLegal;
}

// BasisLZ keeps one image description per level, layer and face in its global data, largest level first; the codebooks after them stay.
function trimBasisLzGlobalData(globalData, header, dropped) {
  const imagesPerLevel = Math.max(1, header.layerCount) * header.faceCount;
  const descriptionsStart = BASIS_LZ_GLOBAL_HEADER_BYTES;
  const droppedBytes = dropped * imagesPerLevel * BASIS_LZ_IMAGE_DESCRIPTION_BYTES;
  const trimmed = new Uint8Array(globalData.length - droppedBytes);
  trimmed.set(globalData.subarray(0, descriptionsStart), 0);
  trimmed.set(globalData.subarray(descriptionsStart + droppedBytes), descriptionsStart);
  return trimmed;
}

function alignUp(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

function writeTrimmed(bytes, header, levels, dropped) {
  const kept = levels.slice(dropped);
  const descriptor = bytes.subarray(header.dfdByteOffset, header.dfdByteOffset + header.dfdByteLength);
  const keyValues = bytes.subarray(header.kvdByteOffset, header.kvdByteOffset + header.kvdByteLength);
  const sourceGlobalData = bytes.subarray(header.sgdByteOffset, header.sgdByteOffset + header.sgdByteLength);
  const globalData = header.supercompressionScheme === SUPERCOMPRESSION_BASIS_LZ ? trimBasisLzGlobalData(sourceGlobalData, header, dropped) : sourceGlobalData;
  const descriptorOffset = HEADER_BYTES + kept.length * LEVEL_INDEX_ENTRY_BYTES;
  const keyValuesOffset = descriptorOffset + descriptor.length;
  const globalDataOffset = globalData.length ? alignUp(keyValuesOffset + keyValues.length, 8) : 0;
  // Supercompressed levels need no alignment; they are written smallest first, as the specification recommends.
  let levelOffset = globalData.length ? globalDataOffset + globalData.length : keyValuesOffset + keyValues.length;
  const placed = [];
  for (let index = kept.length - 1; index >= 0; index--) {
    placed[index] = levelOffset;
    levelOffset += kept[index].byteLength;
  }
  const output = new Uint8Array(levelOffset);
  const view = new DataView(output.buffer);
  output.set(bytes.subarray(0, HEADER_BYTES), 0);
  view.setUint32(20, Math.max(1, header.pixelWidth >> dropped), true);
  if (header.pixelHeight > 0) view.setUint32(24, Math.max(1, header.pixelHeight >> dropped), true);
  view.setUint32(40, kept.length, true);
  view.setUint32(48, descriptorOffset, true);
  view.setUint32(56, keyValues.length ? keyValuesOffset : 0, true);
  view.setBigUint64(64, BigInt(globalDataOffset), true);
  view.setBigUint64(72, BigInt(globalData.length), true);
  for (const [index, level] of kept.entries()) {
    const entry = HEADER_BYTES + index * LEVEL_INDEX_ENTRY_BYTES;
    view.setBigUint64(entry, BigInt(placed[index]), true);
    view.setBigUint64(entry + 8, BigInt(level.byteLength), true);
    view.setBigUint64(entry + 16, BigInt(level.uncompressedByteLength), true);
    output.set(bytes.subarray(level.byteOffset, level.byteOffset + level.byteLength), placed[index]);
  }
  output.set(descriptor, descriptorOffset);
  output.set(keyValues, keyValuesOffset);
  if (globalData.length) output.set(globalData, globalDataOffset);
  return output;
}

/**
 * Returns the KTX2 file with its largest mip levels removed until the long edge is at most `maximumEdge` pixels, or the same
 * bytes when it already fits. Takes the BasisLZ (ETC1S) and Zstandard (UASTC) files this package writes.
 */
export function trimKtx2Levels(bytes, maximumEdge) {
  requireKtx2(bytes);
  if (!Number.isInteger(maximumEdge) || maximumEdge < 1) throw new RangeError(`maximumEdge is ${maximumEdge}; pass the longest edge to keep in pixels as a positive integer.`);
  const header = readHeader(bytes);
  const dropped = levelsAboveEdge(header.pixelWidth, header.pixelHeight, header.levelCount, maximumEdge);
  if (dropped === 0) return bytes;
  return writeTrimmed(bytes, header, readLevels(bytes, header), dropped);
}
