// OBJ, STL and PLY mesh files in Studio, without any screen: telling them from the other files Studio imports by their bytes, reading
// one with a unit and an up axis through the library reader (src/import-mesh.js), and the size the file would have in the scene.
// The reader does the unit and axis conversion; nothing here repeats it.
import { exportGlb } from './export.js';
import { parseObj, parsePly, parseStl } from './import-mesh.js';
import { formatLengthInputValue } from './studio-units.js';

/** The units the import step offers, and the one the library reads when none is given. */
export const MESH_IMPORT_UNITS = Object.freeze(['mm', 'cm', 'm', 'ft', 'in']);
export const DEFAULT_MESH_IMPORT_UNIT = 'm';
export const MESH_IMPORT_UP_AXES = Object.freeze(['y', 'z']);
export const DEFAULT_MESH_IMPORT_UP = 'y';

const MESH_PARSERS = Object.freeze({ obj: parseObj, stl: parseStl, ply: parsePly });
const HEADER_SCAN_BYTES = 8192;
const PLY_HEADER_SCAN_BYTES = 65536;
const BINARY_STL_HEADER_BYTES = 84;
const BINARY_STL_TRIANGLE_BYTES = 50;
const OBJ_VERTEX_LINE = /^\s*v\s+[-+.\d]\S*\s+[-+.\d]\S*\s+[-+.\d]\S*/m;
const ASCII_STL_START = /^\s*solid\b[\s\S]*?\bfacet\s+normal\b/;

function textOf(bytes, length) {
  return new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, length)));
}

function isBinaryStl(bytes) {
  if (bytes.length <= BINARY_STL_HEADER_BYTES) return false;
  const declared = new DataView(bytes.buffer, bytes.byteOffset + 80, 4).getUint32(0, true);
  return declared > 0 && bytes.length === BINARY_STL_HEADER_BYTES + declared * BINARY_STL_TRIANGLE_BYTES;
}

/** True for a PLY whose header declares faces: that file is a surface. One without faces is a point cloud or a splat. */
export function plyHasFaces(bytes) {
  const header = textOf(bytes, PLY_HEADER_SCAN_BYTES);
  if (!/^ply\r?\n/.test(header)) return false;
  const headerEnd = header.search(/\bend_header\b/);
  const declaration = /^\s*element\s+face\s+(\d+)/m.exec(headerEnd < 0 ? header : header.slice(0, headerEnd));
  return declaration !== null && Number(declaration[1]) > 0;
}

/** 'obj', 'stl' or 'ply' when the bytes are a mesh file of that kind, otherwise null. The file name is never consulted. */
export function detectMeshFormat(bytes) {
  if (plyHasFaces(bytes)) return 'ply';
  if (isBinaryStl(bytes)) return 'stl';
  const head = textOf(bytes, HEADER_SCAN_BYTES);
  if (head.includes('\0')) return null;
  if (ASCII_STL_START.test(head)) return 'stl';
  if (OBJ_VERTEX_LINE.test(head)) return 'obj';
  return null;
}

/** The parts of a mesh file in meters with Y up, as the library reads it. Throws the library's error, which names the line and what to pass. */
export function readMeshFile(bytes, { format, unit = DEFAULT_MESH_IMPORT_UNIT, up = DEFAULT_MESH_IMPORT_UP, name = 'mesh' }) {
  return MESH_PARSERS[format](bytes, { unit, up, name });
}

/** The bytes of a GLB holding the mesh file, so it enters the scene the way any GLB does. */
export function meshFileToGlb(bytes, options) {
  return new Uint8Array(exportGlb(readMeshFile(bytes, options)));
}

/** The width, height and depth in meters of every part together, and the triangle count. */
export function measureMeshParts(parts) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const { geometry } of parts) {
    triangles += geometry.indices.length / 3;
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], geometry.positions[offset + axis]);
        high[axis] = Math.max(high[axis], geometry.positions[offset + axis]);
      }
    }
  }
  return { size: high.map((value, axis) => value - low[axis]), triangles };
}

/** The sentence under the unit choice: the size the mesh gets in the scene, in the scene's own unit, and its triangles. */
export function describeMeshImport({ size, triangles }, sceneUnit) {
  const dimensions = size.map(length => formatLengthInputValue(length, sceneUnit, 2)).join(' × ');
  return `${dimensions} ${sceneUnit} in the scene, ${triangles.toLocaleString('en-US')} triangles`;
}
