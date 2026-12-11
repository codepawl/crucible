import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData, applyMeshEdits, normalizeMeshEdits } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';

const SIZE = 11;
const SPACING = 0.2;

// An open square sheet in the z = 0 plane from (-1, -1) to (1, 1), with a raised bump in the middle.
function sheetMesh({ bump = true } = {}) {
  const positions = [];
  for (let row = 0; row < SIZE; row++) {
    for (let column = 0; column < SIZE; column++) {
      const x = (column - 5) * SPACING;
      const y = (row - 5) * SPACING;
      positions.push(x, y, bump ? 0.2 * Math.exp(-(x * x + y * y) * 4) : 0);
    }
  }
  const faceOffsets = [0];
  const corners = [];
  for (let row = 0; row < SIZE - 1; row++) {
    for (let column = 0; column < SIZE - 1; column++) {
      const base = row * SIZE + column;
      corners.push(base, base + 1, base + SIZE + 1, base + SIZE);
      faceOffsets.push(corners.length);
    }
  }
  return createMeshData({ positions: new Float32Array(positions), faceOffsets: new Uint32Array(faceOffsets), cornerVertices: new Uint32Array(corners), attributes: { point: {} } });
}

function cubeMesh() {
  const positions = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
  return createMeshData({ positions: new Float32Array(positions), faceOffsets: new Uint32Array([0, 4, 8, 12, 16, 20, 24]), cornerVertices: new Uint32Array(quads.flat()), attributes: { point: {} } });
}

const sheet = sheetMesh();
const flatSheet = sheetMesh({ bump: false });
const vertexAt = (column, row) => row * SIZE + column;
const positionOf = (mesh, vertex) => Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3));
const distanceBetween = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);

function changedVertices(before, after) {
  const changed = [];
  for (let vertex = 0; vertex < before.vertexCount; vertex++) {
    if (positionOf(before, vertex).some((value, axis) => value !== positionOf(after, vertex)[axis])) changed.push(vertex);
  }
  return changed;
}

function expectOnlyInsideRadius(before, changed, center, radius) {
  assert.ok(changed.length > 0, 'the brush should change some vertices');
  for (const vertex of changed) assert.ok(distanceBetween(positionOf(before, vertex), center) < radius, `vertex ${vertex} moved outside the radius`);
}

const clayThumb = (center, extra = {}) => ({ type: 'clayThumb', center, radius: 0.5, strength: 0.8, delta: [0.1, 0, 0], ...extra });
const boundary = (center, extra = {}) => ({ type: 'boundary', center, radius: 0.5, strength: 0.2, ...extra });
const colorStroke = (center, extra = {}) => ({ type: 'color', center, radius: 0.5, strength: 1, color: [1, 0, 0], falloff: 'constant', ...extra });

test('clayThumb pushes along the drag and presses the bump toward the plane, only inside the radius', () => {
  const center = [0, 0, 0.1];
  const result = sculptMesh(sheet, { strokes: [clayThumb(center)] });
  expectOnlyInsideRadius(sheet, changedVertices(sheet, result.mesh), center, 0.5);
  const middle = vertexAt(5, 5);
  assert.ok(positionOf(result.mesh, middle)[0] > positionOf(sheet, middle)[0], 'the middle vertex follows the drag along x');
  const heightBefore = positionOf(sheet, vertexAt(5, 5))[2];
  const heightAfter = positionOf(result.mesh, middle)[2];
  assert.ok(Math.abs(heightAfter) < Math.abs(heightBefore), 'the bump is pressed flatter');
});

test('clayThumb leaves a flat sheet flat and only slides it', () => {
  const result = sculptMesh(flatSheet, { strokes: [clayThumb([0, 0, 0])] });
  for (const vertex of changedVertices(flatSheet, result.mesh)) assert.equal(positionOf(result.mesh, vertex)[2], 0);
  assert.ok(result.movedVertices > 0);
});

test('boundary bend lifts the border under the brush and its nearest rings, nothing else', () => {
  const center = [-1, -1, 0];
  const result = sculptMesh(flatSheet, { strokes: [boundary(center)] });
  const changed = changedVertices(flatSheet, result.mesh);
  expectOnlyInsideRadius(flatSheet, changed, center, 0.5);
  const corner = positionOf(result.mesh, vertexAt(0, 0));
  const insideRing = positionOf(result.mesh, vertexAt(1, 1));
  assert.ok(Math.abs(corner[2]) > Math.abs(insideRing[2]) && Math.abs(insideRing[2]) > 0, 'the lift fades inward from the border');
  assert.ok(Math.abs(positionOf(result.mesh, vertexAt(0, 0))[0] - -1) < 1e-6, 'bend moves along the normal only');
});

test('boundary expand pushes the rim outward in the surface', () => {
  const center = [-1, 0, 0];
  const result = sculptMesh(flatSheet, { strokes: [boundary(center, { mode: 'expand' })] });
  expectOnlyInsideRadius(flatSheet, changedVertices(flatSheet, result.mesh), center, 0.5);
  const rim = vertexAt(0, 5);
  assert.ok(positionOf(result.mesh, rim)[0] < -1, 'the left rim moves out to the left');
  assert.equal(positionOf(result.mesh, rim)[2], 0);
  const shrunk = sculptMesh(flatSheet, { strokes: [boundary(center, { mode: 'expand', strength: -0.2 })] });
  assert.ok(positionOf(shrunk.mesh, rim)[0] > -1, 'a negative strength pulls the rim in');
});

test('boundary does nothing away from a border or on a closed mesh', () => {
  assert.equal(sculptMesh(flatSheet, { strokes: [boundary([0, 0, 0])] }).movedVertices, 0);
  const cube = cubeMesh();
  assert.equal(sculptMesh(cube, { strokes: [boundary([1, 1, 1], { radius: 3 })] }).movedVertices, 0);
});

test('color mixes the corner colors under the brush and stores them as the vertex color attribute', () => {
  const center = [0, 0, 0];
  const { mesh } = sculptMesh(sheet, { strokes: [colorStroke(center)] });
  const colors = mesh.attributes.corner.color;
  assert.equal(colors.size, 3);
  assert.equal(colors.data.length, mesh.cornerCount * 3);
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    const vertex = mesh.cornerVertices[corner];
    const inside = distanceBetween(positionOf(sheet, vertex), center) < 0.5;
    assert.deepEqual(Array.from(colors.data.subarray(corner * 3, corner * 3 + 3)), inside ? [1, 0, 0] : [1, 1, 1]);
  }
  assert.deepEqual(Array.from(mesh.positions), Array.from(sheet.positions));
});

test('color respects falloff and strength, and mixes over an existing color', () => {
  const green = applyMeshEdits(sheet, [{ op: 'vertex_color', color: [0, 1, 0] }]).mesh;
  const { mesh } = sculptMesh(green, { strokes: [colorStroke([0, 0, 0.2], { falloff: 'linear', strength: 0.5 })] });
  const readVertexColor = vertex => Array.from(mesh.attributes.corner.color.data.subarray(mesh.cornerVertices.indexOf(vertex) * 3, mesh.cornerVertices.indexOf(vertex) * 3 + 3));
  assert.deepEqual(readVertexColor(vertexAt(5, 5)), [0.5, 0.5, 0]);
  assert.deepEqual(readVertexColor(vertexAt(0, 0)), [0, 1, 0]);
  const farther = readVertexColor(vertexAt(6, 5));
  assert.ok(farther[0] > 0 && farther[0] < 0.5, 'a vertex nearer the edge of the brush takes less of the color');
});

test('color survives the recipe path and a later position sculpt', () => {
  const edits = [{ op: 'sculpt', strokes: [colorStroke([0, 0, 0])] }, { op: 'sculpt', strokes: [clayThumb([0.6, 0.6, 0])] }];
  const first = applyMeshEdits(sheet, edits).mesh;
  assert.deepEqual(Array.from(first.attributes.corner.color.data), Array.from(applyMeshEdits(sheet, edits).mesh.attributes.corner.color.data));
  const painted = sculptMesh(sheet, { strokes: [colorStroke([0, 0, 0])] }).mesh.attributes.corner.color.data;
  assert.deepEqual(Array.from(first.attributes.corner.color.data), Array.from(painted));
});

test('symmetry mirrors a color stroke and a boundary stroke', () => {
  const painted = sculptMesh(sheet, { strokes: [colorStroke([-0.6, 0, 0], { radius: 0.3 })], symmetry: ['x'] }).mesh;
  const colorOf = vertex => Array.from(painted.attributes.corner.color.data.subarray(painted.cornerVertices.indexOf(vertex) * 3, painted.cornerVertices.indexOf(vertex) * 3 + 3));
  assert.deepEqual(colorOf(vertexAt(2, 5)), [1, 0, 0]);
  assert.deepEqual(colorOf(vertexAt(8, 5)), [1, 0, 0]);
  assert.deepEqual(colorOf(vertexAt(5, 5)), [1, 1, 1]);
  const bent = sculptMesh(flatSheet, { strokes: [boundary([-1, -1, 0])], symmetry: ['x', 'y'] }).mesh;
  const lifts = [vertexAt(0, 0), vertexAt(10, 0), vertexAt(0, 10), vertexAt(10, 10)].map(vertex => Math.abs(positionOf(bent, vertex)[2]));
  assert.ok(lifts.every(lift => lift > 0 && Math.abs(lift - lifts[0]) < 1e-6));
});

test('radial repeats each new brush around the axis', () => {
  const radial = { axis: 'z', count: 4 };
  const painted = sculptMesh(sheet, { strokes: [colorStroke([0.6, 0, 0], { radius: 0.3 })], radial }).mesh;
  const colorOf = vertex => Array.from(painted.attributes.corner.color.data.subarray(painted.cornerVertices.indexOf(vertex) * 3, painted.cornerVertices.indexOf(vertex) * 3 + 3));
  for (const vertex of [vertexAt(8, 5), vertexAt(5, 8), vertexAt(2, 5), vertexAt(5, 2)]) assert.deepEqual(colorOf(vertex), [1, 0, 0]);
  assert.deepEqual(colorOf(vertexAt(5, 5)), [1, 1, 1]);
  const pushed = sculptMesh(flatSheet, { strokes: [clayThumb([0.6, 0, 0], { radius: 0.3, delta: [0, 0.2, 0] })], radial }).mesh;
  assert.ok(positionOf(pushed, vertexAt(8, 5))[1] > 0, 'the east dab pushes toward +y');
  assert.ok(positionOf(pushed, vertexAt(2, 5))[1] < 0, 'the west dab turned half way pushes toward -y');
  const bent = sculptMesh(flatSheet, { strokes: [boundary([-1, 0, 0])], radial }).mesh;
  for (const vertex of [vertexAt(0, 5), vertexAt(10, 5), vertexAt(5, 0), vertexAt(5, 10)]) assert.ok(Math.abs(positionOf(bent, vertex)[2]) > 0);
});

test('the sculpt mask and selection keep vertices still', () => {
  const masked = sculptMesh(flatSheet, { strokes: [{ type: 'mask', center: [-1, -1, 0], radius: 0.3, strength: 1, falloff: 'constant' }, boundary([-1, -1, 0])] });
  assert.equal(positionOf(masked.mesh, vertexAt(0, 0))[2], 0, 'a fully masked corner stays');
  assert.ok(Math.abs(positionOf(masked.mesh, vertexAt(2, 0))[2]) > 0, 'an unmasked vertex under the brush moves');
});

test('the same input gives the same bytes', () => {
  const strokes = [clayThumb([0.1, 0, 0]), boundary([-1, 0, 0], { mode: 'expand' }), colorStroke([0.3, 0.3, 0])];
  const first = sculptMesh(sheet, { strokes, symmetry: ['y'] }).mesh;
  const second = sculptMesh(sheet, { strokes, symmetry: ['y'] }).mesh;
  assert.deepEqual(Array.from(first.positions), Array.from(second.positions));
  assert.deepEqual(Array.from(first.attributes.corner.color.data), Array.from(second.attributes.corner.color.data));
});

test('wrong fields throw errors that say what to pass', () => {
  const bad = [
    [clayThumb([0, 0, 0], { delta: undefined }), /delta/],
    [clayThumb([0, 0, 0], { delta: [0, 0, 0] }), /delta.*not zero/],
    [clayThumb([0, 0, 0], { strength: 2 }), /strength must be a number from 0 to 1/],
    [boundary([0, 0, 0], { mode: 'slide' }), /one of bend, expand/],
    [boundary([0, 0, 0], { strength: -2 }), /from -1 to 1/],
    [boundary([0, 0, 0], { color: [1, 0, 0] }), /remove "color"/],
    [colorStroke([0, 0, 0], { color: [2, 0, 0] }), /from 0 to 1/],
    [colorStroke([0, 0, 0], { color: undefined }), /color/],
    [colorStroke([0, 0, 0], { falloff: 'wide' }), /one of smooth/],
    [colorStroke([0, 0, 0], { radius: 0 }), /radius/],
    [colorStroke([0, 0], {}), /center/],
  ];
  for (const [stroke, message] of bad) {
    assert.throws(() => sculptMesh(sheet, { strokes: [stroke] }), message);
    assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes: [stroke] }]), /edits\[0\]\.strokes\[0\]\./);
  }
  assert.throws(() => sculptMesh(sheet, { strokes: [colorStroke([0, 0, 0]), { filter: 'smooth', strength: 1 }] }), /cannot mix a filter/);
  assert.throws(() => normalizeMeshEdits([{ op: 'sculpt', strokes: [{ type: 'nope', center: [0, 0, 0], radius: 1, strength: 1 }] }]), /clayThumb, boundary, color/);
});
