import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileField, evaluateField } from '../src/mesh-fields.js';
import '../src/field-matrix.js';
import '../src/field-list.js';
import { compileMotionExpression } from '../src/motion-expression.js';
import { FIELD_OPERATOR_NAMES } from '../src/mesh-operations.js';

const TOLERANCE = 1e-9;
const context = count => ({
  count,
  positions: () => new Float64Array(count * 3),
  normals: () => new Float64Array(count * 3),
  tag: () => new Float64Array(count),
  group: () => new Float64Array(count),
});
const evaluate = (expression, count = 1) => Array.from(evaluateField(expression, context(count)).values);
const closeTo = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= TOLERANCE, `${actual} vs ${expected}`));
};

const COMPOSED = { compose: [[1, 2, 3], [0.3, -0.5, 0.9], [2, 3, 0.5]] };

test('apply of compose matches the transform operator', () => {
  const point = [0.4, -1.2, 2.5];
  closeTo(evaluate({ apply: [COMPOSED, point] }), evaluate({ transform: [point, [1, 2, 3], [0.3, -0.5, 0.9], [2, 3, 0.5]] }));
});

test('compose, invert and apply round-trip to 1e-9', () => {
  const point = [0.4, -1.2, 2.5];
  closeTo(evaluate({ apply: [{ invert: [COMPOSED] }, { apply: [COMPOSED, point] }] }), point);
  closeTo(evaluate({ apply: [{ matmul: [COMPOSED, { invert: [COMPOSED] }] }, point] }), point);
});

test('matmul matches a hand matrix', () => {
  // Scale by 2, then move by [1, 0, 0]: moving after scaling gives x = 2 * px + 1.
  const product = { matmul: [{ compose: [[1, 0, 0]] }, { compose: [[0, 0, 0], [0, 0, 0], [2, 2, 2]] }] };
  closeTo(evaluate({ apply: [product, [3, 4, 5]] }), [7, 8, 10]);
  closeTo(evaluate({ translationOf: product }), [1, 0, 0]);
  closeTo(evaluate({ scaleOf: product }), [2, 2, 2]);
  const quarterTurn = { matmul: [{ compose: [[0, 0, 0], [0, 0, Math.PI / 2]] }, { compose: [[5, 0, 0]] }] };
  closeTo(evaluate({ apply: [quarterTurn, [0, 0, 0]] }), [0, 5, 0]);
});

test('determinant, transpose, direction, project and decompose', () => {
  closeTo(evaluate({ determinant: COMPOSED }), [2 * 3 * 0.5]);
  closeTo(evaluate({ apply: [{ transpose: [{ transpose: [COMPOSED] }] }, [1, 1, 1]] }), evaluate({ apply: [COMPOSED, [1, 1, 1]] }));
  closeTo(evaluate({ applyDirection: [COMPOSED, [0, 0, 1]] }), evaluate({ sub: [{ apply: [COMPOSED, [0, 0, 1]] }, { apply: [COMPOSED, [0, 0, 0]] }] }));
  closeTo(evaluate({ project: [COMPOSED, [1, 0, 0]] }), evaluate({ apply: [COMPOSED, [1, 0, 0]] }));
  closeTo(evaluate({ eulerOf: COMPOSED }), [0.3, -0.5, 0.9]);
  closeTo(evaluate({ scaleOf: COMPOSED }), [2, 3, 0.5]);
});

test('a singular matrix inverts to the identity', () => {
  const flat = { compose: [[1, 2, 3], [0, 0, 0], [1, 0, 1]] };
  closeTo(evaluate({ apply: [{ invert: [flat] }, [4, 5, 6]] }), [4, 5, 6]);
  closeTo(evaluate({ determinant: flat }), [0]);
});

test('item picks per element by index mod 3 and clamps', () => {
  const list = { list: [10, 20, 30] };
  assert.deepEqual(evaluate({ item: [list, { mod: [{ attr: 'index' }, 3] }] }, 6), [10, 20, 30, 10, 20, 30]);
  assert.deepEqual(evaluate({ item: [list, { attr: 'index' }] }, 5), [10, 20, 30, 30, 30]);
  assert.deepEqual(evaluate({ item: [list, -4] }, 2), [10, 10]);
  assert.deepEqual(evaluate({ item: [{ list: [[1, 2, 3], [4, 5, 6]] }, { attr: 'index' }] }, 2), [1, 2, 3, 4, 5, 6]);
  closeTo(evaluate({ apply: [{ item: [{ list: [{ compose: [[1, 0, 0]] }, { compose: [[0, 2, 0]] }] }, 1] }, [0, 0, 0]] }), [0, 2, 0]);
});

test('list length, sum, min and max work on numbers and vectors', () => {
  assert.deepEqual(evaluate({ listLength: { list: [1, 2, 3, 4] } }), [4]);
  assert.deepEqual(evaluate({ listSum: { list: [1, 2, 3, 4] } }), [10]);
  assert.deepEqual(evaluate({ listMin: { list: [3, -1, 2] } }), [-1]);
  assert.deepEqual(evaluate({ listMax: { list: [3, -1, 2] } }), [3]);
  assert.deepEqual(evaluate({ listSum: { list: [[1, 2, 3], [4, 5, 6]] } }), [5, 7, 9]);
  assert.deepEqual(evaluate({ listMax: { list: [[1, 9, 3], [4, 5, 6]] } }), [4, 9, 6]);
});

const SAMPLE_MATRIX = { compose: [[1, 2, 3]] };
const SAMPLE_LIST = { list: [1, 2] };
const SCALAR_OPERATORS = {
  add: [1, 2], mul: [1, 2], min: [1, 2], max: [1, 2], sub: [1, 2], div: [1, 2], mod: [1, 2], pow: [1, 2], atan2: [1, 2],
  clamp: [1, 2, 3], mix: [1, 2, 3], smoothstep: [1, 2, 3], lt: [1, 2], lte: [1, 2], gt: [1, 2], gte: [1, 2], eq: [1, 2],
  and: [1, 2], or: [1, 2], if: [1, 2, 3],
};
for (const name of ['neg', 'abs', 'sqrt', 'sin', 'cos', 'floor', 'ceil', 'round', 'fract', 'sign', 'saturate', 'not']) SCALAR_OPERATORS[name] = [1];

test('every scalar operator rejects a matrix and a list with a named error', () => {
  for (const [name, operands] of Object.entries(SCALAR_OPERATORS)) {
    for (const [value, phrase, remedy] of [[SAMPLE_MATRIX, 'a matrix', 'use matmul or apply'], [SAMPLE_LIST, 'a list', 'use item, listSum, listMin or listMax']]) {
      for (let position = 0; position < operands.length; position++) {
        const written = operands.map((operand, at) => (at === position ? value : operand));
        const expression = { [name]: written };
        assert.throws(() => compileField(expression), error => {
          assert.match(error.message, new RegExp(`${name} takes numbers and vectors, not ${phrase}; ${remedy}`), JSON.stringify(expression));
          return true;
        });
      }
    }
  }
});

test('an edit that needs a vector or a number rejects a matrix or list result', () => {
  assert.throws(() => compileField(SAMPLE_MATRIX), /a matrix.*end with a number or a vector/);
  assert.throws(() => compileField(SAMPLE_LIST), /a list.*end with a number or a vector/);
  assert.throws(() => evaluateField(SAMPLE_MATRIX, context(1), { kind: 'vector' }), /a matrix/);
  assert.throws(() => compileField({ listSum: { list: [SAMPLE_MATRIX] } }), /listSum takes numbers and vectors, not a matrix/);
});

test('matrix and list operators reject the wrong operand kinds by name', () => {
  assert.throws(() => compileField({ invert: [1] }), /invert operand needs a matrix, not a number/);
  assert.throws(() => compileField({ item: [1, 0] }), /item takes a list, not a number/);
  assert.throws(() => compileField({ list: [1, [1, 2, 3]] }), /list items must all be one kind/);
  assert.throws(() => compileField({ list: [{ list: [1] }] }), /list holds numbers, vectors or matrices, not a list/);
  assert.throws(() => compileField({ item: [{ list: [1] }, [0, 0, 0]] }), /item index needs a number/);
});

test('the motion dialect rejects the new operators', () => {
  const names = FIELD_OPERATOR_NAMES.filter(name => ['compose', 'matmul', 'invert', 'transpose', 'determinant', 'apply', 'applyDirection', 'project', 'translationOf', 'eulerOf', 'scaleOf', 'list', 'item', 'listLength', 'listSum', 'listMin', 'listMax'].includes(name));
  assert.equal(names.length, 17);
  for (const name of names) assert.throws(() => compileMotionExpression({ [name]: [1] }, [], 'Driver'), new RegExp(`unknown operator "${name}"`));
});

test('node and work limits count list items', () => {
  const items = Array.from({ length: 64 }, (unused, index) => index);
  assert.throws(() => compileField({ listSum: { list: items } }), /more than 64 nodes/);
  const fifty = { listSum: { list: items.slice(0, 50) } };
  assert.deepEqual(evaluate(fifty), [1225]);
  assert.throws(() => evaluateField(fifty, context(250_000)), /work limit/);
  assert.throws(() => compileField({ list: Array.from({ length: 65 }, () => 1) }), /list operands must be a bounded dense array/);
});

test('nested matrix items read each index and matrix once per element, so the work stays linear in nodes', () => {
  let nested = 0;
  for (let level = 0; level < 4; level++) nested = { determinant: [{ item: [{ list: [{ compose: [[1, 2, 3]] }] }, nested] }] };
  const started = performance.now();
  assert.deepEqual(evaluate(nested, 1000).slice(0, 2), [1, 1]);
  assert.ok(performance.now() - started < 1000, 'four nested matrix items over 1000 elements must not multiply their work by 16 per level');
});
