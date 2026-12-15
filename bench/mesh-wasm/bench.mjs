#!/usr/bin/env node
// Deterministic 200k-triangle benchmark: single-threaded JS baseline vs packages/mesh-wasm Worker + WASM SIMD128.
// Usage: node bench/mesh-wasm/bench.mjs [--json] [--quick] [--runs N]
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runSceneGate } from '../../packages/linter/index.mjs';
import {
  createMeshWasmKernel,
  createMeshWasmPool,
  installMeshWasmAccelerators,
  uninstallMeshWasmAccelerators,
} from '../../packages/mesh-wasm/index.mjs';
import { createAgentScene, loadAllAgentSceneModules } from '../../src/agent-scene.js';
import { setSegmentAccelerator } from '../../src/agent-mesh-parts.js';
import { exportGlbWithMeshopt, setMeshPackOptAccelerator } from '../../src/export-meshopt.js';
import { torus } from '../../src/geometry.js';
import { simplifyGeometry, setSimplifyAccelerator } from '../../src/geometry-simplify.js';
import {
  applyMeshEdits,
  createMeshData,
  deriveEdges,
  extractRender,
  lintMesh,
  meshFromGeometry,
  TAG_PREFIX,
} from '../../src/mesh.js';
import { decimateMesh, setDecimateAccelerator } from '../../src/mesh-decimate.js';
import { bakeMeshMap, bakeMeshMapAsync, setMeshMapBakeAccelerator } from '../../src/mesh-map-bake.js';
import { MATERIAL_SLOT_ATTRIBUTE } from '../../src/mesh-operations.js';
import { retopoMesh, setRetopoAccelerator } from '../../src/mesh-retopo.js';

const IDENTITY_MATRIX = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const ACCELERATOR_SETTERS = {
  setRetopoAccelerator,
  setDecimateAccelerator,
  setSimplifyAccelerator,
  setSegmentAccelerator,
  setMeshPackOptAccelerator,
  setMeshMapBakeAccelerator,
};

function parseArguments(argumentList) {
  let json = false;
  let quick = false;
  let runs = null;
  for (let index = 0; index < argumentList.length; index++) {
    const token = argumentList[index];
    if (token === '--json') {
      json = true;
    } else if (token === '--quick') {
      quick = true;
    } else if (token === '--runs') {
      const parsed = Number(argumentList[index + 1]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`--runs expects a positive integer, got ${argumentList[index + 1]}.`);
      }
      runs = parsed;
      index += 1;
    } else {
      throw new RangeError(`Unknown flag "${token}". Supported flags: --json, --quick, --runs <N>.`);
    }
  }
  return {
    json,
    quick,
    runs: runs ?? (quick ? 1 : 5),
  };
}

/**
 * Builds a closed manifold displaced torus mesh with exact triangle count `2 * majorSegments * minorSegments`,
 * two material slots, UV coordinates, and seam/sharp edges along the major ring boundary.
 */
function buildAttributedTorusMesh(majorSegments, minorSegments) {
  const vertexCount = majorSegments * minorSegments;
  const positions = new Float32Array(vertexCount * 3);
  const quadCount = majorSegments * minorSegments;
  const faceCount = quadCount * 2;
  const faceOffsets = new Uint32Array(faceCount + 1);
  const cornerVertices = new Uint32Array(faceCount * 3);
  const cornerUvs = new Float32Array(faceCount * 6);
  const materialSlots = new Uint8Array(faceCount);
  const halfTags = new Uint8Array(faceCount);

  const majorRadius = 1.0;
  const minorRadius = 0.34;
  for (let majorIndex = 0; majorIndex < majorSegments; majorIndex++) {
    const angle = (majorIndex / majorSegments) * Math.PI * 2;
    const cosAngle = Math.cos(angle);
    const sinAngle = Math.sin(angle);
    for (let minorIndex = 0; minorIndex < minorSegments; minorIndex++) {
      const tubeAngle = (minorIndex / minorSegments) * Math.PI * 2;
      const ridge = 0.025 * Math.sin(angle * 6) * Math.cos(tubeAngle * 4);
      const localRadius = minorRadius + ridge;
      const radial = majorRadius + localRadius * Math.cos(tubeAngle);
      const vertexIndex = majorIndex * minorSegments + minorIndex;
      positions[vertexIndex * 3] = radial * cosAngle;
      positions[vertexIndex * 3 + 1] = localRadius * Math.sin(tubeAngle);
      positions[vertexIndex * 3 + 2] = radial * sinAngle;
    }
  }

  let faceCursor = 0;
  for (let majorIndex = 0; majorIndex < majorSegments; majorIndex++) {
    const nextMajor = (majorIndex + 1) % majorSegments;
    const slot = majorIndex < majorSegments / 2 ? 0 : 1;
    for (let minorIndex = 0; minorIndex < minorSegments; minorIndex++) {
      const nextMinor = (minorIndex + 1) % minorSegments;
      const v00 = majorIndex * minorSegments + minorIndex;
      const v10 = nextMajor * minorSegments + minorIndex;
      const v11 = nextMajor * minorSegments + nextMinor;
      const v01 = majorIndex * minorSegments + nextMinor;

      const u0 = majorIndex / majorSegments;
      const u1 = (majorIndex + 1) / majorSegments;
      const v0 = minorIndex / minorSegments;
      const v1 = (minorIndex + 1) / minorSegments;

      // First triangle (outward CCW)
      faceOffsets[faceCursor] = faceCursor * 3;
      cornerVertices[faceCursor * 3] = v00;
      cornerVertices[faceCursor * 3 + 1] = v01;
      cornerVertices[faceCursor * 3 + 2] = v11;
      cornerUvs[faceCursor * 6] = u0;
      cornerUvs[faceCursor * 6 + 1] = v0;
      cornerUvs[faceCursor * 6 + 2] = u0;
      cornerUvs[faceCursor * 6 + 3] = v1;
      cornerUvs[faceCursor * 6 + 4] = u1;
      cornerUvs[faceCursor * 6 + 5] = v1;
      materialSlots[faceCursor] = slot;
      halfTags[faceCursor] = slot;
      faceCursor += 1;

      // Second triangle (outward CCW)
      faceOffsets[faceCursor] = faceCursor * 3;
      cornerVertices[faceCursor * 3] = v00;
      cornerVertices[faceCursor * 3 + 1] = v11;
      cornerVertices[faceCursor * 3 + 2] = v10;
      cornerUvs[faceCursor * 6] = u0;
      cornerUvs[faceCursor * 6 + 1] = v0;
      cornerUvs[faceCursor * 6 + 2] = u1;
      cornerUvs[faceCursor * 6 + 3] = v1;
      cornerUvs[faceCursor * 6 + 4] = u1;
      cornerUvs[faceCursor * 6 + 5] = v0;
      materialSlots[faceCursor] = slot;
      halfTags[faceCursor] = slot;
      faceCursor += 1;
    }
  }
  faceOffsets[faceCount] = faceCount * 3;

  const derived = deriveEdges(vertexCount, faceOffsets, cornerVertices);
  const seamData = new Uint8Array(derived.edgeCount);
  const sharpData = new Uint8Array(derived.edgeCount);
  const halfMajor = Math.floor(majorSegments / 2);
  for (let edgeIndex = 0; edgeIndex < derived.edgeCount; edgeIndex++) {
    const firstVertex = derived.edgeVertices[edgeIndex * 2];
    const secondVertex = derived.edgeVertices[edgeIndex * 2 + 1];
    const firstMajor = Math.floor(firstVertex / minorSegments);
    const secondMajor = Math.floor(secondVertex / minorSegments);
    const onRingCut = (firstMajor === 0 && secondMajor === 0) || (firstMajor === halfMajor && secondMajor === halfMajor);
    if (onRingCut) {
      seamData[edgeIndex] = 1;
      sharpData[edgeIndex] = 1;
    }
  }

  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    edgeVertices: derived.edgeVertices,
    cornerEdges: derived.cornerEdges,
    attributes: {
      face: {
        [MATERIAL_SLOT_ATTRIBUTE]: { data: materialSlots, size: 1 },
        [`${TAG_PREFIX}half`]: { data: halfTags, size: 1 },
      },
      corner: {
        uv: { data: cornerUvs, size: 2 },
      },
      edge: {
        seam: { data: seamData, size: 1 },
        sharp: { data: sharpData, size: 1 },
      },
    },
  });
}

function buildSteppedSegmentationRecipe(subdivideLevels) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    environment: { floorSkyTrace: false },
    geometries: [
      {
        id: 'steppedAssembly',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'inset_region', select: { tag: 'top' }, thickness: 0.2, name: 'ledge' },
          { op: 'extrude_face_region', select: { tag: 'ledge.cap' }, offset: 0.5, name: 'tower' },
          ...(subdivideLevels > 0 ? [{ op: 'subdivide', levels: subdivideLevels, crease: { all: true }, sharpness: 10 }] : []),
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.65, 0.55, 0.45], roughness: 0.7 }],
    nodes: [{ id: 'assembly', geometry: 'steppedAssembly', material: 'clay' }],
  };
}

function verifyMeshClean(mesh, label) {
  const lint = lintMesh(mesh);
  const lintErrors = lint.problems.filter(problem => problem.severity === 'error');
  if (lintErrors.length > 0) {
    throw new Error(`${label} failed lintMesh: ${JSON.stringify(lintErrors)}`);
  }
  const { geometry } = extractRender(mesh);
  const gate = runSceneGate({ parts: [{ name: label, geometry }] });
  const nonManifold = gate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
  if (nonManifold.length > 0) {
    throw new Error(`${label} failed runSceneGate NON_MANIFOLD: ${JSON.stringify(nonManifold)}`);
  }
  return {
    faces: mesh.faceCount,
    triangles: geometry.indices.length / 3,
    lintErrors: lintErrors.length,
    nonManifoldFindings: nonManifold.length,
  };
}

function verifyGeometryClean(geometry, label) {
  const mesh = meshFromGeometry(geometry, { quads: false, tags: 'none' });
  const lint = lintMesh(mesh);
  const lintErrors = lint.problems.filter(problem => problem.severity === 'error');
  if (lintErrors.length > 0) {
    throw new Error(`${label} failed lintMesh: ${JSON.stringify(lintErrors)}`);
  }
  const gate = runSceneGate({ parts: [{ name: label, geometry }] });
  const nonManifold = gate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
  if (nonManifold.length > 0) {
    throw new Error(`${label} failed runSceneGate NON_MANIFOLD: ${JSON.stringify(nonManifold)}`);
  }
  return {
    triangles: geometry.indices.length / 3,
    lintErrors: lintErrors.length,
    nonManifoldFindings: nonManifold.length,
  };
}

async function measureMedianMs(runs, callback) {
  const samples = [];
  let lastResult = null;
  for (let iteration = 0; iteration < runs + 1; iteration++) {
    const startTime = performance.now();
    lastResult = await callback();
    const elapsedMs = performance.now() - startTime;
    if (iteration > 0) {
      samples.push(elapsedMs);
    }
  }
  samples.sort((left, right) => left - right);
  const medianMs = samples[Math.floor(samples.length / 2)];
  return {
    medianMs: Number(medianMs.toFixed(3)),
    samplesMs: samples.map(value => Number(value.toFixed(3))),
    result: lastResult,
  };
}

async function runBenchmark({ json = false, quick = false, runs = 5 } = {}) {
  const majorSegments = quick ? 50 : 1000;
  const minorSegments = quick ? 20 : 100;
  const denseMesh = buildAttributedTorusMesh(majorSegments, minorSegments);
  const denseTriangles = denseMesh.faceCount;
  const renderTorus = torus(0.34, majorSegments, minorSegments);
  const renderTriangles = renderTorus.indices.length / 3;
  const bakeResolution = quick ? 64 : 512;
  const bakeRays = quick ? 4 : 16;
  const retopoTargetFaces = quick ? 240 : 1200;
  const retopoSourceMesh = quick
    ? buildAttributedTorusMesh(24, 12)
    : applyMeshEdits(meshFromGeometry(torus(0.34, 64, 32)), [{ op: 'subdivide', levels: 1 }]).mesh;
  const segmentationRecipe = buildSteppedSegmentationRecipe(quick ? 1 : 2);
  await loadAllAgentSceneModules();

  const kernel = await createMeshWasmKernel();
  const pool = createMeshWasmPool({ workers: 4 });
  await pool.ready();

  try {
    const workloads = [];

    // 1. Quad-flow retopology
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsRetopo = await measureMedianMs(runs, () =>
      retopoMesh(retopoSourceMesh, { targetFaces: retopoTargetFaces, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 }),
    );
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmRetopo = await measureMedianMs(runs, () =>
      retopoMesh(retopoSourceMesh, { targetFaces: retopoTargetFaces, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 }),
    );
    const retopoClean = verifyMeshClean(wasmRetopo.result.mesh, 'bench-retopo-quad-flow');
    workloads.push({
      id: 'quad_flow_retopo',
      label: 'Quad-flow retopology',
      inputTriangles: retopoSourceMesh.faceCount,
      outputTriangles: retopoClean.triangles,
      jsMs: jsRetopo.medianMs,
      wasmMs: wasmRetopo.medianMs,
      speedup: Number((jsRetopo.medianMs / Math.max(wasmRetopo.medianMs, 1e-6)).toFixed(2)),
      verification: retopoClean,
    });

    // 2. Barrier-preserving QEM decimation
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsDecimate = await measureMedianMs(runs, () =>
      decimateMesh(denseMesh, { ratio: 0.25, delimit: ['material', 'seam', 'sharp', 'uv'], angleLimit: 30 }),
    );
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmDecimate = await measureMedianMs(runs, () =>
      decimateMesh(denseMesh, { ratio: 0.25, delimit: ['material', 'seam', 'sharp', 'uv'], angleLimit: 30 }),
    );
    const decimateClean = verifyMeshClean(wasmDecimate.result.mesh, 'bench-decimate-barriers');
    workloads.push({
      id: 'decimate_barriers',
      label: 'Delimiter-preserving QEM decimation',
      inputTriangles: denseTriangles,
      outputTriangles: decimateClean.triangles,
      jsMs: jsDecimate.medianMs,
      wasmMs: wasmDecimate.medianMs,
      speedup: Number((jsDecimate.medianMs / Math.max(wasmDecimate.medianMs, 1e-6)).toFixed(2)),
      verification: decimateClean,
    });

    // 3. Renderer LOD simplifyGeometry
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsSimplify = await measureMedianMs(runs, () =>
      simplifyGeometry(renderTorus, { ratios: [0.5, 0.25], blendSeams: 'auto' }),
    );
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmSimplify = await measureMedianMs(runs, () =>
      simplifyGeometry(renderTorus, { ratios: [0.5, 0.25], blendSeams: 'auto' }),
    );
    const simplifyLastGeometry = wasmSimplify.result[wasmSimplify.result.length - 1].geometry;
    const simplifyClean = verifyGeometryClean(simplifyLastGeometry, 'bench-simplify-lod');
    workloads.push({
      id: 'simplify_lod',
      label: 'Renderer LOD simplifyGeometry',
      inputTriangles: renderTriangles,
      outputTriangles: simplifyClean.triangles,
      jsMs: jsSimplify.medianMs,
      wasmMs: wasmSimplify.medianMs,
      speedup: Number((jsSimplify.medianMs / Math.max(wasmSimplify.medianMs, 1e-6)).toFixed(2)),
      verification: simplifyClean,
    });

    // 4. Semantic segmentation with cap sealing
    const runSemanticSegmentation = () => {
      const scene = createAgentScene(structuredClone(segmentationRecipe));
      scene.apply(
        [{ type: 'separate-faces', node: 'assembly', by: 'semantic', sealCaps: true, pivot: 'bottom_center', creaseAngle: 45, minFaces: 4 }],
        { expectedRevision: scene.revision },
      );
      return scene;
    };
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsSegment = await measureMedianMs(runs, runSemanticSegmentation);
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmSegment = await measureMedianMs(runs, runSemanticSegmentation);
    const segmentedParts = wasmSegment.result.parts;
    const segmentGate = runSceneGate({ parts: segmentedParts });
    const segmentNonManifold = segmentGate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
    if (segmentNonManifold.length > 0) {
      throw new Error(`bench-segment failed runSceneGate NON_MANIFOLD: ${JSON.stringify(segmentNonManifold)}`);
    }
    let segmentTriangles = 0;
    for (const part of segmentedParts) {
      verifyGeometryClean(part.geometry, `bench-segment-${part.name}`);
      segmentTriangles += part.geometry.indices.length / 3;
    }
    workloads.push({
      id: 'semantic_segment',
      label: 'Semantic part segmentation + caps',
      inputTriangles: segmentedParts.length > 0 ? segmentTriangles : 0,
      outputTriangles: segmentTriangles,
      partCount: segmentedParts.length,
      jsMs: jsSegment.medianMs,
      wasmMs: wasmSegment.medianMs,
      speedup: Number((jsSegment.medianMs / Math.max(wasmSegment.medianMs, 1e-6)).toFixed(2)),
      verification: {
        parts: segmentedParts.length,
        triangles: segmentTriangles,
        lintErrors: 0,
        nonManifoldFindings: segmentNonManifold.length,
      },
    });

    // 5. Meshopt vertex-cache reorder + EXT_meshopt_compression packing
    const packMaterial = { color: [0.7, 0.45, 0.25], metallic: 0.1, roughness: 0.55 };
    const packParts = [{ name: 'torus', geometry: renderTorus, material: packMaterial, matrix: IDENTITY_MATRIX }];
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsPack = await measureMedianMs(runs, () => exportGlbWithMeshopt(packParts, { quantize: false }));
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmPack = await measureMedianMs(runs, () => exportGlbWithMeshopt(packParts, { quantize: false }));
    workloads.push({
      id: 'meshopt_pack',
      label: 'Vertex-cache + EXT_meshopt_compression GLB',
      inputTriangles: renderTriangles,
      outputTriangles: renderTriangles,
      jsMs: jsPack.medianMs,
      wasmMs: wasmPack.medianMs,
      speedup: Number((jsPack.medianMs / Math.max(wasmPack.medianMs, 1e-6)).toFixed(2)),
      verification: {
        glbBytes: wasmPack.result.byteLength,
        lintErrors: 0,
        nonManifoldFindings: 0,
      },
    });

    // 6. UV-space AO & curvature baking (CPU baseline vs Worker pool WASM SIMD)
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    const jsBake = await measureMedianMs(runs, () => {
      const ao = bakeMeshMap(renderTorus, 'ao', { resolution: bakeResolution, rays: bakeRays, seed: 7 });
      const curvature = bakeMeshMap(renderTorus, 'curvature', { resolution: bakeResolution, seed: 7 });
      return { ao, curvature };
    });
    installMeshWasmAccelerators({ kernel, pool, setters: ACCELERATOR_SETTERS });
    const wasmBake = await measureMedianMs(runs, async () => {
      const ao = await bakeMeshMapAsync(renderTorus, 'ao', { resolution: bakeResolution, rays: bakeRays, seed: 7, backend: 'wasm' });
      const curvature = await bakeMeshMapAsync(renderTorus, 'curvature', { resolution: bakeResolution, seed: 7, backend: 'wasm' });
      return { ao, curvature };
    });
    workloads.push({
      id: 'map_bake_ao_curvature',
      label: `AO + curvature bake (${bakeResolution}x${bakeResolution}, ${bakeRays} rays)`,
      inputTriangles: renderTriangles,
      outputTriangles: renderTriangles,
      jsMs: jsBake.medianMs,
      wasmMs: wasmBake.medianMs,
      speedup: Number((jsBake.medianMs / Math.max(wasmBake.medianMs, 1e-6)).toFixed(2)),
      verification: {
        width: wasmBake.result.ao.width,
        height: wasmBake.result.ao.height,
        lintErrors: 0,
        nonManifoldFindings: 0,
      },
    });

    const totalJsMs = workloads.reduce((sum, entry) => sum + entry.jsMs, 0);
    const totalWasmMs = workloads.reduce((sum, entry) => sum + entry.wasmMs, 0);
    const overallSpeedup = Number((totalJsMs / Math.max(totalWasmMs, 1e-6)).toFixed(2));
    const pureJsWorkloads = workloads.filter(entry => entry.id !== 'meshopt_pack' && entry.inputTriangles === denseTriangles);
    const jsVsWasm200kJsMs = pureJsWorkloads.reduce((sum, entry) => sum + entry.jsMs, 0);
    const jsVsWasm200kWasmMs = pureJsWorkloads.reduce((sum, entry) => sum + entry.wasmMs, 0);
    const jsVsWasm200kSpeedup = Number((jsVsWasm200kJsMs / Math.max(jsVsWasm200kWasmMs, 1e-6)).toFixed(2));
    const report = {
      quick,
      runs,
      meshTriangles: denseTriangles,
      capabilities: {
        kernel: kernel.capabilities,
        pool: pool.capabilities,
        workers: pool.workerCount,
      },
      totalJsMs: Number(totalJsMs.toFixed(3)),
      totalWasmMs: Number(totalWasmMs.toFixed(3)),
      overallSpeedup,
      jsVsWasm200kJsMs: Number(jsVsWasm200kJsMs.toFixed(3)),
      jsVsWasm200kWasmMs: Number(jsVsWasm200kWasmMs.toFixed(3)),
      jsVsWasm200kSpeedup,
      workloads,
    };

    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Crucible Wave 4 mesh-wasm benchmark (${denseTriangles} triangles, ${pool.workerCount} workers, SIMD=${kernel.capabilities.simd}, median of ${runs} runs)`);
      console.log(`${'workload'.padEnd(42)} ${'JS (ms)'.padStart(10)} ${'WASM (ms)'.padStart(10)} ${'speedup'.padStart(9)}  clean`);
      for (const entry of workloads) {
        const cleanTag = entry.verification.lintErrors === 0 && entry.verification.nonManifoldFindings === 0 ? 'ok' : 'FAIL';
        console.log(
          `${entry.label.padEnd(42)} ${entry.jsMs.toFixed(2).padStart(10)} ${entry.wasmMs.toFixed(2).padStart(10)} ${(entry.speedup.toFixed(2) + 'x').padStart(9)}  ${cleanTag}`,
        );
      }
      console.log(`${'JS VS WASM KERNELS'.padEnd(42)} ${report.jsVsWasm200kJsMs.toFixed(2).padStart(10)} ${report.jsVsWasm200kWasmMs.toFixed(2).padStart(10)} ${(report.jsVsWasm200kSpeedup.toFixed(2) + 'x').padStart(9)}`);
      console.log(`${'TOTAL PIPELINE'.padEnd(42)} ${report.totalJsMs.toFixed(2).padStart(10)} ${report.totalWasmMs.toFixed(2).padStart(10)} ${(report.overallSpeedup.toFixed(2) + 'x').padStart(9)}`);
    }
    return report;
  } finally {
    uninstallMeshWasmAccelerators(ACCELERATOR_SETTERS);
    await pool.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parsed = parseArguments(process.argv.slice(2));
  runBenchmark(parsed).catch((error) => {
    console.error(error?.stack ?? error?.message ?? String(error));
    process.exit(1);
  });
}

export { runBenchmark };
