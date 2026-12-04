import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { box, grid, sphere } from '../src/geometry.js';
import { applyMeshEdits, evaluateMeshStack, meshFromGeometry, normalizeMeshEdits } from '../src/mesh.js';
import { createAgentScene } from '../src/agent-scene.js';
import { installNativeMeshKernelAccelerators, defaultMeshKernelWasmPath } from '../src/mesh-kernel-native.js';
import { createWasmMeshKernelSync } from '../src/mesh-kernel-wasm.js';
import { setLaplacianDeformAccelerator, setMeshDeformAccelerator } from '../src/mesh-advanced-deform.js';

function median(values) {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.floor(sorted.length / 2)];
}

test('laplacian_deform solves smooth anchor deformation with JS vs Rust/WASM parity', () => {
  const sheet = meshFromGeometry(grid(10));
  const rightMoves = [];
  let centerVertex = 0;
  let rightVertex = 0;
  for (let vertex = 0; vertex < sheet.vertexCount; vertex++) {
    const px = sheet.positions[vertex * 3];
    const py = sheet.positions[vertex * 3 + 1];
    if (px > 0.45) {
      rightMoves.push({ vertex, offset: [0, 0, 0.8] });
      rightVertex = vertex;
    }
    if (Math.abs(px) < 0.06 && Math.abs(py) < 0.06) centerVertex = vertex;
  }
  const runLaplacian = () => applyMeshEdits(sheet, [
    { op: 'vertex_group', name: 'ends', select: { inside: { min: [-0.6, -1, -1], max: [-0.45, 1, 1] } }, weight: 1 },
    {
      op: 'laplacian_deform',
      group: 'ends',
      moves: rightMoves,
      iterations: 3,
      anchorWeight: 100,
    },
  ]).mesh;

  setLaplacianDeformAccelerator(null);
  const jsTimes = [];
  let jsMesh;
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    jsMesh = runLaplacian();
    jsTimes.push(performance.now() - start);
  }

  assert.ok(jsMesh.positions[rightVertex * 3 + 2] > 0.7, 'anchor vertex reaches target lift');
  assert.ok(jsMesh.positions[centerVertex * 3 + 2] > 0.25 && jsMesh.positions[centerVertex * 3 + 2] < 0.65, 'center interpolates smoothly');

  const wasmPath = defaultMeshKernelWasmPath();
  if (wasmPath) {
    const wasmKernel = createWasmMeshKernelSync(readFileSync(wasmPath));
    setLaplacianDeformAccelerator((mesh, options) => wasmKernel.laplacianDeform(mesh, options));
    const wasmTimes = [];
    let wasmMesh;
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      wasmMesh = runLaplacian();
      wasmTimes.push(performance.now() - start);
    }
    setLaplacianDeformAccelerator(null);

    for (let index = 0; index < jsMesh.positions.length; index++) {
      assert.ok(Math.abs(jsMesh.positions[index] - wasmMesh.positions[index]) < 1e-3, `index ${index} JS vs WASM match`);
    }
    assert.ok(wasmMesh.positions[rightVertex * 3 + 2] > 0.7, 'WASM anchor vertex reaches target lift');
    assert.ok(wasmMesh.positions[centerVertex * 3 + 2] > 0.25 && wasmMesh.positions[centerVertex * 3 + 2] < 0.65, 'WASM center interpolates smoothly');

    const jsMedian = median(jsTimes);
    const wasmMedian = median(wasmTimes);
    assert.ok(wasmMedian > 0 && jsMedian > 0);
  }

  assert.throws(() => normalizeMeshEdits([{ op: 'laplacian_deform', group: 'a' }]), /edits\[0\]\.offset/);
  assert.throws(() => normalizeMeshEdits([{ op: 'laplacian_deform', group: 'a', offset: [0, 0, 1], iterations: 99 }]), /edits\[0\]\.iterations/);
});

test('mesh_deform reproduces cage transforms inside restCage with JS vs Rust/WASM parity and { geometry } dependency tracking', () => {
  const restCage = applyMeshEdits(meshFromGeometry(box(0, 1)), [{ op: 'transform_selection', select: { all: true }, scale: [3, 3, 3] }]).mesh;
  const stretchedCage = applyMeshEdits(restCage, [{ op: 'transform_selection', select: { all: true }, scale: [1.5, 0.8, 1.2] }]).mesh;
  const subject = meshFromGeometry(sphere(12, 8));

  const runMeshDeform = () => applyMeshEdits(
    subject,
    [{ op: 'mesh_deform', restCage: { geometry: 'rest' }, cage: { geometry: 'stretched' }, precision: 5 }],
    { resolveJoinMesh: id => (id === 'rest' ? restCage : stretchedCage) },
  ).mesh;

  setMeshDeformAccelerator(null);
  const jsMesh = runMeshDeform();

  const wasmPath = defaultMeshKernelWasmPath();
  let wasmMesh = null;
  if (wasmPath) {
    const wasmKernel = createWasmMeshKernelSync(readFileSync(wasmPath));
    setMeshDeformAccelerator((mesh, options) => wasmKernel.meshDeform(mesh, options));
    wasmMesh = runMeshDeform();
    setMeshDeformAccelerator(null);
  }

  for (let vertex = 0; vertex < subject.vertexCount; vertex++) {
    const base = vertex * 3;
    assert.ok(Math.abs(jsMesh.positions[base] - subject.positions[base] * 1.5) < 1e-3);
    assert.ok(Math.abs(jsMesh.positions[base + 1] - subject.positions[base + 1] * 0.8) < 1e-3);
    assert.ok(Math.abs(jsMesh.positions[base + 2] - subject.positions[base + 2] * 1.2) < 1e-3);
    if (wasmMesh) {
      assert.ok(Math.abs(wasmMesh.positions[base] - jsMesh.positions[base]) < 1e-4);
      assert.ok(Math.abs(wasmMesh.positions[base + 1] - jsMesh.positions[base + 1]) < 1e-4);
      assert.ok(Math.abs(wasmMesh.positions[base + 2] - jsMesh.positions[base + 2]) < 1e-4);
    }
  }

  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'cageRest', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'scale_elements', select: { all: true }, scale: 3 }] },
      { id: 'cageMoved', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'scale_elements', select: { all: true }, scale: 3 }, { op: 'translate', select: { all: true }, offset: [0, 0.5, 0] }] },
      {
        id: 'heroMesh',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        stack: [{ op: 'mesh_deform', restCage: { geometry: 'cageRest' }, cage: { geometry: 'cageMoved' } }],
      },
    ],
    nodes: [{ id: 'hero', geometry: 'heroMesh', material: 'plain' }],
  });
  const report = scene.inspectMeshes().meshes.find(entry => entry.geometry === 'heroMesh');
  assert.equal(report.stack[0].boundVertices, 8);
  assert.ok(Math.abs(report.bounds.min[1] - 0) < 1e-3 && Math.abs(report.bounds.max[1] - 1) < 1e-3, 'hero shifts +0.5 inside moved cage');

  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }],
    geometries: [
      { id: 'loopA', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'mesh_deform', restCage: { geometry: 'loopB' }, cage: { geometry: 'loopB' } }] },
      { id: 'loopB', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'mesh_deform', restCage: { geometry: 'loopA' }, cage: { geometry: 'loopA' } }] },
    ],
    nodes: [{ id: 'nodeA', geometry: 'loopA', material: 'plain' }],
  }), /loopA -> loopB -> loopA/);
});

test('multires subdivides to sculptLevel, applies strokes/displacements, and subdivides cleanly to levels', () => {
  installNativeMeshKernelAccelerators();
  const baseCube = meshFromGeometry(box(0, 1));
  const outcome = evaluateMeshStack(baseCube, [
    {
      op: 'multires',
      levels: 2,
      sculptLevel: 1,
      strokes: [{ type: 'inflate', center: [0, 0.5, 0], radius: 0.9, strength: 0.2 }],
      displacements: [{ vertex: 0, delta: [0, 0.1, 0] }],
    },
  ]);
  assert.equal(outcome.results[0].levels, 2);
  assert.equal(outcome.results[0].sculptLevel, 1);
  assert.ok(outcome.results[0].movedVertices > 0);
  assert.equal(outcome.mesh.faceCount, 96, '6 base faces -> 24 @ L1 -> 96 @ L2');

  const zero = evaluateMeshStack(baseCube, [{ op: 'multires', levels: 0 }]);
  assert.equal(zero.mesh.vertexCount, baseCube.vertexCount);

  assert.throws(() => normalizeMeshEdits([{ op: 'multires', levels: 1, sculptLevel: 3 }]), /edits\[0\]\.sculptLevel/);
  assert.throws(() => normalizeMeshEdits([{ op: 'multires', levels: 5 }]), /edits\[0\]\.levels/);
});
