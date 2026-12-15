import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { validateBytes } from 'gltf-validator';
import { createAgentScene } from '../src/agent-scene.js';
import { box, sphere } from '../src/geometry.js';
import { simplifyGeometry } from '../src/geometry-simplify.js';
import { parseGltf } from '../src/gltf.js';
import { decodeMeshoptViews } from '../src/gltf-meshopt.js';
import { buildWithKernels, runKernel } from '../src/kernel-offload.js';
import { applyMeshEdits, createMeshData, deriveEdges, lintMesh, meshFromGeometry, TAG_PREFIX } from '../src/mesh.js';
import { decimateMesh } from '../src/mesh-decimate.js';
import { bakeHighToLowMapsAsync, bakeMeshMap, bakeMeshMapAsync, setMeshMapBakeAccelerator } from '../src/mesh-map-bake.js';
import { MATERIAL_SLOT_ATTRIBUTE } from '../src/mesh-operations.js';
import { retopoMesh } from '../src/mesh-retopo.js';
import { unwrapUv } from '../src/mesh-uv.js';
import { exportGlbWithMeshopt } from '../src/export-meshopt.js';
import {
  createKernelOffloadPageKernels,
  createMapBakeAccelerator,
  createMeshWasmKernel,
  createMeshWasmKernelSync,
  createMeshWasmPool,
  defaultMeshWasmPath,
  detectMeshWasmCapabilities,
  installMeshWasmAccelerators,
  isSimdSupported,
  loadMeshWasmKernel,
  loadMeshWasmKernelSync,
  uninstallMeshWasmAccelerators,
} from '../packages/mesh-wasm/index.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDENTITY_MATRIX = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function buildAttributedCube() {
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
  const edges = deriveEdges(8, faceOffsets, cornerVertices);
  const seam = new Uint8Array(edges.edgeCount);
  seam[0] = 1;
  seam[4] = 1;
  const sharp = new Uint8Array(edges.edgeCount);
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
        [MATERIAL_SLOT_ATTRIBUTE]: { data: materialSlot, size: 1 },
        [`${TAG_PREFIX}top`]: { data: topTag, size: 1 },
      },
      corner: {
        uv: { data: cornerUvs, size: 2 },
      },
    },
  });
}

function assertCleanManifold(mesh, label) {
  const report = lintMesh(mesh);
  assert.equal(report.problems.some(problem => problem.kind === 'non-manifold-edge'), false, `${label} non-manifold-edge`);
  assert.equal(report.problems.some(problem => problem.kind === 'inconsistent-winding'), false, `${label} inconsistent-winding`);
  assert.equal(report.problems.some(problem => problem.kind === 'degenerate-face'), false, `${label} degenerate-face`);
}

test('mesh-wasm kernel loaders report wasm and simd128 capabilities', async () => {
  const capabilities = detectMeshWasmCapabilities();
  assert.equal(capabilities.wasm, true);
  assert.equal(capabilities.simd, true);
  assert.equal(capabilities.workers, true);
  assert.equal(capabilities.workerType, 'worker_threads');
  assert.equal(isSimdSupported(), true);

  const wasmPath = defaultMeshWasmPath();
  assert.ok(wasmPath.endsWith('crucible_mesh_kernel_wasm.wasm'));
  const wasmBytes = readFileSync(wasmPath);

  const asyncKernel = await createMeshWasmKernel();
  const loadedKernel = await loadMeshWasmKernel({ wasmBytes });
  const syncKernel = createMeshWasmKernelSync();
  const syncLoadedKernel = loadMeshWasmKernelSync(new WebAssembly.Module(wasmBytes));

  for (const kernel of [asyncKernel, loadedKernel, syncKernel, syncLoadedKernel]) {
    assert.equal(kernel.capabilities.wasm, true);
    assert.equal(kernel.capabilities.simd, true);
    const retopo = kernel.quadRetopo(buildAttributedCube(), { targetFaces: 48, mode: 'quad_flow' });
    assert.ok(Math.abs(retopo.mesh.faceCount - 48) <= 8);
    assertCleanManifold(retopo.mesh, 'kernel-quad-retopo');
  }
});

test('packages/mesh-wasm/src and dist keep zero static node:* or DOM/three imports', () => {
  const sourceFiles = [
    'packages/mesh-wasm/src/index.mjs',
    'packages/mesh-wasm/src/runtime.mjs',
    'packages/mesh-wasm/src/pool.mjs',
    'packages/mesh-wasm/src/worker-entry.mjs',
    'packages/mesh-wasm/src/accelerators.mjs',
  ];
  const forbiddenImportPattern = /\bfrom\s+['"](?:node:|three(?:\/|$)|playwright)/;
  const forbiddenBrowserGlobal = /\b(window|document|HTMLCanvasElement|WebGL2RenderingContext|WebGLRenderingContext)\b/;
  for (const relativePath of sourceFiles) {
    const content = readFileSync(join(ROOT, relativePath), 'utf8');
    assert.equal(forbiddenImportPattern.test(content), false, `${relativePath} has forbidden static import`);
    assert.equal(forbiddenBrowserGlobal.test(content), false, `${relativePath} references forbidden DOM/WebGL global`);
  }
});

test('createMeshWasmPool executes parallel worker_threads tasks, transfers ArrayBuffers, and caches BVH per jobKey', async () => {
  const pool = createMeshWasmPool({ workers: 2 });
  assert.equal(pool.capabilities.wasm, true);
  assert.equal(pool.capabilities.simd, true);
  assert.equal(pool.capabilities.workers, true);
  assert.equal(pool.capabilities.workerType, 'worker_threads');

  try {
    await pool.ready();
    assert.equal(pool.workerCount, 2);

    const sphereGeometry = sphere(16, 8);
    const cube = buildAttributedCube();
    const subdivided = applyMeshEdits(cube, [{ op: 'subdivide', levels: 2 }]).mesh;

    const [packResult, retopoResult, decimateResult, segmentResult] = await Promise.all([
      pool.packOptimize({
        positions: sphereGeometry.positions,
        normals: sphereGeometry.normals,
        uvs: sphereGeometry.uvs,
        indices: sphereGeometry.indices,
      }),
      pool.quadRetopoAsync(cube, { targetFaces: 64, mode: 'quad_flow' }),
      pool.decimateAsync(subdivided, { ratio: 0.4, delimit: ['material', 'seam', 'sharp', 'uv'] }),
      pool.segmentPartsAsync(cube, { mode: 'material', minFacesPerPart: 1, sealCaps: true }),
    ]);

    assert.ok(packResult.blocks.length >= 4);
    assert.ok(packResult.postAcmr <= packResult.preAcmr + 1e-4);
    assert.ok(Math.abs(retopoResult.mesh.faceCount - 64) <= 10);
    assert.ok(decimateResult.triangles.after < decimateResult.triangles.before);
    assert.equal(segmentResult.parts.length, 2);

    // Multi-chunk map bake reuses per-worker cached BVH without resending mesh on subsequent chunks.
    const resolution = 32;
    const totalTexels = resolution * resolution;
    const chunkSize = 256;
    const chunkPromises = [];
    for (let texelStart = 0; texelStart < totalTexels; texelStart += chunkSize) {
      chunkPromises.push(
        pool.bakeMapsChunk({
          jobKey: 77n,
          hasMesh: texelStart === 0,
          mesh: texelStart === 0 ? sphereGeometry : undefined,
          mapKind: 'ao',
          resolution,
          texelStart,
          texelCount: Math.min(chunkSize, totalTexels - texelStart),
          rays: 8,
          seed: 5,
          sign: 1,
        }),
      );
    }
    const chunkOutputs = await Promise.all(chunkPromises);
    assert.equal(chunkOutputs.length, 4);
    for (const chunk of chunkOutputs) {
      assert.equal(chunk.kind, 'scalars');
      assert.equal(chunk.values.length, chunkSize);
    }
    const stats = pool.stats();
    assert.ok(stats.completed >= 8);
    assert.ok(stats.cacheHits >= 2, `expected per-worker BVH cache hits >= 2, got ${stats.cacheHits}`);

    // Reusing an explicit jobKey with an updated highMesh updates hostBakeJobCache and invalidates worker caches.
    const lowGeometry = sphere(12, 6);
    const highSphereA = sphere(16, 8);
    const rawBox = box(0.08, 4);
    const highBoxB = {
      ...rawBox,
      positions: Float32Array.from(rawBox.positions, coordinate => coordinate * 1.3),
    };
    const highBakeResolution = 16;
    const halfTexels = (highBakeResolution * highBakeResolution) / 2;

    const firstHighFirstHalf = await pool.bakeMapsChunk({
      jobKey: 88n,
      hasMesh: true,
      mesh: lowGeometry,
      highMesh: highSphereA,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: 0,
      texelCount: halfTexels,
      distance: 0.5,
    });
    const firstHighSecondHalf = await pool.bakeMapsChunk({
      jobKey: 88n,
      hasMesh: false,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: halfTexels,
      texelCount: halfTexels,
      distance: 0.5,
    });

    const expectedFirstHalf = await pool.bakeMapsChunk({
      jobKey: 89n,
      hasMesh: true,
      mesh: lowGeometry,
      highMesh: highBoxB,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: 0,
      texelCount: halfTexels,
      distance: 0.5,
    });
    const expectedSecondHalf = await pool.bakeMapsChunk({
      jobKey: 89n,
      hasMesh: false,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: halfTexels,
      texelCount: halfTexels,
      distance: 0.5,
    });

    const reusedFirstHalf = await pool.bakeMapsChunk({
      jobKey: 88n,
      hasMesh: true,
      mesh: lowGeometry,
      highMesh: highBoxB,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: 0,
      texelCount: halfTexels,
      distance: 0.5,
    });
    const reusedSecondHalf = await pool.bakeMapsChunk({
      jobKey: 88n,
      hasMesh: false,
      mapKind: 'normal_high_to_low',
      resolution: highBakeResolution,
      texelStart: halfTexels,
      texelCount: halfTexels,
      distance: 0.5,
    });

    assert.deepEqual(reusedFirstHalf.rgba, expectedFirstHalf.rgba);
    assert.deepEqual(reusedSecondHalf.rgba, expectedSecondHalf.rgba);
    assert.notDeepEqual(reusedFirstHalf.rgba, firstHighFirstHalf.rgba);
    assert.notDeepEqual(reusedSecondHalf.rgba, firstHighSecondHalf.rgba);
  } finally {
    await pool.close();
  }
});

test('createMeshWasmPool supports Web Worker mock transport, inline fallback, cancellation, error recovery, and shutdown', async () => {
  // 1. Mock browser Web Worker verifying transferable ArrayBuffer postMessage + termination.
  const transferCounts = [];
  const terminatedWorkers = [];
  const mockPool = createMeshWasmPool({
    workers: 2,
    workerFactory: () => {
      const workerObject = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(message, transfer = []) {
          transferCounts.push(transfer.length);
          queueMicrotask(() => {
            if (message.type === 'init') {
              workerObject.onmessage?.({ data: { id: message.id, ok: true, capabilities: { wasm: true, simd: true } } });
              return;
            }
            if (message.type === 'exec') {
              const payload = new Uint8Array(16 + 1 + 4 + 4);
              payload.set(new TextEncoder().encode('CMSH0001'), 0);
              const view = new DataView(payload.buffer);
              view.setUint32(8, 0, true);
              view.setUint32(12, 9, true);
              payload[16] = 0;
              view.setUint32(17, 1, true);
              view.setFloat32(21, 0.5, true);
              workerObject.onmessage?.({
                data: {
                  id: message.id,
                  ok: true,
                  responseBuffer: payload.buffer,
                  byteOffset: 0,
                  byteLength: payload.byteLength,
                },
              });
            }
          });
        },
        terminate() {
          terminatedWorkers.push(workerObject);
        },
      };
      return workerObject;
    },
  });
  const mockResult = await mockPool.bakeMapsChunk({
    jobKey: 1n,
    hasMesh: true,
    mesh: sphere(8, 4),
    mapKind: 'ao',
    resolution: 4,
    texelStart: 0,
    texelCount: 1,
  });
  assert.equal(mockResult.kind, 'scalars');
  assert.equal(mockResult.values[0], 0.5);
  assert.ok(transferCounts.some(count => count === 1), 'exec frame transferred ArrayBuffer zero-copy');
  await mockPool.close();
  assert.equal(terminatedWorkers.length, 2);

  // 2. Inline single-thread async fallback (workers: 0).
  const inlinePool = createMeshWasmPool({ workers: 0 });
  assert.equal(inlinePool.capabilities.workers, false);
  assert.equal(inlinePool.capabilities.workerType, 'inline');
  const inlineRetopo = await inlinePool.quadRetopoAsync(buildAttributedCube(), { targetFaces: 48, mode: 'quad_flow' });
  assert.ok(inlineRetopo.mesh.faceCount >= 40);
  await inlinePool.close();

  // 3. Error recovery, bounded queue, AbortSignal cancellation, and close() rejection.
  const workerPool = createMeshWasmPool({ workers: 2, maxQueueSize: 4 });
  await workerPool.ready();

  // Bad ratio triggers CMSH0001 error envelope without poisoning the worker.
  await assert.rejects(
    workerPool.decimateAsync(buildAttributedCube(), { ratio: 0 }),
    /ratio/,
  );
  const healthyAfterError = await workerPool.quadRetopoAsync(buildAttributedCube(), { targetFaces: 48, mode: 'quad_flow' });
  assert.ok(healthyAfterError.mesh.faceCount > 0);

  const preAborted = new AbortController();
  preAborted.abort(new Error('cancelled before enqueue'));
  await assert.rejects(
    workerPool.quadRetopoAsync(buildAttributedCube(), { targetFaces: 48 }, { signal: preAborted.signal }),
    /cancelled before enqueue/,
  );

  // Fill workers + queue beyond maxQueueSize=4.
  const activeBatch = [];
  const abortable = new AbortController();
  for (let index = 0; index < 6; index++) {
    const options = index === 5 ? { signal: abortable.signal } : {};
    activeBatch.push(
      workerPool.quadRetopoAsync(buildAttributedCube(), { targetFaces: 48 }, options).catch(error => error),
    );
  }
  const queueOverflowResult = await workerPool
    .quadRetopoAsync(buildAttributedCube(), { targetFaces: 48 })
    .catch(error => error);
  assert.match(queueOverflowResult.message, /queue limit/);

  abortable.abort();
  const batchOutcomes = await Promise.all(activeBatch);
  assert.equal(batchOutcomes[5].name, 'AbortError');

  // Close rejects any newly queued tasks and is idempotent.
  const closePromise = workerPool.close();
  await assert.rejects(workerPool.quadRetopoAsync(buildAttributedCube(), { targetFaces: 48 }), /closed/);
  await closePromise;
  await workerPool.close();
});

test('installMeshWasmAccelerators round-trips M3/M4 APIs and kernel-offload pageKernels', async (testContext) => {
  await MeshoptDecoder.ready;
  const kernel = await createMeshWasmKernel();
  const pool = createMeshWasmPool({ workers: 2 });
  const registration = installMeshWasmAccelerators({ kernel, pool });
  testContext.after(async () => {
    registration.uninstall();
    uninstallMeshWasmAccelerators();
    await pool.close();
  });

  assert.deepEqual(
    registration.installed,
    ['retopo', 'decimate', 'simplify', 'segment', 'packOpt', 'mapBake'],
  );

  // 1. Retopo (quad_flow)
  const cube = buildAttributedCube();
  const retopoResult = retopoMesh(cube, { targetFaces: 96, mode: 'quad_flow', relaxIterations: 3, creaseAngle: 30 });
  assert.ok(Math.abs(retopoResult.mesh.faceCount - 96) <= 15);
  assert.ok(retopoResult.report.quadShare >= 0.85);
  assertCleanManifold(retopoResult.mesh, 'installed-retopo');

  // 2. Decimate with delimiters preserving attributes
  const subdivided = applyMeshEdits(cube, [{ op: 'subdivide', levels: 2 }]).mesh;
  const decimated = decimateMesh(subdivided, {
    ratio: 0.4,
    delimit: ['normal', 'material', 'seam', 'sharp', 'uv'],
    angleLimit: 30,
  });
  assert.ok(decimated.triangles.after < decimated.triangles.before);
  assert.ok(decimated.mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]);
  assert.ok(decimated.mesh.attributes.corner.uv);
  assert.ok(decimated.mesh.attributes.edge.seam);
  assert.ok(decimated.mesh.attributes.edge.sharp);
  assertCleanManifold(decimated.mesh, 'installed-decimate');

  // 3. SimplifyGeometry: 'auto' uses WASM SIMD, 'never' preserves extra PER_VERTEX_ATTRIBUTES bit-for-bit
  const ball = sphere(24, 16);
  const autoLevels = simplifyGeometry(ball, { ratios: [0.5, 0.25], blendSeams: 'auto' });
  assert.equal(autoLevels.length, 2);
  assert.ok(autoLevels[1].triangles < autoLevels[0].triangles);
  assert.ok(autoLevels[1].error >= autoLevels[0].error);

  const vertexCount = ball.positions.length / 3;
  const attributedBall = {
    ...ball,
    colors: Float32Array.from({ length: vertexCount * 3 }, (_, index) => (index % 7) / 7),
  };
  const keepLevels = simplifyGeometry(attributedBall, { ratios: [0.5], blendSeams: 'never' });
  assert.equal(keepLevels[0].path, 'keep');
  assert.ok(keepLevels[0].geometry.colors.length > 0);

  // 4. Separate-faces semantic segmentation through createAgentScene
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'stepped',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'extrude_face_region', select: { tag: 'top' }, offset: 0.6, name: 'tower' }],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'towerNode', geometry: 'stepped', material: 'clay' }],
  });
  scene.apply([{ type: 'separate-faces', node: 'towerNode', by: 'semantic', creaseAngle: 35, minFaces: 1, sealCaps: true }], {
    expectedRevision: scene.revision,
  });
  assert.ok(scene.exportRecipe().nodes.length >= 2);
  for (const part of scene.parts) {
    assertCleanManifold(meshFromGeometry(part.geometry, { quads: false, tags: 'none' }), part.name);
  }

  // 5. exportGlbWithMeshopt via pool packOptimize (Float32 EXPONENTIAL compression)
  const glb = await exportGlbWithMeshopt(
    [{ name: 'ball', geometry: ball, material: { color: [0.7, 0.4, 0.2], metallic: 0.1, roughness: 0.5 }, matrix: IDENTITY_MATRIX }],
    { quantize: false },
  );
  const view = new DataView(glb);
  const jsonLength = view.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)));
  const binaryLength = view.getUint32(20 + jsonLength, true);
  const binary = new Uint8Array(glb, 28 + jsonLength, binaryLength);
  const decoded = await decodeMeshoptViews(document.bufferViews, bufferIndex => (bufferIndex === 0 ? binary : null), MeshoptDecoder);
  assert.equal(decoded.size, 4);
  const validation = await validateBytes(new Uint8Array(glb));
  assert.equal(validation.issues.numErrors, 0, JSON.stringify(validation.issues.messages));
  const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
  assert.equal(parsed.parts[0].geometry.indices.length, ball.indices.length);

  // 6. bakeMeshMapAsync & bakeHighToLowMapsAsync via pool (backend: 'wasm')
  const lowSphere = sphere(12, 6);
  const lowScaled = { ...lowSphere, positions: Float32Array.from(lowSphere.positions, value => value * 0.9) };
  for (const mapName of ['ao', 'thickness', 'curvature']) {
    const cpuMap = bakeMeshMap(lowSphere, mapName, { resolution: 24, rays: 8, seed: 3 });
    const wasmMap = await bakeMeshMapAsync(lowSphere, mapName, { resolution: 24, rays: 8, seed: 3, backend: 'wasm' });
    for (let index = 0; index < cpuMap.data.length; index++) {
      assert.ok(Math.abs(wasmMap.data[index] - cpuMap.data[index]) <= 2, `${mapName} texel byte ${index}`);
    }
  }
  const highToLow = await bakeHighToLowMapsAsync(lowScaled, sphere(16, 8), {
    resolution: 16,
    cage: 0.4,
    maps: ['normal', 'ao'],
    backend: 'wasm',
  });
  assert.ok(highToLow.hitTexels > 0);
  assert.ok(highToLow.normal);
  assert.ok(highToLow.ao);

  // Direct kernel mode through createMapBakeAccelerator(kernel)
  setMeshMapBakeAccelerator(createMapBakeAccelerator(kernel));
  const kernelDirectAo = await bakeMeshMapAsync(lowSphere, 'ao', { resolution: 24, rays: 8, seed: 3, backend: 'wasm' });
  const cpuDirectAo = bakeMeshMap(lowSphere, 'ao', { resolution: 24, rays: 8, seed: 3 });
  for (let index = 0; index < cpuDirectAo.data.length; index++) {
    assert.ok(Math.abs(kernelDirectAo.data[index] - cpuDirectAo.data[index]) <= 2, `direct kernel ao texel ${index}`);
  }
  setMeshMapBakeAccelerator(createMapBakeAccelerator(pool));

  // 7. kernel-offload pageKernels integration
  const pageKernels = createKernelOffloadPageKernels({ kernel });
  let offloadRan = 0;
  const wrappedPageKernels = {
    uvUnwrap: {
      accepts: pageKernels.uvUnwrap.accepts,
      async compute(argumentsList) {
        offloadRan += 1;
        return pageKernels.uvUnwrap.compute(argumentsList);
      },
    },
  };
  const unwrapped = await buildWithKernels(
    () => runKernel('uvUnwrap', [cube, { method: 'conformal', margin: 0.02 }], unwrapUv),
    { available: true, createWorker: () => { throw new Error('should run via pageKernels'); }, pageKernels: wrappedPageKernels },
  );
  assert.equal(offloadRan, 1);
  assert.ok(unwrapped.mesh.attributes.corner.uv);
});

test('packages/mesh-wasm builds standalone dist/index.mjs and dist/worker-entry.js cleanly', () => {
  const cleanEnv = { ...process.env, NODE_V8_COVERAGE: '' };
  execFileSync(process.execPath, [join(ROOT, 'packages/mesh-wasm/scripts/build.mjs')], { cwd: ROOT, env: cleanEnv });

  const childScript = [
    "import assert from 'node:assert/strict';",
    "import { setRetopoAccelerator } from './src/mesh-retopo.js';",
    "import { retopoMesh } from './src/mesh-retopo.js';",
    "import { createMeshData } from './src/mesh-data.js';",
    "import * as distModule from './packages/mesh-wasm/dist/index.mjs';",
    'const kernel = await distModule.createMeshWasmKernel();',
    'assert.equal(kernel.capabilities.wasm, true);',
    'assert.equal(kernel.capabilities.simd, true);',
    'const pool = distModule.createMeshWasmPool({ workers: 2 });',
    'const registration = distModule.installMeshWasmAccelerators({ kernel, pool, setters: { setRetopoAccelerator } });',
    "assert.deepEqual(registration.installed, ['retopo']);",
    'const cube = createMeshData({',
    '  positions: Float32Array.from([-0.5,-0.5,-0.5, 0.5,-0.5,-0.5, 0.5,0.5,-0.5, -0.5,0.5,-0.5, -0.5,-0.5,0.5, 0.5,-0.5,0.5, 0.5,0.5,0.5, -0.5,0.5,0.5]),',
    '  faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),',
    '  cornerVertices: Uint32Array.from([0,3,2,1, 4,5,6,7, 0,1,5,4, 1,2,6,5, 2,3,7,6, 3,0,4,7]),',
    '});',
    "const retopo = retopoMesh(cube, { targetFaces: 48, mode: 'quad_flow' });",
    'assert.ok(Math.abs(retopo.mesh.faceCount - 48) <= 8);',
    'const asyncRetopo = await pool.quadRetopoAsync(cube, { targetFaces: 48, mode: "quad_flow" });',
    'assert.equal(asyncRetopo.mesh.faceCount, retopo.mesh.faceCount);',
    'registration.uninstall();',
    'await pool.close();',
  ].join('\n');

  execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: ROOT, env: cleanEnv });
});
