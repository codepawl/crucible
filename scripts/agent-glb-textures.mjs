// The `textureCompression` option of scene_export_glb (#4251): re-encodes the exported GLB's images as KTX2 and reports the
// estimated GPU memory before and after. Two encoders do the work. `toktx` with scripts/encode-glb-ktx2.mjs (#2982) is native
// and threaded, and exists in a checkout only. The WebAssembly addon installs with npm and needs no tool.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { estimateGlbTextureMemory } from '../src/glb-texture-memory.js';
import { KTX2_WASM_ADVICE, encodeGlbKtx2WithWasm, loadKtx2WasmEncoder } from './agent-glb-ktx2-wasm.mjs';

const DEFAULT_MAXIMUM_TEXTURE_SIZE = 2048;
export const DEFAULT_MAXIMUM_NORMAL_TEXTURE_SIZE = 1024;
// ktx2-download keeps the file small (ETC1S colour); ktx2-hero keeps fine colour detail sharp (UASTC colour) for a close-up asset.
const QUALITY_OF_TEXTURES = Object.freeze({ 'ktx2-download': 'default', 'ktx2-hero': 'high' });
// Beside this file when run from a checkout, and two folders up when it is bundled into build/mcp/server.mjs.
const ENCODER_LOCATIONS = ['./encode-glb-ktx2.mjs', '../../scripts/encode-glb-ktx2.mjs'];
export const KTX2_ENCODER_NAMES = Object.freeze(['toktx', 'wasm']);

const UNAVAILABLE_TOKTX_SCRIPT = 'The toktx encoder needs scripts/encode-glb-ktx2.mjs and the sharp package, which are in a Crucible checkout (run npm ci there) and not in the published @codepawlhq/crucible package.';

async function loadEncoderModule() {
  for (const location of ENCODER_LOCATIONS) {
    const url = new URL(location, import.meta.url);
    if (!existsSync(fileURLToPath(url))) continue;
    try {
      return await import(/* @vite-ignore */ url.href);
    } catch (error) {
      throw new Error(`${UNAVAILABLE_TOKTX_SCRIPT} (${error.message})`);
    }
  }
  throw new Error(UNAVAILABLE_TOKTX_SCRIPT);
}

async function prepareToktx(load, environment, homeFolder) {
  const encoderModule = await load();
  const toktxPath = encoderModule.findToktx(undefined, environment, homeFolder);
  return { name: 'toktx', encoderModule, toktxPath };
}

async function prepareWasm(loadWasm) {
  return { name: 'wasm', wasmEncoder: await loadWasm() };
}

function requireEncoderName(name) {
  if (!KTX2_ENCODER_NAMES.includes(name)) throw new RangeError(`CRUCIBLE_KTX2_ENCODER is ${name}; use ${KTX2_ENCODER_NAMES.join(' or ')}, or unset it to pick the first one installed.`);
  return name;
}

/**
 * Finds a KTX2 encoder before the scene is touched, so a missing one fails fast with the install advice. `toktx` comes first
 * because it writes files 8 to 27 percent smaller (#4251 measured both); the WebAssembly addon is the fallback. `CRUCIBLE_KTX2_ENCODER` (`toktx` or `wasm`) picks
 * one, and a `CRUCIBLE_TOKTX` path that does not exist is an error instead of a fallback. `load`, `loadWasm`, `environment` and
 * `homeFolder` are injectable so a test can point the lookup at something that does not exist.
 */
export async function prepareKtx2Encoder({ load = loadEncoderModule, loadWasm = loadKtx2WasmEncoder, environment = process.env, homeFolder } = {}) {
  const chosen = environment.CRUCIBLE_KTX2_ENCODER ? requireEncoderName(environment.CRUCIBLE_KTX2_ENCODER) : undefined;
  if (chosen === 'wasm') return prepareWasm(loadWasm);
  if (chosen === 'toktx' || environment.CRUCIBLE_TOKTX) return prepareToktx(load, environment, homeFolder);
  let toktxProblem;
  try {
    return await prepareToktx(load, environment, homeFolder);
  } catch (error) {
    toktxProblem = error.message;
  }
  try {
    return await prepareWasm(loadWasm);
  } catch (error) {
    throw new Error(`textureCompression 'ktx2-download' and 'ktx2-hero' need a KTX2 encoder and none was found. ${KTX2_WASM_ADVICE} (${error.message}) In a Crucible checkout the native encoder also works: ${toktxProblem}`);
  }
}

async function encodeWithToktx(glb, { encoderModule, toktxPath }, { quality, maximumTextureSize, maximumNormalSize }) {
  const encodeKtx2 = encoderModule.createToktxEncoder(toktxPath);
  const encoded = await encoderModule.encodeGlbKtx2(glb, { maxTexture: maximumTextureSize, maxNormalTexture: maximumNormalSize, quality, encodeKtx2 });
  return { glb: encoded.glb, kept: [] };
}

/**
 * Returns `{ bytes, textureMemory }`: the GLB as exported (`textureCompression: 'none'`) or re-encoded as KTX2. For KTX2 the
 * memory report also carries the estimate of the source images, the encoder used and, when the WebAssembly encoder left an
 * image unchanged, `kept` with the image index and the reason. Normal maps come out at most `maximumNormalSize` pixels on the
 * long edge (1024 unless asked), since they show less of their resolution than colour does.
 */
export async function applyExportTextures(glb, options = {}) {
  const { textureCompression = 'none', maximumTextureSize = DEFAULT_MAXIMUM_TEXTURE_SIZE, maximumNormalSize = DEFAULT_MAXIMUM_NORMAL_TEXTURE_SIZE, encoder } = options;
  const exported = estimateGlbTextureMemory(glb);
  if (textureCompression === 'none' || exported.images === 0) return { bytes: glb, textureMemory: exported };
  const quality = QUALITY_OF_TEXTURES[textureCompression];
  const encoded = encoder.name === 'wasm'
    ? await encodeGlbKtx2WithWasm(glb, { quality, encoder: encoder.wasmEncoder, maximumNormalSize })
    : await encodeWithToktx(glb, encoder, { quality, maximumTextureSize, maximumNormalSize });
  const { estimatedGpuBytes } = estimateGlbTextureMemory(encoded.glb);
  const textureMemory = { images: exported.images, estimatedGpuBytes, sourceEstimatedGpuBytes: exported.estimatedGpuBytes, encoder: encoder.name };
  if (encoded.kept.length > 0) textureMemory.kept = encoded.kept;
  return { bytes: encoded.glb, textureMemory };
}
