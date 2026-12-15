import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { validateBytes } from 'gltf-validator';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { skipOrThrow } from './helpers/dev-server-browser.js';
import { decodeMeshoptViews } from '../src/gltf-meshopt.js';
import { parseGltf } from '../src/gltf.js';
import { createMorphPose } from '../src/morph.js';
import { createSkinPose, updateSkinPose } from '../src/skinning.js';
import { addSceneLightsToGlb } from '../src/export-sun-light.js';
import { checkExportFormatOptions } from '../src/export-format-options.js';
import { exportGlbWithMeshopt, setMeshPackOptAccelerator } from '../src/export-meshopt.js';
import { createMeshWasmKernel, installMeshWasmAccelerators, uninstallMeshWasmAccelerators } from '../packages/mesh-wasm/index.mjs';

const PREVIEW_BUNDLE = fileURLToPath(new URL('../build/mcp/preview.js', import.meta.url));
const IDENTITY_MATRIX = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function readGlbParts(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  const jsonLength = view.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(new Uint8Array(arrayBuffer, 20, jsonLength)));
  const binaryLength = view.getUint32(20 + jsonLength, true);
  const binary = new Uint8Array(arrayBuffer, 28 + jsonLength, binaryLength);
  return { document, binary };
}

function makePolygonStripMesh(vertexCount, { withColors = false, withLightUvs = false } = {}) {
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = withColors ? new Float32Array(vertexCount * 3) : undefined;
  const lightUvs = withLightUvs ? new Float32Array(vertexCount * 2) : undefined;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const angle = (vertex / Math.max(1, vertexCount)) * Math.PI * 2;
    positions[vertex * 3] = Math.cos(angle) * (1 + (vertex % 3) * 0.25);
    positions[vertex * 3 + 1] = Math.sin(angle) * (1 + (vertex % 3) * 0.25);
    positions[vertex * 3 + 2] = (vertex % 5) * 0.125;
    normals[vertex * 3] = 0;
    normals[vertex * 3 + 1] = 0;
    normals[vertex * 3 + 2] = 1;
    uvs[vertex * 2] = (vertex % 7) / 7;
    uvs[vertex * 2 + 1] = Math.floor(vertex / 7) / Math.max(1, Math.ceil(vertexCount / 7));
    if (colors) {
      colors[vertex * 3] = (vertex % 5) / 4;
      colors[vertex * 3 + 1] = 0.5;
      colors[vertex * 3 + 2] = 0.25;
    }
    if (lightUvs) {
      lightUvs[vertex * 2] = uvs[vertex * 2] * 0.5;
      lightUvs[vertex * 2 + 1] = uvs[vertex * 2 + 1] * 0.5;
    }
  }
  const triangleCount = vertexCount - 2;
  const indices = new Uint32Array(triangleCount * 3);
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    indices[triangle * 3] = 0;
    indices[triangle * 3 + 1] = triangle + 1;
    indices[triangle * 3 + 2] = triangle + 2;
  }
  return { positions, normals, uvs, indices, ...(colors ? { colors } : {}), ...(lightUvs ? { lightUvs } : {}) };
}

function triangleKeySet(positions, indices) {
  const keys = [];
  for (let offset = 0; offset < indices.length; offset += 3) {
    const corners = [0, 1, 2].map(corner => {
      const base = indices[offset + corner] * 3;
      return `${positions[base].toFixed(4)},${positions[base + 1].toFixed(4)},${positions[base + 2].toFixed(4)}`;
    });
    keys.push(corners.sort().join('|'));
  }
  return keys.sort();
}

async function assertGlbPassesValidator(glbBuffer) {
  const report = await validateBytes(new Uint8Array(glbBuffer));
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues.messages, null, 2));
}

test('checkExportFormatOptions validates compression cleanly', () => {
  assert.deepEqual(checkExportFormatOptions({}), { format: 'glb' });
  assert.deepEqual(checkExportFormatOptions({ compression: 'none' }), { format: 'glb', compression: 'none' });
  assert.deepEqual(checkExportFormatOptions({ compression: 'meshopt' }), { format: 'glb', compression: 'meshopt' });
  assert.throws(() => checkExportFormatOptions({ compression: 'draco' }), /use none or meshopt/);
  assert.throws(() => checkExportFormatOptions({ format: 'stl', compression: 'meshopt' }), /applies to format glb only/);
});

test('exportGlbWithMeshopt round-trips non-64-aligned meshes via decodeMeshoptViews, parseGltf, and gltf-validator', async (testContext) => {
  const previousBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap ??= async () => ({ width: 2, height: 2, close() {} });
  testContext.after(() => {
    if (previousBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previousBitmap;
  });
  const lightMap = {
    image: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) },
    colorSpace: 'srgb',
    uvChannel: 1,
  };
  const material = { color: [0.8, 0.4, 0.2], metallic: 0.1, roughness: 0.6, lightMap };
  for (const vertexCount of [3, 5, 17, 63, 65]) {
    const geometry = makePolygonStripMesh(vertexCount, { withColors: true, withLightUvs: true });
    const glb = await exportGlbWithMeshopt([{ name: `mesh_${vertexCount}`, geometry, material, matrix: IDENTITY_MATRIX }]);
    const { document, binary } = readGlbParts(glb);
    assert.equal(document.buffers.length, 2);
    assert.equal(document.buffers[0].byteLength, binary.length);
    assert.deepEqual(document.buffers[1].extensions, { EXT_meshopt_compression: { fallback: true } });
    assert.ok(document.extensionsUsed.includes('EXT_meshopt_compression'));
    assert.ok(document.extensionsRequired.includes('EXT_meshopt_compression'));
    assert.ok(!document.extensionsRequired.includes('KHR_mesh_quantization'));

    const meshViews = document.bufferViews.filter(view => view.buffer === 1);
    assert.ok(meshViews.length >= 6);
    for (const view of meshViews) {
      const extension = view.extensions?.EXT_meshopt_compression;
      assert.ok(extension, 'mesh views carry EXT_meshopt_compression');
      if (extension.mode === 'ATTRIBUTES') {
        assert.equal(extension.byteStride % 4, 0);
        assert.equal(view.byteStride, extension.byteStride);
      }
    }

    const decodedViews = await decodeMeshoptViews(document.bufferViews, index => (index === 0 ? binary : null), MeshoptDecoder);
    assert.equal(decodedViews.size, meshViews.length);
    await assertGlbPassesValidator(glb);

    const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
    assert.equal(parsed.parts.length, 1);
    const decodedGeometry = parsed.parts[0].geometry;
    assert.equal(decodedGeometry.positions.length, geometry.positions.length);
    assert.deepEqual(
      triangleKeySet(decodedGeometry.positions, decodedGeometry.indices),
      triangleKeySet(geometry.positions, geometry.indices),
    );
    assert.equal(decodedGeometry.colors.length, geometry.colors.length);
    assert.equal(decodedGeometry.lightUvs.length, geometry.lightUvs.length);
  }
});

test('exportGlbWithMeshopt handles u32 indices above the u16 primitive restart ceiling', async () => {
  const vertexCount = 65540;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    positions[vertex * 3] = (vertex % 256) * 0.1;
    positions[vertex * 3 + 1] = Math.floor(vertex / 256) * 0.1;
    normals[vertex * 3 + 2] = 1;
  }
  positions[0] = 0; positions[1] = 0;
  positions[3] = 1; positions[4] = 0;
  positions[6] = 0; positions[7] = 1;
  positions[65537 * 3] = 2; positions[65537 * 3 + 1] = 0;
  positions[65538 * 3] = 3; positions[65538 * 3 + 1] = 0;
  positions[65539 * 3] = 2; positions[65539 * 3 + 1] = 1;
  const indices = new Uint32Array([0, 1, 2, 65537, 65538, 65539]);
  const material = { color: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.5 };
  const glb = await exportGlbWithMeshopt(
    [{ name: 'large', geometry: { positions, normals, indices }, material, matrix: IDENTITY_MATRIX }],
    { reorder: false },
  );
  const { document } = readGlbParts(glb);
  const indexView = document.bufferViews.find(view => view.extensions?.EXT_meshopt_compression?.mode === 'TRIANGLES');
  assert.equal(indexView.extensions.EXT_meshopt_compression.byteStride, 4);
  await assertGlbPassesValidator(glb);
  const parsed = await parseGltf(glb, { maxVertices: 100000, decoders: { meshopt: MeshoptDecoder } });
  assert.equal(parsed.parts[0].geometry.indices.length, indices.length);
});

test('exportGlbWithMeshopt preserves skinned meshes and morph targets and remaps them safely', async () => {
  const base = makePolygonStripMesh(10, { withColors: true });
  const vertexCount = base.positions.length / 3;
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);
  const morphPositionDelta = new Float32Array(vertexCount * 3);
  const morphNormalDelta = new Float32Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    skinIndices[vertex * 4] = vertex % 2;
    skinIndices[vertex * 4 + 1] = (vertex + 1) % 2;
    skinWeights[vertex * 4] = 0.75;
    skinWeights[vertex * 4 + 1] = 0.25;
    morphPositionDelta[vertex * 3 + 2] = 0.25;
    morphNormalDelta[vertex * 3] = 0.05;
  }
  const skin = createSkinPose(2);
  skin.joints = [{ name: 'root', parent: -1 }, { name: 'tip', parent: 0 }];
  skin.inverseBindMatrices = Float32Array.from([...IDENTITY_MATRIX, ...IDENTITY_MATRIX]);
  skin.jointWorldMatrices = Float32Array.from([...IDENTITY_MATRIX, ...IDENTITY_MATRIX]);
  updateSkinPose(skin, skin.jointWorldMatrices, skin.inverseBindMatrices);
  const morph = createMorphPose(1);
  morph.weights[0] = 0.5;

  const geometry = {
    ...base,
    skinIndices,
    skinWeights,
    morphTargets: [{ positions: morphPositionDelta, normals: morphNormalDelta }],
    morphTargetNames: ['lift'],
  };
  const glb = await exportGlbWithMeshopt(
    [{ name: 'rigged', geometry, material: { color: [0.4, 0.7, 0.9], metallic: 0, roughness: 0.4 }, matrix: IDENTITY_MATRIX, skin, morph }],
    { quantize: true },
  );
  const { document } = readGlbParts(glb);
  // Skinned and morphed meshes must never quantize POSITION to SHORT, keeping EXPONENTIAL Float32 positions.
  const positionAccessor = document.accessors[document.meshes[0].primitives[0].attributes.POSITION];
  assert.equal(positionAccessor.componentType, 5126);
  await assertGlbPassesValidator(glb);

  const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
  const parsedGeometry = parsed.parts[0].geometry;
  assert.equal(parsedGeometry.morphTargets.length, 1);
  assert.equal(parsedGeometry.skinIndices.length, skinIndices.length);
  assert.equal(parsedGeometry.skinWeights.length, skinWeights.length);
});

test('exportGlbWithMeshopt supports opt-in quantize: true on static parts and addSceneLightsToGlb', async () => {
  const geometry = makePolygonStripMesh(19);
  const material = { color: [0.9, 0.2, 0.2], metallic: 0.2, roughness: 0.3 };
  const rawGlb = await exportGlbWithMeshopt(
    [{ name: 'quantized_part', geometry, material, matrix: IDENTITY_MATRIX }],
    { quantize: true },
  );
  const glbWithLights = addSceneLightsToGlb(rawGlb, { sun: { direction: [0, 1, 0], color: [1, 1, 1], intensity: 2 } });
  const { document } = readGlbParts(glbWithLights);
  assert.ok(document.extensionsUsed.includes('KHR_mesh_quantization'));
  assert.ok(document.extensionsRequired.includes('KHR_mesh_quantization'));
  assert.ok(document.extensionsUsed.includes('KHR_lights_punctual'));
  const primitive = document.meshes[0].primitives[0];
  assert.equal(document.accessors[primitive.attributes.POSITION].componentType, 5122);
  assert.equal(document.accessors[primitive.attributes.NORMAL].componentType, 5120);
  await assertGlbPassesValidator(glbWithLights);

  const parsed = await parseGltf(glbWithLights, { decoders: { meshopt: MeshoptDecoder } });
  const part = parsed.parts[0];
  const worldPositions = new Float32Array(part.geometry.positions.length);
  for (let vertex = 0; vertex < part.geometry.positions.length / 3; vertex++) {
    const x = part.geometry.positions[vertex * 3];
    const y = part.geometry.positions[vertex * 3 + 1];
    const z = part.geometry.positions[vertex * 3 + 2];
    worldPositions[vertex * 3] = part.matrix[0] * x + part.matrix[4] * y + part.matrix[8] * z + part.matrix[12];
    worldPositions[vertex * 3 + 1] = part.matrix[1] * x + part.matrix[5] * y + part.matrix[9] * z + part.matrix[13];
    worldPositions[vertex * 3 + 2] = part.matrix[2] * x + part.matrix[6] * y + part.matrix[10] * z + part.matrix[14];
  }
  assert.deepEqual(
    triangleKeySet(worldPositions, part.geometry.indices).map(key => key.replace(/(\d+\.\d{2})\d+/g, '$1')),
    triangleKeySet(geometry.positions, geometry.indices).map(key => key.replace(/(\d+\.\d{2})\d+/g, '$1')),
  );
});

test('setMeshPackOptAccelerator remaps all vertex channels using vertex_remap including unreferenced vertices', async (testContext) => {
  testContext.after(() => setMeshPackOptAccelerator(null));
  assert.throws(() => setMeshPackOptAccelerator(123), /TypeError|accelerator must be/);

  const positions = Float32Array.from([0, 0, 0, 99, 99, 99, 1, 0, 0, 0, 1, 0]);
  const normals = Float32Array.from([0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1]);
  const colors = Float32Array.from([0.1, 0.2, 0.3, 1, 0, 0, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);
  const indices = Uint32Array.from([0, 2, 3]);

  let acceleratorCalls = 0;
  setMeshPackOptAccelerator(async (payload) => {
    acceleratorCalls += 1;
    assert.equal(payload.indices.length, 3);
    return {
      positions: Float32Array.from([0, 1, 0, 1, 0, 0, 0, 0, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([2, 1, 0]),
      vertex_remap: Uint32Array.from([2, 0xffffffff, 1, 0]),
    };
  });

  const glb = await exportGlbWithMeshopt([{
    name: 'remapped',
    geometry: { positions, normals, colors, indices },
    material: { color: [1, 1, 1], metallic: 0, roughness: 0.5 },
    matrix: IDENTITY_MATRIX,
  }]);
  assert.equal(acceleratorCalls, 1);
  const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
  const out = parsed.parts[0].geometry;
  assert.equal(out.positions.length, 9);
  assert.equal(out.colors.length, 9);
  assert.ok(Math.abs(out.colors[0] - 0.7) < 1e-4);
  assert.ok(Math.abs(out.colors[3] - 0.4) < 1e-4);
  assert.ok(Math.abs(out.colors[6] - 0.1) < 1e-4);
});

test('exportGlbWithMeshopt quantize: true writes valid byteStride and count when accelerator omits preEncoded blocks and encoder is undefined', async (testContext) => {
  testContext.after(() => setMeshPackOptAccelerator(null));
  for (const vertexCount of [9, 10]) {
    const geometry = makePolygonStripMesh(vertexCount);
    setMeshPackOptAccelerator(async payload => ({
      positions: Float32Array.from(payload.positions),
      normals: Float32Array.from(payload.normals),
      uvs: Float32Array.from(payload.uvs),
      indices: Uint32Array.from(payload.indices),
      vertex_remap: Uint32Array.from({ length: vertexCount }, (_, index) => index),
    }));
    const glb = await exportGlbWithMeshopt(
      [{ name: `quantized_${vertexCount}`, geometry, material: { color: [0.8, 0.4, 0.2], metallic: 0.1, roughness: 0.5 }, matrix: IDENTITY_MATRIX }],
      { quantize: true },
    );
    const { document } = readGlbParts(glb);
    const primitive = document.meshes[0].primitives[0];
    const positionAccessor = document.accessors[primitive.attributes.POSITION];
    const normalAccessor = document.accessors[primitive.attributes.NORMAL];
    assert.equal(positionAccessor.componentType, 5122);
    assert.equal(positionAccessor.count, vertexCount);
    assert.equal(document.bufferViews[positionAccessor.bufferView].byteStride, 8);
    assert.equal(normalAccessor.componentType, 5120);
    assert.equal(normalAccessor.normalized, true);
    assert.equal(normalAccessor.count, vertexCount);
    assert.equal(document.bufferViews[normalAccessor.bufferView].byteStride, 4);
    await assertGlbPassesValidator(glb);
    const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
    assert.equal(parsed.parts[0].geometry.positions.length, vertexCount * 3);
  }
});

test('exportGlbWithMeshopt quantize: true passes gltf-validator and round-trips when installMeshWasmAccelerators is active', async (testContext) => {
  const kernel = await createMeshWasmKernel();
  installMeshWasmAccelerators({ kernel });
  testContext.after(() => uninstallMeshWasmAccelerators());

  const geometry = makePolygonStripMesh(19);
  const glb = await exportGlbWithMeshopt(
    [{ name: 'wasm_quantized', geometry, material: { color: [0.3, 0.6, 0.9], metallic: 0, roughness: 0.4 }, matrix: IDENTITY_MATRIX }],
    { quantize: true },
  );
  const { document } = readGlbParts(glb);
  const primitive = document.meshes[0].primitives[0];
  const positionAccessor = document.accessors[primitive.attributes.POSITION];
  const normalAccessor = document.accessors[primitive.attributes.NORMAL];
  const uvAccessor = document.accessors[primitive.attributes.TEXCOORD_0];
  assert.equal(positionAccessor.componentType, 5122);
  assert.equal(positionAccessor.count, normalAccessor.count);
  assert.equal(document.bufferViews[positionAccessor.bufferView].byteStride, 8);
  assert.equal(normalAccessor.componentType, 5120);
  assert.ok(document.bufferViews[normalAccessor.bufferView].extensions?.EXT_meshopt_compression);
  assert.ok(document.bufferViews[uvAccessor.bufferView].extensions?.EXT_meshopt_compression);
  await assertGlbPassesValidator(glb);

  const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
  assert.equal(parsed.parts[0].geometry.positions.length, geometry.positions.length);
  assert.equal(parsed.parts[0].geometry.indices.length, geometry.indices.length);
});

test('exportGlbWithMeshopt accepts browser MeshoptEncoder from meshoptimizer/encoder directly', async (testContext) => {
  testContext.after(() => setMeshPackOptAccelerator(null));
  setMeshPackOptAccelerator(null);
  const { MeshoptEncoder } = await import('meshoptimizer/encoder');
  await MeshoptEncoder.ready;
  const geometry = makePolygonStripMesh(14, { withColors: true });

  await assert.rejects(
    () => exportGlbWithMeshopt(
      [{ name: 'bad_encoder', geometry, material: { color: [1, 1, 1], metallic: 0, roughness: 0.5 }, matrix: IDENTITY_MATRIX }],
      { encoder: {} },
    ),
    /encoder must expose reorderMesh/,
  );

  const glb = await exportGlbWithMeshopt(
    [{ name: 'supplied_encoder', geometry, material: { color: [0.5, 0.7, 0.2], metallic: 0, roughness: 0.4 }, matrix: IDENTITY_MATRIX }],
    { encoder: MeshoptEncoder },
  );
  const { document } = readGlbParts(glb);
  assert.ok(document.extensionsUsed.includes('EXT_meshopt_compression'));
  assert.ok(document.extensionsRequired.includes('EXT_meshopt_compression'));
  await assertGlbPassesValidator(glb);
  const parsed = await parseGltf(glb, { decoders: { meshopt: MeshoptDecoder } });
  assert.equal(parsed.parts[0].geometry.positions.length, geometry.positions.length);
});

test('MCP browser preview runtime.exportGlb supports compression: meshopt without Node loadNodeEncoder', {
  skip: existsSync(PREVIEW_BUNDLE) ? false : 'needs build/mcp (npm run build:lib)',
  timeout: 120000,
}, async testContext => {
  const jobsDirectory = mkdtempSync(join(tmpdir(), 'crucible-meshopt-jobs-'));
  const runtime = createAgentRuntime({
    backend: 'cpu',
    memory: 96,
    jobs: jobsDirectory,
    previewUrl: new URL('../build/mcp/preview.js', import.meta.url),
  });
  try {
    let created;
    try {
      created = await runtime.create({
        recipe: {
          format: 'crucible.scene',
          schemaVersion: 1,
          geometries: [{ id: 'crate_geometry', type: 'box', bevel: 0 }],
          materials: [{ id: 'matte', color: [0.6, 0.4, 0.2], roughness: 0.6 }],
          nodes: [{ id: 'crate', geometry: 'crate_geometry', material: 'matte' }],
        },
      });
    } catch (error) {
      if (/executable doesn't exist|Failed to launch|Cannot find Chrome|No usable sandbox|Target page, context or browser has been closed/i.test(String(error?.message))) {
        skipOrThrow(testContext, `Chrome unavailable: ${error.message}`);
        return;
      }
      throw error;
    }
    const exported = await runtime.exportGlb({ sessionId: created.sessionId, compression: 'meshopt' });
    const bytes = readFileSync(exported.path);
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const { document } = readGlbParts(arrayBuffer);
    assert.ok(document.extensionsUsed.includes('EXT_meshopt_compression'));
    assert.ok(document.extensionsRequired.includes('EXT_meshopt_compression'));
    assert.ok(document.bufferViews.some(view => view.extensions?.EXT_meshopt_compression));
    await assertGlbPassesValidator(arrayBuffer);
    const parsed = await parseGltf(arrayBuffer, { decoders: { meshopt: MeshoptDecoder } });
    assert.equal(parsed.parts.length, 1);
  } finally {
    await runtime.close();
    rmSync(jobsDirectory, { recursive: true, force: true });
  }
});
