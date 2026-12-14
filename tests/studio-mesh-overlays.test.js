import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh.js';
import { faceNormals } from '../src/mesh-normals.js';
import { markEdges } from '../src/mesh-hard-surface.js';
import { lintMeshWithValues } from '../src/mesh-lint-values.js';
import {
  FACE_TINT_LIMIT,
  NORMAL_LENGTH_SHARES,
  createOverlaySettings,
  facesToTint,
  inwardFaces,
  markedEdges,
  sharpLegend,
  visibleTints,
  viewerInMeshSpace,
  meshStatistics,
  normalLines,
  problemSummary,
  sampledIndices,
  selectionStatistics,
} from '../src/studio-mesh-overlays.js';
import { registeredStudioMenuEntries } from '../src/studio-registry.js';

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
const reversed = faces => faces.map(face => [...face].reverse());

function memoryStorage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
}

test('an outward cube has no inward face, a turned inside out cube has six', () => {
  assert.deepEqual([...inwardFaces(build(CUBE_POSITIONS, CUBE_FACES))], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...inwardFaces(build(CUBE_POSITIONS, reversed(CUBE_FACES)))], [1, 1, 1, 1, 1, 1]);
});

test('one face wound against its neighbours is the only inward face', () => {
  const faces = CUBE_FACES.map((face, index) => (index === 3 ? [...face].reverse() : face));
  assert.deepEqual([...inwardFaces(build(CUBE_POSITIONS, faces))], [0, 0, 0, 1, 0, 0]);
});

test('an inside out part is flagged while the outward part beside it is not', () => {
  const moved = CUBE_POSITIONS.map(([x, y, z]) => [x + 5, y, z]);
  const mesh = build([...CUBE_POSITIONS, ...moved], [...CUBE_FACES, ...reversed(CUBE_FACES).map(face => face.map(vertex => vertex + 8))]);
  assert.deepEqual([...inwardFaces(mesh)], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
});

test('normal lines start at the face centre, follow the normal and scale with the size of the mesh', () => {
  const mesh = build(CUBE_POSITIONS, CUBE_FACES);
  const { lines, length, sampled } = normalLines(mesh, { lengthShare: 0.1 });
  assert.equal(sampled, false);
  assert.equal(lines.length, 6);
  assert.ok(Math.abs(length - Math.sqrt(3) * 0.1) < 1e-6);
  assert.deepEqual(lines[0].from, [0.5, 0.5, 0]);
  assert.ok(Math.abs(lines[0].to[2] - -length) < 1e-6, 'the first face looks down -Z');
  const bigger = build(CUBE_POSITIONS.map(point => point.map(value => value * 4)), CUBE_FACES);
  assert.ok(Math.abs(normalLines(bigger, { lengthShare: 0.1 }).length - length * 4) < 1e-5);
});

test('a mesh past the cap draws a sample and says so', () => {
  assert.deepEqual(sampledIndices(5, 10), [0, 1, 2, 3, 4]);
  const picked = sampledIndices(100000, 2500);
  assert.equal(picked.length, 2500);
  assert.equal(new Set(picked).size, 2500);
  const grid = build([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], Array.from({ length: 30 }, () => [0, 1, 2, 3]));
  const capped = normalLines(grid, { limit: 10 });
  assert.equal(capped.lines.length, 10);
  assert.equal(capped.total, 30);
  assert.equal(capped.sampled, true);
});

test('the tint keeps every inward face before it samples the rest', () => {
  const inward = new Uint8Array(10000);
  inward[7777] = 1;
  inward[4] = 1;
  const { faces, sampled, total } = facesToTint(inward);
  assert.equal(faces.length, FACE_TINT_LIMIT);
  assert.equal(total, 10000);
  assert.equal(sampled, true);
  assert.ok(faces.includes(7777) && faces.includes(4));
});

test('statistics count the whole object and the selection by mode', () => {
  const mesh = build(CUBE_POSITIONS, CUBE_FACES);
  assert.deepEqual(meshStatistics(mesh), { vertices: 8, edges: 12, faces: 6, triangles: 0, quads: 6, others: 0 });
  assert.deepEqual(selectionStatistics(mesh, { mode: 'vertex', indices: [0, 1, 2, 3] }), { vertices: 4, edges: 4, faces: 1, triangles: 0, quads: 1, others: 0 });
  assert.deepEqual(selectionStatistics(mesh, { mode: 'face', indices: [0, 2] }), { vertices: 6, edges: 7, faces: 2, triangles: 0, quads: 2, others: 0 });
  assert.deepEqual(selectionStatistics(mesh, { mode: 'edge', indices: [0] }).vertices, 2);
  const mixed = build([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 0], [2, 1, 0], [1.5, 2, 0]], [[0, 1, 2], [0, 2, 3], [1, 4, 5, 2]]);
  assert.deepEqual(meshStatistics(mixed), { vertices: 7, edges: 8, faces: 3, triangles: 2, quads: 1, others: 0 });
});

test('seam and sharp marks are read from the edge columns', () => {
  const mesh = build(CUBE_POSITIONS, CUBE_FACES);
  assert.deepEqual(markedEdges(mesh), { seams: [], sharps: [], allSharp: false });
  const mask = new Uint8Array(mesh.edgeCount);
  mask[0] = 1;
  mask[3] = 1;
  const seamed = markEdges(mesh, mask, { seam: true }).mesh;
  const sharpened = markEdges(seamed, Uint8Array.from(mask, (flag, edge) => (edge === 3 ? 1 : 0)), { sharp: true }).mesh;
  assert.deepEqual(markedEdges(sharpened), { seams: [0, 3], sharps: [3], allSharp: false });
});

test('the problem summary lists only what is wrong, from the lint values', () => {
  const clean = lintMeshWithValues(build(CUBE_POSITIONS, CUBE_FACES), { topology: false }).values;
  assert.deepEqual(problemSummary(clean), { total: 0, parts: [] });
  const open = lintMeshWithValues(build(CUBE_POSITIONS, CUBE_FACES.slice(0, 5)), { topology: false }).values;
  assert.deepEqual(problemSummary(open), { total: 4, parts: ['4 open edges'] });
  const inside = lintMeshWithValues(build(CUBE_POSITIONS, reversed(CUBE_FACES)), { topology: false }).values;
  assert.deepEqual(problemSummary(inside), { total: 1, parts: ['1 inverted part'] });
});

test('the toggles start off, persist, and refuse a name or value that does not exist', () => {
  const storage = memoryStorage();
  const settings = createOverlaySettings(storage);
  assert.deepEqual(settings.snapshot(), { faceOrientation: false, normals: false, statistics: false, marks: false, normalLength: 'medium' });
  let notified = 0;
  settings.subscribe(() => { notified++; });
  settings.set('normals', true);
  settings.set('normalLength', 'long');
  assert.equal(notified, 2);
  const reopened = createOverlaySettings(storage);
  assert.equal(reopened.get('normals'), true);
  assert.equal(reopened.get('normalLength'), 'long');
  assert.equal(reopened.get('marks'), false);
  assert.throws(() => settings.set('wireframe', true), /Unknown mesh overlay "wireframe"/);
  assert.throws(() => settings.set('normals', 'yes'), /true or false/);
  assert.throws(() => settings.set('normalLength', 'huge'), /short, medium, long/);
  assert.deepEqual(Object.keys(NORMAL_LENGTH_SHARES), ['short', 'medium', 'long']);
  assert.deepEqual(Object.values(NORMAL_LENGTH_SHARES), [0.04, 0.08, 0.16]);
  assert.equal(createOverlaySettings(null).get('statistics'), false);
});

test('the View menu carries the four toggles and the normal length', () => {
  const labels = registeredStudioMenuEntries('view').map(entry => entry.label);
  for (const label of ['Face orientation', 'Normals', 'Mesh statistics', 'Seams and sharp edges', 'Normal length']) {
    assert.ok(labels.includes(label), `${label} is registered in the View menu`);
  }
});

const CAMERA_OUTSIDE = { eye: [3, 3, 3], target: [0.5, 0.5, 0.5], projection: 'perspective' };
// From (3, 3, 3) the cube's faces at x = 1, y = 1 and z = 1 are the near ones: faces 3, 4 and 1.
const NEAR_FACES = [1, 3, 4];

function tintsSeenFrom(faces, camera = CAMERA_OUTSIDE) {
  const mesh = build(CUBE_POSITIONS, faces);
  const inward = inwardFaces(mesh);
  const all = Array.from({ length: mesh.faceCount }, (_, face) => face);
  return visibleTints(mesh, faceNormals(mesh).normals, inward, all, viewerInMeshSpace(camera, null));
}

test('an outward cube seen from outside is green on its three near faces and has no red', () => {
  assert.deepEqual(tintsSeenFrom(CUBE_FACES), { front: NEAR_FACES, back: [] });
});

test('one flipped face on the near side is red, with no hole in the green', () => {
  const faces = CUBE_FACES.map((face, index) => (index === 3 ? [...face].reverse() : face));
  assert.deepEqual(tintsSeenFrom(faces), { front: [1, 4], back: [3] });
});

test('an inside out cube seen from outside is red on its three near faces and not through the model', () => {
  assert.deepEqual(tintsSeenFrom(reversed(CUBE_FACES)), { front: [], back: NEAR_FACES });
});

test('an orthographic view tints by direction, and a camera inside the matrix space is moved into mesh space', () => {
  const ortho = { eye: [3, 3, 3], target: [0.5, 0.5, 0.5], projection: 'orthographic' };
  assert.deepEqual(tintsSeenFrom(CUBE_FACES, ortho), { front: NEAR_FACES, back: [] });
  const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
  const viewer = viewerInMeshSpace({ eye: [13, 3, 3], target: [10.5, 0.5, 0.5], projection: 'perspective' }, moved);
  assert.deepEqual(Array.from(viewer.eye), [3, 3, 3]);
});

test('sharp on every edge is the flat shading and not a mark', () => {
  const mesh = build(CUBE_POSITIONS, CUBE_FACES);
  const everyEdge = markEdges(mesh, new Uint8Array(mesh.edgeCount).fill(1), { sharp: true }).mesh;
  const marks = markedEdges(everyEdge);
  assert.equal(marks.allSharp, true);
  assert.equal(sharpLegend(marks), 'Sharp: all edges (flat shaded)');
  const some = markEdges(mesh, Uint8Array.from({ length: mesh.edgeCount }, (_, edge) => (edge < 2 ? 1 : 0)), { sharp: true }).mesh;
  assert.equal(sharpLegend(markedEdges(some)), 'Sharp 2');
});
