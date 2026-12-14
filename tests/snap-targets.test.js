import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PIVOT_MODES,
  SNAP_TARGET_KINDS,
  buildSnapIndex,
  pivotForSelection,
  snapPoint,
  snapRay,
  transformAboutPivot,
} from '../src/snap-targets.js';

// A unit cube from -1 to 1 with 8 shared vertices and 12 triangles, so each face is two triangles.
function cubeMesh(matrix = null, { splitCorners = false } = {}) {
  const corners = [];
  for (const z of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const x of [-1, 1]) {
        corners.push(x, y, z);
      }
    }
  }
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const indices = quads.flatMap(([first, second, third, fourth]) => [first, second, third, first, third, fourth]);
  if (!splitCorners) {
    return { positions: corners, indices, matrix };
  }
  const positions = [];
  const spread = indices.map((vertex, slot) => {
    positions.push(corners[vertex * 3], corners[vertex * 3 + 1], corners[vertex * 3 + 2]);
    return slot;
  });
  return { positions, indices: spread, matrix };
}

function translation(x, y, z) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

test('vertex snaps to the nearest corner and reports which mesh and vertex', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const hit = snapPoint(index, { point: [0.9, 0.95, 1.1], radius: 0.5, targets: ['vertex'] });
  assert.equal(hit.kind, 'vertex');
  assert.deepEqual(hit.point, [1, 1, 1]);
  assert.equal(hit.meshIndex, 0);
  assert.equal(snapPoint(index, { point: [0.3, 0.3, 2], radius: 0.5, targets: ['vertex'] }), null);
});

test('world matrices move the snap points', () => {
  const index = buildSnapIndex([cubeMesh(translation(10, 0, 0))]);
  assert.deepEqual(snapPoint(index, { point: [8.9, -1, 1], radius: 0.5, targets: ['vertex'] }).point, [9, -1, 1]);
});

test('edge snaps to the closest point on an edge and edge-center to its middle', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const onEdge = snapPoint(index, { point: [0.25, 1.1, 1.1], radius: 0.5, targets: ['edge'] });
  assert.equal(onEdge.kind, 'edge');
  assert.deepEqual(onEdge.point.map(value => Number(value.toFixed(9))), [0.25, 1, 1]);
  const middle = snapPoint(index, { point: [0.25, 1.1, 1.1], radius: 0.5, targets: ['edge-center'] });
  assert.equal(middle.kind, 'edge-center');
  assert.deepEqual(middle.point, [0, 1, 1]);
});

test('edge-center skips the diagonal that triangulates a face', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const faceMiddle = snapPoint(index, { point: [0, 0, 1.05], radius: 0.4, targets: ['edge-center'] });
  assert.equal(faceMiddle, null);
});

test('face-center is the middle of the whole flat face, not one triangle', () => {
  for (const splitCorners of [false, true]) {
    const index = buildSnapIndex([cubeMesh(null, { splitCorners })]);
    const hit = snapPoint(index, { point: [0.3, 0.2, 1.2], radius: 0.6, targets: ['face-center'] });
    assert.equal(hit.kind, 'face-center');
    assert.deepEqual(hit.point.map(value => Number(value.toFixed(9)) + 0), [0, 0, 1]);
  }
});

test('face snaps to the closest point on the surface', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const hit = snapPoint(index, { point: [0.3, 0.2, 1.4], radius: 1, targets: ['face'] });
  assert.deepEqual(hit.point.map(value => Number(value.toFixed(9))), [0.3, 0.2, 1]);
  assert.ok(Math.abs(hit.distance - 0.4) < 1e-9);
});

test('grid rounds to the step and reports the distance to it', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const hit = snapPoint(index, { point: [5.1, 0.9, 5.2], radius: 1, targets: ['grid'], gridStep: 0.5 });
  assert.deepEqual(hit.point, [5, 1, 5]);
  assert.equal(hit.kind, 'grid');
  assert.throws(() => snapPoint(index, { point: [0, 0, 0], radius: 1, targets: ['grid'] }), /gridStep must be a positive number/);
});

test('a tie between a vertex and an edge end goes to the vertex, then to the lower mesh index', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const corner = snapPoint(index, { point: [1, 1, 1], radius: 0.5, targets: SNAP_TARGET_KINDS.filter(kind => kind !== 'grid') });
  assert.equal(corner.kind, 'vertex');
  const twins = buildSnapIndex([cubeMesh(), cubeMesh()]);
  const first = snapPoint(twins, { point: [1.1, 1, 1], radius: 0.5, targets: ['vertex'] });
  assert.equal(first.meshIndex, 0);
  const reversed = buildSnapIndex([cubeMesh(translation(100, 0, 0)), cubeMesh()]);
  assert.equal(snapPoint(reversed, { point: [1.1, 1, 1], radius: 0.5, targets: ['vertex'] }).meshIndex, 1);
});

test('the same input gives the same answer however the cells were filled', () => {
  const forward = buildSnapIndex([cubeMesh(), cubeMesh(translation(2, 0, 0))]);
  const small = buildSnapIndex([cubeMesh(), cubeMesh(translation(2, 0, 0))], { cellSize: 0.3 });
  const query = { point: [1, 0.2, 0.9], radius: 0.6, targets: ['vertex', 'edge', 'face'] };
  assert.deepEqual(snapPoint(forward, query), snapPoint(small, query));
});

test('a pointer ray lands on the face it enters and on the vertex beside it', () => {
  const index = buildSnapIndex([cubeMesh()]);
  const ray = { origin: [0.4, 0.3, 5], direction: [0, 0, -1] };
  const face = snapRay(index, { ray, radius: 0.05, targets: ['face'] });
  assert.deepEqual(face.point, [0.4, 0.3, 1]);
  const nearCorner = snapRay(index, { ray: { origin: [0.95, 0.97, 5], direction: [0, 0, -1] }, radius: 0.2, targets: ['vertex', 'face'] });
  assert.equal(nearCorner.kind, 'face');
  const onlyVertex = snapRay(index, { ray: { origin: [0.95, 0.97, 5], direction: [0, 0, -1] }, radius: 0.2, targets: ['vertex'] });
  assert.deepEqual(onlyVertex.point, [1, 1, 1]);
  const edge = snapRay(index, { ray: { origin: [0.2, 1.05, 5], direction: [0, 0, -1] }, radius: 0.2, targets: ['edge'] });
  assert.ok(Math.abs(edge.point[1] - 1) < 1e-9);
  const grid = snapRay(index, { ray: { origin: [3.2, 4, 3.1], direction: [0, -1, 0] }, radius: 1, targets: ['grid'], gridStep: 1 });
  assert.deepEqual(grid.point, [3, 0, 3]);
});

test('errors say what to pass', () => {
  const index = buildSnapIndex([cubeMesh()]);
  assert.throws(() => snapPoint(index, { point: [0, 0, 0], radius: 1, targets: [] }), /targets must list 1 to 6/);
  assert.throws(() => snapPoint(index, { point: [0, 0, 0], radius: 1, targets: ['corner'] }), /Use one of vertex/);
  assert.throws(() => snapPoint(index, { point: [0, 0], radius: 1, targets: ['vertex'] }), /point must be \[x, y, z\]/);
  assert.throws(() => snapPoint(index, { point: [0, 0, 0], radius: 0, targets: ['vertex'] }), /radius must be a positive number/);
  assert.throws(() => buildSnapIndex(Array.from({ length: 513 }, () => cubeMesh())), /at most 512 meshes/);
  assert.throws(() => buildSnapIndex([{ positions: [1, 2] }]), /x, y, z triples/);
});

test('a large grid of triangles answers a query by looking at a few of them', () => {
  const size = 224;
  const positions = [];
  const indices = [];
  for (let row = 0; row <= size; row += 1) {
    for (let column = 0; column <= size; column += 1) {
      positions.push(column * 0.01, 0, row * 0.01);
    }
  }
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const origin = row * (size + 1) + column;
      indices.push(origin, origin + size + 1, origin + 1, origin + 1, origin + size + 1, origin + size + 2);
    }
  }
  const started = performance.now();
  const index = buildSnapIndex([{ positions, indices }]);
  const buildMilliseconds = performance.now() - started;
  assert.ok(index.triangleCount > 100000);
  const queryStarted = performance.now();
  const hit = snapPoint(index, { point: [1.003, 0, 1.004], radius: 0.02, targets: ['vertex'] });
  const queryMilliseconds = performance.now() - queryStarted;
  assert.equal(hit.kind, 'vertex');
  assert.ok(index.lastExamined < 2000, `examined ${index.lastExamined} entries`);
  if (process.env.SNAP_TARGETS_REPORT) {
    console.log(`triangles ${index.triangleCount} build ${buildMilliseconds.toFixed(1)} ms query ${queryMilliseconds.toFixed(3)} ms examined ${index.lastExamined}`);
  }
});

test('a huge radius costs the cells in use, not the radius, and still finds the brute-force answer', () => {
  const oneTriangle = buildSnapIndex([{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }]);
  for (const radius of [100, 1e4, 1e6]) {
    const hit = snapPoint(oneTriangle, { point: [3, 3, 3], radius, targets: ['vertex'] });
    assert.deepEqual(hit.point, [1, 0, 0]);
  }
  assert.ok(oneTriangle.lastCellsVisited <= oneTriangle.grid.cells.size, `visited ${oneTriangle.lastCellsVisited} cells`);
  const cube = buildSnapIndex([cubeMesh()]);
  const far = snapPoint(cube, { point: [3, 0.3, 0.1], radius: 1e6, targets: ['vertex'] });
  assert.deepEqual(far.point, [1, 1, 1]);
  const viaRay = snapRay(cube, { ray: { origin: [0.95, 0.97, 5], direction: [0, 0, -1] }, radius: 1e6, targets: ['vertex'] });
  assert.deepEqual(viaRay.point, [1, 1, 1]);
  assert.ok(cube.lastCellsVisited <= cube.grid.cells.size);
});

test('a huge radius on 100k triangles visits at most the occupied cells and agrees with a small radius', () => {
  const size = 224;
  const positions = [];
  const indices = [];
  for (let row = 0; row <= size; row += 1) {
    for (let column = 0; column <= size; column += 1) {
      positions.push(column * 0.01, 0, row * 0.01);
    }
  }
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const origin = row * (size + 1) + column;
      indices.push(origin, origin + size + 1, origin + 1, origin + 1, origin + size + 1, origin + size + 2);
    }
  }
  const index = buildSnapIndex([{ positions, indices }]);
  const query = { point: [1.003, 0, 1.004], targets: ['vertex'] };
  const small = snapPoint(index, { ...query, radius: 0.02 });
  const started = performance.now();
  const huge = snapPoint(index, { ...query, radius: 1e6 });
  const elapsed = performance.now() - started;
  assert.deepEqual(huge.point, small.point);
  assert.ok(index.lastCellsVisited <= index.grid.cells.size, `visited ${index.lastCellsVisited} of ${index.grid.cells.size} cells`);
  assert.ok(elapsed < 5000, `took ${elapsed} ms`);
  const viaRay = snapRay(index, { ray: { origin: [1.003, 5, 1.004], direction: [0, -1, 0] }, radius: 1e6, targets: ['face'] });
  assert.deepEqual(viaRay.point.map(value => Number(value.toFixed(9)) + 0), [1.003, 0, 1.004]);
  assert.ok(index.lastCellsVisited <= index.grid.cells.size);
});

const parts = [
  { id: 'a', origin: [0, 0, 0], position: [0, 0, 0], bounds: { min: [-1, -1, -1], max: [1, 1, 1] } },
  { id: 'b', origin: [4, 0, 0], position: [4, 0, 0], bounds: { min: [3, -1, -1], max: [5, 1, 1] } },
  { id: 'c', origin: [2, 6, 0], position: [2, 6, 0], bounds: { min: [1, 5, -1], max: [3, 7, 1] } },
];
const quarterTurnAboutZ = [0, 0, Math.SQRT1_2, Math.SQRT1_2];

function rounded(values) {
  return values.map(value => Number(value.toFixed(9)) + 0);
}

test('pivot modes pick the hand-computed point', () => {
  assert.deepEqual(PIVOT_MODES, ['bounds-center', 'median', 'active', 'individual', 'cursor']);
  assert.deepEqual(pivotForSelection({ mode: 'median', parts }), [2, 2, 0]);
  assert.deepEqual(pivotForSelection({ mode: 'bounds-center', parts }), [2, 3, 0]);
  assert.deepEqual(pivotForSelection({ mode: 'active', parts }), [2, 6, 0]);
  assert.deepEqual(pivotForSelection({ mode: 'active', parts, activeId: 'b' }), [4, 0, 0]);
  assert.deepEqual(pivotForSelection({ mode: 'individual', parts }), [[0, 0, 0], [4, 0, 0], [2, 6, 0]]);
  assert.deepEqual(pivotForSelection({ mode: 'cursor', parts, cursor: [9, 8, 7] }), [9, 8, 7]);
  assert.throws(() => pivotForSelection({ mode: 'cursor', parts }), /cursor must be \[x, y, z\]/);
  assert.throws(() => pivotForSelection({ mode: 'corner', parts }), /Use one of bounds-center/);
  assert.throws(() => pivotForSelection({ mode: 'active', parts, activeId: 'z' }), /not one of the parts: a, b, c/);
});

test('a quarter turn about the median moves each part around it', () => {
  const turned = transformAboutPivot({ mode: 'median', parts, rotate: quarterTurnAboutZ });
  assert.deepEqual(rounded(turned[0].position), [4, 0, 0]);
  assert.deepEqual(rounded(turned[1].position), [4, 4, 0]);
  assert.deepEqual(rounded(turned[2].position), [-2, 2, 0]);
  assert.deepEqual(rounded(turned[0].rotation), rounded(quarterTurnAboutZ));
});

test('individual turns every part about its own origin and leaves positions alone', () => {
  const turned = transformAboutPivot({ mode: 'individual', parts, rotate: quarterTurnAboutZ });
  assert.deepEqual(turned.map(part => rounded(part.position)), [[0, 0, 0], [4, 0, 0], [2, 6, 0]]);
  assert.ok(turned.every(part => rounded(part.rotation).join() === rounded(quarterTurnAboutZ).join()));
});

test('scale about the bounds center scales offsets and sizes; individual scales sizes only', () => {
  const doubled = transformAboutPivot({ mode: 'bounds-center', parts, scale: [2, 2, 2] });
  assert.deepEqual(doubled.map(part => part.position), [[-2, -3, 0], [6, -3, 0], [2, 9, 0]]);
  assert.deepEqual(doubled[0].scale, [2, 2, 2]);
  const own = transformAboutPivot({ mode: 'individual', parts, scale: [1, 3, 1] });
  assert.deepEqual(own.map(part => part.position), [[0, 0, 0], [4, 0, 0], [2, 6, 0]]);
  assert.deepEqual(own[1].scale, [1, 3, 1]);
});

test('a part with its own pivot point turns about that point in active mode', () => {
  const offsetParts = [{ id: 'hinge', origin: [1, 0, 0], position: [0, 0, 0] }];
  const turned = transformAboutPivot({ mode: 'active', parts: offsetParts, rotate: quarterTurnAboutZ });
  assert.deepEqual(rounded(turned[0].position), [1, -1, 0]);
});

test('transformAboutPivot asks for exactly one of rotate or scale', () => {
  assert.throws(() => transformAboutPivot({ mode: 'median', parts }), /exactly one of rotate/);
  assert.throws(() => transformAboutPivot({ mode: 'median', parts, rotate: [0, 0, 0, 1], scale: [1, 1, 1] }), /exactly one of rotate/);
});
