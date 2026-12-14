// Starter base meshes: head, bust, hand, biped and quadruped. Each shape is a smooth union of capsules and ellipsoids
// written down in this file (no imported meshes). The union is sampled on a grid, turned into one closed quad mesh
// by surface nets (surface-nets.js), evened out and projected back onto the surface, then refined by the catmull_clark
// subdivision of mesh-subdivide.js. Shapes face +z, stand on y = 0 and are exactly symmetric across x = 0, except the
// hand, which is a left or a right hand. See docs/mesh.md "Starter base meshes".
import { createMeshData } from './mesh-data.js';
import { placeCellVertices, quadsAroundEdges } from './surface-nets.js';
import { subdivideMesh, subdivisionSize, MAX_SUBDIVISION_LEVELS } from './mesh-subdivide.js';

export const DEFAULT_BASE_SHAPE_VERTEX_CAP = 400_000;
export const MAX_BASE_SHAPE_VERTEX_CAP = 1_000_000;
export const BASE_SHAPE_SIZE_RANGE = Object.freeze([0.01, 4]);
const MAX_GRID_POINTS = 2_000_000;
const RELAX_PASSES = 10;
const RELAX_STEP = 0.6;
// Shifts y and z grid planes off round numbers so no grid point sits exactly on a surface, where mirrored rounding could flip its sign.
const GRID_JITTER = Object.freeze([0.3183, 0.2718]);
const SYMMETRY_TOLERANCE = 1e-5;
const CAGE_SYMMETRY_TOLERANCE = 1e-3;
const RESOLUTION_NUDGES = Object.freeze([1, 0.97, 1.03, 0.94, 1.06, 0.91, 1.09, 0.88, 1.12]);
const SYMMETRY_BUCKET = 1e-3;
const PLANE_TOLERANCE = 1e-7;
const ESTIMATE_COARSENING = 2;
// The estimate counts cells on a coarse grid, so it refuses early only when it is clearly over the cap; the exact count after the cage still decides.
const ESTIMATE_REFUSAL_MARGIN = 1.25;

// ---------------------------------------------------------------------------------------------------------------
// Parts: capsule (tapered) and ellipsoid, each with a region name, a blend radius and an add or cut operation.

function capsule(region, from, to, radiusFrom, radiusTo, blend, pair = true) {
  return { kind: 'capsule', region, from, to, radiusFrom, radiusTo, blend, pair, cut: false };
}

function ellipsoid(region, center, radii, blend, pair = true) {
  return { kind: 'ellipsoid', region, center, radii, blend, pair, cut: false };
}

function dent(center, radius, blend) {
  return { ...ellipsoid('dent', center, [radius, radius, radius], blend), cut: true };
}

function partDistance(part, x, y, z) {
  if (part.kind === 'ellipsoid') {
    const [rx, ry, rz] = part.radii;
    const px = (x - part.center[0]) / rx;
    const py = (y - part.center[1]) / ry;
    const pz = (z - part.center[2]) / rz;
    const first = Math.hypot(px, py, pz);
    const second = Math.hypot(px / rx, py / ry, pz / rz);
    if (second === 0) return -Math.min(rx, ry, rz);
    return first * (first - 1) / second;
  }
  const [ax, ay, az] = part.from;
  const dx = part.to[0] - ax;
  const dy = part.to[1] - ay;
  const dz = part.to[2] - az;
  const along = ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / (dx * dx + dy * dy + dz * dz);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t, z - az - dz * t) - (part.radiusFrom + (part.radiusTo - part.radiusFrom) * t);
}

function smoothMinimum(first, second, blend) {
  if (blend === 0) return Math.min(first, second);
  const mix = Math.max(blend - Math.abs(first - second), 0) / blend;
  return Math.min(first, second) - mix * mix * blend / 4;
}

function createField(spec) {
  const { parts, mirrored } = spec;
  return (x, y, z) => {
    const px = mirrored ? Math.abs(x) : x;
    let distance = Infinity;
    for (const part of parts) {
      const value = partDistance(part, px, y, z);
      distance = part.cut ? -smoothMinimum(-distance, value, part.blend) : smoothMinimum(distance, value, part.blend);
    }
    return distance;
  };
}

function regionNames(spec) {
  const names = [];
  for (const part of spec.parts) {
    if (part.cut) continue;
    const entries = spec.mirrored && part.pair ? [`${part.region}.L`, `${part.region}.R`] : [part.region];
    for (const name of entries) if (!names.includes(name)) names.push(name);
  }
  return names;
}

function regionAt(spec, names, x, y, z) {
  const px = spec.mirrored ? Math.abs(x) : x;
  let best = Infinity;
  let bestPart = null;
  for (const part of spec.parts) {
    if (part.cut) continue;
    const value = partDistance(part, px, y, z);
    if (value < best) {
      best = value;
      bestPart = part;
    }
  }
  const name = spec.mirrored && bestPart.pair ? `${bestPart.region}${x >= 0 ? '.L' : '.R'}` : bestPart.region;
  return names.indexOf(name);
}

// ---------------------------------------------------------------------------------------------------------------
// Shape descriptions in design units, about one unit tall. Left is +x.

function placed(parts, origin, scale) {
  const move = point => [origin[0] + point[0] * scale, origin[1] + point[1] * scale, origin[2] + point[2] * scale];
  return parts.map(part => part.kind === 'ellipsoid'
    ? { ...part, center: move(part.center), radii: part.radii.map(radius => radius * scale), blend: part.blend * scale }
    : { ...part, from: move(part.from), to: move(part.to), radiusFrom: part.radiusFrom * scale, radiusTo: part.radiusTo * scale, blend: part.blend * scale });
}

// A big sphere cut away below `height` leaves a flat face there; its curvature is too small to see.
const FLOOR_CUT_RADIUS = 8;

function floorCut(height) {
  return { ...ellipsoid('dent', [0, height - FLOOR_CUT_RADIUS, 0], [FLOOR_CUT_RADIUS, FLOOR_CUT_RADIUS, FLOOR_CUT_RADIUS], 0), cut: true };
}

function headParts({ jawWidth = 1, noseSize = 1, neck = true }) {
  const jaw = jawWidth;
  const parts = [
    ellipsoid('cranium', [0, 0.7, -0.02], [0.255, 0.3, 0.285], 0, false),
    ellipsoid('cranium', [0, 0.665, 0.205], [0.13, 0.028, 0.05], 0.09, false),
    ellipsoid('jaw', [0, 0.46, 0.09], [0.18 * jaw, 0.17, 0.19], 0.1, false),
    ellipsoid('jaw', [0.12 * jaw, 0.56, 0.15], [0.055, 0.04, 0.05], 0.06, false),
    capsule('jaw', [0.16 * jaw, 0.52, 0], [0.07 * jaw, 0.325, 0.16], 0.055, 0.05, 0.07, false),
    ellipsoid('jaw', [0, 0.335, 0.2], [0.085 * jaw, 0.055, 0.08], 0.06, false),
    ellipsoid('jaw', [0, 0.405, 0.235], [0.065 * jaw, 0.025, 0.04], 0.04, false),
    capsule('nose', [0, 0.61, 0.245], [0, 0.505, 0.28 + 0.02 * noseSize], 0.02 * noseSize, 0.036 * noseSize, 0.04, false),
    ellipsoid('nose', [0.028 * noseSize, 0.49, 0.255], [0.022 * noseSize, 0.02 * noseSize, 0.025 * noseSize], 0.03, false),
    ellipsoid('ear', [0.25, 0.585, -0.02], [0.03, 0.07, 0.05], 0.03),
  ];
  if (neck) parts.push(capsule('neck', [0, 0.16, -0.03], [0, 0.36, -0.02], 0.15, 0.1, 0.08, false));
  parts.push(dent([0.09, 0.633, 0.3], 0.04, 0.08));
  if (neck) parts.push(floorCut(0.11));
  return parts;
}

function headSpec({ jawWidth, noseSize }) {
  return { mirrored: true, resolution: 0.024, parts: headParts({ jawWidth, noseSize }) };
}

function bustSpec({ headScale, shoulderWidth }) {
  const width = shoulderWidth;
  const headSize = 0.5 * headScale;
  const chinHeight = 0.47;
  const head = placed(headParts({ neck: false }), [0, chinHeight - 0.3 * headSize, 0], headSize);
  const parts = [
    ellipsoid('chest', [0, 0.15, 0], [0.27 * width, 0.18, 0.14], 0.08, false),
    ellipsoid('chest', [0, 0.08, 0], [0.26 * width, 0.14, 0.13], 0.06, false),
    ellipsoid('chest', [0.085 * width, 0.23, 0.08], [0.1, 0.07, 0.07], 0.05, false),
    capsule('shoulder', [0.04, 0.33, -0.02], [0.2 * width, 0.27, -0.01], 0.06, 0.06, 0.08),
    ellipsoid('shoulder', [0.22 * width, 0.2, -0.005], [0.06, 0.1, 0.075], 0.07),
    capsule('neck', [0, 0.3, -0.015], [0, 0.47, 0], 0.058, 0.055, 0.05, false),
    ...head,
    floorCut(0.03),
  ];
  return { mirrored: true, resolution: 0.0148, parts };
}

// Each finger is three tapered segments; the tip is the round end of the last capsule.
const FINGER_SHARES = [0.45, 0.3, 0.25];
const FINGER_TAPER = [1, 0.93, 0.86, 0.8];

function finger(region, base, spread, length, radius, curl) {
  const parts = [];
  let [x, y, z] = base;
  FINGER_SHARES.forEach((share, joint) => {
    const reach = length * share;
    const next = [x + spread * reach, y + reach, z + curl * reach];
    parts.push(capsule(region, [x, y, z], next, radius * FINGER_TAPER[joint], radius * FINGER_TAPER[joint + 1], 0.012, false));
    [x, y, z] = next;
  });
  return parts;
}

// Palm faces +z with the thumb on +x. Designed at a larger size and scaled down so the grid keeps the gaps between fingers.
function handSpec({ fingerLength, fingerThickness }) {
  const radius = 0.057 * fingerThickness;
  const fan = 1 + 0.8 * Math.max(0, fingerThickness - 1);
  const knuckleHeight = 0.62;
  const longest = fingerLength;
  const parts = [
    capsule('wrist', [-0.04, 0, 0], [-0.04, 0.25, 0], 0.095, 0.095, 0.04, false),
    capsule('wrist', [0.04, 0, 0], [0.04, 0.25, 0], 0.095, 0.095, 0.04, false),
    ellipsoid('palm', [0, 0.43, 0], [0.27, 0.28, 0.095], 0, false),
    capsule('palm', [-0.17, 0.6, 0], [0.17, 0.6, 0], 0.085, 0.085, 0.05, false),
    ellipsoid('palm', [0.17, 0.3, 0.05], [0.1, 0.15, 0.085], 0.06, false),
    ...finger('index', [0.204 * fan, knuckleHeight, 0], 0.04, 0.43 * longest, radius, 0.06),
    ...finger('middle', [0.068 * fan, knuckleHeight + 0.01, 0], 0, 0.47 * longest, radius * 1.03, 0.06),
    ...finger('ring', [-0.068 * fan, knuckleHeight, 0], -0.03, 0.44 * longest, radius * 0.98, 0.06),
    ...finger('pinky', [-0.204 * fan, knuckleHeight - 0.03, 0], -0.07, 0.35 * longest, radius * 0.88, 0.06),
    capsule('thumb', [0.2, 0.3, 0.06], [0.3, 0.42, 0.09], 0.078, 0.068, 0.03, false),
    capsule('thumb', [0.3, 0.42, 0.09], [0.36, 0.54, 0.12], 0.068, 0.06, 0.012, false),
    capsule('thumb', [0.36, 0.54, 0.12], [0.385, 0.62, 0.14], 0.06, 0.055, 0.012, false),
    floorCut(0),
  ];
  return { mirrored: false, resolution: 0.016, parts: placed(parts, [0, 0, 0], 0.85) };
}

// About 7.3 heads tall. A neck, a ribcage that narrows to a waist above a wider pelvis, legs with a gap up to the crotch,
// mitten hands with a thumb and feet about one head long.
function bipedSpec({ headScale, limbThickness }) {
  const thick = limbThickness;
  const stance = 0.07 * (thick - 1);
  const wristThick = 1 + 0.25 * (thick - 1);
  const headRadius = 0.0615 * headScale;
  const headCenter = 1 - headRadius;
  const parts = [
    ellipsoid('head', [0, headCenter, 0.005], [headRadius * 0.9, headRadius, headRadius * 1.05], 0.03, false),
    ellipsoid('head', [0, headCenter - headRadius * 0.5, 0.02], [headRadius * 0.6, headRadius * 0.6, headRadius * 0.75], 0.03, false),
    capsule('neck', [0, 0.785, -0.003], [0, headCenter - headRadius * 0.5, 0], 0.027, 0.026, 0.03, false),
    capsule('torso', [0.03, 0.775, -0.005], [0.1, 0.757, -0.003], 0.03, 0.03, 0.04, false),
    ellipsoid('torso', [0, 0.705, -0.005], [0.108, 0.085, 0.07], 0.05, false),
    ellipsoid('torso', [0, 0.6, 0], [0.066, 0.055, 0.055], 0.05, false),
    ellipsoid('torso', [0, 0.54, -0.003], [0.1, 0.075, 0.07], 0.05, false),
    capsule('arm', [0.105, 0.755, 0], [0.172, 0.6, 0.006], 0.03 * thick, 0.026 * thick, 0.035),
    capsule('arm', [0.172, 0.6, 0.006], [0.226, 0.475, 0.015], 0.026 * thick, 0.02 * wristThick, 0.02),
    ellipsoid('arm', [0.233, 0.425, 0.02], [0.02, 0.052, 0.014], 0.02),
    capsule('arm', [0.219, 0.455, 0.03], [0.206, 0.41, 0.054], 0.014, 0.0125, 0.015),
    capsule('leg', [0.068 + stance, 0.5, 0], [0.074 + stance, 0.275, 0.008], 0.04 * thick, 0.035 * thick, 0.03),
    capsule('leg', [0.074 + stance, 0.275, 0.008], [0.076 + stance, 0.065, -0.005], 0.035 * thick, 0.025 * thick, 0.02),
    ellipsoid('leg', [0.076 + stance, 0.032, 0.02], [0.03, 0.032, 0.05], 0.02),
    ellipsoid('leg', [0.076 + stance, 0.024, 0.062], [0.026, 0.022, 0.04], 0.02),
    floorCut(0.006),
  ];
  return { mirrored: true, resolution: 0.0135, parts };
}

function quadrupedSpec({ headScale, limbThickness, tailLength }) {
  const thick = limbThickness;
  const head = placed([
    ellipsoid('head', [0, 0, 0], [0.075, 0.07, 0.085], 0.04, false),
    ellipsoid('head', [0, -0.03, 0.105], [0.046, 0.04, 0.09], 0.09, false),
    ellipsoid('ear', [0.045, 0.085, -0.03], [0.026, 0.065, 0.022], 0.02),
  ], [0, 0.85, 0.57], 1.25 * headScale);
  const parts = [
    ellipsoid('body', [0, 0.58, 0.14], [0.15, 0.17, 0.24], 0.07, false),
    ellipsoid('body', [0, 0.57, -0.12], [0.12, 0.14, 0.2], 0.07, false),
    ellipsoid('body', [0, 0.6, -0.31], [0.11, 0.12, 0.12], 0.06, false),
    ellipsoid('leg.front', [0.1, 0.52, 0.24], [0.07, 0.14, 0.12], 0.06),
    ellipsoid('leg.back', [0.1, 0.54, -0.3], [0.075, 0.13, 0.13], 0.06),
    capsule('neck', [0, 0.65, 0.32], [0, 0.78, 0.48], 0.095, 0.07, 0.06, false),
    ...head,
    capsule('leg.front', [0.09, 0.5, 0.24], [0.092, 0.14, 0.235], 0.065 * thick, 0.045 * thick, 0.05),
    capsule('leg.front', [0.092, 0.14, 0.235], [0.092, 0.06, 0.24], 0.045 * thick, 0.04 * thick, 0.03),
    ellipsoid('leg.front', [0.092, 0.04, 0.255], [0.05, 0.042, 0.068], 0.03),
    capsule('leg.back', [0.1, 0.55, -0.3], [0.095, 0.3, -0.25], 0.085 * thick, 0.05 * thick, 0.05),
    capsule('leg.back', [0.095, 0.3, -0.25], [0.09, 0.17, -0.34], 0.05 * thick, 0.042 * thick, 0.04),
    capsule('leg.back', [0.09, 0.17, -0.34], [0.09, 0.06, -0.32], 0.042 * thick, 0.04 * thick, 0.03),
    ellipsoid('leg.back', [0.09, 0.04, -0.3], [0.05, 0.042, 0.068], 0.03),
    capsule('tail', [0, 0.66, -0.38], [0, 0.72, -0.38 - 0.13 * tailLength], 0.05, 0.042, 0.04, false),
    capsule('tail', [0, 0.72, -0.38 - 0.13 * tailLength], [0, 0.8, -0.38 - 0.28 * tailLength], 0.042, 0.03, 0.02, false),
    floorCut(0.005),
  ];
  return { mirrored: true, resolution: 0.022, parts };
}


const SHAPES = Object.freeze({
  head: { build: headSpec, parameters: { jawWidth: [0.8, 1.2, 1], noseSize: [0.5, 1.5, 1] } },
  bust: { build: bustSpec, parameters: { headScale: [0.7, 1.3, 1], shoulderWidth: [0.8, 1.3, 1] } },
  hand: { build: handSpec, parameters: { fingerLength: [0.8, 1.2, 1], fingerThickness: [0.8, 1.1, 1] }, sides: ['left', 'right'] },
  biped: { build: bipedSpec, parameters: { headScale: [0.7, 1.5, 1], limbThickness: [0.8, 1.4, 1] } },
  quadruped: { build: quadrupedSpec, parameters: { headScale: [0.7, 1.4, 1], limbThickness: [0.8, 1.4, 1], tailLength: [0.5, 1.5, 1] } },
});

export const BASE_SHAPE_NAMES = Object.freeze(Object.keys(SHAPES));

function defaultsOf(shape) {
  return Object.fromEntries(Object.entries(SHAPES[shape].parameters).map(([name, [, , fallback]]) => [name, fallback]));
}

/** Per shape: the region names, the proportion parameters with [min, max, default], and the options every shape takes. */
export const BASE_SHAPES = Object.freeze(Object.fromEntries(BASE_SHAPE_NAMES.map(name => [name, Object.freeze({
  regions: Object.freeze(regionNames(SHAPES[name].build(defaultsOf(name)))),
  parameters: Object.freeze(Object.fromEntries(Object.entries(SHAPES[name].parameters).map(([key, [min, max, fallback]]) => [key, Object.freeze({ min, max, default: fallback })]))),
  ...(SHAPES[name].sides ? { sides: SHAPES[name].sides } : {}),
})])));

// ---------------------------------------------------------------------------------------------------------------
// Option checks at the public boundary.

function describeNumber(value) {
  return typeof value === 'number' ? String(value) : JSON.stringify(value) ?? String(value);
}

function checkNumber(shape, name, value, min, max, whole = false) {
  const ok = typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value));
  if (ok) return value;
  throw new RangeError(`createBaseShape(${shape}): ${name} was ${describeNumber(value)}; pass ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
}

function resolveOptions(name, options) {
  if (typeof name !== 'string' || !Object.hasOwn(SHAPES, name)) {
    throw new RangeError(`createBaseShape: unknown shape ${describeNumber(name)}; pass one of ${BASE_SHAPE_NAMES.join(', ')}.`);
  }
  if (options === undefined) options = {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`createBaseShape(${name}): options must be an object like { size: 1, detail: 1 }.`);
  }
  const description = SHAPES[name];
  const common = ['size', 'detail', 'maxVertices'];
  const allowed = [...common, ...Object.keys(description.parameters), ...(description.sides ? ['side'] : [])];
  const unknown = Object.keys(options).filter(key => !allowed.includes(key));
  if (unknown.length) throw new RangeError(`createBaseShape(${name}): unknown option ${unknown.join(', ')}; pass any of ${allowed.join(', ')}.`);
  const resolved = {
    size: checkNumber(name, 'size', options.size ?? 1, BASE_SHAPE_SIZE_RANGE[0], BASE_SHAPE_SIZE_RANGE[1]),
    detail: checkNumber(name, 'detail', options.detail ?? 1, 0, MAX_SUBDIVISION_LEVELS - 1, true),
    maxVertices: checkNumber(name, 'maxVertices', options.maxVertices ?? DEFAULT_BASE_SHAPE_VERTEX_CAP, 100, MAX_BASE_SHAPE_VERTEX_CAP, true),
    parameters: {},
  };
  for (const [key, [min, max, fallback]] of Object.entries(description.parameters)) {
    resolved.parameters[key] = checkNumber(name, key, options[key] ?? fallback, min, max);
  }
  if (description.sides) {
    const side = options.side ?? 'left';
    if (!description.sides.includes(side)) throw new RangeError(`createBaseShape(${name}): side was ${describeNumber(side)}; pass ${description.sides.join(' or ')}.`);
    resolved.side = side;
  }
  return resolved;
}

// ---------------------------------------------------------------------------------------------------------------
// Grid, surface nets, relaxation.

function gridFor(spec, h) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const part of spec.parts) {
    if (part.cut) continue;
    const points = part.kind === 'ellipsoid'
      ? [part.center.map((value, axis) => value - part.radii[axis]), part.center.map((value, axis) => value + part.radii[axis])]
      : [part.from.map(value => value - Math.max(part.radiusFrom, part.radiusTo)), part.to.map(value => value + Math.max(part.radiusFrom, part.radiusTo)), part.from.map(value => value + Math.max(part.radiusFrom, part.radiusTo)), part.to.map(value => value - Math.max(part.radiusFrom, part.radiusTo))];
    for (const point of points) {
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], point[axis] - part.blend);
        high[axis] = Math.max(high[axis], point[axis] + part.blend);
      }
    }
  }
  const halfX = Math.max(Math.abs(low[0]), Math.abs(high[0]));
  const cellsHalfX = Math.ceil(halfX / h) + 3;
  const points = [
    cellsHalfX * 2,
    Math.ceil((high[1] - low[1]) / h) + 6,
    Math.ceil((high[2] - low[2]) / h) + 6,
  ];
  const origin = [-(points[0] - 1) / 2 * h, low[1] - (2.5 + GRID_JITTER[0]) * h, low[2] - (2.5 + GRID_JITTER[1]) * h];
  const total = points[0] * points[1] * points[2];
  if (total > MAX_GRID_POINTS) throw new RangeError(`createBaseShape: the sampling grid would hold ${total} points, over the limit of ${MAX_GRID_POINTS}.`);
  return { grid: { points, edge: h }, origin };
}

function sampleField(field, grid, origin) {
  const [nx, ny, nz] = grid.points;
  const distances = new Float64Array(nx * ny * nz);
  let index = 0;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        distances[index++] = field(origin[0] + x * grid.edge, origin[1] + y * grid.edge, origin[2] + z * grid.edge);
      }
    }
  }
  return distances;
}

function compactQuads(quads, positions) {
  const remap = new Map();
  const kept = [];
  const faces = quads.map(quad => quad.map(vertex => {
    if (!remap.has(vertex)) {
      remap.set(vertex, kept.length / 3);
      kept.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    }
    return remap.get(vertex);
  }));
  return { faces, positions: Float64Array.from(kept) };
}

function neighboursOf(faces, vertexCount) {
  const sets = Array.from({ length: vertexCount }, () => new Set());
  for (const face of faces) {
    for (let corner = 0; corner < face.length; corner++) {
      const first = face[corner];
      const second = face[(corner + 1) % face.length];
      sets[first].add(second);
      sets[second].add(first);
    }
  }
  return sets.map(set => [...set].sort((a, b) => a - b));
}

function projectOntoSurface(field, point) {
  const step = 1e-4;
  for (let iteration = 0; iteration < 3; iteration++) {
    const [x, y, z] = point;
    const distance = field(x, y, z);
    const gx = field(x + step, y, z) - field(x - step, y, z);
    const gy = field(x, y + step, z) - field(x, y - step, z);
    const gz = field(x, y, z + step) - field(x, y, z - step);
    const squared = gx * gx + gy * gy + gz * gz;
    if (squared === 0) return;
    const scale = distance * 2 * step / squared;
    point[0] -= gx * scale;
    point[1] -= gy * scale;
    point[2] -= gz * scale;
  }
}

function relax(field, positions, neighbours, pairing) {
  const count = positions.length / 3;
  const next = new Float64Array(positions.length);
  const point = [0, 0, 0];
  for (let pass = 0; pass < RELAX_PASSES; pass++) {
    for (let vertex = 0; vertex < count; vertex++) {
      const around = neighbours[vertex];
      for (let axis = 0; axis < 3; axis++) {
        let mean = 0;
        for (const other of around) mean += positions[other * 3 + axis];
        const here = positions[vertex * 3 + axis];
        point[axis] = here + RELAX_STEP * (mean / around.length - here);
      }
      projectOntoSurface(field, point);
      next[vertex * 3] = point[0];
      next[vertex * 3 + 1] = point[1];
      next[vertex * 3 + 2] = point[2];
    }
    positions.set(next);
    if (pairing) symmetrize(positions, pairing);
  }
}

function assertClosedManifold(faces) {
  const counts = new Map();
  for (const face of faces) {
    for (let corner = 0; corner < face.length; corner++) {
      const first = face[corner];
      const second = face[(corner + 1) % face.length];
      const key = first < second ? first * 4_194_304 + second : second * 4_194_304 + first;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const bad = [...counts.values()].filter(count => count !== 2).length;
  if (bad) throw new Error(`createBaseShape: the sampled surface has ${bad} edges that do not join exactly two faces; report this shape and its options.`);
}

// ---------------------------------------------------------------------------------------------------------------
// Regions, symmetry, assembly.

function regionAttributes(spec, names, faces, positions) {
  const vertexCount = positions.length / 3;
  const groups = names.map(() => new Float32Array(vertexCount));
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    groups[regionAt(spec, names, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2])][vertex] = 1;
  }
  const tags = names.map(() => new Uint8Array(faces.length));
  faces.forEach((face, faceIndex) => {
    const centroid = [0, 0, 0];
    for (const vertex of face) for (let axis = 0; axis < 3; axis++) centroid[axis] += positions[vertex * 3 + axis] / face.length;
    tags[regionAt(spec, names, centroid[0], centroid[1], centroid[2])][faceIndex] = 1;
  });
  const point = {};
  const face = {};
  names.forEach((name, index) => {
    if (groups[index].some(weight => weight > 0)) point[`group:${name}`] = { data: groups[index], size: 1 };
    if (tags[index].some(flag => flag > 0)) face[`tag:${name}`] = { data: tags[index], size: 1 };
  });
  return { point, face };
}

function bucketKey(x, y, z, bucket) {
  return ((Math.floor(x / bucket) + 32768) * 65536 + Math.floor(y / bucket) + 32768) * 65536 + Math.floor(z / bucket) + 32768;
}

/** Pairs every vertex right of x = 0 with the vertex that mirrors it; vertices on the plane are listed apart. */
function pairMirrors(positions, tolerance) {
  const count = positions.length / 3;
  const bucket = Math.max(tolerance, SYMMETRY_BUCKET);
  const buckets = new Map();
  for (let vertex = 0; vertex < count; vertex++) {
    if (positions[vertex * 3] >= -PLANE_TOLERANCE) continue;
    const key = bucketKey(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2], bucket);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(vertex);
  }
  const pairs = [];
  const plane = [];
  const claimed = new Set();
  for (let vertex = 0; vertex < count; vertex++) {
    const x = positions[vertex * 3];
    if (Math.abs(x) <= PLANE_TOLERANCE) plane.push(vertex);
    else if (x > 0) pairs.push([vertex, findMirrorPartner({ buckets, bucket, claimed }, positions, vertex, tolerance)]);
  }
  return { pairs, plane };
}

function symmetrize(positions, { pairs, plane }) {
  for (const vertex of plane) positions[vertex * 3] = 0;
  for (const [right, left] of pairs) {
    const magnitude = (positions[right * 3] - positions[left * 3]) / 2;
    const y = (positions[right * 3 + 1] + positions[left * 3 + 1]) / 2;
    const z = (positions[right * 3 + 2] + positions[left * 3 + 2]) / 2;
    positions[right * 3] = magnitude;
    positions[left * 3] = -magnitude;
    positions[right * 3 + 1] = positions[left * 3 + 1] = y;
    positions[right * 3 + 2] = positions[left * 3 + 2] = z;
  }
}

function findMirrorPartner({ buckets, bucket, claimed }, positions, vertex, tolerance) {
  const [x, y, z] = [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
  let best = -1;
  let bestDistance = Infinity;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const candidates = buckets.get(bucketKey(-x + dx * bucket, y + dy * bucket, z + dz * bucket, bucket)) ?? [];
        for (const candidate of candidates) {
          if (claimed.has(candidate)) continue;
          const distance = Math.hypot(positions[candidate * 3] + x, positions[candidate * 3 + 1] - y, positions[candidate * 3 + 2] - z);
          if (distance < bestDistance) {
            best = candidate;
            bestDistance = distance;
          }
        }
      }
    }
  }
  if (best < 0 || bestDistance > tolerance) {
    throw new Error(`createBaseShape: vertex ${vertex} at ${x}, ${y}, ${z} has no mirror partner (nearest ${bestDistance}); report this shape and its options.`);
  }
  claimed.add(best);
  return best;
}

function normalizeHeight(positions, size) {
  let low = Infinity;
  let high = -Infinity;
  for (let offset = 1; offset < positions.length; offset += 3) {
    low = Math.min(low, positions[offset]);
    high = Math.max(high, positions[offset]);
  }
  const scale = size / (high - low);
  for (let offset = 0; offset < positions.length; offset += 3) {
    positions[offset] *= scale;
    positions[offset + 1] = (positions[offset + 1] - low) * scale;
    positions[offset + 2] *= scale;
  }
}

function flatMesh(faces, positions, attributes) {
  const offsets = new Uint32Array(faces.length + 1);
  const corners = new Uint32Array(faces.length * 4);
  faces.forEach((face, index) => {
    offsets[index + 1] = (index + 1) * 4;
    corners.set(face, index * 4);
  });
  return { positions: Float32Array.from(positions), faceOffsets: offsets, cornerVertices: corners, attributes: { point: attributes.point, face: attributes.face } };
}

function hasSaddleEdge(quads) {
  const counts = new Map();
  for (const quad of quads) {
    for (let corner = 0; corner < 4; corner++) {
      const first = quad[corner];
      const second = quad[(corner + 1) % 4];
      const key = first < second ? first * 4_194_304 + second : second * 4_194_304 + first;
      const count = (counts.get(key) ?? 0) + 1;
      if (count > 2) return true;
      counts.set(key, count);
    }
  }
  return false;
}

// A cell grid can pass a surface through a cell corner in a way that joins four quads on one edge. Splitting such a
// vertex is not mirror symmetric, so the grid is nudged to a slightly different cell size until no edge is shared by
// four quads. The signs on a mirrored grid are exact mirrors, so the quads that remain are an exact mirror too.
function sampleCage(spec, field, resolution) {
  const { grid, origin } = gridFor(spec, resolution);
  const distances = sampleField(field, grid, origin);
  const { cellVertex, positions } = placeCellVertices(distances, grid, origin);
  const quads = quadsAroundEdges(distances, grid, cellVertex);
  return hasSaddleEdge(quads) ? null : { quads, positions };
}

// Counts the cells a surface passes through on a grid twice as coarse as the real one. The real grid has four times as
// many surface cells, and a closed quad mesh has two more vertices than faces, so the subdivided size follows from it.
function estimateVertices(spec, detail) {
  const coarse = spec.resolution * ESTIMATE_COARSENING;
  const { grid, origin } = gridFor(spec, coarse);
  const distances = sampleField(createField(spec), grid, origin);
  const [nx, ny, nz] = grid.points;
  let crossing = 0;
  for (let z = 0; z + 1 < nz; z++) {
    for (let y = 0; y + 1 < ny; y++) {
      for (let x = 0; x + 1 < nx; x++) {
        const first = (z * ny + y) * nx + x;
        const signs = [distances[first], distances[first + 1], distances[first + nx], distances[first + nx + 1],
          distances[first + nx * ny], distances[first + nx * ny + 1], distances[first + nx * ny + nx], distances[first + nx * ny + nx + 1]];
        if (signs.some(value => value < 0) && signs.some(value => value >= 0)) crossing++;
      }
    }
  }
  const cageVertices = crossing * ESTIMATE_COARSENING * ESTIMATE_COARSENING;
  return { cageVertices, vertices: 4 ** detail * (cageVertices - 2) + 2 };
}

function buildCage(spec) {
  const field = createField(spec);
  let sampled = null;
  for (const factor of RESOLUTION_NUDGES) {
    sampled = sampleCage(spec, field, spec.resolution * factor);
    if (sampled) break;
  }
  if (!sampled) throw new Error('createBaseShape: every grid size left a surface that touches itself at a corner; report this shape and its options.');
  const { faces, positions } = compactQuads(sampled.quads, sampled.positions);
  relax(field, positions, neighboursOf(faces, positions.length / 3), spec.mirrored ? pairMirrors(positions, CAGE_SYMMETRY_TOLERANCE) : null);
  assertClosedManifold(faces);
  return { faces, positions };
}

// A right hand is the left hand with x negated and every face reversed, so it stays wound outward.
function mirrorHand(positions, cornerVertices, faceOffsets) {
  for (let offset = 0; offset < positions.length; offset += 3) positions[offset] = -positions[offset];
  const reversed = Uint32Array.from(cornerVertices);
  for (let face = 0; face + 1 < faceOffsets.length; face++) {
    reversed.subarray(faceOffsets[face], faceOffsets[face + 1]).reverse();
  }
  return reversed;
}

/**
 * Builds a starter base mesh: one closed, manifold, all-quad MeshData, y up, facing +z, standing on y = 0, `size` tall.
 * Faces carry a `tag:<region>` and vertices a `group:<region>` weight, listed in BASE_SHAPES[name].regions.
 */
export function createBaseShape(name, options) {
  const resolved = resolveOptions(name, options);
  const spec = SHAPES[name].build(resolved.parameters);
  const names = regionNames(spec);
  const estimate = estimateVertices(spec, resolved.detail);
  if (estimate.vertices > resolved.maxVertices * ESTIMATE_REFUSAL_MARGIN) {
    throw new RangeError(`createBaseShape(${name}): detail ${resolved.detail} would build about ${Math.round(estimate.vertices)} vertices, over maxVertices ${resolved.maxVertices}; pass a smaller detail (the cage is about ${Math.round(estimate.cageVertices)} vertices at detail 0) or a larger maxVertices up to ${MAX_BASE_SHAPE_VERTEX_CAP}.`);
  }
  const { faces, positions } = buildCage(spec);
  const attributes = regionAttributes(spec, names, faces, positions);
  const cage = createMeshData(flatMesh(faces, positions, attributes));
  const planned = subdivisionSize(cage, resolved.detail);
  if (planned.vertices > resolved.maxVertices) {
    throw new RangeError(`createBaseShape(${name}): detail ${resolved.detail} would build ${planned.vertices} vertices, over maxVertices ${resolved.maxVertices}; pass a smaller detail (the cage has ${cage.vertexCount} vertices at detail 0) or a larger maxVertices up to ${MAX_BASE_SHAPE_VERTEX_CAP}.`);
  }
  const refined = resolved.detail > 0 ? subdivideMesh(cage, { levels: resolved.detail }) : cage;
  const final = Float64Array.from(refined.positions);
  if (spec.mirrored) symmetrize(final, pairMirrors(final, SYMMETRY_TOLERANCE));
  normalizeHeight(final, resolved.size);
  const cornerVertices = resolved.side === 'right' ? mirrorHand(final, refined.cornerVertices, refined.faceOffsets) : refined.cornerVertices;
  return createMeshData({
    positions: Float32Array.from(final),
    faceOffsets: refined.faceOffsets,
    cornerVertices,
    attributes: { point: refined.attributes.point, face: refined.attributes.face },
  });
}
