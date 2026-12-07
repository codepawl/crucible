import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { box, cylinder, sphere, torus } from '../src/geometry.js';
import { applyMeshEdits, meshFromGeometry, unwrapUv, setSemanticUvAccelerator } from '../src/mesh.js';
import { createAgentScene } from '../src/agent-scene.js';
import { installNativeMeshKernelAccelerators } from '../src/mesh-kernel-native.js';
import { registerSemanticUvWasm } from '../src/seam-uv-wasm.js';

const WASM_PATH = resolve(import.meta.dirname, '../assets/wasm/seam_uv_wasm.wasm');

function assertInsideSquare(mesh, margin = 0.01) {
  for (const value of mesh.attributes.corner.uv.data) {
    assert.ok(Number.isFinite(value), `non-finite uv value: ${value}`);
    assert.ok(value >= margin - 1e-4 && value <= 1 - margin + 1e-4, `uv ${value} outside [${margin}, ${1 - margin}]`);
  }
}

test('unwrapUv with method semantic requires registering the WASM kernel cleanly', () => {
  setSemanticUvAccelerator(null);
  const cubeMesh = meshFromGeometry(box(0, 1));
  assert.throws(
    () => unwrapUv(cubeMesh, { method: 'semantic' }),
    /setSemanticUvAccelerator/,
  );
});

test('semantic auto-seam unwraps Crucible quad and polygon shapes with 0 flips and high utilization', async () => {
  const wasmBytes = await readFile(WASM_PATH);
  registerSemanticUvWasm(wasmBytes);

  for (const [label, geometry, minUtilization] of [
    ['box', box(0, 1), 0.55],
    ['cylinder', cylinder(24, 0, 1), 0.5],
    ['sphere', sphere(32, 16), 0.55],
    ['torus', torus(0.3, 24, 12), 0.25],
    ['beveled-box', box(0.1, 3), 0.28],
  ]) {
    const result = unwrapUv(meshFromGeometry(geometry), { method: 'semantic' });
    assert.equal(result.flipped, 0, `${label} had ${result.flipped} flipped tris`);
    assert.equal(result.flatIslands, 0);
    assert.ok(result.islands >= 1);
    assert.ok(
      result.utilization > minUtilization && result.utilization <= 1.0,
      `${label} utilization=${result.utilization} <= ${minUtilization}`,
    );
    assertInsideSquare(result.mesh, 0.01);
  }
});

test('semantic auto-seam honors explicit edge seams and fast preset without flips', async () => {
  const wasmBytes = await readFile(WASM_PATH);
  registerSemanticUvWasm(wasmBytes);

  const { mesh: crateMesh } = applyMeshEdits(meshFromGeometry(box(0, 1)), [
    { op: 'inset_individual', select: { tag: 'side' }, thickness: 0.07, name: 'panel' },
    { op: 'extrude_individual', select: { tag: 'panel.cap' }, offset: -0.04 },
  ]);

  const explicitResult = unwrapUv(crateMesh, { method: 'semantic', seams: { angle: 60 }, margin: 0.01 });
  assert.equal(explicitResult.flipped, 0);
  assert.ok(explicitResult.seamEdges > 0);
  assertInsideSquare(explicitResult.mesh, 0.01);

  const fastSphere = unwrapUv(meshFromGeometry(sphere(32, 16)), { method: 'semantic', fast: true, raysPerEdge: 12 });
  assert.equal(fastSphere.flipped, 0);
  assertInsideSquare(fastSphere.mesh, 0.01);
});

test('installNativeMeshKernelAccelerators auto-registers semantic UV for recipes and scenes', () => {
  setSemanticUvAccelerator(null);
  installNativeMeshKernelAccelerators();

  const { results } = applyMeshEdits(meshFromGeometry(cylinder(24, 0, 1)), [
    { op: 'uv_unwrap', method: 'semantic', fast: true, raysPerEdge: 12 },
  ]);
  const unwrapReport = results.at(-1);
  assert.equal(unwrapReport.op, 'uv_unwrap');
  assert.equal(unwrapReport.flipped, 0);
  assert.ok(unwrapReport.utilization > 0.5);

  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'drum', type: 'mesh', base: { type: 'cylinder', segments: 24, bevel: 0 }, stack: [{ op: 'uv_unwrap', method: 'semantic' }] },
    ],
    materials: [{ id: 'paint', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'drum', geometry: 'drum', material: 'paint' }],
  });
  const [report] = scene.inspectMeshes().meshes;
  assert.equal(report.ok, true);
  assert.equal(report.stack.at(-1).flipped, 0);
});
