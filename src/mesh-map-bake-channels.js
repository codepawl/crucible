import { invalidField } from './field-error.js';
import { bleedIslandEdges } from './mesh-map-bleed.js';
import { linearToSrgbByte } from './material-texture-kit.js';
import { checkedTexture, interpolatedUv, sampleTexture } from './mesh-map-bake-texture.js';
import {
  checkRayWork, createSurfaceIndex, integerInRange, MESH_MAP_LIMITS, meshExtent, numberInRange, prepareSurface,
  triangleCorners, triangleNormals,
} from './mesh-map-bake.js';

// Maps baked from one or more high meshes onto a low mesh, with the same UV rasteriser, cage, ray distance and bleed
// as bakeHighToLowNormalMap (mesh-map-bake.js). Each covered texel casts one ray from `cage` metres above the low
// surface, against its face normal; the nearest high triangle within reach over all high parts wins (the lower part
// number on a tie), and every requested map reads that one hit.
//
//   objectNormal  the face normal of the hit triangle in the object space of the meshes, 0.5 + 0.5 * n
//   height        how far the hit surface sits above (+) or below (-) the low surface, along its face normal, mapped from
//                 `heightRange` metres to 0..1
//   position      the hit point in object space, mapped from `positionBounds` to 0..1 on each axis
//   id            one flat colour per high part (or per material slot with idBy "material")
//   albedo, roughness, metallic, emission   the material of the hit triangle
//   texture       the colour picture of the high mesh (`texture` and its own `uvs`) read bilinearly at the hit point, with
//                 its alpha; a part with no texture gives its albedo, and a miss gives black
//
// A texel the ray misses takes the low surface instead: its own face normal, height 0, its own position, and the ID,
// albedo, roughness, metallic and emission of nothing (black). Output is deterministic and bounded.

export const CHANNEL_MAP_NAMES = Object.freeze(['objectNormal', 'height', 'position', 'id', 'albedo', 'roughness', 'metallic', 'emission', 'texture']);
export const CHANNEL_MAP_LIMITS = Object.freeze({ highParts: 64, materialSlots: 256 });
export const DEFAULT_MATERIAL = Object.freeze({ color: Object.freeze([0.8, 0.8, 0.8]), roughness: 0.5, metallic: 0, emissionColor: Object.freeze([0, 0, 0]) });

const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;
const ID_SATURATION = 0.65;
const ID_VALUE = 0.95;
const NO_HIT_BYTES = Object.freeze([0, 0, 0]);

/** The flat colour of the `index`-th part or material slot, as three bytes: golden-ratio hues, so any count stays distinct. */
export function idColor(index) {
  const hue = ((index * GOLDEN_RATIO_CONJUGATE) % 1) * 6;
  const sector = Math.floor(hue);
  const fraction = hue - sector;
  const low = ID_VALUE * (1 - ID_SATURATION);
  const falling = ID_VALUE * (1 - ID_SATURATION * fraction);
  const rising = ID_VALUE * (1 - ID_SATURATION * (1 - fraction));
  const channels = [[ID_VALUE, rising, low], [falling, ID_VALUE, low], [low, ID_VALUE, rising], [low, falling, ID_VALUE], [rising, low, ID_VALUE], [ID_VALUE, low, falling]][sector];
  return channels.map(value => Math.round(value * 255));
}

function unitTriple(value, label, allowAbove = false) {
  const valid = Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0 && (allowAbove || item <= 1));
  if (!valid) throw invalidField(label, value, 'three numbers from 0 to 1, such as [0.8, 0.2, 0.1] (linear)');
  return value;
}

function checkedMaterial(material, label) {
  if (typeof material !== 'object' || material === null || Array.isArray(material)) {
    throw invalidField(label, material, 'an object such as { "color": [0.8, 0.2, 0.1], "roughness": 0.4, "metallic": 0, "emissionColor": [0, 0, 0] }');
  }
  return {
    color: unitTriple(material.color ?? DEFAULT_MATERIAL.color, `${label}.color`),
    roughness: numberInRange(material.roughness ?? DEFAULT_MATERIAL.roughness, [0, 1], `${label}.roughness`),
    metallic: numberInRange(material.metallic ?? DEFAULT_MATERIAL.metallic, [0, 1], `${label}.metallic`),
    emissionColor: unitTriple(material.emissionColor ?? DEFAULT_MATERIAL.emissionColor, `${label}.emissionColor`),
  };
}

function checkedMaterials(part, triangleCount, label) {
  if (part.material !== undefined && part.materials !== undefined) {
    throw invalidField(`${label}.material`, 'material and materials together', 'either one `material`, or `materials` with `triangleMaterials`, not both');
  }
  if (part.materials === undefined) {
    return { materials: [checkedMaterial(part.material ?? {}, `${label}.material`)], slotOfTriangle: null };
  }
  const slots = part.materials;
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > CHANNEL_MAP_LIMITS.materialSlots) {
    throw invalidField(`${label}.materials`, slots, `a list of 1 to ${CHANNEL_MAP_LIMITS.materialSlots} materials`);
  }
  const slotOfTriangle = part.triangleMaterials;
  if (!slotOfTriangle || slotOfTriangle.length !== triangleCount) {
    throw invalidField(`${label}.triangleMaterials`, slotOfTriangle?.length ?? slotOfTriangle, `one material slot number for each of the ${triangleCount} triangles`);
  }
  for (const slot of slotOfTriangle) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= slots.length) {
      throw invalidField(`${label}.triangleMaterials`, slot, `a whole number from 0 to ${slots.length - 1} (an index into materials)`);
    }
  }
  return { materials: slots.map((slot, index) => checkedMaterial(slot, `${label}.materials[${index}]`)), slotOfTriangle };
}

function colorStride(colors, vertexCount, label) {
  if (colors === undefined) return 0;
  if (!colors || typeof colors.length !== 'number') throw invalidField(label, colors, 'a Float32Array of 3 (rgb) or 4 (rgba) linear numbers per vertex');
  if (colors.length === vertexCount * 3) return 3;
  if (colors.length === vertexCount * 4) return 4;
  throw invalidField(label, colors.length, `${vertexCount * 3} (rgb) or ${vertexCount * 4} (rgba) numbers for the ${vertexCount} vertices`);
}

// The kept triangles are the original ones in order minus the degenerate ones, so one forward walk maps them back.
function originalTriangles(corners, keptCorners) {
  const original = new Int32Array(keptCorners.length / 3);
  let triangle = 0;
  for (let kept = 0; kept < original.length; kept++) {
    while (!sameTriangle(corners, triangle, keptCorners, kept)) triangle++;
    original[kept] = triangle++;
  }
  return original;
}

function sameTriangle(left, leftTriangle, right, rightTriangle) {
  for (let corner = 0; corner < 3; corner++) {
    if (left[leftTriangle * 3 + corner] !== right[rightTriangle * 3 + corner]) return false;
  }
  return true;
}

function preparedPart(part, partNumber) {
  const label = `highMeshes[${partNumber}]`;
  const corners = triangleCorners(part);
  const { surface, index } = createSurfaceIndex(part, corners);
  const vertexCount = part.positions.length / 3;
  const stride = colorStride(part.colors, vertexCount, `${label}.colors`);
  const { materials, slotOfTriangle } = checkedMaterials(part, Math.floor(corners.length / 3), label);
  const triangleOf = originalTriangles(corners, surface.indices);
  const texture = checkedTexture(part, label, vertexCount);
  return { part, surface, index, stride, texture, materials, slotOfTriangle, triangleOf, normals: triangleNormals(part.positions, surface.indices) };
}

function checkedHighParts(highMeshes) {
  const parts = Array.isArray(highMeshes) ? highMeshes : [highMeshes];
  if (parts.length < 1 || parts.length > CHANNEL_MAP_LIMITS.highParts) {
    throw invalidField('highMeshes', parts.length, `one high mesh or a list of 1 to ${CHANNEL_MAP_LIMITS.highParts} high meshes, each { positions, indices?, colors?, material? }`);
  }
  return parts;
}

function disposeAll(prepared) {
  for (const entry of prepared) entry.index.dispose();
}

function checkedMapNames(names) {
  const list = Array.isArray(names) ? names : [names];
  if (list.length < 1 || list.some(name => !CHANNEL_MAP_NAMES.includes(name))) {
    throw invalidField('maps', names, `one of ${CHANNEL_MAP_NAMES.join(', ')}, or a list of them`);
  }
  return [...new Set(list)];
}

function checkedPair(value, label, fallback) {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite) || !(value[0] < value[1]) || Math.max(Math.abs(value[0]), Math.abs(value[1])) > 1e9) {
    throw invalidField(label, value, 'two numbers [lowest, highest] of metres with lowest < highest, such as [-0.1, 0.1]');
  }
  return value;
}

function checkedBounds(bounds, fallback) {
  if (bounds === undefined) return fallback;
  const valid = bounds && [bounds.min, bounds.max].every(corner => Array.isArray(corner) && corner.length === 3 && corner.every(Number.isFinite))
    && bounds.min.every((value, axis) => value < bounds.max[axis]);
  if (!valid) throw invalidField('positionBounds', bounds, 'an object { min: [x, y, z], max: [x, y, z] } with min below max on every axis, in metres');
  return bounds;
}

function lowBounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[offset + axis]);
      max[axis] = Math.max(max[axis], positions[offset + axis]);
    }
  }
  const padded = max.map((value, axis) => (value > min[axis] ? value : min[axis] + 1));
  return { min, max: padded };
}

function checkedSettings(low, options) {
  const resolution = integerInRange(options.resolution ?? 512, MESH_MAP_LIMITS.resolution, 'resolution');
  if (options.cage !== undefined) numberInRange(options.cage, [1e-9, 1e9], 'cage');
  if (options.rayDistance !== undefined) numberInRange(options.rayDistance, [1e-9, 1e9], 'rayDistance');
  const bleed = integerInRange(options.bleed ?? 0, MESH_MAP_LIMITS.bleed, 'bleed');
  const cage = options.cage ?? meshExtent(low.positions) * 0.1;
  const reach = options.rayDistance === undefined ? cage * 2 : cage + options.rayDistance;
  const idBy = options.idBy ?? 'part';
  if (idBy !== 'part' && idBy !== 'material') throw invalidField('idBy', idBy, '"part" (one colour per high mesh) or "material" (one per material slot)');
  return {
    resolution, bleed, cage, reach, idBy,
    heightRange: checkedPair(options.heightRange, 'heightRange', [-cage, cage]),
    positionBounds: checkedBounds(options.positionBounds, lowBounds(low.positions)),
  };
}

function barycentricAt(point, positions, corners, triangle) {
  const [first, second, third] = [0, 1, 2].map(corner => corners[triangle * 3 + corner] * 3);
  const edgeOne = [0, 1, 2].map(axis => positions[second + axis] - positions[first + axis]);
  const edgeTwo = [0, 1, 2].map(axis => positions[third + axis] - positions[first + axis]);
  const toPoint = [0, 1, 2].map(axis => point[axis] - positions[first + axis]);
  const dot = (left, right) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  const oneOne = dot(edgeOne, edgeOne);
  const oneTwo = dot(edgeOne, edgeTwo);
  const twoTwo = dot(edgeTwo, edgeTwo);
  const pointOne = dot(toPoint, edgeOne);
  const pointTwo = dot(toPoint, edgeTwo);
  const denominator = oneOne * twoTwo - oneTwo * oneTwo;
  const weightSecond = (twoTwo * pointOne - oneTwo * pointTwo) / denominator;
  const weightThird = (oneOne * pointTwo - oneTwo * pointOne) / denominator;
  return [1 - weightSecond - weightThird, weightSecond, weightThird];
}

function hitColor(entry, hit, point) {
  const slot = entry.slotOfTriangle ? entry.slotOfTriangle[entry.triangleOf[hit.triangle]] : 0;
  const material = entry.materials[slot];
  if (!entry.stride) return { material, slot, color: material.color };
  const weights = barycentricAt(point, entry.part.positions, entry.surface.indices, hit.triangle);
  const color = [0, 1, 2].map(channel => {
    let tint = 0;
    for (let corner = 0; corner < 3; corner++) tint += weights[corner] * entry.part.colors[entry.surface.indices[hit.triangle * 3 + corner] * entry.stride + channel];
    return material.color[channel] * Math.min(1, Math.max(0, tint));
  });
  return { material, slot, color };
}

function nearestHit(prepared, origin, direction, reach) {
  let best = null;
  for (let partNumber = 0; partNumber < prepared.length; partNumber++) {
    const found = prepared[partNumber].index.firstHit(origin, direction, reach);
    if (found && (!best || found.distance < best.distance)) best = { ...found, partNumber };
  }
  return best;
}

function slotColorIndexes(prepared) {
  const firstIndex = [];
  let next = 0;
  for (const entry of prepared) {
    firstIndex.push(next);
    next += entry.materials.length;
  }
  return firstIndex;
}

function byteOf(value) {
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

function hitBytes(name, context) {
  const { entry, hit, point, normal, settings, slotStarts } = context;
  const high = [entry.normals[hit.triangle * 3], entry.normals[hit.triangle * 3 + 1], entry.normals[hit.triangle * 3 + 2]];
  if (name === 'objectNormal') {
    // A high face seen from behind is flipped to face the low surface, like the tangent space bake.
    const facing = high[0] * normal[0] + high[1] * normal[1] + high[2] * normal[2] < 0 ? -1 : 1;
    return high.map(value => byteOf(0.5 + 0.5 * facing * value));
  }
  if (name === 'height') {
    const [lowest, highest] = settings.heightRange;
    const above = settings.cage - hit.distance;
    return Array(3).fill(byteOf((above - lowest) / (highest - lowest)));
  }
  if (name === 'position') {
    const { min, max } = settings.positionBounds;
    return point.map((value, axis) => byteOf((value - min[axis]) / (max[axis] - min[axis])));
  }
  if (name === 'texture' && entry.texture) {
    const weights = barycentricAt(point, entry.part.positions, entry.surface.indices, hit.triangle);
    const [u, v] = interpolatedUv(entry.texture.uvs, entry.surface.indices, hit.triangle, weights);
    return sampleTexture(entry.texture, u, v);
  }
  const detail = hitColor(entry, hit, point);
  if (name === 'id') return idColor(settings.idBy === 'part' ? hit.partNumber : slotStarts[hit.partNumber] + detail.slot);
  if (name === 'albedo' || name === 'texture') return detail.color.map(linearToSrgbByte);
  if (name === 'emission') return detail.material.emissionColor.map(linearToSrgbByte);
  return Array(3).fill(byteOf(detail.material[name]));
}

function missBytes(name, context) {
  const { normal, point, settings } = context;
  if (name === 'objectNormal') return normal.map(value => byteOf(0.5 + 0.5 * value));
  if (name === 'height') {
    const [lowest, highest] = settings.heightRange;
    return Array(3).fill(byteOf(-lowest / (highest - lowest)));
  }
  if (name === 'position') {
    const { min, max } = settings.positionBounds;
    return point.map((value, axis) => byteOf((value - min[axis]) / (max[axis] - min[axis])));
  }
  return NO_HIT_BYTES;
}

// Texels outside the UV islands (and covered ones with no usable low normal): the flat normal, height 0 and black.
function emptyMap(name, texelCount, settings) {
  const data = new Uint8ClampedArray(texelCount * 4);
  const [lowest, highest] = settings.heightRange;
  const rest = name === 'objectNormal' ? [128, 128, 255] : name === 'height' ? Array(3).fill(byteOf(-lowest / (highest - lowest))) : NO_HIT_BYTES;
  for (let texel = 0; texel < texelCount; texel++) data.set([...rest, 255], texel * 4);
  return data;
}

function lowNormalAt(normals, triangle) {
  return [normals[triangle * 3], normals[triangle * 3 + 1], normals[triangle * 3 + 2]];
}

function castAndWrite({ surface, lowNormals, prepared, names, settings, outputs }) {
  const slotStarts = slotColorIndexes(prepared);
  const texelCount = settings.resolution * settings.resolution;
  for (let texel = 0; texel < texelCount; texel++) {
    const triangle = surface.triangleOf[texel];
    if (triangle < 0) continue;
    const normal = lowNormalAt(lowNormals, triangle);
    if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) continue;
    const point = [0, 1, 2].map(axis => surface.points[texel * 3 + axis]);
    const origin = point.map((value, axis) => value + normal[axis] * settings.cage);
    const hit = nearestHit(prepared, origin, normal.map(value => -value), settings.reach);
    const hitPoint = hit ? origin.map((value, axis) => value - normal[axis] * hit.distance) : point;
    for (const name of names) {
      const context = { entry: hit && prepared[hit.partNumber], hit, point: hitPoint, normal, settings, slotStarts };
      const bytes = hit ? hitBytes(name, context) : missBytes(name, { ...context, point });
      outputs[name].set(bytes.length === 4 ? bytes : [...bytes, 255], texel * 4);
    }
  }
}

/**
 * Bakes several maps of `highMeshes` (one mesh or a list of up to 64) onto `lowGeometry` in one pass, as `{ [name]: { width,
 * height, data } }` RGBA maps, row 0 at v = 0. `maps` is a name or a list of: objectNormal, height, position, id, albedo,
 * roughness, metallic, emission, texture. A high mesh is `{ positions, indices?, uvs?, texture?, colors?, material? }`; `texture` is `{ width, height, data }` (rgba bytes, row 0 at v = 0) read at the hit point through the mesh's own `uvs`: `colors` is an optional
 * Float32Array of linear rgb or rgba per vertex that multiplies the albedo; `material` is `{ color: [r, g, b], roughness,
 * metallic, emissionColor: [r, g, b] }` in linear 0 to 1 (defaults grey 0.8, roughness 0.5, metallic 0, no emission); a
 * mesh with several materials passes `materials` (a list) and `triangleMaterials` (a slot number for each triangle)
 * instead. Albedo and emission are written sRGB encoded, the rest as a grey value. Options: resolution (1 to 2048, 512),
 * cage, rayDistance and bleed as for bakeHighToLowNormalMap, heightRange ([lowest, highest] metres mapped to 0..1,
 * default [-cage, cage]), positionBounds ({ min, max } of the position map, default the bounding box of the low mesh) and
 * idBy ("part" or "material", default "part"). Throws, with what to pass instead, on a value out of range.
 */
export function bakeHighMeshMaps(lowGeometry, highMeshes, maps, options = {}) {
  const names = checkedMapNames(maps);
  const settings = checkedSettings(lowGeometry, options);
  const parts = checkedHighParts(highMeshes);
  if (names.includes('texture') && !parts.some(part => part.texture !== undefined)) {
    throw invalidField('highMeshes', 'no mesh with a texture', 'at least one high mesh { positions, uvs, texture: { width, height, data } } when maps includes "texture"');
  }
  const surface = prepareSurface(lowGeometry, names[0], { resolution: settings.resolution });
  checkRayWork(surface.triangleOf.reduce((count, triangle) => count + (triangle >= 0 ? 1 : 0), 0), parts.length);
  const prepared = [];
  const outputs = {};
  try {
    parts.forEach((part, partNumber) => prepared.push(preparedPart(part, partNumber)));
    const texelCount = settings.resolution * settings.resolution;
    for (const name of names) outputs[name] = emptyMap(name, texelCount, settings);
    castAndWrite({ surface, lowNormals: triangleNormals(lowGeometry.positions, surface.corners), prepared, names, settings, outputs });
  } finally {
    disposeAll(prepared);
  }
  const result = {};
  for (const name of names) {
    bleedIslandEdges(outputs[name], surface.triangleOf, settings.resolution, settings.bleed);
    result[name] = Object.freeze({ width: settings.resolution, height: settings.resolution, data: outputs[name] });
  }
  return Object.freeze(result);
}

/** One map of `bakeHighMeshMaps`, as `{ width, height, data }`. */
export function bakeHighMeshMap(lowGeometry, highMeshes, name, options = {}) {
  return bakeHighMeshMaps(lowGeometry, highMeshes, [name], options)[name];
}
