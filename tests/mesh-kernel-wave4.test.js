// Tests for Wave 4 M1: safe Rust mesh kernel opcodes 14..18, WASM SIMD build, and MeshoptDecoder parity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { decodeMeshoptViews } from '../src/gltf-meshopt.js';
import { sphere, torus } from '../src/geometry.js';
import { createMeshData, deriveEdges, meshFromGeometry, meshTags, TAG_PREFIX } from '../src/mesh.js';
import { setLaplacianDeformAccelerator, setMeshDeformAccelerator } from '../src/mesh-advanced-deform.js';
import { setBevelAccelerator } from '../src/mesh-bevel.js';
import { decimateMesh, setDecimateAccelerator } from '../src/mesh-decimate.js';
import { lintMesh } from '../src/mesh-lint.js';
import { bakeHighToLowNormalMap, bakeMeshMap, prepareSurface, triangleCorners } from '../src/mesh-map-bake.js';
import { setRecalcNormalsAccelerator } from '../src/mesh-normals.js';
import { setMergeByDistanceAccelerator } from '../src/mesh-ops.js';
import { setRemeshAccelerator } from '../src/mesh-remesh.js';
import { setSculptAccelerator } from '../src/mesh-sculpt.js';
import { setSubdivideAccelerator, subdivideMesh } from '../src/mesh-subdivide.js';
import { setUvUnwrapAccelerator } from '../src/mesh-uv.js';
import { setUvPackAccelerator } from '../src/mesh-uv-project.js';
import { setTriangleBvhAccelerator } from '../src/triangle-bvh.js';
import {
  decodeBakeMapsChunkResponse,
  decodeDecimateExResponse,
  decodePackOptimizeResponse,
  decodeQuadRetopoResponse,
  decodeSegmentPartsResponse,
  encodeBakeMapsChunkRequest,
  encodeDecimateExRequest,
  encodePackOptimizeRequest,
  encodeQuadRetopoRequest,
  encodeSegmentPartsRequest,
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

const rootDirectory = fileURLToPath(new URL('..', import.meta.url));

function buildUnitCube({ withAttributes = false } = {}) {
  const positions = new Float32Array([
    -0.5, -0.5, -0.5,
     0.5, -0.5, -0.5,
     0.5,  0.5, -0.5,
    -0.5,  0.5, -0.5,
    -0.5, -0.5,  0.5,
     0.5, -0.5,  0.5,
     0.5,  0.5,  0.5,
    -0.5,  0.5,  0.5,
  ]);
  const faceOffsets = new Uint32Array([0, 4, 8, 12, 16, 20, 24]);
  const cornerVertices = new Uint32Array([
    0, 3, 2, 1,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ]);
  if (!withAttributes) {
    return createMeshData({ positions, faceOffsets, cornerVertices });
  }
  const edges = deriveEdges(8, faceOffsets, cornerVertices);
  const edgeCount = edges.edgeCount;
  const seam = new Uint8Array(edgeCount);
  seam[0] = 1;
  seam[4] = 1;
  const sharp = new Uint8Array(edgeCount);
  sharp[1] = 1;
  sharp[5] = 1;
  const materialSlot = new Uint8Array([0, 1, 0, 0, 1, 1]);
  const topTag = new Uint8Array([0, 1, 0, 0, 0, 0]);
  const cornerUvs = new Float32Array(cornerVertices.length * 2);
  const quadUvs = [0, 0, 1, 0, 1, 1, 0, 1];
  for (let face = 0; face < 6; face++) {
    for (let corner = 0; corner < 4; corner++) {
      cornerUvs[(face * 4 + corner) * 2] = quadUvs[corner * 2];
      cornerUvs[(face * 4 + corner) * 2 + 1] = quadUvs[corner * 2 + 1];
    }
  }
  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    edgeVertices: edges.edgeVertices,
    cornerEdges: edges.cornerEdges,
    attributes: {
      edge: {
        seam: { data: seam, size: 1 },
        sharp: { data: sharp, size: 1 },
      },
      face: {
        material_slot: { data: materialSlot, size: 1 },
        [`${TAG_PREFIX}top`]: { data: topTag, size: 1 },
      },
      corner: {
        uv: { data: cornerUvs, size: 2 },
      },
    },
  });
}

function assertCleanManifoldMesh(mesh, label) {
  const report = lintMesh(mesh);
  assert.equal(report.problems.some(problem => problem.kind === 'non-manifold-edge'), false, `${label} non-manifold-edge`);
  assert.equal(report.problems.some(problem => problem.kind === 'inconsistent-winding'), false, `${label} inconsistent-winding`);
  assert.equal(report.problems.some(problem => problem.kind === 'degenerate-face'), false, `${label} degenerate-face`);
}

function getRunners() {
  const nativeBinary = resolveNativeMeshKernelBinary();
  const wasmPath = defaultMeshKernelWasmPath();
  const runners = [];
  if (nativeBinary) {
    runners.push({ name: 'native', kernel: createNativeMeshKernel({ binaryPath: nativeBinary }) });
  }
  if (wasmPath) {
    const wasmBytes = readFileSync(wasmPath);
    runners.push({ name: 'wasm-sync', kernel: createWasmMeshKernelSync(wasmBytes), wasmBytes });
  }
  return runners;
}

test('CMSH0001 Wave 4 opcodes 14..18 encode valid headers and decode error envelopes', () => {
  const cube = buildUnitCube({ withAttributes: true });
  const frames = [
    [encodeQuadRetopoRequest(cube, { targetFaces: 48, mode: 'quad_flow' }), MESH_KERNEL_OPS.QUAD_RETOPO],
    [encodeDecimateExRequest(cube, { ratio: 0.5, delimit: ['material', 'seam', 'sharp', 'uv'] }), MESH_KERNEL_OPS.DECIMATE_EX],
    [encodeSegmentPartsRequest(cube, { mode: 'semantic', sealCaps: true }), MESH_KERNEL_OPS.SEGMENT_PARTS],
    [encodePackOptimizeRequest({ positions: cube.positions, indices: new Uint32Array([0, 1, 2]) }), MESH_KERNEL_OPS.PACK_OPTIMIZE],
    [encodeBakeMapsChunkRequest({ jobKey: 9n, mesh: cube, mapKind: 'ao', resolution: 8, texelCount: 64 }), MESH_KERNEL_OPS.BAKE_MAPS_CHUNK],
  ];
  for (const [frame, expectedOp] of frames) {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    assert.equal(new TextDecoder().decode(frame.subarray(0, 8)), MESH_KERNEL_MAGIC);
    assert.equal(view.getUint32(8, true), expectedOp);
    assert.equal(view.getUint32(16, true), frame.byteLength - MESH_KERNEL_HEADER_BYTES);
  }

  const errorMessage = 'Wave 4 kernel refusal';
  const errorBytes = new TextEncoder().encode(errorMessage);
  const errorResponse = new Uint8Array(16 + errorBytes.byteLength);
  errorResponse.set(new TextEncoder().encode(MESH_KERNEL_MAGIC), 0);
  const errorView = new DataView(errorResponse.buffer);
  errorView.setUint32(8, 1, true);
  errorView.setUint32(12, errorBytes.byteLength, true);
  errorResponse.set(errorBytes, 16);

  assert.throws(() => decodeQuadRetopoResponse(errorResponse), /Wave 4 kernel refusal/);
  assert.throws(() => decodeDecimateExResponse(errorResponse), /Wave 4 kernel refusal/);
  assert.throws(() => decodeSegmentPartsResponse(errorResponse), /Wave 4 kernel refusal/);
  assert.throws(() => decodePackOptimizeResponse(errorResponse), /Wave 4 kernel refusal/);
  assert.throws(() => decodeBakeMapsChunkResponse(errorResponse), /Wave 4 kernel refusal/);
});

test('RUST_SOURCE_FILES in mesh-kernel-native.js includes every module in tools/mesh-kernel-rs/src', () => {
  const nativeSource = readFileSync(resolve(rootDirectory, 'src', 'mesh-kernel-native.js'), 'utf8');
  const rustFiles = readdirSync(resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'src'))
    .filter(name => name.endsWith('.rs'));
  for (const fileName of rustFiles) {
    assert.ok(nativeSource.includes(`'${fileName}'`), `RUST_SOURCE_FILES is missing ${fileName}`);
  }
});

test('OP_QUAD_RETOPO (14) produces clean manifold quad-dominant meshes across modes', async () => {
  const runners = getRunners();
  assert.ok(runners.length > 0, 'Expected built native or WASM mesh kernel.');

  const cube = buildUnitCube();
  const sphereMesh = meshFromGeometry(sphere(24, 12));

  for (const { name, kernel, wasmBytes } of runners) {
    const activeKernel = wasmBytes ? await createWasmMeshKernel(wasmBytes) : kernel;
    for (const [label, inputMesh, targetFaces, mode] of [
      ['cube-quad-flow', cube, 96, 'quad_flow'],
      ['cube-sharp', cube, 96, 'sharp'],
      ['sphere-quad-flow', sphereMesh, 200, 'quad_flow'],
      ['sphere-soup', sphereMesh, 200, 'soup'],
    ]) {
      const outcome = activeKernel.quadRetopo(inputMesh, {
        targetFaces,
        mode,
        relaxIterations: 3,
        creaseAngle: 30,
        preserveBoundaries: true,
      });
      assert.ok(
        Math.abs(outcome.mesh.faceCount - targetFaces) <= targetFaces * 0.15,
        `${name} ${label}: expected within 15% of ${targetFaces}, got ${outcome.mesh.faceCount}`,
      );
      let quadCount = 0;
      for (let face = 0; face < outcome.mesh.faceCount; face++) {
        if (outcome.mesh.faceOffsets[face + 1] - outcome.mesh.faceOffsets[face] === 4) {
          quadCount++;
        }
      }
      assert.ok(quadCount / outcome.mesh.faceCount >= 0.85, `${name} ${label}: quadShare too low`);
      assert.ok(outcome.meanQuadQuality > 0.65, `${name} ${label}: meanQuadQuality ${outcome.meanQuadQuality}`);
      assertCleanManifoldMesh(outcome.mesh, `${name} ${label}`);
    }
  }
});

test('OP_DECIMATE_EX (15) preserves material_slot, corner uv, seam, sharp, and tags', () => {
  const runners = getRunners();
  assert.ok(runners.length > 0, 'Expected built native or WASM mesh kernel.');

  const cube = buildUnitCube({ withAttributes: true });
  const subdivided = subdivideMesh(cube, { levels: 2 });

  for (const { name, kernel } of runners) {
    const outcome = kernel.decimateMeshEx(subdivided, {
      ratio: 0.35,
      delimit: ['normal', 'material', 'seam', 'sharp', 'uv'],
      angleLimit: 30,
      barrierWeight: 100,
      uvTolerance: 1e-5,
    });
    assert.ok(outcome.triangles.after < outcome.triangles.before, `${name} should reduce triangle count`);
    assertCleanManifoldMesh(outcome.mesh, `${name} decimateMeshEx`);
    assert.ok(outcome.mesh.attributes.face.material_slot, `${name} keeps material_slot`);
    assert.ok(outcome.mesh.attributes.corner.uv, `${name} keeps corner uv`);
    assert.ok(outcome.mesh.attributes.edge.seam, `${name} keeps edge seam`);
    assert.ok(outcome.mesh.attributes.edge.sharp, `${name} keeps edge sharp`);
    assert.ok(meshTags(outcome.mesh).includes('top'), `${name} keeps tag:top`);
  }
});

test('OP_SEGMENT_PARTS (16) segments loose, material, and semantic parts with watertight caps', () => {
  const runners = getRunners();
  assert.ok(runners.length > 0, 'Expected built native or WASM mesh kernel.');

  const cube = buildUnitCube({ withAttributes: true });
  const secondCube = buildUnitCube();
  const translatedPositions = new Float32Array(secondCube.positions.length);
  for (let index = 0; index < secondCube.positions.length; index += 3) {
    translatedPositions[index] = secondCube.positions[index] + 3;
    translatedPositions[index + 1] = secondCube.positions[index + 1];
    translatedPositions[index + 2] = secondCube.positions[index + 2];
  }
  const combinedPositions = new Float32Array(cube.positions.length + translatedPositions.length);
  combinedPositions.set(cube.positions, 0);
  combinedPositions.set(translatedPositions, cube.positions.length);
  const combinedCorners = new Uint32Array(cube.cornerVertices.length + secondCube.cornerVertices.length);
  combinedCorners.set(cube.cornerVertices, 0);
  for (let index = 0; index < secondCube.cornerVertices.length; index++) {
    combinedCorners[cube.cornerVertices.length + index] = secondCube.cornerVertices[index] + 8;
  }
  const combinedOffsets = new Uint32Array(13);
  for (let face = 0; face <= 12; face++) {
    combinedOffsets[face] = face * 4;
  }
  const twoCubes = createMeshData({
    positions: combinedPositions,
    faceOffsets: combinedOffsets,
    cornerVertices: combinedCorners,
  });

  for (const { name, kernel } of runners) {
    const loose = kernel.segmentParts(twoCubes, { mode: 'loose', sealCaps: false });
    assert.equal(loose.parts.length, 2, `${name} loose parts`);
    assert.equal(loose.parts[0].faceCount, 6);
    assert.equal(loose.parts[1].faceCount, 6);
    assert.ok(Math.abs(loose.parts[1].pivot[0] - 3) < 1e-4);

    const byMaterial = kernel.segmentParts(cube, {
      mode: 'material',
      minFacesPerPart: 1,
      sealCaps: true,
    });
    assert.equal(byMaterial.parts.length, 2, `${name} material parts`);
    for (const part of byMaterial.parts) {
      assert.ok(part.sealedMesh, `${name} sealedMesh returned`);
      assertCleanManifoldMesh(part.sealedMesh, `${name} sealed part`);
      assert.equal(
        lintMesh(part.sealedMesh).problems.some(problem => problem.kind === 'boundary-edge'),
        false,
        `${name} sealed part has zero boundary edges`,
      );
    }

    const semantic = kernel.segmentParts(cube, {
      mode: 'semantic',
      creaseAngle: 35,
      minFacesPerPart: 1,
      sealCaps: false,
    });
    assert.ok(semantic.parts.length >= 2, `${name} semantic parts splits sharp cube edges`);
  }
});

test('OP_PACK_OPTIMIZE (17) bitstream decodes cleanly via official MeshoptDecoder and decodeMeshoptViews', async () => {
  await MeshoptDecoder.ready;
  const runners = getRunners();
  assert.ok(runners.length > 0, 'Expected built native or WASM mesh kernel.');

  const sphereGeometry = sphere(24, 12);
  const originalVertexCount = sphereGeometry.positions.length / 3;
  // Append one unreferenced vertex at the end to verify vertexRemap sets 0xffffffff.
  const positionsWithUnused = new Float32Array(sphereGeometry.positions.length + 3);
  positionsWithUnused.set(sphereGeometry.positions, 0);
  positionsWithUnused.set([42, 42, 42], sphereGeometry.positions.length);
  const normalsWithUnused = new Float32Array(sphereGeometry.normals.length + 3);
  normalsWithUnused.set(sphereGeometry.normals, 0);
  normalsWithUnused.set([0, 1, 0], sphereGeometry.normals.length);
  const uvsWithUnused = new Float32Array(sphereGeometry.uvs.length + 2);
  uvsWithUnused.set(sphereGeometry.uvs, 0);
  uvsWithUnused.set([0.5, 0.5], sphereGeometry.uvs.length);

  for (const { name, kernel } of runners) {
    for (const { filter, quantBits, forceU32Indices } of [
      { filter: 'EXPONENTIAL', quantBits: 20, forceU32Indices: false },
      { filter: 'OCTAHEDRAL', quantBits: 8, forceU32Indices: false },
      { filter: 'OCTAHEDRAL', quantBits: 12, forceU32Indices: true },
      { filter: 'NONE', quantBits: 0, forceU32Indices: false },
    ]) {
      const outcome = kernel.packOptimize({
        positions: positionsWithUnused,
        normals: normalsWithUnused,
        uvs: uvsWithUnused,
        indices: sphereGeometry.indices,
        filter,
        quantBits,
        forceU32Indices,
      });

      assert.equal(outcome.vertexRemap.length, originalVertexCount + 1);
      assert.equal(outcome.vertexRemap[originalVertexCount], 0xffffffff, `${name} unreferenced vertex mapped to 0xffffffff`);
      assert.ok(outcome.postAcmr <= outcome.preAcmr + 1e-4, `${name} postAcmr <= preAcmr`);
      assert.equal(outcome.blocks.length, 4);

      const packedChunks = [];
      let byteOffset = 0;
      const bufferViews = outcome.blocks.map(block => {
        packedChunks.push(block.encodedBytes);
        const view = {
          buffer: 1,
          byteOffset: 0,
          byteLength: block.count * block.byteStride,
          byteStride: block.byteStride,
          extensions: {
            EXT_meshopt_compression: {
              buffer: 0,
              byteOffset,
              byteLength: block.encodedBytes.byteLength,
              count: block.count,
              byteStride: block.byteStride,
              mode: block.mode,
              filter: block.filter,
            },
          },
        };
        byteOffset += block.encodedBytes.byteLength;
        return view;
      });
      const combinedBuffer = new Uint8Array(byteOffset);
      let cursor = 0;
      for (const chunk of packedChunks) {
        combinedBuffer.set(chunk, cursor);
        cursor += chunk.byteLength;
      }

      const decodedMap = await decodeMeshoptViews(
        bufferViews,
        bufferIndex => (bufferIndex === 0 ? combinedBuffer : null),
        MeshoptDecoder,
      );
      assert.equal(decodedMap.size, 4, `${name} ${filter} decoded all 4 views`);

      const decodedPositionsBytes = decodedMap.get(0);
      const decodedPositions = new Float32Array(
        decodedPositionsBytes.buffer,
        decodedPositionsBytes.byteOffset,
        decodedPositionsBytes.byteLength / 4,
      );
      let maxPositionError = 0;
      for (let index = 0; index < outcome.positions.length; index++) {
        maxPositionError = Math.max(maxPositionError, Math.abs(decodedPositions[index] - outcome.positions[index]));
      }
      assert.ok(maxPositionError < 1e-4, `${name} ${filter} position round-trip max error ${maxPositionError}`);

      const decodedNormalsBytes = decodedMap.get(1);
      if (filter === 'OCTAHEDRAL') {
        const NormalCtor = quantBits <= 8 ? Int8Array : Int16Array;
        const scale = quantBits <= 8 ? 127 : 32767;
        const decodedNormals = new NormalCtor(
          decodedNormalsBytes.buffer,
          decodedNormalsBytes.byteOffset,
          decodedNormalsBytes.byteLength / NormalCtor.BYTES_PER_ELEMENT,
        );
        let maxNormalDotError = 0;
        const vertexCount = outcome.normals.length / 3;
        for (let vertex = 0; vertex < vertexCount; vertex++) {
          const dot = (decodedNormals[vertex * 4] / scale) * outcome.normals[vertex * 3]
            + (decodedNormals[vertex * 4 + 1] / scale) * outcome.normals[vertex * 3 + 1]
            + (decodedNormals[vertex * 4 + 2] / scale) * outcome.normals[vertex * 3 + 2];
          maxNormalDotError = Math.max(maxNormalDotError, 1 - dot);
        }
        assert.ok(maxNormalDotError < 0.02, `${name} ${filter} q=${quantBits} normal dot error ${maxNormalDotError}`);
      }

      const decodedIndicesBytes = decodedMap.get(3);
      const IndexCtor = forceU32Indices ? Uint32Array : Uint16Array;
      const decodedIndices = new IndexCtor(
        decodedIndicesBytes.buffer,
        decodedIndicesBytes.byteOffset,
        decodedIndicesBytes.byteLength / IndexCtor.BYTES_PER_ELEMENT,
      );
      assert.deepEqual(Array.from(decodedIndices), Array.from(outcome.indices), `${name} ${filter} indices exact match`);
    }

    // Also test INDICES (non-triangle-multiple sequence) decoding via MeshoptDecoder
    const sequenceResult = kernel.packOptimize({
      positions: positionsWithUnused,
      indices: new Uint32Array([0, 1, 2, 3, 4]),
      vertexCache: false,
      vertexFetch: false,
      encodeAttributes: false,
      encodeIndices: true,
    });
    assert.equal(sequenceResult.blocks.length, 1);
    assert.equal(sequenceResult.blocks[0].mode, 'INDICES');
    const decodedSequence = new Uint8Array(5 * 2);
    MeshoptDecoder.decodeGltfBuffer(
      decodedSequence,
      5,
      2,
      sequenceResult.blocks[0].encodedBytes,
      'INDICES',
      'NONE',
    );
    assert.deepEqual(Array.from(new Uint16Array(decodedSequence.buffer)), [0, 1, 2, 3, 4]);
  }
});

test('OP_BAKE_MAPS_CHUNK (18) caches BVH per jobKey and matches JS bakeMeshMap & bakeHighToLowNormalMap', () => {
  const runners = getRunners();
  assert.ok(runners.length > 0, 'Expected built native or WASM mesh kernel.');

  const sphereGeometry = sphere(16, 8);
  const sphereMesh = meshFromGeometry(sphereGeometry);
  const resolution = 32;
  const totalTexels = resolution * resolution;
  const halfTexels = totalTexels / 2;

  const surface = prepareSurface(sphereGeometry, 'ao', { resolution, rays: 8 });
  const jsAo = bakeMeshMap(sphereGeometry, 'ao', { resolution, rays: 8, seed: 7 });
  const jsThickness = bakeMeshMap(sphereGeometry, 'thickness', { resolution, rays: 8, seed: 7 });
  const jsCurvature = bakeMeshMap(sphereGeometry, 'curvature', { resolution, gain: 1.5 });

  const lowSphere = sphere(10, 5);
  const lowPositions = Float32Array.from(lowSphere.positions, value => value * 0.9);
  const lowGeom = { ...lowSphere, positions: lowPositions };
  const highSphere = sphere(16, 8);
  const highToLowSurface = prepareSurface(lowGeom, 'normal', { resolution, rays: 1 });
  const jsNormalMap = bakeHighToLowNormalMap(lowGeom, highSphere, { resolution, cage: 0.4, rayDistance: 0.6, bleed: 0 });

  function geometryToMeshWithAttributes(geometry) {
    const faceCount = geometry.indices.length / 3;
    const faceOffsets = Uint32Array.from({ length: faceCount + 1 }, (_, index) => index * 3);
    const cornerUvs = new Float32Array(geometry.indices.length * 2);
    for (let corner = 0; corner < geometry.indices.length; corner++) {
      const vertex = geometry.indices[corner];
      cornerUvs[corner * 2] = geometry.uvs[vertex * 2];
      cornerUvs[corner * 2 + 1] = geometry.uvs[vertex * 2 + 1];
    }
    return createMeshData({
      positions: geometry.positions,
      faceOffsets,
      cornerVertices: Uint32Array.from(geometry.indices),
      attributes: {
        point: { normal: { data: geometry.normals, size: 3 } },
        corner: { uv: { data: cornerUvs, size: 2 } },
      },
    });
  }

  const lowWithNormals = geometryToMeshWithAttributes(lowGeom);
  const highWithNormals = geometryToMeshWithAttributes(highSphere);

  for (const { name, kernel } of runners) {
    const isPersistentWorker = name !== 'native';
    const jobKey = BigInt(1001 + (name === 'native' ? 1 : 2));
    const chunkZero = kernel.bakeMapsChunk({
      jobKey,
      hasMesh: true,
      mesh: sphereMesh,
      mapKind: 'ao',
      resolution,
      texelStart: 0,
      texelCount: halfTexels,
      rays: 8,
      distance: 0,
      seed: 7,
      sign: 1,
      texelTriangles: surface.triangleOf.subarray(0, halfTexels),
      texelPoints: surface.points.subarray(0, halfTexels * 3),
    });
    const chunkOne = kernel.bakeMapsChunk({
      jobKey,
      hasMesh: !isPersistentWorker,
      mesh: isPersistentWorker ? null : sphereMesh,
      mapKind: 'ao',
      resolution,
      texelStart: halfTexels,
      texelCount: halfTexels,
      rays: 8,
      distance: 0,
      seed: 7,
      sign: 1,
      texelTriangles: surface.triangleOf.subarray(halfTexels),
      texelPoints: surface.points.subarray(halfTexels * 3),
    });
    assert.equal(chunkZero.kind, 'scalars');
    assert.equal(chunkOne.kind, 'scalars');
    for (let texel = 0; texel < totalTexels; texel++) {
      if (surface.triangleOf[texel] < 0) continue;
      const scalar = texel < halfTexels ? chunkZero.values[texel] : chunkOne.values[texel - halfTexels];
      const byteVal = Math.round(Math.min(1, Math.max(0, scalar)) * 255);
      assert.ok(Math.abs(byteVal - jsAo.data[texel * 4]) <= 1, `${name} ao texel ${texel}: ${byteVal} vs ${jsAo.data[texel * 4]}`);
    }

    const thicknessChunk = kernel.bakeMapsChunk({
      jobKey,
      hasMesh: !isPersistentWorker,
      mesh: isPersistentWorker ? null : sphereMesh,
      mapKind: 'thickness',
      resolution,
      texelStart: 0,
      texelCount: totalTexels,
      rays: 8,
      distance: 0,
      seed: 7,
      sign: -1,
      texelTriangles: surface.triangleOf,
      texelPoints: surface.points,
    });
    for (let texel = 0; texel < totalTexels; texel++) {
      if (surface.triangleOf[texel] < 0) continue;
      const byteVal = Math.round(Math.min(1, Math.max(0, thicknessChunk.values[texel])) * 255);
      assert.ok(Math.abs(byteVal - jsThickness.data[texel * 4]) <= 1, `${name} thickness texel ${texel}`);
    }

    const curvatureChunk = kernel.bakeMapsChunk({
      jobKey,
      hasMesh: !isPersistentWorker,
      mesh: isPersistentWorker ? null : sphereMesh,
      mapKind: 'curvature',
      resolution,
      texelStart: 0,
      texelCount: totalTexels,
      gain: 1.5,
      texelTriangles: surface.triangleOf,
      texelPoints: surface.points,
    });
    for (let texel = 0; texel < totalTexels; texel++) {
      if (surface.triangleOf[texel] < 0) continue;
      const byteVal = Math.round(Math.min(1, Math.max(0, curvatureChunk.values[texel])) * 255);
      assert.ok(Math.abs(byteVal - jsCurvature.data[texel * 4]) <= 2, `${name} curvature texel ${texel}: ${byteVal} vs ${jsCurvature.data[texel * 4]}`);
    }

    const normalResult = kernel.bakeMapsChunk({
      jobKey: jobKey + 100n,
      hasMesh: true,
      mesh: lowWithNormals,
      highMesh: highWithNormals,
      mapKind: 'normal_high_to_low',
      resolution,
      texelStart: 0,
      texelCount: totalTexels,
      distance: 0.4,
      radius: 0.6,
      texelTriangles: highToLowSurface.triangleOf,
      texelPoints: highToLowSurface.points,
    });
    assert.equal(normalResult.kind, 'normal_rgba');
    assert.equal(normalResult.rgba.length, totalTexels * 4);
    for (let texel = 0; texel < totalTexels; texel++) {
      if (highToLowSurface.triangleOf[texel] < 0) continue;
      for (let channel = 0; channel < 3; channel++) {
        const delta = Math.abs(normalResult.rgba[texel * 4 + channel] - jsNormalMap.data[texel * 4 + channel]);
        assert.ok(delta <= 2, `${name} normal texel ${texel} ch ${channel}: ${normalResult.rgba[texel * 4 + channel]} vs ${jsNormalMap.data[texel * 4 + channel]}`);
      }
    }
  }
  assert.ok(triangleCorners(sphereGeometry).length > 0);
});

test('installNativeMeshKernelAccelerators honors decimateMesh delimit barriers and preserves material_slot, uv, seam, sharp', () => {
  const geom = torus(0.34, 48, 24);
  const triCount = geom.indices.length / 3;
  const faceOffsets = new Uint32Array(triCount + 1);
  for (let face = 0; face <= triCount; face++) {
    faceOffsets[face] = face * 3;
  }
  const edges = deriveEdges(geom.positions.length / 3, faceOffsets, geom.indices);
  const materialSlots = new Uint8Array(triCount);
  const seamData = new Uint8Array(edges.edgeVertices.length / 2);
  const sharpData = new Uint8Array(edges.edgeVertices.length / 2);
  const cornerUvs = new Float32Array(geom.indices.length * 2);

  for (let face = 0; face < triCount; face++) {
    materialSlots[face] = face < triCount / 2 ? 0 : 1;
  }
  for (let corner = 0; corner < geom.indices.length; corner++) {
    const vertex = geom.indices[corner];
    cornerUvs[corner * 2] = (vertex % 24) / 24;
    cornerUvs[corner * 2 + 1] = Math.floor(vertex / 24) / 48;
  }
  if (seamData.length > 0) seamData[0] = 1;
  if (sharpData.length > 1) sharpData[1] = 1;

  const attributedMesh = createMeshData({
    positions: geom.positions,
    faceOffsets,
    cornerVertices: geom.indices,
    edgeVertices: edges.edgeVertices,
    cornerEdges: edges.cornerEdges,
    attributes: {
      face: { material_slot: { data: materialSlots, size: 1 } },
      corner: { uv: { data: cornerUvs, size: 2 } },
      edge: {
        seam: { data: seamData, size: 1 },
        sharp: { data: sharpData, size: 1 },
      },
    },
  });

  const installed = installNativeMeshKernelAccelerators();
  assert.equal(installed, true);
  try {
    const result = decimateMesh(attributedMesh, {
      ratio: 0.4,
      delimit: ['material', 'uv', 'seam', 'sharp', 'normal'],
      angleLimit: 30,
    });
    assert.ok(result.mesh.faceCount < triCount);
    assert.ok(result.mesh.attributes.face.material_slot, 'material_slot must be preserved');
    assert.ok(result.mesh.attributes.corner.uv, 'corner uv must be preserved');
    assert.ok(result.mesh.attributes.edge.seam, 'edge seam must be preserved');
    assert.ok(result.mesh.attributes.edge.sharp, 'edge sharp must be preserved');
    const survivingSlots = new Set(result.mesh.attributes.face.material_slot.data);
    assert.ok(survivingSlots.has(0) && survivingSlots.has(1), 'both material slots must survive');
    const boundaryResult = decimateMesh(attributedMesh, {
      ratio: 0.5,
      allBoundaries: true,
    });
    assert.ok(boundaryResult.mesh.attributes.face.material_slot, 'allBoundaries fallback must preserve attributes');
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
    setLaplacianDeformAccelerator(null);
    setMeshDeformAccelerator(null);
  }
});

test('defaultMeshKernelWasmPath falls back to packaged wasm when Cargo target directory is absent', () => {
  const scratchRoot = mkdtempSync(join(tmpdir(), 'crucible-wasm-fallback-'));
  try {
    const packagedDir = join(scratchRoot, 'packages', 'mesh-wasm', 'wasm');
    mkdirSync(packagedDir, { recursive: true });
    const packagedPath = join(packagedDir, 'crucible_mesh_kernel_wasm.wasm');
    writeFileSync(packagedPath, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
    assert.equal(defaultMeshKernelWasmPath(scratchRoot), packagedPath);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});
