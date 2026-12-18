// KTX2 for scene_export_glb without a native tool (#4251): re-encodes the PNG and JPEG images of a GLB with the optional
// @codepawlhq/crucible-ktx2-encode addon, which runs Basis Universal on WebAssembly. Nothing here needs sharp or toktx.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readImageDimensions } from '../src/image-header.js';
import { readGlb, writeGlb } from './agent-glb-io.mjs';
import { repackBufferViews } from './glb-buffer-views.mjs';
import { declareKtx2Textures, imageKindsOf } from './glb-ktx2-document.mjs';

export const KTX2_WASM_PACKAGE = '@codepawlhq/crucible-ktx2-encode';
export const KTX2_WASM_ADVICE = `Install the WebAssembly encoder where the MCP server runs (npm install ${KTX2_WASM_PACKAGE}) and call again.`;

const MAXIMUM_IMAGES = 256;
// Beside scripts/ in a checkout, and two folders above build/mcp/server.mjs in a build of one.
const CHECKOUT_LOCATIONS = ['../packages/ktx2-encode/index.mjs', '../../packages/ktx2-encode/index.mjs'];

function installedAddonUrl() {
  try {
    return pathToFileURL(createRequire(import.meta.url).resolve(KTX2_WASM_PACKAGE)).href;
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND' && error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    return null;
  }
}

function checkoutAddonUrl() {
  for (const location of CHECKOUT_LOCATIONS) {
    const url = new URL(location, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url.href;
  }
  return null;
}

/** The addon's encoder, or an error that says how to install it. */
export async function loadKtx2WasmEncoder() {
  const url = installedAddonUrl() ?? checkoutAddonUrl();
  if (!url) throw new Error(`The KTX2 WebAssembly encoder is not installed. ${KTX2_WASM_ADVICE}`);
  const addon = await import(/* @vite-ignore */ url);
  return addon.loadKtx2Encoder();
}

function sourceFormatOf(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  return null;
}

// Why an image stays as it is, or null when the encoder can take it.
function reasonToKeep(format, size, maximumSourcePixels) {
  if (!format) return 'not a PNG or JPEG image';
  if (!size) return 'the image header could not be read';
  if (size.width * size.height > maximumSourcePixels) return `${size.width}x${size.height} is above the ${maximumSourcePixels} pixels the WebAssembly encoder takes; export with maxTextureSize 2048`;
  return null;
}

function yieldToEventLoop() {
  return new Promise(resolve => setImmediate(resolve));
}

/**
 * Returns `{ glb, images, kept }`: the GLB with every PNG and JPEG image re-encoded as KTX2 at its own size, the number encoded, and
 * `kept` as `[{ image, reason }]` for the images left unchanged. `quality` is 'default' (ETC1S base colour) or 'high' (UASTC base
 * colour); normal maps are UASTC and data maps ETC1S in both. `encoder` comes from loadKtx2WasmEncoder(). A normal map whose long
 * edge is above `maximumNormalSize` keeps only its mip levels from that size down.
 */
export async function encodeGlbKtx2WithWasm(glb, { quality = 'default', encoder, maximumNormalSize }) {
  const { document, binary } = readGlb(Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength), 'The exported GLB');
  const images = document.images ?? [];
  if (images.length > MAXIMUM_IMAGES) throw new Error(`This GLB has ${images.length} images; the limit is ${MAXIMUM_IMAGES}. Export fewer parts at a time.`);
  const kinds = imageKindsOf(document);
  const replacementByView = new Map();
  const encodedImages = new Set();
  const kept = [];
  for (const [imageIndex, image] of images.entries()) {
    if (image.mimeType === 'image/ktx2') continue;
    const view = document.bufferViews?.[image.bufferView];
    if (!view) {
      kept.push({ image: imageIndex, reason: 'the image is not inside the GLB' });
      continue;
    }
    const start = view.byteOffset ?? 0;
    const original = binary.subarray(start, start + view.byteLength);
    const format = sourceFormatOf(original);
    const size = format ? readImageDimensions(original) : null;
    const reason = reasonToKeep(format, size, encoder.maximumSourcePixels);
    if (reason) {
      kept.push({ image: imageIndex, reason });
      continue;
    }
    const kind = kinds.get(imageIndex) ?? 'data';
    const maximumEdge = kind === 'normal' ? maximumNormalSize : undefined;
    const encoded = encoder.encode(new Uint8Array(original), { kind: kind === 'colour' && quality === 'high' ? 'colourSharp' : kind, format, width: size.width, height: size.height, maximumEdge });
    replacementByView.set(image.bufferView, Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength));
    image.mimeType = 'image/ktx2';
    encodedImages.add(imageIndex);
    await yieldToEventLoop();
  }
  if (encodedImages.size === 0) return { glb, images: 0, kept };
  declareKtx2Textures(document, encodedImages);
  const { packed } = repackBufferViews(document, binary, replacementByView);
  document.buffers[0].byteLength = packed.length;
  return { glb: writeGlb(document, packed), images: encodedImages.size, kept };
}
