import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { icoSphere, torus } from '../src/geometry.js';
import { applyMeshEdits, createMeshData, evaluateMeshStack, lintMesh, meshFromGeometry } from '../src/mesh.js';
import { retopoMesh } from '../src/mesh-retopo.js';

const MAX_RELATIVE_DEVIATION = 0.02;
const FACE_TOLERANCE = 0.15;

function buildBumpySphere() {
  const smooth = meshFromGeometry(icoSphere(4));
  const positions = Float32Array.from(smooth.positions);
  for (let index = 0; index < positions.length; index += 3) {
    const bump = 1 + 0.08 * Math.sin(5 * positions[index]) * Math.cos(4 * positions[index + 1]) * Math.sin(3 * positions[index + 2]);
    for (let axis = 0; axis < 3; axis++) positions[index + axis] *= bump;
  }
  return createMeshData({ positions, faceOffsets: smooth.faceOffsets, cornerVertices: smooth.cornerVertices });
}

const SOURCES = {
  'bumpy sphere': buildBumpySphere,
  torus: () => meshFromGeometry(torus(0.25, 48, 24)),
};

for (const [name, build] of Object.entries(SOURCES)) {
  for (const targetFaces of [500, 1500]) {
    test(`retopo turns a ${name} into closed quads within 15% of ${targetFaces} faces`, () => {
      const { mesh, report } = retopoMesh(build(), { targetFaces });
      assert.ok(Math.abs(mesh.faceCount - targetFaces) <= FACE_TOLERANCE * targetFaces, `${mesh.faceCount} faces for a target of ${targetFaces}`);
      assert.equal(report.quadShare, 1);
      assert.equal(report.faces, mesh.faceCount);
      const lint = lintMesh(mesh);
      assert.equal(lint.ok, true, JSON.stringify(lint.problems));
      assert.equal(lint.parts.closed, lint.parts.count);
      assert.ok(report.relativeDeviation < MAX_RELATIVE_DEVIATION, `relative deviation ${report.relativeDeviation}`);
      assert.ok(report.topologyScore > 0 && report.quadQuality.maxAspect > 0);
    });
  }
}

test('retopo gives the same bytes twice', () => {
  const first = retopoMesh(buildBumpySphere(), { targetFaces: 500 }).mesh;
  const second = retopoMesh(buildBumpySphere(), { targetFaces: 500 }).mesh;
  assert.deepEqual(Buffer.from(first.positions.buffer), Buffer.from(second.positions.buffer));
  assert.deepEqual(first.cornerVertices, second.cornerVertices);
});

test('relaxing changes the vertices and keeps them on the source surface', () => {
  const source = buildBumpySphere();
  const unrelaxed = retopoMesh(source, { targetFaces: 500, relaxIterations: 0 });
  const relaxed = retopoMesh(source, { targetFaces: 500, relaxIterations: 6 });
  assert.notDeepEqual(Buffer.from(unrelaxed.mesh.positions.buffer), Buffer.from(relaxed.mesh.positions.buffer));
  assert.ok(relaxed.report.relativeDeviation < MAX_RELATIVE_DEVIATION);
});

test('retopo errors name the field and what to pass', () => {
  const source = buildBumpySphere();
  assert.throws(() => retopoMesh(source, { targetFaces: 2 }), /targetFaces was 2; pass a whole number from 6/);
  assert.throws(() => retopoMesh(source, { targetFaces: 500, mode: 'voxel' }), /mode was "voxel"; pass one of sharp, soup/);
  assert.throws(() => retopoMesh(source, { targetFaces: 500, relaxIterations: 99 }), /relaxIterations/);
});

test('a target the remesh grid cannot reach throws instead of returning the wrong size', () => {
  assert.throws(() => retopoMesh(buildBumpySphere(), { targetFaces: 6 }), /could not land within 15%/);
});

test('retopo runs as a mesh edit and as a stack node', () => {
  const source = buildBumpySphere();
  const edited = applyMeshEdits(source, [{ op: 'retopo', targetFaces: 500 }]);
  assert.ok(Math.abs(edited.mesh.faceCount - 500) <= 75);
  assert.equal(edited.results[0].quadShare, 1);
  assert.throws(() => applyMeshEdits(source, [{ op: 'retopo' }]), /targetFaces/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'retopo', targetFaces: 500, mode: 'voxel' }]), /mode/);
  const stacked = evaluateMeshStack(source, [{ op: 'retopo', targetFaces: 500 }]);
  assert.equal(stacked.mesh.faceCount, edited.mesh.faceCount);
});
