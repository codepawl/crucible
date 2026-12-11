import assert from 'node:assert/strict';
import test from 'node:test';
import { vec3 } from 'gl-matrix';
import { sphere } from '../src/geometry.js';
import { evaluateField, pointSetContext } from '../src/mesh-fields.js';
import { expandInstancedNodes } from '../src/mesh-instances.js';
import { alignEuler, eulerMatrix, frameEuler } from '../src/field-rotation.js';

// Field values are stored as float32, so a result read back from an expression is exact to about 1e-6; the library
// functions are exact to 1e-9.
const AXIS_NUMBER = { x: 0, y: 1, z: 2 };

function evaluateVector(expression) {
  const context = pointSetContext(new Float64Array(3), new Float64Array(3));
  return Array.from(evaluateField(expression, context, { kind: 'vector' }).values);
}

function turnedBy(euler, point) {
  return evaluateVector({ transform: [point, [0, 0, 0], euler, 1] });
}

function assertTight(actual, expected, message, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < tolerance, `${message}: ${actual} vs ${expected}`));
}

function assertNear(actual, expected, message) {
  assertTight(actual, expected, message, 1e-6);
}

function rotated(euler, point) {
  const matrix = eulerMatrix(euler);
  return [0, 1, 2].map(row => matrix[row * 3] * point[0] + matrix[row * 3 + 1] * point[1] + matrix[row * 3 + 2] * point[2]);
}

function frameOf({ normal, tangent, primary = 'y', secondary = 'z' }) {
  return frameEuler(normal, tangent, AXIS_NUMBER[primary], AXIS_NUMBER[secondary]);
}

function imagesOf(euler) {
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(basis => rotated(euler, basis));
}

function unitOf(vector) {
  const length = Math.hypot(...vector);
  return vector.map(component => component / length);
}

function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function determinantOf([first, second, third]) {
  return dot(first, [second[1] * third[2] - second[2] * third[1], second[2] * third[0] - second[0] * third[2], second[0] * third[1] - second[1] * third[0]]);
}

test('align takes a chosen axis and keeps +Y as the default', () => {
  const direction = [1, 2, -3];
  const unit = unitOf(direction);
  assertTight(rotated(alignEuler(direction, [0, 0, 1]), [0, 0, 1]), unit, 'z onto the direction');
  assertTight(rotated(alignEuler(direction, [0, 0, 5]), [0, 0, 1]), unit, 'a long axis is normalized');
  assertTight(rotated(alignEuler(direction), [0, 1, 0]), unit, 'default turns +Y');
  assertNear(turnedBy({ align: [direction, [0, 0, 1]] }, [0, 0, 1]), unit, 'expression with axis z');
  assertNear(turnedBy({ align: [direction] }, [0, 1, 0]), unit, 'expression without an axis turns +Y');
  assertNear(turnedBy({ align: [direction, [0, 1, 0]] }, [0, 1, 0]), unit, 'an explicit +Y is the default');
  assert.deepEqual(evaluateVector({ align: [direction] }), evaluateVector({ align: [direction, [0, 1, 0]] }));
  assert.notDeepEqual(evaluateVector({ align: [direction, [0, 0, 1]] }), evaluateVector({ align: [direction] }));
  assertTight(rotated(alignEuler([0, 0, -1], [0, 0, 1]), [0, 0, 1]), [0, 0, -1], 'opposite z');
  assertTight(rotated(alignEuler([1, 0, 0], [1, 0, 0]), [1, 0, 0]), [1, 0, 0], 'axis already there');
  assert.deepEqual(alignEuler([0, 0, 0], [0, 0, 1]), [0, 0, 0]);
  assert.deepEqual(alignEuler([1, 0, 0], [0, 0, 0]), [0, 0, 0]);
  assert.throws(() => evaluateVector({ align: [[0, 1, 0], 1] }), /Field expression: align axis needs a vector/);
});

test('frame points the primary axis along the normal and the secondary toward the tangent', () => {
  const frame = frameOf({ normal: [0, 0, 1], tangent: [1, 0, 0], primary: 'z', secondary: 'x' });
  assertTight(rotated(frame, [0, 0, 1]), [0, 0, 1], 'primary z');
  assertTight(rotated(frame, [1, 0, 0]), [1, 0, 0], 'secondary x');
  assertTight(rotated(frame, [0, 1, 0]), [0, 1, 0], 'third completes it');
  const upright = frameOf({ normal: [0, 0, 1], tangent: [1, 0, 0] });
  assertTight(rotated(upright, [0, 1, 0]), [0, 0, 1], 'default primary is y');
  assertTight(rotated(upright, [0, 0, 1]), [1, 0, 0], 'default secondary follows y, so z');
  assertTight(rotated(upright, [1, 0, 0]), [0, 1, 0], 'x is y cross z');
  const swapped = frameOf({ normal: [0, 0, 1], tangent: [1, 0, 0], primary: 'y', secondary: 'x' });
  assertTight(rotated(swapped, [0, 1, 0]), [0, 0, 1], 'primary y');
  assertTight(rotated(swapped, [1, 0, 0]), [1, 0, 0], 'secondary x');
  assertTight(rotated(swapped, [0, 0, 1]), [0, -1, 0], 'third is x cross y');
  const sloped = frameOf({ normal: [0, 0, 1], tangent: [1, 0, 5], primary: 'z', secondary: 'x' });
  assertTight(rotated(sloped, [1, 0, 0]), [1, 0, 0], 'the part of the tangent along the normal is dropped');
});

test('the frame expression gives the same angles as the library, as a field value', () => {
  const settings = { normal: [1, 2, -3], tangent: [0.5, 1, 4], primary: 'z', secondary: 'x' };
  assertNear(evaluateVector({ frame: settings }), frameOf(settings), 'expression');
  assertNear(turnedBy({ frame: settings }, [0, 0, 1]), unitOf(settings.normal), 'primary through transform');
  assert.notDeepEqual(evaluateVector({ frame: { ...settings, secondary: 'y' } }), evaluateVector({ frame: settings }));
});

test('frame is a proper rotation for random inputs and leans the secondary axis toward the tangent', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296 * 4 - 2;
  };
  const axes = ['x', 'y', 'z'];
  for (let round = 0; round < 60; round++) {
    const normal = [random(), random(), random()];
    const tangent = [random(), random(), random()];
    const primary = axes[round % 3];
    const secondary = axes[(round + 1 + (round % 2)) % 3];
    const images = imagesOf(frameOf({ normal, tangent, primary, secondary }));
    assertTight(images[axes.indexOf(primary)], unitOf(normal), `primary ${round}`);
    images.forEach(image => assert.ok(Math.abs(Math.hypot(...image) - 1) < 1e-9, `unit ${round}`));
    assert.ok(Math.abs(dot(images[0], images[1])) < 1e-9, `x y orthogonal ${round}`);
    assert.ok(Math.abs(dot(images[1], images[2])) < 1e-9, `y z orthogonal ${round}`);
    assert.ok(Math.abs(determinantOf(images) - 1) < 1e-9, `determinant ${round}`);
    assert.ok(dot(images[axes.indexOf(secondary)], tangent) > 0, `secondary leans to the tangent ${round}`);
  }
});

test('frame falls back the same way twice when the tangent is parallel, opposite or zero', () => {
  for (const tangent of [[0, 0, 1], [0, 0, -3], [0, 0, 0]]) {
    const settings = { normal: [0, 0, 2], tangent, primary: 'z', secondary: 'x' };
    const first = evaluateVector({ frame: settings });
    assert.deepEqual(evaluateVector({ frame: settings }), first, `same bytes for ${tangent}`);
    assert.ok(first.every(Number.isFinite), `finite for ${tangent}`);
    const images = imagesOf(frameOf(settings));
    assertTight(images[2], [0, 0, 1], `primary for ${tangent}`);
    assert.ok(Math.abs(dot(images[0], images[2])) < 1e-9, `secondary across the normal for ${tangent}`);
    assert.ok(Math.abs(determinantOf(images) - 1) < 1e-9, `determinant for ${tangent}`);
  }
  assert.deepEqual(evaluateVector({ frame: { normal: [0, 0, 0], tangent: [1, 0, 0] } }), [0, 0, 0]);
});

test('frame reads a normal per element, so instances can follow a surface', () => {
  const positions = new Float64Array([0, 0, 0, 1, 0, 0]);
  const normals = new Float64Array([0, 0, 1, 1, 0, 0]);
  const expression = { frame: { normal: { attr: 'normal' }, tangent: [0, 1, 0], primary: 'z', secondary: 'y' } };
  const euler = Array.from(evaluateField(expression, pointSetContext(positions, normals), { kind: 'vector' }).values);
  assertNear(rotated(euler.slice(0, 3), [0, 0, 1]), [0, 0, 1], 'first normal');
  assertNear(rotated(euler.slice(3, 6), [0, 0, 1]), [1, 0, 0], 'second normal');
  assertNear(rotated(euler.slice(3, 6), [0, 1, 0]), [0, 1, 0], 'second tangent');
});

test('instances placed with the documented frame stand on the surface normal', () => {
  const nodes = expandInstancedNodes(
    [{ id: 'cone', geometry: 'cone', material: 'stone', instances: { surface: { geometry: 'ball', count: 12 }, seed: 5, place: { rotation: { frame: { normal: { attr: 'normal' }, tangent: [1, 0, 0], primary: 'y', secondary: 'x' } } } } }],
    { maxNodes: 64, resolveSurface: () => sphere(16, 8) },
  ).slice(1);
  assert.equal(nodes.length, 12);
  for (const node of nodes) {
    const up = vec3.transformQuat(vec3.create(), [0, 1, 0], node.rotation);
    const outward = unitOf(node.translation);
    assert.ok(dot(Array.from(up), outward) > 0.99, `up ${up} along the sphere normal ${outward}`);
  }
});

test('frame names what is wrong with its settings', () => {
  const valid = { normal: [0, 0, 1], tangent: [1, 0, 0] };
  assert.throws(() => evaluateVector({ frame: [[0, 0, 1], [1, 0, 0]] }), /frame takes \{ normal, tangent, primary, secondary \}/);
  assert.throws(() => evaluateVector({ frame: { normal: [0, 0, 1] } }), /frame needs a "normal" and a "tangent"/);
  assert.throws(() => evaluateVector({ frame: { ...valid, roll: 1 } }), /frame does not take "roll"; fields: normal, tangent, primary, secondary/);
  assert.throws(() => evaluateVector({ frame: { ...valid, primary: 'w' } }), /frame primary must be 'x', 'y' or 'z'/);
  assert.throws(() => evaluateVector({ frame: { ...valid, secondary: 2 } }), /frame secondary must be 'x', 'y' or 'z'/);
  assert.throws(() => evaluateVector({ frame: { ...valid, primary: 'z', secondary: 'z' } }), /primary and secondary must be different axes/);
  assert.throws(() => evaluateVector({ frame: { ...valid, normal: 1 } }), /frame normal needs a vector/);
  assert.throws(() => evaluateVector({ frame: { ...valid, tangent: 1 } }), /frame tangent needs a vector/);
});
