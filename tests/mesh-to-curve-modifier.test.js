import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { MESH_MODIFIER_NOTES } from '../src/agent-scene-capabilities.js';
import { applyMeshEdits, createMeshData, meshEdgesToSplines, meshFromGeometry, normalizeMeshEdits } from '../src/mesh.js';
import { MODIFIER_OPERATIONS } from '../src/mesh-operations.js';
import { curveSet } from '../src/modeling.js';

const SWEEP = { radius: 0.03, radialSegments: 6, resolution: 2 };

function cube() {
  return meshFromGeometry(box(0, 1));
}

// A pillar without its top: the open rim is one closed loop whose vertices carry the group "rim".
function pillarWithRim() {
  const full = cube();
  const topFace = Array.from({ length: full.faceCount }, (unused, face) => face).find(face => {
    const corners = Array.from(full.cornerVertices.subarray(full.faceOffsets[face], full.faceOffsets[face + 1]));
    return corners.every(vertex => full.positions[vertex * 3 + 1] > 0);
  });
  const offsets = [0];
  const corners = [];
  for (let face = 0; face < full.faceCount; face++) {
    if (face === topFace) continue;
    corners.push(...full.cornerVertices.subarray(full.faceOffsets[face], full.faceOffsets[face + 1]));
    offsets.push(corners.length);
  }
  const weights = Float32Array.from({ length: full.vertexCount }, (unused, vertex) => (full.positions[vertex * 3 + 1] > 0 ? 1 : 0));
  return createMeshData({
    positions: full.positions,
    faceOffsets: Uint32Array.from(offsets),
    cornerVertices: Uint32Array.from(corners),
    attributes: { point: { 'group:rim': { data: weights, size: 1 } } },
  });
}

function toCurve(mesh, edit, limits) {
  return applyMeshEdits(mesh, [{ op: 'to_curve', ...edit }], limits);
}

function assertSameSweep(mesh, selection) {
  const expected = curveSet(meshEdgesToSplines(mesh, selection), SWEEP);
  const { mesh: made } = toCurve(mesh, { edges: selection, ...SWEEP });
  assert.deepEqual(Array.from(made.positions), Array.from(expected.positions));
  assert.deepEqual(Array.from(made.cornerVertices), Array.from(expected.indices));
}

test('to_curve is a registered modifier with a notes row', () => {
  assert.ok(MODIFIER_OPERATIONS.to_curve);
  assert.match(MESH_MODIFIER_NOTES.to_curve, /edge loops/);
});

test('an edge rule on a cube builds the splines meshEdgesToSplines finds, swept', () => {
  assertSameSweep(cube(), { angle: 30 });
  const { results } = toCurve(cube(), { edges: { angle: 30 }, ...SWEEP });
  assert.equal(results[0].splines, meshEdgesToSplines(cube(), { angle: 30 }).length);
});

test('a vertex group and an edge list build the same sweep as the library call', () => {
  const pillar = pillarWithRim();
  assertSameSweep(pillar, { group: 'rim', minWeight: 0.5 });
  assertSameSweep(pillar, { edges: [0, 1, 2] });
});

test('a closed loop stays one closed spline in the sweep', () => {
  const pillar = pillarWithRim();
  const splines = meshEdgesToSplines(pillar, { open: true });
  assert.equal(splines.length, 1);
  assert.equal(splines[0].closed, true);
  const closed = toCurve(pillar, { edges: { open: true }, ...SWEEP });
  const openChain = curveSet([{ ...splines[0], closed: false }], SWEEP);
  assert.equal(closed.results[0].splines, 1);
  assert.notEqual(closed.mesh.vertexCount, openChain.positions.length / 3, 'a closed sweep has no end caps');
});

test('the same recipe gives the same bytes and validation errors say what to pass', () => {
  const first = toCurve(cube(), { edges: { angle: 30 }, ...SWEEP }).mesh;
  const second = toCurve(cube(), { edges: { angle: 30 }, ...SWEEP }).mesh;
  assert.deepEqual(Array.from(first.positions), Array.from(second.positions));
  assert.throws(() => normalizeMeshEdits([{ op: 'to_curve' }]), /edits\[0\]\.edges.*edge rule/);
  assert.throws(() => normalizeMeshEdits([{ op: 'to_curve', edges: [1] }]), /edits\[0\]\.edges/);
  assert.throws(() => toCurve(cube(), { edges: { open: true } }), /to_curve edges: .*matches no edge/);
  assert.throws(() => toCurve(cube(), { edges: { angle: 30 }, radius: -1 }), /radius/);
  assert.throws(() => toCurve(cube(), { edges: { angle: 30 }, ...SWEEP }, { maxVertices: 20, maxFaces: 100000 }), /vertices|exceed|budget|limit/i);
});
