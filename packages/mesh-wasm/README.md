# `@codepawlhq/crucible-mesh-wasm`

Optional WebAssembly SIMD128 mesh kernel and worker pool (`Web Worker` in browsers, `worker_threads` in Node) for Crucible mesh retopology, delimiter-aware decimation, semantic part segmentation, vertex-cache / `EXT_meshopt_compression` packing, and UV-space map baking.

## What it provides

- **In-process WASM SIMD128 kernel (`createMeshWasmKernel`, `loadMeshWasmKernel`, `loadMeshWasmKernelSync`)**: executes synchronous mesh operations (`quadRetopo`, `decimateMeshEx`, `segmentParts`, `packOptimize`, `bakeMapsChunk`, and core BVH/subdivision/bevel/UV kernels) with capability reporting (`{ wasm, simd }`).
- **Bounded worker pool (`createMeshWasmPool`)**: schedules parallel `CMSH0001` frames across browser Web Workers or Node `worker_threads` using transferable `ArrayBuffer` zero-copy messaging, per-worker BVH job caching, `AbortSignal` cancellation, and graceful shutdown (`close()`).
- **Accelerator registry (`installMeshWasmAccelerators`)**: wires synchronous hooks (`retopoMesh`, `decimateMesh`, `simplifyGeometry`, `separate-faces`) to the in-process kernel and asynchronous hooks (`exportGlbWithMeshopt`, `bakeMeshMapAsync`, `bakeHighToLowMapsAsync`) to the worker pool, plus optional `pageKernels` integration for Crucible's kernel offload runtime.

## Usage

```js
import {
  createMeshWasmKernel,
  createMeshWasmPool,
  installMeshWasmAccelerators,
} from '@codepawlhq/crucible-mesh-wasm';

const kernel = await createMeshWasmKernel();
const pool = createMeshWasmPool({ workers: 4 });
const registration = installMeshWasmAccelerators({ kernel, pool });

// Later on teardown:
registration.uninstall();
await pool.close();
```

## Standalone package build

Run `npm --prefix packages/mesh-wasm run build` (or `node packages/mesh-wasm/scripts/build.mjs`) to bundle `dist/index.mjs` and `dist/worker-entry.js` and validate `wasm/crucible_mesh_kernel_wasm.wasm`. Pass `--rebuild` when a Rust `wasm32-unknown-unknown` toolchain is available to recompile the `+simd128` WASM binary first.
