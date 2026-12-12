import { DOMAINS } from './mesh-data.js';
import { MAX_ATTRIBUTE_ELEMENTS, convertAttribute, getAttribute, listAttributes, moveAttributeValues } from './mesh-attributes.js';
import { isRotationData } from './mesh-attribute-tools.js';

// convertAttributeDomain: the one-call domain move of the attribute guide, with a `mode` for how face values reach a point.
//   mean (default)  the same equal-weight move convertAttribute makes (mean for float types, mode for int and bool)
//   area            face to point only: the faces around a point weigh in by their area (float, float2, float3, color)
// A point whose faces each have an area below AREA_FLOOR of the largest face takes the plain mean instead of dividing by a near-zero sum.

export const DOMAIN_MODES = Object.freeze(['mean', 'area']);
const AREA_FLOOR = 1e-12;
const AREA_TYPES = new Set(['float', 'float2', 'float3', 'color']);

function faceAreas(mesh) {
  const areas = new Float64Array(mesh.faceCount);
  const { positions, cornerVertices, faceOffsets } = mesh;
  for (let face = 0; face < mesh.faceCount; face++) {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    const start = faceOffsets[face];
    const end = faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      const current = cornerVertices[corner] * 3;
      const next = cornerVertices[corner + 1 < end ? corner + 1 : start] * 3;
      nx += (positions[current + 1] - positions[next + 1]) * (positions[current + 2] + positions[next + 2]);
      ny += (positions[current + 2] - positions[next + 2]) * (positions[current] + positions[next]);
      nz += (positions[current] - positions[next]) * (positions[current + 1] + positions[next + 1]);
    }
    areas[face] = Math.hypot(nx, ny, nz) / 2;
  }
  return areas;
}

function requireOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('convertAttributeDomain takes { name, from, to, mode? }, an object.');
  const { name, from, to, mode = 'mean' } = options;
  if (typeof name !== 'string') throw new TypeError(`name must be the attribute name, a string; got ${JSON.stringify(name)}.`);
  for (const [label, value] of [['from', from], ['to', to]]) {
    if (!DOMAINS.includes(value)) throw new TypeError(`${label} must be one of ${DOMAINS.join(', ')}; got ${JSON.stringify(value)}.`);
  }
  if (!DOMAIN_MODES.includes(mode)) throw new TypeError(`mode must be one of ${DOMAIN_MODES.join(', ')}; got ${JSON.stringify(mode)}.`);
  return { name, from, to, mode };
}

function areaWeightedFaceToPoint(mesh, source) {
  if (Math.max(mesh.faceCount, mesh.vertexCount) > MAX_ATTRIBUTE_ELEMENTS) {
    throw new RangeError(`convertAttributeDomain mode "area" works on up to ${MAX_ATTRIBUTE_ELEMENTS} elements; this mesh has ${mesh.faceCount} faces and ${mesh.vertexCount} points. Split the mesh into parts of at most ${MAX_ATTRIBUTE_ELEMENTS} elements first.`);
  }
  const areas = faceAreas(mesh);
  let largestArea = 0;
  for (const area of areas) {
    if (area > largestArea) largestArea = area;
  }
  const floor = largestArea * AREA_FLOOR;
  const size = source.size;
  const weighted = new Float64Array(mesh.vertexCount * size);
  const plain = new Float64Array(mesh.vertexCount * size);
  const weights = new Float64Array(mesh.vertexCount);
  const largestAround = new Float64Array(mesh.vertexCount);
  const counts = new Float64Array(mesh.vertexCount);
  for (let face = 0; face < mesh.faceCount; face++) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const point = mesh.cornerVertices[corner];
      weights[point] += areas[face];
      if (areas[face] > largestAround[point]) largestAround[point] = areas[face];
      counts[point] += 1;
      for (let channel = 0; channel < size; channel++) {
        weighted[point * size + channel] += areas[face] * source.data[face * size + channel];
        plain[point * size + channel] += source.data[face * size + channel];
      }
    }
  }
  const values = new Array(mesh.vertexCount * size).fill(0);
  for (let point = 0; point < mesh.vertexCount; point++) {
    if (counts[point] === 0) continue;
    const useArea = largestAround[point] > floor;
    for (let channel = 0; channel < size; channel++) {
      const index = point * size + channel;
      values[index] = useArea ? weighted[index] / weights[point] : plain[index] / counts[point];
    }
  }
  return values;
}

/**
 * A copy of the mesh with attribute `name` moved from domain `from` to domain `to`; the old one is gone and the input is not changed.
 * `mode: 'mean'` (default) takes the equal-weight rules of convertAttribute. `mode: 'area'` weighs the faces around a point by their area
 * and applies to `from: 'face'`, `to: 'point'` on float, float2, float3 and color attributes only.
 */
export function convertAttributeDomain(mesh, options) {
  const { name, from, to, mode } = requireOptions(options);
  const source = getAttribute(mesh, name, from);
  if (listAttributes(mesh).find(entry => entry.name === name && entry.domain === from).builtin) {
    throw new RangeError(`${name} is a built-in attribute that its own edit writes and stays where it is; only your own data moves. List it with listAttributes to see which are yours.`);
  }
  if (mode === 'mean') return convertAttribute(mesh, name, { from, domain: to });
  if (from !== 'face' || to !== 'point') throw new RangeError(`mode "area" moves face values to points only; got from ${from} to ${to}. Pass mode: "mean" for that move.`);
  if (isRotationData(source.data)) throw new RangeError(`${name} is a rotation; use convertRotationAttribute from loadAttributeSampling() instead.`);
  if (!AREA_TYPES.has(source.type)) throw new RangeError(`mode "area" needs a float, float2, float3 or color attribute; ${name} is ${source.type}. Pass mode: "mean".`);
  if (Object.hasOwn(mesh.attributes.point, name)) throw new RangeError(`Cannot move ${name} to the point domain: it already has ${name}. Remove or rename that one first.`);
  const values = areaWeightedFaceToPoint(mesh, source);
  return moveAttributeValues(mesh, name, from, 'point', values);
}
