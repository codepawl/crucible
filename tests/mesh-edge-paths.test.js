import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { edgePathsToCurves, edgePathsToSelection, shortestEdgePaths } from '../src/mesh.js';

// A grid of width x height vertices, vertex index = x + width * y, one quad per cell; extra faces are appended as given.
function gridMesh(width, height, extraPositions = [], extraFaces = []) {
  const positions = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) positions.push(x, y, 0);
  positions.push(...extraPositions);
  const faces = [];
  for (let y = 0; y + 1 < height; y++) {
    for (let x = 0; x + 1 < width; x++) {
      const corner = x + width * y;
      faces.push([corner, corner + 1, corner + 1 + width, corner + width]);
    }
  }
  faces.push(...extraFaces);
  const faceOffsets = [0];
  for (const face of faces) faceOffsets.push(faceOffsets.at(-1) + face.length);
  return createMeshData({ positions: new Float32Array(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(faces.flat()) });
}

function edgeIndexOf(mesh, first, second) {
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const ends = [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]];
    if (ends.includes(first) && ends.includes(second)) return edge;
  }
  throw new Error(`no edge ${first}-${second}`);
}

function followPath(nextVertex, start) {
  const path = [start];
  while (nextVertex[path.at(-1)] !== path.at(-1)) path.push(nextVertex[path.at(-1)]);
  return path;
}

test('a corner end on a 5x5 grid reaches the far corner at cost 8 over 8 edges', () => {
  const mesh = gridMesh(5, 5);
  const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0] });
  assert.equal(cost[0], 0);
  assert.equal(nextVertex[0], 0);
  assert.equal(cost[24], 8);
  assert.equal(followPath(nextVertex, 24).length - 1, 8);
  const selection = edgePathsToSelection(mesh, { startVertices: [24], nextVertex });
  assert.equal(selection.reduce((sum, flag) => sum + flag, 0), 8);
});

test('the default cost is the edge length, so a stretched grid changes the cost', () => {
  const mesh = gridMesh(3, 3);
  const doubled = Float64Array.from({ length: mesh.edgeCount }, () => 2);
  assert.equal(shortestEdgePaths(mesh, { endVertices: [0] }).cost[8], 4);
  assert.equal(shortestEdgePaths(mesh, { endVertices: [0], edgeCost: doubled }).cost[8], 8);
});

test('a free row makes the path take that row', () => {
  const mesh = gridMesh(5, 5);
  const costs = new Float64Array(mesh.edgeCount).fill(1);
  for (let x = 0; x < 4; x++) costs[edgeIndexOf(mesh, 10 + x, 11 + x)] = 0;
  const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0], edgeCost: costs });
  assert.equal(cost[14], 2);
  assert.deepEqual(followPath(nextVertex, 14), [14, 13, 12, 11, 10, 5, 0]);
});

test('a detour of three cheap edges beats one expensive edge', () => {
  const mesh = gridMesh(3, 2);
  const costs = new Float64Array(mesh.edgeCount).fill(1);
  costs[edgeIndexOf(mesh, 0, 1)] = 10;
  const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0], edgeCost: costs });
  assert.equal(cost[1], 3);
  assert.deepEqual(followPath(nextVertex, 1), [1, 4, 3, 0]);
});

test('vertices of a separate piece get themselves and Infinity', () => {
  const mesh = gridMesh(2, 2, [10, 0, 0, 11, 0, 0, 11, 1, 0, 10, 1, 0], [[4, 5, 6, 7]]);
  const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0] });
  assert.equal(cost[3], 2);
  for (const vertex of [4, 5, 6, 7]) {
    assert.equal(nextVertex[vertex], vertex);
    assert.equal(cost[vertex], Infinity);
  }
  assert.equal(edgePathsToSelection(mesh, { startVertices: [5], nextVertex }).reduce((sum, flag) => sum + flag, 0), 0);
  assert.deepEqual(edgePathsToCurves(mesh, { startVertices: [5], nextVertex }), []);
});

test('several ends and a boolean selection pick the nearest end', () => {
  const mesh = gridMesh(5, 2);
  const byIndex = shortestEdgePaths(mesh, { endVertices: [0, 4] });
  const mask = Array.from({ length: 10 }, (_, vertex) => vertex === 0 || vertex === 4);
  const byMask = shortestEdgePaths(mesh, { endVertices: mask });
  assert.deepEqual(Array.from(byIndex.cost), [0, 1, 2, 1, 0, 1, 2, 3, 2, 1]);
  assert.deepEqual(Array.from(byMask.nextVertex), Array.from(byIndex.nextVertex));
  assert.equal(byIndex.nextVertex[1], 0);
  assert.equal(byIndex.nextVertex[3], 4);
  assert.equal(byIndex.nextVertex[2], 1, 'a tie settles on the lower vertex index');
});

test('a hand-made cyclic nextVertex stops and a link without an edge is refused', () => {
  const mesh = gridMesh(3, 2);
  const cyclic = [1, 2, 1, 3, 4, 5];
  const selection = edgePathsToSelection(mesh, { startVertices: [0], nextVertex: cyclic });
  assert.equal(selection.reduce((sum, flag) => sum + flag, 0), 2);
  assert.equal(selection[edgeIndexOf(mesh, 0, 1)], 1);
  assert.equal(selection[edgeIndexOf(mesh, 1, 2)], 1);
  const curves = edgePathsToCurves(mesh, { startVertices: [0], nextVertex: cyclic });
  assert.deepEqual(curves[0].points, [[0, 0, 0], [1, 0, 0], [2, 0, 0]]);
  assert.throws(() => edgePathsToSelection(mesh, { startVertices: [0], nextVertex: [2, 1, 2, 3, 4, 5] }), /no edge joins them/);
});

test('curves follow the walk in positions, one polyline per start', () => {
  const mesh = gridMesh(3, 3);
  const { nextVertex } = shortestEdgePaths(mesh, { endVertices: [0] });
  const curves = edgePathsToCurves(mesh, { startVertices: [2, 6], nextVertex });
  assert.equal(curves.length, 2);
  assert.equal(curves[0].kind, 'poly');
  assert.equal(curves[0].closed, false);
  assert.deepEqual(curves[0].points, [[2, 0, 0], [1, 0, 0], [0, 0, 0]]);
  assert.deepEqual(curves[1].points.at(0), [0, 2, 0]);
  assert.deepEqual(curves[1].points.at(-1), [0, 0, 0]);
});

test('bad costs, ends and options are refused with a clear message', () => {
  const mesh = gridMesh(3, 3);
  const costs = new Float64Array(mesh.edgeCount).fill(1);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [0], edgeCost: costs.with(2, -1) }), /edgeCost\[2\] is -1.*0 or more/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [0], edgeCost: costs.with(0, NaN) }), /edgeCost\[0\] is NaN/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [0], edgeCost: costs.with(1, Infinity) }), /finite/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [0], edgeCost: [1, 2] }), /one number per edge/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [] }), /selects no vertex/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [9] }), /vertex indices from 0 to 8/);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: [0], cost: 1 }), /does not take cost/);
  assert.throws(() => edgePathsToSelection(mesh, { startVertices: [0], nextVertex: [0] }), /one vertex index per vertex/);
});

test('inputs are not mutated and the same input gives the same bytes', () => {
  const mesh = gridMesh(6, 6);
  const positionsBefore = mesh.positions.slice();
  const edgesBefore = mesh.edgeVertices.slice();
  const costs = Float64Array.from({ length: mesh.edgeCount }, (_, edge) => 1 + (edge % 3));
  const costsBefore = costs.slice();
  const ends = [0, 35];
  const first = shortestEdgePaths(mesh, { endVertices: ends, edgeCost: costs });
  const second = shortestEdgePaths(mesh, { endVertices: ends, edgeCost: costs });
  assert.deepEqual(Buffer.from(first.nextVertex.buffer), Buffer.from(second.nextVertex.buffer));
  assert.deepEqual(Buffer.from(first.cost.buffer), Buffer.from(second.cost.buffer));
  const nextBefore = first.nextVertex.slice();
  const selectionA = edgePathsToSelection(mesh, { startVertices: [5, 30], nextVertex: first.nextVertex, edgeCost: costs });
  const selectionB = edgePathsToSelection(mesh, { startVertices: [5, 30], nextVertex: first.nextVertex, edgeCost: costs });
  assert.deepEqual(Buffer.from(selectionA), Buffer.from(selectionB));
  assert.deepEqual(ends, [0, 35]);
  assert.deepEqual(mesh.positions, positionsBefore);
  assert.deepEqual(mesh.edgeVertices, edgesBefore);
  assert.deepEqual(costs, costsBefore);
  assert.deepEqual(first.nextVertex, nextBefore);
});

test('a 200x200 grid finishes inside a generous time bound', () => {
  const mesh = gridMesh(200, 200);
  const started = performance.now();
  const { nextVertex, cost } = shortestEdgePaths(mesh, { endVertices: [0] });
  const selection = edgePathsToSelection(mesh, { startVertices: [39999], nextVertex });
  const elapsed = performance.now() - started;
  assert.equal(cost[39999], 398);
  assert.equal(selection.reduce((sum, flag) => sum + flag, 0), 398);
  assert.ok(elapsed < TIME_BOUND_MS, `took ${elapsed} ms, bound ${TIME_BOUND_MS} ms`);
});

const TIME_BOUND_MS = 500;

test('a Uint8Array of the wrong length is refused, not read as vertex indices', () => {
  const mesh = gridMesh(3, 3);
  assert.throws(() => shortestEdgePaths(mesh, { endVertices: Uint8Array.from([1, 0, 0, 0, 0]) }), /Uint8Array is a boolean selection and needs 9 entries.*got 5/);
});
