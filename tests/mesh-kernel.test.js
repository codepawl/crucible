// Tests for the optional Rust/WASM mesh kernel bridge, CMSH0001 binary codec, and JS parity.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sphere, box, cylinder } from '../src/geometry.js';
import { buildTriangleBvh, pointBoxDistance, setTriangleBvhAccelerator, traverseTriangleBvh } from '../src/triangle-bvh.js';
import { meshFromGeometry, createMeshData, deriveEdges, meshTags, TAG_PREFIX } from '../src/mesh.js';
import { bevelEdges, edgeFaces, selectEdges, setBevelAccelerator } from '../src/mesh-bevel.js';
import { decimateMesh, setDecimateAccelerator } from '../src/mesh-decimate.js';
import { selectedVertices } from '../src/mesh-field-edits.js';
import { recalculateNormals, setRecalcNormalsAccelerator } from '../src/mesh-normals.js';
import { mergeByDistance, setMergeByDistanceAccelerator } from '../src/mesh-ops.js';
import { remeshMesh, setRemeshAccelerator } from '../src/mesh-remesh.js';
import { sculptMesh, setSculptAccelerator } from '../src/mesh-sculpt.js';
import { setSubdivideAccelerator, subdivideMesh } from '../src/mesh-subdivide.js';
import { setUvUnwrapAccelerator, unwrapUv } from '../src/mesh-uv.js';
import { packUvIslands, projectUv, setUvPackAccelerator } from '../src/mesh-uv-project.js';
import {
  decodeBevelResponse,
  decodeBvhResponse,
  decodeMergeByDistanceResponse,
  decodeMeshResponse,
  decodeRecalcNormalsResponse,
  decodeValidateResponse,
  encodeBevelRequest,
  encodeBvhRequest,
  encodeMergeByDistanceRequest,
  encodeRecalcNormalsRequest,
  encodeSubdivideRequest,
  encodeValidateRequest,
  MESH_KERNEL_HEADER_BYTES,
  MESH_KERNEL_MAGIC,
  MESH_KERNEL_OPS,
} from '../src/mesh-kernel-codec.js';
import { createWasmMeshKernel, createWasmMeshKernelSync } from '../src/mesh-kernel-wasm.js';
import {
  createNativeMeshKernel,
  defaultMeshKernelWasmPath,
  installNativeMeshKernelAccelerators,
  resolveNativeMeshKernelBinary,
} from '../src/mesh-kernel-native.js';

after(() => {
  setTriangleBvhAccelerator(null);
  setSubdivideAccelerator(null);
  setBevelAccelerator(null);
  setMergeByDistanceAccelerator(null);
  setRecalcNormalsAccelerator(null);
  setDecimateAccelerator(null);
  setRemeshAccelerator(null);
  setUvUnwrapAccelerator(null);
  setUvPackAccelerator(null);
  setSculptAccelerator(null);
});

function buildUnitCubeMesh({ withAttributes = false, invertFirstTwoFaces = false } = {}) {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5,
    0.5, -0.5, -0.5,
    0.5, 0.5, -0.5,
    -0.5, 0.5, -0.5,
    -0.5, -0.5, 0.5,
    0.5, -0.5, 0.5,
    0.5, 0.5, 0.5,
    -0.5, 0.5, 0.5,
  ]);
  const faceOffsets = new Uint32Array([0, 4, 8, 12, 16, 20, 24]);
  const corners = invertFirstTwoFaces
    ? [
      0, 1, 2, 3,
      4, 7, 6, 5,
      0, 4, 5, 1,
      1, 5, 6, 2,
      2, 6, 7, 3,
      3, 7, 4, 0,
    ]
    : [
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ];
  const cornerVertices = new Uint32Array(corners);
  if (!withAttributes) {
    return createMeshData({ positions, faceOffsets, cornerVertices });
  }
  const edges = deriveEdges(8, faceOffsets, cornerVertices);
  const edgeCount = edges.edgeCount;
  const sharp = new Uint8Array(edgeCount);
  sharp[0] = 1;
  sharp[3] = 1;
  const seam = new Uint8Array(edgeCount);
  seam[1] = 1;
  const crease = new Float32Array(edgeCount);
  crease.fill(1.5);
  const bevelWeight = new Float32Array(edgeCount);
  bevelWeight[2] = 0.75;
  const cornerUvs = new Float32Array(cornerVertices.length * 2);
  for (let corner = 0; corner < cornerVertices.length; corner++) {
    cornerUvs[corner * 2] = (corner % 4) * 0.25;
    cornerUvs[corner * 2 + 1] = Math.floor(corner / 4) * 0.15;
  }
  const topTag = new Uint8Array([0, 1, 0, 0, 0, 0]);
  const pointWeight = new Float32Array(8).fill(0.5);
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    edgeVertices: edges.edgeVertices,
    cornerEdges: edges.cornerEdges,
    attributes: {
      point: { weight: { data: pointWeight, size: 1 } },
      edge: {
        sharp: { data: sharp, size: 1 },
        seam: { data: seam, size: 1 },
        crease: { data: crease, size: 1 },
        bevel_weight: { data: bevelWeight, size: 1 },
      },
      face: { [`${TAG_PREFIX}top`]: { data: topTag, size: 1 } },
      corner: { uv: { data: cornerUvs, size: 2 } },
    },
  });
}

function meshSignedVolume(mesh) {
  let volume = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const ax = mesh.positions[mesh.cornerVertices[start] * 3];
    const ay = mesh.positions[mesh.cornerVertices[start] * 3 + 1];
    const az = mesh.positions[mesh.cornerVertices[start] * 3 + 2];
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const bi = mesh.cornerVertices[corner] * 3;
      const ci = mesh.cornerVertices[corner + 1] * 3;
      const bx = mesh.positions[bi];
      const by = mesh.positions[bi + 1];
      const bz = mesh.positions[bi + 2];
      const cx = mesh.positions[ci];
      const cy = mesh.positions[ci + 1];
      const cz = mesh.positions[ci + 2];
      volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
  }
  return volume;
}

function maxPositionDelta(leftMesh, rightMesh) {
  assert.equal(leftMesh.positions.length, rightMesh.positions.length);
  let maxDelta = 0;
  for (let index = 0; index < leftMesh.positions.length; index++) {
    const delta = Math.abs(leftMesh.positions[index] - rightMesh.positions[index]);
    if (delta > maxDelta) maxDelta = delta;
  }
  return maxDelta;
}

test('CMSH0001 codec writes valid headers and catches truncated or error envelopes', () => {
  const cube = buildUnitCubeMesh({ withAttributes: true });
  const bvhFrame = encodeBvhRequest(cube.positions, new Uint32Array([0, 1, 2]), 8, 64);
  const view = new DataView(bvhFrame.buffer, bvhFrame.byteOffset, bvhFrame.byteLength);
  assert.equal(new TextDecoder().decode(bvhFrame.subarray(0, 8)), MESH_KERNEL_MAGIC);
  assert.equal(view.getUint32(8, true), MESH_KERNEL_OPS.BUILD_BVH);
  assert.equal(view.getUint32(16, true), bvhFrame.byteLength - MESH_KERNEL_HEADER_BYTES);

  const subFrame = encodeSubdivideRequest(cube, 2, new Float64Array(cube.edgeCount));
  assert.equal(new DataView(subFrame.buffer).getUint32(8, true), MESH_KERNEL_OPS.SUBDIVIDE);
  const normFrame = encodeRecalcNormalsRequest(cube, false);
  assert.equal(new DataView(normFrame.buffer).getUint32(8, true), MESH_KERNEL_OPS.RECALC_NORMALS);
  const mergeFrame = encodeMergeByDistanceRequest(cube, 0.01);
  assert.equal(new DataView(mergeFrame.buffer).getUint32(8, true), MESH_KERNEL_OPS.MERGE_BY_DISTANCE);
  const valFrame = encodeValidateRequest(cube);
  assert.equal(new DataView(valFrame.buffer).getUint32(8, true), MESH_KERNEL_OPS.BMESH_VALIDATE);
  const bevelFrame = encodeBevelRequest(cube, new Uint8Array(cube.edgeCount).fill(1), { width: 0.1, segments: 3 });
  assert.equal(new DataView(bevelFrame.buffer).getUint32(8, true), MESH_KERNEL_OPS.BEVEL);

  const errorMessage = 'Test kernel refusal';
  const errorBytes = new TextEncoder().encode(errorMessage);
  const errorResponse = new Uint8Array(16 + errorBytes.byteLength);
  errorResponse.set(new TextEncoder().encode(MESH_KERNEL_MAGIC), 0);
  const errorView = new DataView(errorResponse.buffer);
  errorView.setUint32(8, 1, true);
  errorView.setUint32(12, errorBytes.byteLength, true);
  errorResponse.set(errorBytes, 16);

  assert.throws(() => decodeBvhResponse(errorResponse, cube.positions, new Uint32Array([0, 1, 2])), /Test kernel refusal/);
  assert.throws(() => decodeMeshResponse(errorResponse), /Test kernel refusal/);
  assert.throws(() => decodeRecalcNormalsResponse(errorResponse), /Test kernel refusal/);
  assert.throws(() => decodeMergeByDistanceResponse(errorResponse), /Test kernel refusal/);
  assert.throws(() => decodeValidateResponse(errorResponse), /Test kernel refusal/);
  assert.throws(() => decodeBevelResponse(errorResponse), /Test kernel refusal/);
});

test('resolveNativeMeshKernelBinary honors env disable, override, and stale Rust source mtimes', () => {
  const scratchRoot = mkdtempSync(join(tmpdir(), 'crucible-mesh-kernel-resolve-'));
  try {
    const sourceDir = join(scratchRoot, 'tools', 'mesh-kernel-rs', 'src');
    const releaseDir = join(scratchRoot, 'tools', 'mesh-kernel-rs', 'target', 'release');
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(releaseDir, { recursive: true });
    const binaryName = process.platform === 'win32' ? 'crucible-mesh-kernel.exe' : 'crucible-mesh-kernel';
    const binaryPath = join(releaseDir, binaryName);
    const libPath = join(sourceDir, 'lib.rs');
    const overridePath = join(scratchRoot, 'custom-kernel');
    writeFileSync(libPath, 'pub fn stub() {}');
    writeFileSync(binaryPath, 'binary');
    writeFileSync(overridePath, 'override');

    const now = Date.now() / 1000;
    utimesSync(libPath, now - 20, now - 20);
    utimesSync(binaryPath, now, now);

    assert.equal(resolveNativeMeshKernelBinary({ rootDirectory: scratchRoot, environment: {} }), binaryPath);
    assert.equal(resolveNativeMeshKernelBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_MESH_KERNEL_JS: '1' } }), null);
    assert.equal(resolveNativeMeshKernelBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_MESH_KERNEL_BIN: overridePath } }), overridePath);
    assert.equal(resolveNativeMeshKernelBinary({ rootDirectory: scratchRoot, environment: { CRUCIBLE_MESH_KERNEL_BIN: join(scratchRoot, 'missing') } }), null);

    utimesSync(libPath, now + 20, now + 20);
    assert.equal(resolveNativeMeshKernelBinary({ rootDirectory: scratchRoot, environment: {} }), null);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

test('triangle-bvh and mesh-subdivide accelerator hooks validate inputs before delegating and fall back cleanly', () => {
  const cube = buildUnitCubeMesh();
  const sphereGeom = sphere(16, 8);
  let bvhCalls = 0;
  setTriangleBvhAccelerator(() => {
    bvhCalls++;
    return null;
  });
  assert.throws(() => buildTriangleBvh([0, 1], new Uint32Array([0, 0, 0])), /multiple of 3/);
  const fallbackBvh = buildTriangleBvh(sphereGeom.positions, sphereGeom.indices);
  assert.equal(bvhCalls, 1);
  assert.ok(fallbackBvh.nodeCount > 0);
  setTriangleBvhAccelerator(null);

  let subCalls = 0;
  setSubdivideAccelerator(() => {
    subCalls++;
    return null;
  });
  assert.throws(() => subdivideMesh(cube, { levels: 9 }), /from 1 to 4/);
  const fallbackSub = subdivideMesh(cube, { levels: 1 });
  assert.equal(subCalls, 1);
  assert.equal(fallbackSub.faceCount, 24);
  setSubdivideAccelerator(null);

  const disabledInstall = installNativeMeshKernelAccelerators({ environment: { CRUCIBLE_MESH_KERNEL_JS: '1' } });
  assert.equal(disabledInstall, false);
  setTriangleBvhAccelerator(null);
  setSubdivideAccelerator(null);
  setBevelAccelerator(null);
  setMergeByDistanceAccelerator(null);
  setRecalcNormalsAccelerator(null);
  setDecimateAccelerator(null);
  setRemeshAccelerator(null);
  setUvUnwrapAccelerator(null);
  setUvPackAccelerator(null);
  setSculptAccelerator(null);
});

test('built Native and WASM mesh kernels match JS geometry, attributes, BVH, weld, and normals when available', async () => {
  const nativeBinary = resolveNativeMeshKernelBinary();
  const wasmPath = defaultMeshKernelWasmPath();
  if (!nativeBinary && !wasmPath) {
    return;
  }

  const runners = [];
  if (nativeBinary) {
    runners.push({ name: 'native', kernel: createNativeMeshKernel({ binaryPath: nativeBinary }) });
  }
  if (wasmPath) {
    const wasmBytes = readFileSync(wasmPath);
    runners.push({ name: 'wasm', kernel: await createWasmMeshKernel(wasmBytes) });
    runners.push({ name: 'wasm-sync', kernel: createWasmMeshKernelSync(wasmBytes) });
  }

  const testSphere = sphere(48, 24);
  const jsBvh = buildTriangleBvh(testSphere.positions, testSphere.indices, { leafSize: 8, maxDepth: 64 });
  const jsVisited = [];
  traverseTriangleBvh(
    jsBvh,
    (bounds, offset) => pointBoxDistance([0.42, 0.77, -0.35], bounds, offset),
    score => score <= 0.3,
    triangleId => {
      jsVisited.push(triangleId);
      return false;
    },
  );

  const cubeWithAttrs = buildUnitCubeMesh({ withAttributes: true });
  const jsSubCube = subdivideMesh(cubeWithAttrs, { levels: 2 });
  const jsSubCreased = subdivideMesh(cubeWithAttrs, { levels: 2, crease: { angle: 60 }, sharpness: 2.5 });
  const testCyl = meshFromGeometry(cylinder(16, 0));
  const jsSubCyl = subdivideMesh(testCyl, { levels: 1 });

  const boxA = box(0, 1);
  const stackedPositions = new Float32Array(boxA.positions.length * 2);
  stackedPositions.set(boxA.positions, 0);
  stackedPositions.set(boxA.positions.map((coord, index) => (index % 3 === 0 ? coord + 0.0002 : coord)), boxA.positions.length);
  const cornerVerts = [];
  const offsets = [0];
  for (let face = 0; face < 12; face++) {
    const base = face < 6 ? 0 : boxA.positions.length / 3;
    const localFace = face % 6;
    cornerVerts.push(
      base + boxA.indices[localFace * 6],
      base + boxA.indices[localFace * 6 + 1],
      base + boxA.indices[localFace * 6 + 2],
    );
    offsets.push(cornerVerts.length);
    cornerVerts.push(
      base + boxA.indices[localFace * 6 + 3],
      base + boxA.indices[localFace * 6 + 4],
      base + boxA.indices[localFace * 6 + 5],
    );
    offsets.push(cornerVerts.length);
  }
  const duplicateMesh = createMeshData({
    positions: stackedPositions,
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(cornerVerts),
  });
  const jsMerged = mergeByDistance(duplicateMesh, 0.001);
  const invertedCube = buildUnitCubeMesh({ invertFirstTwoFaces: true });
  const openChannel = createMeshData({
    positions: new Float32Array([
      -1, 1, -1, -1, 1, 1,
      -1, 0, -1, -1, 0, 1,
      1, 0, -1, 1, 0, 1,
      1, 1, -1, 1, 1, 1,
    ]),
    faceOffsets: new Uint32Array([0, 4, 8, 12]),
    cornerVertices: new Uint32Array([0, 1, 3, 2, 2, 4, 5, 3, 4, 5, 7, 6]),
  });
  const multiShell = createMeshData({
    positions: new Float32Array([
      -2.5, -0.5, -0.5, -1.5, -0.5, -0.5, -1.5, 0.5, -0.5, -2.5, 0.5, -0.5,
      -2.5, -0.5, 0.5, -1.5, -0.5, 0.5, -1.5, 0.5, 0.5, -2.5, 0.5, 0.5,
      1.5, -0.5, -0.5, 2.5, -0.5, -0.5, 2.5, 0.5, -0.5, 1.5, 0.5, -0.5,
      1.5, -0.5, 0.5, 2.5, -0.5, 0.5, 2.5, 0.5, 0.5, 1.5, 0.5, 0.5,
    ]),
    faceOffsets: new Uint32Array([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48]),
    cornerVertices: new Uint32Array([
      0, 1, 2, 3, 4, 7, 6, 5, 0, 4, 5, 1, 1, 5, 6, 2, 2, 6, 7, 3, 3, 7, 4, 0,
      8, 11, 10, 9, 12, 13, 14, 15, 8, 9, 13, 12, 13, 9, 10, 14, 10, 11, 15, 14, 11, 8, 12, 15,
    ]),
  });
  const invertedAttrsCube = buildUnitCubeMesh({ withAttributes: true, invertFirstTwoFaces: true });
  const jsRecalcCases = [
    ['invertedCube', invertedCube],
    ['multiShell', multiShell],
    ['openChannel', openChannel],
    ['invertedAttrsCube', invertedAttrsCube],
  ].flatMap(([label, inputMesh]) => [false, true].map(inside => ({
    label,
    inside,
    inputMesh,
    expected: recalculateNormals(inputMesh, { inside }),
  })));

  for (const { name, kernel } of runners) {
    const bvh = kernel.buildTriangleBvh(testSphere.positions, testSphere.indices, { leafSize: 8, maxDepth: 64 });
    assert.equal(bvh.nodeCount, jsBvh.nodeCount, `${name} BVH nodeCount mismatch`);
    assert.deepEqual(bvh.rightChild, jsBvh.rightChild.subarray(0, jsBvh.nodeCount), `${name} BVH rightChild mismatch`);
    assert.deepEqual(bvh.rangeStart, jsBvh.rangeStart.subarray(0, jsBvh.nodeCount), `${name} BVH rangeStart mismatch`);
    assert.deepEqual(bvh.rangeCount, jsBvh.rangeCount.subarray(0, jsBvh.nodeCount), `${name} BVH rangeCount mismatch`);
    assert.deepEqual(bvh.triangleOrder, jsBvh.triangleOrder, `${name} BVH triangleOrder mismatch`);
    const visited = [];
    traverseTriangleBvh(
      bvh,
      (bounds, offset) => pointBoxDistance([0.42, 0.77, -0.35], bounds, offset),
      score => score <= 0.3,
      triangleId => {
        visited.push(triangleId);
        return false;
      },
    );
    assert.deepEqual(visited, jsVisited, `${name} BVH traversal mismatch`);

    const subCube = kernel.subdivideMesh(cubeWithAttrs, { levels: 2 });
    assert.equal(subCube.vertexCount, jsSubCube.vertexCount, `${name} subCube vertexCount`);
    assert.equal(subCube.edgeCount, jsSubCube.edgeCount, `${name} subCube edgeCount`);
    assert.equal(subCube.faceCount, jsSubCube.faceCount, `${name} subCube faceCount`);
    assert.ok(maxPositionDelta(subCube, jsSubCube) < 1e-6, `${name} subCube positions`);
    assert.deepEqual(meshTags(subCube), meshTags(jsSubCube), `${name} subCube face tags`);
    assert.deepEqual(subCube.attributes.edge.sharp.data, jsSubCube.attributes.edge.sharp.data, `${name} edge sharp`);
    assert.deepEqual(subCube.attributes.edge.seam.data, jsSubCube.attributes.edge.seam.data, `${name} edge seam`);
    assert.deepEqual(subCube.attributes.edge.crease.data, jsSubCube.attributes.edge.crease.data, `${name} edge crease`);
    assert.deepEqual(subCube.attributes.edge.bevel_weight.data, jsSubCube.attributes.edge.bevel_weight.data, `${name} edge bevel_weight`);
    assert.equal(subCube.attributes.corner.uv.data.length, jsSubCube.attributes.corner.uv.data.length, `${name} corner uv length`);

    const creaseMask = new Float64Array(cubeWithAttrs.edgeCount).fill(2.5);
    const subCreased = kernel.subdivideMesh(cubeWithAttrs, { levels: 2, edgeSharpness: creaseMask });
    assert.ok(maxPositionDelta(subCreased, jsSubCreased) < 1e-6, `${name} subCreased positions`);

    const subCyl = kernel.subdivideMesh(testCyl, { levels: 1 });
    assert.equal(subCyl.vertexCount, jsSubCyl.vertexCount, `${name} subCyl vertexCount`);
    assert.ok(maxPositionDelta(subCyl, jsSubCyl) < 1e-6, `${name} subCyl positions`);

    const merged = kernel.mergeByDistance(duplicateMesh, 0.001);
    assert.equal(merged.removedVertices, jsMerged.removedVertices, `${name} merge removedVertices`);
    assert.equal(merged.mesh.vertexCount, jsMerged.mesh.vertexCount, `${name} merge vertexCount`);
    assert.equal(merged.mesh.faceCount, jsMerged.mesh.faceCount, `${name} merge faceCount`);

    const recalced = kernel.recalcNormals(invertedCube, { inside: false });
    assert.ok(recalced.flippedCount > 0, `${name} recalcNormals should flip inverted faces`);
    assert.ok(meshSignedVolume(recalced.mesh) > 0.99, `${name} recalcNormals outward volume`);
    const validated = kernel.validateMesh(recalced.mesh);
    assert.equal(validated.ok, true, `${name} validateMesh ok after recalcNormals`);
    assert.equal(validated.invertedWindingEdges, 0, `${name} zero inverted winding edges`);

    for (const recalcCase of jsRecalcCases) {
      const rsRecalc = kernel.recalcNormals(recalcCase.inputMesh, { inside: recalcCase.inside });
      assert.equal(
        rsRecalc.flippedCount,
        recalcCase.expected.flippedCount,
        `${name} recalcNormals ${recalcCase.label} inside=${recalcCase.inside} flippedCount`,
      );
      assert.deepEqual(
        Array.from(rsRecalc.mesh.cornerVertices),
        Array.from(recalcCase.expected.mesh.cornerVertices),
        `${name} recalcNormals ${recalcCase.label} inside=${recalcCase.inside} cornerVertices`,
      );
      assert.equal(maxPositionDelta(rsRecalc.mesh, recalcCase.expected.mesh), 0);
      if (recalcCase.inputMesh.attributes?.corner?.uv) {
        assert.deepEqual(
          Array.from(rsRecalc.mesh.attributes.corner.uv.data),
          Array.from(recalcCase.expected.mesh.attributes.corner.uv.data),
          `${name} recalcNormals ${recalcCase.label} corner uv gather`,
        );
      }
    }

    const bevelCases = [
      {
        label: 'edge-round',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.1, segments: 3, profile: 0.5, clampOverlap: true, name: 'bevel' },
      },
      {
        label: 'profile-0.7',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.12, segments: 4, profile: 0.7, clampOverlap: true, name: 'bevel' },
      },
      {
        label: 'profile-clamped',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.1, segments: 3, profile: 1.0, clampOverlap: true, name: 'bevel' },
      },
      {
        label: 'overlap-clamped',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.8, segments: 2, profile: 0.5, clampOverlap: true, name: 'bevel' },
      },
      {
        label: 'vertex-bevel',
        mesh: cubeWithAttrs,
        selection: new Uint8Array(cubeWithAttrs.vertexCount).fill(1),
        options: { width: 0.15, segments: 2, profile: 0.5, affect: 'vertices', clampOverlap: true, name: 'vbevel' },
      },
      {
        label: 'cutoff-corners',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.1, segments: 3, profile: 0.5, vmeshMethod: 'cutoff', miterOuter: 'arc', clampOverlap: true, name: 'cut' },
      },
      {
        label: 'offset-width-markings',
        mesh: cubeWithAttrs,
        selection: selectEdges(cubeWithAttrs, { all: true }, edgeFaces(cubeWithAttrs)),
        options: { width: 0.1, segments: 2, profile: 0.5, offsetType: 'width', markSeam: true, markSharp: true, clampOverlap: true, name: 'mark' },
      },
    ];

    for (const bevelCase of bevelCases) {
      const rule = bevelCase.options.affect === 'vertices' ? { all: true } : { all: true };
      const jsBevel = bevelEdges(bevelCase.mesh, rule, bevelCase.options);
      const rsBevel = kernel.bevelMesh(bevelCase.mesh, bevelCase.selection, bevelCase.options);
      assert.equal(rsBevel.mesh.vertexCount, jsBevel.mesh.vertexCount, `${name} bevel ${bevelCase.label} vertexCount`);
      assert.equal(rsBevel.mesh.faceCount, jsBevel.mesh.faceCount, `${name} bevel ${bevelCase.label} faceCount`);
      assert.equal(rsBevel.mesh.edgeCount, jsBevel.mesh.edgeCount, `${name} bevel ${bevelCase.label} edgeCount`);
      assert.equal(rsBevel.bevelEdges, jsBevel.bevelEdges, `${name} bevel ${bevelCase.label} bevelEdges`);
      assert.equal(rsBevel.stripFaces, jsBevel.stripFaces, `${name} bevel ${bevelCase.label} stripFaces`);
      assert.equal(rsBevel.cornerFaces, jsBevel.cornerFaces, `${name} bevel ${bevelCase.label} cornerFaces`);
      assert.equal(rsBevel.filledCorners, jsBevel.filledCorners, `${name} bevel ${bevelCase.label} filledCorners`);
      assert.equal(rsBevel.profileClamped, jsBevel.profileClamped, `${name} bevel ${bevelCase.label} profileClamped`);
      assert.equal(rsBevel.clamped, jsBevel.clamped, `${name} bevel ${bevelCase.label} clamped`);
      assert.ok(Math.abs(rsBevel.width - jsBevel.width) < 1e-6, `${name} bevel ${bevelCase.label} width`);
      assert.ok(maxPositionDelta(rsBevel.mesh, jsBevel.mesh) < 1e-5, `${name} bevel ${bevelCase.label} positions`);
      assert.deepEqual(meshTags(rsBevel.mesh), meshTags(jsBevel.mesh), `${name} bevel ${bevelCase.label} tags`);
      if (bevelCase.options.markSeam) {
        assert.deepEqual(rsBevel.mesh.attributes.edge.seam.data, jsBevel.mesh.attributes.edge.seam.data, `${name} bevel ${bevelCase.label} seam`);
      }
      if (bevelCase.options.markSharp) {
        assert.deepEqual(rsBevel.mesh.attributes.edge.sharp.data, jsBevel.mesh.attributes.edge.sharp.data, `${name} bevel ${bevelCase.label} sharp`);
      }
    }

    const sphereInput = meshFromGeometry(sphere(24, 12));
    const unitBase = buildUnitCubeMesh();
    const openBox = subdivideMesh(createMeshData({
      positions: unitBase.positions,
      faceOffsets: unitBase.faceOffsets.slice(0, 6),
      cornerVertices: unitBase.cornerVertices.slice(0, 20),
    }), { levels: 1 });
    const decimateCases = [
      { label: 'sphere', mesh: sphereInput, ratio: 0.35 },
      { label: 'open-box', mesh: openBox, ratio: 0.5 },
      { label: 'tagged-subcube', mesh: jsSubCube, ratio: 0.5 },
    ];
    for (const decCase of decimateCases) {
      const jsDec = decimateMesh(decCase.mesh, { ratio: decCase.ratio });
      const rsDec = kernel.decimateMesh(decCase.mesh, decCase.ratio);
      assert.equal(rsDec.triangles.before, jsDec.triangles.before, `${name} decimate ${decCase.label} before`);
      assert.equal(rsDec.reachedTarget, jsDec.reachedTarget, `${name} decimate ${decCase.label} reachedTarget`);
      assert.ok(
        Math.abs(rsDec.triangles.after - jsDec.triangles.after) <= 4,
        `${name} decimate ${decCase.label} after ${rsDec.triangles.after} vs ${jsDec.triangles.after}`,
      );
      assert.deepEqual(meshTags(rsDec.mesh), meshTags(jsDec.mesh), `${name} decimate ${decCase.label} tags`);
    }

    const cubeForRemesh = buildUnitCubeMesh();
    for (const mode of ['voxel', 'blocks', 'smooth', 'sharp']) {
      const options = { mode, resolution: 10, smoothIterations: 2, sharpness: 1 };
      const jsRem = remeshMesh(cubeForRemesh, options);
      const rsRem = kernel.remeshMesh(cubeForRemesh, options);
      assert.ok(Math.abs(rsRem.voxelSize - jsRem.voxelSize) < 1e-9, `${name} remesh ${mode} voxelSize`);
      assert.equal(rsRem.cells, jsRem.cells, `${name} remesh ${mode} cells`);
      assert.equal(rsRem.mesh.faceCount, jsRem.mesh.faceCount, `${name} remesh ${mode} faceCount`);
      assert.equal(rsRem.mesh.vertexCount, jsRem.mesh.vertexCount, `${name} remesh ${mode} vertexCount`);
      assert.ok(meshSignedVolume(rsRem.mesh) > 0.5, `${name} remesh ${mode} volume`);
      assert.ok(maxPositionDelta(rsRem.mesh, jsRem.mesh) < 1e-4, `${name} remesh ${mode} positions`);
    }

    const soupInvertedCube = buildUnitCubeMesh({ invertFirstTwoFaces: true });
    const soupCrackedCube = createMeshData({
      positions: cubeForRemesh.positions,
      faceOffsets: cubeForRemesh.faceOffsets.slice(0, 6),
      cornerVertices: cubeForRemesh.cornerVertices.slice(0, 20),
    });
    const soupCases = [
      { label: 'inverted-solid', mesh: soupInvertedCube, options: { mode: 'soup', resolution: 12, sharpness: 1, shellThickness: 0 } },
      { label: 'cracked-solid', mesh: soupCrackedCube, options: { mode: 'soup', resolution: 12, sharpness: 1, shellThickness: 0 } },
      { label: 'open-box-shell', mesh: soupCrackedCube, options: { mode: 'soup', resolution: 14, sharpness: 1, shellThickness: 0.16 } },
    ];
    for (const soupCase of soupCases) {
      const jsRem = remeshMesh(soupCase.mesh, soupCase.options);
      const rsRem = kernel.remeshMesh(soupCase.mesh, soupCase.options);
      assert.ok(Math.abs(rsRem.voxelSize - jsRem.voxelSize) < 1e-9, `${name} remesh soup ${soupCase.label} voxelSize`);
      assert.equal(rsRem.cells, jsRem.cells, `${name} remesh soup ${soupCase.label} cells`);
      assert.equal(rsRem.mesh.faceCount, jsRem.mesh.faceCount, `${name} remesh soup ${soupCase.label} faceCount`);
      assert.equal(rsRem.mesh.vertexCount, jsRem.mesh.vertexCount, `${name} remesh soup ${soupCase.label} vertexCount`);
      assert.ok(meshSignedVolume(rsRem.mesh) > 0.25, `${name} remesh soup ${soupCase.label} volume`);
      assert.ok(maxPositionDelta(rsRem.mesh, jsRem.mesh) < 1e-4, `${name} remesh soup ${soupCase.label} positions`);
    }

    const uvSphere = meshFromGeometry(sphere(16, 8));
    for (const method of ['conformal', 'angle_based']) {
      const jsUnwrap = unwrapUv(uvSphere, { method });
      const rsUnwrap = kernel.unwrapUv(uvSphere, jsUnwrap.mesh.attributes.edge.seam.data, {
        method,
        margin: 0.01,
        maxDistortion: 0.25,
      });
      assert.equal(rsUnwrap.islands, jsUnwrap.islands, `${name} unwrap ${method} islands`);
      assert.equal(rsUnwrap.flipped, 0, `${name} unwrap ${method} flipped`);
      assert.ok(Math.abs(rsUnwrap.utilization - jsUnwrap.utilization) < 1e-4, `${name} unwrap ${method} util`);
    }

    const projectedCube = projectUv(buildUnitCubeMesh(), { mode: 'cube', pack: false }).mesh;
    const jsPack = packUvIslands(projectedCube, { shape: 'aabb', rotationMethod: 'axis_aligned' });
    const rsPack = kernel.packUvIslands(projectedCube, { shape: 'aabb', rotationMethod: 'axis_aligned', margin: 0.01 });
    assert.equal(rsPack.islands, jsPack.islands, `${name} pack islands`);
    assert.ok(rsPack.utilization > 0.4, `${name} pack utilization`);

    const sculptSphere = meshFromGeometry(sphere(24, 12));
    const sculptStrokes = [
      { type: 'mask', center: [0, -1, 0], radius: 0.5, strength: 0.9, falloff: 'constant' },
      { type: 'smooth_mask', center: [0, -1, 0], radius: 0.5, strength: 0.4, falloff: 'smooth' },
      { type: 'inflate', center: [0, 1, 0], radius: 0.6, strength: 0.15, falloff: 'smooth' },
      { type: 'displace', center: [1, 0, 0], radius: 0.5, strength: 0.12, direction: [1, 0, 0], falloff: 'sphere' },
      { type: 'draw', center: [0, 0, 1], radius: 0.6, strength: 0.14, falloff: 'sharp' },
      { type: 'clay', center: [0, 0, 1], radius: 0.6, strength: 0.1, falloff: 'linear' },
      { type: 'grab', center: [0, 1, 0], radius: 0.5, strength: 0.5, delta: [0, 0.2, 0], falloff: 'smooth' },
      { type: 'pinch', center: [0, 0, 1], radius: 0.45, strength: 0.2, falloff: 'sphere' },
      { type: 'crease', center: [0, 0, 1], radius: 0.45, strength: -0.06, pinch: 0.5, falloff: 'smooth' },
      { type: 'flatten', center: [0, 0, 1], radius: 0.5, strength: 0.4, falloff: 'linear' },
      { type: 'scrape', center: [0, 0, 1], radius: 0.5, strength: 0.4, falloff: 'smooth' },
      { type: 'smooth', center: [0, 0, 1], radius: 0.7, strength: 0.3, falloff: 'smooth' },
    ];
    const sculptSelectRule = { inside: { min: [-2, -0.5, -2], max: [2, 2, 2] } };
    const sculptSelection = selectedVertices(sculptSphere, sculptSelectRule);
    const jsSculpted = sculptMesh(sculptSphere, {
      select: sculptSelectRule,
      strokes: sculptStrokes,
      symmetry: ['x'],
    });
    const rsSculpted = kernel.sculptMesh(sculptSphere, sculptStrokes, {
      selectionMask: sculptSelection,
      symmetry: ['x'],
    });
    assert.equal(rsSculpted.movedVertices, jsSculpted.movedVertices, `${name} sculpt movedVertices`);
    let maxSculptDiff = 0;
    for (let index = 0; index < rsSculpted.positions.length; index++) {
      maxSculptDiff = Math.max(maxSculptDiff, Math.abs(rsSculpted.positions[index] - jsSculpted.mesh.positions[index]));
    }
    assert.ok(maxSculptDiff < 1e-4, `${name} sculpt positions diff ${maxSculptDiff}`);
    assert.ok(rsSculpted.mask && jsSculpted.mesh.attributes.point.mask, `${name} sculpt mask returned`);
    let maxMaskDiff = 0;
    for (let index = 0; index < rsSculpted.mask.length; index++) {
      maxMaskDiff = Math.max(maxMaskDiff, Math.abs(rsSculpted.mask[index] - jsSculpted.mesh.attributes.point.mask.data[index]));
    }
    assert.ok(maxMaskDiff < 1e-4, `${name} sculpt mask diff ${maxMaskDiff}`);
  }
});

test('installNativeMeshKernelAccelerators routes dense bevel, mergeByDistance, normals, decimate, and remesh with JS parity', () => {
  const nativeBinary = resolveNativeMeshKernelBinary();
  const wasmPath = defaultMeshKernelWasmPath();
  if (!nativeBinary && !wasmPath) {
    return;
  }
  const denseSphere = meshFromGeometry(sphere(32, 16));
  const invertedSphereCorners = new Uint32Array(denseSphere.cornerVertices);
  for (let faceIndex = 0; faceIndex < denseSphere.faceCount; faceIndex += 2) {
    const start = denseSphere.faceOffsets[faceIndex];
    const end = denseSphere.faceOffsets[faceIndex + 1];
    invertedSphereCorners.subarray(start, end).reverse();
  }
  const invertedSphere = createMeshData({
    positions: denseSphere.positions,
    faceOffsets: denseSphere.faceOffsets,
    cornerVertices: invertedSphereCorners,
  });
  const jsBevel = bevelEdges(denseSphere, { all: true }, { width: 0.01, segments: 2, profile: 0.5 });
  const jsMerged = mergeByDistance(denseSphere, 0.005);
  const jsRecalced = recalculateNormals(invertedSphere, { inside: false });
  const jsDecimated = decimateMesh(denseSphere, { ratio: 0.4 });
  const jsRemeshed = remeshMesh(denseSphere, { mode: 'voxel', resolution: 14 });
  const jsUnwrapped = unwrapUv(denseSphere, { method: 'angle_based' });
  const projectedCylinder = projectUv(meshFromGeometry(cylinder(16, 0, 1)), { mode: 'cylinder', pack: false }).mesh;
  const jsPacked = packUvIslands(projectedCylinder, { shape: 'convex', rotationMethod: 'cardinal' });
  const sculptEdits = {
    strokes: [
      { type: 'mask', center: [0, -1, 0], radius: 0.4, strength: 0.8, falloff: 'constant' },
      { type: 'draw', center: [0, 1, 0], radius: 0.6, strength: 0.2, falloff: 'sphere' },
      { type: 'grab', center: [1, 0, 0], radius: 0.5, strength: 1, delta: [0.25, 0, 0] },
    ],
    symmetry: ['x'],
  };
  const jsSculpt = sculptMesh(denseSphere, sculptEdits);

  const installed = installNativeMeshKernelAccelerators();
  assert.equal(installed, true);
  try {
    const accelBevel = bevelEdges(denseSphere, { all: true }, { width: 0.01, segments: 2, profile: 0.5 });
    const accelMerged = mergeByDistance(denseSphere, 0.005);
    const accelRecalced = recalculateNormals(invertedSphere, { inside: false });
    const accelDecimated = decimateMesh(denseSphere, { ratio: 0.4 });
    const accelRemeshed = remeshMesh(denseSphere, { mode: 'voxel', resolution: 14 });
    const accelUnwrapped = unwrapUv(denseSphere, { method: 'angle_based' });
    const accelPacked = packUvIslands(projectedCylinder, { shape: 'convex', rotationMethod: 'cardinal' });
    const accelSculpt = sculptMesh(denseSphere, sculptEdits);
    assert.equal(accelBevel.mesh.vertexCount, jsBevel.mesh.vertexCount);
    assert.equal(accelBevel.mesh.faceCount, jsBevel.mesh.faceCount);
    assert.ok(maxPositionDelta(accelBevel.mesh, jsBevel.mesh) < 1e-5);
    assert.equal(accelMerged.removedVertices, jsMerged.removedVertices);
    assert.equal(accelMerged.mesh.vertexCount, jsMerged.mesh.vertexCount);
    assert.equal(accelMerged.mesh.faceCount, jsMerged.mesh.faceCount);
    assert.equal(accelRecalced.flippedCount, jsRecalced.flippedCount);
    assert.ok(meshSignedVolume(accelRecalced.mesh) > 0);
    assert.deepEqual(Array.from(accelRecalced.mesh.cornerVertices), Array.from(jsRecalced.mesh.cornerVertices));
    assert.equal(accelDecimated.triangles.before, jsDecimated.triangles.before);
    assert.equal(accelDecimated.reachedTarget, jsDecimated.reachedTarget);
    assert.equal(accelRemeshed.mesh.faceCount, jsRemeshed.mesh.faceCount);
    assert.ok(maxPositionDelta(accelRemeshed.mesh, jsRemeshed.mesh) < 1e-4);
    assert.equal(accelUnwrapped.islands, jsUnwrapped.islands);
    assert.equal(accelUnwrapped.flipped, 0);
    assert.equal(accelPacked.islands, jsPacked.islands);
    assert.equal(accelSculpt.movedVertices, jsSculpt.movedVertices);
    assert.ok(maxPositionDelta(accelSculpt.mesh, jsSculpt.mesh) < 1e-4);
  } finally {
    setTriangleBvhAccelerator(null);
    setSubdivideAccelerator(null);
    setBevelAccelerator(null);
    setMergeByDistanceAccelerator(null);
    setRecalcNormalsAccelerator(null);
    setDecimateAccelerator(null);
    setRemeshAccelerator(null);
    setUvUnwrapAccelerator(null);
    setUvPackAccelerator(null);
    setSculptAccelerator(null);
  }
});
