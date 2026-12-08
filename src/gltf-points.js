import { mat4 } from 'gl-matrix';
import { attributeFloats, createAccessorReader } from './gltf-accessors.js';
import { POINT_CLOUD_MAXIMUM_POINTS, createPointCloud } from './point-cloud.js';

// Reads glTF POINTS primitives (mode 0) into point clouds (#3740). parseGltf draws triangles only and skips these with a warning,
// so a file with points calls this next to it. The two read the same bytes independently and do not change each other's result.

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const FLOAT = 5126;
const NORMALIZED_INTEGERS = [5120, 5121, 5122, 5123];
const NORMALIZED_BYTE_COLORS = [5121, 5123];
const MAXIMUM_NODES = 100_000;

function fail(where, problem, fix) {
  return new Error(`glTF ${where}: ${problem}. Fix: ${fix}`);
}

function splitGlb(data) {
  const view = new DataView(data);
  if (data.byteLength < 20 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== data.byteLength) {
    throw fail('GLB header', 'invalid version or declared length', 're-export the file as GLB version 2');
  }
  let json = null;
  let binary = null;
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (offset + 8 + length > data.byteLength) throw fail('GLB chunk', 'length runs past the file', 're-export the file');
    const bytes = new Uint8Array(data, offset + 8, length);
    if (type === JSON_CHUNK && !json) json = JSON.parse(new TextDecoder().decode(bytes));
    if (type === BIN_CHUNK && !binary) binary = bytes;
    offset += 8 + length;
  }
  if (!json) throw fail('GLB', 'has no JSON chunk', 're-export the file');
  return { document: json, binary };
}

function parseInput(data) {
  if (typeof data === 'string') return { document: JSON.parse(data), binary: null };
  if (!(data instanceof ArrayBuffer)) {
    throw new TypeError('readGltfPointClouds expects an ArrayBuffer (GLB or glTF JSON bytes) or a glTF JSON string. Pass the bytes of the file.');
  }
  if (data.byteLength >= 4 && new DataView(data).getUint32(0, true) === GLB_MAGIC) return splitGlb(data);
  return { document: JSON.parse(new TextDecoder().decode(data)), binary: null };
}

function bufferBytesFor(document, binary, resources) {
  return index => {
    const uri = document.buffers?.[index]?.uri;
    if (uri === undefined) return index === 0 ? binary : null;
    if (uri.startsWith('data:')) return Uint8Array.from(atob(uri.slice(uri.indexOf(',') + 1)), character => character.charCodeAt(0));
    const bytes = resources?.get(uri);
    return bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes ?? null;
  };
}

function localMatrix(node) {
  if (node.matrix) return mat4.clone(node.matrix);
  return mat4.fromRotationTranslationScale(mat4.create(), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
}

/** Every node of the chosen scene with its world matrix, parents first. A node reached twice is refused: glTF nodes form a tree. */
function nodesWithWorldMatrices(document) {
  const nodes = document.nodes ?? [];
  const childSet = new Set(nodes.flatMap(node => node.children ?? []));
  const roots = document.scenes?.[document.scene ?? 0]?.nodes ?? nodes.map((_, index) => index).filter(index => !childSet.has(index));
  const result = [];
  const seen = new Set();
  const stack = roots.map(index => ({ index, parent: mat4.create() }));
  while (stack.length) {
    const { index, parent } = stack.pop();
    const node = nodes[index];
    if (!node) throw fail(`nodes[${index}]`, 'is referenced but missing', 'point scenes[].nodes and children at nodes that exist');
    if (seen.has(index) || seen.size >= MAXIMUM_NODES) {
      throw fail(`nodes[${index}]`, seen.has(index) ? 'is reached twice, so the node graph is not a tree' : `the scene has over ${MAXIMUM_NODES} nodes`, 'give every node one parent and keep the scene smaller');
    }
    seen.add(index);
    const world = mat4.multiply(mat4.create(), parent, localMatrix(node));
    result.push({ index, node, world });
    for (const child of node.children ?? []) stack.push({ index: child, parent: world });
  }
  return result.sort((first, second) => first.index - second.index);
}

function checkAccessor(document, accessorIndex, where, { types, componentTypes, label, fix }) {
  const accessor = document.accessors?.[accessorIndex];
  if (!accessor) throw fail(where, `${label} accessor ${accessorIndex} does not exist`, 'point it at an accessor in accessors[]');
  const normalizedInteger = accessor.normalized === true && NORMALIZED_INTEGERS.includes(accessor.componentType);
  const typeOk = types.includes(accessor.type);
  const componentOk = accessor.componentType === FLOAT || (normalizedInteger && componentTypes.includes(accessor.componentType));
  if (!typeOk || !componentOk) {
    throw fail(where, `${label} is ${accessor.type} with componentType ${accessor.componentType}${accessor.normalized ? ' (normalized)' : ''}`, fix);
  }
  if (!Number.isInteger(accessor.count) || accessor.count < 1) throw fail(where, `${label} count is ${accessor.count}`, 'give the accessor at least 1 element');
  return accessor;
}

function colorBytesOf(attribute, count) {
  const values = attributeFloats(attribute);
  const stride = attribute.itemSize;
  const bytes = new Uint8Array(count * stride);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Math.round(Math.min(Math.max(values[index], 0), 1) * 255);
  return bytes;
}

function applyIndices(document, reader, primitive, where, positions, colors, itemSize) {
  if (primitive.indices === undefined) return { positions, colors };
  const accessor = document.accessors?.[primitive.indices];
  if (accessor?.type !== 'SCALAR' || ![5121, 5123, 5125].includes(accessor.componentType)) {
    throw fail(where, 'indices must be a SCALAR accessor of unsigned byte, short or int', 'export the indices as unsigned values');
  }
  const pointCount = positions.length / 3;
  const chosen = reader.readAccessor(primitive.indices).array;
  const gatheredPositions = new Float32Array(chosen.length * 3);
  const gatheredColors = colors ? new Uint8Array(chosen.length * itemSize) : undefined;
  chosen.forEach((source, target) => {
    if (source >= pointCount) throw fail(where, `indices[${target}] is ${source}, past the ${pointCount} points`, `use indices below ${pointCount}`);
    gatheredPositions.set(positions.subarray(source * 3, source * 3 + 3), target * 3);
    if (colors) gatheredColors.set(colors.subarray(source * itemSize, (source + 1) * itemSize), target * itemSize);
  });
  return { positions: gatheredPositions, colors: gatheredColors };
}

function readPrimitive(document, reader, primitive, where, world, options) {
  if (primitive.extensions?.KHR_draco_mesh_compression) {
    throw fail(where, 'POINTS with KHR_draco_mesh_compression are not read', 're-export the points without Draco compression');
  }
  const positionAccessor = checkAccessor(document, primitive.attributes?.POSITION, `${where}.attributes.POSITION`, {
    types: ['VEC3'], componentTypes: NORMALIZED_INTEGERS, label: 'POSITION', fix: 'store POSITION as VEC3 float, or a normalized integer VEC3',
  });
  const colorIndex = primitive.attributes?.COLOR_0;
  const colorAccessor = colorIndex === undefined ? null : checkAccessor(document, colorIndex, `${where}.attributes.COLOR_0`, {
    types: ['VEC3', 'VEC4'], componentTypes: NORMALIZED_BYTE_COLORS, label: 'COLOR_0', fix: 'store COLOR_0 as VEC3 or VEC4 float, or normalized unsigned byte or short',
  });
  if (colorAccessor && colorAccessor.count !== positionAccessor.count) {
    throw fail(where, `COLOR_0 has ${colorAccessor.count} elements but POSITION has ${positionAccessor.count}`, 'give COLOR_0 one element per point');
  }
  if (positionAccessor.count > options.remaining.points) {
    throw new RangeError(`glTF ${where}: the file holds more than ${options.maxPoints} points in all. Fix: export fewer points, or pass maxPoints up to ${POINT_CLOUD_MAXIMUM_POINTS}.`);
  }
  const itemSize = colorAccessor?.type === 'VEC4' ? 4 : 3;
  const read = index => reader.readAccessor(index);
  const positions = attributeFloats(read(primitive.attributes.POSITION));
  const colors = colorAccessor ? colorBytesOf(read(colorIndex), colorAccessor.count) : undefined;
  const picked = applyIndices(document, reader, primitive, where, positions, colors, itemSize);
  options.remaining.points -= positionAccessor.count;
  const placed = new Float32Array(picked.positions.length);
  const point = [0, 0, 0];
  for (let index = 0; index < placed.length; index += 3) {
    placed.set(vec3Transform(point, picked.positions, index, world), index);
  }
  return createPointCloud({ positions: placed, radius: options.radius, colors: picked.colors });
}

function vec3Transform(target, source, offset, matrix) {
  const [x, y, z] = [source[offset], source[offset + 1], source[offset + 2]];
  target[0] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
  target[1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
  target[2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
  return target;
}

/**
 * Point clouds from every POINTS primitive of the scene, with each node's transform applied. `data` is a GLB or glTF JSON as an
 * ArrayBuffer, or a glTF JSON string. Options: `resources` (a Map from buffer uri to bytes, for a .gltf with outside buffers), `radius`
 * (one size for every point, default 0.05), `maxPoints` (default and ceiling 2,000,000, over every primitive), `meshopt`.
 * Returns `[{ name, node, mesh, primitive, cloud }]`; a file with no points gives `[]`. Triangles are left to parseGltf.
 */
export async function readGltfPointClouds(data, options = {}) {
  const maxPoints = options.maxPoints ?? POINT_CLOUD_MAXIMUM_POINTS;
  if (!Number.isInteger(maxPoints) || maxPoints < 1 || maxPoints > POINT_CLOUD_MAXIMUM_POINTS) {
    throw new RangeError(`readGltfPointClouds maxPoints must be an integer from 1 to ${POINT_CLOUD_MAXIMUM_POINTS}, got ${maxPoints}. Pass a count in that range.`);
  }
  const { document, binary } = parseInput(data);
  const reader = createAccessorReader(document, bufferBytesFor(document, binary, options.resources), options.meshopt);
  const hasPoints = (document.meshes ?? []).some(mesh => mesh.primitives?.some(primitive => primitive.mode === 0));
  if (!hasPoints) return [];
  await reader.prepare();
  const settings = { radius: options.radius, maxPoints, remaining: { points: maxPoints } };
  const clouds = [];
  for (const { index, node, world } of nodesWithWorldMatrices(document)) {
    const mesh = document.meshes?.[node.mesh];
    (mesh?.primitives ?? []).forEach((primitive, primitiveIndex) => {
      if (primitive.mode !== 0) return;
      const where = `meshes[${node.mesh}].primitives[${primitiveIndex}]`;
      const cloud = readPrimitive(document, reader, primitive, where, world, settings);
      clouds.push({ name: node.name ?? mesh.name ?? `points-${clouds.length}`, node: index, mesh: node.mesh, primitive: primitiveIndex, cloud });
    });
  }
  return clouds;
}
