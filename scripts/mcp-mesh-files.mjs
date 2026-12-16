// Pure-Node mesh file inspection, 3D print check, and format conversion for MCP tools.
// Reads strictly from the configured --assets folder; never fetches remote URLs or follows symlinks.
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { decompressDracoGlb, usesDraco } from './agent-draco.mjs';
import { sameFile } from './file-identity.mjs';
import { AGENT_ASSET_LIMITS, assetBytesLimitMessage } from '../src/agent-asset-limits.js';
import { export3mf } from '../src/export-3mf.js';
import { EXPORT_UNITS, EXPORT_UP_AXES, MESH_EXPORT_FORMATS } from '../src/export-format-options.js';
import { MAX_MESH_EXPORT_TRIANGLES } from '../src/export-mesh.js';
import { exportGlb } from '../src/export.js';
import { attributeFloats } from '../src/gltf-accessors.js';
import { decodeGltf } from '../src/gltf-decode.js';
import { validateDocumentReferences } from '../src/gltf-references.js';
import { parseObj, parsePly, parseStl } from '../src/import-mesh.js';
import { meshFromGeometry } from '../src/mesh-convert.js';
import { lintMeshWithValues } from '../src/mesh-lint-values.js';
import { checkPrintability } from '../src/mesh-print-check.js';
import { findUvOverlaps } from '../src/mesh-uv-overlap.js';

export const MESH_FILE_EXTENSIONS = Object.freeze(['obj', 'stl', 'ply', 'glb', 'gltf']);
export const MESH_CONVERT_TARGETS = Object.freeze(['obj', 'stl', 'ply', '3mf', 'glb']);

const UNIT_METERS = Object.freeze({ m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 });
const GLB_HEADER_BYTES = 12;
const GLB_CHUNK_HEADER_BYTES = 8;
const GLB_MAGIC = 0x46546c67;
const GLB_JSON_CHUNK = 0x4e4f534a;
const GLB_BIN_CHUNK = 0x004e4942;
const TRIANGLE_LIST_MODE = 4;
const TRIANGLE_STRIP_MODE = 5;
const TRIANGLE_FAN_MODE = 6;
const MAXIMUM_ASSET_PATH_LENGTH = 256;
const DEFAULT_GLB_MIME = 'model/gltf-binary';
const SUMMED_VALUES = Object.freeze([
  'vertices', 'edges', 'faces', 'triangles', 'quads', 'ngons', 'parts', 'looseVertices',
  'boundaryEdges', 'nonManifoldEdges', 'nonManifoldVertices', 'degenerateFaces',
  'duplicateVertices', 'inconsistentEdges', 'invertedParts', 'surfaceArea',
]);

/** Validates a caller-provided relative path inside --assets; refuses URLs, absolute paths, drive letters and traversal. */
export function checkedAssetMeshPath(file) {
  if (typeof file !== 'string' || file.length === 0 || file.length > MAXIMUM_ASSET_PATH_LENGTH) {
    throw new TypeError(`file must be a non-empty relative path of at most ${MAXIMUM_ASSET_PATH_LENGTH} characters inside --assets, such as "part.stl".`);
  }
  const normalized = file.replace(/^(\.\/)+/, '');
  const segments = normalized.split('/');
  const outside = /^[a-z][a-z0-9+.-]*:/i.test(file)
    || file.startsWith('/')
    || file.includes('\\')
    || file.includes('\0')
    || segments.some(segment => segment === '..' || segment === '' || segment === '.');
  if (outside) {
    throw new RangeError(`file ${JSON.stringify(file)} is outside the --assets folder. Pass a relative path such as "part.stl" or "models/chair.obj"; absolute paths, "..", backslashes, drive letters and URLs are refused.`);
  }
  return segments.join('/');
}

/** Reads a regular mesh file strictly inside `assetRoot`, rejecting symlinks, directory escapes and oversized files. */
export async function readAssetMeshFile(assetRoot, file, { maxBytes = AGENT_ASSET_LIMITS.maxBytes } = {}) {
  if (!assetRoot) {
    throw new Error('Configure --assets with an absolute directory before reading mesh files.');
  }
  const normalized = checkedAssetMeshPath(file);
  const realRoot = await realpath(assetRoot);
  const candidate = join(assetRoot, normalized);
  let original;
  try {
    original = await lstat(candidate);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`${normalized}: no such file in the --assets folder. Check scene_asset_catalog or pass a file path relative to --assets.`);
    }
    throw error;
  }
  if (!original.isFile() || original.isSymbolicLink()) {
    throw new RangeError(`${normalized}: mesh files in --assets must be regular files, without symbolic links.`);
  }
  const resolved = await realpath(candidate);
  const offset = relative(realRoot, resolved);
  if (offset.startsWith(`..${sep}`) || offset === '..' || isAbsolute(offset) || offset.split(sep).join('/') !== normalized) {
    throw new RangeError(`${normalized}: resolves outside the configured --assets folder (symbolic links and path traversal are refused).`);
  }
  const handle = await open(resolved, 'r');
  try {
    const current = await handle.stat();
    if (!current.isFile() || !sameFile(original, current)) {
      throw new Error(`${normalized}: file changed during opening. Retry once the file is stable.`);
    }
    if (current.size > maxBytes) {
      throw new RangeError(`${normalized}: ${assetBytesLimitMessage(current.size)}`);
    }
    const bytes = Buffer.alloc(current.size);
    let position = 0;
    while (position < bytes.length) {
      const readResult = await handle.read(bytes, position, bytes.length - position, position);
      if (readResult.bytesRead === 0) {
        throw new Error(`${normalized}: file was truncated during reading. Retry once the file is stable.`);
      }
      position += readResult.bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== current.size || after.mtimeMs !== current.mtimeMs || after.ctimeMs !== current.ctimeMs) {
      throw new Error(`${normalized}: file changed during reading. Retry once the file is stable.`);
    }
    const extension = extname(normalized).slice(1).toLowerCase();
    return { file: normalized, bytes, extension };
  } finally {
    await handle.close();
  }
}

function checkChoice(name, value, allowed) {
  if (!allowed.includes(value)) {
    throw new RangeError(`${name} is ${JSON.stringify(value)}; use ${allowed.join(', ')}.`);
  }
  return value;
}

function parseDataUri(uri, name) {
  const match = /^data:[^,]*?(;base64)?,(.*)$/i.exec(uri);
  if (!match) {
    throw new Error(`${name}: malformed data URI in glTF buffer. Re-export as a self-contained GLB.`);
  }
  return match[1] ? Buffer.from(match[2], 'base64') : Buffer.from(decodeURIComponent(match[2]), 'utf8');
}

function parseGltfContainer(bytes, name) {
  const isBinary = bytes.length >= 4 && bytes.readUInt32LE(0) === GLB_MAGIC;
  if (!isBinary) {
    let document;
    try {
      document = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error(`${name}: not a readable glTF or GLB file; export it again or check its extension.`);
    }
    return { document, glbBinary: null, isBinary: false };
  }
  if (bytes.length < 20 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) {
    throw new Error(`${name}: not a complete glTF 2.0 binary file.`);
  }
  const jsonLength = bytes.readUInt32LE(GLB_HEADER_BYTES);
  const jsonStart = GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES;
  if (bytes.readUInt32LE(16) !== GLB_JSON_CHUNK || jsonStart + jsonLength > bytes.length) {
    throw new Error(`${name}: GLB must start with a bounded JSON chunk.`);
  }
  let document;
  try {
    document = JSON.parse(bytes.subarray(jsonStart, jsonStart + jsonLength).toString('utf8'));
  } catch {
    throw new Error(`${name}: not a readable glTF or GLB file; export it again or check its extension.`);
  }
  let glbBinary = null;
  const binHeader = jsonStart + jsonLength;
  if (binHeader + GLB_CHUNK_HEADER_BYTES <= bytes.length) {
    const binLength = bytes.readUInt32LE(binHeader);
    const binType = bytes.readUInt32LE(binHeader + 4);
    const binStart = binHeader + GLB_CHUNK_HEADER_BYTES;
    if (binType === GLB_BIN_CHUNK && binStart + binLength <= bytes.length) {
      glbBinary = new Uint8Array(bytes.buffer, bytes.byteOffset + binStart, binLength);
    }
  }
  return { document, glbBinary, isBinary: true };
}

function collectEmbeddedResources(document, name) {
  const resourceBytes = new Map();
  for (const entry of [...(document.buffers ?? []), ...(document.images ?? [])]) {
    if (typeof entry?.uri !== 'string') continue;
    if (!entry.uri.startsWith('data:')) {
      throw new RangeError(`${name}: points at outside file ${JSON.stringify(entry.uri)}; embed all buffers and images (export a self-contained GLB) so the file is read alone.`);
    }
  }
  for (const buffer of document.buffers ?? []) {
    if (typeof buffer?.uri === 'string') {
      resourceBytes.set(buffer.uri, parseDataUri(buffer.uri, name));
    }
  }
  return resourceBytes;
}

function triangleIndicesOf(rawIndices, vertexCount, mode) {
  const source = rawIndices ? Array.from(rawIndices) : Array.from({ length: vertexCount }, (_, index) => index);
  if (mode === TRIANGLE_LIST_MODE) {
    const count = Math.floor(source.length / 3) * 3;
    return Uint32Array.from(source.slice(0, count));
  }
  if (mode === TRIANGLE_STRIP_MODE) {
    const triangles = [];
    for (let index = 0; index + 2 < source.length; index += 1) {
      if (index % 2 === 0) triangles.push(source[index], source[index + 1], source[index + 2]);
      else triangles.push(source[index + 1], source[index], source[index + 2]);
    }
    return Uint32Array.from(triangles);
  }
  if (mode === TRIANGLE_FAN_MODE) {
    const triangles = [];
    for (let index = 1; index + 1 < source.length; index += 1) {
      triangles.push(source[0], source[index], source[index + 1]);
    }
    return Uint32Array.from(triangles);
  }
  return new Uint32Array(0);
}

function computeUnitNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let offset = 0; offset < indices.length; offset += 3) {
    const first = indices[offset] * 3;
    const second = indices[offset + 1] * 3;
    const third = indices[offset + 2] * 3;
    const abx = positions[second] - positions[first];
    const aby = positions[second + 1] - positions[first + 1];
    const abz = positions[second + 2] - positions[first + 2];
    const acx = positions[third] - positions[first];
    const acy = positions[third + 1] - positions[first + 1];
    const acz = positions[third + 2] - positions[first + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const vertex of [first, second, third]) {
      normals[vertex] += nx;
      normals[vertex + 1] += ny;
      normals[vertex + 2] += nz;
    }
  }
  for (let offset = 0; offset < normals.length; offset += 3) {
    const length = Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]);
    if (length > 1e-12) {
      normals[offset] /= length;
      normals[offset + 1] /= length;
      normals[offset + 2] /= length;
    } else {
      normals[offset + 1] = 1;
    }
  }
  return normals;
}

function normalizedNormals(attribute, positions, indices) {
  if (!attribute) return computeUnitNormals(positions, indices);
  const values = attributeFloats(attribute);
  for (let offset = 0; offset < values.length; offset += 3) {
    const length = Math.hypot(values[offset], values[offset + 1], values[offset + 2]);
    if (length > 1e-12) {
      values[offset] /= length;
      values[offset + 1] /= length;
      values[offset + 2] /= length;
    } else {
      values[offset] = 0;
      values[offset + 1] = 1;
      values[offset + 2] = 0;
    }
  }
  return values;
}

async function parseGltfMeshParts(bytes, name) {
  let workingBytes = bytes;
  let container = parseGltfContainer(workingBytes, name);
  if (usesDraco(container.document)) {
    if (!container.isBinary) {
      throw new Error(`${name}: Draco-compressed .gltf JSON is not supported; re-export as a .glb or without Draco compression.`);
    }
    const decoded = await decompressDracoGlb(workingBytes, { filename: name });
    workingBytes = decoded.bytes;
    container = parseGltfContainer(workingBytes, name);
  }
  const { document, glbBinary } = container;
  if (document.asset?.version !== '2.0') {
    throw new Error(`${name}: asset must declare glTF version 2.0.`);
  }
  const resourceBytes = collectEmbeddedResources(document, name);
  validateDocumentReferences(document, {
    maxVertices: AGENT_ASSET_LIMITS.maxVertices,
    maxParts: AGENT_ASSET_LIMITS.maxParts,
    maxJoints: AGENT_ASSET_LIMITS.maxJoints,
    maxInstances: 4096,
  });
  const decoded = await decodeGltf({
    document,
    glbBinary,
    resourceBytes,
    decoders: {},
    limits: {
      maxVertices: AGENT_ASSET_LIMITS.maxVertices,
      maxParts: AGENT_ASSET_LIMITS.maxParts,
      maxJoints: AGENT_ASSET_LIMITS.maxJoints,
      maxInstances: 4096,
    },
    decodeTextures: false,
  });
  try {
    const meshes = [];
    decoded.scene.traverse(node => {
      if (node.isMesh) meshes.push(node);
    });
    const parts = [];
    for (const node of meshes) {
      await node.geometry.load();
      const positionAttribute = node.geometry.attributes?.position;
      if (!positionAttribute) continue;
      const positions = attributeFloats(positionAttribute);
      const meshIndex = node.association?.meshes;
      const primitiveIndex = node.association?.primitives;
      const primitive = document.meshes?.[meshIndex]?.primitives?.[primitiveIndex];
      const mode = primitive?.mode ?? TRIANGLE_LIST_MODE;
      const indices = triangleIndicesOf(node.geometry.index?.array ?? null, positionAttribute.count, mode);
      if (indices.length === 0) continue;
      const normals = normalizedNormals(node.geometry.attributes?.normal, positions, indices);
      const uvs = node.geometry.attributes?.uv ? attributeFloats(node.geometry.attributes.uv) : undefined;
      const material = {
        color: node.material?.color ?? [0.8, 0.8, 0.8],
        roughness: node.material?.roughness ?? 0.6,
        metallic: node.material?.metalness ?? 0,
      };
      parts.push({
        name: node.name || `object ${parts.length + 1}`,
        geometry: uvs ? { positions, normals, uvs, indices } : { positions, normals, indices },
        matrix: Float32Array.from(node.matrixWorld.elements),
        material,
      });
    }
    if (parts.length === 0) {
      throw new Error(`${name}: contains no triangle geometry.`);
    }
    return parts;
  } finally {
    decoded.release();
  }
}

function checkPlainMeshMagic(extension, bytes, name) {
  if (bytes.subarray(0, 4).toString('latin1') === 'glTF') {
    throw new Error(`${name}: the content is a GLB file; rename it to end in .glb.`);
  }
  const startsLikePly = bytes.subarray(0, 3).toString('latin1') === 'ply';
  if (extension !== 'ply' && startsLikePly) {
    throw new Error(`${name}: the content is a PLY file; rename it to end in .ply.`);
  }
  if (extension === 'ply' && !startsLikePly) {
    throw new Error(`${name}: a PLY file starts with the line "ply"; this one does not. Check the file or its extension.`);
  }
}

function parsePlainMeshParts(extension, bytes, { unit = 'm', up = 'y', name }) {
  checkPlainMeshMagic(extension, bytes, name);
  const parsers = { obj: parseObj, stl: parseStl, ply: parsePly };
  return parsers[extension](bytes, { unit, up, name: basename(name, extname(name)) || 'mesh' });
}

function transformedPoint(positions, offset, matrix) {
  const x = positions[offset];
  const y = positions[offset + 1];
  const z = positions[offset + 2];
  if (!matrix) return [x, y, z];
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function mergeParts(parts) {
  const totalPositions = parts.reduce((sum, part) => sum + part.geometry.positions.length, 0);
  const totalIndices = parts.reduce((sum, part) => sum + part.geometry.indices.length, 0);
  const allHaveUvs = parts.every(part => part.geometry.uvs instanceof Float32Array && part.geometry.uvs.length === (part.geometry.positions.length / 3) * 2);
  const positions = new Float32Array(totalPositions);
  const indices = new Uint32Array(totalIndices);
  const uvs = allHaveUvs ? new Float32Array((totalPositions / 3) * 2) : undefined;
  let positionOffset = 0;
  let indexOffset = 0;
  let uvOffset = 0;
  for (const { geometry, matrix } of parts) {
    const vertexBase = positionOffset / 3;
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      positions.set(transformedPoint(geometry.positions, offset, matrix), positionOffset);
      positionOffset += 3;
    }
    if (uvs) {
      uvs.set(geometry.uvs, uvOffset);
      uvOffset += geometry.uvs.length;
    }
    for (const index of geometry.indices) {
      indices[indexOffset] = index + vertexBase;
      indexOffset += 1;
    }
  }
  return uvs ? { positions, indices, uvs } : { positions, indices };
}

function sizeOfUnion(objects) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { bounds } of objects) {
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], bounds.min[axis]);
      high[axis] = Math.max(high[axis], bounds.max[axis]);
    }
  }
  return high.map((value, axis) => Number((value - low[axis]).toPrecision(6)));
}

function totalValues(objects) {
  if (objects.length === 1) return objects[0].values;
  const totals = {};
  for (const key of SUMMED_VALUES) {
    totals[key] = Number(objects.reduce((sum, object) => sum + object.values[key], 0).toPrecision(6));
  }
  const volumes = objects.map(object => object.values.volume);
  const volume = volumes.includes(null) ? null : Number(volumes.reduce((sum, value) => sum + value, 0).toPrecision(6));
  return { ...totals, size: sizeOfUnion(objects), volume };
}

function totalProblems(objects) {
  const byKind = new Map();
  for (const object of objects) {
    for (const problem of object.problems) {
      const known = byKind.get(problem.kind);
      byKind.set(problem.kind, known ? { ...known, count: known.count + problem.count } : { ...problem });
    }
  }
  return [...byKind.values()];
}

function inspectParts(parts) {
  const objects = parts.map((part, index) => {
    const { positions, indices } = mergeParts([part]);
    const report = lintMeshWithValues(meshFromGeometry({ positions, indices }), { topology: false });
    const problems = report.problems.map(({ kind, severity, count, fix }) => ({ kind, severity, count, fix }));
    const errors = problems.filter(problem => problem.severity === 'error').length;
    return {
      name: part.name || `object ${index + 1}`,
      ok: report.ok,
      errors,
      warnings: report.warnings,
      values: report.values,
      problems,
      bounds: report.bounds,
    };
  });
  const problems = totalProblems(objects);
  const errors = problems.filter(problem => problem.severity === 'error').length;
  const warnings = problems.length - errors;
  const cleaned = objects.map(({ bounds: _bounds, ...object }) => object);
  return { ok: errors === 0, errors, warnings, values: totalValues(objects), problems, objects: cleaned };
}

function meshStatistics(parts, unit, up) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const { geometry, matrix } of parts) {
    triangles += geometry.indices.length / 3;
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      const point = transformedPoint(geometry.positions, offset, matrix);
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis], point[axis]);
        high[axis] = Math.max(high[axis], point[axis]);
      }
    }
  }
  const extents = high.map((value, axis) => value - low[axis]);
  const ordered = up === 'z' ? [extents[0], extents[2], extents[1]] : extents;
  const scale = UNIT_METERS[unit];
  return { triangles, size: ordered.map(value => Number((value / scale).toPrecision(6))) };
}

function validateInputExtension(extension, file) {
  if (extension === '3mf') {
    throw new RangeError(`${file}: 3MF input is not supported yet; pass an OBJ, STL, PLY, GLB or glTF file.`);
  }
  if (!MESH_FILE_EXTENSIONS.includes(extension)) {
    throw new RangeError(`${file}: "${extension ? `.${extension}` : 'no extension'}" is not a mesh format; pass an OBJ, STL, PLY, GLB or glTF file.`);
  }
}

/** Inspects a mesh file in --assets for soundness, optional 3D print readiness, and optional UV overlaps. */
export async function inspectAssetMeshFile({ assetRoot, file, unit, up, print, uvOverlap, maxBytes = AGENT_ASSET_LIMITS.maxBytes }) {
  if (unit !== undefined) checkChoice('unit', unit, EXPORT_UNITS);
  if (up !== undefined) checkChoice('up', up, EXPORT_UP_AXES);
  const wantUvOverlap = uvOverlap !== undefined && uvOverlap !== false;
  if (wantUvOverlap && uvOverlap !== true && (uvOverlap === null || typeof uvOverlap !== 'object' || Array.isArray(uvOverlap))) {
    throw new TypeError(`uvOverlap was ${String(uvOverlap)}; pass true or an options object such as { limit: 200, tolerance: 1e-5, udim: false }.`);
  }
  const loaded = await readAssetMeshFile(assetRoot, file, { maxBytes });
  validateInputExtension(loaded.extension, loaded.file);
  const isGltf = loaded.extension === 'glb' || loaded.extension === 'gltf';
  if (isGltf && (unit !== undefined || up !== undefined)) {
    throw new RangeError('unit and up do not apply to GLB or glTF files: glTF is always in metres with Y up. Omit unit and up.');
  }
  const lintParts = isGltf
    ? await parseGltfMeshParts(loaded.bytes, loaded.file)
    : parsePlainMeshParts(loaded.extension, loaded.bytes, {
      unit: print !== undefined ? 'm' : (unit ?? 'm'),
      up: print !== undefined ? 'y' : (up ?? 'y'),
      name: loaded.file,
    });
  const summary = inspectParts(lintParts);
  const uvOverlapResult = wantUvOverlap
    ? findUvOverlaps(meshFromGeometry(mergeParts(lintParts), { quads: false }), uvOverlap === true ? {} : uvOverlap)
    : undefined;
  if (print === undefined) {
    return {
      file: loaded.file,
      ...summary,
      ...(uvOverlapResult === undefined ? {} : { uvOverlap: uvOverlapResult }),
    };
  }
  const printUnit = isGltf ? 'm' : (unit ?? 'mm');
  const fileUp = isGltf ? 'y' : (up ?? 'y');
  const printParts = isGltf
    ? lintParts
    : parsePlainMeshParts(loaded.extension, loaded.bytes, { unit: printUnit, up: fileUp, name: loaded.file });
  const printResult = checkPrintability(mergeParts(printParts), print);
  return {
    file: loaded.file,
    ...summary,
    ...(uvOverlapResult === undefined ? {} : { uvOverlap: uvOverlapResult }),
    print: { ...printResult, unit: printUnit, fileUp, parts: printParts.length },
  };
}

/** Converts a mesh file in --assets to OBJ, STL, PLY, 3MF or GLB bytes ready to be saved in --jobs/exports. */
export async function convertAssetMeshFile({
  assetRoot,
  file,
  format: targetFormat,
  unit,
  up,
  fromUnit,
  fromUp,
  maxBytes = AGENT_ASSET_LIMITS.maxBytes,
  maxOutputBytes = 32 * 1024 * 1024,
}) {
  const format = checkChoice('format', typeof targetFormat === 'string' ? targetFormat.toLowerCase() : targetFormat, MESH_CONVERT_TARGETS);
  if (unit !== undefined) checkChoice('unit', unit, EXPORT_UNITS);
  if (up !== undefined) checkChoice('up', up, EXPORT_UP_AXES);
  if (fromUnit !== undefined) checkChoice('fromUnit', fromUnit, EXPORT_UNITS);
  if (fromUp !== undefined) checkChoice('fromUp', fromUp, EXPORT_UP_AXES);
  if (format === '3mf' && (unit !== undefined || up !== undefined)) {
    throw new RangeError('unit and up do not apply to format 3mf: 3MF is always in millimetres with Z up. Omit unit and up, or convert to obj, stl or ply.');
  }
  if (format === 'glb' && (unit !== undefined || up !== undefined)) {
    throw new RangeError('unit and up do not apply to format glb: GLB is always in metres with Y up. Omit unit and up, or convert to obj, stl or ply.');
  }
  const loaded = await readAssetMeshFile(assetRoot, file, { maxBytes });
  validateInputExtension(loaded.extension, loaded.file);
  const isGltf = loaded.extension === 'glb' || loaded.extension === 'gltf';
  if (isGltf && (fromUnit !== undefined || fromUp !== undefined)) {
    throw new RangeError('fromUnit and fromUp do not apply to GLB or glTF input: glTF is always in metres with Y up. Omit fromUnit and fromUp.');
  }
  const parts = isGltf
    ? await parseGltfMeshParts(loaded.bytes, loaded.file)
    : parsePlainMeshParts(loaded.extension, loaded.bytes, {
      unit: fromUnit ?? 'm',
      up: fromUp ?? 'y',
      name: loaded.file,
    });
  const totalTriangles = parts.reduce((sum, part) => sum + part.geometry.indices.length / 3, 0);
  if (totalTriangles > MAX_MESH_EXPORT_TRIANGLES) {
    throw new RangeError(`${loaded.file}: has ${totalTriangles} triangles, above the ${MAX_MESH_EXPORT_TRIANGLES} limit. Simplify the mesh before converting.`);
  }
  const outputUnit = format === 'glb' ? 'm' : format === '3mf' ? 'mm' : (unit ?? 'm');
  const outputUp = format === 'glb' ? 'y' : format === '3mf' ? 'z' : (up ?? 'y');
  let outputBytes;
  let mimeType;
  if (format === 'glb') {
    outputBytes = Buffer.from(exportGlb(parts));
    mimeType = DEFAULT_GLB_MIME;
  } else if (format === '3mf') {
    outputBytes = Buffer.from(export3mf(parts));
    mimeType = MESH_EXPORT_FORMATS['3mf'].mimeType;
  } else {
    outputBytes = Buffer.from(MESH_EXPORT_FORMATS[format].write(parts, { unit: outputUnit, up: outputUp }));
    mimeType = MESH_EXPORT_FORMATS[format].mimeType;
  }
  if (outputBytes.byteLength > maxOutputBytes) {
    throw new RangeError(`The converted ${format.toUpperCase()} file is ${outputBytes.byteLength} bytes, above the ${maxOutputBytes} byte limit. Simplify the mesh first.`);
  }
  const { triangles, size } = meshStatistics(parts, outputUnit, outputUp);
  return {
    file: loaded.file,
    format,
    extension: format,
    mimeType,
    bytes: outputBytes,
    triangles,
    parts: parts.length,
    size,
    unit: outputUnit,
    up: outputUp,
  };
}
