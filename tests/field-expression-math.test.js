import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { meshFromGeometry, applyMeshEdits } from '../src/mesh.js';
import { evaluateField, pointSetContext } from '../src/mesh-fields.js';
import { FIELD_OPERATOR_NAMES } from '../src/mesh-operations.js';

const TOLERANCE = 1e-12;

function evaluateScalar(expression) {
  const context = pointSetContext(new Float64Array(3), new Float64Array(3));
  return evaluateField(expression, context, { kind: 'scalar' }).values[0];
}

function assertMatches(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= TOLERANCE, `${label}: ${actual} vs ${expected}`);
}

function checkAgainst(operator, reference, inputs) {
  for (const input of inputs) assertMatches(evaluateScalar({ [operator]: [input] }), reference(input), `${operator}(${input})`);
}

test('tan, atan and exp match Math, including negatives and zero', () => {
  const inputs = [-3, -1, -0.5, 0, 0.25, 1, 2.5];
  checkAgainst('tan', Math.tan, inputs);
  checkAgainst('atan', Math.atan, inputs);
  checkAgainst('exp', Math.exp, inputs);
});

test('asin and acos match Math over -1 to 1 and refuse values outside it', () => {
  const inputs = [-1, -0.75, -0.1, 0, 0.5, 0.999, 1];
  checkAgainst('asin', Math.asin, inputs);
  checkAgainst('acos', Math.acos, inputs);
  assert.throws(() => evaluateScalar({ asin: [2] }), /asin of 2 is outside the allowed range -1 to 1/);
  assert.throws(() => evaluateScalar({ acos: [-1.5] }), /acos of -1.5 is outside the allowed range -1 to 1/);
});

test('log is natural by default, takes a base and refuses values at or below 0', () => {
  checkAgainst('log', Math.log, [0.001, 0.5, 1, Math.E, 10, 1000]);
  for (const input of [0.25, 1, 8, 64]) assertMatches(evaluateScalar({ log: [input, 2] }), Math.log2(input), `log2(${input})`);
  assertMatches(evaluateScalar({ log: [1000, 10] }), 3, 'log10 of 1000');
  assert.throws(() => evaluateScalar({ log: [0] }), /log of 0 is outside the allowed range, above 0/);
  assert.throws(() => evaluateScalar({ log: [-4] }), /log of -4/);
  assert.throws(() => evaluateScalar({ log: [4, 1] }), /log base 1/);
  assert.throws(() => evaluateScalar({ log: [4, -2] }), /log base -2/);
});

test('snap rounds to the nearest multiple of the step', () => {
  const cases = [[0.7, 0.5, 0.5], [0.76, 0.5, 1], [-0.7, 0.5, -0.5], [-0.8, 0.5, -1], [3, 0.25, 3], [0, 2, 0], [5.1, 2, 6], [-5.1, 2, -6]];
  for (const [value, step, expected] of cases) assertMatches(evaluateScalar({ snap: [value, step] }), expected, `snap(${value}, ${step})`);
  assert.ok(Object.is(evaluateScalar({ snap: [-0.1, 1] }), 0), 'never returns negative zero');
  assert.throws(() => evaluateScalar({ snap: [1, 0] }), /snap step 0 is outside the allowed range, above 0/);
  assert.throws(() => evaluateScalar({ snap: [1, -1] }), /snap step -1/);
});

test('wrap folds into min up to max, also for negative values', () => {
  const cases = [[0.5, 0, 1, 0.5], [1, 0, 1, 0], [1.25, 0, 1, 0.25], [-0.25, 0, 1, 0.75], [-3.5, 0, 1, 0.5], [7, 2, 5, 4], [-1, -2, 2, -1], [-2, -2, 2, -2], [2, -2, 2, -2], [5, -2, 2, 1]];
  for (const [value, low, high, expected] of cases) assertMatches(evaluateScalar({ wrap: [value, low, high] }), expected, `wrap(${value}, ${low}, ${high})`);
  assert.ok(evaluateScalar({ wrap: [-1e-20, 0, 1] }) < 1, 'the maximum is never returned');
  assert.throws(() => evaluateScalar({ wrap: [1, 2, 2] }), /wrap max 2 is outside the allowed range, above min 2/);
  assert.throws(() => evaluateScalar({ wrap: [1, 3, 2] }), /wrap max 2/);
});

test('pingpong is a triangle wave, also for negative values', () => {
  const cases = [[0, 1, 0], [0.5, 1, 0.5], [1, 1, 1], [1.5, 1, 0.5], [2, 1, 0], [2.25, 1, 0.25], [-0.5, 1, 0.5], [-1, 1, 1], [-1.5, 1, 0.5], [-2.25, 1, 0.25], [3, 2, 1], [5, 2, 1]];
  for (const [value, length, expected] of cases) assertMatches(evaluateScalar({ pingpong: [value, length] }), expected, `pingpong(${value}, ${length})`);
  assert.throws(() => evaluateScalar({ pingpong: [1, 0] }), /pingpong length 0 is outside the allowed range, above 0/);
});

test('mapRange maps linearly, extrapolates unless clamp is asked and refuses an empty from-range', () => {
  assertMatches(evaluateScalar({ mapRange: [5, 0, 10, 100, 200] }), 150, 'middle');
  assertMatches(evaluateScalar({ mapRange: [15, 0, 10, 100, 200] }), 250, 'extrapolates above');
  assertMatches(evaluateScalar({ mapRange: [-5, 0, 10, 100, 200] }), 50, 'extrapolates below');
  assertMatches(evaluateScalar({ mapRange: [15, 0, 10, 100, 200, 0] }), 250, 'clamp 0 extrapolates');
  assertMatches(evaluateScalar({ mapRange: [15, 0, 10, 100, 200, 1] }), 200, 'clamps above');
  assertMatches(evaluateScalar({ mapRange: [-5, 0, 10, 100, 200, 1] }), 100, 'clamps below');
  assertMatches(evaluateScalar({ mapRange: [3, 10, 0, 0, 1, 1] }), 0.7, 'reversed from-range');
  assertMatches(evaluateScalar({ mapRange: [0.25, 0, 1, 1, -1] }), 0.5, 'reversed target');
  assert.throws(() => evaluateScalar({ mapRange: [1, 4, 4, 0, 1] }), /mapRange from-range 4 to 4 is empty/);
});

test('operand counts are checked when the expression is compiled', () => {
  assert.throws(() => evaluateScalar({ snap: [1] }), /snap takes two operands/);
  assert.throws(() => evaluateScalar({ wrap: [1, 2] }), /wrap takes three operands/);
  assert.throws(() => evaluateScalar({ mapRange: [1, 2, 3, 4] }), /mapRange takes 5 to 6 operands/);
  assert.throws(() => evaluateScalar({ log: [1, 2, 3] }), /log takes 1 to 2 operands/);
});

test('the new operators work on each component of a vector', () => {
  const context = pointSetContext(new Float64Array(3), new Float64Array(3));
  const result = evaluateField({ snap: [{ vec: [0.7, 1.6, -2.2] }, 1] }, context, { kind: 'vector' }).values;
  assert.deepEqual(Array.from(result), [1, 2, -2]);
});

test('a domain failure names the first failing element', () => {
  const positions = new Float64Array([0, 0.5, 0, 0, 0.25, 0, 0, 3, 0, 0, 5, 0]);
  const context = pointSetContext(positions, new Float64Array(12));
  assert.throws(
    () => evaluateField({ asin: [{ attr: 'position', component: 'y' }] }, context, { kind: 'scalar' }),
    /asin of 3 is outside the allowed range -1 to 1 at element 2/,
  );
});

test('statistic gives the population variance and the median, per group', () => {
  const values = [2, 4, 4, 4, 5, 5, 7, 9];
  const positions = new Float64Array(values.flatMap(value => [0, value, 0]));
  const context = pointSetContext(positions, new Float64Array(positions.length));
  const value = { attr: 'position', component: 'y' };
  const run = settings => Array.from(evaluateField({ statistic: { value, ...settings } }, context, { kind: 'scalar' }).values);
  assert.deepEqual(run({ mode: 'variance' }), new Array(8).fill(4));
  assert.deepEqual(run({ mode: 'median' }), new Array(8).fill(4.5));
  const odd = new Float64Array([0, 9, 0, 0, 1, 0, 0, 5, 0]);
  const oddContext = pointSetContext(odd, new Float64Array(9));
  assert.deepEqual(Array.from(evaluateField({ statistic: { value, mode: 'median' } }, oddContext, { kind: 'scalar' }).values), [5, 5, 5]);
  const group = { mul: [{ attr: 'index' }, 0] };
  assert.deepEqual(run({ mode: 'median', group }), new Array(8).fill(4.5));
  const halves = { lt: [{ attr: 'index' }, 4] };
  assert.deepEqual(run({ mode: 'median', group: halves }), [4, 4, 4, 4, 6, 6, 6, 6]);
  assert.deepEqual(run({ mode: 'variance', group: halves }), [0.75, 0.75, 0.75, 0.75, 2.75, 2.75, 2.75, 2.75]);
  assert.throws(() => run({ mode: 'mode' }), /min, max, mean, sum, range, variance, median/);
});

test('a mesh edit moves the vertices of a cube with the new operators', () => {
  const mesh = meshFromGeometry(box(0, 1));
  const height = { attr: 'position', component: 'y' };
  const lowest = Math.min(...Array.from(mesh.positions).filter((_, index) => index % 3 === 1));
  const highest = Math.max(...Array.from(mesh.positions).filter((_, index) => index % 3 === 1));
  const stretched = applyMeshEdits(mesh, [{
    op: 'set_position',
    position: {
      vec: [
        { attr: 'position', component: 'x' },
        { mapRange: [height, lowest, highest, 0, 10, 1] },
        { attr: 'position', component: 'z' },
      ],
    },
  }]).mesh;
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
    const expected = mesh.positions[vertex * 3 + 1] === highest ? 10 : 0;
    assertMatches(stretched.positions[vertex * 3 + 1], expected, `vertex ${vertex}`);
    assert.equal(stretched.positions[vertex * 3], mesh.positions[vertex * 3]);
  }
  assert.throws(
    () => applyMeshEdits(mesh, [{ op: 'set_position', position: { vec: [{ asin: [{ mul: [height, 4] }] }, 0, 0] } }]),
    /asin of -?2 is outside the allowed range -1 to 1 at element \d+/,
  );
});

test('the operator list the language reports includes the new operators', () => {
  const added = ['tan', 'asin', 'acos', 'atan', 'exp', 'log', 'snap', 'wrap', 'pingpong', 'mapRange'];
  for (const name of added) assert.ok(FIELD_OPERATOR_NAMES.includes(name), name);
  assert.throws(() => evaluateScalar({ nope: [1] }), error => added.every(name => error.message.includes(name)) && /unknown operator "nope"/.test(error.message));
});
