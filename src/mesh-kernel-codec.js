// Pure binary wire codec (CMSH0001) shared by the Rust native executable and WASM mesh kernel.
import { createMeshData } from './mesh-data.js';

export const MESH_KERNEL_MAGIC = 'CMSH0001';
export const MESH_KERNEL_HEADER_BYTES = 20;

export const MESH_KERNEL_OPS = Object.freeze({
  BUILD_BVH: 1,
  SUBDIVIDE: 2,
  RECALC_NORMALS: 3,
  MERGE_BY_DISTANCE: 4,
  BMESH_VALIDATE: 5,
  BEVEL: 6,
  DECIMATE: 7,
  REMESH: 8,
  UV_UNWRAP: 9,
  UV_PACK: 10,
  SCULPT: 11,
  LAPLACIAN_DEFORM: 12,
  MESH_DEFORM: 13,
});

const DOMAIN_ORDER = Object.freeze(['point', 'edge', 'face', 'corner']);
const DOMAIN_TO_ID = new Map(DOMAIN_ORDER.map((domain, index) => [domain, index]));
const KIND_SPECS = Object.freeze([
  { id: 0, ctor: Float32Array, elementBytes: 4 },
  { id: 1, ctor: Uint8Array, elementBytes: 1 },
  { id: 2, ctor: Uint16Array, elementBytes: 2 },
  { id: 3, ctor: Uint32Array, elementBytes: 4 },
  { id: 4, ctor: Int32Array, elementBytes: 4 },
]);
const CTOR_TO_KIND = new Map(KIND_SPECS.map(spec => [spec.ctor, spec]));

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

class BinaryWriter {
  constructor(initialCapacity = 1024) {
    this.buffer = new Uint8Array(Math.max(256, initialCapacity));
    this.view = new DataView(this.buffer.buffer);
    this.length = 0;
  }

  ensureCapacity(extraBytes) {
    const required = this.length + extraBytes;
    if (required <= this.buffer.length) return;
    let nextLength = this.buffer.length * 2;
    while (nextLength < required) nextLength *= 2;
    const grown = new Uint8Array(nextLength);
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
    this.view = new DataView(this.buffer.buffer);
  }

  writeBytes(bytes) {
    this.ensureCapacity(bytes.byteLength);
    this.buffer.set(bytes, this.length);
    this.length += bytes.byteLength;
  }

  writeUint8(value) {
    this.ensureCapacity(1);
    this.buffer[this.length++] = value & 0xff;
  }

  writeUint32(value) {
    this.ensureCapacity(4);
    this.view.setUint32(this.length, value >>> 0, true);
    this.length += 4;
  }

  writeFloat32(value) {
    this.ensureCapacity(4);
    this.view.setFloat32(this.length, value, true);
    this.length += 4;
  }

  writeFloat64(value) {
    this.ensureCapacity(8);
    this.view.setFloat64(this.length, value, true);
    this.length += 8;
  }

  writeTypedArray(typedArray) {
    const viewBytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    this.writeBytes(viewBytes);
  }

  writeFloat64Values(values) {
    if (values instanceof Float64Array) {
      this.writeTypedArray(values);
      return;
    }
    this.ensureCapacity(values.length * 8);
    for (let index = 0; index < values.length; index++) {
      this.view.setFloat64(this.length + index * 8, values[index], true);
    }
    this.length += values.length * 8;
  }

  writeUint32Values(values) {
    if (values instanceof Uint32Array) {
      this.writeTypedArray(values);
      return;
    }
    this.ensureCapacity(values.length * 4);
    for (let index = 0; index < values.length; index++) {
      this.view.setUint32(this.length + index * 4, values[index] >>> 0, true);
    }
    this.length += values.length * 4;
  }

  finishFrame(opCode, flags = 0) {
    const payloadLength = this.length - MESH_KERNEL_HEADER_BYTES;
    const magicBytes = textEncoder.encode(MESH_KERNEL_MAGIC);
    this.buffer.set(magicBytes, 0);
    this.view.setUint32(8, opCode >>> 0, true);
    this.view.setUint32(12, flags >>> 0, true);
    this.view.setUint32(16, payloadLength >>> 0, true);
    return this.buffer.slice(0, this.length);
  }
}

function alignedCopy(bytes, byteOffset, byteLength, alignment) {
  if ((bytes.byteOffset + byteOffset) % alignment === 0) {
    return { backing: bytes.buffer, offset: bytes.byteOffset + byteOffset };
  }
  const copy = new Uint8Array(byteLength);
  copy.set(bytes.subarray(byteOffset, byteOffset + byteLength));
  return { backing: copy.buffer, offset: 0 };
}

class BinaryReader {
  constructor(bytes) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.offset = 0;
  }

  requireRemaining(byteCount) {
    if (this.offset + byteCount > this.bytes.byteLength) {
      throw new RangeError('Unexpected end of CMSH0001 response.');
    }
  }

  readUint8() {
    this.requireRemaining(1);
    return this.bytes[this.offset++];
  }

  readUint32() {
    this.requireRemaining(4);
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  readFloat64() {
    this.requireRemaining(8);
    const value = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return value;
  }

  readString() {
    const byteLength = this.readUint32();
    this.requireRemaining(byteLength);
    const slice = this.bytes.subarray(this.offset, this.offset + byteLength);
    this.offset += byteLength;
    return textDecoder.decode(slice);
  }

  readTypedArray(Ctor, count, elementBytes) {
    const byteLength = count * elementBytes;
    this.requireRemaining(byteLength);
    const { backing, offset } = alignedCopy(this.bytes, this.offset, byteLength, Math.min(8, elementBytes));
    const typed = new Ctor(backing, offset, count).slice();
    this.offset += byteLength;
    return typed;
  }
}

function writeAttributeColumns(writer, mesh) {
  const columns = [];
  for (const domain of DOMAIN_ORDER) {
    const domainId = DOMAIN_TO_ID.get(domain);
    const domainMap = mesh.attributes?.[domain] ?? {};
    for (const [name, attribute] of Object.entries(domainMap)) {
      const spec = CTOR_TO_KIND.get(attribute.data?.constructor);
      if (!spec) {
        throw new TypeError(`Unsupported attribute array type for ${domain}.${name}.`);
      }
      columns.push({ domainId, name, attribute, spec });
    }
  }
  writer.writeUint32(columns.length);
  return columns;
}

function writeMeshSection(writer, mesh) {
  const edgeCount = mesh.edgeVertices ? mesh.edgeVertices.length / 2 : 0;
  writer.writeUint32(mesh.vertexCount);
  writer.writeUint32(mesh.faceCount);
  writer.writeUint32(mesh.cornerCount);
  writer.writeUint32(edgeCount);
  const columns = writeAttributeColumns(writer, mesh);

  writer.writeTypedArray(mesh.positions);
  writer.writeTypedArray(mesh.faceOffsets);
  writer.writeTypedArray(mesh.cornerVertices);
  if (edgeCount > 0) {
    writer.writeTypedArray(mesh.edgeVertices);
    writer.writeTypedArray(mesh.cornerEdges);
  }

  for (const { domainId, name, attribute, spec } of columns) {
    const nameBytes = textEncoder.encode(name);
    const elementCount = attribute.size === 0 ? 0 : attribute.data.length / attribute.size;
    writer.writeUint8(domainId);
    writer.writeUint8(spec.id);
    writer.writeUint8(attribute.size);
    writer.writeUint8(0);
    writer.writeUint32(elementCount);
    writer.writeUint32(nameBytes.byteLength);
    writer.writeBytes(nameBytes);
    writer.writeTypedArray(attribute.data);
  }
}

function readMeshSection(reader) {
  const vertexCount = reader.readUint32();
  const faceCount = reader.readUint32();
  const cornerCount = reader.readUint32();
  const edgeCount = reader.readUint32();
  const attributeCount = reader.readUint32();

  const positions = reader.readTypedArray(Float32Array, vertexCount * 3, 4);
  const faceOffsets = reader.readTypedArray(Uint32Array, faceCount + 1, 4);
  const cornerVertices = reader.readTypedArray(Uint32Array, cornerCount, 4);
  const edgeVertices = edgeCount > 0 ? reader.readTypedArray(Uint32Array, edgeCount * 2, 4) : undefined;
  const cornerEdges = edgeCount > 0 ? reader.readTypedArray(Uint32Array, cornerCount, 4) : undefined;

  const attributes = { point: {}, edge: {}, face: {}, corner: {} };
  for (let index = 0; index < attributeCount; index++) {
    const domain = DOMAIN_ORDER[reader.readUint8()];
    const spec = KIND_SPECS[reader.readUint8()];
    const size = reader.readUint8();
    reader.readUint8();
    const elementCount = reader.readUint32();
    const name = reader.readString();
    const data = reader.readTypedArray(spec.ctor, elementCount * size, spec.elementBytes);
    attributes[domain][name] = { data, size };
  }

  return createMeshData({
    positions,
    faceOffsets,
    cornerVertices,
    edgeVertices,
    cornerEdges,
    attributes,
  });
}

function readResponseEnvelope(responseBytes) {
  const reader = new BinaryReader(responseBytes);
  if (reader.bytes.byteLength < 16) {
    throw new RangeError('CMSH0001 response header is truncated.');
  }
  const magic = textDecoder.decode(reader.bytes.subarray(0, 8));
  if (magic !== MESH_KERNEL_MAGIC) {
    throw new TypeError(`Unexpected CMSH0001 magic header: ${magic}.`);
  }
  reader.offset = 8;
  const status = reader.readUint32();
  const payloadLength = reader.readUint32();
  reader.requireRemaining(payloadLength);
  if (status !== 0) {
    const message = textDecoder.decode(reader.bytes.subarray(reader.offset, reader.offset + payloadLength));
    throw new RangeError(message || 'CMSH0001 kernel failed.');
  }
  return reader;
}

export function encodeBvhRequest(positions, indices, leafSize, maxDepth) {
  const estimatedBytes = 64 + positions.length * 8 + indices.length * 4;
  const writer = new BinaryWriter(estimatedBytes);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeUint32(positions.length);
  writer.writeUint32(indices.length);
  writer.writeUint32(leafSize);
  writer.writeUint32(maxDepth);
  writer.writeFloat64Values(positions);
  writer.writeUint32Values(indices);
  return writer.finishFrame(MESH_KERNEL_OPS.BUILD_BVH);
}

export function decodeBvhResponse(responseBytes, positions, indices) {
  const reader = readResponseEnvelope(responseBytes);
  const triangleCount = reader.readUint32();
  const nodeCount = reader.readUint32();
  const triangleOrder = reader.readTypedArray(Uint32Array, triangleCount, 4);
  const nodeBounds = reader.readTypedArray(Float64Array, nodeCount * 6, 8);
  const rightChild = reader.readTypedArray(Int32Array, nodeCount, 4);
  const rangeStart = reader.readTypedArray(Uint32Array, nodeCount, 4);
  const rangeCount = reader.readTypedArray(Uint32Array, nodeCount, 4);
  return { positions, indices, triangleOrder, nodeBounds, rightChild, rangeStart, rangeCount, nodeCount };
}

const UV_SMOOTH_BITS = Object.freeze({ linear: 0, keep_corners: 1, all: 2 });

export function encodeSubdivideRequest(mesh, levels, edgeSharpness = null, options = {}) {
  const sharpnessCount = edgeSharpness ? edgeSharpness.length : 0;
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 4);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeUint32(levels);
  writer.writeUint32(sharpnessCount);
  writeMeshSection(writer, mesh);
  if (sharpnessCount > 0) {
    writer.writeFloat64Values(edgeSharpness);
  }
  const uvSmoothBits = UV_SMOOTH_BITS[options.uvSmooth ?? 'linear'] ?? 0;
  const flags = (options.mode === 'simple' ? 1 : 0)
    | (options.boundarySmooth === 'all' ? 2 : 0)
    | (uvSmoothBits << 2);
  return writer.finishFrame(MESH_KERNEL_OPS.SUBDIVIDE, flags);
}

export function decodeMeshResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  return readMeshSection(reader);
}

export function encodeRecalcNormalsRequest(mesh, inside = false) {
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 3);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.RECALC_NORMALS, inside ? 1 : 0);
}

export function decodeRecalcNormalsResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const flippedCount = reader.readUint32();
  const mesh = readMeshSection(reader);
  return { mesh, flippedCount };
}

export function encodeMergeByDistanceRequest(mesh, distance) {
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 3);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeFloat32(distance);
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.MERGE_BY_DISTANCE);
}

export function decodeMergeByDistanceResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const removedVertices = reader.readUint32();
  const removedFaces = reader.readUint32();
  const mesh = readMeshSection(reader);
  return { mesh, removedVertices, removedFaces };
}

export function encodeValidateRequest(mesh) {
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 3);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.BMESH_VALIDATE);
}

export function decodeValidateResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const ok = reader.readUint32() !== 0;
  const vertexCount = reader.readUint32();
  const edgeCount = reader.readUint32();
  const faceCount = reader.readUint32();
  const cornerCount = reader.readUint32();
  const nonManifoldEdges = reader.readUint32();
  const boundaryEdges = reader.readUint32();
  const wireEdges = reader.readUint32();
  const looseVertices = reader.readUint32();
  const invertedWindingEdges = reader.readUint32();
  const mesh = readMeshSection(reader);
  return {
    ok,
    vertexCount,
    edgeCount,
    faceCount,
    cornerCount,
    nonManifoldEdges,
    boundaryEdges,
    wireEdges,
    looseVertices,
    invertedWindingEdges,
    mesh,
  };
}

const BEVEL_AFFECT_BYTES = Object.freeze({ edges: 0, vertices: 1 });
const BEVEL_OFFSET_BYTES = Object.freeze({ offset: 0, width: 1, depth: 2, percent: 3, absolute: 4 });
const BEVEL_VMESH_BYTES = Object.freeze({ grid_fill: 0, cutoff: 1 });
const BEVEL_MITER_BYTES = Object.freeze({ sharp: 0, patch: 1, arc: 2 });

function enumByte(map, value, label) {
  if (!Object.hasOwn(map, value)) {
    throw new TypeError(`Unknown bevel ${label}: ${value}.`);
  }
  return map[value];
}

export function encodeBevelRequest(mesh, selectionMask, options = {}) {
  const maskBytes = selectionMask instanceof Uint8Array ? selectionMask : Uint8Array.from(selectionMask);
  const nameBytes = textEncoder.encode(options.name ?? 'bevel');
  const writer = new BinaryWriter(256 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 3 + maskBytes.byteLength + nameBytes.byteLength);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  writer.writeUint32(maskBytes.byteLength);
  writer.writeBytes(maskBytes);
  writer.writeFloat64(options.width);
  writer.writeFloat64(options.profile ?? 0.5);
  writer.writeFloat64(options.spread ?? 0.1);
  writer.writeUint32(options.segments ?? 1);
  writer.writeUint8(enumByte(BEVEL_AFFECT_BYTES, options.affect ?? 'edges', 'affect'));
  writer.writeUint8(enumByte(BEVEL_OFFSET_BYTES, options.offsetType ?? 'offset', 'offsetType'));
  writer.writeUint8(enumByte(BEVEL_VMESH_BYTES, options.vmeshMethod ?? 'grid_fill', 'vmeshMethod'));
  writer.writeUint8(enumByte(BEVEL_MITER_BYTES, options.miterOuter ?? 'sharp', 'miterOuter'));
  const miterInner = options.miterInner ?? 'sharp';
  if (miterInner !== 'sharp' && miterInner !== 'arc') {
    throw new TypeError(`Unknown bevel miterInner: ${miterInner}.`);
  }
  writer.writeUint8(BEVEL_MITER_BYTES[miterInner]);
  const optionFlags = ((options.clampOverlap ?? true) ? 1 : 0)
    | ((options.loopSlide ?? true) ? 2 : 0)
    | (options.markSeam ? 4 : 0)
    | (options.markSharp ? 8 : 0)
    | (options.useWeights ? 16 : 0);
  writer.writeUint8(optionFlags);
  writer.writeUint32(nameBytes.byteLength);
  writer.writeBytes(nameBytes);
  return writer.finishFrame(MESH_KERNEL_OPS.BEVEL);
}

export function decodeBevelResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const mesh = readMeshSection(reader);
  const width = reader.readFloat64();
  const profile = reader.readFloat64();
  const resultFlags = reader.readUint8();
  const bevelEdges = reader.readUint32();
  const stripFaces = reader.readUint32();
  const cornerFaces = reader.readUint32();
  const filledCorners = reader.readUint32();
  return {
    mesh,
    width,
    profile,
    profileClamped: (resultFlags & 1) !== 0,
    clamped: (resultFlags & 2) !== 0,
    bevelEdges,
    stripFaces,
    cornerFaces,
    filledCorners,
  };
}

export function encodeDecimateRequest(mesh, ratio) {
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 2);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeFloat64(ratio);
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.DECIMATE);
}

export function decodeDecimateResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const before = reader.readUint32();
  const after = reader.readUint32();
  const reachedTarget = reader.readUint8() !== 0;
  const mesh = readMeshSection(reader);
  return { mesh, triangles: { before, after }, reachedTarget };
}

const REMESH_MODE_BYTES = Object.freeze({ voxel: 0, blocks: 1, smooth: 2, sharp: 3, soup: 4 });

export function encodeRemeshRequest(mesh, options = {}) {
  const mode = options.mode ?? 'voxel';
  if (!Object.hasOwn(REMESH_MODE_BYTES, mode)) {
    throw new TypeError(`Unknown remesh mode: ${mode}.`);
  }
  const hasVoxelSize = options.voxelSize !== undefined;
  const sizeOrResolution = hasVoxelSize ? options.voxelSize : options.resolution;
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 2);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeUint8(REMESH_MODE_BYTES[mode]);
  writer.writeUint8(hasVoxelSize ? 1 : 0);
  writer.writeFloat64(sizeOrResolution);
  writer.writeUint32(options.smoothIterations ?? 2);
  writer.writeFloat64(options.sharpness ?? 1);
  writer.writeFloat64(options.shellThickness ?? 0);
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.REMESH);
}

export function decodeRemeshResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const voxelSize = reader.readFloat64();
  const cells = reader.readUint32();
  const mesh = readMeshSection(reader);
  return { mesh, voxelSize, cells };
}

const UV_METHOD_BYTES = Object.freeze({ conformal: 0, angle_based: 1 });
const UV_PACK_SHAPE_BYTES = Object.freeze({ aabb: 0, convex: 1, concave: 2 });
const UV_ROTATION_BYTES = Object.freeze({ none: 0, axis_aligned: 1, cardinal: 2, any: 3 });

export function encodeUvUnwrapRequest(mesh, seamMask, options = {}) {
  const seamBytes = seamMask instanceof Uint8Array ? seamMask : Uint8Array.from(seamMask);
  const method = options.method ?? 'conformal';
  const shape = options.shape ?? 'aabb';
  const rotationMethod = options.rotationMethod ?? 'axis_aligned';
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 4 + seamBytes.byteLength);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeUint8(enumByte(UV_METHOD_BYTES, method, 'method'));
  writer.writeUint8(enumByte(UV_PACK_SHAPE_BYTES, shape, 'shape'));
  writer.writeUint8(enumByte(UV_ROTATION_BYTES, rotationMethod, 'rotationMethod'));
  writer.writeFloat64(options.margin ?? 0.01);
  writer.writeFloat64(options.maxDistortion ?? 0.25);
  writer.writeUint32(seamBytes.byteLength);
  writer.writeBytes(seamBytes);
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.UV_UNWRAP);
}

export function decodeUvUnwrapResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const islands = reader.readUint32();
  const seamEdges = reader.readUint32();
  const cutEdges = reader.readUint32();
  const chartEdges = reader.readUint32();
  const flatIslands = reader.readUint32();
  const flipped = reader.readUint32();
  const areaDistortion = reader.readFloat64();
  const utilization = reader.readFloat64();
  const mesh = readMeshSection(reader);
  return {
    mesh,
    islands,
    seamEdges,
    cutEdges,
    chartEdges,
    flatIslands,
    flipped,
    areaDistortion,
    utilization,
  };
}

export function encodeUvPackRequest(mesh, options = {}) {
  const shape = options.shape ?? 'aabb';
  const rotationMethod = options.rotationMethod ?? (options.rotate === false ? 'none' : 'axis_aligned');
  const writer = new BinaryWriter(128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 4);
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writer.writeUint8(enumByte(UV_PACK_SHAPE_BYTES, shape, 'shape'));
  writer.writeUint8(enumByte(UV_ROTATION_BYTES, rotationMethod, 'rotationMethod'));
  writer.writeFloat64(options.margin ?? 0.01);
  writeMeshSection(writer, mesh);
  return writer.finishFrame(MESH_KERNEL_OPS.UV_PACK);
}

export function decodeUvPackResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const islands = reader.readUint32();
  const utilization = reader.readFloat64();
  const mesh = readMeshSection(reader);
  return { mesh, islands, utilization };
}

const SCULPT_BRUSH_BYTES = Object.freeze({
  inflate: 0,
  displace: 1,
  smooth: 2,
  draw: 3,
  clay: 4,
  grab: 5,
  pinch: 6,
  crease: 7,
  flatten: 8,
  scrape: 9,
  mask: 10,
  smooth_mask: 11,
});
const SCULPT_FALLOFF_BYTES = Object.freeze({
  smooth: 0,
  sphere: 1,
  sharp: 2,
  linear: 3,
  constant: 4,
});

export function encodeSculptRequest(mesh, strokes, { selectionMask = null, symmetry = [] } = {}) {
  const hasSelection = selectionMask !== null && selectionMask !== undefined;
  const selectionBytes = hasSelection
    ? (selectionMask instanceof Uint8Array ? selectionMask : Uint8Array.from(selectionMask))
    : null;
  if (selectionBytes && selectionBytes.byteLength !== mesh.vertexCount) {
    throw new RangeError('Sculpt selectionMask length must match mesh.vertexCount.');
  }
  const writer = new BinaryWriter(
    128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 2
    + strokes.length * 66 + (selectionBytes ? selectionBytes.byteLength : 0),
  );
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  let symmetryFlags = 0;
  for (const axis of symmetry) {
    if (axis === 'x') symmetryFlags |= 1;
    else if (axis === 'y') symmetryFlags |= 2;
    else if (axis === 'z') symmetryFlags |= 4;
  }
  writer.writeUint8(symmetryFlags);
  writer.writeUint8(selectionBytes ? 1 : 0);
  if (selectionBytes) {
    writer.writeBytes(selectionBytes);
  }
  writer.writeUint32(strokes.length);
  for (const stroke of strokes) {
    writer.writeUint8(enumByte(SCULPT_BRUSH_BYTES, stroke.type, 'type'));
    writer.writeUint8(enumByte(SCULPT_FALLOFF_BYTES, stroke.falloff ?? 'smooth', 'falloff'));
    writer.writeFloat64(stroke.center[0]);
    writer.writeFloat64(stroke.center[1]);
    writer.writeFloat64(stroke.center[2]);
    writer.writeFloat64(stroke.radius);
    writer.writeFloat64(stroke.strength);
    const vectorParam = stroke.type === 'displace' ? stroke.direction : (stroke.type === 'grab' ? stroke.delta : [0, 0, 0]);
    writer.writeFloat64(vectorParam[0]);
    writer.writeFloat64(vectorParam[1]);
    writer.writeFloat64(vectorParam[2]);
    writer.writeFloat64(stroke.type === 'crease' ? (stroke.pinch ?? 0.5) : 0);
  }
  return writer.finishFrame(MESH_KERNEL_OPS.SCULPT);
}

export function decodeSculptResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const movedVertices = reader.readUint32();
  const hasMask = reader.readUint8() !== 0;
  const vertexCount = reader.readUint32();
  const positions = reader.readTypedArray(Float32Array, vertexCount * 3, 4);
  const mask = hasMask ? reader.readTypedArray(Float32Array, vertexCount, 4) : null;
  return { movedVertices, positions, mask };
}

export function encodeLaplacianDeformRequest(mesh, { iterations = 5, anchorWeight = 100, anchorFlags, anchorTargets }) {
  if (!(anchorFlags instanceof Uint8Array) || anchorFlags.length !== mesh.vertexCount) {
    throw new RangeError('laplacian_deform anchorFlags length must match mesh.vertexCount.');
  }
  if (!(anchorTargets instanceof Float32Array) || anchorTargets.length !== mesh.vertexCount * 3) {
    throw new RangeError('laplacian_deform anchorTargets length must match mesh.vertexCount * 3.');
  }
  const writer = new BinaryWriter(
    128 + mesh.positions.byteLength + mesh.cornerVertices.byteLength * 2
    + anchorFlags.byteLength + anchorTargets.byteLength,
  );
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  writer.writeUint32(iterations);
  writer.writeFloat64(anchorWeight);
  writer.writeBytes(anchorFlags);
  writer.writeTypedArray(anchorTargets);
  return writer.finishFrame(MESH_KERNEL_OPS.LAPLACIAN_DEFORM);
}

export function decodeLaplacianDeformResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const anchorCount = reader.readUint32();
  const vertexCount = reader.readUint32();
  const positions = reader.readTypedArray(Float32Array, vertexCount * 3, 4);
  return { anchorCount, positions };
}

export function encodeMeshDeformRequest(mesh, { dynamic = false, restCagePositions, deformedCagePositions, cageTriIndices }) {
  const cageVertexCount = restCagePositions.length / 3;
  const writer = new BinaryWriter(
    128 + mesh.positions.byteLength + restCagePositions.byteLength * 2 + cageTriIndices.byteLength,
  );
  writer.length = MESH_KERNEL_HEADER_BYTES;
  writeMeshSection(writer, mesh);
  writer.writeUint8(dynamic ? 1 : 0);
  writer.writeUint32(cageVertexCount);
  writer.writeUint32(cageTriIndices.length);
  writer.writeTypedArray(restCagePositions instanceof Float32Array ? restCagePositions : Float32Array.from(restCagePositions));
  writer.writeTypedArray(deformedCagePositions instanceof Float32Array ? deformedCagePositions : Float32Array.from(deformedCagePositions));
  writer.writeUint32Values(cageTriIndices);
  return writer.finishFrame(MESH_KERNEL_OPS.MESH_DEFORM);
}

export function decodeMeshDeformResponse(responseBytes) {
  const reader = readResponseEnvelope(responseBytes);
  const boundCount = reader.readUint32();
  const vertexCount = reader.readUint32();
  const positions = reader.readTypedArray(Float32Array, vertexCount * 3, 4);
  return { boundCount, positions };
}
