import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSceneGate } from '../packages/linter/index.mjs';
import { box, torus } from '../src/geometry.js';
import { applyMeshEdits, createMeshData, evaluateMeshStack, lintMesh, meshFromGeometry } from '../src/mesh.js';
import { markEdges } from '../src/mesh-hard-surface.js';
import { retopoMesh, setRetopoAccelerator } from '../src/mesh-retopo.js';
import { extractRender } from '../src/mesh-render.js';

function assertManifoldAndClean(mesh, label) {
  const lint = lintMesh(mesh);
  const errors = lint.problems.filter(problem => problem.severity === 'error');
  assert.deepEqual(errors, [], `${label} lintMesh errors: ${JSON.stringify(errors)}`);
  const { geometry } = extractRender(mesh);
  const gate = runSceneGate({ parts: [{ name: label, geometry }] });
  const nonManifold = gate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
  assert.deepEqual(nonManifold, [], `${label} runSceneGate NON_MANIFOLD: ${JSON.stringify(nonManifold)}`);
}

function buildSteppedBlock() {
  const base = meshFromGeometry(box(0, 1));
  return applyMeshEdits(base, [
    { op: 'subdivide', levels: 1, crease: { all: true }, sharpness: 10 },
    { op: 'extrude_face_region', select: { tag: 'top' }, offset: 0.4, name: 'step' },
  ]).mesh;
}

test('setRetopoAccelerator validates input and intercepts retopoMesh synchronously', () => {
  assert.throws(() => setRetopoAccelerator('bad'), TypeError);
  assert.throws(() => setRetopoAccelerator(123), TypeError);

  const source = meshFromGeometry(box(0, 1));
  let capturedOptions = null;
  setRetopoAccelerator((mesh, options) => {
    capturedOptions = options;
    return { mesh };
  });
  try {
    const outcome = retopoMesh(source, { targetFaces: 12, mode: 'quad_flow', relaxIterations: 2, creaseAngle: 42 });
    assert.deepEqual(capturedOptions, { targetFaces: 12, mode: 'quad_flow', relaxIterations: 2, creaseAngle: 42 });
    assert.equal(outcome.report.faces, source.faceCount);
    assert.equal(outcome.report.targetFaces, 12);
    assert.equal(outcome.report.quadShare, 1);
  } finally {
    setRetopoAccelerator(null);
  }
});

test('quad_flow retopo produces deterministic manifold quads within 15% on creased and open meshes', () => {
  const stepped = buildSteppedBlock();
  const targetFaces = 400;
  const first = retopoMesh(stepped, { targetFaces, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 });
  const second = retopoMesh(stepped, { targetFaces, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 });

  assert.ok(Math.abs(first.mesh.faceCount - targetFaces) <= 0.15 * targetFaces, `got ${first.mesh.faceCount} faces`);
  assert.ok(first.report.quadShare >= 0.85, `quadShare=${first.report.quadShare}`);
  assert.equal(first.report.quadShare, 1);
  assertManifoldAndClean(first.mesh, 'quad-flow-stepped');

  assert.deepEqual(Buffer.from(first.mesh.positions.buffer), Buffer.from(second.mesh.positions.buffer));
  assert.deepEqual(first.mesh.cornerVertices, second.mesh.cornerVertices);

  const openTorus = meshFromGeometry(torus(0.25, 32, 16));
  const openSliced = applyMeshEdits(openTorus, [{ op: 'delete', select: { faces: [0, 1, 2, 3] } }]).mesh;
  const soupFlow = retopoMesh(openSliced, { targetFaces: 500, mode: 'quad_flow', relaxIterations: 2, creaseAngle: 35 });
  assert.ok(soupFlow.report.quadShare >= 0.85);
  assertManifoldAndClean(soupFlow.mesh, 'quad-flow-open');
});

test('quad_flow honors seam/sharp attributes and runs in applyMeshEdits and evaluateMeshStack', () => {
  const cube = meshFromGeometry(box(0, 1));
  const mask = new Uint8Array(cube.edgeCount);
  mask[0] = 1;
  mask[1] = 1;
  const marked = markEdges(cube, mask, { seam: true, sharp: true }).mesh;

  const edited = applyMeshEdits(marked, [{ op: 'retopo', targetFaces: 240, mode: 'quad_flow', creaseAngle: 25 }]);
  assert.ok(Math.abs(edited.mesh.faceCount - 240) <= 36);
  assert.ok(edited.results[0].quadShare >= 0.85);
  assertManifoldAndClean(edited.mesh, 'quad-flow-edit');

  const stacked = evaluateMeshStack(marked, [{ op: 'retopo', targetFaces: 240, mode: 'quad_flow', creaseAngle: 25 }]);
  assert.equal(stacked.mesh.faceCount, edited.mesh.faceCount);

  assert.throws(() => retopoMesh(cube, { targetFaces: 240, mode: 'quad_flow', creaseAngle: -5 }), /creaseAngle/);
  assert.throws(() => retopoMesh(cube, { targetFaces: 240, mode: 'quad_flow', creaseAngle: 185 }), /creaseAngle/);
  assert.throws(() => applyMeshEdits(cube, [{ op: 'retopo', targetFaces: 240, mode: 'quad_flow', creaseAngle: 200 }]), /creaseAngle/);
});
