// Runtime capability detection, WASM loading, and geometry normalization for @codepawlhq/crucible-mesh-wasm.
// Zero static node:* or DOM/WebGL/WebGPU imports so browsers and Node share this module cleanly.
import { createMeshData } from '../../../src/mesh-data.js';
import { createWasmMeshKernel, createWasmMeshKernelSync } from '../../../src/mesh-kernel-wasm.js';

const SIMD_PROBE_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x17, 0x01, 0x15, 0x00,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0x1a, 0x0b,
]);

const DEFAULT_WASM_RELATIVE = '../wasm/crucible_mesh_kernel_wasm.wasm';

function isNodeEnvironment() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

/** Returns true when WebAssembly SIMD128 instructions pass runtime validation. */
export function isSimdSupported() {
  return typeof WebAssembly === 'object'
    && typeof WebAssembly.validate === 'function'
    && WebAssembly.validate(SIMD_PROBE_BYTES);
}

/** Reports WebAssembly, SIMD128, and worker runtime capabilities for the active host. */
export function detectMeshWasmCapabilities() {
  const wasm = typeof WebAssembly === 'object'
    && typeof WebAssembly.instantiate === 'function'
    && typeof WebAssembly.Module === 'function';
  const simd = wasm && isSimdSupported();
  const nodeWorkerThreads = isNodeEnvironment();
  const webWorker = !nodeWorkerThreads && typeof Worker === 'function';
  const workers = nodeWorkerThreads || webWorker;
  const workerType = nodeWorkerThreads ? 'worker_threads' : (webWorker ? 'web-worker' : 'none');
  return { wasm, simd, workers, workerType };
}

/** Resolves the URL (or filesystem path in Node) to the packaged `crucible_mesh_kernel_wasm.wasm` binary. */
export function defaultMeshWasmPath() {
  const wasmUrl = new URL(DEFAULT_WASM_RELATIVE, import.meta.url);
  if (isNodeEnvironment() && typeof process.getBuiltinModule === 'function') {
    const urlModule = process.getBuiltinModule('node:url');
    if (urlModule?.fileURLToPath) {
      return urlModule.fileURLToPath(wasmUrl);
    }
  }
  return wasmUrl.href;
}

function toUint8Array(source) {
  if (source instanceof Uint8Array) {
    return source;
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  throw new TypeError('WASM source must be a Uint8Array, ArrayBuffer, typed array view, or WebAssembly.Module.');
}

function normalizeKernelOptions(sourceOrOptions) {
  if (
    sourceOrOptions instanceof WebAssembly.Module
    || sourceOrOptions instanceof ArrayBuffer
    || ArrayBuffer.isView(sourceOrOptions)
  ) {
    return { wasmBytes: sourceOrOptions };
  }
  return sourceOrOptions ?? {};
}

async function readWasmBytesAsync({ wasmBytes, wasmUrl, wasmPath } = {}) {
  if (wasmBytes !== undefined && wasmBytes !== null) {
    return wasmBytes;
  }
  if (isNodeEnvironment() && !wasmUrl) {
    const targetPath = wasmPath ?? defaultMeshWasmPath();
    const fsModuleName = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ fsModuleName);
    return new Uint8Array(await readFile(targetPath));
  }
  const resolvedUrl = wasmUrl ?? new URL(DEFAULT_WASM_RELATIVE, import.meta.url).href;
  if (typeof fetch !== 'function') {
    throw new Error('loadMeshWasmKernel requires fetch() or explicit wasmBytes in this environment.');
  }
  const response = await fetch(resolvedUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch mesh-wasm binary from ${resolvedUrl}: HTTP ${response.status}.`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function readWasmBytesSync({ wasmBytes, wasmPath } = {}) {
  if (wasmBytes !== undefined && wasmBytes !== null) {
    return wasmBytes;
  }
  if (isNodeEnvironment() && typeof process.getBuiltinModule === 'function') {
    const fsModule = process.getBuiltinModule('node:fs');
    if (fsModule?.readFileSync) {
      return new Uint8Array(fsModule.readFileSync(wasmPath ?? defaultMeshWasmPath()));
    }
  }
  throw new TypeError('loadMeshWasmKernelSync requires wasmBytes (Uint8Array, ArrayBuffer, or WebAssembly.Module) when synchronous filesystem access is unavailable.');
}

/** Resolves a `{ wasmModule, wasmBytes }` pair suitable for cloning or transferring to workers. */
export async function resolveWasmModuleAndBytes(options = {}) {
  const source = await readWasmBytesAsync(options);
  if (source instanceof WebAssembly.Module) {
    return { wasmModule: source, wasmBytes: null };
  }
  const bytes = toUint8Array(source);
  const wasmModule = await WebAssembly.compile(bytes);
  return { wasmModule, wasmBytes: bytes };
}

function attachCapabilities(kernel) {
  const capabilities = detectMeshWasmCapabilities();
  return Object.freeze({
    ...kernel,
    capabilities: Object.freeze({
      wasm: capabilities.wasm,
      simd: capabilities.simd,
    }),
  });
}

/** Loads and instantiates the WASM SIMD128 mesh kernel asynchronously. */
export async function createMeshWasmKernel(sourceOrOptions = {}) {
  const options = normalizeKernelOptions(sourceOrOptions);
  const capabilities = detectMeshWasmCapabilities();
  if (!capabilities.wasm) {
    throw new Error('WebAssembly is not supported in this runtime.');
  }
  const source = await readWasmBytesAsync(options);
  const normalizedSource = source instanceof WebAssembly.Module ? source : toUint8Array(source);
  const kernel = await createWasmMeshKernel(normalizedSource);
  return attachCapabilities(kernel);
}

/** Alias for `createMeshWasmKernel`. */
export const loadMeshWasmKernel = createMeshWasmKernel;

/** Loads and instantiates the WASM SIMD128 mesh kernel synchronously when bytes or Node fs are available. */
export function createMeshWasmKernelSync(sourceOrOptions = {}) {
  const options = normalizeKernelOptions(sourceOrOptions);
  const capabilities = detectMeshWasmCapabilities();
  if (!capabilities.wasm) {
    throw new Error('WebAssembly is not supported in this runtime.');
  }
  const source = readWasmBytesSync(options);
  const normalizedSource = source instanceof WebAssembly.Module ? source : toUint8Array(source);
  const kernel = createWasmMeshKernelSync(normalizedSource);
  return attachCapabilities(kernel);
}

/** Alias for `createMeshWasmKernelSync`. */
export const loadMeshWasmKernelSync = createMeshWasmKernelSync;

/**
 * Converts `{ positions, indices, uvs?, normals? }` geometry into a `MeshData`-compatible structure
 * when not already a `MeshData`. Skips `deriveEdges` by default since WASM kernels (`bake`, `decimate_ex`)
 * read `positions`, `faceOffsets`, `cornerVertices`, and attributes directly without pre-derived edges.
 */
export function geometryToMeshData(meshOrGeometry, { includeEdges = false } = {}) {
  if (!meshOrGeometry) {
    return null;
  }
  if (meshOrGeometry.faceOffsets && meshOrGeometry.cornerVertices) {
    return meshOrGeometry;
  }
  const { positions, indices, uvs, normals } = meshOrGeometry;
  if (!(positions instanceof Float32Array) || !indices || indices.length % 3 !== 0) {
    throw new TypeError('geometryToMeshData expects MeshData or { positions: Float32Array, indices }.');
  }
  const faceCount = indices.length / 3;
  const faceOffsets = new Uint32Array(faceCount + 1);
  for (let face = 0; face <= faceCount; face++) {
    faceOffsets[face] = face * 3;
  }
  const cornerVertices = indices instanceof Uint32Array ? indices : Uint32Array.from(indices);
  const vertexCount = positions.length / 3;
  const attributes = { point: {}, edge: {}, face: {}, corner: {} };
  if (uvs instanceof Float32Array && uvs.length >= vertexCount * 2) {
    const cornerUvs = new Float32Array(cornerVertices.length * 2);
    for (let corner = 0; corner < cornerVertices.length; corner++) {
      const vertex = cornerVertices[corner];
      cornerUvs[corner * 2] = uvs[vertex * 2];
      cornerUvs[corner * 2 + 1] = uvs[vertex * 2 + 1];
    }
    attributes.corner.uv = { data: cornerUvs, size: 2 };
  }
  if (normals instanceof Float32Array && normals.length === positions.length) {
    attributes.point.normal = { data: normals, size: 3 };
  }
  if (includeEdges) {
    return createMeshData({
      positions,
      faceOffsets,
      cornerVertices,
      attributes,
    });
  }
  return {
    vertexCount,
    edgeCount: 0,
    faceCount,
    cornerCount: cornerVertices.length,
    positions,
    faceOffsets,
    cornerVertices,
    attributes,
  };
}
