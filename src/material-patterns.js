import { MATERIAL_PATTERN_TYPES, MATERIAL_MAPPINGS } from './material-name-lists.js';
import { bakeMaterialGraph, graphBaseOutputs, graphImageData, graphMeshMapNames, graphPaintSettings, graphSurfaceSettings, graphVertexGroupNames, MESH_MAP_KEY_PREFIX, normalizeMaterialGraph, paintMapKey, surfaceMapKey } from './material-graph.js';
import { bakeMaterialLayerStack, normalizeMaterialLayerStack, stackBaseOutputs, stackImageData, stackMeshMapNames, stackPaintSettings, stackSurfaceSettings, stackVertexGroupNames } from './material-stack.js';
import { meshMapForGeometry } from './mesh-map-bake.js';
import { requireSurfaceUvs, surfaceMap } from './material-surface-map.js';
import { checkPaintWork, paintMap, requirePaintUvs } from './paint-map.js';
import { vertexGroupMap } from './material-vertex-group-map.js';
import { forEachDeferring, kernelKey, runKernel } from './kernel-offload.js';
import { sampleFoliagePattern } from './procedural-scene-primitives.js';

// Procedural surface patterns for recipe materials: seeded, tileable and baked on the CPU into the same texture
// descriptors a loaded material uses. Texture coordinates run 0 to 1 and every noise is periodic over that square, so
// a pattern repeats without a visible seam. Directional patterns (wood, planks, brushed metal) run along V.

import { hashCell, wrapCell, smoothStep, clampUnit, linearToSrgbByte, createImage, normalMapFromHeights, gradientNoise, fractalNoise, ridgedNoise, cellularNoise } from './material-texture-kit.js';
export { gradientNoise, fractalNoise, ridgedNoise, cellularNoise };


function unitHash(cellX, cellY, seed) {
  return hashCell(cellX, cellY, seed) / 4294967296;
}

/** Laid-out courses of blocks with a running bond: which block a point is in and how far it is from the joint. */
function blockLayout(positionU, positionV, columns, rows, jointWidth, offset) {
  const scaledV = positionV * rows;
  const row = Math.floor(scaledV);
  const scaledU = positionU * columns + (row % 2 === 1 ? offset : 0);
  const column = Math.floor(scaledU);
  const fractionU = scaledU - column;
  const fractionV = scaledV - row;
  const jointU = Math.min(fractionU, 1 - fractionU) / columns;
  const jointV = Math.min(fractionV, 1 - fractionV) / rows;
  const edge = Math.min(jointU, jointV);
  return { row, column: wrapCell(column, columns), body: smoothStep(jointWidth * 0.5, jointWidth * 1.5, edge) };
}

function woodGrain(positionU, positionV, seed, rings) {
  // Long, gentle waves: real grain drifts sideways far less than it runs along the board.
  const warp = fractalNoise(positionU, positionV, 2, 1, seed, 3) * 1.6;
  const ringPosition = positionU * rings + warp;
  const ring = ringPosition - Math.floor(ringPosition);
  // Slow growth across the ring, then a quick dark edge, softened so it does not read as a drawn line.
  const earlyLate = ring < 0.85 ? ring / 0.85 : (1 - ring) / 0.15;
  const fibre = fractalNoise(positionU, positionV, 128, 2, seed + 7, 3) * 0.5 + 0.5;
  const pore = fractalNoise(positionU, positionV, 256, 8, seed + 11, 2) * 0.5 + 0.5;
  return { tone: clampUnit(earlyLate * 0.45 + fibre * 0.4 + pore * 0.15), fibre };
}

// Each sampler returns tone (0 picks the first colour, 1 the second), height, roughness and metal, all 0 to 1.
const PATTERN_SAMPLERS = {
  noise(positionU, positionV, seed, count) {
    const value = fractalNoise(positionU, positionV, count, count, seed, 6) * 0.5 + 0.5;
    return { tone: smoothStep(0.25, 0.75, value), height: value, roughness: 0.75 + value * 0.25, metal: 1 };
  },
  wood(positionU, positionV, seed, count) {
    const { tone, fibre } = woodGrain(positionU, positionV, seed, count);
    return { tone, height: tone * 0.5 + fibre * 0.5, roughness: 0.75 + (1 - tone) * 0.25, metal: 1 };
  },
  planks(positionU, positionV, seed, count) {
    const scaled = positionU * count;
    const plank = Math.floor(scaled);
    const fraction = scaled - plank;
    const stagger = unitHash(plank, 0, seed);
    const length = positionV + stagger;
    const endJoint = Math.min(length - Math.floor(length), 1 - (length - Math.floor(length)));
    const edge = Math.min(Math.min(fraction, 1 - fraction) / count, endJoint);
    const body = smoothStep(0.0015, 0.005, edge);
    const shift = unitHash(wrapCell(plank, count), 1, seed);
    const { tone, fibre } = woodGrain(positionU, wrapUnit(positionV + shift), seed + wrapCell(plank, count) * 17, 12);
    const plankTone = clampUnit(tone * 0.8 + unitHash(wrapCell(plank, count), 2, seed) * 0.2);
    return { tone: plankTone * body, height: (0.55 + fibre * 0.25) * body, roughness: 0.75 + (1 - plankTone) * 0.2 + (1 - body) * 0.05, metal: 1 };
  },
  bricks(positionU, positionV, seed, count) {
    const rows = count * 2;
    const { row, column, body } = blockLayout(positionU, positionV, count, rows, 0.006, 0.5);
    const shade = unitHash(column, wrapCell(row, rows), seed);
    const surface = fractalNoise(positionU, positionV, 24, 24, seed + 3, 4) * 0.5 + 0.5;
    const tone = clampUnit(shade * 0.6 + surface * 0.4);
    return { tone, joint: 1 - body, height: body * (0.75 + surface * 0.25), roughness: 0.85 + surface * 0.15, metal: 1 };
  },
  tiles(positionU, positionV, seed, count) {
    const { row, column, body } = blockLayout(positionU, positionV, count, count, 0.004, 0);
    const shade = unitHash(column, wrapCell(row, count), seed);
    const surface = fractalNoise(positionU, positionV, 8, 8, seed + 5, 3) * 0.5 + 0.5;
    const tone = clampUnit(0.75 + shade * 0.2 + surface * 0.05);
    return { tone: tone * body, height: body * (0.9 + surface * 0.1), roughness: body > 0.5 ? 0.45 + surface * 0.15 : 1, metal: 1 };
  },
  marble(positionU, positionV, seed, count) {
    const cloud = fractalNoise(positionU, positionV, count, count, seed, 5) * 0.5 + 0.5;
    const veins = ridgedNoise(positionU, positionV, count, count, seed + 11, 4);
    const vein = smoothStep(0.72, 0.95, veins);
    return { tone: clampUnit(0.75 + cloud * 0.25 - vein), height: 0.5, roughness: 0.3 + vein * 0.2, metal: 1 };
  },
  stone(positionU, positionV, seed, count) {
    const ridges = ridgedNoise(positionU, positionV, count, count, seed, 5);
    const { nearest, second } = cellularNoise(positionU, positionV, count * 2, seed + 9);
    const crack = smoothStep(0, 0.07, second - nearest);
    const value = clampUnit(ridges * 0.8 + 0.1);
    return { tone: value * (0.6 + crack * 0.4), height: value * 0.7 + crack * 0.3, roughness: 0.85 + (1 - value) * 0.15, metal: 1 };
  },
  concrete(positionU, positionV, seed, count) {
    const cloud = fractalNoise(positionU, positionV, count, count, seed, 6) * 0.5 + 0.5;
    const { nearest } = cellularNoise(positionU, positionV, count * 16, seed + 13);
    const pit = smoothStep(0.02, 0.12, nearest);
    return { tone: clampUnit(cloud * 0.9 + 0.05) * (0.7 + pit * 0.3), height: 0.5 + (pit - 1) * 0.4 + cloud * 0.1, roughness: 0.85 + cloud * 0.15, metal: 1 };
  },
  metal(positionU, positionV, seed, count) {
    const streak = fractalNoise(positionU, positionV, count * 16, 2, seed, 4) * 0.5 + 0.5;
    const blotch = fractalNoise(positionU, positionV, 4, 4, seed + 3, 3) * 0.5 + 0.5;
    return { tone: clampUnit(streak * 0.7 + blotch * 0.3), height: streak * 0.25, roughness: 0.55 + streak * 0.35 + blotch * 0.1, metal: 1 };
  },
  rust(positionU, positionV, seed, count) {
    const patches = fractalNoise(positionU, positionV, count, count, seed, 6) * 0.5 + 0.5;
    const flakes = fractalNoise(positionU, positionV, count * 16, count * 16, seed + 3, 3) * 0.5 + 0.5;
    const rusted = smoothStep(0.42, 0.58, patches + (flakes - 0.5) * 0.15);
    return { tone: rusted * (0.5 + flakes * 0.5), height: rusted * (0.4 + flakes * 0.6), roughness: 0.45 + rusted * 0.55, metal: 1 - rusted };
  },
  fabric(positionU, positionV, seed, count) {
    const threads = count * 16;
    const warpThread = Math.sin(positionU * threads * Math.PI * 2) * 0.5 + 0.5;
    const weftThread = Math.sin(positionV * threads * Math.PI * 2) * 0.5 + 0.5;
    const cell = Math.floor(positionU * threads) + Math.floor(positionV * threads);
    const over = cell % 2 === 0 ? warpThread : weftThread;
    const slub = fractalNoise(positionU, positionV, 16, 16, seed, 3) * 0.5 + 0.5;
    return { tone: clampUnit(over * 0.5 + slub * 0.5), height: over, roughness: 0.9 + slub * 0.1, metal: 1 };
  },
  foliage: sampleFoliagePattern,
};

function wrapUnit(value) {
  return value - Math.floor(value);
}

// Colours are linear RGB, as recipe colours are. `size` is metres per repeat of the texture.
const PATTERN_DEFAULTS = {
  noise: { colors: [[0.2, 0.2, 0.2], [0.7, 0.7, 0.7]], size: 1, count: 4, bump: 0.5 },
  wood: { colors: [[0.16, 0.07, 0.025], [0.5, 0.27, 0.11]], size: 0.6, count: 12, bump: 0.4 },
  planks: { colors: [[0.12, 0.055, 0.02], [0.46, 0.25, 0.1]], size: 1, count: 6, bump: 0.8 },
  bricks: { colors: [[0.33, 0.1, 0.06], [0.52, 0.2, 0.12], [0.45, 0.42, 0.38]], size: 1, count: 4, bump: 1 },
  tiles: { colors: [[0.32, 0.32, 0.31], [0.75, 0.75, 0.72]], size: 1, count: 4, bump: 0.8 },
  marble: { colors: [[0.2, 0.2, 0.22], [0.85, 0.84, 0.82]], size: 1, count: 3, bump: 0 },
  stone: { colors: [[0.09, 0.085, 0.08], [0.42, 0.4, 0.37]], size: 1.5, count: 4, bump: 1.4 },
  concrete: { colors: [[0.24, 0.24, 0.23], [0.5, 0.5, 0.48]], size: 2, count: 4, bump: 0.4 },
  metal: { colors: [[0.5, 0.5, 0.52], [0.8, 0.8, 0.82]], size: 0.5, count: 4, bump: 0.15 },
  rust: { colors: [[0.55, 0.55, 0.56], [0.22, 0.07, 0.025]], size: 1, count: 4, bump: 0.7 },
  fabric: { colors: [[0.2, 0.2, 0.25], [0.45, 0.45, 0.55]], size: 0.25, count: 4, bump: 0.5 },
  foliage: { colors: [[0.08, 0.24, 0.06], [0.22, 0.44, 0.12]], size: 1, count: 8, bump: 0.6 },
};

const RESOLUTIONS = [256, 512, 1024];
const MAX_COUNT = 64;

const GRAPH_TYPE = 'graph';
const LAYERS_TYPE = 'layers';
const GRAPH_DEFAULTS = { size: 1, bump: 1 };
const GRAPH_ONLY_FIELDS = ['colors', 'count', 'seed'];

function patternError(message) {
  return new RangeError(`Material pattern ${message}`);
}

function checkedColors(value, type) {
  const fieldHint = 'colors must be two linear RGB colours from 0 to 1 (three for bricks: the third is the mortar)';
  const expected = PATTERN_DEFAULTS[type].colors.length;
  if (Array.isArray(value) && value.length === 3 && expected === 2) throw patternError(`colors must be two linear RGB colours from 0 to 1: ${type} takes no third, only bricks does (the mortar)`);
  if (!Array.isArray(value) || (value.length !== 2 && value.length !== expected)) throw patternError(fieldHint);
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 3 || entry.some(component => !Number.isFinite(component) || component < 0 || component > 1)) throw patternError(fieldHint);
  }
  return value.map(entry => [...entry]);
}

function checkedNumber(value, name, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) throw patternError(`${name} must be a number from ${minimum} to ${maximum}.`);
  return value;
}

function normalizeGraphPattern(value, mappingField, { allowBase = false } = {}) {
  for (const field of GRAPH_ONLY_FIELDS) {
    if (value[field] !== undefined) throw patternError(`of type graph does not take ${field}: the graph holds the colours and the noise seeds.`);
  }
  const axis = value.axis ?? 'y';
  if (!['x', 'y', 'z'].includes(axis)) throw patternError('axis must be x, y or z: the object axis the texture V runs along.');
  const resolution = value.resolution ?? 512;
  if (!RESOLUTIONS.includes(resolution)) throw patternError(`resolution must be one of ${RESOLUTIONS.join(', ')}.`);
  const graph = normalizeMaterialGraph(value.graph, resolution);
  if (!allowBase && graphBaseOutputs(graph).length > 0) throw patternError('uses a base node, which reads the imported textures of a placed asset part: put the graph in asset.materials[].pattern or asset.pattern, not on a recipe material.');
  if ((graphVertexGroupNames(graph).length > 0 || graphMeshMapNames(graph).length > 0 || graphSurfaceSettings(graph).length > 0 || graphPaintSettings(graph).length > 0) && mappingField.mapping !== 'uv') {
    throw patternError('uses a vertexGroup node, a meshMap node, a surface node or a paint node, which reads the mesh in UV space: set "mapping": "uv" on the pattern (the mesh needs UVs, for example from a uv_project edit).');
  }
  checkPaintWork(graphPaintSettings(graph), resolution);
  return {
    type: GRAPH_TYPE,
    graph,
    size: checkedNumber(value.size ?? GRAPH_DEFAULTS.size, 'size', 0.01, 100),
    bump: checkedNumber(value.bump ?? GRAPH_DEFAULTS.bump, 'bump', 0, 4),
    axis,
    resolution,
    ...mappingField,
  };
}

function normalizeLayersPattern(value, mappingField, options = {}) {
  const { allowBase = false } = options;
  for (const field of GRAPH_ONLY_FIELDS) {
    if (value[field] !== undefined) throw patternError(`of type layers does not take ${field}: each layer holds its own colours and pattern fields.`);
  }
  if (value.graph !== undefined) throw patternError('of type layers does not take graph: pass graphs inside each layer.');
  const axis = value.axis ?? 'y';
  if (!['x', 'y', 'z'].includes(axis)) throw patternError('axis must be x, y or z: the object axis the texture V runs along.');
  const resolution = value.resolution ?? 512;
  if (!RESOLUTIONS.includes(resolution)) throw patternError(`resolution must be one of ${RESOLUTIONS.join(', ')}.`);
  const layers = normalizeMaterialLayerStack(value.layers, resolution, preset => normalizeMaterialPattern({ resolution, ...preset }, options));
  if (!allowBase && stackBaseOutputs(layers).length > 0) throw patternError('uses a base node, which reads the imported textures of a placed asset part: put the graph in asset.materials[].pattern or asset.pattern, not on a recipe material.');
  if ((stackVertexGroupNames(layers).length > 0 || stackMeshMapNames(layers).length > 0 || stackSurfaceSettings(layers).length > 0 || stackPaintSettings(layers).length > 0) && mappingField.mapping !== 'uv') {
    throw patternError('uses a vertexGroup node, a meshMap node, a surface node or a paint node, which reads the mesh in UV space: set "mapping": "uv" on the pattern (the mesh needs UVs, for example from a uv_project edit).');
  }
  checkPaintWork(stackPaintSettings(layers), resolution);
  return {
    type: LAYERS_TYPE,
    layers,
    size: checkedNumber(value.size ?? GRAPH_DEFAULTS.size, 'size', 0.01, 100),
    bump: checkedNumber(value.bump ?? GRAPH_DEFAULTS.bump, 'bump', 0, 4),
    axis,
    resolution,
    ...mappingField,
  };
}

/** Validate a recipe pattern and fill in its defaults. A normalized pattern normalizes to itself. */
export function normalizeMaterialPattern(value, options = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw patternError(`must be an object such as { "type": "wood" }. Types: ${MATERIAL_PATTERN_TYPES.join(', ')}.`);
  const known = ['type', 'colors', 'size', 'count', 'bump', 'seed', 'axis', 'resolution', 'mapping', 'graph', 'layers'];
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) throw patternError(`does not take ${key}. Fields: ${known.join(', ')}.`);
  }
  const mapping = value.mapping ?? 'box';
  if (!MATERIAL_MAPPINGS.includes(mapping)) throw patternError(`mapping must be one of ${MATERIAL_MAPPINGS.join(', ')}: box projects along the object axes, uv follows the geometry's UVs.`);
  // Box mapping is the default, so a preset that does not ask for UVs keeps exactly the shape it always had.
  const mappingField = mapping === 'uv' ? { mapping } : {};
  if (value.type === GRAPH_TYPE) return normalizeGraphPattern(value, mappingField, options);
  if (value.type === LAYERS_TYPE) return normalizeLayersPattern(value, mappingField, options);
  if (value.graph !== undefined) throw patternError('does not take graph unless its type is graph.');
  if (value.layers !== undefined) throw patternError('does not take layers unless its type is layers.');
  if (!Object.hasOwn(PATTERN_DEFAULTS, value.type ?? '')) throw patternError(`type must be one of ${MATERIAL_PATTERN_TYPES.join(', ')}.`);
  const defaults = PATTERN_DEFAULTS[value.type];
  const count = value.count ?? defaults.count;
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) throw patternError(`count must be a whole number from 1 to ${MAX_COUNT}.`);
  const seed = value.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0x7fffffff) throw patternError('seed must be a nonnegative whole number.');
  const axis = value.axis ?? 'y';
  if (!['x', 'y', 'z'].includes(axis)) throw patternError('axis must be x, y or z: the object axis the grain runs along.');
  const resolution = value.resolution ?? 512;
  if (!RESOLUTIONS.includes(resolution)) throw patternError(`resolution must be one of ${RESOLUTIONS.join(', ')}.`);
  return {
    type: value.type,
    colors: value.colors === undefined ? defaults.colors.map(entry => [...entry]) : checkedColors(value.colors, value.type),
    size: checkedNumber(value.size ?? defaults.size, 'size', 0.01, 100),
    count,
    bump: checkedNumber(value.bump ?? defaults.bump, 'bump', 0, 4),
    seed,
    axis,
    resolution,
    ...mappingField,
  };
}

/** Validates and applies `material.pattern` or `material.layers` onto a resolved recipe material; returns true when graph opacity is present. */
export function applyRecipePattern(value, result, invalidField) {
  if (value.layers !== undefined && value.pattern !== undefined) {
    throw invalidField('layers', value.layers, 'omitted when pattern is set; pass either layers or pattern');
  }
  const input = value.layers !== undefined ? { type: LAYERS_TYPE, layers: value.layers } : value.pattern;
  const allowFoliageTag = result.tag === 'foliage' && input?.type === 'foliage';
  if (result.tag !== 'surface' && !allowFoliageTag) {
    throw invalidField('pattern', input?.type, 'a material with the surface tag; remove pattern or set tag to surface');
  }
  result.pattern = normalizeMaterialPattern(input);
  if (result.pattern.type === GRAPH_TYPE) {
    for (const field of ['metallic', 'roughness', 'emission']) {
      if (value[field] === undefined && Object.hasOwn(result.pattern.graph, field)) result[field] = 1;
    }
    for (const field of ['clearcoat', 'transmission']) {
      if (Object.hasOwn(result.pattern.graph, field)) result[field] = 1;
    }
    return Object.hasOwn(result.pattern.graph, 'opacity');
  }
  if (result.pattern.type === LAYERS_TYPE) {
    if (value.metallic === undefined) result.metallic = 1;
    if (value.roughness === undefined) result.roughness = 1;
  }
  return false;
}


function samplePresetPattern(pattern, positionU, positionV) {
  const sampler = PATTERN_SAMPLERS[pattern.type];
  const sample = sampler(positionU, positionV, pattern.seed, pattern.count);
  const [firstColor, secondColor, jointColor] = pattern.colors;
  const tone = clampUnit(sample.tone);
  const joint = jointColor ? sample.joint ?? 0 : 0;
  const channelColor = channel => {
    const body = firstColor[channel] + (secondColor[channel] - firstColor[channel]) * tone;
    return joint > 0 ? body + (jointColor[channel] - body) * joint : body;
  };
  return {
    red: channelColor(0),
    green: channelColor(1),
    blue: channelColor(2),
    height: sample.height,
    roughness: sample.roughness,
    metal: sample.metal,
  };
}

/** Bake a normalized pattern into { map, normalMap, metallicRoughnessMap } texture descriptors. Deterministic. */
export function bakeMaterialPattern(pattern, images, groups) {
  const placement = {
    boxMapScale: pattern.mapping === 'uv' ? 0 : 1 / pattern.size,
    boxMapAxis: ['x', 'y', 'z'].indexOf(pattern.axis),
  };
  if (pattern.type === GRAPH_TYPE) return { ...bakeMaterialGraph(pattern.graph, pattern, images, groups), ...placement };
  if (pattern.type === LAYERS_TYPE) return { ...bakeMaterialLayerStack(pattern.layers, pattern, images, groups, samplePresetPattern), ...placement };
  const { resolution, type, seed, count, colors, bump } = pattern;
  if (!Object.hasOwn(PATTERN_SAMPLERS, type)) throw patternError(`type must be one of ${MATERIAL_PATTERN_TYPES.join(', ')}.`);
  const sampler = PATTERN_SAMPLERS[type];
  const pixelCount = resolution * resolution;
  const heights = new Float32Array(pixelCount);
  const colorData = new Uint8ClampedArray(pixelCount * 4);
  const surfaceData = new Uint8ClampedArray(pixelCount * 4);
  const [firstColor, secondColor, jointColor] = colors;
  for (let row = 0; row < resolution; row++) {
    for (let column = 0; column < resolution; column++) {
      const pixel = row * resolution + column;
      const sample = sampler((column + 0.5) / resolution, (row + 0.5) / resolution, seed, count);
      heights[pixel] = sample.height;
      const tone = clampUnit(sample.tone);
      // Bricks have a third colour for the mortar.
      const joint = jointColor ? sample.joint ?? 0 : 0;
      const offset = pixel * 4;
      for (let channel = 0; channel < 3; channel++) {
        const body = firstColor[channel] + (secondColor[channel] - firstColor[channel]) * tone;
        colorData[offset + channel] = linearToSrgbByte(joint > 0 ? body + (jointColor[channel] - body) * joint : body);
      }
      colorData[offset + 3] = sample.alpha === undefined ? 255 : Math.round(clampUnit(sample.alpha) * 255);
      surfaceData[offset] = 255;
      surfaceData[offset + 1] = Math.round(clampUnit(sample.roughness) * 255);
      surfaceData[offset + 2] = Math.round(clampUnit(sample.metal) * 255);
      surfaceData[offset + 3] = 255;
    }
  }
  const normalData = normalMapFromHeights(heights, resolution, bump);
  return {
    map: { image: createImage(colorData, resolution, resolution), colorSpace: 'srgb' },
    normalMap: { image: createImage(normalData, resolution, resolution), colorSpace: 'linear' },
    metallicRoughnessMap: { image: createImage(surfaceData, resolution, resolution), colorSpace: 'linear' },
    ...placement,
  };
}

const bakedPatterns = new Map();
const MAX_BAKED_PATTERNS = 32;
// The renderer reads these fields for every part on every update, so a pattern object remembers its result. It also
// keeps the same descriptors alive for as long as a material holds them, because a renderer rejects changed textures.
const bakedByPatternObject = new WeakMap();

/**
 * The baked textures of a pattern, shared by every material with the same definition. `groups` holds the weight maps
 * of the vertex groups its graph reads, for one mesh (see materialViewForGeometry); the key then covers their bytes.
 */
export function materialPatternTextures(pattern, imagePool, groups) {
  const images = pattern.graph ? graphImageData(pattern.graph, imagePool) : pattern.layers ? stackImageData(pattern.layers, imagePool) : {};
  const hasImages = Object.keys(images).length > 0;
  if (groups) return bakeWithGroups(pattern, images, groups);
  const remembered = bakedByPatternObject.get(pattern);
  // An image graph is remembered only for the very frames it was baked from, so another pool with the same asset ID
  // but different pixels bakes again.
  if (remembered && (!hasImages || sameFrames(remembered.images, images))) return remembered.baked;
  // The key covers the pixel bytes of the images the graph reads, not only their IDs.
  const key = hasImages ? kernelKey('pattern', [pattern, images]) : JSON.stringify(pattern);
  let baked = bakedPatterns.get(key);
  if (baked) {
    bakedPatterns.delete(key);
  } else {
    baked = runKernel('pattern', hasImages ? [pattern, images] : [pattern], bakeMaterialPattern);
    if (bakedPatterns.size >= MAX_BAKED_PATTERNS) bakedPatterns.delete(bakedPatterns.keys().next().value);
  }
  bakedPatterns.set(key, baked);
  bakedByPatternObject.set(pattern, { baked, images });
  return baked;
}

function bakeWithGroups(pattern, images, groups) {
  const arguments_ = [pattern, images, groups];
  const key = kernelKey('pattern', arguments_);
  let baked = bakedPatterns.get(key);
  if (baked) {
    bakedPatterns.delete(key);
  } else {
    baked = runKernel('pattern', arguments_, bakeMaterialPattern);
    if (bakedPatterns.size >= MAX_BAKED_PATTERNS) bakedPatterns.delete(bakedPatterns.keys().next().value);
  }
  bakedPatterns.set(key, baked);
  return baked;
}

const viewsByGeometry = new WeakMap();
const groupNamesByPattern = new WeakMap();

function meshMapNamesOf(pattern) {
  if (pattern?.graph) return graphMeshMapNames(pattern.graph);
  return pattern?.layers ? stackMeshMapNames(pattern.layers) : [];
}

function vertexGroupNamesOf(pattern) {
  if (!pattern?.graph && !pattern?.layers) return [];
  let names = groupNamesByPattern.get(pattern);
  if (!names) {
    names = pattern.graph ? graphVertexGroupNames(pattern.graph) : stackVertexGroupNames(pattern.layers);
    groupNamesByPattern.set(pattern, names);
  }
  return names;
}

const paintSettingsByPattern = new WeakMap();

function paintSettingsOf(pattern) {
  if (!pattern?.graph && !pattern?.layers) return [];
  let settings = paintSettingsByPattern.get(pattern);
  if (!settings) {
    settings = pattern.graph ? graphPaintSettings(pattern.graph) : stackPaintSettings(pattern.layers);
    paintSettingsByPattern.set(pattern, settings);
  }
  return settings;
}

const surfaceSettingsByPattern = new WeakMap();

function surfaceSettingsOf(pattern) {
  if (!pattern?.graph && !pattern?.layers) return [];
  let settings = surfaceSettingsByPattern.get(pattern);
  if (!settings) {
    settings = pattern.graph ? graphSurfaceSettings(pattern.graph) : stackSurfaceSettings(pattern.layers);
    surfaceSettingsByPattern.set(pattern, settings);
  }
  return settings;
}

/**
 * Checks what `groupMapsOf` would read, without baking the surface masks: a mesh without the groups, maps or UVs the
 * graph reads fails here, when the part is built. The masks wait for the first read of a texture, where a kernel session
 * can ask for those of every part at once.
 */
export function checkGroupInputs(pattern, geometry, nodeId) {
  for (const name of vertexGroupNamesOf(pattern)) vertexGroupMap(geometry, name, pattern.resolution, nodeId);
  for (const name of meshMapNamesOf(pattern)) meshMapForGeometry(geometry, name, pattern.resolution);
  for (const settings of surfaceSettingsOf(pattern)) requireSurfaceUvs(geometry, settings, nodeId);
  if (paintSettingsOf(pattern).length > 0) requirePaintUvs(geometry, nodeId);
}

export function groupMapsOf(pattern, geometry, nodeId, worldMatrix) {
  const maps = {};
  for (const name of vertexGroupNamesOf(pattern)) maps[name] = vertexGroupMap(geometry, name, pattern.resolution, nodeId);
  for (const name of meshMapNamesOf(pattern)) maps[MESH_MAP_KEY_PREFIX + name] = meshMapForGeometry(geometry, name, pattern.resolution);
  // A part with several surface nodes asks for all its masks in one pass, as the parts of a scene do.
  forEachDeferring(surfaceSettingsOf(pattern), settings => {
    maps[surfaceMapKey(settings)] = surfaceMap(geometry, settings, pattern.resolution, nodeId, worldMatrix);
  });
  for (const settings of paintSettingsOf(pattern)) maps[paintMapKey(settings)] = paintMap(geometry, settings, pattern.resolution, nodeId, worldMatrix);
  return maps;
}

/**
 * The material a part of `geometry` renders with. A material whose graph has no `vertexGroup` node is returned as it
 * is. Otherwise the result is a view of it whose baked textures come from the graph baked with this mesh's vertex
 * group weights, cached per geometry and material so the renderer sees the same textures on every rebuild.
 * `worldMatrix` (the part's 16 numbers, column-major) places the mesh for `surface` nodes in world space; it is read
 * when the view is built, so the maps are baked and a part that moves needs a new build to update them.
 */
export function materialViewForGeometry(material, geometry, nodeId, imagePool, worldMatrix) {
  const pattern = material.pattern;
  const surfaceSettings = [...surfaceSettingsOf(pattern), ...paintSettingsOf(pattern)];
  if (vertexGroupNamesOf(pattern).length === 0 && meshMapNamesOf(pattern).length === 0 && surfaceSettings.length === 0) return material;
  // The groups are checked now, so a mesh without UVs or without the group fails when the part is built. The maps,
  // surface masks included, are baked when a texture is first read.
  checkGroupInputs(pattern, geometry, nodeId);
  // The part's matrix array may change after this call, and the maps are baked later from the matrix as it is now.
  const placedMatrix = worldMatrix ? Array.from(worldMatrix) : undefined;
  let groups;
  const placement = surfaceSettings.some(settings => settings.space === 'world') && worldMatrix ? Array.from(worldMatrix).join(',') : '';
  let views = viewsByGeometry.get(geometry);
  if (!views) {
    views = new WeakMap();
    viewsByGeometry.set(geometry, views);
  }
  const remembered = views.get(material);
  if (remembered?.placement === placement) return remembered.view;
  const output = {};
  for (const field of Object.keys(material)) {
    Object.defineProperty(output, field, { enumerable: true, configurable: true, get: () => material[field] });
  }
  let baked;
  const bakedTextures = () => {
    groups ??= groupMapsOf(pattern, geometry, nodeId, placedMatrix);
    baked ??= materialPatternTextures(material.pattern, imagePool, groups);
    return baked;
  };
  for (const field of Object.keys(material).filter(name => PATTERN_TEXTURE_FIELDS.includes(name))) {
    Object.defineProperty(output, field, { enumerable: true, configurable: true, get: () => bakedTextures()[field] });
  }
  const view = Object.freeze(output);
  views.set(material, { placement, view });
  return view;
}

function sameFrames(rememberedImages, images) {
  const ids = Object.keys(images);
  return ids.length === Object.keys(rememberedImages).length && ids.every(id => rememberedImages[id]?.data === images[id].data);
}

export { PATTERN_DEFAULTS };
const PATTERN_TEXTURE_FIELDS = [
  'map',
  'normalMap',
  'metallicRoughnessMap',
  'emissiveMap',
  'layerMaps',
  'transmissionMap',
  'aovMap',
  'emissionFresnel',
  'boxMapScale',
  'boxMapAxis',
];
