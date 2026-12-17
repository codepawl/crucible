// The `textureCompression` option of scene_export_glb: re-encodes the exported GLB's images as KTX2 with the same encoder as
// scripts/encode-glb-ktx2.mjs (#2982, #4251), and reports the estimated GPU memory before and after.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { estimateGlbTextureMemory } from '../src/glb-texture-memory.js';

const DEFAULT_MAXIMUM_TEXTURE_SIZE = 2048;
const QUALITY_OF_TEXTURES = Object.freeze({ ktx2: 'default', 'ktx2-sharp': 'high' });
// Beside this file when run from a checkout, and two folders up when it is bundled into build/mcp/server.mjs.
const ENCODER_LOCATIONS = ['./encode-glb-ktx2.mjs', '../../scripts/encode-glb-ktx2.mjs'];

const UNAVAILABLE_ENCODER = 'textureCompression \'ktx2\' and \'ktx2-sharp\' need scripts/encode-glb-ktx2.mjs and the sharp package, which are in a Crucible checkout (run npm ci there) and not in the published @codepawlhq/crucible package. Pass textureCompression: \'none\' (or omit it), or run node scripts/encode-glb-ktx2.mjs on the exported file.';

async function loadEncoderModule() {
  for (const location of ENCODER_LOCATIONS) {
    const url = new URL(location, import.meta.url);
    if (!existsSync(fileURLToPath(url))) continue;
    try {
      return await import(/* @vite-ignore */ url.href);
    } catch (error) {
      throw new Error(`${UNAVAILABLE_ENCODER} (${error.message})`);
    }
  }
  throw new Error(UNAVAILABLE_ENCODER);
}

/**
 * Finds the encoder and `toktx` before the scene is touched, so a missing tool fails fast with the install advice.
 * `load`, `environment` and `homeFolder` are injectable so a test can point the lookup at a path that does not exist.
 */
export async function prepareKtx2Encoder({ load = loadEncoderModule, environment, homeFolder } = {}) {
  const encoderModule = await load();
  const toktxPath = encoderModule.findToktx(undefined, environment, homeFolder);
  return { encoderModule, toktxPath };
}

/** Returns `{ bytes, textureMemory }`: the GLB as exported (`textureCompression: 'none'`) or re-encoded as KTX2, with the memory estimate of the final file and, for KTX2, of the source images. */
export async function applyExportTextures(glb, { textureCompression = 'none', maximumTextureSize = DEFAULT_MAXIMUM_TEXTURE_SIZE, encoder } = {}) {
  const exported = estimateGlbTextureMemory(glb);
  if (textureCompression === 'none' || exported.images === 0) return { bytes: glb, textureMemory: exported };
  const { encoderModule, toktxPath } = encoder;
  const encoded = await encoderModule.encodeGlbKtx2(glb, {
    maxTexture: maximumTextureSize,
    quality: QUALITY_OF_TEXTURES[textureCompression],
    encodeKtx2: encoderModule.createToktxEncoder(toktxPath),
  });
  const { estimatedGpuBytes } = estimateGlbTextureMemory(encoded.glb);
  return { bytes: encoded.glb, textureMemory: { images: exported.images, estimatedGpuBytes, sourceEstimatedGpuBytes: exported.estimatedGpuBytes } };
}
