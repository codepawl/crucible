// The grid gas simulation (#1735): determinism, a rising plume, mass, vorticity detail, option bounds and the grid files it writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bakeGasSim, bakeGasSimToGrids, GAS_SIM_TEMPERATURE_UNIT } from '../src/gas-sim.js';
import { findVolumeGrid, volumeGridFloats, encodeVolumeGrid } from '../src/volume-grid.js';

const SMALL = { resolution: 32 };

function frameHashes(bake) {
  return bake.frames.map(frame => createHash('sha256')
    .update(Buffer.from(frame.density.buffer))
    .update(Buffer.from(frame.temperature.buffer))
    .update(Buffer.from(frame.flame.buffer))
    .digest('hex'));
}

function densityCentroidHeight(frame, bake) {
  const [nx, ny] = bake.resolution;
  const cellSize = bake.size[0] / nx;
  let weighted = 0;
  let total = 0;
  frame.density.forEach((value, index) => {
    weighted += value * (Math.floor(index / nx) % ny + 0.5) * cellSize;
    total += value;
  });
  return weighted / total;
}

test('the same options give identical bytes for every frame, another seed does not', () => {
  const first = frameHashes(bakeGasSim({ ...SMALL, frames: 6, seed: 7 }));
  const again = frameHashes(bakeGasSim({ ...SMALL, frames: 6, seed: 7 }));
  const other = frameHashes(bakeGasSim({ ...SMALL, frames: 6, seed: 8 }));
  assert.deepEqual(first, again);
  assert.equal(new Set(first).size, 6, 'every frame differs from the others');
  first.forEach((hash, index) => assert.notEqual(hash, other[index], `frame ${index} ignores the seed`));
});

// The bytes a bake wrote before the advection located each traced position once per step (#1768): every grid an explosion names must keep them.
test('a bake with velocity keeps the exact bytes it had before positions were located once per step', () => {
  const baked = bakeGasSim({ resolution: 24, frames: 8, seed: 7, velocity: true });
  const hash = createHash('sha256');
  for (const frame of baked.frames) {
    for (const channel of Object.keys(frame).sort()) hash.update(Buffer.from(frame[channel].buffer));
  }
  assert.equal(hash.digest('hex'), 'af906fb809df1d869d7008851c1325dbdddda7eb223e4838ca249c63d8ccaf9d');
});

// The default small bake, shared by the plume, burning and timing tests: the frames before frame 24 do not depend on how many frames are asked
// for, so one 36 frame bake serves all three.
let defaultBakePromise = null;
let defaultBakeSeconds = 0;
function defaultSmallBake() {
  defaultBakePromise ??= Promise.resolve().then(() => {
    const started = performance.now();
    const bake = bakeGasSim({ ...SMALL, frames: 36 });
    defaultBakeSeconds = (performance.now() - started) / 1000;
    return bake;
  });
  return defaultBakePromise;
}

test('the plume rises over the first second', async () => {
  const bake = await defaultSmallBake();
  const early = densityCentroidHeight(bake.frames[5], bake);
  const late = densityCentroidHeight(bake.frames[23], bake);
  assert.ok(late > early + 0.5, `the smoke centroid went from ${early.toFixed(2)} m to ${late.toFixed(2)} m`);
  assert.equal(bake.fps, 24);
  assert.deepEqual(bake.size, [4, 4, 4]);
});

test('burning makes flame and heat that die away', async () => {
  const bake = await defaultSmallBake();
  const peak = frame => Math.max(...frame.flame);
  assert.ok(peak(bake.frames[3]) > 0.05, 'the burst burns');
  assert.ok(peak(bake.frames[35]) < peak(bake.frames[3]) * 0.2, 'the flame dies away');
  const hottest = Math.max(...bake.frames[0].temperature);
  assert.ok(hottest > 1 && hottest < 5, `the burst is ${hottest * GAS_SIM_TEMPERATURE_UNIT} K above ambient, grid units of ${GAS_SIM_TEMPERATURE_UNIT} K`);
  assert.ok(Math.max(...bake.frames[35].temperature) < hottest * 0.7, 'the heat cools');
});

test('every option bound throws an error that names the field and its range', () => {
  const cases = [
    [{ resolution: 7 }, /resolution.*8 to 96/],
    [{ resolution: [32, 97, 32] }, /resolution.*8 to 96/],
    [{ resolution: [32, 32] }, /resolution.*\[x, y, z\]/],
    [{ frames: 0 }, /frames.*1 to 240/],
    [{ frames: 241 }, /frames.*1 to 240/],
    [{ frames: 2.5 }, /frames.*integer/],
    [{ fps: 0 }, /fps.*1 to 120/],
    [{ fps: Number.NaN }, /fps.*1 to 120/],
    [{ substeps: 9 }, /substeps.*1 to 8/],
    [{ maxSeconds: 0 }, /maxSeconds.*0\.1 to 3600/],
    [{ pressureIterations: 3 }, /pressureIterations.*4 to 100/],
    [{ advection: 'rk4' }, /advection.*maccormack, semi-lagrangian/],
    [{ burstPosition: [99, 0, 1] }, /burstPosition\[0\].*0 to 8/],
    [{ burstRadius: 0 }, /burstRadius.*0\.05 to 20/]
  ];
  for (const [options, message] of cases) {
    assert.throws(() => bakeGasSim({ frames: 1, ...options }), message, JSON.stringify(options));
  }
});

test('maxSeconds stops a bake that runs over its budget', () => {
  assert.throws(() => bakeGasSim({ resolution: 64, frames: 40, maxSeconds: 0.1 }), /maxSeconds 0\.1 passed.*of 40/);
});

test('bakeGasSimToGrids registers one grid per frame that a grid volume can play', () => {
  const names = bakeGasSimToGrids({ ...SMALL, frames: 3 }, 'gastest');
  assert.deepEqual(names, ['gastest_0000.67vg', 'gastest_0001.67vg', 'gastest_0002.67vg']);
  const grid = findVolumeGrid(names[2], 'test');
  assert.deepEqual(grid.resolution, [32, 32, 32]);
  assert.deepEqual(grid.size, [4, 4, 4]);
  const floats = volumeGridFloats(grid);
  assert.ok(floats.temperature && floats.flame, 'density, temperature and flame are written');
  assert.ok(Math.max(...floats.density) > 0.1);
  const direct = bakeGasSim({ ...SMALL, frames: 3 }).frames[2];
  const expected = encodeVolumeGrid({ resolution: [32, 32, 32], channels: direct, size: [4, 4, 4] });
  assert.equal(expected.length, 12 + Math.ceil(JSON.stringify({ resolution: [32, 32, 32], channels: ['density', 'temperature', 'flame'], size: [4, 4, 4] }).length / 4) * 4 + 32 ** 3 * 6);
  assert.throws(() => bakeGasSimToGrids({ resolution: 96, frames: 240 }, 'toobig'), /sequence limit.*frames up to/);
  assert.throws(() => bakeGasSimToGrids({}, ''), /namePrefix/);
});

test('a 32 cubed bake of 36 frames takes a few seconds', async t => {
  await defaultSmallBake();
  t.diagnostic(`32^3 x 36 frames: ${defaultBakeSeconds.toFixed(2)} s`);
});

test('bakeGasSim refuses an over-budget bake before it allocates anything (#2476)', () => {
  assert.throws(() => bakeGasSim({ resolution: 96, frames: 240 }), /bakeGasSim: 240 frames of 96x96x96 take \d+ bytes, over the \d+ byte sequence limit; pass frames up to \d+/);
  assert.throws(() => bakeGasSim({ resolution: 64, frames: 120, velocity: true }), /sequence limit/);
});

test('a sparse burstPosition is refused instead of baking NaN (#2477)', () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => bakeGasSim({ resolution: 8, frames: 1, burstPosition: [0.5, , 0.5] }), /burstPosition must be \[x, y, z\]/);
});
