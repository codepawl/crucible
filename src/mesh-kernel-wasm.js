// Pure WebAssembly runner for the Rust mesh kernel (works in Node and browser Workers).
import {
  decodeBakeMapsChunkResponse,
  decodeBevelResponse,
  decodeBvhResponse,
  decodeDecimateExResponse,
  decodeDecimateResponse,
  decodeLaplacianDeformResponse,
  decodeMergeByDistanceResponse,
  decodeMeshDeformResponse,
  decodeMeshResponse,
  decodePackOptimizeResponse,
  decodeQuadRetopoResponse,
  decodeRecalcNormalsResponse,
  decodeRemeshResponse,
  decodeSculptResponse,
  decodeSegmentPartsResponse,
  decodeUvPackResponse,
  decodeUvUnwrapResponse,
  decodeValidateResponse,
  encodeBakeMapsChunkRequest,
  encodeBevelRequest,
  encodeBvhRequest,
  encodeDecimateExRequest,
  encodeDecimateRequest,
  encodeLaplacianDeformRequest,
  encodeMergeByDistanceRequest,
  encodeMeshDeformRequest,
  encodePackOptimizeRequest,
  encodeQuadRetopoRequest,
  encodeRecalcNormalsRequest,
  encodeRemeshRequest,
  encodeSculptRequest,
  encodeSegmentPartsRequest,
  encodeSubdivideRequest,
  encodeUvPackRequest,
  encodeUvUnwrapRequest,
  encodeValidateRequest,
} from './mesh-kernel-codec.js';

function bindWasmInstance(instance) {
  const { memory, alloc, dealloc, exec_cmsh: execCmsh, out_ptr: outPointer, out_len: outLength } = instance.exports;

  function runFrame(requestBytes) {
    const pointer = alloc(requestBytes.byteLength);
    if (!pointer) {
      throw new RangeError('WASM mesh kernel failed to allocate request buffer.');
    }
    try {
      new Uint8Array(memory.buffer, pointer, requestBytes.byteLength).set(requestBytes);
      execCmsh(pointer, requestBytes.byteLength);
      const responsePointer = outPointer();
      const responseLength = outLength();
      return new Uint8Array(memory.buffer, responsePointer, responseLength).slice();
    } finally {
      dealloc(pointer, requestBytes.byteLength);
    }
  }

  return {
    buildTriangleBvh(positions, indices, { leafSize = 8, maxDepth = 64 } = {}) {
      const response = runFrame(encodeBvhRequest(positions, indices, leafSize, maxDepth));
      return decodeBvhResponse(response, positions, indices);
    },
    subdivideMesh(mesh, { levels = 1, edgeSharpness = null, mode = 'catmull_clark', uvSmooth = 'linear', boundarySmooth = 'keep_corners' } = {}) {
      const response = runFrame(encodeSubdivideRequest(mesh, levels, edgeSharpness, { mode, uvSmooth, boundarySmooth }));
      return decodeMeshResponse(response);
    },
    recalcNormals(mesh, { inside = false } = {}) {
      const response = runFrame(encodeRecalcNormalsRequest(mesh, inside));
      return decodeRecalcNormalsResponse(response);
    },
    mergeByDistance(mesh, distance) {
      const response = runFrame(encodeMergeByDistanceRequest(mesh, distance));
      return decodeMergeByDistanceResponse(response);
    },
    validateMesh(mesh) {
      const response = runFrame(encodeValidateRequest(mesh));
      return decodeValidateResponse(response);
    },
    bevelMesh(mesh, selectionMask, options = {}) {
      const response = runFrame(encodeBevelRequest(mesh, selectionMask, options));
      return decodeBevelResponse(response);
    },
    decimateMesh(mesh, ratio) {
      const response = runFrame(encodeDecimateRequest(mesh, ratio));
      return decodeDecimateResponse(response);
    },
    remeshMesh(mesh, options = {}) {
      const response = runFrame(encodeRemeshRequest(mesh, options));
      return decodeRemeshResponse(response);
    },
    unwrapUv(mesh, seamMask, options = {}) {
      const response = runFrame(encodeUvUnwrapRequest(mesh, seamMask, options));
      return decodeUvUnwrapResponse(response);
    },
    packUvIslands(mesh, options = {}) {
      const response = runFrame(encodeUvPackRequest(mesh, options));
      return decodeUvPackResponse(response);
    },
    sculptMesh(mesh, strokes, options = {}) {
      const response = runFrame(encodeSculptRequest(mesh, strokes, options));
      return decodeSculptResponse(response);
    },
    laplacianDeform(mesh, options = {}) {
      const response = runFrame(encodeLaplacianDeformRequest(mesh, options));
      return decodeLaplacianDeformResponse(response);
    },
    meshDeform(mesh, options = {}) {
      const response = runFrame(encodeMeshDeformRequest(mesh, options));
      return decodeMeshDeformResponse(response);
    },
    quadRetopo(mesh, options = {}) {
      const response = runFrame(encodeQuadRetopoRequest(mesh, options));
      return decodeQuadRetopoResponse(response);
    },
    decimateMeshEx(mesh, options = {}) {
      const response = runFrame(encodeDecimateExRequest(mesh, options));
      return decodeDecimateExResponse(response);
    },
    segmentParts(mesh, options = {}) {
      const response = runFrame(encodeSegmentPartsRequest(mesh, options));
      return decodeSegmentPartsResponse(response);
    },
    packOptimize(options = {}) {
      const response = runFrame(encodePackOptimizeRequest(options));
      return decodePackOptimizeResponse(response);
    },
    bakeMapsChunk(options = {}) {
      const response = runFrame(encodeBakeMapsChunkRequest(options));
      return decodeBakeMapsChunkResponse(response);
    },
  };
}

/** Instantiates `crucible_mesh_kernel_wasm.wasm` asynchronously from raw bytes or a compiled WebAssembly.Module. */
export async function createWasmMeshKernel(wasmSource) {
  const { instance } = wasmSource instanceof WebAssembly.Module
    ? { instance: await WebAssembly.instantiate(wasmSource, {}) }
    : await WebAssembly.instantiate(wasmSource, {});
  return bindWasmInstance(instance);
}

/** Instantiates `crucible_mesh_kernel_wasm.wasm` synchronously in Node or Workers when bytes are already in memory. */
export function createWasmMeshKernelSync(wasmSource) {
  const module = wasmSource instanceof WebAssembly.Module ? wasmSource : new WebAssembly.Module(wasmSource);
  return bindWasmInstance(new WebAssembly.Instance(module, {}));
}
