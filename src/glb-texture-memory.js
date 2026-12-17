// The GPU memory a GLB's embedded textures take, estimated from the image headers alone (no pixel is decoded).
// A PNG, JPEG or WebP image uploads as RGBA8 with a full mip chain. A KTX2 image uploads as BC7, one byte per pixel, a quarter of RGBA8.
// Block padding and drivers that pick another format (ASTC, ETC2) shift the real figure a little, so read it as a comparison.

import { estimateTextureBytes } from './budget.js';
import { readImageDimensions } from './image-header.js';

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const KTX2_SIGNATURE = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb];
const BC7_BYTES_PER_RGBA8_BYTE = 1 / 4;

function readGlbChunks(buffer) {
  if (buffer.length < 28 || buffer.readUInt32LE(0) !== GLB_MAGIC || buffer.readUInt32LE(16) !== JSON_CHUNK) {
    throw new Error('Not a GLB file. Pass the bytes of a binary .glb.');
  }
  const jsonLength = buffer.readUInt32LE(12);
  const json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  const binaryStart = 20 + jsonLength + 8;
  return { json, binary: buffer.subarray(binaryStart) };
}

function imageBytesOf(json, binary, image) {
  const view = json.bufferViews?.[image.bufferView];
  if (!view) return null;
  const start = view.byteOffset ?? 0;
  return binary.subarray(start, start + view.byteLength);
}

function ktx2Dimensions(bytes) {
  if (bytes.length < 28 || !KTX2_SIGNATURE.every((value, index) => bytes[index] === value)) return null;
  return { width: bytes.readUInt32LE(20), height: bytes.readUInt32LE(24) };
}

function uploadedBytes(imageBytes) {
  const compressed = ktx2Dimensions(imageBytes);
  if (compressed) return estimateTextureBytes(compressed.width, compressed.height) * BC7_BYTES_PER_RGBA8_BYTE;
  const size = readImageDimensions(imageBytes);
  return size ? estimateTextureBytes(size.width, size.height) : 0;
}

/** `{ images, estimatedGpuBytes }` for the images embedded in a GLB: RGBA8 with mips, or BC7 for a KTX2 image. An image outside the file or with an unreadable header counts for 0. */
export function estimateGlbTextureMemory(glb) {
  const { json, binary } = readGlbChunks(Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength));
  const images = json.images ?? [];
  let estimatedGpuBytes = 0;
  for (const image of images) {
    const imageBytes = imageBytesOf(json, binary, image);
    if (imageBytes) estimatedGpuBytes += uploadedBytes(imageBytes);
  }
  return { images: images.length, estimatedGpuBytes: Math.round(estimatedGpuBytes) };
}
