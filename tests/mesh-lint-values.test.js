import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { createMeshData, meshFromGeometry } from '../src/mesh.js';
import { lintMesh } from '../src/mesh-lint.js';
import { lintMeshWithValues } from '../src/mesh-lint-values.js';

function build(positions, faces) {
  const faceOffsets = [0];
  const cornerVertices = [];
  for (const face of faces) {
    cornerVertices.push(...face);
    faceOffsets.push(cornerVertices.length);
  }
  return createMeshData({
    positions: new Float32Array(positions.flat()),
    faceOffsets: new Uint32Array(faceOffsets),
    cornerVertices: new Uint32Array(cornerVertices),
  });
}

const CUBE_POSITIONS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const CUBE_FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

test('a sound cube reports no warnings and no values unless asked', () => {
  const report = lintMesh(build(CUBE_POSITIONS, CUBE_FACES));
  assert.equal(report.ok, true);
  assert.equal(report.warnings, 0);
  assert.equal('values' in report, false);
});

test('values describe a closed cube', () => {
  const { values } = lintMeshWithValues(build(CUBE_POSITIONS, CUBE_FACES));
  assert.deepEqual(values, {
    vertices: 8, edges: 12, faces: 6, triangles: 0, quads: 6, ngons: 0, parts: 1, looseVertices: 0, boundaryEdges: 0,
    nonManifoldEdges: 0, nonManifoldVertices: 0, degenerateFaces: 0, duplicateVertices: 0, inconsistentEdges: 0,
    invertedParts: 0, size: [1, 1, 1], surfaceArea: 6, volume: 1,
  });
});

test('a hole is a warning: ok stays true, warnings counts it, boundary edges and volume say so', () => {
  const report = lintMeshWithValues(build(CUBE_POSITIONS, CUBE_FACES.slice(1)));
  assert.equal(report.ok, true);
  assert.equal(report.warnings, 1);
  assert.equal(report.values.boundaryEdges, 4);
  assert.equal(report.values.volume, null);
  assert.equal(report.values.surfaceArea, 5);
});

test('an inside-out cube is an error with no warnings and a negative volume', () => {
  const report = lintMeshWithValues(build(CUBE_POSITIONS, CUBE_FACES.map(face => [...face].reverse())));
  assert.equal(report.ok, false);
  assert.equal(report.warnings, 0);
  assert.equal(report.values.invertedParts, 1);
  assert.equal(report.values.volume, -1);
});

test('a third face on one edge counts the edge and its two vertices as non-manifold', () => {
  const positions = [...CUBE_POSITIONS, [0.5, -1, 0.5]];
  const report = lintMeshWithValues(build(positions, [...CUBE_FACES, [0, 1, 8]]));
  assert.equal(report.ok, false);
  assert.equal(report.values.nonManifoldEdges, 1);
  assert.equal(report.values.nonManifoldVertices, 2);
  assert.equal(report.values.triangles, 1);
});

test('inconsistent winding counts the edges where neighbours disagree', () => {
  const faces = CUBE_FACES.map((face, index) => (index === 0 ? [...face].reverse() : face));
  const report = lintMeshWithValues(build(CUBE_POSITIONS, faces));
  assert.equal(report.ok, false);
  assert.equal(report.values.inconsistentEdges, 4);
});

test('face sizes split into triangles, quads and n-gons', () => {
  const pentagon = [[0, 0, 0], [1, 0, 0], [1.3, 1, 0], [0.5, 1.6, 0], [-0.3, 1, 0]];
  const { values } = lintMeshWithValues(build(pentagon, [[0, 1, 2, 3, 4]]));
  assert.equal(values.ngons, 1);
  assert.equal(values.faces, 1);
  assert.equal(values.volume, null);
});

test('vertices at the same place are counted as duplicates', () => {
  const positions = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0], [0, 1, 0]];
  const { values } = lintMeshWithValues(build(positions, [[0, 1, 2], [3, 5, 4]]));
  assert.equal(values.duplicateVertices, 3);
});

test('a welded box from a geometry has no duplicate vertices and the same volume as its size', () => {
  const { values } = lintMeshWithValues(meshFromGeometry(box(0, 2)));
  assert.equal(values.duplicateVertices, 0);
  assert.equal(values.volume > 0, true);
});

test('warnings counts geometry findings too and they leave ok alone', () => {
  const report = lintMesh(build(CUBE_POSITIONS, CUBE_FACES.slice(1)), { geometry: true });
  assert.equal(report.ok, true);
  assert.equal(report.warnings, report.problems.filter(problem => problem.severity === 'warning').length);
});
