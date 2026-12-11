import assert from 'node:assert/strict';
import test from 'node:test';
import {
  curveStoreOperations,
  editableCurveOf,
  hitTestCurve,
  moveHandle,
  movePoint,
  nodeSpaceOf,
  pullHandles,
  removePoint,
  assertCanSetClosed,
  splitSpan,
} from '../src/studio-curve-edit-math.js';

const corner = position => ({ position, handleIn: [...position], handleOut: [...position] });
const SMOOTH = [
  { position: [0, 0, 0], handleIn: [-1, 0, 0], handleOut: [1, 0, 1] },
  { position: [4, 0, 0], handleIn: [3, 0, -2], handleOut: [5, 0, 2] },
  corner([8, 0, 3]),
];

const distance = (first, second) => Math.hypot(...first.map((value, axis) => value - second[axis]));
const orthographic = point => ({ x: point[0] * 10, y: point[2] * 10, visible: true });

test('splitting a span keeps the curve within 1e-6 at sampled parameters, and the new point is the old curve at t', () => {
  const cubic = (a, b, t) => a.position.map((value, axis) => (1 - t) ** 3 * value + 3 * (1 - t) ** 2 * t * a.handleOut[axis] + 3 * (1 - t) * t ** 2 * b.handleIn[axis] + t ** 3 * b.position[axis]);
  for (const t of [0.2, 0.5, 0.75]) {
    const { points } = splitSpan(SMOOTH, false, 1, t);
    assert.ok(distance(points[2].position, cubic(SMOOTH[1], SMOOTH[2], t)) < 1e-9);
    const half = u => cubic(points[1], points[2], u);
    const leftHalf = u => cubic(points[2], points[3], u);
    for (const u of [0.25, 0.6]) {
      assert.ok(distance(half(u), cubic(SMOOTH[1], SMOOTH[2], u * t)) < 1e-6, 'first half');
      assert.ok(distance(leftHalf(u), cubic(SMOOTH[1], SMOOTH[2], t + u * (1 - t))) < 1e-9, 'second half');
    }
  }
});

test('splitting the closing span of a closed curve appends the point', () => {
  const { points, index } = splitSpan(SMOOTH, true, 2, 0.5);
  assert.equal(index, 3);
  assert.equal(points.length, 4);
  assert.throws(() => splitSpan(SMOOTH, false, 2, 0.5), /Span 2 does not exist/);
  assert.throws(() => splitSpan(SMOOTH, false, 0, 1), /between 0 and 1/);
});

test('moving a point carries both handles, and a smooth handle edit mirrors the other side', () => {
  const moved = movePoint(SMOOTH, 1, [4, 0, 1]);
  assert.deepEqual(moved[1].handleIn, [3, 0, -1]);
  assert.deepEqual(moved[1].handleOut, [5, 0, 3]);
  assert.deepEqual(SMOOTH[1].position, [4, 0, 0], 'the input is not changed');

  const smooth = moveHandle(SMOOTH, 1, 'handleOut', [4, 0, 3]);
  assert.deepEqual(smooth[1].handleOut, [4, 0, 3]);
  const keptLength = distance(SMOOTH[1].handleIn, SMOOTH[1].position);
  assert.ok(Math.abs(distance(smooth[1].handleIn, smooth[1].position) - keptLength) < 1e-9, 'the other handle keeps its length');
  assert.ok(Math.abs(smooth[1].handleIn[2] - -keptLength) < 1e-9 && Math.abs(smooth[1].handleIn[0] - 4) < 1e-9, 'and points the opposite way');

  const broken = moveHandle(SMOOTH, 1, 'handleOut', [4, 0, 3], { breakAlignment: true });
  assert.deepEqual(broken[1].handleIn, SMOOTH[1].handleIn, 'a modifier leaves the other handle alone');

  const fromCorner = moveHandle(SMOOTH, 2, 'handleOut', [9, 0, 3]);
  assert.deepEqual(fromCorner[2].handleIn, [8, 0, 3], 'a corner has no direction to mirror');
  const pulled = pullHandles(SMOOTH, 2, [9, 0, 4]);
  assert.deepEqual(pulled[2].handleIn, [7, 0, 2]);
  assert.throws(() => moveHandle(SMOOTH, 1, 'middle', [0, 0, 0]), /"handleIn" or "handleOut"/);
});

test('deleting a point keeps the curve valid and says why when it cannot', () => {
  assert.equal(removePoint(SMOOTH, false, 1).length, 2);
  assert.throws(() => removePoint(SMOOTH.slice(0, 2), false, 0), /at least 2 points/);
  assert.throws(() => removePoint(SMOOTH, true, 0), /closed curve needs at least 3 points/);
  assert.throws(() => removePoint(SMOOTH, false, 7), /Point 7 does not exist/);
});

test('deleting the first or last point of an open curve collapses the outer handle of the new end', () => {
  const withoutFirst = removePoint(SMOOTH, false, 0);
  assert.deepEqual(withoutFirst[0].handleIn, withoutFirst[0].position, 'no dangling in handle at the new start');
  assert.deepEqual(withoutFirst[0].handleOut, SMOOTH[1].handleOut, 'the handle that still has a span stays');
  const withoutLast = removePoint(SMOOTH, false, 2);
  assert.deepEqual(withoutLast.at(-1).handleOut, withoutLast.at(-1).position, 'no dangling out handle at the new end');
  assert.deepEqual(withoutLast.at(-1).handleIn, SMOOTH[1].handleIn);
  const closed = removePoint([...SMOOTH, corner([8, 0, -3])], true, 0);
  assert.deepEqual(closed[0].handleIn, SMOOTH[1].handleIn,'a closed curve has no ends, so nothing collapses');
});

test('a curve closes only with three points', () => {
  assert.doesNotThrow(() => assertCanSetClosed(3, true));
  assert.doesNotThrow(() => assertCanSetClosed(2, false));
  assert.throws(() => assertCanSetClosed(2, true), /closed curve needs at least 3 points/);
});

test('a hit test prefers a point over a handle over a span', () => {
  const model = { points: SMOOTH, closed: false };
  // Point 1 is at (40, 0) px, its out handle at (50, 20) px, the span from point 0 to 1 passes near (20, 0) to (40, 0).
  assert.deepEqual(hitTestCurve(model, { x: 41, y: 1 }, orthographic), { kind: 'point', index: 1 });
  assert.deepEqual(hitTestCurve(model, { x: 52, y: 21 }, orthographic), { kind: 'handleOut', index: 1 });
  assert.deepEqual(hitTestCurve(model, { x: 30, y: -40 }, orthographic), null);
  // A point and a handle both in reach: the point wins.
  const close = [{ position: [0, 0, 0], handleIn: [0, 0, 0], handleOut: [0.5, 0, 0] }, corner([5, 0, 0])];
  assert.deepEqual(hitTestCurve({ points: close, closed: false }, { x: 3, y: 0 }, orthographic), { kind: 'point', index: 0 });
  const spanHit = hitTestCurve({ points: [corner([0, 0, 0]), corner([10, 0, 0])], closed: false }, { x: 50, y: 4 }, orthographic);
  assert.equal(spanHit.kind, 'span');
  assert.equal(spanHit.index, 0);
  assert.ok(Math.abs(spanHit.t - 0.5) < 0.05);
  assert.equal(hitTestCurve({ points: [corner([0, 0, 0]), corner([10, 0, 0])], closed: false }, { x: 50, y: 30 }, orthographic), null);
  assert.equal(hitTestCurve({ points: [corner([0, 0, 0]), corner([10, 0, 0])], closed: false }, { x: 50, y: 4 }, () => ({ x: 0, y: 0, visible: false })), null, 'hidden points are not hit');
});

const RECIPE = {
  geometries: [{ id: 'geo-curve', type: 'curve', points: SMOOTH.map(point => ({ ...point })), closed: false, radius: 0.05 }, { id: 'cube', type: 'box' }],
  materials: [{ id: 'clay' }],
  nodes: [
    { id: 'curve', geometry: 'geo-curve', material: 'clay', translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [2, 2, 2] },
    { id: 'curve-2', geometry: 'geo-curve', material: 'clay' },
    { id: 'box', geometry: 'cube', material: 'clay' },
    { id: 'child', geometry: 'geo-curve', material: 'clay', parent: 'curve' },
  ],
};

test('stored operations keep the Pen form, and a shared curve gets its own copy', () => {
  const edited = movePoint(SMOOTH, 0, [0.1234567891, 0, 0]);
  const shared = curveStoreOperations(RECIPE, 'curve', { points: edited, closed: true });
  assert.equal(shared[0].type, 'add-geometry');
  assert.equal(shared[0].geometry.id, 'geo-curve-curve');
  assert.equal(shared[1].type, 'set-node');
  assert.equal(shared[0].geometry.points[0].position[0], 0.123457, 'kept to a micrometre');
  assert.equal(shared[0].geometry.radius, 0.05);
  assert.equal(shared[0].geometry.closed, true);
  const alone = curveStoreOperations({ ...RECIPE, nodes: [RECIPE.nodes[0]] }, 'curve', { points: edited, closed: false });
  assert.deepEqual(alone.map(operation => operation.type), ['remove-geometry', 'add-geometry']);
  assert.equal(alone[1].geometry.id, 'geo-curve');
  assert.throws(() => curveStoreOperations(RECIPE, 'curve', { points: edited.slice(0, 1), closed: false }), /at least 2 points/);
});

test('only a curve with explicit points and no parent is editable, and the node space round-trips', () => {
  assert.throws(() => editableCurveOf(RECIPE, 'box'), /not a curve/);
  assert.throws(() => editableCurveOf(RECIPE, 'nope'), /No node "nope"/);
  assert.throws(() => editableCurveOf({ ...RECIPE, geometries: [{ id: 'geo-curve', type: 'curve', splines: [] }] }, 'curve'), /splines or a path/);
  assert.throws(() => nodeSpaceOf(RECIPE.nodes[3]), /Clear its parent/);
  const space = nodeSpaceOf(RECIPE.nodes[0]);
  assert.deepEqual(space.toWorld([1, 1, 1]), [3, 4, 5]);
  assert.deepEqual(space.toLocal([3, 4, 5]).map(value => Math.round(value * 1e9) / 1e9), [1, 1, 1]);
});
