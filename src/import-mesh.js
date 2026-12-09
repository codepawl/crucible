// OBJ, STL and PLY mesh reading into the parts `exportGlb` takes: positions, unit normals and triangle indices, plus UVs (OBJ) and
// vertex colors (OBJ with `v x y z r g b`, PLY) when the file has them. Every parser takes the file bytes (OBJ also text) and
// `{ unit, up, name }`, the reverse of the `unit` and `up` options of `export-mesh`: a file in millimeters with Z up reads back as meters with Y up.
// Syntax errors are SyntaxErrors that name the line (or the element row of a binary file); a file past a limit, or a PLY without
// faces, is a RangeError, so a caller can skip it with the reason. Materials, textures and sibling files are never read.

import { requireOneOf } from './export-checks.js';

export const MAX_MESH_IMPORT_VERTICES = 1_000_000;
export const MAX_MESH_IMPORT_TRIANGLES = 1_000_000;
export const MAX_MESH_IMPORT_PARTS = 4096;
export const MAX_MESH_IMPORT_FACE_VERTICES = 65536;
const UNIT_METERS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const UP_AXES = ['y', 'z'];
const DEFAULT_MATERIAL = { color: [0.8, 0.8, 0.8], roughness: 0.6, metallic: 0 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function importTarget(options, format) {
  const { unit = 'm', up = 'y', name = 'mesh' } = options ?? {};
  requireOneOf(format, 'unit', unit, Object.keys(UNIT_METERS));
  requireOneOf(format, 'up', up, UP_AXES);
  if (typeof name !== 'string' || name.length === 0) throw new TypeError(`${format} import name must be a nonempty string.`);
  return { scale: UNIT_METERS[unit], zUp: up === 'z', name };
}

function toBytes(input, format) {
  if (typeof input === 'string') return new TextEncoder().encode(input);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError(`${format} import takes the file bytes as an ArrayBuffer, a Uint8Array, a Buffer or the file text.`);
}

function checkLimit(count, limit, format, noun, advice) {
  if (count > limit) throw new RangeError(`${format} file has more than ${limit} ${noun}. ${advice}`);
}

const SIMPLIFY_ADVICE = 'Decimate or split the mesh in a modeling program and read the smaller file.';

/** Area-weighted vertex normals from the triangles; a vertex no triangle reaches, or a degenerate one, points up. */
function smoothNormals(positions, indices) {
  const normals = new Float64Array(positions.length);
  for (let corner = 0; corner < indices.length; corner += 3) {
    const [first, second, third] = [indices[corner] * 3, indices[corner + 1] * 3, indices[corner + 2] * 3];
    const edgeA = [0, 1, 2].map(axis => positions[second + axis] - positions[first + axis]);
    const edgeB = [0, 1, 2].map(axis => positions[third + axis] - positions[first + axis]);
    const cross = [edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1], edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2], edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]];
    for (const vertex of [first, second, third]) {
      for (let axis = 0; axis < 3; axis++) normals[vertex + axis] += cross[axis];
    }
  }
  return normals;
}

function unitNormals(values) {
  const normals = new Float32Array(values.length);
  for (let offset = 0; offset < values.length; offset += 3) {
    const length = Math.hypot(values[offset], values[offset + 1], values[offset + 2]);
    const unit = length > 0 && Number.isFinite(length) ? [values[offset] / length, values[offset + 1] / length, values[offset + 2] / length] : [0, 1, 0];
    normals.set(unit, offset);
  }
  return normals;
}

// The reverse of the writers: file units to meters, then Z up to Y up (a quarter turn about X, so winding and normal direction hold).
function convertAxes(values, target, scale) {
  const converted = new Float64Array(values.length);
  for (let offset = 0; offset < values.length; offset += 3) {
    const [x, y, z] = [values[offset] * scale, values[offset + 1] * scale, values[offset + 2] * scale];
    converted.set(target.zUp ? [x, z, -y] : [x, y, z], offset);
  }
  return converted;
}

/** One part from file-space arrays. `normals`, `uvs` and `colors` are optional; without normals the part gets smooth ones. */
function buildPart(name, { positions, normals, uvs, colors, indices }, target, format) {
  for (const value of positions) {
    if (!Number.isFinite(Math.fround(value * target.scale))) throw new RangeError(`${format} file has a coordinate that is not finite or leaves the float32 range once scaled to meters. Pass the unit the file was written in.`);
  }
  const world = convertAxes(positions, target, target.scale);
  const triangleIndices = Uint32Array.from(indices);
  const finalNormals = normals ? unitNormals(convertAxes(normals, target, 1)) : unitNormals(smoothNormals(world, triangleIndices));
  const geometry = { positions: Float32Array.from(world), normals: finalNormals, indices: triangleIndices };
  if (uvs) geometry.uvs = Float32Array.from(uvs);
  if (colors) geometry.colors = Float32Array.from(colors, channel => (Number.isNaN(channel) ? 0 : Math.min(1, Math.max(0, channel))));
  return { name, geometry, matrix: [...IDENTITY], material: { ...DEFAULT_MATERIAL, color: [...DEFAULT_MATERIAL.color] } };
}

function number(token, format, line, what) {
  const value = Number(token);
  if (token === undefined || token === '' || !Number.isFinite(value)) {
    throw new SyntaxError(`${format} line ${line}: ${what} needs a finite number, found "${token ?? ''}".`);
  }
  return value;
}

/** Logical lines with their 1-based start line; a trailing backslash joins the next line. */
function* logicalLines(text) {
  const rows = text.split(/\r\n|\n|\r/);
  let pieces = [];
  let startLine = 1;
  for (let index = 0; index < rows.length; index++) {
    if (pieces.length === 0) startLine = index + 1;
    if (rows[index].endsWith('\\')) {
      pieces.push(rows[index].slice(0, -1), ' ');
      continue;
    }
    pieces.push(rows[index]);
    yield [startLine, pieces.length === 1 ? pieces[0] : pieces.join('')];
    pieces = [];
  }
  if (pieces.length > 0) yield [startLine, pieces.join('')];
}

// ---------------------------------------------------------------- OBJ

function resolveObjIndex(token, count, line, kind) {
  const value = Number(token);
  const index = value < 0 ? count + value : value - 1;
  if (!Number.isInteger(value) || value === 0 || index < 0 || index >= count) {
    throw new SyntaxError(`OBJ line ${line}: ${kind} index "${token}" is outside the ${count} ${kind} entries defined so far. Use 1-based indices, or negative ones counted back from the last entry.`);
  }
  return index;
}

function objCorner(token, counts, line) {
  const [vertexToken, uvToken, normalToken] = token.split('/');
  return [
    resolveObjIndex(vertexToken, counts.positions, line, 'vertex'),
    uvToken ? resolveObjIndex(uvToken, counts.uvs, line, 'texture coordinate') : -1,
    normalToken ? resolveObjIndex(normalToken, counts.normals, line, 'normal') : -1,
  ];
}

function objGroupPart(group, file, target) {
  const { corners, indices } = group;
  const everyCornerHas = slot => corners.every(corner => corner[slot] >= 0);
  const fromFile = (source, slot, width) => {
    const values = new Float64Array(corners.length * width);
    corners.forEach((corner, vertex) => values.set(source.slice(corner[slot] * width, corner[slot] * width + width), vertex * width));
    return values;
  };
  const positions = fromFile(file.positions, 0, 3);
  const hasUvs = file.uvs.length > 0 && everyCornerHas(1);
  const hasNormals = file.normals.length > 0 && everyCornerHas(2);
  return buildPart(group.name, {
    positions,
    normals: hasNormals ? fromFile(file.normals, 2, 3) : null,
    uvs: hasUvs ? fromFile(file.uvs, 1, 2) : null,
    colors: file.colors ? fromFile(file.colors, 0, 3) : null,
    indices,
  }, target, 'OBJ');
}

/**
 * Parts from Wavefront OBJ text or bytes: one part per `o` or `g` name, faces of any size fanned into triangles, negative indices
 * counted back from the last entry, `vt` and `vn` kept when every corner of the part has them, and `v x y z r g b` colors kept
 * when every vertex has them. `usemtl`, `mtllib`, smoothing groups, lines and points are ignored.
 */
export function parseObj(input, options = {}) {
  const target = importTarget(options, 'OBJ');
  const text = new TextDecoder().decode(toBytes(input, 'OBJ'));
  const file = { positions: [], uvs: [], normals: [], colorRows: [], colors: null };
  const groups = new Map();
  let groupName = target.name;
  let group = null;
  let triangleTotal = 0;
  for (const [line, row] of logicalLines(text)) {
    const tokens = row.split('#')[0].trim().split(/\s+/);
    const directive = tokens[0];
    if (directive === 'v') {
      if (![4, 5, 7].includes(tokens.length)) throw new SyntaxError(`OBJ line ${line}: a vertex "v" takes x y z, x y z w or x y z r g b, found ${tokens.length - 1} numbers.`);
      checkLimit(file.positions.length / 3 + 1, MAX_MESH_IMPORT_VERTICES, 'OBJ', 'vertices', SIMPLIFY_ADVICE);
      file.positions.push(...[1, 2, 3].map(slot => number(tokens[slot], 'OBJ', line, 'a vertex coordinate')));
      if (tokens.length === 7) file.colorRows.push(...[4, 5, 6].map(slot => number(tokens[slot], 'OBJ', line, 'a vertex color')));
    } else if (directive === 'vt') {
      checkLimit(file.uvs.length / 2 + 1, MAX_MESH_IMPORT_VERTICES, 'OBJ', 'texture coordinates', SIMPLIFY_ADVICE);
      file.uvs.push(number(tokens[1], 'OBJ', line, 'a texture coordinate u'), number(tokens[2] ?? '0', 'OBJ', line, 'a texture coordinate v'));
    } else if (directive === 'vn') {
      checkLimit(file.normals.length / 3 + 1, MAX_MESH_IMPORT_VERTICES, 'OBJ', 'normals', SIMPLIFY_ADVICE);
      file.normals.push(...[1, 2, 3].map(slot => number(tokens[slot], 'OBJ', line, 'a normal component')));
    } else if (directive === 'o' || directive === 'g') {
      groupName = tokens.slice(1).join(' ') || target.name;
      group = null;
    } else if (directive === 'f') {
      if (tokens.length < 4) throw new SyntaxError(`OBJ line ${line}: a face "f" needs at least 3 vertices, found ${tokens.length - 1}.`);
      if (tokens.length - 1 > MAX_MESH_IMPORT_FACE_VERTICES) throw new RangeError(`OBJ line ${line}: a face has ${tokens.length - 1} vertices, over the limit of ${MAX_MESH_IMPORT_FACE_VERTICES}. Triangulate the mesh before export.`);
      if (!group) {
        group = groups.get(groupName) ?? { name: groupName, corners: [], cornerIndex: new Map(), indices: [] };
        groups.set(groupName, group);
        checkLimit(groups.size, MAX_MESH_IMPORT_PARTS, 'OBJ', 'objects and groups', 'Merge the groups in a modeling program.');
      }
      const counts = { positions: file.positions.length / 3, uvs: file.uvs.length / 2, normals: file.normals.length / 3 };
      const faceVertices = tokens.slice(1).map(token => {
        const corner = objCorner(token, counts, line);
        const key = corner.join('/');
        if (!group.cornerIndex.has(key)) {
          group.cornerIndex.set(key, group.corners.length);
          group.corners.push(corner);
          checkLimit(group.corners.length, MAX_MESH_IMPORT_VERTICES, 'OBJ', 'vertices in one object', SIMPLIFY_ADVICE);
        }
        return group.cornerIndex.get(key);
      });
      for (let fan = 1; fan + 1 < faceVertices.length; fan++) {
        group.indices.push(faceVertices[0], faceVertices[fan], faceVertices[fan + 1]);
        triangleTotal++;
      }
      checkLimit(triangleTotal, MAX_MESH_IMPORT_TRIANGLES, 'OBJ', 'triangles', SIMPLIFY_ADVICE);
    }
  }
  if (groups.size === 0) throw new RangeError('OBJ file has no faces ("f" lines). It holds no surface to import; export it with faces.');
  if (file.colorRows.length === file.positions.length) file.colors = file.colorRows;
  return [...groups.values()].map(entry => objGroupPart(entry, file, target));
}

// ---------------------------------------------------------------- STL

// Every triangle has its own three vertices, so the area-weighted vertex normals of buildPart are the flat face normals.
function stlPart(triangleVertices, solidName, target) {
  const indices = Uint32Array.from({ length: triangleVertices.length / 3 }, (_, index) => index);
  return buildPart(solidName || target.name, { positions: triangleVertices, indices }, target, 'STL');
}

function binaryStlVertices(bytes, triangleCount) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertices = new Float64Array(triangleCount * 9);
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    for (let value = 0; value < 9; value++) {
      const coordinate = view.getFloat32(84 + triangle * 50 + 12 + value * 4, true);
      if (!Number.isFinite(coordinate)) throw new SyntaxError(`STL binary triangle ${triangle + 1} has a coordinate that is not a finite number. Re-export the mesh.`);
      vertices[triangle * 9 + value] = coordinate;
    }
  }
  return vertices;
}

function asciiStlVertices(text) {
  const vertices = [];
  let facetVertices = 0;
  let insideFacet = false;
  let solidName = '';
  for (const [line, row] of logicalLines(text)) {
    const tokens = row.trim().split(/\s+/);
    const keyword = tokens[0].toLowerCase();
    if (keyword === 'solid' && !solidName) {
      solidName = tokens.slice(1).join(' ');
    } else if (keyword === 'facet') {
      facetVertices = 0;
      insideFacet = true;
    } else if (keyword === 'vertex') {
      if (!insideFacet) throw new SyntaxError(`STL line ${line}: a "vertex" comes outside a "facet" ... "endfacet" block. Wrap each triangle in facet and endfacet lines.`);
      if (tokens.length !== 4) throw new SyntaxError(`STL line ${line}: a "vertex" takes x y z, found ${tokens.length - 1} numbers.`);
      vertices.push(...[1, 2, 3].map(slot => number(tokens[slot], 'STL', line, 'a vertex coordinate')));
      facetVertices++;
      checkLimit(vertices.length / 3, MAX_MESH_IMPORT_VERTICES, 'STL', 'vertices', `${SIMPLIFY_ADVICE} STL keeps three vertices per triangle.`);
    } else if (keyword === 'endfacet') {
      if (facetVertices !== 3) throw new SyntaxError(`STL line ${line}: a facet has ${facetVertices} vertices, not 3. Triangulate the mesh before export.`);
      insideFacet = false;
    }
  }
  if (insideFacet) throw new SyntaxError('STL file ends inside a facet, with no "endfacet". Pass the complete file.');
  return { vertices: Float64Array.from(vertices), solidName };
}

/**
 * One part from a binary or ASCII STL, as unwelded triangles with flat face normals computed from the winding (the normals stored
 * in the file are ignored, since many writers leave them zero). The format is told apart by size: a binary file is at least
 * 84 + 50 bytes per triangle, and bytes after the last triangle are ignored.
 */
export function parseStl(input, options = {}) {
  const target = importTarget(options, 'STL');
  const bytes = toBytes(input, 'STL');
  const declared = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset + 80, 4).getUint32(0, true) : -1;
  let vertices;
  let solidName = '';
  if (declared >= 0 && bytes.length >= 84 + declared * 50) {
    checkLimit(declared * 3, MAX_MESH_IMPORT_VERTICES, 'STL', 'vertices', `${SIMPLIFY_ADVICE} STL keeps three vertices per triangle.`);
    vertices = binaryStlVertices(bytes, declared);
  } else if (new TextDecoder().decode(bytes.subarray(0, 5)).toLowerCase() === 'solid') {
    ({ vertices, solidName } = asciiStlVertices(new TextDecoder().decode(bytes)));
  } else {
    throw new SyntaxError(`STL file is neither ASCII (starting with "solid") nor binary (84 + 50 bytes per triangle; the header says ${Math.max(declared, 0)} triangles for ${bytes.length} bytes). Pass a complete STL file.`);
  }
  if (vertices.length === 0) throw new RangeError('STL file has no triangles. It holds no surface to import.');
  return [stlPart(vertices, solidName, target)];
}

// ---------------------------------------------------------------- PLY

const PLY_TYPES = {
  char: ['Int8', 1], int8: ['Int8', 1], uchar: ['Uint8', 1], uint8: ['Uint8', 1],
  short: ['Int16', 2], int16: ['Int16', 2], ushort: ['Uint16', 2], uint16: ['Uint16', 2],
  int: ['Int32', 4], int32: ['Int32', 4], uint: ['Uint32', 4], uint32: ['Uint32', 4],
  float: ['Float32', 4], float32: ['Float32', 4], double: ['Float64', 8], float64: ['Float64', 8],
};
const PLY_COLOR_RANGE = { Uint8: 255, Uint16: 65535, Int8: 127, Int16: 32767, Int32: 2147483647, Uint32: 4294967295 };

function plyType(name, line) {
  if (!Object.hasOwn(PLY_TYPES, name)) throw new SyntaxError(`PLY header line ${line}: unknown property type "${name}". Use one of ${Object.keys(PLY_TYPES).join(', ')}.`);
  return PLY_TYPES[name];
}

function parsePlyHeader(bytes) {
  const marker = new TextEncoder().encode('end_header');
  let end = -1;
  for (let offset = 0; offset + marker.length <= Math.min(bytes.length, 1 << 20); offset++) {
    const startsLine = offset === 0 || bytes[offset - 1] === 10 || bytes[offset - 1] === 13;
    const endsLine = offset + marker.length === bytes.length || bytes[offset + marker.length] === 10 || bytes[offset + marker.length] === 13;
    if (startsLine && endsLine && marker.every((byte, step) => bytes[offset + step] === byte)) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new SyntaxError('PLY header line 1: no "end_header" line within the first 1 MiB. Pass a PLY file that starts with "ply".');
  let bodyStart = end + marker.length;
  if (bytes[bodyStart] === 13) bodyStart++;
  if (bytes[bodyStart] === 10) bodyStart++;
  const lines = new TextDecoder().decode(bytes.subarray(0, end)).split(/\r\n|\n|\r/);
  if (lines[0].trim() !== 'ply') throw new SyntaxError('PLY header line 1: the file must start with "ply". Pass a PLY file.');
  const header = { format: null, elements: [], bodyStart, bodyLine: lines.length + 1 };
  lines.forEach((row, index) => {
    const tokens = row.trim().split(/\s+/);
    if (tokens[0] === 'format') {
      header.format = tokens[1];
      if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(header.format)) throw new SyntaxError(`PLY header line ${index + 1}: format "${header.format}" is not ascii, binary_little_endian or binary_big_endian.`);
    } else if (tokens[0] === 'element') {
      header.elements.push({ name: tokens[1], count: number(tokens[2], 'PLY', index + 1, 'an element count'), properties: [] });
    } else if (tokens[0] === 'property') {
      const element = header.elements.at(-1);
      if (!element) throw new SyntaxError(`PLY header line ${index + 1}: a property comes before any element.`);
      if (tokens[1] === 'list') {
        element.properties.push({ name: tokens[4], list: true, countType: plyType(tokens[2], index + 1), type: plyType(tokens[3], index + 1) });
      } else {
        element.properties.push({ name: tokens[2], list: false, type: plyType(tokens[1], index + 1) });
      }
    }
  });
  if (!header.format) throw new SyntaxError('PLY header has no "format" line. Add "format ascii 1.0" or "format binary_little_endian 1.0".');
  return header;
}

function checkListLength(length) {
  if (length > MAX_MESH_IMPORT_FACE_VERTICES) throw new RangeError(`PLY list of ${length} values is over the limit of ${MAX_MESH_IMPORT_FACE_VERTICES}. Triangulate the mesh before export.`);
}

function asciiValueReader(bytes, header) {
  const rows = new TextDecoder().decode(bytes.subarray(header.bodyStart)).split(/\r\n|\n|\r/);
  let rowIndex = -1;
  let tokens = [];
  let position = 0;
  const where = () => `PLY line ${header.bodyLine + rowIndex}`;
  return {
    capacity: rows.length,
    minimumRowSize: () => 1,
    startRow() {
      rowIndex++;
      tokens = (rows[rowIndex] ?? '').trim().split(/\s+/);
      position = 0;
      if (rowIndex >= rows.length || tokens[0] === '') throw new SyntaxError(`${where()}: the body ends before every element row is read. Pass the complete file.`);
    },
    read() {
      return number(tokens[position++], 'PLY', header.bodyLine + rowIndex, 'a property value');
    },
    readList() {
      const length = this.read();
      checkListLength(length);
      if (length > tokens.length - position) throw new SyntaxError(`${where()}: a list of ${length} values has only ${tokens.length - position} left on the line. Pass the complete file.`);
      return Array.from({ length }, () => this.read());
    },
  };
}

function binaryValueReader(bytes, header) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = header.format === 'binary_little_endian';
  let offset = header.bodyStart;
  let where = '';
  const ensure = (size, label) => {
    if (offset + size > bytes.length) throw new SyntaxError(`PLY ${header.format} body ends inside ${where}${label}: the file is truncated. Pass the complete file.`);
  };
  const read = ([method, size]) => {
    ensure(size, '');
    const value = view[`get${method}`](offset, littleEndian);
    offset += size;
    return value;
  };
  return {
    capacity: bytes.length - header.bodyStart,
    minimumRowSize: element => element.properties.reduce((total, property) => total + (property.list ? property.countType : property.type)[1], 0),
    startRow(element, row) {
      where = `${element.name} row ${row + 1}`;
    },
    read,
    readList(property) {
      const length = read(property.countType);
      checkListLength(length);
      ensure(length * property.type[1], ' (a list longer than the bytes left)');
      return Array.from({ length }, () => read(property.type));
    },
  };
}

function plyColorChannel(property, value) {
  return property.type[0].startsWith('Float') ? value : value / PLY_COLOR_RANGE[property.type[0]];
}

function readPlyRow(reader, element, row, onValues) {
  reader.startRow(element, row);
  const values = {};
  for (const property of element.properties) {
    if (property.list) {
      values[property.name] = reader.readList(property);
    } else {
      values[property.name] = reader.read(property.type);
    }
  }
  onValues(values, element.properties);
}

function plyVertexChannels(element) {
  const names = new Set(element.properties.map(property => property.name));
  const missing = ['x', 'y', 'z'].filter(name => !names.has(name));
  if (missing.length > 0) throw new SyntaxError(`PLY element vertex has no ${missing.join(', ')} property. Every vertex needs x, y and z.`);
  return {
    hasNormals: ['nx', 'ny', 'nz'].every(name => names.has(name)),
    hasColors: ['red', 'green', 'blue'].every(name => names.has(name)),
  };
}

// An element's declared rows must fit in what is left of the body, so a header that promises billions of rows fails here and not after a long loop.
function checkPlyElementSizes(header, reader) {
  let remaining = reader.capacity;
  for (const element of header.elements) {
    if (!Number.isInteger(element.count) || element.count < 0) throw new SyntaxError(`PLY element ${element.name} has the row count ${element.count}; it must be a whole number of 0 or more.`);
    if (element.count > 0 && element.properties.length === 0) throw new SyntaxError(`PLY element ${element.name} declares ${element.count} rows but no properties. Remove the element or add its properties.`);
    remaining -= element.count * reader.minimumRowSize(element);
    if (remaining < 0) throw new SyntaxError(`PLY element ${element.name} declares ${element.count} rows, more than the body of the file can hold. Pass the complete file.`);
  }
}

/**
 * One part from an ASCII or binary (little or big endian) PLY: `element vertex` with x y z, optional nx ny nz normals and red green
 * blue colors, and `element face` lists of any size fanned into triangles. Other elements are read past. A PLY with no
 * `element face` (a point cloud or a splat) is a RangeError, not a guess.
 */
export function parsePly(input, options = {}) {
  const target = importTarget(options, 'PLY');
  const bytes = toBytes(input, 'PLY');
  const header = parsePlyHeader(bytes);
  const vertexElement = header.elements.find(element => element.name === 'vertex');
  const faceElement = header.elements.find(element => element.name === 'face');
  if (!vertexElement) throw new SyntaxError('PLY header has no "element vertex". Pass a PLY file with vertex positions.');
  if (!faceElement || faceElement.count === 0) {
    throw new RangeError('PLY file has no "element face", so it is a point cloud or a splat and holds no surface. Mesh it first, then read the mesh.');
  }
  checkLimit(vertexElement.count, MAX_MESH_IMPORT_VERTICES, 'PLY', 'vertices', SIMPLIFY_ADVICE);
  const channels = plyVertexChannels(vertexElement);
  const reader = header.format === 'ascii' ? asciiValueReader(bytes, header) : binaryValueReader(bytes, header);
  checkPlyElementSizes(header, reader);
  const vertexData = { positions: [], normals: [], colors: [] };
  const indices = [];
  for (const element of header.elements) {
    for (let row = 0; row < element.count; row++) {
      readPlyRow(reader, element, row, (values, properties) => {
        if (element === vertexElement) {
          vertexData.positions.push(values.x, values.y, values.z);
          if (channels.hasNormals) vertexData.normals.push(values.nx, values.ny, values.nz);
          if (!channels.hasColors) return;
          for (const channel of ['red', 'green', 'blue']) vertexData.colors.push(plyColorChannel(properties.find(property => property.name === channel), values[channel]));
        } else if (element === faceElement) {
          const corners = values.vertex_indices ?? values.vertex_index;
          if (!corners) throw new SyntaxError(`PLY element face row ${row + 1} has no "vertex_indices" list property. Name the face list vertex_indices.`);
          if (corners.length < 3) throw new SyntaxError(`PLY face row ${row + 1} has ${corners.length} vertices; a face needs at least 3.`);
          for (const corner of corners) {
            if (!Number.isInteger(corner) || corner < 0 || corner >= vertexElement.count) throw new SyntaxError(`PLY face row ${row + 1} uses vertex ${corner}, outside the ${vertexElement.count} vertices (0-based).`);
          }
          for (let fan = 1; fan + 1 < corners.length; fan++) indices.push(corners[0], corners[fan], corners[fan + 1]);
          checkLimit(indices.length / 3, MAX_MESH_IMPORT_TRIANGLES, 'PLY', 'triangles', SIMPLIFY_ADVICE);
        }
      });
    }
  }
  return [buildPart(target.name, {
    positions: vertexData.positions,
    normals: channels.hasNormals ? vertexData.normals : null,
    colors: channels.hasColors ? vertexData.colors : null,
    indices,
  }, target, 'PLY')];
}
