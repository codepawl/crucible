import { createMeshData, DOMAINS } from './mesh-data.js';
import { faceNormals } from './mesh-normals.js';
import { triangulateMesh } from './mesh-render.js';
import { cornerCycles, cornerFaces, edgeCornerTable, UnionFind } from './mesh-topology.js';
import { setSemanticUvAccelerator } from './mesh-uv.js';

const HEADER_BYTES = 20;
const SAME_UV_EPS = 1e-4;

function buildForcedSeamPairs(mesh, seamMask) {
  if (!seamMask) return null;
  const pairs = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    if (seamMask[edge]) {
      pairs.push(mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]);
    }
  }
  return pairs.length > 0 ? new Uint32Array(pairs) : null;
}

function triangleArea3d(positions, vertexA, vertexB, vertexC) {
  const ax = positions[vertexA * 3];
  const ay = positions[vertexA * 3 + 1];
  const az = positions[vertexA * 3 + 2];
  const abx = positions[vertexB * 3] - ax;
  const aby = positions[vertexB * 3 + 1] - ay;
  const abz = positions[vertexB * 3 + 2] - az;
  const acx = positions[vertexC * 3] - ax;
  const acy = positions[vertexC * 3 + 1] - ay;
  const acz = positions[vertexC * 3 + 2] - az;
  const crossX = aby * acz - abz * acy;
  const crossY = abz * acx - abx * acz;
  const crossZ = abx * acy - aby * acx;
  return 0.5 * Math.hypot(crossX, crossY, crossZ);
}

function signedArea2d(uvArray, cornerA, cornerB, cornerC) {
  const u0 = uvArray[cornerA * 2];
  const v0 = uvArray[cornerA * 2 + 1];
  const u1 = uvArray[cornerB * 2];
  const v1 = uvArray[cornerB * 2 + 1];
  const u2 = uvArray[cornerC * 2];
  const v2 = uvArray[cornerC * 2 + 1];
  return 0.5 * ((u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0));
}

// When two quads share consecutive edges, a diagonal across them can create
// coincident triangles with opposite winding. Split through the shared corner
// for foil and separate the two UVs there so both render triangles face up.
function prepareQuadPoles(mesh, triangleCorners, table, nextCorner, faceOfCorner, seamMask) {
  const { edgeOffsets, edgeCorners } = table;
  const { faceOffsets, cornerEdges } = mesh;
  let corners = triangleCorners;
  let seams = seamMask;
  // Each preceding polygon contributes its corner count minus two triangles.
  const triangleOffset = face => 3 * (faceOffsets[face] - 2 * face);
  const firstTip = face => {
    const start = faceOffsets[face];
    return triangleCorners[triangleOffset(face) + 2] === start + 2 ? start + 1 : start;
  };
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = faceOffsets[face];
    if (faceOffsets[face + 1] - start !== 4) continue;
    // Only the two corners off the render diagonal can sit inside a duplicate triangle.
    for (let corner = firstTip(face); corner < start + 4; corner += 2) {
      const edge = cornerEdges[corner];
      const first = edgeOffsets[edge];
      if (edgeOffsets[edge + 1] - first !== 2) continue;
      const other = edgeCorners[first] === corner ? edgeCorners[first + 1] : edgeCorners[first];
      const previous = corner === start ? start + 3 : corner - 1;
      if (cornerEdges[nextCorner[other]] !== cornerEdges[previous]) continue;
      const otherFace = faceOfCorner[other];
      if (otherFace === face || faceOffsets[otherFace + 1] - faceOffsets[otherFace] !== 4) continue;
      const otherTip = firstTip(otherFace);
      if (nextCorner[other] !== otherTip && nextCorner[other] !== otherTip + 2) continue;
      if (corners === triangleCorners) {
        corners = triangleCorners.slice();
        seams = new Uint8Array(seamMask ?? mesh.edgeCount);
      }
      seams[edge] = 1;
      seams[cornerEdges[previous]] = 1;
      const second = nextCorner[corner];
      const opposite = nextCorner[second];
      corners.set([corner, second, opposite, corner, opposite, previous], triangleOffset(face));
      break;
    }
  }
  return { corners, seams };
}

function bindSemanticUvInstance(instance) {
  const exports = instance.exports;
  const textDecoder = new TextDecoder('utf-8');

  function runWasmUnwrap(positions, faces, forcedSeams, faceGroups, { marginPx = 4, resolution = 1024, sdLimit = 4.2, raysPerEdge = 0, fast = false } = {}) {
    const positionArray = positions instanceof Float32Array ? positions : new Float32Array(positions);
    const faceArray = faces instanceof Uint32Array ? faces : new Uint32Array(faces);
    const vertexCount = positionArray.length / 3;
    const faceCount = faceArray.length / 3;
    const faceGroupArray = faceGroups && faceGroups.length === faceCount
      ? (faceGroups instanceof Uint32Array ? faceGroups : new Uint32Array(faceGroups))
      : null;
    const forcedSeamCount = forcedSeams ? forcedSeams.length / 2 : 0;
    const faceGroupCount = faceGroupArray ? faceGroupArray.length : 0;

    const positionsByteLen = positionArray.byteLength;
    const facesByteLen = faceArray.byteLength;
    const seamsByteLen = forcedSeams ? forcedSeams.byteLength : 0;
    const groupsByteLen = faceGroupArray ? faceGroupArray.byteLength : 0;

    const positionsPointer = exports.alloc_bytes(positionsByteLen);
    const facesPointer = exports.alloc_bytes(facesByteLen);
    const seamsPointer = seamsByteLen > 0 ? exports.alloc_bytes(seamsByteLen) : 0;
    const groupsPointer = groupsByteLen > 0 ? exports.alloc_bytes(groupsByteLen) : 0;
    let outputPointer = 0;
    let totalByteLen = 0;

    try {
      new Uint8Array(exports.memory.buffer, positionsPointer, positionsByteLen).set(
        new Uint8Array(positionArray.buffer, positionArray.byteOffset, positionsByteLen),
      );
      new Uint8Array(exports.memory.buffer, facesPointer, facesByteLen).set(
        new Uint8Array(faceArray.buffer, faceArray.byteOffset, facesByteLen),
      );
      if (seamsPointer !== 0 && forcedSeams) {
        new Uint8Array(exports.memory.buffer, seamsPointer, seamsByteLen).set(
          new Uint8Array(forcedSeams.buffer, forcedSeams.byteOffset, seamsByteLen),
        );
      }
      if (groupsPointer !== 0 && faceGroupArray) {
        new Uint8Array(exports.memory.buffer, groupsPointer, groupsByteLen).set(
          new Uint8Array(faceGroupArray.buffer, faceGroupArray.byteOffset, groupsByteLen),
        );
      }

      outputPointer = exports.unwrap_pack_v2_f32(
        positionsPointer,
        vertexCount,
        facesPointer,
        faceCount,
        seamsPointer,
        forcedSeamCount,
        groupsPointer,
        faceGroupCount,
        marginPx >>> 0,
        resolution >>> 0,
        sdLimit,
        raysPerEdge >>> 0,
        fast ? 1 : 0,
      );
      if (outputPointer === 0) {
        throw new Error('Foil WASM kernel returned a null output pointer.');
      }

      const headerView = new DataView(exports.memory.buffer, outputPointer, HEADER_BYTES);
      totalByteLen = headerView.getUint32(0, true);
      const status = headerView.getUint32(4, true);
      const uvCount = headerView.getUint32(8, true);
      const outFaceCount = headerView.getUint32(12, true);
      const statsJsonLen = headerView.getUint32(16, true);

      const memoryBytes = new Uint8Array(exports.memory.buffer);
      if (status !== 0) {
        const errorSlice = memoryBytes.subarray(
          outputPointer + HEADER_BYTES,
          outputPointer + HEADER_BYTES + statsJsonLen,
        );
        throw new Error(textDecoder.decode(errorSlice));
      }

      const uvsOffset = outputPointer + HEADER_BYTES;
      const uvsByteLen = uvCount * 2 * 4;
      const faceUvsOffset = uvsOffset + uvsByteLen;
      const faceUvsByteLen = outFaceCount * 3 * 4;
      const statsOffset = faceUvsOffset + faceUvsByteLen;

      const uvs = new Float32Array(exports.memory.buffer.slice(uvsOffset, uvsOffset + uvsByteLen));
      const faceUvs = new Uint32Array(exports.memory.buffer.slice(faceUvsOffset, faceUvsOffset + faceUvsByteLen));
      const stats = JSON.parse(textDecoder.decode(memoryBytes.subarray(statsOffset, statsOffset + statsJsonLen)));
      return { uvs, faceUvs, stats };
    } finally {
      exports.free_bytes(positionsPointer, positionsByteLen);
      exports.free_bytes(facesPointer, facesByteLen);
      if (seamsPointer !== 0) {
        exports.free_bytes(seamsPointer, seamsByteLen);
      }
      if (groupsPointer !== 0) {
        exports.free_bytes(groupsPointer, groupsByteLen);
      }
      if (outputPointer !== 0 && totalByteLen > 0) {
        exports.free_bytes(outputPointer, totalByteLen);
      }
    }
  }

  function unwrapSemanticUv(mesh, seamMask, { margin = 0.01, sdLimit = 4.2, raysPerEdge = 0, fast = false } = {}) {
    const resolution = 1024;
    const { normals: faceNormal } = faceNormals(mesh);
    const { triangleCorners, triangleFaces } = triangulateMesh(mesh, faceNormal);
    const table = edgeCornerTable(mesh);
    const { nextCorner } = cornerCycles(mesh);
    const faceOfCorner = cornerFaces(mesh);
    const { corners: unwrapCorners, seams } = prepareQuadPoles(
      mesh, triangleCorners, table, nextCorner, faceOfCorner, seamMask,
    );
    const triangleCount = triangleCorners.length / 3;
    const triVertices = new Uint32Array(triangleCorners.length);
    for (let cornerSlot = 0; cornerSlot < triangleCorners.length; cornerSlot++) {
      triVertices[cornerSlot] = mesh.cornerVertices[unwrapCorners[cornerSlot]];
    }

    const forcedSeams = buildForcedSeamPairs(mesh, seams);
    const marginPx = Math.max(2, Math.min(16, Math.round(margin * resolution)));
    const halfMargin = Math.min(8, Math.max(1, Math.ceil(marginPx / 2)));
    const { uvs, faceUvs } = runWasmUnwrap(mesh.positions, triVertices, forcedSeams, triangleFaces, {
      marginPx,
      resolution,
      sdLimit,
      raysPerEdge,
      fast,
    });

    const wasmBorder = halfMargin / resolution;
    const shrinkScale = margin > wasmBorder && wasmBorder < 0.45
      ? (1 - 2 * margin) / (1 - 2 * wasmBorder)
      : 1;

    const cornerUv = new Float32Array(mesh.cornerCount * 2);
    for (let cornerSlot = 0; cornerSlot < triangleCorners.length; cornerSlot++) {
      const corner = unwrapCorners[cornerSlot];
      const uvIndex = faceUvs[cornerSlot];
      let mappedU = uvs[uvIndex * 2];
      let mappedV = uvs[uvIndex * 2 + 1];
      if (shrinkScale < 1) {
        mappedU = 0.5 + (mappedU - 0.5) * shrinkScale;
        mappedV = 0.5 + (mappedV - 0.5) * shrinkScale;
      }
      cornerUv[corner * 2] = mappedU;
      cornerUv[corner * 2 + 1] = mappedV;
    }

    let flipped = 0;
    let uvAreaTotal = 0;
    let meshAreaTotal = 0;
    const triangleRatios = [];
    for (let triIndex = 0; triIndex < triangleCount; triIndex++) {
      const cornerA = triangleCorners[triIndex * 3];
      const cornerB = triangleCorners[triIndex * 3 + 1];
      const cornerC = triangleCorners[triIndex * 3 + 2];
      const area2d = signedArea2d(cornerUv, cornerA, cornerB, cornerC);
      const area3d = triangleArea3d(
        mesh.positions,
        mesh.cornerVertices[cornerA],
        mesh.cornerVertices[cornerB],
        mesh.cornerVertices[cornerC],
      );
      if (area3d > 1e-12 && area2d <= 0) flipped++;
      uvAreaTotal += Math.abs(area2d);
      meshAreaTotal += area3d;
      triangleRatios.push([Math.abs(area2d), area3d]);
    }

    const globalRatio = meshAreaTotal > 0 ? uvAreaTotal / meshAreaTotal : 1;
    let distortion = 0;
    for (const [area2d, area3d] of triangleRatios) {
      if (area3d > 0) distortion += Math.abs(area2d / (area3d * globalRatio) - 1) * area3d;
    }

    // Reconstruct per-edge seam mask and exact UV island count across Crucible polygons.
    const seamData = new Uint8Array(mesh.edgeCount);
    const faceGroup = new UnionFind(mesh.faceCount);
    const sameUv = (cornerFirst, cornerSecond) =>
      Math.abs(cornerUv[cornerFirst * 2] - cornerUv[cornerSecond * 2]) <= SAME_UV_EPS &&
      Math.abs(cornerUv[cornerFirst * 2 + 1] - cornerUv[cornerSecond * 2 + 1]) <= SAME_UV_EPS;

    let seamEdges = 0;
    let totalSeamCount = 0;
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const count = table.edgeOffsets[edge + 1] - table.edgeOffsets[edge];
      if (count !== 2) {
        if (seamMask?.[edge]) {
          seamData[edge] = 1;
          seamEdges++;
          totalSeamCount++;
        }
        continue;
      }
      const first = table.edgeCorners[table.edgeOffsets[edge]];
      const second = table.edgeCorners[table.edgeOffsets[edge] + 1];
      const userForced = Boolean(seamMask?.[edge]);
      const continuous = !userForced && sameUv(first, nextCorner[second]) && sameUv(nextCorner[first], second);
      if (continuous) {
        faceGroup.union(faceOfCorner[first], faceOfCorner[second]);
      } else {
        seamData[edge] = 1;
        totalSeamCount++;
        if (userForced) seamEdges++;
      }
    }

    const roots = new Set();
    for (let face = 0; face < mesh.faceCount; face++) roots.add(faceGroup.find(face));

    const attributes = {};
    for (const domain of DOMAINS) attributes[domain] = { ...mesh.attributes[domain] };
    attributes.corner.uv = { data: cornerUv, size: 2 };
    attributes.edge.seam = { data: seamData, size: 1 };

    const resultMesh = createMeshData({
      positions: mesh.positions,
      faceOffsets: mesh.faceOffsets,
      cornerVertices: mesh.cornerVertices,
      edgeVertices: mesh.edgeVertices,
      cornerEdges: mesh.cornerEdges,
      attributes,
    });

    return {
      mesh: resultMesh,
      islands: roots.size,
      seamEdges,
      cutEdges: Math.max(0, totalSeamCount - seamEdges),
      chartEdges: 0,
      flatIslands: 0,
      flipped,
      areaDistortion: meshAreaTotal > 0 ? distortion / meshAreaTotal : 0,
      utilization: uvAreaTotal,
    };
  }

  return { unwrapSemanticUv, runWasmUnwrap };
}

/** Instantiates `foil_wasm.wasm` asynchronously from raw bytes or a WebAssembly.Module. */
export async function createSemanticUvKernel(wasmSource) {
  if (wasmSource instanceof WebAssembly.Module) {
    const instance = await WebAssembly.instantiate(wasmSource, {});
    return bindSemanticUvInstance(instance);
  }
  const bytes = wasmSource instanceof Uint8Array ? wasmSource : new Uint8Array(wasmSource);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return bindSemanticUvInstance(instance);
}

/** Instantiates `foil_wasm.wasm` synchronously from raw bytes or a WebAssembly.Module. */
export function createSemanticUvKernelSync(wasmSource) {
  const module = wasmSource instanceof WebAssembly.Module
    ? wasmSource
    : new WebAssembly.Module(wasmSource instanceof Uint8Array ? wasmSource : new Uint8Array(wasmSource));
  return bindSemanticUvInstance(new WebAssembly.Instance(module, {}));
}

/** Registers `foil_wasm.wasm` synchronously as the backend for `unwrapUv(..., { method: 'semantic' })`. */
export function registerSemanticUvWasm(wasmSource) {
  const kernel = createSemanticUvKernelSync(wasmSource);
  setSemanticUvAccelerator((mesh, seamMask, options = {}) => kernel.unwrapSemanticUv(mesh, seamMask, options));
  return kernel;
}

let semanticUvReady = false;
let semanticUvLoading = null;

/** Whether `loadSemanticUv()` finished, so `unwrapUv(..., { method: 'semantic' })` has its kernel. */
export function semanticUvLoaded() {
  return semanticUvReady;
}

/**
 * Instantiates `foil_wasm.wasm` from the given bytes (or a compiled module) without blocking the thread and registers it
 * for `unwrapUv(..., { method: 'semantic' })`. Calls made while a load is running share it.
 */
export function loadSemanticUv({ wasmBinary } = {}) {
  if (semanticUvReady) return Promise.resolve();
  if (!wasmBinary) {
    return Promise.reject(new TypeError('loadSemanticUv needs { wasmBinary }: the bytes of assets/wasm/foil_wasm.wasm (a Uint8Array, ArrayBuffer or WebAssembly.Module).'));
  }
  semanticUvLoading ??= createSemanticUvKernel(wasmBinary).then(kernel => {
    setSemanticUvAccelerator((mesh, seamMask, options = {}) => kernel.unwrapSemanticUv(mesh, seamMask, options));
    semanticUvReady = true;
  }).finally(() => {
    semanticUvLoading = null;
  });
  return semanticUvLoading;
}
