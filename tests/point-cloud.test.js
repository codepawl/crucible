import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData } from '../src/mesh.js';
import { createGaussianSplats, createPointCloud, pointCloudFromMesh, pointCloudToMesh, pointCloudToSplatData } from '../src/gaussian-splats.js';

// A unit cube of six quads, spanning 0 to 1.
function cube() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from([0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 2, 3, 7, 6, 1, 2, 6, 5, 3, 0, 4, 7]),
  });
}

const digest = cloud => createHash('sha256').update(Buffer.from(cloud.positions.buffer)).digest('hex');

// The cube is convex, so a point is on its surface when it is inside the unit box and on one of the six face planes.
function liesOnCubeSurface(positions) {
  for (let point = 0; point < positions.length; point += 3) {
    const coordinates = [positions[point], positions[point + 1], positions[point + 2]];
    const inside = coordinates.every(value => value >= -1e-6 && value <= 1 + 1e-6);
    const onFace = coordinates.some(value => Math.abs(value) < 1e-6 || Math.abs(value - 1) < 1e-6);
    if (!inside || !onFace) return false;
  }
  return true;
}

test('the same seed gives the same bytes and another seed differs', () => {
  const first = pointCloudFromMesh(cube(), { at: 'surface', count: 500, seed: 7 });
  const second = pointCloudFromMesh(cube(), { at: 'surface', count: 500, seed: 7 });
  assert.equal(digest(first), digest(second));
  assert.notEqual(digest(first), digest(pointCloudFromMesh(cube(), { at: 'surface', count: 500, seed: 8 })));
});

test('at vertices gives one point per vertex and at faces one per face', () => {
  const vertices = pointCloudFromMesh(cube(), { at: 'vertices' });
  assert.equal(vertices.count, 8);
  assert.deepEqual(Array.from(vertices.positions), Array.from(cube().positions));
  const faces = pointCloudFromMesh(cube(), { at: 'faces' });
  assert.equal(faces.count, 6);
  assert.deepEqual(Array.from(faces.positions.subarray(0, 3)), [0.5, 0.5, 0]);
});

test('surface gives exactly count points and each lies on the surface', () => {
  const cloud = pointCloudFromMesh(cube(), { at: 'surface', count: 1234, seed: 3 });
  assert.equal(cloud.count, 1234);
  assert.equal(cloud.positions.length, 1234 * 3);
  assert.ok(liesOnCubeSurface(cloud.positions));
  assert.equal(new Set(cloud.sources).size, 6, 'by-area sampling reaches every face of a cube');
});

test('a triangle list and a face mask limit the sampling', () => {
  const triangles = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5, 6, 5, 5, 5, 6, 5]), indices: Uint32Array.from([0, 1, 2, 3, 4, 5]) };
  const cloud = pointCloudFromMesh(triangles, { at: 'surface', count: 200, seed: 1, faceMask: Uint8Array.from([0, 1]) });
  for (let point = 0; point < cloud.count; point++) assert.ok(cloud.positions[point * 3] >= 5);
});

test('pointCloudToMesh makes the realized counts and bounds', () => {
  const cloud = createPointCloud({ positions: [0, 0, 0, 10, 0, 0], radius: 0.5 });
  const octahedra = pointCloudToMesh(cloud);
  assert.equal(octahedra.vertexCount, 12);
  assert.equal(octahedra.indices.length, 2 * 8 * 3);
  assert.deepEqual(Array.from(octahedra.positions.subarray(0, 3)), [0.5, 0, 0]);
  const xs = octahedra.positions.filter((value, index) => index % 3 === 0);
  assert.equal(Math.min(...xs), -0.5);
  assert.equal(Math.max(...xs), 10.5);
  const tetrahedra = pointCloudToMesh(cloud, { shape: 'tetrahedron' });
  assert.equal(tetrahedra.vertexCount, 8);
  assert.equal(tetrahedra.indices.length, 2 * 4 * 3);
  for (const index of tetrahedra.indices) assert.ok(index < tetrahedra.vertexCount);
});

test('a cloud over maxVertices throws and names the fix', () => {
  const cloud = createPointCloud({ positions: new Float32Array(300) });
  assert.throws(() => pointCloudToMesh(cloud, { maxVertices: 100 }), /would need 600 vertices.*over maxVertices 100.*Pass at most 16 points/s);
});

test('splat data is accepted by createGaussianSplats with hard discs', () => {
  const cloud = pointCloudFromMesh(cube(), { at: 'surface', count: 64, seed: 2, radius: 0.1 });
  const data = pointCloudToSplatData(cloud);
  const splats = createGaussianSplats(data, { alphaCut: 0.5 });
  assert.equal(splats.count, 64);
  assert.equal(splats.alphaCut, 0.5);
  assert.ok(Math.abs(data.scales[0] * Math.sqrt(2 * Math.LN2) - 0.1) < 1e-6);
});

test('validation errors name the field and the fix', () => {
  assert.throws(() => createPointCloud({ positions: [1, 2] }), /positions.*multiple of 3.*Pass for example/s);
  assert.throws(() => createPointCloud({ positions: [0, 0, Number.NaN] }), /positions\[2\].*finite/s);
  assert.throws(() => createPointCloud({ positions: [0, 0, 0], radius: 1, radii: [1] }), /not both/);
  assert.throws(() => createPointCloud({ positions: [0, 0, 0], radius: -1 }), /radius must be a number above 0.*Pass a size/s);
  assert.throws(() => createPointCloud({ positions: new Float32Array(3 * 2_000_001) }), /over the limit of 2000000/);
  assert.throws(() => createPointCloud({ positions: [0, 0, 0], colors: new Uint8Array(5) }), /colors as a Uint8Array/);
  assert.throws(() => pointCloudFromMesh(cube(), { at: 'surface' }), /count must be a whole number from 1 to 2000000.*Pass for example/s);
  assert.throws(() => pointCloudFromMesh(cube(), { at: 'vertices', count: 5 }), /only used with at "surface"/);
  assert.throws(() => pointCloudFromMesh(cube(), { at: 'cloud' }), /at must be one of vertices, faces, surface/);
  assert.throws(() => pointCloudFromMesh(cube(), { at: 'surface', count: 5, seed: -1 }), /seed must be a whole number/);
  assert.throws(() => pointCloudToMesh(createPointCloud({ positions: [0, 0, 0] }), { shape: 'cube' }), /shape must be one of octahedron, tetrahedron/);
  assert.throws(() => pointCloudToSplatData({ count: 1 }), /needs a point cloud from createPointCloud/);
});
