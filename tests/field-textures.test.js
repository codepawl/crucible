import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sphere } from '../src/geometry.js';
import { meshFromGeometry, applyMeshEdits } from '../src/mesh.js';
import { evaluateField, pointSetContext, validateField } from '../src/mesh-fields.js';
import { valueNoise4 } from '../src/field-textures.js';
import { valueNoise } from '../src/mesh-fields.js';

// The `texture` input of a field expression: fractal, cells, magic and gabor (#3752).

const noNormals = count => new Float64Array(count * 3);
const valuesAt = (expression, points) => Array.from(evaluateField(expression, pointSetContext(new Float64Array(points.flat()), noNormals(points.length))).values);
const texture = settings => ({ texture: settings });

function gridPoints() {
  const points = [];
  for (let row = 0; row < 16; row++) for (let column = 0; column < 16; column++) points.push([column * 0.37 - 2.1, row * 0.29 - 1.7, (row * 3 + column) * 0.11]);
  return points;
}

const GRID = gridPoints();
const SAMPLE = [[0.13, 0.27, 0.41], [1.7, -0.6, 2.2], [-3.1, 0.9, 0.05]];
const digestOf = mesh => createHash('sha256').update(Buffer.from(mesh.positions.buffer)).digest('hex').slice(0, 16);
const displaced = field => applyMeshEdits(meshFromGeometry(sphere(24, 12)), [{ op: 'displace', field, strength: 0.3 }]).mesh;
const closeTo = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);

test('cells with the points fixed at cell centres give the hand-computed distance for each metric', () => {
  // jitter 0 puts every feature point at (cell + 0.5). From (0.3, 0.4, 0.5) the nearest is (0.5, 0.5, 0.5), delta (0.2, 0.1, 0);
  // the second nearest is (-0.5, 0.5, 0.5), delta (0.8, 0.1, 0).
  const at = [[0.3, 0.4, 0.5]];
  const read = (metric, output, extra = {}) => valuesAt(texture({ type: 'cells', scale: 1, jitter: 0, metric, output, ...extra }), at)[0];
  closeTo(read('euclidean', 'f1'), Math.sqrt(0.05));
  closeTo(read('manhattan', 'f1'), 0.3);
  closeTo(read('chebyshev', 'f1'), 0.2);
  closeTo(read('minkowski', 'f1', { exponent: 3 }), 0.009 ** (1 / 3));
  closeTo(read('euclidean', 'f2'), Math.sqrt(0.65));
  closeTo(read('manhattan', 'f2'), 0.9);
  closeTo(read('chebyshev', 'f2'), 0.8);
  closeTo(read('manhattan', 'f2MinusF1'), 0.6);
  closeTo(read('minkowski', 'f1', { exponent: 1 }), read('manhattan', 'f1'));
  closeTo(read('minkowski', 'f1', { exponent: 2 }), read('euclidean', 'f1'));
});

test('cells: chebyshev is at most euclidean, which is at most manhattan, and F2 is never below F1', () => {
  const read = (metric, output) => valuesAt(texture({ type: 'cells', scale: 1.7, seed: 4, metric, output }), GRID);
  const [chebyshev, euclidean, manhattan] = ['chebyshev', 'euclidean', 'manhattan'].map(metric => read(metric, 'f1'));
  const strictlyApart = euclidean.filter((value, index) => manhattan[index] > value && value > chebyshev[index]);
  assert.ok(strictlyApart.length > 100, 'the metrics must differ on most of the grid');
  euclidean.forEach((value, index) => {
    assert.ok(chebyshev[index] <= value && value <= manhattan[index], `point ${index}`);
  });
  for (const metric of ['euclidean', 'manhattan', 'chebyshev', 'minkowski']) {
    const first = read(metric, 'f1');
    const second = read(metric, 'f2');
    first.forEach((value, index) => assert.ok(second[index] >= value, `${metric} ${index}`));
  }
});

test('cells: every output stays in 0 to 1, the cell id is flat inside a cell, the seed moves the cells, and w makes it 4D', () => {
  for (const output of ['f1', 'f2', 'f2MinusF1', 'cell', 'smoothF1']) {
    const values = valuesAt(texture({ type: 'cells', scale: 2, seed: 1, output, w: 0.3 }), GRID);
    assert.ok(values.every(value => value >= 0 && value <= 1), output);
    assert.ok(new Set(values).size > 20, output);
  }
  const [first, second] = valuesAt(texture({ type: 'cells', scale: 1, jitter: 0, output: 'cell' }), [[0.45, 0.5, 0.5], [0.55, 0.52, 0.48]]);
  assert.equal(first, second);
  const base = valuesAt(texture({ type: 'cells', scale: 2, seed: 1 }), SAMPLE);
  assert.notDeepEqual(valuesAt(texture({ type: 'cells', scale: 2, seed: 2 }), SAMPLE), base);
  assert.notDeepEqual(valuesAt(texture({ type: 'cells', scale: 2, seed: 1, w: 0.5 }), SAMPLE), base);
  assert.notDeepEqual(valuesAt(texture({ type: 'cells', scale: 2, seed: 1, w: 0.5 }), SAMPLE), valuesAt(texture({ type: 'cells', scale: 2, seed: 1, w: 0.7 }), SAMPLE));
  const smooth = valuesAt(texture({ type: 'cells', scale: 2, seed: 1, output: 'smoothF1', smoothness: 1 }), GRID);
  const hard = valuesAt(texture({ type: 'cells', scale: 2, seed: 1, output: 'f1' }), GRID);
  assert.ok(smooth.every((value, index) => value <= hard[index] + 1e-12), 'a smooth minimum never exceeds the hard one');
  assert.notDeepEqual(valuesAt(texture({ type: 'cells', scale: 2, seed: 1, output: 'smoothF1', smoothness: 0 }), GRID), smooth);
});

test('fractal: fbm with roughness 1 is the existing noise, byte for byte of the sum', () => {
  const existing = valuesAt({ noise: { scale: 2, seed: 3, octaves: 4, gain: 0.5, lacunarity: 2 } }, GRID);
  const fresh = valuesAt(texture({ type: 'fractal', fractal: 'fbm', scale: 2, seed: 3, octaves: 4, roughness: 1 }), GRID);
  existing.forEach((value, index) => closeTo(fresh[index], value, 1e-12));
  const single = valuesAt({ noise: { scale: 3, seed: 7 } }, SAMPLE);
  valuesAt(texture({ type: 'fractal', scale: 3, seed: 7, octaves: 1 }), SAMPLE).forEach((value, index) => closeTo(value, single[index], 1e-12));
});

test('fractal: noise in 4D equals 3D noise when w is 0, and w moves the pattern otherwise', () => {
  for (const [x, y, z] of GRID.slice(0, 40)) assert.equal(valueNoise4(x, y, z, 0, 9), valueNoise(x, y, z, 9));
  const settings = { type: 'fractal', fractal: 'fbm', scale: 2, seed: 3, octaves: 4 };
  const flat = valuesAt(texture(settings), SAMPLE);
  assert.deepEqual(valuesAt(texture({ ...settings, w: 0 }), SAMPLE), flat);
  assert.deepEqual(valuesAt(texture({ ...settings, w: { x: [0, 0, 0] } }), SAMPLE), flat, 'a w that evaluates to 0 equals no w');
  const moved = valuesAt(texture({ ...settings, w: 0.5 }), SAMPLE);
  assert.notDeepEqual(moved, flat);
  assert.deepEqual(valuesAt(texture({ ...settings, w: 0.5 }), SAMPLE), moved);
  assert.notDeepEqual(valuesAt(texture({ ...settings, w: -0.5 }), SAMPLE), moved);
  const perPoint = valuesAt(texture({ ...settings, w: { attr: 'position', component: 'x' } }), SAMPLE);
  assert.notDeepEqual(perPoint, flat);
});

test('fractal: distortion 0 is the undistorted value exactly, and a distortion moves it', () => {
  for (const fractal of ['fbm', 'multifractal', 'hybrid', 'ridged', 'hetero']) {
    const settings = { type: 'fractal', fractal, scale: 2, seed: 3, octaves: 5 };
    const plain = valuesAt(texture(settings), GRID);
    assert.deepEqual(valuesAt(texture({ ...settings, distortion: 0 }), GRID), plain, fractal);
    const warped = valuesAt(texture({ ...settings, distortion: 0.7 }), GRID);
    assert.notDeepEqual(warped, plain, fractal);
    assert.deepEqual(valuesAt(texture({ ...settings, distortion: 0.7 }), GRID), warped, fractal);
    assert.ok(warped.every(value => value >= 0 && value <= 1), fractal);
  }
});

test('fractal: the five kinds are different, stay in 0 to 1 and respond to their options', () => {
  const read = (fractal, extra = {}) => valuesAt(texture({ type: 'fractal', fractal, scale: 2, seed: 3, octaves: 6, ...extra }), GRID);
  const kinds = ['fbm', 'multifractal', 'hybrid', 'ridged', 'hetero'];
  assert.equal(new Set(kinds.map(kind => JSON.stringify(read(kind)))).size, 5);
  for (const kind of kinds) {
    for (const extra of [{}, { roughness: 0, lacunarity: 4, offset: 0, gain: 8 }, { roughness: 2, offset: 4, gain: 0 }, { offset: 0.2 }]) {
      const values = read(kind, extra);
      assert.ok(values.every(value => value >= 0 && value <= 1 && Number.isFinite(value)), `${kind} ${JSON.stringify(extra)}`);
    }
    assert.notDeepEqual(read(kind, { roughness: 0.2 }), read(kind, { roughness: 0.9 }), `${kind} roughness`);
    assert.notDeepEqual(read(kind, { octaves: 2 }), read(kind, { octaves: 6 }), `${kind} octaves`);
    assert.notDeepEqual(read(kind, { lacunarity: 2 }), read(kind, { lacunarity: 3 }), `${kind} lacunarity`);
  }
  assert.notDeepEqual(read('multifractal', { offset: 0.7 }), read('multifractal', { offset: 1.2 }));
  assert.notDeepEqual(read('hetero', { offset: 0.3 }), read('hetero', { offset: 0.8 }));
  assert.notDeepEqual(read('hybrid', { gain: 0.5 }), read('hybrid', { gain: 2 }));
  assert.notDeepEqual(read('ridged', { gain: 0.5 }), read('ridged', { gain: 4 }));
  assert.notDeepEqual(read('ridged', { offset: 0.6 }), read('ridged', { offset: 1.1 }));
});

test('fractal: golden values on three points', () => {
  const golden = {
    fbm: [0.280866, 0.459382, 0.527908],
    multifractal: [0.192549, 0.442748, 0.505134],
    hybrid: [0.156765, 0.370325, 0.452001],
    ridged: [0.179946, 0.719716, 0.446590],
    hetero: [0.085611, 0.428960, 0.526430],
  };
  for (const [fractal, expected] of Object.entries(golden)) {
    valuesAt(texture({ type: 'fractal', fractal, scale: 2, seed: 3, octaves: 4 }), SAMPLE).forEach((value, index) => closeTo(value, expected[index], 5e-7));
  }
});

test('magic: depth and distortion shape the interference; distortion 0 ignores depth', () => {
  const read = extra => valuesAt(texture({ type: 'magic', scale: 2, seed: 3, ...extra }), GRID);
  const flat = read({ distortion: 0, depth: 0 });
  assert.deepEqual(read({ distortion: 0, depth: 10 }), flat);
  assert.notDeepEqual(read({ distortion: 1.5, depth: 0 }), flat);
  assert.notDeepEqual(read({ distortion: 1.5, depth: 0 }), read({ distortion: 1.5, depth: 3 }));
  assert.notDeepEqual(read({ distortion: 1.5, depth: 3 }), read({ distortion: 1.5, depth: 3, seed: 4 }));
  for (const depth of [0, 5, 10]) assert.ok(read({ depth, distortion: 10 }).every(value => value >= 0 && value <= 1));
  assert.deepEqual(read({ depth: 3 }), read({ depth: 3 }));
  valuesAt(texture({ type: 'magic', scale: 2, seed: 3, depth: 3, distortion: 1.5 }), SAMPLE).forEach((value, index) => closeTo(value, [0.341363, 0.800490, 0.639915][index], 5e-7));
});

test('gabor: bounded, seeded, and each option changes the pattern', () => {
  const read = extra => valuesAt(texture({ type: 'gabor', scale: 2, seed: 3, ...extra }), GRID);
  const base = read({});
  assert.ok(base.every(value => value >= 0 && value <= 1));
  assert.ok(Math.max(...base) - Math.min(...base) > 0.2);
  assert.deepEqual(read({}), base);
  for (const extra of [{ seed: 4 }, { impulses: 4 }, { bandwidth: 2 }, { frequency: 5 }, { direction: 1 }]) assert.notDeepEqual(read(extra), base, JSON.stringify(extra));
  valuesAt(texture({ type: 'gabor', scale: 2, seed: 3 }), SAMPLE).forEach((value, index) => closeTo(value, [0.519568, 0.733463, 0.639853][index], 5e-7));
});

test('a texture displaces a mesh, byte for byte on every run, and each type gives its own shape', () => {
  const fields = [
    texture({ type: 'fractal', fractal: 'ridged', scale: 3, seed: 7, octaves: 5 }),
    texture({ type: 'cells', scale: 3, seed: 7, metric: 'manhattan', output: 'f2MinusF1' }),
    texture({ type: 'magic', scale: 3, seed: 7, depth: 4 }),
    texture({ type: 'gabor', scale: 3, seed: 7 }),
  ];
  const digests = fields.map(field => digestOf(displaced(field)));
  fields.forEach((field, index) => assert.equal(digestOf(displaced(field)), digests[index]));
  assert.equal(new Set(digests).size, 4);
});

test('a texture counts as several nodes against the field limits and reads a vector from "at"', () => {
  assert.equal(validateField(texture({ type: 'fractal', at: { vec: [1, 2, 3] } }), { kind: 'scalar' }), 'scalar');
  const at = { vec: [0.3, 0.4, 0.5] };
  const viaAt = valuesAt(texture({ type: 'cells', scale: 1, jitter: 0, at }), [[9, 9, 9]]);
  assert.deepEqual(viaAt, valuesAt(texture({ type: 'cells', scale: 1, jitter: 0 }), [[0.3, 0.4, 0.5]]));
  const tooMany = { add: Array.from({ length: 8 }, () => texture({ type: 'cells', w: 1 })) };
  assert.throws(() => validateField({ add: [tooMany, tooMany, tooMany] }, { kind: 'scalar' }), /more than 64 nodes/);
});

test('bad input names the value and what to pass', () => {
  const bad = (settings, pattern) => assert.throws(() => validateField(texture(settings), { kind: 'scalar' }), pattern, JSON.stringify(settings));
  bad({}, /texture type must be one of fractal, cells, magic, gabor, got undefined/);
  bad({ type: 'wood' }, /got "wood"/);
  bad({ type: 'fractal', fractal: 'plasma' }, /fractal must be one of fbm, multifractal, hybrid, ridged, hetero, got "plasma"/);
  bad({ type: 'fractal', octaves: 9 }, /octaves must be an integer from 1 to 8, got 9; pass e\.g\. 4/);
  bad({ type: 'fractal', octaves: 2.5 }, /octaves must be an integer/);
  bad({ type: 'fractal', roughness: -1 }, /roughness must be a number from 0 to 2, got -1/);
  bad({ type: 'fractal', distortion: 11 }, /distortion must be a number from 0 to 10, got 11/);
  bad({ type: 'fractal', distortion: 'big' }, /distortion must be a number.*"big"/);
  bad({ type: 'fractal', w: Infinity }, /texture w must be a finite number/);
  bad({ type: 'fractal', w: [1, 2, 3] }, /texture w needs a number or a number expression/);
  bad({ type: 'fractal', scale: 0 }, /scale must be above 0 and at most 1000, got 0/);
  bad({ type: 'fractal', seed: -1 }, /seed must be an integer from 0 to 2147483647, got -1/);
  bad({ type: 'cells', metric: 'taxicab' }, /metric must be one of euclidean, manhattan, chebyshev, minkowski, got "taxicab"/);
  bad({ type: 'cells', exponent: 3 }, /exponent only applies to metric "minkowski"/);
  bad({ type: 'cells', metric: 'minkowski', exponent: 17 }, /exponent must be a number from 1 to 16, got 17/);
  bad({ type: 'cells', output: 'smoothF1', smoothness: 2 }, /smoothness must be a number from 0 to 1, got 2/);
  bad({ type: 'cells', smoothness: 0.5 }, /smoothness only applies to output "smoothF1"/);
  bad({ type: 'cells', output: 'edge' }, /output must be one of f1, f2, f2MinusF1, cell, smoothF1, got "edge"/);
  bad({ type: 'magic', depth: 11 }, /depth must be an integer from 0 to 10, got 11/);
  bad({ type: 'magic', w: 1 }, /type magic does not take "w"/);
  bad({ type: 'magic', octaves: 3 }, /type magic does not take "octaves"/);
  bad({ type: 'gabor', impulses: 5 }, /impulses must be an integer from 1 to 4, got 5/);
  bad({ type: 'cells', at: 3 }, /"at" needs a vector/);
  assert.throws(() => validateField({ texture: 'fractal' }, { kind: 'scalar' }), /texture takes \{ type/);
});
