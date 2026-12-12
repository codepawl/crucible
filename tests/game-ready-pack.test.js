import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { loadGameReadyPack } from '../src/mesh.js';
import {
  packOrmTexture, collisionMeshFor, collisionNames, texelDensityReport, scaleUvToTexelDensity, MAX_ORM_SIZE,
} from '../src/game-ready-pack.js';

const close = (actual, expected, tolerance = 1e-3) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

/** Quads in the XY plane, `size` metres a side, each placed by [offsetX, uvLow, uvHigh] so islands are separate. */
function quadsMesh(quads) {
  const positions = [];
  const cornerUv = [];
  const cornerVertices = [];
  const faceOffsets = [0];
  quads.forEach(({ size, uvLow, uvHigh }, index) => {
    const base = index * 4;
    const x = index * 10;
    positions.push(x, 0, 0, x + size, 0, 0, x + size, size, 0, x, size, 0);
    cornerUv.push(uvLow, uvLow, uvHigh, uvLow, uvHigh, uvHigh, uvLow, uvHigh);
    cornerVertices.push(base, base + 1, base + 2, base + 3);
    faceOffsets.push(cornerVertices.length);
  });
  return createMeshData({
    positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices),
    attributes: { corner: { uv: { data: Float32Array.from(cornerUv), size: 2 } } },
  });
}

function cubeWithInnerPoint() {
  const positions = [];
  for (let corner = 0; corner < 8; corner++) positions.push(corner & 1, (corner >> 1) & 1, (corner >> 2) & 1);
  positions.push(0.5, 0.5, 0.5);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from(quads.flat()),
  });
}

function gridMesh(columns) {
  const stride = columns + 1;
  const positions = [];
  for (let y = 0; y <= columns; y++) for (let x = 0; x <= columns; x++) positions.push(x, y, 0);
  const cornerVertices = [];
  const faceOffsets = [0];
  for (let y = 0; y < columns; y++) {
    for (let x = 0; x < columns; x++) {
      cornerVertices.push(y * stride + x, y * stride + x + 1, (y + 1) * stride + x + 1, (y + 1) * stride + x);
      faceOffsets.push(cornerVertices.length);
    }
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}

test('loadGameReadyPack gives the module on demand', async () => {
  const loaded = await loadGameReadyPack();
  assert.equal(loaded.packOrmTexture, packOrmTexture);
});

test('packOrmTexture puts occlusion in R, roughness in G, metallic in B and 255 in alpha', () => {
  const { pixels, width, height } = packOrmTexture({
    occlusion: Uint8Array.of(10, 20), roughness: Float32Array.of(0, 1), metallic: 0.5, width: 2, height: 1,
  });
  assert.deepEqual([width, height], [2, 1]);
  assert.deepEqual([...pixels], [10, 0, 128, 255, 20, 255, 128, 255]);
});

test('packOrmTexture takes constants for every channel and clamps floats', () => {
  const { pixels } = packOrmTexture({ occlusion: 1, roughness: 0, metallic: Float32Array.of(2, -1), width: 2, height: 1 });
  assert.deepEqual([...pixels], [255, 0, 255, 255, 255, 0, 0, 255]);
});

test('packOrmTexture refuses mismatched sizes, bad constants and sizes over the bound', () => {
  assert.throws(() => packOrmTexture({ occlusion: new Uint8Array(3), roughness: 1, metallic: 1, width: 2, height: 2 }), /occlusion has 3 values but width times height is 4/);
  assert.throws(() => packOrmTexture({ occlusion: 2, roughness: 1, metallic: 1, width: 1, height: 1 }), /occlusion was 2/);
  assert.throws(() => packOrmTexture({ occlusion: 1, roughness: 1, metallic: 1, width: MAX_ORM_SIZE + 1, height: 1 }), /width was 8193/);
  assert.throws(() => packOrmTexture({ occlusion: [1], roughness: 1, metallic: 1, width: 1, height: 1 }), /Uint8Array/);
});

test('collisionNames follows <name>_collision, numbered from 01 for several parts', () => {
  assert.deepEqual(collisionNames('crate'), ['crate_collision']);
  assert.deepEqual(collisionNames('crate', 3), ['crate_collision_01', 'crate_collision_02', 'crate_collision_03']);
  assert.throws(() => collisionNames('crate', 100), /1 to 99/);
});

test('collisionMeshFor box is the bounding box with the flag and name', () => {
  const result = collisionMeshFor(cubeWithInnerPoint(), { kind: 'box', name: 'crate' });
  assert.equal(result.name, 'crate_collision');
  assert.deepEqual(result.extras, { collision: true, collisionKind: 'box' });
  assert.equal(result.mesh.vertexCount, 8);
  assert.equal(result.triangles, 12);
  assert.equal(result.mesh.attributes.corner.uv, undefined);
});

test('collisionMeshFor hull drops the inner point and hull maxTriangles reduces it', () => {
  const hull = collisionMeshFor(cubeWithInnerPoint(), { kind: 'hull', name: 'crate' });
  assert.equal(hull.mesh.vertexCount, 8);
  assert.equal(hull.triangles, 12);
  assert.equal(hull.extras.collisionKind, 'hull');
  const reduced = collisionMeshFor(cubeWithInnerPoint(), { kind: 'hull', name: 'crate', maxTriangles: 8 });
  assert.ok(reduced.triangles < 12, `got ${reduced.triangles}`);
});

test('collisionMeshFor simplified reduces toward maxTriangles and needs it', () => {
  const grid = gridMesh(6);
  const result = collisionMeshFor(grid, { kind: 'simplified', name: 'floor', maxTriangles: 16 });
  assert.ok(result.triangles < 72, `got ${result.triangles}`);
  assert.ok(result.triangles >= 4);
  assert.equal(result.name, 'floor_collision');
  assert.throws(() => collisionMeshFor(grid, { kind: 'simplified', name: 'floor' }), /needs maxTriangles/);
  assert.throws(() => collisionMeshFor(grid, { kind: 'sphere', name: 'floor' }), /box, hull, simplified/);
  assert.throws(() => collisionMeshFor(grid, { kind: 'box', name: '' }), /name/);
});

test('texelDensityReport: a 1 m quad on the full uv square at 1024 px is 1024 px per metre', () => {
  const report = texelDensityReport(quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }]), { textureSize: 1024 });
  close(report.overall, 1024);
  close(report.median, 1024);
  assert.equal(report.islands.length, 1);
});

test('texelDensityReport follows textureSize and surface size', () => {
  close(texelDensityReport(quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }]), { textureSize: 2048 }).median, 2048);
  close(texelDensityReport(quadsMesh([{ size: 2, uvLow: 0, uvHigh: 1 }]), { textureSize: 1024 }).median, 512);
});

test('texelDensityReport gives per-island numbers, min, max and median', () => {
  const mesh = quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }, { size: 1, uvLow: 0, uvHigh: 0.5 }, { size: 1, uvLow: 0, uvHigh: 0.25 }]);
  const report = texelDensityReport(mesh, { textureSize: 1024 });
  assert.deepEqual(report.islands.map(island => Math.round(island.density)), [1024, 512, 256]);
  close(report.min, 256);
  close(report.max, 1024);
  close(report.median, 512);
  const pair = texelDensityReport(quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }, { size: 1, uvLow: 0, uvHigh: 0.5 }]));
  close(pair.median, 768);
});

test('texelDensityReport needs uv', () => {
  assert.throws(() => texelDensityReport(gridMesh(1)), /no corner uv/);
  assert.throws(() => texelDensityReport(quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }]), { textureSize: 0 }), /textureSize/);
});

test('scaleUvToTexelDensity halves a 1024 layout to 512 about the uv centre and reports the bounds', () => {
  const mesh = quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }]);
  const result = scaleUvToTexelDensity(mesh, { target: 512, textureSize: 1024 });
  close(result.scale, 0.5);
  assert.deepEqual(result.bounds.min, [0.25, 0.25]);
  assert.deepEqual(result.bounds.max, [0.75, 0.75]);
  assert.equal(result.insideUnitSquare, true);
  close(texelDensityReport(result.mesh, { textureSize: 1024 }).median, 512);
  assert.equal(mesh.attributes.corner.uv.data[4], 1, 'input is not changed');
});

test('scaleUvToTexelDensity raising the target leaves the unit square and says so', () => {
  const result = scaleUvToTexelDensity(quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }]), { target: 2048 });
  close(result.scale, 2);
  assert.deepEqual(result.bounds.min, [-0.5, -0.5]);
  assert.deepEqual(result.bounds.max, [1.5, 1.5]);
  assert.equal(result.insideUnitSquare, false);
  close(texelDensityReport(result.mesh).median, 2048);
});

test('scaleUvToTexelDensity targets the median of several islands', () => {
  const mesh = quadsMesh([{ size: 1, uvLow: 0, uvHigh: 1 }, { size: 1, uvLow: 0, uvHigh: 0.5 }, { size: 1, uvLow: 0, uvHigh: 0.25 }]);
  const result = scaleUvToTexelDensity(mesh, { target: 1024 });
  close(result.scale, 2);
  close(texelDensityReport(result.mesh).median, 1024);
  assert.throws(() => scaleUvToTexelDensity(mesh, { target: 0 }), /target was 0/);
});
