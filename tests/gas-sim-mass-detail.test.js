// The grid gas simulation (#1735): mass conservation, dissipation, vorticity confinement and detail modulation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bakeGasSim } from '../src/gas-sim.js';

const SMALL = { resolution: 32 };

function frameHashes(bake) {
  return bake.frames.map(frame => createHash('sha256')
    .update(Buffer.from(frame.density.buffer))
    .update(Buffer.from(frame.temperature.buffer))
    .update(Buffer.from(frame.flame.buffer))
    .digest('hex'));
}

function totalDensity(frame) {
  let total = 0;
  for (const value of frame.density) total += value;
  return total;
}

// Mean and spread of detailed density over plain density across the cells that hold smoke, and how many empty cells stayed empty.
function modulationStatistics(plainFrame, detailedFrame) {
  const ratios = [];
  let filledEmptyCells = 0;
  plainFrame.density.forEach((plainDensity, index) => {
    if (plainDensity === 0) filledEmptyCells += detailedFrame.density[index] === 0 ? 0 : 1;
    else if (plainDensity > 0.01) ratios.push(detailedFrame.density[index] / plainDensity);
  });
  const mean = ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length;
  const spread = Math.sqrt(ratios.reduce((sum, ratio) => sum + (ratio - mean) ** 2, 0) / ratios.length);
  return { mean, spread, filledEmptyCells, count: ratios.length };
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

// Perimeter over the square root of the area of the thresholded smoke in one horizontal slice: a smooth blob is low, a ragged one high.
function silhouetteRoughness(frame, bake, sliceY, threshold) {
  const [nx, ny, nz] = bake.resolution;
  const inside = (x, z) => x >= 0 && z >= 0 && x < nx && z < nz && frame.density[x + nx * (sliceY + ny * z)] > threshold;
  let area = 0;
  let perimeter = 0;
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      if (!inside(x, z)) continue;
      area++;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!inside(x + dx, z + dz)) perimeter++;
    }
  }
  assert.ok(area > 20, `the slice holds ${area} smoke cells, too few to measure`);
  return perimeter / Math.sqrt(area);
}

// A burst, then 3 s with the source off: no fuel to burn, so the only thing that can change the smoke mass is the solver. The 8 m box keeps
// the plume inside, so nothing leaves through the open sides or the top.
const NO_SOURCE = { ...SMALL, frames: 72, burstFuel: 0, cellSize: 0.25 };
const FIRST_QUIET_FRAME = 10;

for (const advection of ['maccormack', 'semi-lagrangian']) {
  test(`smoke mass stays constant for 72 frames with no source and no dissipation (${advection})`, () => {
    const bake = bakeGasSim({ ...NO_SOURCE, dissipation: 0, advection });
    const afterBurst = totalDensity(bake.frames[FIRST_QUIET_FRAME]);
    for (const frame of [20, 40, 71]) {
      const drift = totalDensity(bake.frames[frame]) / afterBurst - 1;
      assert.ok(Math.abs(drift) < 0.02, `mass drifted ${(drift * 100).toFixed(2)}% by frame ${frame}`);
    }
  });
}

test('smoke mass decays by the dissipation factor and by nothing else', () => {
  const rate = 0.4;
  const bake = bakeGasSim({ ...NO_SOURCE, dissipation: rate });
  const seconds = (71 - FIRST_QUIET_FRAME) / bake.fps;
  const expected = Math.exp(-rate * seconds);
  const measured = totalDensity(bake.frames[71]) / totalDensity(bake.frames[FIRST_QUIET_FRAME]);
  assert.ok(Math.abs(measured / expected - 1) < 0.02, `mass fell to ${measured.toFixed(4)} of its value, expected ${expected.toFixed(4)}`);
});

test('smoke that rises out of a small box only ever leaves, it is never made', () => {
  const bake = bakeGasSim({ ...SMALL, frames: 72, burstFuel: 0, dissipation: 0 });
  const afterBurst = totalDensity(bake.frames[FIRST_QUIET_FRAME]);
  let previous = afterBurst;
  bake.frames.slice(FIRST_QUIET_FRAME).forEach((frame, index) => {
    const mass = totalDensity(frame);
    assert.ok(mass <= previous * 1.005, `mass grew from ${previous.toFixed(2)} to ${mass.toFixed(2)} at frame ${FIRST_QUIET_FRAME + index}`);
    previous = mass;
  });
  assert.ok(previous < afterBurst * 0.98, 'the plume should have left the 4 m box by the end');
});

test('vorticity confinement makes the silhouette more ragged', () => {
  const settings = { resolution: 40, frames: 24, burstFuel: 0 };
  const smooth = bakeGasSim({ ...settings, vorticity: 0 });
  const confined = bakeGasSim({ ...settings, vorticity: 8 });
  const smoothRoughness = silhouetteRoughness(smooth.frames[23], smooth, 12, 0.15);
  const confinedRoughness = silhouetteRoughness(confined.frames[23], confined, 12, 0.15);
  assert.ok(confinedRoughness > smoothRoughness * 1.3, `roughness ${smoothRoughness.toFixed(2)} without, ${confinedRoughness.toFixed(2)} with confinement`);
});

test('detail 0 leaves the bake byte for byte as it was and detail adds small puffs without moving the cloud', () => {
  const options = { resolution: 32, frames: 24, seed: 5 };
  const plain = bakeGasSim(options);
  const explicitZero = bakeGasSim({ ...options, detail: 0 });
  assert.deepEqual(frameHashes(explicitZero), frameHashes(plain));

  const detailed = bakeGasSim({ ...options, detail: 1 });
  assert.deepEqual(frameHashes(bakeGasSim({ ...options, detail: 1 })), frameHashes(detailed), 'the same seed gives the same bytes');
  assert.notDeepEqual(frameHashes(detailed), frameHashes(plain));

  const lastIndex = options.frames - 1;
  const plainMass = totalDensity(plain.frames[lastIndex]);
  const detailedMass = totalDensity(detailed.frames[lastIndex]);
  assert.ok(Math.abs(detailedMass / plainMass - 1) < 0.15, `noise keeps the smoke mass within 15 percent, got ${detailedMass / plainMass}`);
  assert.ok(Math.abs(densityCentroidHeight(detailed.frames[lastIndex], detailed) - densityCentroidHeight(plain.frames[lastIndex], plain)) < 0.4, 'the cloud stays where the sim put it');
  for (const value of detailed.frames[lastIndex].density) assert.ok(Number.isFinite(value) && value >= 0);

  const statistics = modulationStatistics(plain.frames[lastIndex], detailed.frames[lastIndex]);
  assert.ok(statistics.count > 500, `the frame holds smoke to measure, got ${statistics.count} cells`);
  assert.ok(statistics.spread > 0.2, `detail 1 mottles the smoke, got a spread of ${statistics.spread}`);
  assert.ok(Math.abs(statistics.mean - 1) < 0.15, `the mean stays near 1, got ${statistics.mean}`);
  assert.equal(statistics.filledEmptyCells, 0, 'empty cells stay empty');
});

test('detail is checked and the velocity channels are not warped', () => {
  assert.throws(() => bakeGasSim({ resolution: 16, frames: 1, detail: 2 }), /detail must be a number from 0 to 1/);
  const withVelocity = bakeGasSim({ resolution: 16, frames: 2, velocity: true, detail: 1 });
  const plainVelocity = bakeGasSim({ resolution: 16, frames: 2, velocity: true });
  assert.deepEqual(withVelocity.frames[1].velocityX, plainVelocity.frames[1].velocityX);
});
