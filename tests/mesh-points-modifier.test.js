import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { MESH_MODIFIER_NOTES } from '../src/agent-scene-capabilities.js';
import { applyMeshEdits, createMeshData, normalizeMeshEdits } from '../src/mesh.js';
import { MODIFIER_OPERATIONS } from '../src/mesh-operations.js';

function cube() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from([0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 2, 3, 7, 6, 1, 2, 6, 5, 3, 0, 4, 7]),
  });
}

function digest(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.faceOffsets, mesh.cornerVertices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex');
}

const points = (edit, limits) => applyMeshEdits(cube(), [{ op: 'points', ...edit }], limits);

test('points on the surface replace the mesh with octahedra and report the counts', () => {
  const { mesh, results } = points({ at: 'surface', count: 100, seed: 4, radius: 0.05 });
  assert.equal(mesh.vertexCount, 600);
  assert.equal(mesh.faceCount, 800);
  assert.equal(results[0].points, 100);
  assert.equal(results[0].vertices, 600);
  const xs = mesh.positions.filter((value, index) => index % 3 === 0);
  assert.ok(Math.min(...xs) >= -0.05 - 1e-6 && Math.max(...xs) <= 1.05 + 1e-6);
});

test('vertices and faces give one shape per element and tetrahedra use fewer vertices', () => {
  assert.equal(points({ at: 'vertices' }).mesh.vertexCount, 48);
  const tetrahedra = points({ at: 'faces', shape: 'tetrahedron' }).mesh;
  assert.equal(tetrahedra.vertexCount, 24);
  assert.equal(tetrahedra.faceCount, 24);
});

test('the same seed gives the same bytes', () => {
  const first = digest(points({ count: 300, seed: 9 }).mesh);
  assert.equal(first, digest(points({ count: 300, seed: 9 }).mesh));
  assert.notEqual(first, digest(points({ count: 300, seed: 10 }).mesh));
});

test('radiusField sizes each point and where limits the faces', () => {
  const { mesh } = points({ at: 'vertices', radiusField: 0.25 });
  assert.equal(mesh.positions[0], 0.25, 'the first octahedron corner sits one radius from vertex 0');
  assert.throws(() => points({ at: 'vertices', radiusField: 0 }), /radiusField gave 0.*above 0/s);
  assert.equal(points({ at: 'faces', where: 1 }).mesh.vertexCount, 36);
  assert.throws(() => points({ at: 'faces', where: 0 }), /no faces to sample/);
});

test('a result over maxVertices throws', () => {
  assert.throws(() => points({ count: 1000 }, { maxVertices: 1000 }), /would need 6000 vertices.*over maxVertices 1000/s);
});

test('validation errors name the field and the fix', () => {
  const invalid = edit => () => normalizeMeshEdits([{ op: 'points', ...edit }]);
  assert.throws(invalid({ at: 'cloud' }), /edits\[0\]\.at.*one of vertices, faces, surface/s);
  assert.throws(invalid({ count: 0 }), /edits\[0\]\.count.*1 to 50000/s);
  assert.throws(invalid({ count: 50_001 }), /edits\[0\]\.count/);
  assert.throws(invalid({ at: 'vertices', count: 5 }), /edits\[0\]\.count.*only at "surface"/s);
  assert.throws(invalid({ shape: 'cube' }), /edits\[0\]\.shape.*octahedron, tetrahedron/s);
  assert.throws(invalid({ radius: 0 }), /edits\[0\]\.radius/);
  assert.throws(invalid({ where: { op: 'nope' } }), /edits\[0\]\.where/);
});

test('the operation is listed and noted for agents', () => {
  assert.deepEqual(MODIFIER_OPERATIONS.points.fields, ['at', 'count', 'seed', 'radius', 'radiusField', 'shape', 'where']);
  assert.match(MESH_MODIFIER_NOTES.points, /octahedron/);
});

test('a recipe without points gives the same bytes as before', () => {
  const { mesh } = applyMeshEdits(cube(), [{ op: 'smooth', factor: 0.4, iterations: 2 }, { op: 'triangulate' }]);
  assert.equal(digest(mesh), '30846b4c6f64816f3ccb45c8830801aa08f7c89c40a87bba9a41d9f83b818e91');
});
