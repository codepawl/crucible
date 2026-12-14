import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, loadShrinkwrapAux } from '../src/mesh.js';

const { shrinkwrapWithAuxTarget } = await loadShrinkwrapAux();

function buildMesh(positions, faces) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => {
    faceOffsets[index + 1] = faceOffsets[index] + face.length;
  });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()) });
}

// A flat sheet at height z over [minX, maxX] x [minY, maxY], facing +z (counterclockwise seen from above).
function sheet(minX, maxX, minY, maxY, height) {
  return buildMesh([minX, minY, height, maxX, minY, height, maxX, maxY, height, minX, maxY, height], [[0, 1, 2, 3]]);
}

// 4 x 4 vertices at x, y in -1.5, -0.5, 0.5, 1.5 and the given height, joined by 3 x 3 quads so every vertex is selected.
function pointGrid(height) {
  const positions = [];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) positions.push(column - 1.5, row - 1.5, height);
  const faces = [];
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
    const corner = row * 4 + column;
    faces.push([corner, corner + 1, corner + 5, corner + 4]);
  }
  return buildMesh(positions, faces);
}

// Corners are chosen so no grid point lies on a triangle diagonal.
const GROUND = sheet(-2, 2, -2.5, 2, 0);
const UPPER_HALF = sheet(0, 2, -2, 2.5, 0.5);
const LOWER_HALF = sheet(0, 2, -2, 2.5, -0.5);
const DOWN = { mode: 'project', direction: [0, 0, -1] };

function heights(mesh) {
  return Array.from({ length: mesh.vertexCount }, (_, vertex) => mesh.positions[vertex * 3 + 2]);
}

function columnOf(vertex) {
  return vertex % 4;
}

test('the half over the auxiliary sheet lands at 0.5, the rest at 0, and the report counts them', () => {
  const result = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, DOWN);
  const expected = Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) >= 2 ? 0.5 : 0));
  assert.deepEqual(heights(result.mesh), expected);
  assert.deepEqual(result.report, { onTarget: 8, onAuxTarget: 8, missed: 0 });
  assert.equal(result.movedVertices, 16);
  assert.equal(result.missedVertices, 0);
});

test('swapping the target and the auxiliary target gives the same positions and swapped counts', () => {
  const quarter = sheet(1, 2, -2, 2.5, 0.5);
  const first = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, quarter, DOWN);
  const swapped = shrinkwrapWithAuxTarget(pointGrid(1), quarter, GROUND, DOWN);
  assert.deepEqual(Array.from(swapped.mesh.positions), Array.from(first.mesh.positions));
  assert.deepEqual(first.report, { onTarget: 12, onAuxTarget: 4, missed: 0 });
  assert.deepEqual(swapped.report, { onTarget: 4, onAuxTarget: 12, missed: 0 });
});

test('a ray that misses both stays in place and counts as missed; onMiss error refuses it', () => {
  const small = sheet(-1, 1, -1, 1, 0);
  const smallAux = sheet(0, 1, -1, 1, 0.5);
  const result = shrinkwrapWithAuxTarget(pointGrid(1), small, smallAux, { ...DOWN, onMiss: 'keep' });
  const expected = Array.from({ length: 16 }, (_, vertex) => {
    const x = columnOf(vertex) - 1.5;
    const y = Math.floor(vertex / 4) - 1.5;
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return 1;
    return x > 0 ? 0.5 : 0;
  });
  assert.deepEqual(heights(result.mesh), expected);
  assert.deepEqual(result.report, { onTarget: 2, onAuxTarget: 2, missed: 12 });
  assert.equal(result.missedVertices, 12);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), small, smallAux, DOWN), /onMiss: got "error"; expected "keep"[\s\S]*neither the target nor the auxiliary target/);
});

test('maxDistance ignores a far auxiliary hit, and without it the far hit is taken', () => {
  const leftGround = sheet(-2, 0, -2.5, 2, 0);
  const farBelow = sheet(-2, 2, -2.5, 2, -5);
  const limited = shrinkwrapWithAuxTarget(pointGrid(1), leftGround, farBelow, { ...DOWN, maxDistance: 2, onMiss: 'keep' });
  assert.deepEqual(heights(limited.mesh), Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) < 2 ? 0 : 1)));
  assert.deepEqual(limited.report, { onTarget: 8, onAuxTarget: 0, missed: 8 });
  const unlimited = shrinkwrapWithAuxTarget(pointGrid(1), leftGround, farBelow, DOWN);
  assert.deepEqual(heights(unlimited.mesh), Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) < 2 ? 0 : -5)));
  assert.deepEqual(unlimited.report, { onTarget: 8, onAuxTarget: 8, missed: 0 });
});

test('offset stands off along the surface normal on the side the vertex came from, for both targets', () => {
  const result = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, { ...DOWN, offset: 0.25 });
  const expected = Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) >= 2 ? 0.75 : 0.25));
  assert.deepEqual(heights(result.mesh), expected);
  const fromBelow = shrinkwrapWithAuxTarget(pointGrid(-1), GROUND, LOWER_HALF, { mode: 'project', direction: [0, 0, 1], offset: 0.25 });
  assert.deepEqual(heights(fromBelow.mesh), Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) >= 2 ? -0.75 : -0.25)));
  assert.deepEqual(fromBelow.report, { onTarget: 8, onAuxTarget: 8, missed: 0 });
});

test('with positive and negative on, the nearer hit of either direction wins across both targets', () => {
  const between = pointGrid(0.3);
  const both = shrinkwrapWithAuxTarget(between, GROUND, UPPER_HALF, { mode: 'project', axis: 'z', negative: true });
  assert.deepEqual(heights(both.mesh), Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) >= 2 ? 0.5 : 0)));
  assert.deepEqual(both.report, { onTarget: 8, onAuxTarget: 8, missed: 0 });
  const downOnly = shrinkwrapWithAuxTarget(between, GROUND, UPPER_HALF, { mode: 'project', axis: 'z', positive: false, negative: true });
  assert.deepEqual(heights(downOnly.mesh), new Array(16).fill(0));
  assert.deepEqual(downOnly.report, { onTarget: 16, onAuxTarget: 0, missed: 0 });
  const upOnly = shrinkwrapWithAuxTarget(between, GROUND, UPPER_HALF, { mode: 'project', axis: 'z', onMiss: 'keep' });
  assert.deepEqual(heights(upOnly.mesh), Array.from({ length: 16 }, (_, vertex) => (columnOf(vertex) >= 2 ? 0.5 : 0.3)).map(Math.fround));
  assert.deepEqual(upOnly.report, { onTarget: 0, onAuxTarget: 8, missed: 8 });
});

test('cull skips a refused face of one target and finds the next surface behind it, on either target', () => {
  const facingDown = buildMesh([-2, -2.5, 0.5, -2, 2, 0.5, 2, 2, 0.5, 2, -2.5, 0.5], [[0, 1, 2, 3]]);
  const culled = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, facingDown, { ...DOWN, cull: 'back' });
  assert.deepEqual(heights(culled.mesh), new Array(16).fill(0));
  assert.deepEqual(culled.report, { onTarget: 16, onAuxTarget: 0, missed: 0 });
  const kept = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, facingDown, DOWN);
  assert.deepEqual(heights(kept.mesh), new Array(16).fill(0.5));
  assert.deepEqual(kept.report, { onTarget: 0, onAuxTarget: 16, missed: 0 });
});

test('a tie between the two targets goes to the target', () => {
  const same = shrinkwrapWithAuxTarget(pointGrid(1), GROUND, sheet(-2, 2, -2.5, 2, 0), DOWN);
  assert.deepEqual(same.report, { onTarget: 16, onAuxTarget: 0, missed: 0 });
});

test('a vertex group that the mesh does not have is refused', () => {
  const grid = pointGrid(1);
  assert.throws(() => shrinkwrapWithAuxTarget(grid, GROUND, UPPER_HALF, { ...DOWN, group: 'missing' }), /missing/);
});

test('inputs are not mutated and the same input gives the same bytes', () => {
  const grid = pointGrid(1);
  const before = createHash('sha256').update(grid.positions).digest('hex');
  const targetBefore = createHash('sha256').update(GROUND.positions).digest('hex');
  const auxBefore = createHash('sha256').update(UPPER_HALF.positions).digest('hex');
  const first = shrinkwrapWithAuxTarget(grid, GROUND, UPPER_HALF, DOWN);
  const second = shrinkwrapWithAuxTarget(grid, GROUND, UPPER_HALF, DOWN);
  assert.equal(createHash('sha256').update(grid.positions).digest('hex'), before);
  assert.equal(createHash('sha256').update(GROUND.positions).digest('hex'), targetBefore);
  assert.equal(createHash('sha256').update(UPPER_HALF.positions).digest('hex'), auxBefore);
  assert.notEqual(first.mesh, grid);
  assert.deepEqual(Array.from(second.mesh.positions), Array.from(first.mesh.positions));
  assert.deepEqual(second.report, first.report);
});

test('the auxiliary target is refused outside project mode, naming what to pass', () => {
  for (const mode of [undefined, 'nearest', 'nearest_vertex', 'target_normal_project']) {
    assert.throws(
      () => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, { mode }),
      /only applies to project mode[\s\S]*pass mode: "project"/,
      `mode ${mode}`,
    );
  }
});

test('bad arguments are refused with what to pass', () => {
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, null, DOWN), /auxTarget: got null; expected a MeshData with at least one face/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, { vertexCount: 3, faceCount: 0, positions: new Float32Array(9) }, DOWN), /auxTarget: .*at least one face/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), { positions: [] }, UPPER_HALF, DOWN), /target: .*MeshData/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, { ...DOWN, auxTarget: UPPER_HALF }), /auxTarget: .*as arguments/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, { ...DOWN, translation: [0, 0, 1] }), /translation: .*transformMesh/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, { mode: 'project' }), /direction/);
  assert.throws(() => shrinkwrapWithAuxTarget(pointGrid(1), GROUND, UPPER_HALF, null), /options: .*an object/);
});

test('without an auxiliary target the shrinkwrap edit is unchanged, pinned by a digest', () => {
  const result = applyMeshEdits(pointGrid(1), [{ op: 'shrinkwrap', target: { type: 'box' }, ...DOWN, offset: 0.25 }], { resolveCutter: () => GROUND });
  const digest = createHash('sha256').update(Buffer.from(result.mesh.positions.buffer, result.mesh.positions.byteOffset, result.mesh.positions.byteLength)).digest('hex');
  assert.equal(digest, '116fbeb690e72d7e25bbdbf94ac83cae536df26402855a761540a13ce6a2a287');
  assert.deepEqual(heights(result.mesh), new Array(16).fill(0.25));
});

test('the recipe edit still refuses auxTarget: it is a library call', () => {
  assert.throws(
    () => applyMeshEdits(pointGrid(1), [{ op: 'shrinkwrap', target: { type: 'box' }, ...DOWN, auxTarget: { type: 'box' } }], { resolveCutter: () => GROUND }),
    /auxTarget/,
  );
});

function oneVertexMesh(height) {
  return buildMesh([0.1, 0.2, height, 0.6, 0.2, height, 0.1, 0.7, height], [[0, 1, 2]]);
}

test('a tied auxiliary hit that the cull allows is used when the target hit at the same distance is culled', () => {
  const facingDown = buildMesh([-2, -2, 0, -2, 2, 0, 2, 2, 0, 2, -2, 0], [[0, 1, 2, 3]]);
  const result = shrinkwrapWithAuxTarget(oneVertexMesh(1), facingDown, GROUND, { ...DOWN, cull: 'back' });
  assert.deepEqual(result.report, { onTarget: 0, onAuxTarget: 3, missed: 0 });
  assert.deepEqual(heights(result.mesh), [0, 0, 0]);
});

test('across the two ray directions the target wins a tie against the auxiliary target', () => {
  const result = shrinkwrapWithAuxTarget(oneVertexMesh(1), GROUND, sheet(-2, 2, -2.5, 2, 2), { mode: 'project', axis: 'z', negative: true });
  assert.deepEqual(result.report, { onTarget: 3, onAuxTarget: 0, missed: 0 });
  assert.deepEqual(heights(result.mesh), [0, 0, 0]);
});

test('a query that leaves no tests for the auxiliary target is refused, not answered from the target alone', () => {
  const count = 80000;
  const stack = (height, triangles) => {
    const positions = [];
    const faces = [];
    for (let triangle = 0; triangle < triangles; triangle++) {
      positions.push(-2, -2, height, 2, -2, height, 0, 2, height);
      faces.push([triangle * 3, triangle * 3 + 1, triangle * 3 + 2]);
    }
    return buildMesh(positions, faces);
  };
  // 167 vertices in 54 triangles and one pentagon, all inside the stacked triangles: the last one finds exactly the tests that are left.
  const sourcePositions = Array.from({ length: 167 }, (_, vertex) => [vertex * 1e-3 - 0.08, 0, 1]).flat();
  const sourceFaces = Array.from({ length: 54 }, (_, triangle) => [triangle * 3, triangle * 3 + 1, triangle * 3 + 2]);
  sourceFaces.push([162, 163, 164, 165, 166]);
  const source = buildMesh(sourcePositions, sourceFaces);
  assert.throws(() => shrinkwrapWithAuxTarget(source, stack(0, count), stack(0.5, count / 2), DOWN), /fewer faces or simpler targets/);
});
