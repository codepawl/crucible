// Node entry: loads the vendored Basis Universal WASM build from this folder. A browser imports ./src/encoder.mjs and loads the
// two files in vendor/ itself.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createKtx2Encoder } from './src/encoder.mjs';

export { createKtx2Encoder, KTX2_KINDS, KTX2_SOURCE_FORMATS, MAXIMUM_SOURCE_PIXELS } from './src/encoder.mjs';
export { trimKtx2Levels } from './src/ktx2-levels.mjs';

let encoderPromise = null;

async function createEncoder() {
  const createBasisModule = createRequire(import.meta.url)('./vendor/basis_encoder.cjs');
  const wasmBinary = await readFile(new URL('./vendor/basis_encoder.wasm', import.meta.url));
  // Basis prints a status line for every encode. A stdio MCP server speaks its protocol on stdout, so both streams are dropped.
  const basis = await createBasisModule({ wasmBinary, print() {}, printErr() {} });
  basis.initializeBasis();
  return createKtx2Encoder(basis);
}

/** The encoder, created once per process. See createKtx2Encoder for `encode`. */
export function loadKtx2Encoder() {
  encoderPromise ??= createEncoder().catch(error => {
    encoderPromise = null;
    throw error;
  });
  return encoderPromise;
}
