// Regression tests for CMSH0001 Wave 4 WASM boundary panics discovered in Gate 2 challenge.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MESH_KERNEL_MAGIC, MESH_KERNEL_OPS } from '../src/mesh-kernel-codec.js';
import { createWasmMeshKernelSync } from '../src/mesh-kernel-wasm.js';

const WASM_PATH = new URL('../packages/mesh-wasm/wasm/crucible_mesh_kernel_wasm.wasm', import.meta.url);
const wasmBytes = readFileSync(WASM_PATH);

function assertCleanKernelError(label, action) {
  let caught = null;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, `${label}: expected a clean error, not silent success`);
  assert.equal(
    caught instanceof WebAssembly.RuntimeError,
    false,
    `${label}: must return a typed CMSH0001 error instead of trapping WASM (${caught.message})`,
  );
  assert.ok(caught instanceof RangeError || caught instanceof TypeError, `${label}: got ${caught.constructor.name}`);
}

function runOverflowFrame(opCode) {
  const module = new WebAssembly.Module(wasmBytes);
  const instance = new WebAssembly.Instance(module, {});
  const { memory, alloc, dealloc, exec_cmsh: execCmsh, out_ptr: outPointer, out_len: outLength } = instance.exports;
  const frameBytes = new Uint8Array(64);
  frameBytes.set(new TextEncoder().encode(MESH_KERNEL_MAGIC), 0);
  const dataView = new DataView(frameBytes.buffer);
  dataView.setUint32(8, opCode, true);
  dataView.setUint32(12, 0, true);
  dataView.setUint32(16, 44, true);
  // 0x55555556 * 3 overflows 32-bit usize to 2 on wasm32 unless checked_mul is used.
  dataView.setUint32(20, 0x55555556, true);

  const pointer = alloc(frameBytes.byteLength);
  try {
    new Uint8Array(memory.buffer, pointer, frameBytes.byteLength).set(frameBytes);
    let status;
    try {
      status = execCmsh(pointer, frameBytes.byteLength);
    } catch (error) {
      assert.fail(`opcode ${opCode} trapped WASM on 32-bit count overflow (${error.message})`);
    }
    assert.equal(status, 1, `opcode ${opCode} must return error status=1 on 32-bit count overflow`);
    assert.ok(outLength() >= 16);
    assert.ok(outPointer() > 0);
  } finally {
    dealloc(pointer, frameBytes.byteLength);
  }
}

test('OP_SEGMENT_PARTS rejects overflowing 32-bit vertex_count without silent usize wrap', () => {
  runOverflowFrame(MESH_KERNEL_OPS.SEGMENT_PARTS);
});

test('OP_PACK_OPTIMIZE rejects overflowing 32-bit vertex_count without WASM trap', () => {
  runOverflowFrame(MESH_KERNEL_OPS.PACK_OPTIMIZE);
});

test('OP_DECIMATE_EX rejects out-of-range cornerVertices cleanly', () => {
  const outOfRangeMesh = {
    vertexCount: 3,
    edgeCount: 0,
    faceCount: 1,
    cornerCount: 3,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 999]),
    attributes: { point: {}, edge: {}, face: {}, corner: {} },
  };
  assertCleanKernelError('decimateMeshEx out-of-range cornerVertices', () => {
    createWasmMeshKernelSync(wasmBytes).decimateMeshEx(outOfRangeMesh, { ratio: 0.5 });
  });
});

test('OP_SEGMENT_PARTS rejects out-of-range cornerVertices cleanly', () => {
  const outOfRangeMesh = {
    vertexCount: 3,
    edgeCount: 0,
    faceCount: 1,
    cornerCount: 3,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 999]),
    attributes: { point: {}, edge: {}, face: {}, corner: {} },
  };
  assertCleanKernelError('segmentParts out-of-range cornerVertices', () => {
    createWasmMeshKernelSync(wasmBytes).segmentParts(outOfRangeMesh, { mode: 'semantic', sealCaps: true });
  });
});

test('OP_BAKE_MAPS_CHUNK rejects out-of-range cornerVertices cleanly', () => {
  const outOfRangeMesh = {
    vertexCount: 3,
    edgeCount: 0,
    faceCount: 1,
    cornerCount: 3,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 999]),
    attributes: { point: {}, edge: {}, face: {}, corner: {} },
  };
  assertCleanKernelError('bakeMapsChunk out-of-range cornerVertices', () => {
    createWasmMeshKernelSync(wasmBytes).bakeMapsChunk({
      jobKey: 201n,
      hasMesh: true,
      mesh: outOfRangeMesh,
      mapKind: 'ao',
      resolution: 2,
      texelStart: 0,
      texelCount: 4,
      rays: 2,
      distance: 1,
      texelTriangles: Int32Array.from([0, -1, -1, -1]),
      texelPoints: new Float32Array(12),
    });
  });
});

test('OP_SEGMENT_PARTS rejects non-monotonic faceOffsets cleanly', () => {
  const badOffsetsMesh = {
    vertexCount: 3,
    edgeCount: 0,
    faceCount: 1,
    cornerCount: 3,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([3, 1]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
    attributes: { point: {}, edge: {}, face: {}, corner: {} },
  };
  assertCleanKernelError('segmentParts non-monotonic faceOffsets', () => {
    createWasmMeshKernelSync(wasmBytes).segmentParts(badOffsetsMesh, { mode: 'semantic', sealCaps: true });
  });
});

test('OP_BAKE_MAPS_CHUNK rejects out-of-range texelTriangles cleanly', () => {
  const validMesh = {
    vertexCount: 3,
    edgeCount: 0,
    faceCount: 1,
    cornerCount: 3,
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
    attributes: { point: {}, edge: {}, face: {}, corner: {} },
  };
  assertCleanKernelError('bakeMapsChunk out-of-range texelTriangles', () => {
    createWasmMeshKernelSync(wasmBytes).bakeMapsChunk({
      jobKey: 202n,
      hasMesh: true,
      mesh: validMesh,
      mapKind: 'ao',
      resolution: 2,
      texelStart: 0,
      texelCount: 4,
      rays: 2,
      distance: 1,
      texelTriangles: Int32Array.from([999, -1, -1, -1]),
      texelPoints: new Float32Array(12),
    });
  });
});
