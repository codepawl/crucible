import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { cubeMesh, prismMesh } from './support/inset-shapes.mjs';
import { createMeshData } from '../src/mesh-data.js';
import { editMesh, meshData } from '../src/mesh-edit.js';
import { insetRegion, insetIndividual } from '../src/mesh-ops.js';
import { applyMeshEdits } from '../src/mesh-recipe.js';
import { triangulateFaces } from '../src/mesh-restructure.js';
import { trisToQuads } from '../src/mesh-reshape.js';

const CELL = 4;
const TOLERANCE = 1e-5;

// size x size quads, each CELL wide, lying in z = 0 and wound counter-clockwise seen from +z.
function gridMesh(size) {
  const positions = [];
  for (let row = 0; row <= size; row++) for (let column = 0; column <= size; column++) positions.push(column * CELL, row * CELL, 0);
  const offsets = [0];
  const corners = [];
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const base = row * (size + 1) + column;
      corners.push(base, base + 1, base + size + 2, base + size + 1);
      offsets.push(corners.length);
    }
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(offsets), cornerVertices: Uint32Array.from(corners) });
}

function polygonMesh(points, faces, extra = {}) {
  const offsets = [0];
  const corners = [];
  for (const face of faces) {
    corners.push(...face);
    offsets.push(corners.length);
  }
  return createMeshData({ positions: Float32Array.from(points.flat()), faceOffsets: Uint32Array.from(offsets), cornerVertices: Uint32Array.from(corners), ...extra });
}

function digest(mesh) {
  const hash = createHash('sha256');
  for (const array of [mesh.positions, mesh.faceOffsets, mesh.cornerVertices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  return hash.digest('hex').slice(0, 16);
}

const allFaces = mesh => new Uint8Array(mesh.faceCount).fill(1);

function onlyFace(mesh, face) {
  const mask = new Uint8Array(mesh.faceCount);
  mask[face] = 1;
  return mask;
}

function capPoints(edit, result) {
  return result.capFaces.flatMap(face => edit.faceVertices(face)).map(vertex => Array.from(edit.vertexPosition(vertex)));
}

function assertHasPoint(points, expected, message) {
  const found = points.some(point => point.every((value, axis) => Math.abs(value - expected[axis]) < TOLERANCE));
  assert.ok(found, `${message ?? 'point'} ${JSON.stringify(expected)} not in ${JSON.stringify(points)}`);
}

function insetCenter(options) {
  const mesh = gridMesh(3);
  const edit = editMesh(mesh);
  const result = insetRegion(edit, onlyFace(mesh, 4), options);
  return { edit, result, points: capPoints(edit, result) };
}

test('default inset, triangulate and tris to quads keep the output recorded from origin/main', () => {
  const mesh = gridMesh(3);
  const region = editMesh(mesh);
  insetRegion(region, allFaces(mesh), { thickness: 1, depth: 0.5 });
  assert.equal(digest(meshData(region)), '55db93574e550af5');
  const individual = editMesh(mesh);
  insetIndividual(individual, allFaces(mesh), { thickness: 1 });
  assert.equal(digest(meshData(individual)), '0cc089db4bea724f');
  const middle = editMesh(mesh);
  insetRegion(middle, onlyFace(mesh, 4), { thickness: 1 });
  assert.equal(digest(meshData(middle)), '3fddfb5440741bab');
  const triangles = triangulateFaces(mesh).mesh;
  assert.equal(digest(triangles), '374685c37e6edfde');
  assert.equal(digest(trisToQuads(triangles, allFaces(triangles)).mesh), 'fe5db6d08be18e27');
});

test('inset relative scales the thickness by the size of the face', () => {
  const { points, result } = insetCenter({ thickness: 0.25, relative: true });
  for (const corner of [[5, 5, 0], [7, 5, 0], [7, 7, 0], [5, 7, 0]]) assertHasPoint(points, corner, 'relative cap corner');
  assert.ok(Math.abs(result.thickness - 0.25) < 1e-9, `reported thickness ${result.thickness} is in the units the caller passed`);
  const plain = insetCenter({ thickness: 0.25 });
  assertHasPoint(plain.points, [4.25, 4.25, 0], 'absolute cap corner');
});

test('inset even false moves a corner by the thickness along the bisector instead of the thickness across each edge', () => {
  const { points } = insetCenter({ thickness: 1, even: false });
  const slide = Math.SQRT1_2;
  assertHasPoint(points, [4 + slide, 4 + slide, 0], 'uneven corner');
  assertHasPoint(insetCenter({ thickness: 1 }).points, [5, 5, 0], 'even corner');
});

test('inset outset keeps the faces and pushes their border out into the neighbours', () => {
  const { points, edit } = insetCenter({ thickness: 1, outset: true });
  for (const corner of [[4, 4, 0], [8, 4, 0], [8, 8, 0], [4, 8, 0]]) assertHasPoint(points, corner, 'outset cap stays');
  const everything = [];
  for (let vertex = 0; vertex < edit.vertices.count; vertex++) if (edit.vertices.isLive(vertex)) everything.push(Array.from(edit.vertexPosition(vertex)));
  for (const corner of [[3, 3, 0], [9, 3, 0], [9, 9, 0], [3, 9, 0]]) assertHasPoint(everything, corner, 'outset rim corner');
});

test('inset boundary false leaves open border edges in place and slides their corners along them', () => {
  const mesh = gridMesh(3);
  const edit = editMesh(mesh);
  const result = insetRegion(edit, onlyFace(mesh, 0), { thickness: 1, boundary: false });
  const points = capPoints(edit, result);
  for (const corner of [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]]) assertHasPoint(points, corner, 'boundary false cap corner');
  assert.equal(result.sideFaces.length, 2, 'only the two inner border edges get a rim face');
  const open = editMesh(mesh);
  const normal = insetRegion(open, onlyFace(mesh, 0), { thickness: 1 });
  assert.equal(normal.sideFaces.length, 4);
  assertHasPoint(capPoints(open, normal), [1, 1, 0], 'boundary true cap corner');
});

test('inset boundary false on faces with no inner border says what to pass', () => {
  const mesh = gridMesh(1);
  assert.throws(() => insetRegion(editMesh(mesh), allFaces(mesh), { thickness: 1, boundary: false }), /boundary false.*boundary true/);
});

test('inset edgeRail slides a corner along the region edge that leaves it', () => {
  const mesh = polygonMesh([[0, 0, 0], [4, 0, 0], [8, 0, 0], [0, 4, 0], [6, 4, 0], [8, 4, 0]], [[0, 1, 4, 3], [1, 2, 5, 4]]);
  const railed = editMesh(mesh);
  const railPoints = capPoints(railed, insetRegion(railed, allFaces(mesh), { thickness: 1, edgeRail: true }));
  assertHasPoint(railPoints, [4.5, 1, 0], 'bottom seam corner');
  assertHasPoint(railPoints, [5.5, 3, 0], 'top seam corner');
  const plain = editMesh(mesh);
  const plainPoints = capPoints(plain, insetRegion(plain, allFaces(mesh), { thickness: 1 }));
  assertHasPoint(plainPoints, [4, 1, 0], 'bottom seam corner without a rail');
});

test('inset options reject a value that is not true or false and name the option', () => {
  const mesh = gridMesh(2);
  for (const option of ['boundary', 'relative', 'outset', 'edgeRail', 'even']) {
    assert.throws(() => insetRegion(editMesh(mesh), allFaces(mesh), { thickness: 1, [option]: 'yes' }), new RegExp(`inset ${option} is "yes"; pass true or false`));
  }
  assert.throws(() => applyMeshEdits(mesh, [{ op: 'inset_region', select: { all: true }, thickness: 1, outset: 1 }]), /outset/);
});

test('inset options reach the recipe edit', () => {
  const mesh = gridMesh(3);
  const { mesh: edited } = applyMeshEdits(mesh, [{ op: 'inset_region', select: { faces: [4] }, thickness: 0.25, relative: true }]);
  const direct = editMesh(mesh);
  insetRegion(direct, onlyFace(mesh, 4), { thickness: 0.25, relative: true });
  assert.equal(digest(edited), digest(meshData(direct)));
});

function quadOf(points) {
  return polygonMesh(points, [[0, 1, 2, 3]]);
}

const triangleVertices = mesh => Array.from({ length: mesh.faceCount }, (_, face) => Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1])));

function twiceArea(mesh, vertices) {
  const [first, second, third] = vertices.map(vertex => Array.from(mesh.positions.subarray(vertex * 3, vertex * 3 + 3)));
  return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0]);
}

test('triangulate quadMethod fixed, alternate and shortest pick their diagonal', () => {
  const mesh = quadOf([[0, 0, 0], [4, 0, 0], [4, 4, 0], [1, 3, 0]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh, { quadMethod: 'fixed' }).mesh), [[0, 1, 2], [0, 2, 3]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh, { quadMethod: 'alternate' }).mesh), [[0, 1, 3], [1, 2, 3]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh, { quadMethod: 'shortest' }).mesh), [[0, 1, 3], [1, 2, 3]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh).mesh), triangleVertices(triangulateFaces(mesh, { quadMethod: 'shortest' }).mesh));
});

test('triangulate quadMethod beauty takes the diagonal that keeps the smallest angle largest', () => {
  const mesh = quadOf([[0, 0, 0], [4, 0, 0], [5, 1, 0], [1, 1, 0]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh, { quadMethod: 'fixed' }).mesh), [[0, 1, 2], [0, 2, 3]]);
  assert.deepEqual(triangleVertices(triangulateFaces(mesh, { quadMethod: 'beauty' }).mesh), [[0, 1, 3], [1, 2, 3]]);
});

test('triangulate of a concave quad never leaves a flipped triangle whatever the method', () => {
  const mesh = quadOf([[0, 0, 0], [4, 0, 0], [1, 1, 0], [0, 4, 0]]);
  for (const quadMethod of ['fixed', 'alternate', 'shortest', 'beauty']) {
    const triangles = triangleVertices(triangulateFaces(mesh, { quadMethod }).mesh);
    const areas = triangles.map(vertices => twiceArea(mesh, vertices));
    assert.ok(areas.every(area => area > 0), `${quadMethod} flipped a triangle: ${areas}`);
    assert.equal(areas.reduce((total, area) => total + area, 0), 8, `${quadMethod} areas add up to the quad`);
  }
});

// An L: corner 0 at the reflex end, so a fan from corner 0 would fold.
const L_SHAPE = [[2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0], [0, 0, 0], [2, 0, 0]];

test('triangulate ngonMethod earClip and fan cover an L-shaped face without flipped or overlapping triangles', () => {
  const mesh = polygonMesh(L_SHAPE, [[0, 1, 2, 3, 4, 5]]);
  for (const ngonMethod of ['earClip', 'fan', 'beauty']) {
    const triangles = triangleVertices(triangulateFaces(mesh, { ngonMethod }).mesh);
    assert.equal(triangles.length, 4, ngonMethod);
    const areas = triangles.map(vertices => twiceArea(mesh, vertices));
    assert.ok(areas.every(area => area > 0), `${ngonMethod} flipped a triangle: ${areas}`);
    assert.equal(areas.reduce((total, area) => total + area, 0), 6, `${ngonMethod} areas add up to the L, area 3`);
  }
});

test('triangulate ngonMethod fan fans from the first corner that sees the whole face', () => {
  const mesh = polygonMesh(L_SHAPE, [[0, 1, 2, 3, 4, 5]]);
  const fan = triangleVertices(triangulateFaces(mesh, { ngonMethod: 'fan' }).mesh);
  assert.ok(fan.every(vertices => vertices.includes(1)), `every triangle shares the reflex corner: ${JSON.stringify(fan)}`);
  const convex = polygonMesh([[0, 0, 0], [2, 0, 0], [3, 1, 0], [2, 2, 0], [0, 2, 0]], [[0, 1, 2, 3, 4]]);
  assert.deepEqual(triangleVertices(triangulateFaces(convex, { ngonMethod: 'fan' }).mesh), [[0, 1, 2], [0, 2, 3], [0, 3, 4]]);
});

test('triangulate methods reject a name that is not offered and list the choices', () => {
  const mesh = quadOf([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]);
  assert.throws(() => triangulateFaces(mesh, { quadMethod: 'diagonal' }), /quadMethod is "diagonal"; pass one of fixed, alternate, shortest, beauty/);
  assert.throws(() => triangulateFaces(mesh, { ngonMethod: 'zigzag' }), /ngonMethod is "zigzag"; pass one of fan, earClip, beauty/);
  assert.throws(() => applyMeshEdits(mesh, [{ op: 'triangulate', quadMethod: 'diagonal' }]), /quadMethod/);
});

test('triangulate edit carries the methods', () => {
  const mesh = quadOf([[0, 0, 0], [4, 0, 0], [4, 4, 0], [1, 3, 0]]);
  const { mesh: fixed } = applyMeshEdits(mesh, [{ op: 'triangulate', quadMethod: 'fixed' }]);
  assert.deepEqual(triangleVertices(fixed), [[0, 1, 2], [0, 2, 3]]);
});

// Two triangles that join into the parallelogram (0,0) (4,0) (5,2) (1,2); its corners are 63.4 and 116.6 degrees.
const PAIR = [[[0, 0, 0], [4, 0, 0], [5, 2, 0], [1, 2, 0]], [[0, 1, 2], [0, 2, 3]]];

test('tris to quads shapeAngle refuses a quad with a corner wider than it', () => {
  const mesh = polygonMesh(...PAIR);
  assert.equal(trisToQuads(mesh, allFaces(mesh)).joinedPairs, 1);
  assert.equal(trisToQuads(mesh, allFaces(mesh), { shapeAngle: 120 }).joinedPairs, 1);
  assert.throws(() => trisToQuads(mesh, allFaces(mesh), { shapeAngle: 100 }), /No two adjacent selected triangles/);
  assert.throws(() => trisToQuads(mesh, allFaces(mesh), { shapeAngle: 200 }), /shapeAngle is 200; pass degrees from 0 to 180/);
});

test('tris to quads compareSeam and compareSharp keep triangles apart across a marked edge', () => {
  const mesh = polygonMesh(...PAIR);
  for (const flag of ['seam', 'sharp']) {
    const marked = applyMeshEdits(mesh, [{ op: 'mark_edge', edges: { all: true }, [flag]: true }]).mesh;
    const compare = `compare${flag === 'seam' ? 'Seam' : 'Sharp'}`;
    assert.equal(applyMeshEdits(marked, [{ op: 'tris_to_quads', select: { all: true } }]).mesh.faceCount, 1, `${flag} ignored by default`);
    assert.throws(() => applyMeshEdits(marked, [{ op: 'tris_to_quads', select: { all: true }, [compare]: true }]), /No two adjacent selected triangles/, compare);
    assert.equal(applyMeshEdits(mesh, [{ op: 'tris_to_quads', select: { all: true }, [compare]: true }]).mesh.faceCount, 1, `${compare} with no mark joins`);
  }
});

test('tris to quads compareMaterial keeps triangles of two material slots apart', () => {
  const slots = Uint8Array.from([0, 1]);
  const mesh = polygonMesh(...PAIR, { attributes: { face: { material_slot: { data: slots, size: 1 } } } });
  assert.equal(trisToQuads(mesh, allFaces(mesh)).joinedPairs, 1);
  assert.throws(() => trisToQuads(mesh, allFaces(mesh), { compareMaterial: true }), /No two adjacent selected triangles/);
  const same = polygonMesh(...PAIR, { attributes: { face: { material_slot: { data: Uint8Array.from([1, 1]), size: 1 } } } });
  assert.equal(trisToQuads(same, allFaces(same), { compareMaterial: true }).joinedPairs, 1);
  assert.throws(() => trisToQuads(mesh, allFaces(mesh), { compareMaterial: 'yes' }), /compareMaterial is "yes"; pass true or false/);
});

const FLOOR_RATIO = 0.04;

// Signed area of every live face of a mesh lying in z = 0 and wound toward +z: negative means the face flipped.
function signedAreas(edit) {
  const areas = [];
  for (let face = 0; face < edit.faces.count; face++) {
    if (!edit.faces.isLive(face)) continue;
    const points = edit.faceVertices(face).map(vertex => edit.vertexPosition(vertex));
    let twice = 0;
    points.forEach((point, index) => {
      const next = points[(index + 1) % points.length];
      twice += point[0] * next[1] - next[0] * point[1];
    });
    areas.push(twice / 2);
  }
  return areas;
}

// The floor: no face of the grid may keep less than 4 percent of a whole cell, and none may flip.
function assertNoFlippedOrCollapsedFace(edit, label) {
  const smallest = Math.min(...signedAreas(edit));
  assert.ok(smallest > 0, `${label}: a face flipped or collapsed, smallest signed area ${smallest}`);
  assert.ok(smallest >= FLOOR_RATIO * CELL * CELL, `${label}: smallest face area ${smallest} is below the floor`);
}

test('outset is limited so the neighbouring faces keep their direction and a small area, and reports clamped', () => {
  for (const thickness of [6, 3.9]) {
    const mesh = gridMesh(3);
    const edit = editMesh(mesh);
    const result = insetRegion(edit, onlyFace(mesh, 4), { thickness, outset: true });
    assert.equal(result.clamped, true, `outset ${thickness} clamped`);
    assert.ok(result.thickness < CELL && result.thickness > 0, `outset ${thickness} used ${result.thickness}`);
    assertNoFlippedOrCollapsedFace(edit, `outset ${thickness}`);
  }
  const mesh = gridMesh(3);
  const gentle = insetRegion(editMesh(mesh), onlyFace(mesh, 4), { thickness: 1, outset: true });
  assert.equal(gentle.clamped, false, 'an outset that fits is not clamped');
  assert.equal(gentle.thickness, 1);
});

test('outset with individual faces that share an edge is refused, and faces that do not touch still work', () => {
  const mesh = gridMesh(3);
  const edit = editMesh(mesh);
  const mask = new Uint8Array(mesh.faceCount);
  mask[4] = 1;
  mask[5] = 1;
  assert.throws(() => insetIndividual(edit, mask, { thickness: 0.5, outset: true }), /faces 4 and 5: they share an edge/);
  const apart = new Uint8Array(mesh.faceCount);
  apart[0] = 1;
  apart[8] = 1;
  const result = insetIndividual(editMesh(mesh), apart, { thickness: 0.5, outset: true });
  assert.equal(result.clamped, false);
});

test('inset thickness of 0 or below says the thickness must be above 0', () => {
  for (const thickness of [0, -1]) {
    const mesh = gridMesh(3);
    assert.throws(() => insetRegion(editMesh(mesh), onlyFace(mesh, 4), { thickness }), /thickness must be above 0/, String(thickness));
    assert.throws(() => insetIndividual(editMesh(mesh), onlyFace(mesh, 4), { thickness }), /thickness must be above 0/, String(thickness));
  }
});

test('default inset on a closed mesh matches the output recorded from origin/main', () => {
  const cube = cubeMesh(createMeshData);
  const grid = cubeMesh(createMeshData, 2);
  const prism = prismMesh(createMeshData);
  const run = (operation, mesh, faces) => {
    const edit = editMesh(mesh);
    const mask = new Uint8Array(mesh.faceCount);
    for (const face of faces ?? mask.keys()) mask[face] = 1;
    operation(edit, mask, { thickness: 0.5 });
    return digest(meshData(edit));
  };
  const recipe = applyMeshEdits(cube, [{ op: 'inset_region', select: { all: true }, thickness: 0.5 }]).mesh;
  assert.equal(recipe.faceCount, 6, 'every face selected on a closed mesh has no border and still succeeds');
  assert.equal(digest(recipe), 'fcb16515d59eeec5');
  assert.equal(run(insetIndividual, cube), 'a028c0fdfc1fd970');
  assert.equal(run(insetRegion, cube, [0]), '3c51a6836f6acb8f');
  assert.equal(run(insetIndividual, cube, [0]), '3c51a6836f6acb8f');
  assert.equal(run(insetRegion, grid), '3764ba3a92728344');
  assert.equal(run(insetIndividual, grid), 'd6067e68f34662aa');
  assert.equal(run(insetRegion, prism, [0]), 'c498ca106334f9ce');
  assert.equal(run(insetIndividual, prism, [0]), 'c498ca106334f9ce');
});

test('tris to quads names the option that blocked every pair', () => {
  const mesh = polygonMesh(...PAIR);
  assert.throws(() => trisToQuads(mesh, allFaces(mesh), { shapeAngle: 100 }), /Blocked by shapeAngle 100/);
  const marked = applyMeshEdits(mesh, [{ op: 'mark_edge', edges: { all: true }, seam: true }]).mesh;
  assert.throws(() => trisToQuads(marked, allFaces(marked), { compareSeam: true }), /Blocked by compareSeam/);
});
