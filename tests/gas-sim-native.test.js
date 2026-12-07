// Tests for the optional Rust gas-sim accelerator bridge (`src/gas-sim-native.js`) and exact solver parity.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bakeGasSim, resolveGasSimOptions, setGasSimAccelerator } from '../src/gas-sim.js';
import {
  createNativeGasSimAccelerator,
  decodeGasSimFrames,
  encodeGasSimHeader,
  GAS_SIM_HEADER_BYTES,
  GAS_SIM_HEADER_MAGIC,
  installNativeGasSimAccelerator,
  resolveNativeGasSimBinary,
} from '../src/gas-sim-native.js';
import { encodeVolumeGrid } from '../src/volume-grid.js';

after(() => {
  setGasSimAccelerator(null);
});

function volumeGridBakeHash(baked) {
  const hash = createHash('sha256');
  for (const frame of baked.frames) {
    hash.update(encodeVolumeGrid({ resolution: baked.resolution, channels: frame, size: baked.size }));
  }
  return hash.digest('hex');
}

function rawFloatBakeHash(baked) {
  const hash = createHash('sha256');
  for (const frame of baked.frames) {
    for (const channelName of Object.keys(frame).sort()) {
      hash.update(Buffer.from(frame[channelName].buffer));
    }
  }
  return hash.digest('hex');
}

function maxChannelDelta(leftBake, rightBake) {
  let maxDelta = 0;
  for (let frameIndex = 0; frameIndex < leftBake.frames.length; frameIndex++) {
    const leftFrame = leftBake.frames[frameIndex];
    const rightFrame = rightBake.frames[frameIndex];
    for (const channelName of Object.keys(leftFrame)) {
      const leftValues = leftFrame[channelName];
      const rightValues = rightFrame[channelName];
      for (let cellIndex = 0; cellIndex < leftValues.length; cellIndex++) {
        const delta = Math.abs(leftValues[cellIndex] - rightValues[cellIndex]);
        if (delta > maxDelta) {
          maxDelta = delta;
        }
      }
    }
  }
  return maxDelta;
}

test('setGasSimAccelerator validates arguments, intercepts bakes, and falls back to JS when returning null', () => {
  assert.throws(() => setGasSimAccelerator('invalid'), /must be a function or null/);
  assert.throws(() => setGasSimAccelerator(123), /must be a function or null/);

  const tinyOptions = { resolution: 8, frames: 2, seed: 5 };
  const cellCount = 8 * 8 * 8;
  const fakeDensity = new Float32Array(cellCount).fill(0.42);
  const fakeTemperature = new Float32Array(cellCount).fill(1.25);
  const fakeFlame = new Float32Array(cellCount).fill(0.15);

  setGasSimAccelerator(() => [
    { density: fakeDensity, temperature: fakeTemperature, flame: fakeFlame },
    { density: fakeDensity, temperature: fakeTemperature, flame: fakeFlame },
  ]);
  const intercepted = bakeGasSim(tinyOptions);
  assert.equal(intercepted.frames[0].density[0], fakeDensity[0]);
  assert.equal(intercepted.frames[1].temperature[0], fakeTemperature[0]);

  setGasSimAccelerator(() => null);
  const fallbackFromNull = bakeGasSim(tinyOptions);
  setGasSimAccelerator(null);
  const directJs = bakeGasSim(tinyOptions);
  assert.equal(rawFloatBakeHash(fallbackFromNull), rawFloatBakeHash(directJs));

  setGasSimAccelerator(() => [{ density: fakeDensity, temperature: fakeTemperature, flame: fakeFlame }]);
  const fallbackFromWrongCount = bakeGasSim(tinyOptions);
  assert.equal(rawFloatBakeHash(fallbackFromWrongCount), rawFloatBakeHash(directJs));
  setGasSimAccelerator(null);
});

test('encodeGasSimHeader and decodeGasSimFrames round-trip 3 and 6 channels and handle alignment and errors', () => {
  const velocityOptions = resolveGasSimOptions({
    resolution: [8, 10, 12],
    frames: 2,
    substeps: 3,
    seed: 99,
    pressureIterations: 12,
    advection: 'maccormack',
    velocity: true,
    detail: 0.5,
  });
  const header = encodeGasSimHeader(velocityOptions);
  assert.equal(header.byteLength, GAS_SIM_HEADER_BYTES);
  assert.equal(header.subarray(0, 8).toString('ascii'), GAS_SIM_HEADER_MAGIC);
  assert.equal(header.readUInt32LE(8), 8);
  assert.equal(header.readUInt32LE(12), 10);
  assert.equal(header.readUInt32LE(16), 12);
  assert.equal(header.readUInt32LE(20), 2);
  assert.equal(header.readUInt32LE(24), 3);
  assert.equal(header.readUInt32LE(28), 99);
  assert.equal(header.readUInt32LE(32), 12);
  assert.equal(header.readUInt32LE(36), 3);
  assert.equal(header.readDoubleLE(208), 0.5);

  const cellCount = 8 * 10 * 12;
  const totalFloats = velocityOptions.frames * 6 * cellCount;
  const unalignedStorage = Buffer.alloc(totalFloats * 4 + 3);
  const unalignedView = unalignedStorage.subarray(1, 1 + totalFloats * 4);
  for (let floatIndex = 0; floatIndex < totalFloats; floatIndex++) {
    unalignedView.writeFloatLE((floatIndex % 17) * 0.25, floatIndex * 4);
  }
  const decodedVelocity = decodeGasSimFrames(unalignedView, velocityOptions);
  assert.ok(Array.isArray(decodedVelocity));
  assert.equal(decodedVelocity.length, 2);
  assert.equal(decodedVelocity[0].density.buffer.byteLength, cellCount * 4);
  assert.equal(decodedVelocity[1].velocityZ.buffer.byteLength, cellCount * 4);
  assert.equal(decodedVelocity[0].density[0], 0);
  assert.equal(decodedVelocity[0].density[1], 0.25);

  const plainOptions = resolveGasSimOptions({ resolution: 8, frames: 2, advection: 'semi-lagrangian', velocity: false });
  const plainHeader = encodeGasSimHeader(plainOptions);
  assert.equal(plainHeader.readUInt32LE(36), 0);
  const plainBytes = Buffer.alloc(2 * 3 * 512 * 4);
  const decodedPlain = decodeGasSimFrames(plainBytes, plainOptions);
  assert.equal(decodedPlain.length, 2);
  assert.deepEqual(Object.keys(decodedPlain[0]), ['density', 'temperature', 'flame']);

  assert.equal(decodeGasSimFrames(null, plainOptions), null);
  assert.equal(decodeGasSimFrames(plainBytes.subarray(0, 12), plainOptions), null);
});

test('resolveNativeGasSimBinary enforces env switches, missing paths, and source staleness', () => {
  const scratchRoot = mkdtempSync(join(tmpdir(), 'crucible-gas-sim-resolve-'));
  try {
    const binaryName = process.platform === 'win32' ? 'crucible-gas-sim.exe' : 'crucible-gas-sim';
    const releaseDirectory = join(scratchRoot, 'tools', 'gas-sim-rs', 'target', 'release');
    const sourceDirectory = join(scratchRoot, 'tools', 'gas-sim-rs', 'src');
    mkdirSync(releaseDirectory, { recursive: true });
    mkdirSync(sourceDirectory, { recursive: true });
    const fakeBinary = join(releaseDirectory, binaryName);
    const fakeSource = join(sourceDirectory, 'main.rs');
    const fakeManifest = join(scratchRoot, 'tools', 'gas-sim-rs', 'Cargo.toml');
    writeFileSync(fakeSource, '// source');
    writeFileSync(fakeManifest, '[package]');

    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: {} }), null);
    writeFileSync(fakeBinary, 'binary');
    const nowSeconds = Date.now() / 1000;
    utimesSync(fakeSource, nowSeconds - 20, nowSeconds - 20);
    utimesSync(fakeManifest, nowSeconds - 20, nowSeconds - 20);
    utimesSync(fakeBinary, nowSeconds, nowSeconds);

    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: {} }), fakeBinary);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_GAS_SIM_JS: '1' } }), null);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_GAS_SIM_JS: 'true' } }), null);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_GAS_SIM_BIN: join(scratchRoot, 'missing.exe') } }), null);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_GAS_SIM_BIN: fakeBinary } }), fakeBinary);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: null, environment: {} }), null);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: null, environment: { CRUCIBLE_GAS_SIM_BIN: fakeBinary } }), fakeBinary);

    utimesSync(fakeSource, nowSeconds + 30, nowSeconds + 30);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: {} }), null);
    utimesSync(fakeSource, nowSeconds - 20, nowSeconds - 20);
    utimesSync(fakeManifest, nowSeconds + 30, nowSeconds + 30);
    assert.equal(resolveNativeGasSimBinary({ rootDirectory: scratchRoot, environment: {} }), null);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

test('createNativeGasSimAccelerator and installNativeGasSimAccelerator handle runner results and errors', () => {
  const options = { resolution: 8, frames: 2, seed: 3, velocity: false };
  const cellCount = 8 * 8 * 8;
  const mockStdout = Buffer.alloc(2 * 3 * cellCount * 4);
  new Float32Array(mockStdout.buffer, mockStdout.byteOffset, 2 * 3 * cellCount).fill(0.75);

  let runnerCalls = 0;
  const workingAccelerator = createNativeGasSimAccelerator({
    binaryPath: 'mock-gas-sim',
    runner: () => {
      runnerCalls++;
      return { status: 0, stdout: mockStdout, stderr: Buffer.alloc(0) };
    },
  });
  setGasSimAccelerator(workingAccelerator);
  const mockBaked = bakeGasSim(options);
  assert.equal(runnerCalls, 1);
  assert.equal(mockBaked.frames[0].density[0], 0.75);
  assert.equal(mockBaked.frames[1].flame[cellCount - 1], 0.75);

  const timeoutAccelerator = createNativeGasSimAccelerator({
    binaryPath: 'mock-gas-sim',
    runner: () => ({
      status: 2,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('bakeGasSim: maxSeconds 0.1 passed after 0.2 s at frame 2 of 40; lower resolution, frames or substeps, or raise maxSeconds\n'),
    }),
  });
  setGasSimAccelerator(timeoutAccelerator);
  assert.throws(() => bakeGasSim(options), RangeError);

  for (const failingResult of [
    { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('bad header') },
    { status: 2, stdout: Buffer.alloc(0), stderr: 'unexpected exit 2' },
    { status: 0, error: new Error('ENOENT'), stdout: null, stderr: null },
    { status: 0, stdout: Buffer.from([1, 2, 3]), stderr: Buffer.alloc(0) },
  ]) {
    const failingAccelerator = createNativeGasSimAccelerator({
      binaryPath: 'mock-gas-sim',
      runner: () => failingResult,
    });
    assert.equal(failingAccelerator(resolveGasSimOptions(options)), null);
  }

  const missingInstalled = installNativeGasSimAccelerator({
    environment: { CRUCIBLE_GAS_SIM_JS: '1' },
  });
  assert.equal(missingInstalled, false);
  setGasSimAccelerator(null);
});

test('built Rust binary matches JS solver hashes and channel floats bit-for-bit when available', () => {
  const binary = resolveNativeGasSimBinary();
  if (!binary) {
    return;
  }

  const cacheScenario = {
    resolution: 10,
    cellSize: 0.8,
    frames: 4,
    fps: 24,
    seed: 7,
    maxSeconds: 30,
    velocity: true,
    turbulence: 1,
    vorticity: 40,
  };
  const legacyRawScenario = { resolution: 24, frames: 8, seed: 7, velocity: true };
  const parallelScenario = {
    resolution: 32,
    cellSize: 0.25,
    frames: 6,
    fps: 24,
    seed: 7,
    velocity: true,
    turbulence: 1,
    vorticity: 40,
    detail: 0.75,
  };
  const rectangularSemiLagrangian = {
    resolution: [12, 16, 10],
    cellSize: 0.2,
    frames: 4,
    fps: 24,
    seed: 19,
    advection: 'semi-lagrangian',
    velocity: false,
    detail: 0,
    burstPosition: [1.1, 0.4, 0.9],
  };

  setGasSimAccelerator(null);
  const jsParallel = bakeGasSim(parallelScenario);
  const jsRectangular = bakeGasSim(rectangularSemiLagrangian);

  const installed = installNativeGasSimAccelerator();
  assert.equal(installed, true);

  const rsCacheBake = bakeGasSim(cacheScenario);
  assert.equal(
    volumeGridBakeHash(rsCacheBake),
    'bd010eb2746e64c5d204792be3c6ee60ae9075f7f641bcbaf615c1dd7d6ff438',
  );

  const rsLegacyBake = bakeGasSim(legacyRawScenario);
  assert.equal(
    rawFloatBakeHash(rsLegacyBake),
    'af906fb809df1d869d7008851c1325dbdddda7eb223e4838ca249c63d8ccaf9d',
  );

  const rsParallel = bakeGasSim(parallelScenario);
  assert.equal(maxChannelDelta(jsParallel, rsParallel), 0);
  assert.equal(volumeGridBakeHash(rsParallel), volumeGridBakeHash(jsParallel));

  const rsRectangular = bakeGasSim(rectangularSemiLagrangian);
  assert.equal(maxChannelDelta(jsRectangular, rsRectangular), 0);
  assert.equal(volumeGridBakeHash(rsRectangular), volumeGridBakeHash(jsRectangular));

  assert.throws(
    () => bakeGasSim({ resolution: 64, frames: 40, maxSeconds: 0.1 }),
    /maxSeconds 0\.1 passed.*of 40/,
  );

  setGasSimAccelerator(null);
});
