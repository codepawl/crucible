import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { cubeMesh } from './support/inset-shapes.mjs';
import { createMeshData } from '../src/mesh-data.js';
import { editMesh, validateTopology, lintMesh } from '../src/mesh.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';
import { bridgeEdgeLoops, gridFill } from '../src/mesh-bridge.js';
import { edgeFaceCounts } from '../src/mesh-polygons.js';
import { subdivideEdges } from '../src/mesh-edgesplit.js';

const TOLERANCE = 1e-5;

// The square ring of 8 points around the origin, counter-clockwise seen from +z, with integer coordinates.
const RING = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

function polygonMesh(points, faces) {
  const offsets = [0];
  const corners = [];
  for (const face of faces) {
    corners.push(...face);
    offsets.push(corners.length);
  }
  return createMeshData({ positions: Float32Array.from(points.flat()), faceOffsets: Uint32Array.from(offsets), cornerVertices: Uint32Array.from(corners) });
}

// Two 8-gons, 4 apart: the one at z = 0 faces down and the one at z = 4 faces up, so bridging them closes a solid.
function twoRings() {
  const points = [...RING.map(([x, y]) => [x, y, 0]), ...RING.map(([x, y]) => [x, y, 4])];
  return polygonMesh(points, [[7, 6, 5, 4, 3, 2, 1, 0], [8, 9, 10, 11, 12, 13, 14, 15]]);
}

// One flat 8-gon in z = 0, so a grid fill of its edge loop makes a closed two-sided patch.
function flatRing() {
  return polygonMesh(RING.map(([x, y]) => [x + 1, y + 1, 0]), [[0, 1, 2, 3, 4, 5, 6, 7]]);
}

function digest(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.faceOffsets, mesh.cornerVertices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex').slice(0, 16);
}

function run(mesh, edit) {
  const outcome = applyMeshEdits(mesh, [edit]);
  validateTopology(editMesh(outcome.mesh));
  return outcome;
}

function pointList(mesh) {
  return Array.from({ length: mesh.vertexCount }, (_, vertex) => [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]]);
}

function findPoint(mesh, expected) {
  return pointList(mesh).find(point => point.every((value, axis) => Math.abs(value - expected[axis]) < TOLERANCE));
}

function assertHasPoint(mesh, expected) {
  assert.ok(findPoint(mesh, expected), `point ${JSON.stringify(expected)} not in ${JSON.stringify(pointList(mesh))}`);
}

function faceVertices(mesh, face) {
  return Array.from(mesh.cornerVertices.slice(mesh.faceOffsets[face], mesh.faceOffsets[face + 1]));
}

// Two coincident faces enclose no volume, so the lint calls that part inverted; what a merge must keep is a shared edge everywhere.
function assertEveryEdgeShared(mesh) {
  assert.deepEqual([...edgeFaceCounts(mesh)].filter(count => count !== 2), []);
}

function assertSolid(mesh) {
  assert.deepEqual(lintMesh(mesh).problems, []);
}

const bridge = (options = {}) => ({ op: 'bridge_edge_loops', edges: { open: true }, ...options });
const closedCube = () => cubeMesh(createMeshData);

test('defaults keep the output recorded from origin/main', () => {
  assert.equal(digest(run(twoRings(), bridge({ segments: 2 })).mesh), 'bb4f61934d081507');
  assert.equal(digest(run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, cuts: 1 }).mesh), '1fe5781a79505070');
  const oneEdge = run(closedCube(), { op: 'subdivide_edges', edges: { edges: [[0, 1]] }, cuts: 2 }).mesh;
  assert.equal(digest(oneEdge), '69ad9656d98d689f');
  assert.equal(digest(run(flatRing(), { op: 'grid_fill', edges: { open: true } }).mesh), '5b178748e85e15a9');
});

test('options left at their off values give the default output', () => {
  const plain = digest(run(twoRings(), bridge({ segments: 3 })).mesh);
  assert.equal(digest(run(twoRings(), bridge({ segments: 3, merge: false, smoothness: 0, profileFactor: 0, profileShape: 'sharp' })).mesh), plain);
  const split = digest(run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, cuts: 2 }).mesh);
  assert.equal(digest(run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, cuts: 2, smoothness: 0, cornerFill: 'ngon' }).mesh), split);
  const filled = digest(run(flatRing(), { op: 'grid_fill', edges: { open: true } }).mesh);
  assert.equal(digest(run(flatRing(), { op: 'grid_fill', edges: { open: true }, span: 2, offset: 0 }).mesh), filled);
});

test('bridge merge joins each pair of vertices at the merge factor instead of adding a strip', () => {
  const quarter = run(twoRings(), bridge({ merge: true, mergeFactor: 0.25 }));
  assert.deepEqual([quarter.mesh.vertexCount, quarter.mesh.faceCount], [8, 2]);
  assert.deepEqual([quarter.results[0].strips, quarter.results[0].mergedVertices], [0, 8]);
  for (const [x, y] of RING) assertHasPoint(quarter.mesh, [x, y, 1]);
  assertEveryEdgeShared(quarter.mesh);
  const half = run(twoRings(), bridge({ merge: true }));
  for (const [x, y] of RING) assertHasPoint(half.mesh, [x, y, 2]);
  const end = run(twoRings(), bridge({ merge: true, mergeFactor: 1 }));
  for (const [x, y] of RING) assertHasPoint(end.mesh, [x, y, 4]);
});

test('bridge merge refuses what it cannot do and says what to pass', () => {
  assert.throws(() => run(twoRings(), bridge({ merge: true, segments: 2 })), /edits\[0\]\.merge: got true; expected false when segments is above 1/);
  assert.throws(() => run(twoRings(), bridge({ mergeFactor: 0.5 })), /edits\[0\]\.mergeFactor: got 0.5; expected unset unless merge is true/);
  assert.throws(() => run(twoRings(), bridge({ merge: true, mergeFactor: 2 })), /edits\[0\]\.mergeFactor: got 2; expected a number from 0 to 1/);
  assert.throws(() => run(twoRings(), bridge({ merge: 'yes' })), /edits\[0\]\.merge: got "yes"; expected true or false/);
  const tube = cubeMesh(createMeshData);
  const open = applyMeshEdits(tube, [{ op: 'delete', select: { normal: [0, 0, 1] } }, { op: 'delete', select: { normal: [0, 0, -1] } }]).mesh;
  assert.throws(() => run(open, bridge({ merge: true })), /touch one vertex twice/);
});

// An open square tube of `rowCount` rows of faces, its two ends the only open loops.
function squareTube(rowCount) {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const points = [];
  for (let level = 0; level <= rowCount; level++) points.push(...corners.map(([x, y]) => [x, y, level]));
  const faces = [];
  for (let level = 0; level < rowCount; level++) {
    for (let side = 0; side < 4; side++) {
      const next = (side + 1) % 4;
      faces.push([level * 4 + side, level * 4 + next, (level + 1) * 4 + next, (level + 1) * 4 + side]);
    }
  }
  return polygonMesh(points, faces);
}

test('bridge merge refuses loops so close that the weld stacks faces on one edge', () => {
  assert.throws(() => run(squareTube(2), bridge({ merge: true })), /too close to merge.*merge: false.*remove the faces between/);
  const torus = run(squareTube(3), bridge({ merge: true }));
  assert.deepEqual([torus.mesh.vertexCount, torus.mesh.faceCount], [12, 12]);
  assertEveryEdgeShared(torus.mesh);
});

test('bridge profile refuses a negative factor that collapses or mirrors a row and names the lowest factor', () => {
  assert.throws(() => run(twoRings(), bridge({ segments: 4, profileFactor: -0.25 })), /profileFactor: got -0.25; expected a number above -0.25 for this bridge/);
  assert.throws(() => run(twoRings(), bridge({ segments: 4, profileFactor: -0.5 })), /expected a number above -0.25/);
  assertHasPoint(run(twoRings(), bridge({ segments: 4, profileFactor: -0.2 })).mesh, [0.4, 0, 1]);
});

test('bridge smoothness bends the rows between the loops out the way the loops continue', () => {
  const plain = run(twoRings(), bridge({ segments: 2 })).mesh;
  assertHasPoint(plain, [1, 0, 2]);
  const full = run(twoRings(), bridge({ segments: 2, smoothness: 1 }));
  assert.deepEqual([full.mesh.vertexCount, full.mesh.faceCount], [16 + 8, 2 + 16]);
  assertHasPoint(full.mesh, [2, 0, 2]);
  assertHasPoint(full.mesh, [0, 2, 2]);
  assertHasPoint(full.mesh, [1 + Math.SQRT1_2, 1 + Math.SQRT1_2, 2]);
  assertSolid(full.mesh);
  assertHasPoint(run(twoRings(), bridge({ segments: 2, smoothness: 0.5 })).mesh, [1.5, 0, 2]);
});

test('bridge profile pushes the middle rows away from the centre by the chosen shape', () => {
  const at = (options, x) => assertHasPoint(run(twoRings(), bridge({ segments: 4, profileFactor: 0.25, ...options })).mesh, [x, 0, 1]);
  at({}, 1.75);
  at({ profileShape: 'smooth' }, 1.75);
  at({ profileShape: 'sphere' }, 1 + Math.sqrt(3) / 2);
  at({ profileShape: 'sharp' }, 1.5);
  at({ profileFactor: -0.2 }, 0.4);
  assertHasPoint(run(twoRings(), bridge({ segments: 4, profileFactor: 0.25 })).mesh, [2, 0, 2]);
  assertSolid(run(twoRings(), bridge({ segments: 4, profileFactor: 0.25 })).mesh);
});

test('bridge smoothness and profile need rows to shape and reject bad values', () => {
  assert.throws(() => run(twoRings(), bridge({ smoothness: 0.5 })), /edits\[0\]\.segments: got 1; expected at least 2 when smoothness or profileFactor is set/);
  assert.throws(() => run(twoRings(), bridge({ segments: 2, smoothness: 1.5 })), /edits\[0\]\.smoothness: got 1.5; expected a number from 0 to 1/);
  assert.throws(() => run(twoRings(), bridge({ segments: 2, profileFactor: 9 })), /edits\[0\]\.profileFactor: got 9; expected a number from -4 to 4/);
  assert.throws(() => run(twoRings(), bridge({ segments: 2, profileShape: 'cube' })), /edits\[0\]\.profileShape: got "cube"; expected one of smooth, sphere, sharp/);
  const mesh = twoRings();
  assert.throws(() => bridgeEdgeLoops(mesh, new Uint8Array(mesh.edgeCount).fill(1), { segments: 2, smoothness: -1 }), /smoothness: got -1; expected a number from 0 to 1/);
});

test('subdivide_edges smoothness moves the new points outward at a bend and keeps flat parts flat', () => {
  const cube = closedCube();
  const straight = run(cube, { op: 'subdivide_edges', edges: { all: true }, cuts: 1 }).mesh;
  assertHasPoint(straight, [2, 0, 0]);
  const full = run(cube, { op: 'subdivide_edges', edges: { all: true }, cuts: 1, smoothness: 1 }).mesh;
  assert.deepEqual([full.vertexCount, full.faceCount], [straight.vertexCount, straight.faceCount]);
  assertHasPoint(full, [2, -1 / 3, -1 / 3]);
  assertHasPoint(full, [2, 2, -2 / 3]);
  assertSolid(full);
  assertHasPoint(run(cube, { op: 'subdivide_edges', edges: { all: true }, cuts: 1, smoothness: 0.5 }).mesh, [2, -1 / 6, -1 / 6]);
  const sheet = polygonMesh([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]], [[0, 1, 2, 3]]);
  const flat = subdivideEdges(sheet, new Uint8Array(sheet.edgeCount).fill(1), { cuts: 2 }).mesh;
  const smoothed = subdivideEdges(sheet, new Uint8Array(sheet.edgeCount).fill(1), { cuts: 2, smoothness: 1 }).mesh;
  pointList(flat).forEach((point, index) => point.forEach((value, axis) => assert.ok(Math.abs(value - pointList(smoothed)[index][axis]) < 1e-6)));
});

test('subdivide_edges cornerFill fan fills a partly split face with triangles around a centre point', () => {
  const edge = { op: 'subdivide_edges', edges: { edges: [[0, 1]] }, cuts: 1 };
  const grown = run(closedCube(), edge).mesh;
  assert.deepEqual([grown.vertexCount, grown.faceCount], [9, 6]);
  const fan = run(closedCube(), { ...edge, cornerFill: 'fan' });
  assert.deepEqual([fan.mesh.vertexCount, fan.mesh.faceCount], [11, 14]);
  assertHasPoint(fan.mesh, [0, 2, 2.4]);
  assertHasPoint(fan.mesh, [1.6, 2, 4]);
  assertSolid(fan.mesh);
  assert.equal(Array.from({ length: fan.mesh.faceCount }, (_, face) => faceVertices(fan.mesh, face).length).filter(size => size === 3).length, 10);
  const grid = run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, cuts: 1, cornerFill: 'fan' }).mesh;
  assert.equal(grid.faceCount, 24, 'faces whose four sides are split still become a grid');
});

test('subdivide_edges rejects bad smoothness and corner fill and counts the fan faces before allocating', () => {
  assert.throws(() => run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, smoothness: 3 }), /edits\[0\]\.smoothness: got 3; expected a number from 0 to 1/);
  assert.throws(() => run(closedCube(), { op: 'subdivide_edges', edges: { all: true }, cornerFill: 'path' }), /edits\[0\]\.cornerFill: got "path"; expected one of ngon, fan/);
  assert.throws(() => applyMeshEdits(closedCube(), [{ op: 'subdivide_edges', edges: { all: true }, cuts: 4, cornerFill: 'fan' }], { maxFaces: 100 }), /edits\[0\]\.cuts: got 4; expected a number of cuts that keeps the mesh within/);
});

test('grid_fill span sets the cells along the first side and offset turns the corners along the loop', () => {
  const faces = options => {
    const { mesh } = run(flatRing(), { op: 'grid_fill', edges: { open: true }, ...options });
    return { mesh, first: faceVertices(mesh, 1) };
  };
  const automatic = faces({});
  assert.deepEqual([automatic.mesh.vertexCount, automatic.mesh.faceCount, automatic.first], [9, 5, [0, 7, 8, 1]]);
  assert.deepEqual(faces({ span: 2 }).first, automatic.first);
  const one = faces({ span: 1 });
  assert.deepEqual([one.mesh.vertexCount, one.mesh.faceCount, one.first], [8, 4, [0, 7, 2, 1]]);
  const three = faces({ span: 3 });
  assert.deepEqual([three.mesh.vertexCount, three.mesh.faceCount, three.first], [8, 4, [0, 7, 6, 1]]);
  const turned = faces({ offset: 1 });
  assert.deepEqual(turned.first, [1, 0, 8, 2]);
  assertHasPoint(turned.mesh, [1, 1, 0]);
  assert.deepEqual(faces({ offset: -1 }).first, [7, 6, 8, 0]);
  assert.deepEqual(faces({ offset: 9 }).first, turned.first);
  assertSolid(turned.mesh);
  assertSolid(one.mesh);
});

test('grid_fill refuses a span outside the loop and an offset that is not a whole number', () => {
  const fill = options => () => run(flatRing(), { op: 'grid_fill', edges: { open: true }, ...options });
  assert.throws(fill({ span: 4 }), /takes a span from 1 to 3, but span is 4/);
  assert.throws(fill({ span: 0 }), /edits\[0\]\.span: got 0; expected a whole number from 1/);
  assert.throws(fill({ span: 1.5 }), /edits\[0\]\.span: got 1.5/);
  assert.throws(fill({ offset: 0.5 }), /edits\[0\]\.offset: got 0.5; expected a whole number from -4096 to 4096/);
  assert.throws(fill({ offset: 5000 }), /edits\[0\]\.offset: got 5000/);
  const mesh = flatRing();
  assert.throws(() => gridFill(mesh, new Uint8Array(mesh.edgeCount).fill(1), { span: 'two' }), /span: got "two"/);
});

test('the new fields are listed for the edits that take them, and other edits still refuse them', () => {
  assert.throws(() => applyMeshEdits(twoRings(), [{ op: 'translate', select: { all: true }, offset: [0, 0, 1], smoothness: 1 }]), /smoothness/);
});
