import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { exportGlb } from '../src/export.js';
import { extractRender } from '../src/mesh-render.js';
import { loadCustomNormals } from '../src/mesh.js';
import { mat4 } from 'gl-matrix';

const normals = await loadCustomNormals();
const SQRT3 = Math.sqrt(3);

// A 2 x 3 x 4 box with outward quads. Vertex i sits at x = i & 1, y = (i >> 1) & 1, z = i >> 2 times the sizes.
function box234() {
  const sizes = [2, 3, 4];
  const positions = new Float32Array(24);
  for (let vertex = 0; vertex < 8; vertex++) {
    for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] = ((vertex >> axis) & 1) * sizes[axis];
  }
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from([0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5]),
  });
}
// Faces: 0 is -z, 1 is +z, 2 is -y, 3 is +y, 4 is -x, 5 is +x. Vertex 0 meets faces 0, 2 and 4.

function cornerNormal(mesh, corner) {
  return Array.from(mesh.attributes.corner.normal.data.subarray(corner * 3, corner * 3 + 3));
}

function cornersOfVertex(mesh, vertex) {
  return Array.from(mesh.cornerVertices, (cornerVertex, corner) => (cornerVertex === vertex ? corner : -1)).filter(corner => corner >= 0);
}

function assertClose(actual, expected, label) {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-6, `${label}: ${actual} vs ${expected}`));
}

function assertAllUnit(mesh) {
  const data = mesh.attributes.corner.normal.data;
  for (let corner = 0; corner < mesh.cornerCount; corner++) {
    assert.ok(Math.abs(Math.hypot(data[corner * 3], data[corner * 3 + 1], data[corner * 3 + 2]) - 1) < 1e-6, `corner ${corner} is unit length`);
  }
}

test('averaging a cube corner plainly gives the unit diagonal on every corner of that vertex', () => {
  const { mesh, report } = normals.averageNormals(box234(), { faces: [0, 2, 4] }, { weight: 'plain' });
  for (const corner of cornersOfVertex(mesh, 0)) assertClose(cornerNormal(mesh, corner), [-1 / SQRT3, -1 / SQRT3, -1 / SQRT3], 'vertex 0');
  assert.deepEqual(report, { selectedCorners: 12, changedCorners: 12, fallbackCorners: 0, degenerateFaces: 0 });
  assertAllUnit(mesh);
});

test('area weighting on a 2 x 3 x 4 box follows the face areas 12, 8 and 6', () => {
  const { mesh } = normals.averageNormals(box234(), { vertices: [0] }, { weight: 'area' });
  const length = Math.sqrt(12 * 12 + 8 * 8 + 6 * 6);
  for (const corner of cornersOfVertex(mesh, 0)) assertClose(cornerNormal(mesh, corner), [-12 / length, -8 / length, -6 / length], 'area');
  const plain = normals.averageNormals(box234(), { vertices: [0] }, { weight: 'plain' }).mesh;
  assertClose(cornerNormal(plain, cornersOfVertex(plain, 0)[0]), [-1 / SQRT3, -1 / SQRT3, -1 / SQRT3], 'plain differs from area');
});

test('angle weighting follows the corner angle: a 90 degree face counts twice a 45 degree one', () => {
  const mesh = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]),
    faceOffsets: Uint32Array.from([0, 3, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  });
  const angled = normals.averageNormals(mesh, { vertices: [0] }, { weight: 'angle' }).mesh;
  const root = Math.sqrt(5);
  assertClose(cornerNormal(angled, 0), [1 / root, 0, 2 / root], 'angle');
  assertClose(cornerNormal(normals.averageNormals(mesh, { vertices: [0] }, { weight: 'area' }).mesh, 0), [Math.SQRT1_2, 0, Math.SQRT1_2], 'equal areas');
});

test('setting normals from faces gives each selected corner its face normal and leaves the rest alone', () => {
  const { mesh } = normals.setNormalsFromFaces(box234(), { faces: [1] }, { smoothAngle: 180 });
  for (let corner = 4; corner < 8; corner++) assertClose(cornerNormal(mesh, corner), [0, 0, 1], 'top face');
  const smoothCorner = cornersOfVertex(mesh, 0)[0];
  assertClose(cornerNormal(mesh, smoothCorner), [-1 / SQRT3, -1 / SQRT3, -1 / SQRT3], 'unselected corner keeps the automatic smooth normal');
});

test('degenerate faces and zero sums fall back to the automatic normal and are counted', () => {
  const sliver = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 0, 1, 3]),
  });
  const faces = normals.setNormalsFromFaces(sliver, { faces: [0, 1] });
  assert.deepEqual(faces.report, { selectedCorners: 6, changedCorners: 3, fallbackCorners: 3, degenerateFaces: 1 });
  assertClose(cornerNormal(faces.mesh, 0), [0, 0, 1], 'degenerate face falls back to +z');
  assertAllUnit(faces.mesh);
  const averaged = normals.averageNormals(sliver, { faces: [0] }, { weight: 'plain' });
  assert.equal(averaged.report.degenerateFaces, 1);
  assert.equal(averaged.report.fallbackCorners, 3);
  // Two faces back to back cancel at vertex 0, so the sum has no direction.
  const facing = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 0, 2, 1]),
  });
  const cancelled = normals.averageNormals(facing, { vertices: [0] }, { weight: 'plain' });
  assert.equal(cancelled.report.fallbackCorners, 2);
  assertAllUnit(cancelled.mesh);
});

// A unit quad on the ground plane with outward normal +z.
function groundQuad() {
  return createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 4]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3]),
  });
}

test('pointing normals at a target on a plane, and away from it', () => {
  const toward = normals.pointNormalsAt(groundQuad(), { faces: [0] }, [0, 0, 1]).mesh;
  assertClose(cornerNormal(toward, 0), [0, 0, 1], 'straight below');
  assertClose(cornerNormal(toward, 1), [-Math.SQRT1_2, 0, Math.SQRT1_2], 'vertex (1,0,0)');
  assertClose(cornerNormal(toward, 2), [-1 / SQRT3, -1 / SQRT3, 1 / SQRT3], 'vertex (1,1,0)');
  const away = normals.pointNormalsAt(groundQuad(), { faces: [0] }, [0, 0, 1], { away: true }).mesh;
  assertClose(cornerNormal(away, 1), [Math.SQRT1_2, 0, -Math.SQRT1_2], 'away flips the direction');
  const atCorner = normals.pointNormalsAt(groundQuad(), { vertices: [1] }, [1, 0, 0]);
  assert.equal(atCorner.report.fallbackCorners, 1);
  assertClose(cornerNormal(atCorner.mesh, 1), [0, 0, 1], 'target on the vertex keeps the automatic normal');
});

test('copy reads a corner or a vertex and paste writes it to a selection', () => {
  const toward = normals.pointNormalsAt(groundQuad(), { vertices: [1] }, [0, 0, 1]).mesh;
  const read = normals.copyNormal(toward, { corner: 1 });
  assertClose(read, [-Math.SQRT1_2, 0, Math.SQRT1_2], 'corner read');
  assertClose(normals.copyNormal(toward, { vertex: 1 }), read, 'vertex read');
  const pasted = normals.pasteNormal(groundQuad(), { vertices: [2, 3] }, [0, 3, 4]).mesh;
  assertClose(cornerNormal(pasted, 2), [0, 0.6, 0.8], 'pasted and normalised');
  assertClose(cornerNormal(pasted, 3), [0, 0.6, 0.8], 'pasted and normalised');
  assertClose(cornerNormal(pasted, 0), [0, 0, 1], 'unselected corner stays automatic');
  assert.throws(() => normals.pasteNormal(groundQuad(), { vertices: [0] }, [0, 0, 0]), /zero length/);
});

test('smoothing blends each normal with the average of its neighbours, using the previous pass', () => {
  const tilted = normals.pasteNormal(groundQuad(), { vertices: [0] }, [1, 0, 0]).mesh;
  const once = normals.smoothNormals(tilted, { faces: [0] }, { factor: 1 }).mesh;
  // Vertices 1 and 3 each touch vertex 0 (1,0,0) and vertex 2 (0,0,1); vertex 0 touches vertices 1 and 3, both +z.
  assertClose(cornerNormal(once, 1), [Math.SQRT1_2, 0, Math.SQRT1_2], 'vertex 1');
  assertClose(cornerNormal(once, 3), [Math.SQRT1_2, 0, Math.SQRT1_2], 'vertex 3');
  assertClose(cornerNormal(once, 0), [0, 0, 1], 'vertex 0 reads the old neighbours');
  const half = normals.smoothNormals(tilted, { faces: [0] }, { factor: 0.5 }).mesh;
  const mixed = [0.5 * 0 + 0.5 * Math.SQRT1_2, 0, 0.5 * 1 + 0.5 * Math.SQRT1_2];
  const mixedLength = Math.hypot(...mixed);
  assertClose(cornerNormal(half, 1), mixed.map(value => value / mixedLength), 'half factor');
  const none = normals.smoothNormals(tilted, { faces: [0] }, { factor: 0 }).mesh;
  assertClose(cornerNormal(none, 0), [1, 0, 0], 'factor 0 changes nothing');
  const unselected = normals.smoothNormals(tilted, { vertices: [1] }, { factor: 1 }).mesh;
  assertClose(cornerNormal(unselected, 0), [1, 0, 0], 'unselected corners are read, never written');
  const twice = normals.smoothNormals(tilted, { faces: [0] }, { factor: 1, iterations: 2 }).mesh;
  assertClose(cornerNormal(twice, 0), [Math.SQRT1_2, 0, Math.SQRT1_2], 'second pass reads the first');
  assertAllUnit(twice);
});

test('flip turns the selected normals around and twice is the identity', () => {
  const base = normals.setNormalsFromFaces(box234(), { faces: [0, 1, 2, 3, 4, 5] }).mesh;
  const flipped = normals.flipNormals(base, { faces: [1] });
  for (let corner = 4; corner < 8; corner++) assertClose(cornerNormal(flipped.mesh, corner), [0, 0, -1], 'top points down');
  assertClose(cornerNormal(flipped.mesh, 0), [0, 0, -1], 'corner 0 is on the bottom face, which already pointed down');
  assertClose(cornerNormal(flipped.mesh, 8), [0, -1, 0], 'unselected corner untouched');
  const back = normals.flipNormals(flipped.mesh, { faces: [1] }).mesh;
  assert.deepEqual(Buffer.from(back.attributes.corner.normal.data.buffer), Buffer.from(base.attributes.corner.normal.data.buffer));
});

test('reset returns the automatic normals byte for byte and does not touch the input', () => {
  const original = box234();
  const edited = normals.pointNormalsAt(original, { vertices: [0, 7] }, [5, 5, 5]).mesh;
  assert.equal(original.attributes.corner.normal, undefined, 'input is not mutated');
  const all = normals.resetNormals(edited, { faces: [0, 1, 2, 3, 4, 5] });
  assert.equal(all.mesh.attributes.corner.normal, undefined);
  assert.equal(all.report.changedCorners, 24);
  const before = extractRender(original, { sharpAngle: Math.PI / 6 }).geometry;
  const after = extractRender(all.mesh, { sharpAngle: Math.PI / 6 }).geometry;
  assert.deepEqual(Buffer.from(after.normals.buffer), Buffer.from(before.normals.buffer));
  assert.deepEqual(Buffer.from(after.positions.buffer), Buffer.from(before.positions.buffer));
  const partial = normals.resetNormals(edited, { vertices: [0] }, { smoothAngle: 30 });
  const automatic = normals.setNormalsFromFaces(original, { faces: [0, 2, 4] }, { smoothAngle: 30 }).mesh;
  const hardCorner = cornersOfVertex(partial.mesh, 0)[0];
  assertClose(cornerNormal(partial.mesh, hardCorner), cornerNormal(automatic, hardCorner), 'a 90 degree box edge splits at 30 degrees, so the automatic normal is the face normal');
  assertClose(cornerNormal(partial.mesh, cornersOfVertex(partial.mesh, 7)[0]), cornerNormal(edited, cornersOfVertex(edited, 7)[0]), 'unselected stays');
  assert.equal(normals.resetNormals(original, { faces: [0] }).mesh, original, 'nothing custom: same mesh back');
});

test('a mesh without custom normals builds byte for byte as it did before this module existed', () => {
  const geometry = extractRender(box234(), { sharpAngle: Math.PI / 6 }).geometry;
  const digest = createHash('sha256');
  for (const array of [geometry.positions, geometry.normals, geometry.indices]) digest.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  assert.equal(digest.digest('hex'), PINNED_BOX_DIGEST);
});

test('custom normals reach the exported GLB normals', () => {
  const { mesh } = normals.pointNormalsAt(groundQuad(), { faces: [0] }, [0, 0, 1]);
  const { geometry } = extractRender(mesh);
  const bytes = new Uint8Array(exportGlb([{ name: 'Quad', geometry, matrix: mat4.create(), material: { color: [1, 1, 1], metallic: 0, roughness: 1 } }]));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const document = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + 20, jsonLength).toString('utf8'));
  const binaryStart = 20 + jsonLength + 8;
  const accessor = document.accessors[document.meshes[0].primitives[0].attributes.NORMAL];
  const bufferView = document.bufferViews[accessor.bufferView];
  const exported = [];
  for (let index = 0; index < accessor.count * 3; index++) exported.push(view.getFloat32(binaryStart + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + index * 4, true));
  assert.equal(accessor.count, 4);
  assertClose(exported.slice(3, 6), [-Math.SQRT1_2, 0, Math.SQRT1_2], 'vertex (1,0,0) exports its custom normal');
  assertClose(exported.slice(0, 3), [0, 0, 1], 'vertex 0');
});

test('inputs are validated with errors that say what to pass', () => {
  const mesh = groundQuad();
  assert.throws(() => normals.flipNormals({}, { faces: [0] }), /needs a mesh/);
  assert.throws(() => normals.flipNormals(mesh, { faces: [0], vertices: [0] }), /exactly one of faces or vertices/);
  assert.throws(() => normals.flipNormals(mesh, { faces: [3] }), /selection.faces holds 3; pass integers from 0 to 0/);
  assert.throws(() => normals.flipNormals(mesh, { faces: [] }), /covers no corner/);
  assert.throws(() => normals.averageNormals(mesh, { faces: [0] }, { weight: 'heavy' }), /pass one of area, angle, plain/);
  assert.throws(() => normals.smoothNormals(mesh, { faces: [0] }, { iterations: 65 }), /integer from 1 to 64/);
  assert.throws(() => normals.smoothNormals(mesh, { faces: [0] }, { iterations: 1.5 }), /integer from 1 to 64/);
  assert.throws(() => normals.smoothNormals(mesh, { faces: [0] }, { factor: 2 }), /from 0 to 1/);
  assert.throws(() => normals.pointNormalsAt(mesh, { faces: [0] }, [0, NaN, 1]), /three finite numbers/);
  assert.throws(() => normals.copyNormal(mesh, { corner: 4 }), /0 to 3/);
  assert.throws(() => normals.flipNormals(mesh, { faces: [0] }, { smoothAngle: 200 }), /degrees from 0 to 180/);
});

test('the same call twice gives the same bytes', () => {
  const run = () => normals.smoothNormals(box234(), { faces: [0, 1, 2] }, { factor: 0.7, iterations: 5 }).mesh.attributes.corner.normal.data;
  assert.deepEqual(Buffer.from(run().buffer), Buffer.from(run().buffer));
});

const PINNED_BOX_DIGEST = '5419e73ffedbb1da94e8158a3992b3df3ec912e0da8a9f7e8f4b42b1af22a172';

test('the default smooth angle matches the recipe default', async () => {
  const { MESH_SMOOTH_ANGLE_DEFAULT } = await import('../src/agent-scene-capabilities.js');
  assert.equal(normals.MESH_SMOOTH_ANGLE_DEFAULT, MESH_SMOOTH_ANGLE_DEFAULT);
});

function quadWithStoredNormals(normalData) {
  return createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 4]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3]),
    attributes: { corner: { normal: { data: Float32Array.from(normalData), size: 3 } } },
  });
}

test('flipNormals leaves the stored normals outside the selection exactly as they were', () => {
  const mesh = quadWithStoredNormals([0, 0, 2, 0, 0, 2, 0, 0, 2, 0, 0, 2]);
  const { mesh: flipped } = normals.flipNormals(mesh, { vertices: [0] });
  assertClose(cornerNormal(flipped, 0), [0, 0, -1], "flipped");
  assert.deepEqual(cornerNormal(flipped, 1), [0, 0, 2]);
});

test('pasteNormal keeps the direction of a tiny or huge vector', () => {
  const mesh = quadWithStoredNormals([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  for (const size of [Number.MIN_VALUE, Number.MAX_VALUE]) {
    const { mesh: pasted, report } = normals.pasteNormal(mesh, { vertices: [0] }, [size, size, 0]);
    assertClose(cornerNormal(pasted, 0), [Math.SQRT1_2, Math.SQRT1_2, 0], `size ${size}`);
    assert.equal(report.fallbackCorners, 0);
  }
});

test('averageNormals by angle counts the reflex corner of an L shaped face as 270 degrees', () => {
  // L face in z = 0 seen counter clockwise from +z, reflex corner at vertex 3 = (1, 1, 0); a +y triangle meets it at 90 degrees.
  const mesh = createMeshData({
    positions: Float32Array.from([0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0, 1, 1, 1, 2, 1, 0]),
    faceOffsets: Uint32Array.from([0, 6, 9]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 3, 6, 2]),
  });
  const { mesh: averaged } = normals.averageNormals(mesh, { vertices: [3] }, { weight: 'angle' });
  const root = Math.sqrt(10);
  assertClose(cornerNormal(averaged, cornersOfVertex(averaged, 3)[0]), [0, 1 / root, 3 / root], 'reflex');
});
