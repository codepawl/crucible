import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { box, cylinder, sphere, torus } from '../src/geometry.js';
import { applyMeshEdits, createMeshData, meshFromGeometry, unwrapUv, setSemanticUvAccelerator } from '../src/mesh.js';
import { createAgentScene } from '../src/agent-scene.js';
import { installNativeMeshKernelAccelerators } from '../src/mesh-kernel-native.js';
import { registerSemanticUvWasm } from '../src/foil-wasm.js';

const WASM_PATH = resolve(import.meta.dirname, '../assets/wasm/foil_wasm.wasm');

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

test('semantic unwrap limits area distortion on a curved surface without adding cuts (#4569)', async () => {
  registerSemanticUvWasm(await readFile(WASM_PATH));
  const result = unwrapUv(meshFromGeometry(torus(0.3, 24, 12)), { method: 'semantic' });

  // The previous kernel used eight islands and 74 cuts at 13.9% mean area distortion.
  assert.ok(result.areaDistortion < 0.11, `area distortion: ${result.areaDistortion}`);
  assert.ok(result.islands <= 8, `islands: ${result.islands}`);
  assert.ok(result.cutEdges <= 74, `cuts: ${result.cutEdges}`);
  assert.equal(result.flipped, 0);
  assertInsideSquare(result.mesh);
});

test('semantic splits keep both sides connected on a quad sheet with varying diagonals', async () => {
  const { runWasmUnwrap } = registerSemanticUvWasm(await readFile(WASM_PATH));
  const side = 16;
  const positions = [];
  const triangles = [];
  const faceGroups = [];
  for (let row = 0; row <= side; row++) {
    for (let column = 0; column <= side; column++) positions.push(column, row, 0);
  }
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const first = row * (side + 1) + column;
      const opposite = first + side + 2;
      // Match the mixed diagonal directions in the foil regression for grouped faces.
      if ((row * column + row + column * column) % 9 < 4) {
        triangles.push(first + 1, opposite, opposite - 1, first + 1, opposite - 1, first);
      } else {
        triangles.push(first, first + 1, opposite, first, opposite, opposite - 1);
      }
      const group = row * side + column;
      faceGroups.push(group, group);
    }
  }

  // Force splits on a flat sheet. Each split should add just one island.
  const { stats, faceUvs } = runWasmUnwrap(positions, triangles, null, faceGroups, { sdLimit: 1.5 });
  assert.ok(stats.split_count > 0);
  assert.equal(stats.chart_count, stats.split_count + 1);
  assert.equal(faceUvs.length, triangles.length);
  for (let offset = 0; offset < faceUvs.length; offset += 6) {
    assert.equal(faceUvs[offset], faceUvs[offset + 3]);
    assert.equal(faceUvs[offset + 2], faceUvs[offset + 4]);
  }
});

test('semantic UVs keep opposite quads upright when both render diagonals span the same two edges', async () => {
  registerSemanticUvWasm(await readFile(WASM_PATH));
  const mesh = createMeshData({
    positions: new Float32Array([0, 0, 0, 0, -6, 1, 1, -4.8, 8.2, 0, 1, 7, -1, -4.8, 8.2]),
    faceOffsets: new Uint32Array([0, 4, 8]),
    cornerVertices: new Uint32Array([2, 3, 0, 1, 4, 1, 0, 3]),
  });
  const result = unwrapUv(mesh, { method: 'semantic' });
  assert.equal(result.flipped, 0);
  assert.equal(result.islands, 2);
  assert.equal(result.seamEdges, 0);
  assert.equal(result.cutEdges, 2);
  assertInsideSquare(result.mesh);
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
