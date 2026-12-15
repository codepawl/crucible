// Node-only bridge to the optional zero-dependency Rust mesh kernel executable (`tools/mesh-kernel-rs`).
// Kept outside browser bundles; `src/triangle-bvh.js` and `src/mesh-subdivide.js` reach it via hooks.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { createWasmMeshKernelSync } from './mesh-kernel-wasm.js';
import { setBevelAccelerator } from './mesh-bevel.js';
import { setDecimateAccelerator } from './mesh-decimate.js';
import { setRecalcNormalsAccelerator } from './mesh-normals.js';
import { setMergeByDistanceAccelerator } from './mesh-ops.js';
import { setRemeshAccelerator } from './mesh-remesh.js';
import { setSculptAccelerator } from './mesh-sculpt.js';
import { setLaplacianDeformAccelerator, setMeshDeformAccelerator } from './mesh-advanced-deform.js';
import { setTriangleBvhAccelerator } from './triangle-bvh.js';
import { setSubdivideAccelerator, subdivisionSize } from './mesh-subdivide.js';
import { setUvUnwrapAccelerator } from './mesh-uv.js';
import { setUvPackAccelerator } from './mesh-uv-project.js';
import { registerSemanticUvWasm } from './foil-wasm.js';

const BINARY_NAME = process.platform === 'win32' ? 'crucible-mesh-kernel.exe' : 'crucible-mesh-kernel';
const RUST_SOURCE_FILES = Object.freeze([
  'lib.rs',
  'main.rs',
  'bake.rs',
  'bevel.rs',
  'bmesh.rs',
  'bvh.rs',
  'codec.rs',
  'decimate.rs',
  'deform.rs',
  'normals.rs',
  'pack_opt.rs',
  'quad_retopo.rs',
  'remesh.rs',
  'sculpt.rs',
  'segment.rs',
  'soup_field.rs',
  'subdivide.rs',
  'uv.rs',
  'weld.rs',
]);
const MAX_SUBPROCESS_BUFFER_BYTES = 128 * 1024 * 1024;
const SUBPROCESS_BVH_THRESHOLD_TRIANGLES = 65_536;
const SUBPROCESS_SUBDIVIDE_THRESHOLD_CORNERS = 1_000_000;
const SUBPROCESS_BEVEL_THRESHOLD_WORK = 100_000;
const SUBPROCESS_MERGE_THRESHOLD_VERTICES = 65_536;
const SUBPROCESS_NORMALS_THRESHOLD_FACES = 50_000;
const SUBPROCESS_DECIMATE_THRESHOLD_TRIANGLES = 50_000;
const SUBPROCESS_REMESH_THRESHOLD_CELLS = 262_144;
const SUBPROCESS_UV_UNWRAP_THRESHOLD_FACES = 4096;
const SUBPROCESS_UV_PACK_THRESHOLD_ISLANDS = 64;
const SUBPROCESS_SCULPT_THRESHOLD_VERTICES = 32_768;
const SUBPROCESS_LAPLACIAN_DEFORM_THRESHOLD_VERTICES = 16_384;
const SUBPROCESS_MESH_DEFORM_THRESHOLD_VERTICES = 16_384;
const WASM_BVH_THRESHOLD_TRIANGLES = 1024;
const WASM_SUBDIVIDE_THRESHOLD_CORNERS = 8192;
const WASM_BEVEL_THRESHOLD_WORK = 2048;
const WASM_MERGE_THRESHOLD_VERTICES = 2048;
const WASM_NORMALS_THRESHOLD_FACES = 256;
const WASM_DECIMATE_THRESHOLD_TRIANGLES = 256;
const WASM_REMESH_THRESHOLD_CELLS = 1024;
const WASM_UV_UNWRAP_THRESHOLD_FACES = 64;
const WASM_UV_PACK_THRESHOLD_ISLANDS = 2;
const WASM_SCULPT_THRESHOLD_VERTICES = 256;
const WASM_LAPLACIAN_DEFORM_THRESHOLD_VERTICES = 64;
const WASM_MESH_DEFORM_THRESHOLD_VERTICES = 64;

function defaultRootDirectory() {
  try {
    const moduleUrl = import.meta.url;
    if (typeof moduleUrl === 'string' && moduleUrl.startsWith('file:')) {
      return fileURLToPath(new URL('..', moduleUrl));
    }
  } catch {
    // Bundled runtimes may not expose a file:// import.meta.url.
  }
  return null;
}

function defaultBinaryPath(rootDirectory) {
  return resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'target', 'release', BINARY_NAME);
}

function isArtifactFresh(artifactPath, rootDirectory, extraSourcePaths = []) {
  if (!existsSync(artifactPath)) {
    return false;
  }
  try {
    const artifactTime = statSync(artifactPath).mtimeMs;
    const watchedPaths = [
      resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'Cargo.toml'),
      ...RUST_SOURCE_FILES.map(fileName => resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'src', fileName)),
      ...extraSourcePaths,
    ];
    for (const sourcePath of watchedPaths) {
      if (existsSync(sourcePath) && statSync(sourcePath).mtimeMs > artifactTime) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the path to the release `crucible-mesh-kernel` executable when present and newer than its Rust sources,
 * or null when disabled via `CRUCIBLE_MESH_KERNEL_JS=1`, missing, or stale.
 */
export function resolveNativeMeshKernelBinary({
  environment = process.env,
  rootDirectory = defaultRootDirectory(),
} = {}) {
  const disabled = environment.CRUCIBLE_MESH_KERNEL_JS;
  if (disabled === '1' || disabled === 'true') {
    return null;
  }
  const overridePath = environment.CRUCIBLE_MESH_KERNEL_BIN;
  if (typeof overridePath === 'string' && overridePath.length > 0) {
    return existsSync(overridePath) ? overridePath : null;
  }
  if (typeof rootDirectory !== 'string' || rootDirectory.length === 0) {
    return null;
  }
  const binaryPath = defaultBinaryPath(rootDirectory);
  return isArtifactFresh(binaryPath, rootDirectory) ? binaryPath : null;
}

/**
 * Returns a Node subprocess runner bound to `crucible-mesh-kernel`, returning null from operations on unavailable/error
 * fallback conditions.
 */
export function createNativeMeshKernel({
  binaryPath,
  environment = process.env,
  rootDirectory = defaultRootDirectory(),
  runner = spawnSync,
} = {}) {
  function invokeNative(requestBytes) {
    const executable = binaryPath ?? resolveNativeMeshKernelBinary({ environment, rootDirectory });
    if (!executable) {
      return null;
    }
    const execution = runner(executable, [], {
      input: requestBytes,
      maxBuffer: MAX_SUBPROCESS_BUFFER_BYTES,
      windowsHide: true,
    });
    if (execution.error || execution.status !== 0 || !Buffer.isBuffer(execution.stdout)) {
      return null;
    }
    return execution.stdout;
  }

  return {
    buildTriangleBvh(positions, indices, { leafSize = 8, maxDepth = 64 } = {}) {
      const stdout = invokeNative(encodeBvhRequest(positions, indices, leafSize, maxDepth));
      if (!stdout) return null;
      return decodeBvhResponse(stdout, positions, indices);
    },
    subdivideMesh(mesh, { levels = 1, edgeSharpness = null, mode = 'catmull_clark', uvSmooth = 'linear', boundarySmooth = 'keep_corners' } = {}) {
      const stdout = invokeNative(encodeSubdivideRequest(mesh, levels, edgeSharpness, { mode, uvSmooth, boundarySmooth }));
      if (!stdout) return null;
      return decodeMeshResponse(stdout);
    },
    recalcNormals(mesh, { inside = false } = {}) {
      const stdout = invokeNative(encodeRecalcNormalsRequest(mesh, inside));
      if (!stdout) return null;
      return decodeRecalcNormalsResponse(stdout);
    },
    mergeByDistance(mesh, distance) {
      const stdout = invokeNative(encodeMergeByDistanceRequest(mesh, distance));
      if (!stdout) return null;
      return decodeMergeByDistanceResponse(stdout);
    },
    validateMesh(mesh) {
      const stdout = invokeNative(encodeValidateRequest(mesh));
      if (!stdout) return null;
      return decodeValidateResponse(stdout);
    },
    bevelMesh(mesh, selectionMask, options = {}) {
      const stdout = invokeNative(encodeBevelRequest(mesh, selectionMask, options));
      if (!stdout) return null;
      return decodeBevelResponse(stdout);
    },
    decimateMesh(mesh, ratio) {
      const stdout = invokeNative(encodeDecimateRequest(mesh, ratio));
      if (!stdout) return null;
      return decodeDecimateResponse(stdout);
    },
    remeshMesh(mesh, options = {}) {
      const stdout = invokeNative(encodeRemeshRequest(mesh, options));
      if (!stdout) return null;
      return decodeRemeshResponse(stdout);
    },
    unwrapUv(mesh, seamMask, options = {}) {
      const stdout = invokeNative(encodeUvUnwrapRequest(mesh, seamMask, options));
      if (!stdout) return null;
      return decodeUvUnwrapResponse(stdout);
    },
    packUvIslands(mesh, options = {}) {
      const stdout = invokeNative(encodeUvPackRequest(mesh, options));
      if (!stdout) return null;
      return decodeUvPackResponse(stdout);
    },
    sculptMesh(mesh, strokes, options = {}) {
      const stdout = invokeNative(encodeSculptRequest(mesh, strokes, options));
      if (!stdout) return null;
      return decodeSculptResponse(stdout);
    },
    laplacianDeform(mesh, options = {}) {
      const stdout = invokeNative(encodeLaplacianDeformRequest(mesh, options));
      if (!stdout) return null;
      return decodeLaplacianDeformResponse(stdout);
    },
    meshDeform(mesh, options = {}) {
      const stdout = invokeNative(encodeMeshDeformRequest(mesh, options));
      if (!stdout) return null;
      return decodeMeshDeformResponse(stdout);
    },
    quadRetopo(mesh, options = {}) {
      const stdout = invokeNative(encodeQuadRetopoRequest(mesh, options));
      if (!stdout) return null;
      return decodeQuadRetopoResponse(stdout);
    },
    decimateMeshEx(mesh, options = {}) {
      const stdout = invokeNative(encodeDecimateExRequest(mesh, options));
      if (!stdout) return null;
      return decodeDecimateExResponse(stdout);
    },
    segmentParts(mesh, options = {}) {
      const stdout = invokeNative(encodeSegmentPartsRequest(mesh, options));
      if (!stdout) return null;
      return decodeSegmentPartsResponse(stdout);
    },
    packOptimize(options = {}) {
      const stdout = invokeNative(encodePackOptimizeRequest(options));
      if (!stdout) return null;
      return decodePackOptimizeResponse(stdout);
    },
    bakeMapsChunk(options = {}) {
      const stdout = invokeNative(encodeBakeMapsChunkRequest(options));
      if (!stdout) return null;
      return decodeBakeMapsChunkResponse(stdout);
    },
  };
}

/** Resolves the bundled release WASM path when present and newer than its Rust sources, falling back to the checked-in packaged WASM when absent/stale. */
export function defaultMeshKernelWasmPath(rootDirectory = defaultRootDirectory()) {
  if (typeof rootDirectory !== 'string' || rootDirectory.length === 0) {
    return null;
  }
  const candidate = join(
    rootDirectory,
    'tools',
    'mesh-kernel-rs',
    'target',
    'wasm32-unknown-unknown',
    'release',
    'crucible_mesh_kernel_wasm.wasm',
  );
  const wasmSources = [
    resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'wasm', 'Cargo.toml'),
    resolve(rootDirectory, 'tools', 'mesh-kernel-rs', 'wasm', 'src', 'lib.rs'),
  ];
  if (isArtifactFresh(candidate, rootDirectory, wasmSources)) {
    return candidate;
  }
  const packagedPath = join(rootDirectory, 'packages', 'mesh-wasm', 'wasm', 'crucible_mesh_kernel_wasm.wasm');
  return existsSync(packagedPath) ? packagedPath : null;
}

/** Resolves the bundled foil_wasm.wasm asset path when present. */
export function defaultSemanticUvWasmPath(rootDirectory = defaultRootDirectory()) {
  if (typeof rootDirectory !== 'string' || rootDirectory.length === 0) {
    return null;
  }
  const candidate = join(rootDirectory, 'assets', 'wasm', 'foil_wasm.wasm');
  return existsSync(candidate) ? candidate : null;
}

/**
 * Installs the Rust mesh kernel globally onto `triangle-bvh` and `mesh-subdivide`.
 * Prefers the zero-spawn in-process WASM module when fresh, falling back to the native CLI subprocess only on large
 * workloads past subprocess startup overhead. Returns whether a fresh accelerator is active.
 */
export function installNativeMeshKernelAccelerators(options = {}) {
  const environment = options.environment ?? process.env;
  const disabled = environment.CRUCIBLE_MESH_KERNEL_JS;
  if (disabled === '1' || disabled === 'true') {
    return false;
  }
  const semanticWasmPath = defaultSemanticUvWasmPath(options.rootDirectory);
  if (semanticWasmPath) {
    try {
      registerSemanticUvWasm(readFileSync(semanticWasmPath));
    } catch {
      // Leave optional semantic UV unregistered if instantiation fails.
    }
  }
  const wasmPath = defaultMeshKernelWasmPath(options.rootDirectory);
  if (wasmPath) {
    try {
      const wasmKernel = createWasmMeshKernelSync(readFileSync(wasmPath));
      setTriangleBvhAccelerator((positions, indices, bvhOptions) => {
        if (indices.length / 3 < WASM_BVH_THRESHOLD_TRIANGLES) return null;
        return wasmKernel.buildTriangleBvh(positions, indices, bvhOptions);
      });
      setSubdivideAccelerator((mesh, subdivideOptions) => {
        const projected = subdivisionSize(mesh, subdivideOptions.levels);
        if (projected.corners < WASM_SUBDIVIDE_THRESHOLD_CORNERS) return null;
        return wasmKernel.subdivideMesh(mesh, subdivideOptions);
      });
      setBevelAccelerator((mesh, selectionMask, bevelOptions) => {
        if (mesh.cornerCount * Math.max(1, bevelOptions.segments ?? 1) < WASM_BEVEL_THRESHOLD_WORK) return null;
        try {
          return wasmKernel.bevelMesh(mesh, selectionMask, bevelOptions);
        } catch {
          return null;
        }
      });
      setMergeByDistanceAccelerator((mesh, distance) => {
        if (mesh.vertexCount < WASM_MERGE_THRESHOLD_VERTICES) return null;
        try {
          return wasmKernel.mergeByDistance(mesh, distance);
        } catch {
          return null;
        }
      });
      setRecalcNormalsAccelerator((mesh, normalsOptions = {}) => {
        if (mesh.faceCount < WASM_NORMALS_THRESHOLD_FACES) return null;
        try {
          return wasmKernel.recalcNormals(mesh, normalsOptions);
        } catch {
          return null;
        }
      });
      setDecimateAccelerator((mesh, ratio, decimateOptions = {}) => {
        if (decimateOptions.allBoundaries) return null;
        const estimatedTriangles = mesh.cornerCount - mesh.faceCount * 2;
        const hasBarriers = Array.isArray(decimateOptions.delimit) && decimateOptions.delimit.length > 0;
        if (estimatedTriangles < WASM_DECIMATE_THRESHOLD_TRIANGLES && !hasBarriers) return null;
        try {
          return wasmKernel.decimateMeshEx(mesh, {
            ratio,
            delimit: decimateOptions.delimit ?? [],
            angleLimit: decimateOptions.angleLimit ?? 30,
            barrierWeight: decimateOptions.barrierWeight ?? 100,
            uvTolerance: decimateOptions.uvTolerance ?? 1e-5,
          });
        } catch {
          return null;
        }
      });
      setRemeshAccelerator((mesh, remeshOptions = {}) => {
        if ((remeshOptions.cells ?? 0) < WASM_REMESH_THRESHOLD_CELLS) return null;
        try {
          return wasmKernel.remeshMesh(mesh, remeshOptions);
        } catch {
          return null;
        }
      });
      setUvUnwrapAccelerator((mesh, seamMask, uvOptions = {}) => {
        const needsExact = uvOptions.method === 'angle_based' || (uvOptions.shape && uvOptions.shape !== 'aabb');
        if (mesh.faceCount < WASM_UV_UNWRAP_THRESHOLD_FACES && !needsExact) return null;
        try {
          return wasmKernel.unwrapUv(mesh, seamMask, uvOptions);
        } catch {
          return null;
        }
      });
      setUvPackAccelerator((mesh, packOptions = {}) => {
        const needsExact = packOptions.shape && packOptions.shape !== 'aabb';
        if ((packOptions.islandCount ?? 0) < WASM_UV_PACK_THRESHOLD_ISLANDS && !needsExact) return null;
        try {
          return wasmKernel.packUvIslands(mesh, packOptions);
        } catch {
          return null;
        }
      });
      setSculptAccelerator((mesh, strokes, sculptOptions = {}) => {
        if (mesh.vertexCount < WASM_SCULPT_THRESHOLD_VERTICES) return null;
        try {
          return wasmKernel.sculptMesh(mesh, strokes, sculptOptions);
        } catch {
          return null;
        }
      });
      setLaplacianDeformAccelerator((mesh, deformOptions = {}) => {
        if (mesh.vertexCount < WASM_LAPLACIAN_DEFORM_THRESHOLD_VERTICES) return null;
        try {
          return wasmKernel.laplacianDeform(mesh, deformOptions);
        } catch {
          return null;
        }
      });
      setMeshDeformAccelerator((mesh, deformOptions = {}) => {
        if (mesh.vertexCount < WASM_MESH_DEFORM_THRESHOLD_VERTICES) return null;
        try {
          return wasmKernel.meshDeform(mesh, deformOptions);
        } catch {
          return null;
        }
      });
      return true;
    } catch {
      // Fall through to native CLI executable if WASM cannot instantiate.
    }
  }
  const kernel = createNativeMeshKernel(options);
  setTriangleBvhAccelerator((positions, indices, bvhOptions) => {
    if (indices.length / 3 < SUBPROCESS_BVH_THRESHOLD_TRIANGLES) {
      return null;
    }
    return kernel.buildTriangleBvh(positions, indices, bvhOptions);
  });
  setSubdivideAccelerator((mesh, subdivideOptions) => {
    const projected = subdivisionSize(mesh, subdivideOptions.levels);
    if (projected.corners < SUBPROCESS_SUBDIVIDE_THRESHOLD_CORNERS) {
      return null;
    }
    return kernel.subdivideMesh(mesh, subdivideOptions);
  });
  setBevelAccelerator((mesh, selectionMask, bevelOptions) => {
    if (mesh.cornerCount * Math.max(1, bevelOptions.segments ?? 1) < SUBPROCESS_BEVEL_THRESHOLD_WORK) {
      return null;
    }
    try {
      return kernel.bevelMesh(mesh, selectionMask, bevelOptions);
    } catch {
      return null;
    }
  });
  setMergeByDistanceAccelerator((mesh, distance) => {
    if (mesh.vertexCount < SUBPROCESS_MERGE_THRESHOLD_VERTICES) {
      return null;
    }
    try {
      return kernel.mergeByDistance(mesh, distance);
    } catch {
      return null;
    }
  });
  setRecalcNormalsAccelerator((mesh, normalsOptions = {}) => {
    if (mesh.faceCount < SUBPROCESS_NORMALS_THRESHOLD_FACES) {
      return null;
    }
    try {
      return kernel.recalcNormals(mesh, normalsOptions);
    } catch {
      return null;
    }
  });
  setDecimateAccelerator((mesh, ratio, decimateOptions = {}) => {
    if (decimateOptions.allBoundaries) {
      return null;
    }
    const estimatedTriangles = mesh.cornerCount - mesh.faceCount * 2;
    const hasBarriers = Array.isArray(decimateOptions.delimit) && decimateOptions.delimit.length > 0;
    if (estimatedTriangles < SUBPROCESS_DECIMATE_THRESHOLD_TRIANGLES && !hasBarriers) {
      return null;
    }
    try {
      return kernel.decimateMeshEx(mesh, {
        ratio,
        delimit: decimateOptions.delimit ?? [],
        angleLimit: decimateOptions.angleLimit ?? 30,
        barrierWeight: decimateOptions.barrierWeight ?? 100,
        uvTolerance: decimateOptions.uvTolerance ?? 1e-5,
      });
    } catch {
      return null;
    }
  });
  setRemeshAccelerator((mesh, remeshOptions = {}) => {
    if ((remeshOptions.cells ?? 0) < SUBPROCESS_REMESH_THRESHOLD_CELLS) {
      return null;
    }
    try {
      return kernel.remeshMesh(mesh, remeshOptions);
    } catch {
      return null;
    }
  });
  setUvUnwrapAccelerator((mesh, seamMask, uvOptions = {}) => {
    if (mesh.faceCount < SUBPROCESS_UV_UNWRAP_THRESHOLD_FACES) {
      return null;
    }
    try {
      return kernel.unwrapUv(mesh, seamMask, uvOptions);
    } catch {
      return null;
    }
  });
  setUvPackAccelerator((mesh, packOptions = {}) => {
    if ((packOptions.islandCount ?? 0) < SUBPROCESS_UV_PACK_THRESHOLD_ISLANDS) {
      return null;
    }
    try {
      return kernel.packUvIslands(mesh, packOptions);
    } catch {
      return null;
    }
  });
  setSculptAccelerator((mesh, strokes, sculptOptions = {}) => {
    if (mesh.vertexCount < SUBPROCESS_SCULPT_THRESHOLD_VERTICES) {
      return null;
    }
    try {
      return kernel.sculptMesh(mesh, strokes, sculptOptions);
    } catch {
      return null;
    }
  });
  setLaplacianDeformAccelerator((mesh, deformOptions = {}) => {
    if (mesh.vertexCount < SUBPROCESS_LAPLACIAN_DEFORM_THRESHOLD_VERTICES) {
      return null;
    }
    try {
      return kernel.laplacianDeform(mesh, deformOptions);
    } catch {
      return null;
    }
  });
  setMeshDeformAccelerator((mesh, deformOptions = {}) => {
    if (mesh.vertexCount < SUBPROCESS_MESH_DEFORM_THRESHOLD_VERTICES) {
      return null;
    }
    try {
      return kernel.meshDeform(mesh, deformOptions);
    } catch {
      return null;
    }
  });
  return Boolean(resolveNativeMeshKernelBinary(options));
}
