// High-level M3/M4 accelerator wrappers and registry for Crucible's optional mesh-wasm package.
import { meshFromGeometry } from '../../../src/mesh-convert.js';
import { extractRender } from '../../../src/mesh-render.js';
import { geometryToMeshData } from './runtime.mjs';

let defaultSetters = {};

const EXTRA_SIMPLIFY_ATTRIBUTES = ['lightUvs', 'colors', 'skyVisibility', 'tangents'];
const SEAM_FALLBACK_OVERSHOOT = 1.25;
const U16_VERTEX_CEILING_PLUS_ONE = 65536;
const PACK_FLAG_FORCE_U32_INDICES = 1 << 4;

/** Registers default Crucible setter hooks used when `installMeshWasmAccelerators` omits `setters`. */
export function setDefaultAcceleratorSetters(setters) {
  defaultSetters = setters && typeof setters === 'object' ? { ...setters } : {};
}

function geometryBoundsDiagonal(positions) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], positions[offset + axis]);
      high[axis] = Math.max(high[axis], positions[offset + axis]);
    }
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) || 1;
}

function unWeldedTriangleMesh(geometry) {
  const faceCount = geometry.indices.length / 3;
  const faceOffsets = new Uint32Array(faceCount + 1);
  for (let face = 0; face <= faceCount; face++) {
    faceOffsets[face] = face * 3;
  }
  const cornerVertices = geometry.indices instanceof Uint32Array
    ? geometry.indices
    : Uint32Array.from(geometry.indices);
  const attributes = { point: {}, edge: {}, face: {}, corner: {} };
  if (geometry.uvs instanceof Float32Array) {
    const cornerUvs = new Float32Array(cornerVertices.length * 2);
    for (let corner = 0; corner < cornerVertices.length; corner++) {
      const vertex = cornerVertices[corner];
      cornerUvs[corner * 2] = geometry.uvs[vertex * 2];
      cornerUvs[corner * 2 + 1] = geometry.uvs[vertex * 2 + 1];
    }
    attributes.corner.uv = { data: cornerUvs, size: 2 };
  }
  return {
    vertexCount: geometry.positions.length / 3,
    edgeCount: 0,
    faceCount,
    cornerCount: cornerVertices.length,
    positions: geometry.positions,
    faceOffsets,
    cornerVertices,
    attributes,
  };
}

function hasActiveSharpEdges(mesh) {
  const sharpData = mesh.attributes.edge?.sharp?.data;
  if (!sharpData) {
    return false;
  }
  for (let edge = 0; edge < sharpData.length; edge++) {
    if (sharpData[edge] !== 0) {
      return true;
    }
  }
  return false;
}

function fastTriangleRenderGeometry(mesh) {
  if (
    mesh.cornerCount !== mesh.faceCount * 3
    || mesh.attributes.corner?.color
    || mesh.attributes.corner?.normal
    || hasActiveSharpEdges(mesh)
  ) {
    return extractRender(mesh).geometry;
  }

  const vertexCount = mesh.vertexCount;
  const positions = mesh.positions;
  const cornerVertices = mesh.cornerVertices;
  const vertexNormals = new Float32Array(vertexCount * 3);

  for (let offset = 0; offset < cornerVertices.length; offset += 3) {
    const first = cornerVertices[offset];
    const second = cornerVertices[offset + 1];
    const third = cornerVertices[offset + 2];
    const firstBase = first * 3;
    const secondBase = second * 3;
    const thirdBase = third * 3;
    const ax = positions[secondBase] - positions[firstBase];
    const ay = positions[secondBase + 1] - positions[firstBase + 1];
    const az = positions[secondBase + 2] - positions[firstBase + 2];
    const bx = positions[thirdBase] - positions[firstBase];
    const by = positions[thirdBase + 1] - positions[firstBase + 1];
    const bz = positions[thirdBase + 2] - positions[firstBase + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    vertexNormals[firstBase] += nx;
    vertexNormals[firstBase + 1] += ny;
    vertexNormals[firstBase + 2] += nz;
    vertexNormals[secondBase] += nx;
    vertexNormals[secondBase + 1] += ny;
    vertexNormals[secondBase + 2] += nz;
    vertexNormals[thirdBase] += nx;
    vertexNormals[thirdBase + 1] += ny;
    vertexNormals[thirdBase + 2] += nz;
  }

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const base = vertex * 3;
    const nx = vertexNormals[base];
    const ny = vertexNormals[base + 1];
    const nz = vertexNormals[base + 2];
    const length = Math.hypot(nx, ny, nz);
    if (length > 0) {
      const inverse = 1 / length;
      vertexNormals[base] = nx * inverse;
      vertexNormals[base + 1] = ny * inverse;
      vertexNormals[base + 2] = nz * inverse;
    } else {
      vertexNormals[base + 1] = 1;
    }
  }

  const uvAttribute = mesh.attributes.corner?.uv;
  if (!uvAttribute || uvAttribute.size !== 2) {
    return { positions, normals: vertexNormals, indices: cornerVertices };
  }

  const uvData = uvAttribute.data;
  const vertexHasUv = new Uint8Array(vertexCount);
  const vertexU = new Float32Array(vertexCount);
  const vertexV = new Float32Array(vertexCount);
  let indices = null;
  let splitHead = null;
  const splitNext = [];
  const splitSourceVertex = [];
  const splitU = [];
  const splitV = [];

  for (let corner = 0; corner < cornerVertices.length; corner++) {
    const vertex = cornerVertices[corner];
    const u = uvData[corner * 2];
    const v = uvData[corner * 2 + 1];
    if (!vertexHasUv[vertex]) {
      vertexHasUv[vertex] = 1;
      vertexU[vertex] = u;
      vertexV[vertex] = v;
      if (indices) {
        indices[corner] = vertex;
      }
    } else if (vertexU[vertex] === u && vertexV[vertex] === v) {
      if (indices) {
        indices[corner] = vertex;
      }
    } else {
      if (!splitHead) {
        splitHead = new Int32Array(vertexCount).fill(-1);
        indices = Uint32Array.from(cornerVertices);
      }
      let matchedSlot = splitHead[vertex];
      while (matchedSlot !== -1 && (splitU[matchedSlot] !== u || splitV[matchedSlot] !== v)) {
        matchedSlot = splitNext[matchedSlot];
      }
      if (matchedSlot === -1) {
        matchedSlot = splitSourceVertex.length;
        splitSourceVertex.push(vertex);
        splitU.push(u);
        splitV.push(v);
        splitNext.push(splitHead[vertex]);
        splitHead[vertex] = matchedSlot;
      }
      indices[corner] = vertexCount + matchedSlot;
    }
  }

  if (!splitHead) {
    const uvs = new Float32Array(vertexCount * 2);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      uvs[vertex * 2] = vertexU[vertex];
      uvs[vertex * 2 + 1] = vertexV[vertex];
    }
    return { positions, normals: vertexNormals, uvs, indices: cornerVertices };
  }

  const totalVertices = vertexCount + splitSourceVertex.length;
  const outPositions = new Float32Array(totalVertices * 3);
  outPositions.set(positions);
  const outNormals = new Float32Array(totalVertices * 3);
  outNormals.set(vertexNormals);
  const outUvs = new Float32Array(totalVertices * 2);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    outUvs[vertex * 2] = vertexU[vertex];
    outUvs[vertex * 2 + 1] = vertexV[vertex];
  }
  for (let slot = 0; slot < splitSourceVertex.length; slot++) {
    const sourceVertex = splitSourceVertex[slot];
    const targetVertex = vertexCount + slot;
    outPositions[targetVertex * 3] = positions[sourceVertex * 3];
    outPositions[targetVertex * 3 + 1] = positions[sourceVertex * 3 + 1];
    outPositions[targetVertex * 3 + 2] = positions[sourceVertex * 3 + 2];
    outNormals[targetVertex * 3] = vertexNormals[sourceVertex * 3];
    outNormals[targetVertex * 3 + 1] = vertexNormals[sourceVertex * 3 + 1];
    outNormals[targetVertex * 3 + 2] = vertexNormals[sourceVertex * 3 + 2];
    outUvs[targetVertex * 2] = splitU[slot];
    outUvs[targetVertex * 2 + 1] = splitV[slot];
  }
  return { positions: outPositions, normals: outNormals, uvs: outUvs, indices };
}

/** Creates a synchronous `setRetopoAccelerator` callback backed by `kernel.quadRetopo`. */
export function createRetopoAccelerator(kernel) {
  if (!kernel || typeof kernel.quadRetopo !== 'function') {
    throw new TypeError('createRetopoAccelerator requires a mesh-wasm kernel with quadRetopo().');
  }
  return function retopoAccelerator(mesh, options = {}) {
    try {
      return kernel.quadRetopo(mesh, {
        targetFaces: options.targetFaces,
        mode: options.mode ?? 'sharp',
        relaxIterations: options.relaxIterations ?? 3,
        creaseAngle: options.creaseAngle ?? 30,
        preserveBoundaries: options.preserveBoundaries ?? true,
      });
    } catch {
      return null;
    }
  };
}

/** Creates a synchronous `setDecimateAccelerator` callback backed by `kernel.decimateMeshEx`. */
export function createDecimateAccelerator(kernel) {
  if (!kernel || typeof kernel.decimateMeshEx !== 'function') {
    throw new TypeError('createDecimateAccelerator requires a mesh-wasm kernel with decimateMeshEx().');
  }
  return function decimateAccelerator(mesh, ratio, options = {}) {
    try {
      return kernel.decimateMeshEx(mesh, {
        ratio,
        delimit: options.delimit ?? [],
        angleLimit: options.angleLimit ?? 30,
        barrierWeight: options.barrierWeight ?? 100,
        uvTolerance: options.uvTolerance ?? 1e-5,
      });
    } catch {
      return null;
    }
  };
}

/**
 * Creates a synchronous `setSimplifyAccelerator` callback backed by `kernel.decimateMeshEx`.
 * Delegates `'never'` or geometries carrying extended per-vertex attributes back to JS `Collapser` so
 * `PER_VERTEX_ATTRIBUTES` stay bit-for-bit exact on `'keep'` levels.
 */
export function createSimplifyAccelerator(kernel) {
  if (!kernel || typeof kernel.decimateMeshEx !== 'function') {
    throw new TypeError('createSimplifyAccelerator requires a mesh-wasm kernel with decimateMeshEx().');
  }
  return function simplifyAccelerator(geometry, { ratios, blendSeams = 'auto' } = {}) {
    if (EXTRA_SIMPLIFY_ATTRIBUTES.some((field) => geometry[field] !== undefined)) {
      return null;
    }
    if (blendSeams === 'never' && geometry.normals) {
      return null;
    }
    try {
      const inputTriangles = geometry.indices.length / 3;
      const diagonal = geometryBoundsDiagonal(geometry.positions);
      const keepMesh = blendSeams === 'always' ? null : unWeldedTriangleMesh(geometry);
      const blendSourceGeometry = geometry.indices instanceof Uint32Array
        ? geometry
        : { ...geometry, indices: Uint32Array.from(geometry.indices) };
      let currentKeepMesh = keepMesh;
      let currentBlendMesh = null;
      let largestError = 0;

      const levels = [];
      for (const ratio of ratios) {
        const target = Math.max(4, Math.ceil(inputTriangles * ratio));
        let chosenMesh = null;
        let path = 'keep';

        if (blendSeams !== 'always' && currentKeepMesh) {
          const currentFaces = currentKeepMesh.faceCount;
          const stepRatio = Math.min(1, Math.max(1e-4, target / Math.max(1, currentFaces)));
          const keepResult = kernel.decimateMeshEx(currentKeepMesh, {
            ratio: stepRatio,
            delimit: ['uv', 'normal'],
            angleLimit: 30,
          });
          currentKeepMesh = keepResult.mesh;
          if (blendSeams === 'never' || keepResult.triangles.after <= target * SEAM_FALLBACK_OVERSHOOT) {
            chosenMesh = keepResult.mesh;
            path = 'keep';
          }
        }

        if (!chosenMesh && blendSeams !== 'never') {
          if (!currentBlendMesh) {
            currentBlendMesh = meshFromGeometry(blendSourceGeometry, { quads: false, tags: 'none' });
          }
          const currentFaces = currentBlendMesh.faceCount;
          const stepRatio = Math.min(1, Math.max(1e-4, target / Math.max(1, currentFaces)));
          const blendResult = kernel.decimateMeshEx(currentBlendMesh, {
            ratio: stepRatio,
            delimit: [],
            angleLimit: 45,
          });
          currentBlendMesh = blendResult.mesh;
          chosenMesh = blendResult.mesh;
          path = 'blend';
        }

        if (!chosenMesh) {
          return null;
        }

        const rendered = fastTriangleRenderGeometry(chosenMesh);
        const triangleCount = rendered.indices.length / 3;
        const stepEstimate = diagonal * Math.max(0, 1 - triangleCount / Math.max(1, inputTriangles)) * 0.01;
        largestError = Math.max(largestError, stepEstimate);
        levels.push({
          ratio,
          target,
          triangles: triangleCount,
          error: largestError,
          path,
          geometry: rendered,
        });
      }
      return levels;
    } catch {
      return null;
    }
  };
}

/** Creates a synchronous `setSegmentAccelerator` callback backed by `kernel.segmentParts`. */
export function createSegmentAccelerator(kernel) {
  if (!kernel || typeof kernel.segmentParts !== 'function') {
    throw new TypeError('createSegmentAccelerator requires a mesh-wasm kernel with segmentParts().');
  }
  return function segmentAccelerator(mesh, options = {}) {
    try {
      const result = kernel.segmentParts(mesh, {
        mode: options.mode ?? 'semantic',
        creaseAngle: options.creaseAngle ?? 35,
        minFacesPerPart: options.minFaces ?? options.minFacesPerPart ?? 4,
        sealCaps: false,
      });
      return {
        parts: result.parts.map((part) => ({
          faces: part.faceIndices,
          pivot: part.pivot,
        })),
      };
    } catch {
      return null;
    }
  };
}

/**
 * Creates an async `setMeshPackOptAccelerator` callback backed by `pool.packOptimize` (or `kernel.packOptimize`).
 * Translates encoded block arrays into the `{ positions, normals, uvs, indices }` map expected by `export-meshopt.js`.
 */
export function createPackOptAccelerator(poolOrKernel) {
  if (!poolOrKernel || typeof poolOrKernel.packOptimize !== 'function') {
    throw new TypeError('createPackOptAccelerator requires a mesh-wasm pool or kernel with packOptimize().');
  }
  return async function packOptAccelerator(payload = {}) {
    const vertexCount = payload.positions ? payload.positions.length / 3 : 0;
    const quantize = payload.quantize === true;
    const quantBits = quantize ? 8 : (payload.quantBits ?? 24);
    let flags = payload.flags;
    if (flags !== undefined && vertexCount === U16_VERTEX_CEILING_PLUS_ONE) {
      flags |= PACK_FLAG_FORCE_U32_INDICES;
    }
    const result = await poolOrKernel.packOptimize({
      positions: payload.positions,
      normals: payload.normals ?? null,
      uvs: payload.uvs ?? null,
      indices: payload.indices,
      flags,
      filter: payload.filter ?? (quantize ? 1 : 3),
      quantBits,
      forceU32Indices: payload.forceU32Indices ?? (vertexCount === U16_VERTEX_CEILING_PLUS_ONE),
    });

    const blocksByKind = {};
    for (const block of result.blocks ?? []) {
      blocksByKind[block.kind] = {
        bytes: block.encodedBytes,
        byteStride: block.byteStride,
        mode: block.mode,
        filter: block.filter,
      };
    }

    return {
      positions: result.positions,
      normals: result.normals,
      uvs: result.uvs,
      indices: result.indices,
      vertex_remap: result.vertexRemap,
      preAcmr: result.preAcmr,
      postAcmr: result.postAcmr,
      blocks: blocksByKind,
    };
  };
}

/**
 * Creates an async `setMeshMapBakeAccelerator` callback backed by `pool.bakeMapsChunk` or `kernel.bakeMapsChunk`,
 * normalizing geometry payloads cleanly when invoked with a direct `kernel` instance.
 */
export function createMapBakeAccelerator(poolOrKernel) {
  if (!poolOrKernel || typeof poolOrKernel.bakeMapsChunk !== 'function') {
    throw new TypeError('createMapBakeAccelerator requires a mesh-wasm pool or kernel with bakeMapsChunk().');
  }
  const poolHandlesNormalization = typeof poolOrKernel.ready === 'function' && typeof poolOrKernel.stats === 'function';
  return async function mapBakeAccelerator(request = {}) {
    // High-to-low secondary scalar bakes pass hitOf (texel indices, not triangle indices) and per-texel hitNormals;
    // CMSH0001 OP_BAKE_MAPS_CHUNK indexes low.triangle_normals by triangle index, so let caller fall back cleanly.
    if (request.spacingGroupOf && request.triangleOf && request.spacingGroupOf !== request.triangleOf) {
      return null;
    }
    if (poolHandlesNormalization) {
      return poolOrKernel.bakeMapsChunk(request);
    }
    const normalizedRequest = {
      ...request,
      mesh: request.mesh ? geometryToMeshData(request.mesh) : null,
      highMesh: request.highMesh ? geometryToMeshData(request.highMesh) : null,
      mapKind: typeof request.name === 'string' ? request.name : (request.mapKind ?? 'ao'),
      texelTriangles: request.texelTriangles ?? request.triangles ?? null,
      texelPoints: request.texelPoints ?? request.points ?? null,
    };
    return poolOrKernel.bakeMapsChunk(normalizedRequest);
  };
}

/**
 * Creates a `pageKernels` map compatible with `buildWithKernels(build, { pageKernels })` in `src/kernel-offload.js`.
 */
export function createKernelOffloadPageKernels({ kernel = null } = {}) {
  const pageKernels = {};
  if (kernel && typeof kernel.unwrapUv === 'function') {
    pageKernels.uvUnwrap = {
      accepts(argumentsList) {
        return Array.isArray(argumentsList) && argumentsList.length >= 1 && Boolean(argumentsList[0]?.cornerVertices);
      },
      async compute(argumentsList) {
        const [mesh, edit = {}] = argumentsList;
        const seamData = mesh.attributes?.edge?.seam?.data;
        const seamMask = seamData ? new Uint8Array(seamData) : new Uint8Array(mesh.edgeCount);
        return kernel.unwrapUv(mesh, seamMask, edit);
      },
    };
  }
  return pageKernels;
}

/**
 * Installs synchronous WASM SIMD accelerators (`kernel`) and async worker pool accelerators (`pool`)
 * onto Crucible's M3/M4 setter hooks. Accepts optional custom `setters` for injected or bundled hosts.
 */
export function installMeshWasmAccelerators({ kernel = null, pool = null, setters = null } = {}) {
  const targetSetters = { ...defaultSetters, ...(setters ?? {}) };
  const installed = [];
  const accelerators = {
    retopo: null,
    decimate: null,
    simplify: null,
    segment: null,
    packOpt: null,
    mapBake: null,
  };

  if (kernel) {
    accelerators.retopo = createRetopoAccelerator(kernel);
    accelerators.decimate = createDecimateAccelerator(kernel);
    accelerators.simplify = createSimplifyAccelerator(kernel);
    accelerators.segment = createSegmentAccelerator(kernel);

    if (typeof targetSetters.setRetopoAccelerator === 'function') {
      targetSetters.setRetopoAccelerator(accelerators.retopo);
      installed.push('retopo');
    }
    if (typeof targetSetters.setDecimateAccelerator === 'function') {
      targetSetters.setDecimateAccelerator(accelerators.decimate);
      installed.push('decimate');
    }
    if (typeof targetSetters.setSimplifyAccelerator === 'function') {
      targetSetters.setSimplifyAccelerator(accelerators.simplify);
      installed.push('simplify');
    }
    if (typeof targetSetters.setSegmentAccelerator === 'function') {
      targetSetters.setSegmentAccelerator(accelerators.segment);
      installed.push('segment');
    }
  }

  if (pool) {
    accelerators.packOpt = createPackOptAccelerator(pool);
    accelerators.mapBake = createMapBakeAccelerator(pool);

    if (typeof targetSetters.setMeshPackOptAccelerator === 'function') {
      targetSetters.setMeshPackOptAccelerator(accelerators.packOpt);
      installed.push('packOpt');
    }
    if (typeof targetSetters.setMeshMapBakeAccelerator === 'function') {
      targetSetters.setMeshMapBakeAccelerator(accelerators.mapBake);
      installed.push('mapBake');
    }
  }

  return {
    installed,
    accelerators,
    uninstall() {
      if (kernel) {
        targetSetters.setRetopoAccelerator?.(null);
        targetSetters.setDecimateAccelerator?.(null);
        targetSetters.setSimplifyAccelerator?.(null);
        targetSetters.setSegmentAccelerator?.(null);
      }
      if (pool) {
        targetSetters.setMeshPackOptAccelerator?.(null);
        targetSetters.setMeshMapBakeAccelerator?.(null);
      }
    },
  };
}

/** Clears all M3/M4 mesh-wasm accelerator hooks back to `null`. */
export function uninstallMeshWasmAccelerators(setters = null) {
  const targetSetters = { ...defaultSetters, ...(setters ?? {}) };
  targetSetters.setRetopoAccelerator?.(null);
  targetSetters.setDecimateAccelerator?.(null);
  targetSetters.setSimplifyAccelerator?.(null);
  targetSetters.setSegmentAccelerator?.(null);
  targetSetters.setMeshPackOptAccelerator?.(null);
  targetSetters.setMeshMapBakeAccelerator?.(null);
}
