import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { editMesh, validateTopology, meshFromGeometry, applyMeshEdits, tagCounts, cornerNormals } from '../src/mesh.js';
import { normalizeMeshEdits } from '../src/mesh-recipe.js';
import { vertexNormals } from '../src/mesh-normals.js';

const cube = () => meshFromGeometry(box(0, 1));
const subdividedCube = () => applyMeshEdits(cube(), [{ op: 'subdivide', levels: 1, mode: 'simple' }]).mesh;

function run(mesh, edits) {
  const outcome = applyMeshEdits(mesh, edits);
  validateTopology(editMesh(outcome.mesh));
  return outcome;
}

function point(mesh, vertex) {
  return [0, 1, 2].map(axis => mesh.positions[vertex * 3 + axis]);
}

function sameBytes(first, second) {
  assert.deepEqual(Buffer.from(first.positions.buffer), Buffer.from(second.positions.buffer));
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} is not ${expected}`);

test('to_sphere pulls selected vertices onto a sphere of the mean radius and leaves the rest', () => {
  const mesh = subdividedCube();
  const selection = { inside: { min: [-0.6, -0.6, -0.6], max: [0.6, 0.6, 0.01] } };
  const { mesh: result, results } = run(mesh, [{ op: 'to_sphere', verts: selection }]);
  assert.ok(results[0].movedVertices > 0);
  const selected = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const moved = point(mesh, vertex).some((value, axis) => Math.abs(value - result.positions[vertex * 3 + axis]) > 1e-9);
    if (point(mesh, vertex)[2] > 0.01) assert.equal(moved, false, 'vertices outside the rule stay');
    else selected.push(vertex);
  }
  assert.equal(selected.length, results[0].movedVertices);
  const centre = [0, 1, 2].map(axis => selected.reduce((sum, vertex) => sum + mesh.positions[vertex * 3 + axis], 0) / selected.length);
  const radii = selected.map(vertex => Math.hypot(...point(result, vertex).map((value, axis) => value - centre[axis])));
  near(Math.max(...radii), Math.min(...radii));
});

test('to_sphere on the whole box gives one radius and a half factor lands between', () => {
  const mesh = subdividedCube();
  const full = run(mesh, [{ op: 'to_sphere', verts: { all: true } }]).mesh;
  const radii = Array.from({ length: full.vertexCount }, (_, vertex) => Math.hypot(...point(full, vertex)));
  near(Math.max(...radii), Math.min(...radii));
  const half = run(mesh, [{ op: 'to_sphere', verts: { all: true }, factor: 0.5 }]).mesh;
  const corner = mesh.vertexCount - 1;
  const before = Math.hypot(...point(mesh, corner));
  const middle = Math.hypot(...point(half, corner));
  const after = Math.hypot(...point(full, corner));
  assert.ok(Math.abs(middle - (before + after) / 2) < 1e-4);
  sameBytes(full, run(mesh, [{ op: 'to_sphere', verts: { all: true } }]).mesh);
});

test('shear leans selected vertices along an axis about the selection centre', () => {
  const { mesh, results } = run(cube(), [{ op: 'shear', verts: { all: true }, axis: 'x', along: 'y', factor: 0.5 }]);
  assert.equal(results[0].shearedVertices, 8);
  for (let vertex = 0; vertex < 8; vertex++) {
    const [x, y, z] = point(cube(), vertex);
    assert.deepEqual(point(mesh, vertex), [x + 0.5 * y, y, z]);
  }
});

test('shear about a pivot scales the lean by the distance from that point and a negative factor flips it', () => {
  const pivot = [0, 0.5, 0];
  const { mesh } = run(cube(), [{ op: 'shear', verts: { all: true }, axis: 'x', along: 'y', factor: 2, pivot }]);
  const flipped = run(cube(), [{ op: 'shear', verts: { all: true }, axis: 'x', along: 'y', factor: -2, pivot }]).mesh;
  for (let vertex = 0; vertex < 8; vertex++) {
    const [x, y, z] = point(cube(), vertex);
    assert.deepEqual(point(mesh, vertex), [x + 2 * (y - 0.5), y, z]);
    assert.deepEqual(point(flipped, vertex), [x - 2 * (y - 0.5), y, z]);
  }
  assert.throws(() => normalizeMeshEdits([{ op: 'shear', verts: { all: true }, axis: 'x', along: 'y', factor: 1, pivot: [0, 1] }]), /edits\[0\]\.pivot/);
});

test('shear only moves the selected vertices', () => {
  const { mesh } = run(cube(), [{ op: 'shear', verts: { vertices: [0, 1] }, axis: 'z', along: 'y', factor: 1 }]);
  const original = cube();
  for (let vertex = 2; vertex < 8; vertex++) assert.deepEqual(point(mesh, vertex), point(original, vertex));
  assert.notDeepEqual(point(mesh, 0), point(original, 0));
});

test('shrink_fatten moves along normals and even keeps each face plane a distance apart', () => {
  const plain = run(cube(), [{ op: 'shrink_fatten', verts: { all: true }, distance: 0.1 }]).mesh;
  const side = 0.1 / Math.sqrt(3);
  near(point(plain, 0)[0], -0.5 - side);
  const even = run(cube(), [{ op: 'shrink_fatten', verts: { all: true }, distance: 0.1, even: true }]).mesh;
  for (const value of point(even, 0)) near(value, -0.6);
  const shrunk = run(cube(), [{ op: 'shrink_fatten', verts: { all: true }, distance: -0.1, even: true }]).mesh;
  for (const value of point(shrunk, 0)) near(value, -0.4);
});

test('shrink_fatten leaves unselected vertices alone', () => {
  const { mesh, results } = run(cube(), [{ op: 'shrink_fatten', verts: { vertices: [0] }, distance: 0.2 }]);
  assert.equal(results[0].movedVertices, 1);
  assert.deepEqual(point(mesh, 1), point(cube(), 1));
});

test('randomize is deterministic for a seed, differs between seeds and stays within amount', () => {
  const mesh = subdividedCube();
  const edit = { op: 'randomize', verts: { all: true }, amount: 0.05, seed: 7 };
  const first = run(mesh, [edit]).mesh;
  sameBytes(first, run(mesh, [edit]).mesh);
  assert.notDeepEqual(Buffer.from(first.positions.buffer), Buffer.from(run(mesh, [{ ...edit, seed: 8 }]).mesh.positions.buffer));
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(first.positions[vertex * 3 + axis] - mesh.positions[vertex * 3 + axis]) <= 0.05 + 1e-6);
  }
  const zero = run(mesh, [{ op: 'randomize', verts: { all: true }, amount: 0 }]).mesh;
  sameBytes(zero, mesh);
});

test('randomize with alongNormals moves each selected vertex along its normal and leaves the rest', () => {
  const mesh = subdividedCube();
  const normals = vertexNormals(mesh);
  const edit = { op: 'randomize', verts: { vertices: [0, 1, 2, 3, 4] }, amount: 0.05, seed: 3, alongNormals: true };
  const { mesh: result } = run(mesh, [edit]);
  let movedAny = false;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const delta = point(result, vertex).map((value, axis) => value - mesh.positions[vertex * 3 + axis]);
    if (vertex > 4) {
      assert.deepEqual(delta, [0, 0, 0]);
      continue;
    }
    const along = delta.reduce((sum, value, axis) => sum + value * normals[vertex * 3 + axis], 0);
    assert.ok(Math.abs(along) <= 0.05 + 1e-6);
    delta.forEach((value, axis) => near(value, along * normals[vertex * 3 + axis]));
    movedAny ||= Math.abs(along) > 1e-4;
  }
  assert.ok(movedAny);
  sameBytes(result, run(mesh, [edit]).mesh);
  assert.notDeepEqual(Buffer.from(result.positions.buffer), Buffer.from(run(mesh, [{ ...edit, seed: 4 }]).mesh.positions.buffer));
  const free = run(mesh, [{ ...edit, alongNormals: false }]).mesh;
  assert.notDeepEqual(Buffer.from(result.positions.buffer), Buffer.from(free.positions.buffer));
  assert.throws(() => normalizeMeshEdits([{ ...edit, alongNormals: 'yes' }]), /edits\[0\]\.alongNormals/);
});

test('randomize moves vertices that share a position by the same offset', () => {
  const split = run(cube(), [{ op: 'split_edges', edges: { all: true } }]).mesh;
  const { mesh } = run(split, [{ op: 'randomize', verts: { all: true }, amount: 0.1, seed: 1 }]);
  const offsets = new Map();
  for (let vertex = 0; vertex < split.vertexCount; vertex++) {
    const key = point(split, vertex).join(',');
    const offset = point(mesh, vertex).map((value, axis) => +(value - split.positions[vertex * 3 + axis]).toFixed(6)).join(',');
    if (offsets.has(key)) assert.equal(offsets.get(key), offset);
    offsets.set(key, offset);
  }
  assert.equal(offsets.size, 8);
  assert.ok(split.vertexCount > 8);
});

test('shade_flat and shade_smooth write the edge marks corner normals read, for the selected faces only', () => {
  assert.equal(cornerNormals(cube()).groupCount, 24, 'a box starts flat shaded');
  const top = run(cube(), [{ op: 'shade_smooth', select: { tag: 'top' } }]);
  assert.equal(top.results[0].shadedFaces, 1);
  assert.equal(cornerNormals(top.mesh).groupCount, 16);
  assert.equal(top.mesh.attributes.edge.sharp.data.filter(mark => mark === 0).length, 4);
  const smooth = run(cube(), [{ op: 'shade_smooth' }]).mesh;
  assert.equal(cornerNormals(smooth).groupCount, 8);
  const flat = run(smooth, [{ op: 'shade_flat' }]).mesh;
  assert.equal(cornerNormals(flat).groupCount, 24);
  const half = run(smooth, [{ op: 'shade_flat', select: { tag: 'top' } }]).mesh;
  assert.ok(cornerNormals(half).groupCount > 8 && cornerNormals(half).groupCount < 24);
  sameBytes(flat, cube());
});

test('duplicate_elements copies the selected faces in place and offsets them', () => {
  const { mesh, results } = run(cube(), [{ op: 'duplicate_elements', select: { tag: 'top' }, offset: [0, 2, 0], name: 'lid' }]);
  assert.deepEqual([results[0].duplicatedFaces, results[0].addedVertices], [1, 4]);
  assert.deepEqual([mesh.vertexCount, mesh.faceCount], [12, 7]);
  assert.equal(tagCounts(mesh)['lid.copy'], 1);
  assert.equal(tagCounts(mesh).top, 2, 'the copy keeps the face tags');
  const highest = Math.max(...Array.from({ length: mesh.vertexCount }, (_, vertex) => point(mesh, vertex)[1]));
  near(highest, 2.5);
  const inPlace = run(cube(), [{ op: 'duplicate_elements', select: { all: true } }]).mesh;
  assert.deepEqual([inPlace.vertexCount, inPlace.faceCount], [16, 12]);
});

test('repair merges, fills holes and recalculates in one fixed order and reports each step', () => {
  const damaged = run(cube(), [
    { op: 'split_edges', edges: { all: true } },
    { op: 'delete', select: { tag: 'top' } },
    { op: 'flip_normals', select: { tag: 'bottom' } },
  ]).mesh;
  const { mesh, results } = run(damaged, [{ op: 'repair' }]);
  assert.ok(results[0].mergedVertices > 0);
  assert.equal(results[0].filledHoles, 1);
  assert.ok(results[0].flippedFaces >= 1);
  assert.equal(mesh.vertexCount, 8);
  assert.equal(mesh.faceCount, 6);
  sameBytes(mesh, run(damaged, [{ op: 'repair' }]).mesh);
  const clean = run(cube(), [{ op: 'repair' }]).results[0];
  assert.deepEqual([clean.mergedVertices, clean.removedLooseVertices, clean.filledHoles, clean.flippedFaces], [0, 0, 0, 0]);
});

test('the new edits name what to pass when a field is wrong', () => {
  assert.throws(() => normalizeMeshEdits([{ op: 'to_sphere' }]), /edits\[0\]\.verts/);
  assert.throws(() => normalizeMeshEdits([{ op: 'to_sphere', verts: { all: true }, factor: 2 }]), /edits\[0\]\.factor/);
  assert.throws(() => normalizeMeshEdits([{ op: 'shear', verts: { all: true }, axis: 'x', along: 'x', factor: 1 }]), /edits\[0\]\.along/);
  assert.throws(() => normalizeMeshEdits([{ op: 'shear', verts: { all: true }, axis: 'w', along: 'x', factor: 1 }]), /edits\[0\]\.axis/);
  assert.throws(() => normalizeMeshEdits([{ op: 'shrink_fatten', verts: { all: true } }]), /edits\[0\]\.distance/);
  assert.throws(() => normalizeMeshEdits([{ op: 'randomize', verts: { all: true }, amount: -1 }]), /edits\[0\]\.amount/);
  assert.throws(() => normalizeMeshEdits([{ op: 'randomize', verts: { all: true }, amount: 1, seed: 1.5 }]), /edits\[0\]\.seed/);
  assert.throws(() => normalizeMeshEdits([{ op: 'duplicate_elements', offset: [1, 2] }]), /edits\[0\]\.offset/);
  assert.throws(() => normalizeMeshEdits([{ op: 'repair', distance: 1 }]), /edits\[0\]\.distance/);
  assert.throws(() => run(cube(), [{ op: 'shade_flat', select: { tag: 'nope' } }]), /Unknown tag nope/);
  assert.throws(() => run(cube(), [{ op: 'to_sphere', verts: { vertices: [0] } }]), /one point/);
});

test('repair on a mesh with nothing to fix returns it untouched, vertex order included', () => {
  const mesh = subdividedCube();
  const { mesh: repaired, results } = run(mesh, [{ op: 'repair' }]);
  const counts = results[0];
  assert.deepEqual([counts.mergedVertices, counts.removedFaces, counts.removedLooseVertices, counts.filledHoles, counts.flippedFaces], [0, 0, 0, 0, 0]);
  sameBytes(repaired, mesh);
  assert.deepEqual(Array.from(repaired.cornerVertices), Array.from(mesh.cornerVertices));
});
