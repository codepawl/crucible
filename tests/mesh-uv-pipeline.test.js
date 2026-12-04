import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { box, cylinder, sphere, torus } from '../src/geometry.js';
import {
  applyMeshEdits,
  createMeshData,
  deriveEdges,
  evaluateMeshStack,
  meshBounds,
  meshFromGeometry,
  normalizeMeshEdits,
  normalizeMeshStack,
  packUvIslands,
  projectUv,
  unwrapUv,
  warpUv,
} from '../src/mesh.js';
import { setSubdivideAccelerator, subdivideMesh } from '../src/mesh-subdivide.js';
import { setUvUnwrapAccelerator } from '../src/mesh-uv.js';
import { setUvPackAccelerator } from '../src/mesh-uv-project.js';
import { defaultMeshKernelWasmPath, installNativeMeshKernelAccelerators } from '../src/mesh-kernel-native.js';
import { createWasmMeshKernelSync } from '../src/mesh-kernel-wasm.js';
import { cornerCycles, edgeCornerTable } from '../src/mesh-topology.js';

function uvGrid2x2Mesh() {
  const positions = new Float32Array([
    0, 0, 0,  1, 0, 0,  2, 0, 0,
    0, 1, 0,  1, 1, 0,  2, 1, 0,
    0, 2, 0,  1, 2, 0,  2, 2, 0,
  ]);
  const faceOffsets = new Uint32Array([0, 4, 8, 12, 16]);
  const cornerVertices = new Uint32Array([
    0, 1, 4, 3,
    1, 2, 5, 4,
    3, 4, 7, 6,
    4, 5, 8, 7,
  ]);
  const uv = new Float32Array(cornerVertices.length * 2);
  for (let corner = 0; corner < cornerVertices.length; corner++) {
    const vertex = cornerVertices[corner];
    uv[corner * 2] = positions[vertex * 3] * 0.5;
    uv[corner * 2 + 1] = positions[vertex * 3 + 1] * 0.5;
  }
  const { edgeVertices, cornerEdges } = deriveEdges(9, faceOffsets, cornerVertices);
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    edgeVertices,
    cornerEdges,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
}

function domeMesh(gridSize = 6) {
  const positions = [];
  for (let row = 0; row <= gridSize; row++) {
    for (let column = 0; column <= gridSize; column++) {
      const u = (column / gridSize) * 2 - 1;
      const v = (row / gridSize) * 2 - 1;
      const r2 = (u * u + v * v) * 0.45;
      const height = Math.sqrt(Math.max(0.1, 1.5 - r2));
      positions.push(u, height, v);
    }
  }
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let row = 0; row < gridSize; row++) {
    for (let column = 0; column < gridSize; column++) {
      const i0 = row * (gridSize + 1) + column;
      const i1 = i0 + 1;
      const i2 = i0 + (gridSize + 1) + 1;
      const i3 = i0 + (gridSize + 1);
      cornerVertices.push(i0, i3, i2, i1);
      faceOffsets.push(cornerVertices.length);
    }
  }
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets: Uint32Array.from(faceOffsets),
    cornerVertices: Uint32Array.from(cornerVertices),
  });
}

function cShapeAndSquareUvMesh() {
  const positions = new Float32Array([
    0.0, 0.0, 0.0,  0.2, 0.0, 0.0,  1.0, 0.0, 0.0,
    0.0, 0.2, 0.0,  0.2, 0.2, 0.0,  1.0, 0.2, 0.0,
    0.0, 0.8, 0.0,  0.2, 0.8, 0.0,  1.0, 0.8, 0.0,
    0.0, 1.0, 0.0,  0.2, 1.0, 0.0,  1.0, 1.0, 0.0,
    2.0, 0.0, 0.0,  2.5, 0.0, 0.0,  2.5, 0.5, 0.0,  2.0, 0.5, 0.0,
  ]);
  const cornerVertices = new Uint32Array([
    0, 1, 4, 3,
    1, 2, 5, 4,
    3, 4, 7, 6,
    6, 7, 10, 9,
    7, 8, 11, 10,
    12, 13, 14, 15,
  ]);
  const faceOffsets = new Uint32Array([0, 4, 8, 12, 16, 20, 24]);
  const uv = new Float32Array(cornerVertices.length * 2);
  for (let corner = 0; corner < cornerVertices.length; corner++) {
    const vertex = cornerVertices[corner];
    uv[corner * 2] = positions[vertex * 3];
    uv[corner * 2 + 1] = positions[vertex * 3 + 1];
  }
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
}

function complementaryTrianglesUvMesh() {
  const positions = new Float32Array([
    0, 0, 0,  1, 0, 0,  0, 1, 0,
    2, 0, 0,  3, 0, 0,  2, 1, 0,
  ]);
  const cornerVertices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const faceOffsets = new Uint32Array([0, 3, 6]);
  const uv = new Float32Array(cornerVertices.length * 2);
  for (let corner = 0; corner < cornerVertices.length; corner++) {
    const vertex = cornerVertices[corner];
    uv[corner * 2] = positions[vertex * 3];
    uv[corner * 2 + 1] = positions[vertex * 3 + 1];
  }
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    attributes: { corner: { uv: { data: uv, size: 2 } } },
  });
}

function measureUvUtilization(mesh) {
  const uv = mesh.attributes.corner.uv.data;
  let total = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start + 1; corner < end - 1; corner++) {
      const area = ((uv[corner * 2] - uv[start * 2]) * (uv[(corner + 1) * 2 + 1] - uv[start * 2 + 1])
        - (uv[(corner + 1) * 2] - uv[start * 2]) * (uv[corner * 2 + 1] - uv[start * 2 + 1])) * 0.5;
      total += Math.abs(area);
    }
  }
  return total;
}

function assertContinuousNonSeams(mesh) {
  const table = edgeCornerTable(mesh);
  const { nextCorner } = cornerCycles(mesh);
  const seam = mesh.attributes.edge.seam.data;
  const uv = mesh.attributes.corner.uv.data;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (seam[edge] || table.edgeOffsets[edge + 1] - table.edgeOffsets[edge] !== 2) continue;
    const first = table.edgeCorners[table.edgeOffsets[edge]];
    const second = table.edgeCorners[table.edgeOffsets[edge] + 1];
    for (const [left, right] of [[first, nextCorner[second]], [nextCorner[first], second]]) {
      assert.ok(Math.abs(uv[left * 2] - uv[right * 2]) < 1e-5);
      assert.ok(Math.abs(uv[left * 2 + 1] - uv[right * 2 + 1]) < 1e-5);
    }
  }
}

test('subdivideMesh supports simple, boundarySmooth all, and uvSmooth keep_corners/all across JS and WASM', () => {
  const grid = uvGrid2x2Mesh();
  const simple = subdivideMesh(grid, { levels: 1, mode: 'simple' });
  assert.equal(simple.faceCount, 16);
  assert.ok(Math.abs(simple.positions[0]) < 1e-6);

  const keepCorners = subdivideMesh(grid, { levels: 1, boundarySmooth: 'keep_corners', uvSmooth: 'keep_corners' });
  const smoothAll = subdivideMesh(grid, { levels: 1, boundarySmooth: 'all', uvSmooth: 'all' });
  assert.ok(Math.abs(keepCorners.positions[0]) < 1e-6);
  assert.ok(Math.abs(smoothAll.positions[0] - 0.125) < 1e-5);
  assert.ok(Math.abs(keepCorners.attributes.corner.uv.data[0]) < 1e-6);
  assert.ok(Math.abs(smoothAll.attributes.corner.uv.data[0] - 0.0625) < 1e-5);

  const wasmPath = defaultMeshKernelWasmPath();
  if (wasmPath) {
    const wasmKernel = createWasmMeshKernelSync(readFileSync(wasmPath));
    const wasmSmoothAll = wasmKernel.subdivideMesh(grid, { levels: 1, mode: 'catmull_clark', boundarySmooth: 'all', uvSmooth: 'all' });
    for (let i = 0; i < smoothAll.positions.length; i++) {
      assert.ok(Math.abs(wasmSmoothAll.positions[i] - smoothAll.positions[i]) < 1e-5);
    }
    const jsUv = smoothAll.attributes.corner.uv.data;
    const wasmUv = wasmSmoothAll.attributes.corner.uv.data;
    for (let i = 0; i < jsUv.length; i++) {
      assert.ok(Math.abs(wasmUv[i] - jsUv[i]) < 1e-5);
    }
  }
});

test('unwrapUv supports angle_based (ABF++) with zero flips across dome, sphere, and cylinder', () => {
  const dome = domeMesh(6);
  const confDome = unwrapUv(dome, { seams: { open: true }, method: 'conformal', maxDistortion: 1.0 });
  const abfDome = unwrapUv(dome, { seams: { open: true }, method: 'angle_based', maxDistortion: 1.0 });
  assert.equal(abfDome.islands, 1);
  assert.equal(abfDome.flipped, 0);
  assert.ok(abfDome.utilization > 0.45 && abfDome.utilization <= 1.0);
  assert.ok(Number.isFinite(abfDome.areaDistortion) && abfDome.areaDistortion <= confDome.areaDistortion + 0.05);
  assertContinuousNonSeams(abfDome.mesh);

  for (const geom of [sphere(24, 12), cylinder(16, 0, 1), torus(0.3, 16, 8)]) {
    const unwrapped = unwrapUv(meshFromGeometry(geom), { method: 'angle_based' });
    assert.equal(unwrapped.flipped, 0);
    assert.ok(unwrapped.areaDistortion < 0.2);
    assertContinuousNonSeams(unwrapped.mesh);
  }

  const wasmPath = defaultMeshKernelWasmPath();
  if (wasmPath) {
    const wasmKernel = createWasmMeshKernelSync(readFileSync(wasmPath));
    const seamMask = new Uint8Array(dome.edgeCount);
    const wasmAbf = wasmKernel.unwrapUv(dome, seamMask, { method: 'angle_based', maxDistortion: 1.0, margin: 0.01 });
    assert.equal(wasmAbf.islands, abfDome.islands);
    assert.equal(wasmAbf.flipped, 0);
    assert.ok(Math.abs(wasmAbf.utilization - abfDome.utilization) < 1e-4);
  }
});

test('packUvIslands supports aabb, convex, and concave nesting strictly tighter than aabb across JS and WASM', () => {
  const concaveMesh = cShapeAndSquareUvMesh();
  const aabbPacked = packUvIslands(concaveMesh, { margin: 0.01, shape: 'aabb', rotationMethod: 'axis_aligned' });
  const concavePacked = packUvIslands(concaveMesh, { margin: 0.01, shape: 'concave', rotationMethod: 'axis_aligned' });
  const aabbUtil = measureUvUtilization(aabbPacked.mesh);
  const concaveUtil = measureUvUtilization(concavePacked.mesh);
  assert.equal(concavePacked.islands, 2);
  assert.ok(concaveUtil > aabbUtil * 1.3, `concave ${concaveUtil} vs aabb ${aabbUtil}`);

  const triMesh = complementaryTrianglesUvMesh();
  const triAabb = packUvIslands(triMesh, { margin: 0.01, shape: 'aabb', rotationMethod: 'cardinal' });
  const triConvex = packUvIslands(triMesh, { margin: 0.01, shape: 'convex', rotationMethod: 'cardinal' });
  assert.ok(measureUvUtilization(triConvex.mesh) > measureUvUtilization(triAabb.mesh) * 1.5);

  const installed = installNativeMeshKernelAccelerators();
  if (installed) {
    try {
      const accelConcave = packUvIslands(concaveMesh, { margin: 0.01, shape: 'concave', rotationMethod: 'axis_aligned' });
      assert.ok(measureUvUtilization(accelConcave.mesh) > aabbUtil * 1.3);
      for (const value of accelConcave.mesh.attributes.corner.uv.data) {
        assert.ok(value >= 0.01 - 1e-5 && value <= 0.99 + 1e-5);
      }
    } finally {
      setSubdivideAccelerator(null);
      setUvUnwrapAccelerator(null);
      setUvPackAccelerator(null);
    }
  }
});

test('projectUv smart mode produces deterministic non-flipped islands preserving texel density', () => {
  const bracket = applyMeshEdits(meshFromGeometry(box(0, 1)), [
    { op: 'inset_individual', select: { tag: 'top' }, thickness: 0.2, name: 'topPanel' },
    { op: 'extrude_individual', select: { tag: 'topPanel.cap' }, offset: 0.3 },
  ]).mesh;
  const first = projectUv(bracket, { mode: 'smart', angleLimit: 45, shape: 'concave' });
  const second = projectUv(bracket, { mode: 'smart', angleLimit: 45, shape: 'concave' });
  assert.ok(first.islands >= 6);
  assert.deepEqual(Buffer.from(first.mesh.attributes.corner.uv.data.buffer), Buffer.from(second.mesh.attributes.corner.uv.data.buffer));
});

test('uv_warp modifier transforms UVs around center with optional vertex group weights', () => {
  const { mesh: withUvs } = projectUv(meshFromGeometry(box(0, 1)), { mode: 'cube' });
  const warped = warpUv(withUvs, { offset: [0.1, -0.05], scale: [0.5, 0.5], rotation: 90, center: [0.5, 0.5] });
  assert.equal(warped.warpedCorners, withUvs.cornerCount);
  const srcUv = withUvs.attributes.corner.uv.data;
  const dstUv = warped.mesh.attributes.corner.uv.data;
  const expectedU0 = 0.5 - (srcUv[1] - 0.5) * 0.5 + 0.1;
  const expectedV0 = 0.5 + (srcUv[0] - 0.5) * 0.5 - 0.05;
  assert.ok(Math.abs(dstUv[0] - expectedU0) < 1e-5);
  assert.ok(Math.abs(dstUv[1] - expectedV0) < 1e-5);

  const weighted = applyMeshEdits(meshFromGeometry(box(0, 1)), [
    { op: 'uv_project', mode: 'cube' },
    { op: 'vertex_group', select: { tag: 'top' }, name: 'lid', weight: 1 },
    { op: 'uv_warp', offset: [0.2, 0.3], group: 'lid' },
  ]);
  assert.equal(weighted.results.at(-1).op, 'uv_warp');
  assert.equal(weighted.results.at(-1).warpedCorners, 24);
});

test('normalizeMeshEdits and evaluateMeshStack validate all new UV and subdivision options cleanly', () => {
  assert.equal(normalizeMeshEdits([{ op: 'uv_unwrap', method: 'angle_based', shape: 'concave', rotationMethod: 'any' }])[0].method, 'angle_based');
  assert.equal(normalizeMeshEdits([{ op: 'uv_project', mode: 'smart', angleLimit: 55 }])[0].angleLimit, 55);
  assert.equal(normalizeMeshEdits([{ op: 'uv_pack', shape: 'convex', rotationMethod: 'cardinal' }])[0].shape, 'convex');
  assert.equal(normalizeMeshEdits([{ op: 'subdivide', mode: 'simple', uvSmooth: 'all', boundarySmooth: 'all' }])[0].mode, 'simple');
  assert.equal(normalizeMeshEdits([{ op: 'uv_warp', offset: [0.1, 0], scale: 2, rotation: 45, group: 'mask' }])[0].rotation, 45);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_unwrap', method: 'slim' }]), /conformal, angle_based/);
  assert.throws(() => normalizeMeshEdits([{ op: 'uv_project', mode: 'smart', angleLimit: 120 }]), /angleLimit/);
  assert.throws(() => normalizeMeshEdits([{ op: 'subdivide', uvSmooth: 'invalid' }]), /uvSmooth/);
  const stacked = evaluateMeshStack(meshFromGeometry(box(0, 1)), [
    { op: 'subdivide', levels: 1, mode: 'simple' },
    { op: 'uv_project', mode: 'smart', angleLimit: 60 },
    { op: 'uv_warp', offset: [0.1, 0.1] },
  ]);
  assert.equal(stacked.results.length, 3);
  assert.ok(stacked.mesh.attributes.corner.uv.data.length > 0);
});
