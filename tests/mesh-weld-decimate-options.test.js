import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData, applyMeshEdits, evaluateMeshStack } from '../src/mesh.js';
import { decimateMesh } from '../src/mesh-decimate.js';

function meshOf(positions, faces, pointAttributes = {}) {
  const faceOffsets = [0];
  const cornerVertices = [];
  for (const face of faces) {
    cornerVertices.push(...face);
    faceOffsets.push(cornerVertices.length);
  }
  const point = {};
  for (const [name, values] of Object.entries(pointAttributes)) point[name] = { data: Float32Array.from(values), size: 1 };
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from(faceOffsets),
    cornerVertices: Uint32Array.from(cornerVertices),
    attributes: { point },
  });
}

// A 9 by 9 vertex grid from x = -4 to 4 with a bumpy surface. The diagonals mirror across x = 0, so the
// triangulation itself is symmetric.
function symmetricGrid(pointGroups = () => ({})) {
  const size = 9;
  const positions = [];
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const x = column - 4;
      positions.push(x, row - 4, 0.02 * x * x + 0.1 * Math.sin(row * 0.9));
    }
  }
  const at = (row, column) => row * size + column;
  const faces = [];
  for (let row = 0; row < size - 1; row++) {
    for (let column = 0; column < size - 1; column++) {
      const left = column < 4;
      const corners = left
        ? [[at(row, column), at(row, column + 1), at(row + 1, column + 1)], [at(row, column), at(row + 1, column + 1), at(row + 1, column)]]
        : [[at(row, column), at(row, column + 1), at(row + 1, column)], [at(row, column + 1), at(row + 1, column + 1), at(row + 1, column)]];
      faces.push(...corners);
    }
  }
  const groups = {};
  const values = pointGroups(positions);
  for (const [name, list] of Object.entries(values)) groups[`group:${name}`] = list;
  return meshOf(positions, faces, groups);
}

const positionKeys = mesh => Array.from({ length: mesh.vertexCount }, (unused, vertex) => `${mesh.positions[vertex * 3]},${mesh.positions[vertex * 3 + 1]},${mesh.positions[vertex * 3 + 2]}`);
const digest = mesh => createHash('sha1').update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).update(Buffer.from(mesh.cornerVertices.buffer, mesh.cornerVertices.byteOffset, mesh.cornerVertices.byteLength)).digest('hex');
const leftOfPlane = mesh => Array.from({ length: mesh.vertexCount }, (unused, vertex) => mesh.positions[vertex * 3]).filter(x => x <= 0).length;

// Digests taken from the code before these options existed, so the defaults must reproduce them byte for byte.
const GOLDEN = { decimate: '6219f14c0af269c19c74e82406de37332583de74', weld: '90be172a332332924180eede330dffb4dd44a622' };

const closePair = () => meshOf(
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0.0005, 0, 0, 2, 0, 0, 2, 1, 0],
  [[0, 1, 2], [3, 4, 5]],
);

test('weld without connected keeps its exact result', () => {
  const welded = applyMeshEdits(symmetricGrid(), [{ op: 'weld', distance: 1.2 }]).mesh;
  assert.ok(welded.vertexCount < 81);
  const decimated = decimateMesh(symmetricGrid(), { ratio: 0.5 }).mesh;
  assert.equal(digest(welded), GOLDEN.weld);
  assert.equal(digest(decimated), GOLDEN.decimate);
});

test('connected weld leaves two close vertices with no edge between them apart', () => {
  const merged = applyMeshEdits(closePair(), [{ op: 'weld', distance: 0.001 }]);
  assert.equal(merged.mesh.vertexCount, 5);
  const connected = applyMeshEdits(closePair(), [{ op: 'weld', distance: 0.001, connected: true }]);
  assert.equal(connected.mesh.vertexCount, 6);
  assert.equal(connected.mesh.faceCount, 2);
  assert.equal(connected.results[0].removedVertices, 0);
});

test('connected weld merges vertices joined by a short edge and drops the face it collapses', () => {
  const sliver = meshOf([0, 0, 0, 0.0005, 0, 0, 1, 1, 0, 0, 1, 0], [[0, 1, 2, 3]]);
  const welded = applyMeshEdits(sliver, [{ op: 'weld', distance: 0.001, connected: true }]);
  assert.equal(welded.mesh.vertexCount, 3);
  assert.equal(welded.mesh.faceCount, 1);
  assert.equal(welded.mesh.cornerVertices.length, 3);
  assert.equal(welded.results[0].removedVertices, 1);
  const stacked = evaluateMeshStack(sliver, [{ op: 'weld', distance: 0.001, connected: true }]);
  assert.equal(stacked.mesh.vertexCount, 3);
});

test('connected must be true or false', () => {
  assert.throws(() => applyMeshEdits(closePair(), [{ op: 'weld', connected: 'yes' }]), /connected.*"yes"|"yes".*true or false/);
});

test('symmetric decimate of a symmetric mesh gives exactly mirrored positions', () => {
  const source = symmetricGrid();
  const result = decimateMesh(source, { ratio: 0.4, symmetry: 'x' });
  assert.ok(result.mesh.faceCount < source.faceCount * 0.6, `faces ${result.mesh.faceCount}`);
  const keys = new Set(positionKeys(result.mesh));
  for (let vertex = 0; vertex < result.mesh.vertexCount; vertex++) {
    const mirrored = `${-result.mesh.positions[vertex * 3]},${result.mesh.positions[vertex * 3 + 1]},${result.mesh.positions[vertex * 3 + 2]}`;
    assert.ok(keys.has(mirrored), `no mirror for vertex ${vertex}`);
  }
  const asEdit = applyMeshEdits(source, [{ op: 'decimate', ratio: 0.4, symmetry: 'x' }]).mesh;
  assert.equal(digest(asEdit), digest(result.mesh));
});

test('decimate without symmetry is not forced to mirror, so the option changes the result', () => {
  const source = symmetricGrid();
  assert.notEqual(digest(decimateMesh(source, { ratio: 0.4, symmetry: 'x' }).mesh), digest(decimateMesh(source, { ratio: 0.4 }).mesh));
});

test('a group of weight 0 keeps that half and the other half shrinks', () => {
  const protectLeft = positions => ({ keep: Array.from({ length: positions.length / 3 }, (unused, vertex) => (positions[vertex * 3] <= 0 ? 0 : 1)) });
  const source = symmetricGrid(protectLeft);
  const before = leftOfPlane(source);
  const plain = decimateMesh(source, { ratio: 0.4 }).mesh;
  assert.ok(leftOfPlane(plain) < before, 'without a group the left half shrinks');
  const grouped = decimateMesh(source, { ratio: 0.4, group: 'keep' }).mesh;
  assert.equal(leftOfPlane(grouped), before);
  assert.ok(grouped.vertexCount - before < source.vertexCount - before);
  const inverted = decimateMesh(source, { ratio: 0.4, group: 'keep', invertGroup: true }).mesh;
  const rightBefore = source.vertexCount - before;
  assert.equal(inverted.vertexCount - leftOfPlane(inverted), rightBefore);
  assert.ok(leftOfPlane(inverted) < before);
});

test('decimate options name the value and what to pass', () => {
  const source = symmetricGrid(positions => ({ keep: new Array(positions.length / 3).fill(1) }));
  assert.throws(() => decimateMesh(source, { ratio: 0.5, symmetry: 'w' }), /symmetry was "w"; pass one of x, y, z/);
  assert.throws(() => decimateMesh(source, { ratio: 0.5, group: 'nope' }), /Unknown vertex group nope/);
  assert.throws(() => decimateMesh(source, { ratio: 0.5, group: 7 }), /group was 7; pass the name of a vertex group/);
  assert.throws(() => decimateMesh(source, { ratio: 0.5, invertGroup: true }), /invertGroup needs a group/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'decimate', ratio: 0.5, symmetry: 'q' }]), /symmetry.*"q"/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'decimate', ratio: 0.5, group: 'bad name' }]), /group.*"bad name"/);
});

test('symmetry does not collapse a weight 0 vertex through its mirror edge', () => {
  const protectLeft = positions => ({ keep: Array.from({ length: positions.length / 3 }, (unused, vertex) => (positions[vertex * 3] <= 0 ? 0 : 1)) });
  const source = symmetricGrid(protectLeft);
  const before = leftOfPlane(source);
  const both = decimateMesh(source, { ratio: 0.3, symmetry: 'x', group: 'keep' }).mesh;
  assert.equal(leftOfPlane(both), before);
  assert.equal(both.vertexCount, source.vertexCount, 'the right half cannot shrink either, since each of its collapses needs its mirror');
});

test('symmetry and group are refused outside collapse mode', () => {
  assert.throws(() => decimateMesh(symmetricGrid(), { mode: 'planar', symmetry: 'x' }), /collapse mode only, and mode was "planar"/);
  assert.throws(() => decimateMesh(symmetricGrid(), { mode: 'unsubdivide', group: 'keep' }), /collapse mode only/);
});
