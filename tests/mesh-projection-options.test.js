import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, normalizeMeshEdits } from '../src/mesh.js';

function buildMesh(positions, faces) {
  const faceOffsets = new Uint32Array(faces.length + 1);
  faces.forEach((face, index) => {
    faceOffsets[index + 1] = faceOffsets[index] + face.length;
  });
  return createMeshData({ positions: new Float32Array(positions), faceOffsets, cornerVertices: new Uint32Array(faces.flat()) });
}

// One square, side 1, at height z, facing +z (counterclockwise seen from above).
function square(height, half = 0.5) {
  return buildMesh([-half, -half, height, half, -half, height, half, half, height, -half, half, height], [[0, 1, 2, 3]]);
}

// Two stacked squares: a plane at z = 0 facing +z and a plane at z = -1 facing -z.
function stackedPlanes() {
  const top = [-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0];
  const bottom = [-2, -2, -1, 2, -2, -1, 2, 2, -1, -2, 2, -1];
  return buildMesh([...top, ...bottom], [[0, 1, 2, 3], [4, 7, 6, 5]]);
}

const PLANE = square(0, 2);
const resolveCutter = () => PLANE;
const TARGET = { type: 'box' };

function wrap(mesh, change, resolver = resolveCutter) {
  return applyMeshEdits(mesh, [{ op: 'shrinkwrap', target: TARGET, mode: 'project', ...change }], { resolveCutter: resolver }).mesh;
}

function heights(mesh) {
  return Array.from({ length: mesh.vertexCount }, (_, vertex) => mesh.positions[vertex * 3 + 2]);
}

test('project along -z puts a point above a plane exactly on it', () => {
  const above = square(1);
  assert.deepEqual(heights(wrap(above, { direction: [0, 0, -1] })), [0, 0, 0, 0]);
  assert.deepEqual(heights(wrap(above, { axis: 'z', positive: false, negative: true })), [0, 0, 0, 0]);
});

test('positive only does not reach a plane that lies in the negative direction', () => {
  const above = square(1);
  assert.deepEqual(heights(wrap(above, { axis: 'z', onMiss: 'keep' })), [1, 1, 1, 1]);
  assert.throws(() => wrap(above, { axis: 'z' }), /onMiss: got "error"; expected "keep"/);
  assert.deepEqual(heights(wrap(above, { axis: 'z', positive: true, negative: false, onMiss: 'keep' })), [1, 1, 1, 1]);
});

test('with both switches on the nearest hit of either direction wins', () => {
  assert.deepEqual(heights(wrap(square(1), { axis: 'z', negative: true })), [0, 0, 0, 0]);
  assert.deepEqual(heights(wrap(square(-3), { axis: 'z', negative: true })), [0, 0, 0, 0]);
  assert.deepEqual(heights(wrap(square(-3), { axis: 'z', negative: true, positive: false, onMiss: 'keep' })), [-3, -3, -3, -3]);
});

test('axis x and y project along their own axis and leave the other coordinates', () => {
  const wall = buildMesh([2, -2, -2, 2, 2, -2, 2, 2, 2, 2, -2, 2], [[0, 1, 2, 3]]);
  const moved = wrap(square(0.25), { axis: 'x' }, () => wall);
  assert.deepEqual(Array.from(moved.positions), [2, -0.5, 0.25, 2, -0.5, 0.25, 2, 0.5, 0.25, 2, 0.5, 0.25]);
});

test('axis normal projects along the vertex normal of the mesh being wrapped', () => {
  const above = square(1);
  assert.deepEqual(heights(wrap(above, { axis: 'normal', onMiss: 'keep' })), [1, 1, 1, 1]);
  assert.deepEqual(heights(wrap(above, { axis: 'normal', positive: false, negative: true })), [0, 0, 0, 0]);
  assert.deepEqual(heights(wrap(square(-1), { axis: 'normal' })), [0, 0, 0, 0]);
});

test('cull back refuses a hit on the back of the target where none accepts it', () => {
  const below = square(-1);
  assert.deepEqual(heights(wrap(below, { axis: 'z', cull: 'none' })), [0, 0, 0, 0]);
  assert.deepEqual(heights(wrap(below, { axis: 'z', cull: 'back', onMiss: 'keep' })), [-1, -1, -1, -1]);
  assert.throws(() => wrap(below, { axis: 'z', cull: 'back' }), /no surface|onMiss/);
});

test('cull front refuses the front of the target and lets a ray pass through to the next surface', () => {
  const above = square(1);
  assert.deepEqual(heights(wrap(above, { axis: 'z', negative: true, positive: false, cull: 'front', onMiss: 'keep' }, () => PLANE)), [1, 1, 1, 1]);
  const stacked = wrap(above, { axis: 'z', negative: true, positive: false, cull: 'front' }, stackedPlanes);
  assert.deepEqual(heights(stacked), [-1, -1, -1, -1]);
  const nearestFirst = wrap(above, { axis: 'z', negative: true, positive: false, cull: 'back' }, stackedPlanes);
  assert.deepEqual(heights(nearestFirst), [0, 0, 0, 0]);
});

test('a culled face at the end of maxDistance is a miss, not an error', () => {
  const above = square(1);
  for (const maxDistance of [1, 1.0000099]) {
    const kept = wrap(above, { axis: 'z', negative: true, positive: false, cull: 'front', maxDistance, onMiss: 'keep' }, stackedPlanes);
    assert.deepEqual(heights(kept), [1, 1, 1, 1]);
  }
  const reached = wrap(above, { axis: 'z', negative: true, positive: false, cull: 'front', maxDistance: 2.5 }, stackedPlanes);
  assert.deepEqual(heights(reached), [-1, -1, -1, -1]);
});

test('offset stands off on the side the ray came from when projecting along an axis', () => {
  assert.deepEqual(heights(wrap(square(1), { axis: 'z', negative: true, positive: false, offset: 0.25 })), [0.25, 0.25, 0.25, 0.25]);
  assert.deepEqual(heights(wrap(square(-1), { axis: 'z', offset: 0.25 })), [-0.25, -0.25, -0.25, -0.25]);
});

test('a vertex group of weight 0.5 moves a shrinkwrapped vertex exactly half way', () => {
  const edits = [
    { op: 'vertex_group', name: 'half', weight: 0.5 },
    { op: 'shrinkwrap', target: TARGET, mode: 'project', axis: 'z', negative: true, positive: false, group: 'half' },
  ];
  assert.deepEqual(heights(applyMeshEdits(square(1), edits, { resolveCutter }).mesh), [0.5, 0.5, 0.5, 0.5]);
});

test('displace along x by 0.2 moves x by exactly 0.2 and leaves y and z', () => {
  const base = square(0.3);
  const moved = applyMeshEdits(base, [{ op: 'displace', field: 1, midlevel: 0, strength: 0.2, direction: 'x' }]).mesh;
  for (let vertex = 0; vertex < 4; vertex++) {
    assert.equal(moved.positions[vertex * 3], Math.fround(base.positions[vertex * 3] + 0.2));
    assert.equal(moved.positions[vertex * 3 + 1], base.positions[vertex * 3 + 1]);
    assert.equal(moved.positions[vertex * 3 + 2], base.positions[vertex * 3 + 2]);
  }
});

test('displace along a vector moves along its unit direction whatever its length', () => {
  const base = square(0);
  const moved = applyMeshEdits(base, [{ op: 'displace', field: 1, midlevel: 0, strength: 0.5, direction: [0, 0, 4] }]).mesh;
  assert.deepEqual(heights(moved), [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(Array.from(moved.positions).filter((_, index) => index % 3 !== 2), Array.from(base.positions).filter((_, index) => index % 3 !== 2));
  const diagonal = applyMeshEdits(base, [{ op: 'displace', field: 1, midlevel: 0, strength: 1, direction: [3, 4, 0] }]).mesh;
  assert.equal(diagonal.positions[0], Math.fround(base.positions[0] + 0.6));
  assert.equal(diagonal.positions[1], Math.fround(base.positions[1] + 0.8));
  const flipped = applyMeshEdits(base, [{ op: 'displace', field: 1, midlevel: 0, strength: 0.5, direction: [0, 0, -1] }]).mesh;
  assert.deepEqual(heights(flipped), [-0.5, -0.5, -0.5, -0.5]);
});

test('displace group weight 0 leaves a vertex in place and 0.5 moves it half way', () => {
  const run = weight => applyMeshEdits(square(0), [
    { op: 'vertex_group', name: 'mask', weight },
    { op: 'displace', field: 1, midlevel: 0, strength: 0.2, direction: [1, 0, 0], group: 'mask' },
  ]).mesh;
  const base = square(0);
  assert.deepEqual(Array.from(run(0).positions), Array.from(base.positions));
  assert.equal(run(0.5).positions[0], Math.fround(base.positions[0] + 0.1));
});

test('bad projection fields name the value and what to pass', () => {
  const edit = change => () => normalizeMeshEdits([{ op: 'shrinkwrap', target: TARGET, mode: 'project', ...change }]);
  assert.throws(edit({ axis: 'w' }), /edits\[0\]\.axis: got "w"; expected one of x, y, z, normal/);
  assert.throws(edit({ axis: 'z', direction: [0, 0, 1] }), /edits\[0\]\.direction: .*left out when axis is given/);
  assert.throws(edit({ axis: 'z', positive: false }), /edits\[0\]\.positive: got false; expected positive true or negative true/);
  assert.throws(edit({ axis: 'z', positive: 'yes' }), /edits\[0\]\.positive: got "yes"; expected true or false/);
  assert.throws(edit({ axis: 'z', negative: 1 }), /edits\[0\]\.negative: got 1; expected true or false/);
  assert.throws(edit({ axis: 'z', cull: 'both' }), /edits\[0\]\.cull: got "both"; expected one of none, front, back/);
  assert.throws(edit({}), /edits\[0\]\.direction/);
  for (const change of [{ axis: 'z' }, { positive: true }, { negative: true }, { cull: 'back' }]) {
    assert.throws(() => normalizeMeshEdits([{ op: 'shrinkwrap', target: TARGET, ...change }]), /left out unless mode is "project"/, JSON.stringify(change));
  }
});

test('bad displace directions name the value and what to pass', () => {
  const edit = direction => () => normalizeMeshEdits([{ op: 'displace', field: 1, direction }]);
  assert.throws(edit('w'), /edits\[0\]\.direction: got "w"; expected one of normal, x, y, z, or a vector such as \[1, 0, 0\]/);
  assert.throws(edit([0, 0, 0]), /edits\[0\]\.direction: got \[0,0,0\]; expected a nonzero vector/);
  assert.throws(edit([1, 0]), /edits\[0\]\.direction: .*an array of three numbers/);
  assert.throws(edit([1, Number.NaN, 0]), /edits\[0\]\.direction/);
});

// Digests recorded from the code before projection options and vector directions existed.
function digest(mesh) {
  return createHash('sha256').update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).digest('hex').slice(0, 16);
}

function sheet(cells, half, height) {
  const positions = [];
  for (let row = 0; row <= cells; row++) {
    for (let column = 0; column <= cells; column++) positions.push(-half + 2 * half * column / cells, -half + 2 * half * row / cells, height);
  }
  const faces = [];
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const corner = row * (cells + 1) + column;
      faces.push([corner, corner + 1, corner + cells + 2, corner + cells + 1]);
    }
  }
  return buildMesh(positions, faces);
}

function unitSphere(columns = 32, rows = 16) {
  const positions = [0, 0, 1];
  for (let row = 1; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const polar = Math.PI * row / rows;
      const azimuth = 2 * Math.PI * column / columns;
      positions.push(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar));
    }
  }
  positions.push(0, 0, -1);
  const ring = (row, column) => 1 + (row - 1) * columns + (column % columns);
  const bottom = positions.length / 3 - 1;
  const faces = [];
  for (let column = 0; column < columns; column++) faces.push([0, ring(1, column), ring(1, column + 1)]);
  for (let row = 1; row < rows - 1; row++) {
    for (let column = 0; column < columns; column++) faces.push([ring(row, column), ring(row + 1, column), ring(row + 1, column + 1), ring(row, column + 1)]);
  }
  for (let column = 0; column < columns; column++) faces.push([bottom, ring(rows - 1, column + 1), ring(rows - 1, column)]);
  return buildMesh(positions, faces);
}

test('recipes that use none of the new options keep their exact bytes', () => {
  const sphereTarget = () => unitSphere();
  const run = (mesh, edits) => applyMeshEdits(mesh, edits, { resolveCutter: sphereTarget }).mesh;
  const target = { type: 'sphere' };
  const cases = {
    nearest: [run(sheet(8, 0.5, 1.5), [{ op: 'shrinkwrap', target, offset: 0.01 }]), 'e05331cb945d1595'],
    project: [run(sheet(8, 0.5, 1.5), [{ op: 'shrinkwrap', target, mode: 'project', direction: [0, 0, -1], offset: 0.02 }]), '03a39128541f6c9b'],
    projectDiagonal: [run(sheet(8, 0.5, 1.5), [{ op: 'shrinkwrap', target, mode: 'project', direction: [0.3, 0.2, -1], wrapMode: 'outside', onMiss: 'keep' }]), '8e9ffc3e2e4b702c'],
    nearestVertex: [run(sheet(8, 0.5, 1.5), [{ op: 'shrinkwrap', target, mode: 'nearest_vertex' }]), '3340540bf0b17480'],
    targetNormal: [run(sheet(8, 0.5, 1.5), [{ op: 'shrinkwrap', target, mode: 'target_normal_project' }]), '7145980192f2527a'],
    displaceNormal: [run(unitSphere(), [{ op: 'displace', field: { attr: 'position', component: 'x' }, strength: 0.1 }]), '1b8b589dc10f73ad'],
    displaceAxis: [run(sheet(6, 0.5, 0), [{ op: 'displace', field: { attr: 'position', component: 'y' }, strength: 0.3, direction: 'x' }]), '8d09107aa0829ff8'],
  };
  for (const [name, [mesh, expected]] of Object.entries(cases)) assert.equal(digest(mesh), expected, name);
});
