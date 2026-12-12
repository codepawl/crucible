import test from 'node:test';
import assert from 'node:assert/strict';
import { loadParticleBoids } from '../src/mesh.js';

const { createBoids, stepBoids, boidsToInstances, keyedParticlePath, BOID_LIMITS } = await loadParticleBoids();

const BOX = { min: [0, 0, 0], max: [10, 10, 10] };
// CI runs these with coverage on shared runners, many times slower than a laptop, so the bounds sit far above the local times.
const TIMING_BOUND_MS = 6000;
const COLLAPSED_BOUND_MS = 3000;
const NO_RULE = { weight: 0, radius: 1 };
const LOOSE = { maxSpeed: 1000, maxForce: 1000 };

function handState(positions, velocities = positions.map(() => 0)) {
  return { count: positions.length / 3, positions: Float64Array.from(positions), velocities: Float64Array.from(velocities), time: 0 };
}

function closeTo(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-9, `${message ?? ''} [${index}] expected ${value}, got ${actual[index]}`));
}

function meanDistanceToCentre(positions) {
  const count = positions.length / 3;
  const centre = [0, 1, 2].map(axis => positions.reduce((sum, value, index) => sum + (index % 3 === axis ? value : 0), 0) / count);
  let total = 0;
  for (let boid = 0; boid < count; boid++) total += Math.hypot(positions[boid * 3] - centre[0], positions[boid * 3 + 1] - centre[1], positions[boid * 3 + 2] - centre[2]);
  return total / count;
}

test('createBoids scatters count boids inside the bounds, the same for one seed and differently for another', () => {
  const flock = createBoids({ count: 50, seed: 3, bounds: BOX, speed: 2 });
  assert.equal(flock.count, 50);
  assert.equal(flock.positions.length, 150);
  assert.ok(flock.positions.every(value => value >= 0 && value <= 10));
  for (let boid = 0; boid < 50; boid++) assert.ok(Math.hypot(...flock.velocities.subarray(boid * 3, boid * 3 + 3)) <= 2 + 1e-12);
  assert.deepEqual(createBoids({ count: 50, seed: 3, bounds: BOX, speed: 2 }), flock);
  assert.notDeepEqual(createBoids({ count: 50, seed: 4, bounds: BOX, speed: 2 }).positions, flock.positions);
});

test('two boids closer than the separation radius move apart by the hand-computed amount', () => {
  const state = handState([0, 0, 0, 0.5, 0, 0]);
  const rules = { separation: { weight: 1, radius: 1 }, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 100, maxForce: 10 };
  const next = stepBoids(state, 0.1, rules);
  // push = (1 - 0.5 / 1) * maxForce = 5 along the line between them; velocity 0.5 after 0.1 s; position moves 0.05.
  closeTo(next.velocities, [-0.5, 0, 0, 0.5, 0, 0], 'velocities');
  closeTo(next.positions, [-0.05, 0, 0, 0.55, 0, 0], 'positions');
  const beyond = stepBoids(handState([0, 0, 0, 1.5, 0, 0]), 0.1, rules);
  closeTo(beyond.velocities, [0, 0, 0, 0, 0, 0], 'outside the radius nothing pushes');
});

test('coincident boids still separate, along different directions of one axis', () => {
  const next = stepBoids(handState([1, 1, 1, 1, 1, 1]), 0.1, { separation: { weight: 1, radius: 1 }, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 100, maxForce: 10 });
  assert.ok(Math.abs(next.velocities[0] - next.velocities[3]) > 0.1);
});

test('a coincident pair is pushed in exactly opposite directions, whatever the indices', () => {
  const rules = { separation: { weight: 1, radius: 1 }, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 100, maxForce: 10 };
  for (const [low, high] of [[0, 1], [0, 3], [1, 4], [2, 5], [3, 6]]) {
    const positions = Array.from({ length: 7 }, (unused, boid) => (boid === low || boid === high ? [1, 1, 1] : [50 + boid * 10, 0, 0])).flat();
    const next = stepBoids(handState(positions), 0.1, rules);
    const pushLow = [0, 1, 2].map(axis => next.velocities[low * 3 + axis]);
    const pushHigh = [0, 1, 2].map(axis => next.velocities[high * 3 + axis]);
    assert.ok(Math.hypot(...pushLow) > 0.99, `pair ${low},${high} moves`);
    closeTo(pushLow, pushHigh.map(value => -value), `pair ${low},${high} opposite`);
  }
});

test('maxNeighbors keeps the lowest-numbered boids in range, not the nearest', () => {
  const state = handState([0, 0, 0, 4, 0, 0, 3, 0, 0, 0.5, 0, 0]);
  const rules = { separation: NO_RULE, alignment: NO_RULE, cohesion: { weight: 1, radius: 5 }, maxSpeed: 100, maxForce: 100 };
  // Boid 0 sees boids 1 and 2 (x 4 and 3, centre 3.5) and skips the nearer boid 3: velocity 3.5 * 0.1.
  closeTo(stepBoids(state, 0.1, { ...rules, maxNeighbors: 2 }).velocities.subarray(0, 1), [0.35]);
  // With room for all three the centre is (4 + 3 + 0.5) / 3 = 2.5.
  closeTo(stepBoids(state, 0.1, { ...rules, maxNeighbors: 3 }).velocities.subarray(0, 1), [0.25]);
  closeTo(stepBoids(state, 0.1, rules).velocities.subarray(0, 1), [0.25], 'the default of 32 sees all of them');
});

test('with maxNeighbors the grid still gives exactly the brute force bytes, dense and in the far border cell', () => {
  const rules = { separation: { weight: 1.5, radius: 0.8 }, alignment: { weight: 1, radius: 1.5 }, cohesion: { weight: 0.7, radius: 2.5 }, maxSpeed: 3, maxForce: 12 };
  const dense = createBoids({ count: 300, seed: 5, bounds: { min: [0, 0, 0], max: [3, 3, 3] }, speed: 2 });
  const far = { ...dense, positions: dense.positions.map((value, index) => value + (index % 3 === 0 ? 1e12 : 0)) };
  const mixed = handState([1e12, 0, 0, 1e12, 0, 0, 1e12 + 1, 0, 0, 99999.5, 0, 0, 100000.5, 0, 0, 100001.5, 0, 0]);
  for (const [name, start] of [['dense', dense], ['far border cell', far], ['mixed border', mixed]]) {
    for (const maxNeighbors of [1, 4, 32, 256]) {
      let withGrid = start;
      let withBrute = start;
      for (let step = 0; step < 4; step++) {
        withGrid = stepBoids(withGrid, 1 / 30, { ...rules, maxNeighbors, search: 'grid' });
        withBrute = stepBoids(withBrute, 1 / 30, { ...rules, maxNeighbors, search: 'brute' });
      }
      assert.deepEqual(withGrid.positions, withBrute.positions, `${name} maxNeighbors ${maxNeighbors}`);
      assert.deepEqual(withGrid.velocities, withBrute.velocities, `${name} maxNeighbors ${maxNeighbors} velocities`);
    }
  }
});

test('one step of 20000 coincident boids stays near linear', () => {
  const state = handState(new Array(BOID_LIMITS.maxCount * 3).fill(2));
  const started = performance.now();
  const next = stepBoids(state, 1 / 30);
  const elapsed = performance.now() - started;
  assert.ok(next.positions.every(Number.isFinite));
  assert.ok(elapsed < COLLAPSED_BOUND_MS, `one step of 20000 coincident boids took ${elapsed} ms, expected under ${COLLAPSED_BOUND_MS}`);
});

test('cohesion pulls two boids to their centre by the hand-computed amount', () => {
  const state = handState([0, 0, 0, 2, 0, 0]);
  const next = stepBoids(state, 0.5, { separation: NO_RULE, alignment: NO_RULE, cohesion: { weight: 1, radius: 5 }, ...LOOSE });
  // each is pulled by the 2 m offset to the other: velocity 2 * 0.5 = 1, position moves 0.5.
  closeTo(next.velocities, [1, 0, 0, -1, 0, 0]);
  closeTo(next.positions, [0.5, 0, 0, 1.5, 0, 0]);
});

test('a flock with only cohesion contracts and never spreads', () => {
  let flock = createBoids({ count: 120, seed: 9, bounds: BOX, speed: 0 });
  const rules = { separation: NO_RULE, alignment: NO_RULE, cohesion: { weight: 1, radius: 20 }, maxSpeed: 5, maxForce: 5 };
  let previous = meanDistanceToCentre(flock.positions);
  const first = previous;
  for (let step = 0; step < 20; step++) {
    flock = stepBoids(flock, 0.05, rules);
    const now = meanDistanceToCentre(flock.positions);
    assert.ok(now <= previous + 1e-9, `step ${step}: ${now} should not exceed ${previous}`);
    previous = now;
  }
  assert.ok(previous < first * 0.8, `expected a contraction below ${first * 0.8}, got ${previous}`);
});

test('alignment turns two boids to their mean heading', () => {
  const state = handState([0, 0, 0, 0.2, 0, 0], [1, 0, 0, 0, 1, 0]);
  const rules = { separation: NO_RULE, alignment: { weight: 1, radius: 1 }, cohesion: NO_RULE, ...LOOSE };
  const next = stepBoids(state, 0.5, rules);
  // each moves halfway to the other's velocity: both end at (0.5, 0.5, 0).
  closeTo(next.velocities, [0.5, 0.5, 0, 0.5, 0.5, 0]);
  const again = stepBoids(next, 0.5, rules);
  closeTo(again.velocities, [0.5, 0.5, 0, 0.5, 0.5, 0], 'already aligned stays aligned');
});

test('a flock with only alignment ends with velocity directions close together', () => {
  let flock = createBoids({ count: 60, seed: 5, bounds: { min: [0, 0, 0], max: [2, 2, 2] }, speed: 2 });
  const rules = { separation: NO_RULE, alignment: { weight: 2, radius: 10 }, cohesion: NO_RULE, maxSpeed: 10, maxForce: 50 };
  const spread = velocities => {
    const mean = [0, 1, 2].map(axis => velocities.reduce((sum, value, index) => sum + (index % 3 === axis ? value : 0), 0) / 60);
    return Math.hypot(...mean);
  };
  const before = spread(flock.velocities);
  for (let step = 0; step < 40; step++) flock = stepBoids(flock, 0.05, rules);
  let largestDeviation = 0;
  for (let boid = 0; boid < 60; boid++) {
    const speed = Math.hypot(...flock.velocities.subarray(boid * 3, boid * 3 + 3));
    assert.ok(speed > 0);
    largestDeviation = Math.max(largestDeviation, Math.hypot(flock.velocities[boid * 3] - flock.velocities[0], flock.velocities[boid * 3 + 1] - flock.velocities[1], flock.velocities[boid * 3 + 2] - flock.velocities[2]));
  }
  assert.ok(largestDeviation < 0.05, `velocities should agree, largest gap ${largestDeviation}`);
  assert.ok(spread(flock.velocities) >= before * 0.99, 'the shared heading keeps the flock mean');
});

test('goal steers by maxForce and a goal weight of zero does nothing', () => {
  const state = handState([0, 0, 0]);
  const base = { separation: NO_RULE, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 4 };
  // desired velocity 4 along +x, but a force of at most 2 for 0.5 s gives a velocity of 1.
  closeTo(stepBoids(state, 0.5, { ...base, maxForce: 2, goal: [10, 0, 0] }).velocities, [1, 0, 0]);
  closeTo(stepBoids(state, 0.5, { ...base, maxForce: 100, goal: { point: [0, 10, 0], weight: 1 } }).velocities, [0, 2, 0]);
  closeTo(stepBoids(state, 0.5, { ...base, maxForce: 100, goal: { point: [0, 10, 0], weight: 0 } }).velocities, [0, 0, 0]);
});

test('avoid pushes a boid out of a point or sphere and ignores one farther than its radius', () => {
  const state = handState([0, 0, 0]);
  const rules = { separation: NO_RULE, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 100, maxForce: 8 };
  // 0.5 m inside a radius of 1: push (1 - 0.5) * 8 = 4, so 1 m/s after 0.25 s, away from the obstacle at +x.
  closeTo(stepBoids(state, 0.25, { ...rules, avoid: [[0.5, 0, 0]] }).velocities, [-1, 0, 0]);
  // a sphere of radius 4 whose centre is 1 m away: (1 - 1 / 4) * 8 = 6, so 1.5 m/s away along -y after 0.25 s.
  closeTo(stepBoids(state, 0.25, { ...rules, avoid: [{ point: [0, 1, 0], radius: 4 }] }).velocities, [0, -1.5, 0]);
  closeTo(stepBoids(state, 0.25, { ...rules, avoid: [{ point: [3, 0, 0], radius: 1 }] }).velocities, [0, 0, 0]);
});

test('the soft box pushes a boid near a wall back inside and leaves one in the middle alone', () => {
  const rules = { separation: NO_RULE, alignment: NO_RULE, cohesion: NO_RULE, maxSpeed: 100, maxForce: 8, bounds: BOX, containment: { margin: 1 } };
  // 0.2 m from the low x wall with a margin of 1: (1 - 0.2) * 8 = 6.4, times 0.25 s is 1.6 m/s inward.
  closeTo(stepBoids(handState([0.2, 5, 5]), 0.25, rules).velocities, [1.6, 0, 0]);
  closeTo(stepBoids(handState([9.5, 5, 5]), 0.25, rules).velocities, [-1, 0, 0]);
  closeTo(stepBoids(handState([5, 5, 5]), 0.25, rules).velocities, [0, 0, 0]);
});

test('speed never exceeds maxSpeed, whatever the rules ask', () => {
  let flock = createBoids({ count: 150, seed: 2, bounds: BOX, speed: 9 });
  const rules = { maxSpeed: 2.5, maxForce: 60, goal: [5, 5, 5], avoid: [[2, 2, 2]], bounds: BOX };
  for (let step = 0; step < 30; step++) {
    flock = stepBoids(flock, 0.05, rules);
    for (let boid = 0; boid < 150; boid++) assert.ok(Math.hypot(...flock.velocities.subarray(boid * 3, boid * 3 + 3)) <= 2.5 + 1e-9);
  }
});

test('the same seed and steps give the same bytes, and stepping leaves its input alone', () => {
  const run = () => {
    let flock = createBoids({ count: 300, seed: 7, bounds: BOX });
    for (let step = 0; step < 15; step++) flock = stepBoids(flock, 1 / 30, { goal: [8, 8, 8], bounds: BOX });
    return flock;
  };
  const first = run();
  assert.deepEqual(run(), first);
  const state = createBoids({ count: 20, seed: 1, bounds: BOX });
  const copy = { ...state, positions: state.positions.slice(), velocities: state.velocities.slice() };
  const next = stepBoids(state, 0.1);
  assert.deepEqual(state, copy);
  assert.notDeepEqual(next.positions, state.positions);
  assert.equal(next.time, 0.1);
});

test('the grid search gives exactly the brute force result on 200 boids', () => {
  const rules = { separation: { weight: 1.5, radius: 0.8 }, alignment: { weight: 1, radius: 1.5 }, cohesion: { weight: 0.7, radius: 2.5 }, maxSpeed: 3, maxForce: 12, goal: [5, 5, 5], bounds: BOX };
  let withGrid = createBoids({ count: 200, seed: 11, bounds: BOX, speed: 2 });
  let withBrute = withGrid;
  for (let step = 0; step < 12; step++) {
    withGrid = stepBoids(withGrid, 1 / 30, { ...rules, search: 'grid' });
    withBrute = stepBoids(withBrute, 1 / 30, { ...rules, search: 'brute' });
  }
  assert.deepEqual(withGrid.positions, withBrute.positions);
  assert.deepEqual(withGrid.velocities, withBrute.velocities);
  assert.ok(withGrid.positions.some((value, index) => value !== createBoids({ count: 200, seed: 11, bounds: BOX, speed: 2 }).positions[index]));
});

test('boidsToInstances faces the velocity, keeps the position and honours orient, forward and scale', () => {
  const state = handState([1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 0, 2, 2, 0, 0, 0, 0, 0]);
  const facing = boidsToInstances(state);
  assert.ok(facing instanceof Float32Array);
  assert.equal(facing.length, 48);
  // +z velocity with +y up is the identity turn; +x velocity sends the instance z axis to +x, its x axis to -z.
  closeTo(facing.subarray(0, 16), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
  closeTo(facing.subarray(16, 32), [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 4, 5, 6, 1]);
  closeTo(facing.subarray(32, 48), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1]);
  closeTo(boidsToInstances(state, { orient: 'none' }).subarray(16, 32), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]);
  closeTo(boidsToInstances(state, { forward: 'x' }).subarray(16, 32), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]);
  closeTo(boidsToInstances(state, { forward: 'y' }).subarray(16, 32).slice(4, 8), [1, 0, 0, 0]);
  closeTo(boidsToInstances(state, { scale: 2 }).subarray(0, 16), [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1]);
  for (let boid = 0; boid < 3; boid++) {
    const matrix = boidsToInstances(state, { forward: 'y' }).subarray(boid * 16, boid * 16 + 16);
    const columns = [0, 4, 8].map(offset => Array.from(matrix.subarray(offset, offset + 3)));
    const [x, y, z] = columns;
    const determinant = x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]);
    assert.ok(Math.abs(determinant - 1) < 1e-6, `boid ${boid} keeps a right handed frame`);
  }
});

test('a straight up velocity still gives a valid frame', () => {
  const matrix = boidsToInstances(handState([0, 0, 0], [0, 3, 0]));
  assert.ok(matrix.every(Number.isFinite));
  closeTo(matrix.subarray(8, 11), [0, 1, 0]);
});

test('bad input is refused with an error that says what to pass', () => {
  assert.throws(() => createBoids({ count: 0, bounds: BOX }), /count as an integer from 1 to 20000/);
  assert.throws(() => createBoids({ count: BOID_LIMITS.maxCount + 1, bounds: BOX }), /count/);
  assert.throws(() => createBoids({ count: 5 }), /bounds needs/);
  assert.throws(() => createBoids({ count: 5, bounds: { min: [0, 0, 0], max: [0, 1, 1] } }), /bounds\.max\[0\]/);
  const state = createBoids({ count: 5, bounds: BOX });
  assert.throws(() => stepBoids(state, 0), /dt/);
  assert.throws(() => stepBoids(state, 1), /dt/);
  assert.throws(() => stepBoids({ count: 5 }, 0.1), /state from createBoids/);
  assert.throws(() => stepBoids(state, 0.1, { maxSpeed: 0 }), /rules\.maxSpeed/);
  assert.throws(() => stepBoids(state, 0.1, { separation: { radius: -1 } }), /rules\.separation\.radius/);
  assert.throws(() => stepBoids(state, 0.1, { goal: [1, 2] }), /rules\.goal/);
  assert.throws(() => stepBoids(state, 0.1, { avoid: [[0, 0, 0, 0]] }), /rules\.avoid\[0\]/);
  assert.throws(() => stepBoids(state, 0.1, { search: 'tree' }), /rules\.search/);
  for (const bad of [0, 257, 1.5, NaN, '8']) assert.throws(() => stepBoids(state, 0.1, { maxNeighbors: bad }), /rules\.maxNeighbors needs a whole number from 1 to 256/);
  const withNaN = createBoids({ count: 5, bounds: BOX });
  withNaN.positions[7] = NaN;
  assert.throws(() => stepBoids(withNaN, 0.1), /positions\[7\] \(boid 2\)/);
  const withInfinity = createBoids({ count: 5, bounds: BOX });
  withInfinity.velocities[4] = Infinity;
  assert.throws(() => boidsToInstances(withInfinity), /velocities\[4\] \(boid 1\)/);
  assert.throws(() => boidsToInstances(state, { forward: 'w' }), /forward/);
  assert.throws(() => boidsToInstances(state, { orient: 'spin' }), /orient/);
});

test('a 2000 boid step stays within a bound far above its local time', () => {
  let flock = createBoids({ count: 2000, seed: 1, bounds: { min: [0, 0, 0], max: [40, 40, 40] } });
  const rules = { separation: { weight: 1.5, radius: 1 }, alignment: { weight: 1, radius: 2 }, cohesion: { weight: 1, radius: 2 } };
  const started = performance.now();
  for (let step = 0; step < 10; step++) flock = stepBoids(flock, 1 / 30, rules);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < TIMING_BOUND_MS, `10 steps of 2000 boids took ${elapsed} ms, expected under ${TIMING_BOUND_MS}`);
});

test('keyedParticlePath refuses a target that is one of the keys and leaves the keys alone', () => {
  const keys = [{ time: 0, points: new Float64Array([0, 0, 0]) }, { time: 1, points: new Float64Array([4, 0, 0]) }];
  assert.throws(() => keyedParticlePath(keys, 0.5, { target: keys[1].points }), /keys\[1\]\.points/);
  assert.throws(() => keyedParticlePath(keys, 0.5, { target: keys[0].points.subarray(0, 3) }), /keys\[0\]\.points/);
  assert.deepEqual(Array.from(keys[1].points), [4, 0, 0]);
  closeTo(keyedParticlePath(keys, 0.5, { target: new Float64Array(3) }), [2, 0, 0]);
});

const POINT_KEYS = [
  { time: 0, points: [0, 0, 0, 2, 4, 6] },
  { time: 2, points: [2, 2, 2, 4, 0, 0] },
];

test('linear keyed particles are at the hand-computed point between two keys', () => {
  closeTo(keyedParticlePath(POINT_KEYS, 1, { interpolation: 'linear' }), [1, 1, 1, 3, 2, 3]);
  closeTo(keyedParticlePath(POINT_KEYS, 0.5, { interpolation: 'linear' }), [0.5, 0.5, 0.5, 2.5, 3, 4.5]);
  closeTo(keyedParticlePath(POINT_KEYS, 0, { interpolation: 'linear' }), POINT_KEYS[0].points);
  closeTo(keyedParticlePath(POINT_KEYS, 2, { interpolation: 'linear' }), POINT_KEYS[1].points);
});

test('keyed particles hold before the first key and after the last unless they loop', () => {
  closeTo(keyedParticlePath(POINT_KEYS, -5), POINT_KEYS[0].points);
  closeTo(keyedParticlePath(POINT_KEYS, 9), POINT_KEYS[1].points);
  const loop = { loop: true, interpolation: 'linear' };
  const oneAxis = [{ time: 0, points: [0, 0, 0] }, { time: 2, points: [4, 0, 0] }];
  // the way back from the last key takes the average gap (2 s), so the period is 4 s.
  closeTo(keyedParticlePath(oneAxis, 3, loop), [2, 0, 0]);
  closeTo(keyedParticlePath(oneAxis, 5, loop), [2, 0, 0]);
  closeTo(keyedParticlePath(oneAxis, 4, loop), [0, 0, 0]);
  closeTo(keyedParticlePath(oneAxis, -1, loop), [2, 0, 0]);
});

const CURVED_KEYS = [0, 0, 1, 3].map((x, index) => ({ time: index, points: [x, 0, 0, 0, x * 2, 0] }));

test('spline keyed particles pass through every key and differ from linear in between', () => {
  CURVED_KEYS.forEach(key => closeTo(keyedParticlePath(CURVED_KEYS, key.time), key.points, `key at ${key.time}`));
  // Catmull-Rom between 0 and 1 with neighbours 0 and 3 at the half way point: 0.5 * (0.5 + 0.25) = 0.375, linear says 0.5.
  closeTo(keyedParticlePath(CURVED_KEYS, 1.5).subarray(0, 1), [0.375]);
  closeTo(keyedParticlePath(CURVED_KEYS, 1.5, { interpolation: 'linear' }).subarray(0, 1), [0.5]);
});

test('spline with two keys is a straight line, and a looped spline passes through every key', () => {
  closeTo(keyedParticlePath(POINT_KEYS, 0.5), [0.5, 0.5, 0.5, 2.5, 3, 4.5]);
  CURVED_KEYS.forEach(key => closeTo(keyedParticlePath(CURVED_KEYS, key.time, { loop: true }), key.points, `looped key at ${key.time}`));
  closeTo(keyedParticlePath(CURVED_KEYS, 7, { loop: true }).subarray(0, 1), keyedParticlePath(CURVED_KEYS, 7 - 4, { loop: true }).subarray(0, 1));
});

test('keyed particles fill a given target and reject malformed keys', () => {
  const target = new Float64Array(6);
  assert.equal(keyedParticlePath(POINT_KEYS, 1, { target, interpolation: 'linear' }), target);
  closeTo(target, [1, 1, 1, 3, 2, 3]);
  assert.throws(() => keyedParticlePath([POINT_KEYS[0]], 0), /2 to 16/);
  assert.throws(() => keyedParticlePath(Array.from({ length: 17 }, (unused, index) => ({ time: index, points: [0, 0, 0] })), 0), /2 to 16/);
  assert.throws(() => keyedParticlePath([POINT_KEYS[0], { time: 1, points: [0, 0, 0] }], 0), /keys\[1\]\.points needs 6/);
  assert.throws(() => keyedParticlePath([POINT_KEYS[0], { time: 0, points: POINT_KEYS[1].points }], 0), /keys\[1\]\.time/);
  assert.throws(() => keyedParticlePath(POINT_KEYS, 0, { interpolation: 'cubic' }), /interpolation/);
  assert.throws(() => keyedParticlePath(POINT_KEYS, Number.NaN), /time/);
  assert.throws(() => keyedParticlePath(POINT_KEYS, 0, { target: new Float64Array(3) }), /target needs 6/);
});
