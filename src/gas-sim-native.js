// Node-only bridge to the optional zero-dependency Rust gas-sim binary (`tools/gas-sim-rs`).
// Kept outside browser bundles; `src/gas-sim.js` reaches it through `setGasSimAccelerator`.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setGasSimAccelerator } from './gas-sim.js';

export const GAS_SIM_HEADER_MAGIC = 'CGAS0001';
export const GAS_SIM_HEADER_BYTES = 240;

const BINARY_NAME = process.platform === 'win32' ? 'crucible-gas-sim.exe' : 'crucible-gas-sim';
const OUTPUT_MARGIN_BYTES = 1024 * 1024;

function defaultRootDirectory() {
  try {
    const moduleUrl = import.meta.url;
    if (typeof moduleUrl === 'string' && moduleUrl.startsWith('file:')) {
      return fileURLToPath(new URL('..', moduleUrl));
    }
  } catch {
    // Bundled runtimes may not expose a file:// import.meta.url.
  }
  return null;
}

function defaultBinaryPath(rootDirectory) {
  return resolve(rootDirectory, 'tools', 'gas-sim-rs', 'target', 'release', BINARY_NAME);
}

/**
 * Returns the path to the release `crucible-gas-sim` executable when present and newer than its Rust sources,
 * or null when disabled via `CRUCIBLE_GAS_SIM_JS=1`, missing, or stale.
 */
export function resolveNativeGasSimBinary({
  environment = process.env,
  rootDirectory = defaultRootDirectory(),
} = {}) {
  const disabled = environment.CRUCIBLE_GAS_SIM_JS;
  if (disabled === '1' || disabled === 'true') {
    return null;
  }
  const overridePath = environment.CRUCIBLE_GAS_SIM_BIN;
  if (typeof overridePath === 'string' && overridePath.length > 0) {
    return existsSync(overridePath) ? overridePath : null;
  }
  if (typeof rootDirectory !== 'string' || rootDirectory.length === 0) {
    return null;
  }
  const binaryPath = defaultBinaryPath(rootDirectory);
  if (!existsSync(binaryPath)) {
    return null;
  }
  const sourcePath = resolve(rootDirectory, 'tools', 'gas-sim-rs', 'src', 'main.rs');
  const manifestPath = resolve(rootDirectory, 'tools', 'gas-sim-rs', 'Cargo.toml');
  try {
    const binaryTime = statSync(binaryPath).mtimeMs;
    if (existsSync(sourcePath) && statSync(sourcePath).mtimeMs > binaryTime) {
      return null;
    }
    if (existsSync(manifestPath) && statSync(manifestPath).mtimeMs > binaryTime) {
      return null;
    }
  } catch {
    return null;
  }
  return binaryPath;
}

/** Encodes resolved options from `resolveGasSimOptions` into the 240-byte little-endian binary header. */
export function encodeGasSimHeader(resolvedOptions) {
  const header = Buffer.allocUnsafe(GAS_SIM_HEADER_BYTES);
  header.write(GAS_SIM_HEADER_MAGIC, 0, 8, 'ascii');
  const flags = (resolvedOptions.advection === 'maccormack' ? 1 : 0)
    | (resolvedOptions.velocity ? 2 : 0);

  header.writeUInt32LE(resolvedOptions.resolution[0], 8);
  header.writeUInt32LE(resolvedOptions.resolution[1], 12);
  header.writeUInt32LE(resolvedOptions.resolution[2], 16);
  header.writeUInt32LE(resolvedOptions.frames, 20);
  header.writeUInt32LE(resolvedOptions.substeps, 24);
  header.writeUInt32LE(resolvedOptions.seed >>> 0, 28);
  header.writeUInt32LE(resolvedOptions.pressureIterations, 32);
  header.writeUInt32LE(flags >>> 0, 36);

  const floatValues = [
    resolvedOptions.fps,
    resolvedOptions.maxSeconds,
    resolvedOptions.cellSize,
    resolvedOptions.vorticity,
    resolvedOptions.temperatureLift,
    resolvedOptions.densityWeight,
    resolvedOptions.ambientTemperature,
    resolvedOptions.cooling,
    resolvedOptions.dissipation,
    resolvedOptions.flameDecay,
    resolvedOptions.burnRate,
    resolvedOptions.ignitionTemperature,
    resolvedOptions.heatRelease,
    resolvedOptions.smokeYield,
    resolvedOptions.burstRadius,
    resolvedOptions.burstFuel,
    resolvedOptions.burstSmoke,
    resolvedOptions.burstTemperature,
    resolvedOptions.burstSpeed,
    resolvedOptions.burstSeconds,
    resolvedOptions.turbulence,
    resolvedOptions.detail,
    resolvedOptions.burstPosition[0],
    resolvedOptions.burstPosition[1],
    resolvedOptions.burstPosition[2],
  ];
  for (let index = 0; index < floatValues.length; index++) {
    header.writeDoubleLE(floatValues[index], 40 + index * 8);
  }
  return header;
}

function alignedBytes(outputBuffer) {
  if (outputBuffer.byteOffset % 4 === 0) {
    return outputBuffer;
  }
  const copy = new Uint8Array(outputBuffer.byteLength);
  copy.set(outputBuffer);
  return copy;
}

/**
 * Decodes raw little-endian Float32 frame channels from stdout into `{ density, temperature, flame, ... }[]`.
 * Returns null if the byte count does not match `frames * channels * cellCount * 4`.
 */
export function decodeGasSimFrames(outputBuffer, resolvedOptions) {
  if (!outputBuffer || typeof outputBuffer.byteLength !== 'number') {
    return null;
  }
  const [axisX, axisY, axisZ] = resolvedOptions.resolution;
  const cellCount = axisX * axisY * axisZ;
  const channelNames = resolvedOptions.velocity
    ? ['density', 'temperature', 'flame', 'velocityX', 'velocityY', 'velocityZ']
    : ['density', 'temperature', 'flame'];
  const expectedBytes = resolvedOptions.frames * channelNames.length * cellCount * 4;
  if (outputBuffer.byteLength !== expectedBytes) {
    return null;
  }

  const backing = alignedBytes(outputBuffer);
  const floats = new Float32Array(backing.buffer, backing.byteOffset, expectedBytes / 4);
  const frames = new Array(resolvedOptions.frames);
  let floatOffset = 0;

  for (let frameIndex = 0; frameIndex < resolvedOptions.frames; frameIndex++) {
    const channels = {};
    for (const channelName of channelNames) {
      channels[channelName] = floats.slice(floatOffset, floatOffset + cellCount);
      floatOffset += cellCount;
    }
    frames[frameIndex] = channels;
  }
  return frames;
}

/**
 * Creates a synchronous accelerator function compatible with `setGasSimAccelerator`.
 * Throws `RangeError` if the solver reports a `maxSeconds` timeout, and returns null on any other fallback condition.
 */
export function createNativeGasSimAccelerator({
  binaryPath,
  environment = process.env,
  rootDirectory = defaultRootDirectory(),
  runner = spawnSync,
} = {}) {
  return function runNativeGasSim(resolvedOptions) {
    const executable = binaryPath ?? resolveNativeGasSimBinary({ environment, rootDirectory });
    if (!executable) {
      return null;
    }
    const [axisX, axisY, axisZ] = resolvedOptions.resolution;
    const channelCount = resolvedOptions.velocity ? 6 : 3;
    const expectedBytes = resolvedOptions.frames * channelCount * axisX * axisY * axisZ * 4;
    const header = encodeGasSimHeader(resolvedOptions);
    const execution = runner(executable, [], {
      input: header,
      maxBuffer: expectedBytes + OUTPUT_MARGIN_BYTES,
      windowsHide: true,
    });
    if (execution.status === 2) {
      const errorText = Buffer.isBuffer(execution.stderr)
        ? execution.stderr.toString('utf8').trim()
        : String(execution.stderr ?? '').trim();
      if (errorText.includes('bakeGasSim: maxSeconds')) {
        throw new RangeError(errorText);
      }
    }
    if (execution.error || execution.status !== 0 || !Buffer.isBuffer(execution.stdout)) {
      return null;
    }
    return decodeGasSimFrames(execution.stdout, resolvedOptions);
  };
}

/** Registers the native Rust accelerator globally with `setGasSimAccelerator`. Returns whether a native binary is currently active. */
export function installNativeGasSimAccelerator(options = {}) {
  setGasSimAccelerator(createNativeGasSimAccelerator(options));
  return Boolean(resolveNativeGasSimBinary(options));
}
