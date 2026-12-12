import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadHairGroomBrushes } from '../src/mesh.js';
import { groomStrands } from '../src/hair-groom.js';

const { snakeHookStrands, adjustStrandDensity, HAIR_BRUSH_LIMITS } = await loadHairGroomBrushes();

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const segmentLengths = points => points.slice(1).map((point, index) => distance(point, points[index]));
const upright = (root, rings = 3, step = 0.1) => Array.from({ length: rings }, (_, ring) => [root[0], root[1] + step * ring, root[2]]);
const closeTo = (actual, expected, tolerance = 1e-12) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);

test('the existing groom strokes still give the same bytes', () => {
  const base = [0, 1, 2, 3].map(index => [[index, 0, 0], [index, 1, 0], [index, 2, 0], [index, 3, 0]]);
  const strokes = [
    { type: 'comb', center: [1, 1, 0], radius: 4, strength: 1, direction: [1, 0, 0], falloff: 'constant' },
    { type: 'cut', center: [2, 3, 0], radius: 3, strength: 0.5, falloff: 'linear' },
    { type: 'length', center: [0, 2, 0], radius: 5, strength: 0.25, falloff: 'constant' },
  ];
  const result = groomStrands(base, base.map(() => [0, 1, 0]), 3, { groom: strokes });
  assert.equal(createHash('sha256').update(JSON.stringify(result)).digest('hex'), '244c6233b70fd6233f8b6fbe1c466b8228ac06d838b39e4ec10219da56691c92');
});

test('the loader gives both brushes', () => {
  assert.equal(typeof snakeHookStrands, 'function');
  assert.equal(typeof adjustStrandDensity, 'function');
});

const hookOptions = { center: [0, 1, 0], radius: 2, drag: [1, 0, 0], strength: 1, falloff: 'constant' };

test('snake hook swings a tip under the brush centre by the hand-worked amount', () => {
  const [hooked] = snakeHookStrands([[[0, 0, 0], [0, 1, 0]]], hookOptions);
  // The target is (1, 1, 0); the segment of length 1 turns toward it from the root: (1, 1) / sqrt(2).
  closeTo(hooked[1][0], Math.SQRT1_2);
  closeTo(hooked[1][1], Math.SQRT1_2);
  closeTo(hooked[1][2], 0);
  assert.deepEqual(hooked[0], [0, 0, 0]);
});

test('snake hook moves the tip along the stroke and flips with it', () => {
  const [forward] = snakeHookStrands([[[0, 0, 0], [0, 1, 0]]], hookOptions);
  const [backward] = snakeHookStrands([[[0, 0, 0], [0, 1, 0]]], { ...hookOptions, drag: [-1, 0, 0] });
  assert.ok(forward[1][0] > 0.7 && backward[1][0] < -0.7);
  closeTo(forward[1][0], -backward[1][0]);
});

test('snake hook scales with strength and a zero strength moves nothing', () => {
  const [half] = snakeHookStrands([[[0, 0, 0], [0, 1, 0]]], { ...hookOptions, strength: 0.5 });
  // Target (0.5, 1, 0) normalised: 0.5 / sqrt(1.25).
  closeTo(half[1][0], 0.5 / Math.sqrt(1.25));
  closeTo(half[1][1], 1 / Math.sqrt(1.25));
  const [none] = snakeHookStrands([[[0, 0, 0], [0, 1, 0]]], { ...hookOptions, strength: 0 });
  assert.deepEqual(none, [[0, 0, 0], [0, 1, 0]]);
});

test('snake hook moves the tip of a longer strand more than the points before it', () => {
  const [hooked] = snakeHookStrands([upright([0, 0, 0], 3, 1)], { center: [0, 2, 0], radius: 1.5, drag: [0.5, 0, 0], strength: 1, falloff: 'constant' });
  assert.ok(hooked[2][0] > hooked[1][0] && hooked[1][0] > 0);
  // The first point has t = 1/2: target (0.25, 1, 0), pulled onto the unit sphere round the root.
  closeTo(hooked[1][0], 0.25 / Math.hypot(0.25, 1));
  closeTo(hooked[1][1], 1 / Math.hypot(0.25, 1));
});

test('snake hook keeps every segment length, the roots and the points outside the radius', () => {
  const strands = [];
  for (let strand = 0; strand < 12; strand++) {
    const root = [strand * 0.13, 0, (strand % 4) * 0.21];
    strands.push(Array.from({ length: 6 }, (_, ring) => [root[0] + 0.02 * ring * (strand % 3), root[1] + 0.3 * ring, root[2] - 0.01 * ring * ring]));
  }
  const options = { center: [0.5, 1.4, 0.3], radius: 0.7, drag: [0.4, 0.2, -0.3], strength: 0.9, falloff: 'smooth' };
  const hooked = snakeHookStrands(strands, options);
  let moved = 0;
  hooked.forEach((points, strand) => {
    assert.deepEqual(points[0], strands[strand][0]);
    segmentLengths(points).forEach((length, index) => {
      const original = segmentLengths(strands[strand])[index];
      assert.ok(Math.abs(length - original) / original < 1e-6);
    });
    points.forEach((point, ring) => {
      const inside = distance(strands[strand][ring], options.center) < options.radius;
      if (!inside) assert.deepEqual(point, strands[strand][ring], `strand ${strand} point ${ring} is outside the radius`);
      else if (distance(point, strands[strand][ring]) > 1e-9) moved++;
    });
  });
  assert.ok(moved > 5, `only ${moved} points moved, so the check above proved little`);
});

test('snake hook leaves a strand whose tip is outside the brush and does not change its input', () => {
  const strand = upright([5, 0, 0], 4, 1);
  const before = JSON.stringify([strand]);
  const [result] = snakeHookStrands([strand], { ...hookOptions, center: [0, 0, 0], radius: 1 });
  assert.deepEqual(result, strand);
  assert.notEqual(result, strand);
  assert.equal(JSON.stringify([strand]), before);
});

test('snake hook refuses bad input and names what to pass', () => {
  const strand = [[0, 0, 0], [0, 1, 0]];
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, drag: [0, 0, 0] }), /snakeHook\.drag.*not \[0, 0, 0\]/);
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, drag: undefined }), /snakeHook\.drag.*array of 3 numbers/);
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, radius: 0 }), /snakeHook\.radius/);
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, strength: 2 }), /snakeHook\.strength/);
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, falloff: 'sharp' }), /one of smooth, linear, constant/);
  assert.throws(() => snakeHookStrands([strand], { ...hookOptions, speed: 1 }), /no such field/);
  assert.throws(() => snakeHookStrands([], hookOptions), /1 to 16384 strands/);
});

const grid = (columns, rows, gap) => {
  const strands = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) strands.push(upright([column * gap, 0, row * gap], 3, 0.1));
  return strands;
};
const minimumRootSpacing = strands => {
  let smallest = Infinity;
  for (let a = 0; a < strands.length; a++) for (let b = a + 1; b < strands.length; b++) smallest = Math.min(smallest, distance(strands[a][0], strands[b][0]));
  return smallest;
};
const bytesOf = result => createHash('sha256').update(JSON.stringify(result.strands)).digest('hex');

test('density removal on a line keeps roots at least the spacing apart, by hand-checked count', () => {
  const line = Array.from({ length: 11 }, (_, index) => upright([index * 0.1, 0, 0]));
  const options = { center: [0.5, 0, 0], radius: 10, spacing: 0.25, mode: 'remove' };
  for (const seed of [1, 2, 3, 4]) {
    const result = adjustStrandDensity(line, { ...options, seed });
    assert.ok(minimumRootSpacing(result.strands) >= 0.25, `seed ${seed}`);
    // Roots sit on a 0.1 grid, so kept neighbours are 3 steps or more apart (3 to 4 kept strands per 11) and no gap can hold another.
    assert.ok(result.strands.length >= 3 && result.strands.length <= 4, `seed ${seed} kept ${result.strands.length}`);
    assert.equal(result.removedCount, 11 - result.strands.length);
    assert.equal(result.addedCount, 0);
  }
});

test('density removal keeps strands outside the brush untouched and in order', () => {
  const dense = grid(10, 1, 0.05);
  const result = adjustStrandDensity(dense, { center: [0.1, 0, 0], radius: 0.12, spacing: 0.2, mode: 'remove' });
  const outside = dense.map((_, index) => index).filter(index => distance(dense[index][0], [0.1, 0, 0]) > 0.12);
  outside.forEach(index => assert.ok(result.keptIndexes.includes(index)));
  assert.deepEqual(result.keptIndexes, [...result.keptIndexes].sort((a, b) => a - b));
  const underBrush = result.strands.filter(points => distance(points[0], [0.1, 0, 0]) <= 0.12);
  assert.ok(minimumRootSpacing(underBrush) >= 0.2);
  assert.ok(result.removedCount > 0);
});

test('density: the same seed gives identical bytes and another seed a different valid result', () => {
  const dense = grid(12, 12, 0.05);
  const options = { center: [0.3, 0, 0.3], radius: 0.4, spacing: 0.12, mode: 'remove' };
  const first = adjustStrandDensity(dense, { ...options, seed: 7 });
  const again = adjustStrandDensity(dense, { ...options, seed: 7 });
  const other = adjustStrandDensity(dense, { ...options, seed: 8 });
  assert.equal(bytesOf(first), bytesOf(again));
  assert.notEqual(bytesOf(first), bytesOf(other));
  assert.ok(minimumRootSpacing(other.strands.filter(points => distance(points[0], options.center) <= options.radius)) >= options.spacing);
});

const sparse = () => [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]].map((root, index) => upright(root, 3, 0.1 + 0.05 * index));
const addOptions = { center: [0.5, 0, 0.5], radius: 0.8, spacing: 0.2, mode: 'add', maxAdded: 200 };

test('density add fills gaps: count rises, new roots are inside the brush and at least the spacing from all others', () => {
  const before = sparse();
  const result = adjustStrandDensity(before, { ...addOptions, seed: 1 });
  // Measured on this input for seeds 1 to 3: 10, 13 and 15 added. The bound is loose on purpose and only says the count rises well above the 4 given.
  assert.ok(result.addedCount >= 5, `added ${result.addedCount}`);
  assert.equal(result.strands.length, 4 + result.addedCount);
  assert.deepEqual(result.strands.slice(0, 4), before);
  assert.ok(minimumRootSpacing(result.strands) >= 0.2);
  result.strands.slice(4).forEach(points => assert.ok(distance(points[0], addOptions.center) <= addOptions.radius));
});

test('density add gives new strands their neighbours point count and a blend of their shape', () => {
  const result = adjustStrandDensity(sparse(), { ...addOptions, seed: 2 });
  const stepOf = points => points[1][1] - points[0][1];
  result.strands.slice(4).forEach(points => {
    assert.equal(points.length, 3);
    assert.ok(stepOf(points) >= 0.1 - 1e-12 && stepOf(points) <= 0.25 + 1e-12, 'the segment step stays between the neighbours');
    closeTo(points[0][1], 0);
  });
});

test('density add with a different seed gives different strands and the same seed the same bytes', () => {
  const one = adjustStrandDensity(sparse(), { ...addOptions, seed: 1 });
  assert.equal(bytesOf(one), bytesOf(adjustStrandDensity(sparse(), { ...addOptions, seed: 1 })));
  const two = adjustStrandDensity(sparse(), { ...addOptions, seed: 2 });
  assert.notEqual(bytesOf(one), bytesOf(two));
  assert.ok(minimumRootSpacing(two.strands) >= 0.2);
});

test('density add stops at maxAdded, and 0 adds nothing', () => {
  assert.equal(adjustStrandDensity(sparse(), { ...addOptions, maxAdded: 3 }).addedCount, 3);
  assert.equal(adjustStrandDensity(sparse(), { ...addOptions, maxAdded: 0 }).addedCount, 0);
});

test('density add with a surface puts new roots on it', () => {
  const surface = {
    positions: [-1, 0, -1, 0, 1, -1, 0, 1, 1, -1, 0, 1, 1, 0, -1, 1, 0, 1],
    triangles: [0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2],
  };
  const roots = [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, 1, 0.5]].map(root => upright(root, 3, 0.1));
  const options = { center: [0, 0.5, 0], radius: 1.2, spacing: 0.3, mode: 'add', maxAdded: 50, seed: 3 };
  const onRoof = adjustStrandDensity(roots, { ...options, surface });
  assert.ok(onRoof.addedCount > 0);
  onRoof.strands.slice(4).forEach(points => closeTo(points[0][1], 1 - Math.abs(points[0][0]), 1e-9));
  const flat = adjustStrandDensity(roots, options);
  assert.ok(flat.strands.slice(4).some(points => Math.abs(points[0][1] - (1 - Math.abs(points[0][0]))) > 0.05), 'without a surface the blend leaves the roof');
});

test('density both thins then fills in one call', () => {
  const crowded = [...grid(4, 1, 0.01), ...grid(1, 1, 1).map(points => points.map(point => [point[0] + 1, point[1], point[2]]))];
  const result = adjustStrandDensity(crowded, { center: [0.5, 0, 0], radius: 0.7, spacing: 0.2, seed: 1, maxAdded: 20 });
  assert.ok(result.removedCount >= 3);
  assert.ok(result.addedCount > 0);
  assert.ok(minimumRootSpacing(result.strands) >= 0.2);
});

test('density refuses bad input before doing work and names what to pass', () => {
  const strands = sparse();
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, spacing: 0 }), /density\.spacing/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, mode: 'grow' }), /one of both, add, remove/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, seed: -1 }), /density\.seed/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, maxAdded: 5000 }), /density\.maxAdded.*0 to 4096/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, radius: undefined }), /density\.radius/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, extra: 1 }), /no such field/);
  assert.throws(() => adjustStrandDensity(strands, { ...addOptions, surface: {} }), /density\.surface.*positions, triangles/);
  assert.throws(() => adjustStrandDensity([], addOptions), /1 to 16384 strands/);
});

test('density refuses an add that is too much work or too many strands, before any candidate is tried', () => {
  const many = grid(40, 20, 0.01);
  const options = { center: [0.2, 0, 0.1], radius: 5, spacing: 0.05, mode: 'add', maxAdded: HAIR_BRUSH_LIMITS.maxAdded };
  assert.throws(() => adjustStrandDensity(many, options), /density\.maxAdded.*at most \d+ with 800 strands near the brush/);
  const started = Date.now();
  assert.throws(() => adjustStrandDensity(many, options));
  assert.ok(Date.now() - started < 2000);
  const full = Array.from({ length: 16384 }, (_, index) => [[index, 0, 0], [index, 1, 0]]);
  assert.throws(() => adjustStrandDensity(full, { center: [0, 0, 0], radius: 1, spacing: 0.5, mode: 'add', maxAdded: 1 }), /at most 0 for 16384 strands/);
});
