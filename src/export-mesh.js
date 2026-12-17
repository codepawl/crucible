// OBJ (with MTL), binary STL and binary PLY export of the same parts `exportGlb` takes, with world transforms applied.
// The formats carry triangles only: no lights, cameras, animation, skins, morph weights or textures.

import { requireOneOf } from './export-checks.js';
import { filterRenderableParts } from './export-render-filter.js';

export const MAX_MESH_EXPORT_TRIANGLES = 1_000_000;
const MAX_NAME_LENGTH = 64;
const STL_HEADER_TEXT = 'Crucible binary STL';
const ALPHA_MODES = ['opaque', 'mask', 'blend', 'add'];
const UNIT_METERS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const UP_AXES = ['y', 'z'];
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function checkFinite(values, label) {
  for (const value of values) {
    if (!Number.isFinite(value)) throw new RangeError(`OBJ export requires finite ${label}.`);
  }
}

function checkFactor(value, label, maximum = 1) {
  if (!Number.isFinite(value) || value < 0 || value > maximum) {
    throw new RangeError(`OBJ export requires ${label} to be a finite number ${maximum === 1 ? 'within [0,1]' : 'of at least 0'}.`);
  }
}

function checkColor(values, label) {
  if (!values || values.length !== 3) throw new TypeError(`OBJ export requires ${label} as three linear RGB components.`);
  for (const value of values) checkFactor(value, label);
}

// Only the OBJ writer reads UVs, normals and materials. Each is optional, and one that is present must be well formed.
function checkObjAttributes(part, vertexCount, checkMaterial) {
  const { uvs, normals } = part.geometry;
  if (uvs?.length === vertexCount * 2) checkFinite(uvs, 'geometry.uvs');
  if (normals?.length === vertexCount * 3) checkFinite(normals, 'geometry.normals');
  const material = part.material;
  if (!checkMaterial || material === undefined) return;
  if (material === null || typeof material !== 'object') throw new TypeError('OBJ export requires part.material to be an object.');
  if (material.color !== undefined) checkColor(material.color, 'material.color');
  if (material.emissiveColor !== undefined) checkColor(material.emissiveColor, 'material.emissiveColor');
  if (material.roughness !== undefined) checkFactor(material.roughness, 'material.roughness');
  if (material.metallic !== undefined) checkFactor(material.metallic, 'material.metallic');
  if (material.emission !== undefined) checkFactor(material.emission, 'material.emission', Infinity);
  if (material.alphaMode !== undefined && !ALPHA_MODES.includes(material.alphaMode)) {
    throw new TypeError("OBJ export requires material.alphaMode to be 'opaque', 'mask', 'blend' or 'add'.");
  }
  if (material.opacity !== undefined) checkFactor(material.opacity, 'material.opacity');
}

function checkParts(parts, format, checkMaterials = true) {
  if (!Array.isArray(parts) || parts.length === 0) throw new TypeError(`${format} export requires a nonempty parts array.`);
  let triangleCount = 0;
  for (const part of parts) {
    const { positions, indices } = part?.geometry ?? {};
    if (!positions || positions.length < 9 || positions.length % 3 !== 0) {
      throw new TypeError(`${format} export requires geometry.positions with XYZ vertices on every part.`);
    }
    for (const value of positions) {
      if (!Number.isFinite(value)) throw new RangeError(`${format} export requires finite positions.`);
    }
    if (!(indices instanceof Uint32Array) || indices.length === 0 || indices.length % 3 !== 0) {
      throw new TypeError(`${format} export requires geometry.indices as a nonempty Uint32Array of triangles.`);
    }
    const vertexCount = positions.length / 3;
    for (const index of indices) {
      if (index >= vertexCount) throw new RangeError(`${format} export found an index past the ${vertexCount} vertices.`);
    }
    if (part.matrix !== undefined && (part.matrix.length !== 16 || Array.from(part.matrix).some(value => !Number.isFinite(value)))) {
      throw new RangeError(`${format} export requires part.matrix with 16 finite components.`);
    }
    if (format === 'OBJ') checkObjAttributes(part, vertexCount, checkMaterials);
    triangleCount += indices.length / 3;
    if (triangleCount > MAX_MESH_EXPORT_TRIANGLES) {
      throw new RangeError(`${format} export is limited to ${MAX_MESH_EXPORT_TRIANGLES} triangles. Simplify the scene or export fewer parts.`);
    }
  }
}

// Crucible is meters with Y up. The unit and up options convert that to the scale and axis a slicer or importer expects.
function exportTarget(options, format) {
  const { unit = 'm', up = 'y' } = options ?? {};
  requireOneOf(format, 'unit', unit, Object.keys(UNIT_METERS));
  requireOneOf(format, 'up', up, UP_AXES);
  return { scale: 1 / UNIT_METERS[unit], zUp: up === 'z' };
}

// A turn of +90 degrees about X sends Y up to Z up, and a pure rotation keeps winding and normal direction.
function rotateYUpToZUp(values) {
  for (let offset = 0; offset < values.length; offset += 3) {
    const y = values[offset + 1];
    values[offset + 1] = -values[offset + 2];
    values[offset + 2] = y;
  }
}

// STL and PLY store float32, so a world coordinate past that range would be written as Infinity; OBJ text needs only finite numbers.
function checkWorldRange(world, format) {
  const isFloat32 = format !== 'OBJ';
  for (const value of world) {
    if (!Number.isFinite(isFloat32 ? Math.fround(value) : value)) {
      throw new RangeError(`${format} export moves a vertex past the ${isFloat32 ? 'float32' : 'finite'} range; scale part.matrix down or use a larger unit.`);
    }
  }
}

function worldTriangles(part, format, target) {
  const matrix = part.matrix ?? IDENTITY;
  const { positions, indices } = part.geometry;
  const vertexCount = positions.length / 3;
  const world = new Float64Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    for (let axis = 0; axis < 3; axis++) {
      world[vertex * 3 + axis] = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
    }
  }
  if (target.scale !== 1) {
    for (let index = 0; index < world.length; index++) world[index] *= target.scale;
  }
  if (target.zUp) rotateYUpToZUp(world);
  checkWorldRange(world, format);
  const determinant = matrix[0] * (matrix[5] * matrix[10] - matrix[9] * matrix[6])
    - matrix[4] * (matrix[1] * matrix[10] - matrix[9] * matrix[2])
    + matrix[8] * (matrix[1] * matrix[6] - matrix[5] * matrix[2]);
  // A mirrored transform reverses winding, so swap two corners to keep faces pointing outward.
  const mirrored = determinant < 0;
  const triangles = new Uint32Array(indices);
  if (mirrored) {
    for (let corner = 0; corner < triangles.length; corner += 3) {
      const swapped = triangles[corner + 1];
      triangles[corner + 1] = triangles[corner + 2];
      triangles[corner + 2] = swapped;
    }
  }
  return { world, triangles, matrix };
}

/** Validated parts in world space for a writer in another module: `[{ world, triangles }]` with Float64 XYZ and corner indices, in the unit and up axis of `options`. */
export function worldMeshParts(parts, format, options) {
  checkParts(parts, format);
  parts = filterRenderableParts(parts, format);
  const target = exportTarget(options, format);
  return parts.map(part => worldTriangles(part, format, target));
}

function faceNormal(world, first, second, third) {
  const edgeA = [0, 1, 2].map(axis => world[second * 3 + axis] - world[first * 3 + axis]);
  const edgeB = [0, 1, 2].map(axis => world[third * 3 + axis] - world[first * 3 + axis]);
  const cross = [edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1], edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2], edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]];
  const length = Math.hypot(...cross);
  return length === 0 ? [0, 0, 0] : cross.map(value => value / length);
}

/** Returns a binary STL `ArrayBuffer` of every part's triangles in world space. `options.unit` ('m' default, 'cm', 'mm', 'in', 'ft') and `options.up` ('y' default, 'z') convert the output. */
export function exportStl(parts, options = {}) {
  checkParts(parts, 'STL');
  parts = filterRenderableParts(parts, 'STL');
  const target = exportTarget(options, 'STL');
  const prepared = parts.map(part => worldTriangles(part, 'STL', target));
  const triangleCount = prepared.reduce((total, entry) => total + entry.triangles.length / 3, 0);
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode(STL_HEADER_TEXT));
  view.setUint32(80, triangleCount, true);
  let offset = 84;
  for (const { world, triangles } of prepared) {
    for (let corner = 0; corner < triangles.length; corner += 3) {
      const first = triangles[corner];
      const second = triangles[corner + 1];
      const third = triangles[corner + 2];
      for (const value of faceNormal(world, first, second, third)) {
        view.setFloat32(offset, value, true);
        offset += 4;
      }
      for (const vertex of [first, second, third]) {
        for (let axis = 0; axis < 3; axis++) {
          view.setFloat32(offset, world[vertex * 3 + axis], true);
          offset += 4;
        }
      }
      offset += 2;
    }
  }
  return buffer;
}

export function formatNumber(value) {
  // Nine significant digits (more than Float32 holds), shortest text, no "-0": the same input always gives the same bytes.
  const rounded = Number(value.toPrecision(9));
  return String(rounded === 0 ? 0 : rounded);
}

function safeName(name, fallback) {
  const cleaned = String(name ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, MAX_NAME_LENGTH);
  return cleaned || fallback;
}

function materialKey(material) {
  return JSON.stringify([material?.color, material?.emissiveColor, material?.emission, material?.metallic, material?.roughness, dissolve(material)]);
}

// An opaque material ignores opacity, as in the GLB export; mask, blend and add write it as the MTL dissolve value.
function dissolve(material) {
  const alphaMode = material?.alphaMode ?? 'opaque';
  return alphaMode === 'opaque' ? 1 : material.opacity ?? 1;
}

function mtlBlock(name, material) {
  const color = material?.color ?? [0.8, 0.8, 0.8];
  const lines = [`newmtl ${name}`, `Kd ${Array.from(color, formatNumber).join(' ')}`];
  if ((material?.emission ?? 0) > 0) {
    const emissionScale = Math.min(material.emission, 1);
    const emissive = Array.from(material.emissiveColor ?? color, value => formatNumber(value * emissionScale));
    lines.push(`Ke ${emissive.join(' ')}`);
  }
  lines.push(`Pr ${formatNumber(material?.roughness ?? 0.5)}`, `Pm ${formatNumber(material?.metallic ?? 0)}`, `d ${formatNumber(dissolve(material))}`);
  return lines.join('\n');
}

/**
 * Returns `{ obj, mtl }` as text. The OBJ names the MTL by `mtlFilename` (default `model.mtl`); save both files side by side.
 * `mtlFilename: null` writes an OBJ with no `mtllib` and no `usemtl` lines, for a caller that saves the OBJ alone.
 * Colors in the MTL are the linear base colors of the parts, with roughness and metallic as `Pr` and `Pm`
 * and the opacity of a mask, blend or add material as `d`.
 */
function checkAttribute(part, name, expectedLength) {
  requireOneOf('OBJ', `part ${part.name} geometry.${name} length`, part.geometry[name]?.length ?? 0, [0, expectedLength]);
}

export function exportObj(parts, options = {}) {
  // Without a material library the materials are never read, so only the geometry is validated.
  checkParts(parts, 'OBJ', options.mtlFilename !== null);
  parts = filterRenderableParts(parts, 'OBJ');
  const target = exportTarget(options, 'OBJ');
  const mtlFilename = options.mtlFilename === undefined ? 'model.mtl' : options.mtlFilename;
  const writesMaterialLibrary = mtlFilename !== null;
  if (writesMaterialLibrary && (typeof mtlFilename !== 'string' || !/^[A-Za-z0-9_.-]{1,64}\.mtl$/.test(mtlFilename))) {
    throw new TypeError('OBJ export mtlFilename must be a plain file name ending in .mtl, such as "model.mtl".');
  }
  const materialNames = new Map();
  const materialBlocks = [];
  const lines = writesMaterialLibrary ? ['Crucible OBJ export', `mtllib ${mtlFilename}`] : ['Crucible OBJ export'];
  let vertexBase = 1;
  let uvBase = 1;
  let normalBase = 1;
  parts.forEach((part, partIndex) => {
    const { world, triangles, matrix } = worldTriangles(part, 'OBJ', target);
    const key = materialKey(part.material);
    if (!materialNames.has(key)) {
      const name = `material_${materialNames.size}`;
      materialNames.set(key, name);
      materialBlocks.push(mtlBlock(name, part.material));
    }
    lines.push(`o ${safeName(part.name, `part_${partIndex}`)}`);
    if (writesMaterialLibrary) lines.push(`usemtl ${materialNames.get(key)}`);
    const vertexCount = world.length / 3;
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      lines.push(`v ${formatNumber(world[vertex * 3])} ${formatNumber(world[vertex * 3 + 1])} ${formatNumber(world[vertex * 3 + 2])}`);
    }
    checkAttribute(part, 'uvs', vertexCount * 2);
    checkAttribute(part, 'normals', vertexCount * 3);
    const uvs = part.geometry.uvs?.length ? part.geometry.uvs : null;
    if (uvs) {
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        lines.push(`vt ${formatNumber(uvs[vertex * 2])} ${formatNumber(uvs[vertex * 2 + 1])}`);
      }
    }
    const normals = part.geometry.normals?.length ? worldNormals(part.geometry.normals, matrix, target) : null;
    if (normals) {
      for (let vertex = 0; vertex < vertexCount; vertex++) {
        lines.push(`vn ${formatNumber(normals[vertex * 3])} ${formatNumber(normals[vertex * 3 + 1])} ${formatNumber(normals[vertex * 3 + 2])}`);
      }
    }
    for (let corner = 0; corner < triangles.length; corner += 3) {
      const face = [0, 1, 2].map(offset => {
        const vertex = triangles[corner + offset];
        const position = vertex + vertexBase;
        const normal = vertex + normalBase;
        if (uvs && normals) return `${position}/${vertex + uvBase}/${normal}`;
        if (uvs) return `${position}/${vertex + uvBase}`;
        return normals ? `${position}//${normal}` : `${position}`;
      });
      lines.push(`f ${face.join(' ')}`);
    }
    vertexBase += vertexCount;
    if (uvs) uvBase += vertexCount;
    if (normals) normalBase += vertexCount;
  });
  return { obj: `${lines.join('\n')}\n`, mtl: `# Crucible MTL export\n${materialBlocks.join('\n\n')}\n` };
}

// Normals use the inverse transpose of the upper 3x3 so non-uniform scale keeps them perpendicular to the surface.
function worldNormals(normals, matrix, target) {
  const [r0c0, r1c0, r2c0, , r0c1, r1c1, r2c1, , r0c2, r1c2, r2c2] = matrix;
  const cofactor = [
    r1c1 * r2c2 - r2c1 * r1c2, r2c1 * r0c2 - r0c1 * r2c2, r0c1 * r1c2 - r1c1 * r0c2,
    r2c0 * r1c2 - r1c0 * r2c2, r0c0 * r2c2 - r2c0 * r0c2, r1c0 * r0c2 - r0c0 * r1c2,
    r1c0 * r2c1 - r2c0 * r1c1, r2c0 * r0c1 - r0c0 * r2c1, r0c0 * r1c1 - r1c0 * r0c1,
  ];
  // Column-major matrix: the cofactor matrix is the inverse transpose up to the determinant's sign and size, which normalizing removes.
  const result = new Float64Array(normals.length);
  const sign = (r0c0 * cofactor[0] + r1c0 * cofactor[1] + r2c0 * cofactor[2]) < 0 ? -1 : 1;
  for (let vertex = 0; vertex < normals.length; vertex += 3) {
    const x = normals[vertex];
    const y = normals[vertex + 1];
    const z = normals[vertex + 2];
    const transformed = [0, 1, 2].map(row => sign * (cofactor[row] * x + cofactor[3 + row] * y + cofactor[6 + row] * z));
    const length = Math.hypot(...transformed) || 1;
    for (let axis = 0; axis < 3; axis++) result[vertex + axis] = transformed[axis] / length;
  }
  if (target.zUp) rotateYUpToZUp(result);
  return result;
}

function plyChannelPresent(parts, name) {
  return parts.every(part => part.geometry[name]?.length === part.geometry.positions.length);
}

function plyHeader(vertexCount, faceCount, hasNormals, hasColors) {
  const lines = ['ply', 'format binary_little_endian 1.0', 'comment Crucible PLY export', `element vertex ${vertexCount}`];
  lines.push('property float x', 'property float y', 'property float z');
  if (hasNormals) lines.push('property float nx', 'property float ny', 'property float nz');
  if (hasColors) lines.push('property uchar red', 'property uchar green', 'property uchar blue');
  lines.push(`element face ${faceCount}`, 'property list uchar uint vertex_indices', 'end_header');
  return new TextEncoder().encode(`${lines.join('\n')}\n`);
}

function writePlyVertices(view, startOffset, part, prepared, channels, target) {
  const { world, matrix } = prepared;
  const normals = channels.hasNormals ? worldNormals(part.geometry.normals, matrix, target) : null;
  let offset = startOffset;
  for (let vertex = 0; vertex < world.length / 3; vertex++) {
    for (let axis = 0; axis < 3; axis++, offset += 4) view.setFloat32(offset, world[vertex * 3 + axis], true);
    if (normals) {
      for (let axis = 0; axis < 3; axis++, offset += 4) view.setFloat32(offset, normals[vertex * 3 + axis], true);
    }
    if (!channels.hasColors) continue;
    for (let channel = 0; channel < 3; channel++, offset += 1) {
      const clamped = Math.min(1, Math.max(0, part.geometry.colors[vertex * 3 + channel]));
      view.setUint8(offset, Math.round(clamped * 255));
    }
  }
  return offset;
}

/**
 * Returns a binary little-endian PLY `ArrayBuffer`: one vertex list for every part with float32 positions in world space,
 * normals (`nx ny nz`) and vertex colors (`red green blue`, 0 to 255) when every part's geometry has them, and triangle faces.
 * Takes the same `unit` and `up` options as `exportStl`.
 */
export function exportPly(parts, options = {}) {
  checkParts(parts, 'PLY');
  parts = filterRenderableParts(parts, 'PLY');
  const target = exportTarget(options, 'PLY');
  const channels = { hasNormals: plyChannelPresent(parts, 'normals'), hasColors: plyChannelPresent(parts, 'colors') };
  if (channels.hasNormals) parts.forEach(part => checkFinite(part.geometry.normals, 'geometry.normals'));
  if (channels.hasColors) parts.forEach(part => checkFinite(part.geometry.colors, 'geometry.colors'));
  const prepared = parts.map(part => worldTriangles(part, 'PLY', target));
  const vertexCount = prepared.reduce((total, entry) => total + entry.world.length / 3, 0);
  const faceCount = prepared.reduce((total, entry) => total + entry.triangles.length / 3, 0);
  const header = plyHeader(vertexCount, faceCount, channels.hasNormals, channels.hasColors);
  const vertexSize = 12 + (channels.hasNormals ? 12 : 0) + (channels.hasColors ? 3 : 0);
  const buffer = new ArrayBuffer(header.length + vertexCount * vertexSize + faceCount * 13);
  new Uint8Array(buffer).set(header);
  const view = new DataView(buffer);
  let offset = header.length;
  parts.forEach((part, partIndex) => {
    offset = writePlyVertices(view, offset, part, prepared[partIndex], channels, target);
  });
  let vertexBase = 0;
  for (const { world, triangles } of prepared) {
    for (let corner = 0; corner < triangles.length; corner += 3) {
      view.setUint8(offset, 3);
      offset += 1;
      for (let slot = 0; slot < 3; slot++, offset += 4) view.setUint32(offset, triangles[corner + slot] + vertexBase, true);
    }
    vertexBase += world.length / 3;
  }
  return buffer;
}
