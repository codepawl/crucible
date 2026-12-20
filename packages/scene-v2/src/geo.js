import { mat4, quat, vec3 } from 'gl-matrix';
import { invalidField, rejectThreeObject } from '../../../src/field-error.js';
import { quaternionFromEuler } from '../../../src/rotation-euler.js';
import { MAX_SWEEP_RESOLUTION } from '../../../src/modeling-limits.js';

// Pure-CPU meter-baked geometry validation, normalization, bounds/vertex estimation, and canonical signatures.
// Heavy mesh/boolean/sweep builders are injected at runtime via compileGeoDescriptor(geo, builders).

export const MAX_CUTTER_DEPTH = 4;
export const MAX_CUTTER_WORK_VERTICES = 250_000;
export const MAX_ARRAY_COUNT = 256;
export const MAX_ARRAY_GRID_INSTANCES = 2048;

export const OPEN_PRIMITIVE_TYPES = Object.freeze(['plane', 'grid', 'circle', 'line']);
export const PASSTHROUGH_GEO_TYPES = Object.freeze([
  'lathe', 'extrude', 'tube', 'curve', 'sdf', 'text', 'terrain', 'cloud', 'floorPlan', 'mesh', 'fragment', 'dented',
]);
export const V2_PRIMITIVE_TYPES = Object.freeze([
  'box', 'cylinder', 'sphere', 'capsule', 'plane', 'grid', 'cone', 'icoSphere', 'torus', 'circle', 'line', 'sweep', 'csg', 'array',
]);
export const V2_GEO_TYPES = Object.freeze([...V2_PRIMITIVE_TYPES, ...PASSTHROUGH_GEO_TYPES]);

const DEGREE_TO_RADIAN = Math.PI / 180;
const FULL_TURN = Math.PI * 2;

const GEO_ALLOWED_KEYS = Object.freeze({
  box: ['type', 'size', 'width', 'height', 'depth', 'bevel', 'subdivisions'],
  cylinder: ['type', 'radius', 'height', 'segments', 'bevel', 'bevelSegments'],
  sphere: ['type', 'radius', 'size', 'segments', 'rings'],
  capsule: ['type', 'radius', 'height', 'segments', 'rings'],
  plane: ['type', 'width', 'depth', 'size', 'segments'],
  grid: ['type', 'width', 'height', 'size', 'segments'],
  cone: ['type', 'radiusTop', 'radiusBottom', 'height', 'segments'],
  icoSphere: ['type', 'radius', 'subdivisions'],
  torus: ['type', 'radius', 'tubeRadius', 'segments', 'sides', 'arc', 'start'],
  circle: ['type', 'radius', 'innerRadius', 'segments'],
  line: ['type', 'from', 'to', 'radius', 'radialSegments'],
  sweep: ['type', 'points', 'profile', 'closed', 'kind', 'radius', 'taper', 'twist', 'resolution', 'radialSegments'],
  csg: ['type', 'operation', 'base', 'cutter', 'cutterTransform', 'name'],
  array: ['type', 'item', 'count', 'offset', 'relativeOffset', 'grid', 'curve', 'seed', 'merge', 'realize'],
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertFiniteFloat32(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw invalidField(path, value, 'a finite number that fits Float32, such as 0.5', TypeError);
  }
  return value;
}

function assertPositiveFloat32(value, path) {
  assertFiniteFloat32(value, path);
  if (value <= 0 || Math.fround(value) <= 0) {
    throw invalidField(path, value, 'a positive number in metres, such as 1');
  }
  return value;
}

function assertNonNegativeFloat32(value, path) {
  assertFiniteFloat32(value, path);
  if (value < 0) {
    throw invalidField(path, value, 'a non-negative number in metres, such as 0');
  }
  return value;
}

function assertIntegerRange(value, minimum, maximum, path) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalidField(path, value, `an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function assertVectorTuple(value, length, path, positiveOnly = false) {
  rejectThreeObject(value, path);
  if (!Array.isArray(value) || value.length !== length) {
    throw invalidField(path, value, `an array of ${length} finite numbers`, TypeError);
  }
  return value.map((component, index) => (
    positiveOnly ? assertPositiveFloat32(component, `${path}[${index}]`) : assertFiniteFloat32(component, `${path}[${index}]`)
  ));
}

function checkAllowedKeys(value, allowed, path, allowId) {
  for (const key of Object.keys(value)) {
    if (allowId && key === 'id') {
      continue;
    }
    if (!allowed.includes(key)) {
      throw invalidField(`${path}.${key}`, value[key], `one of ${allowed.join(', ')}`, TypeError);
    }
  }
}

function resolveTwoDimensions(value, firstKey, secondKey, defaultFirst, defaultSecond, path) {
  let first = defaultFirst;
  let second = defaultSecond;
  if (value.size !== undefined) {
    if (typeof value.size === 'number') {
      const uniform = assertPositiveFloat32(value.size, `${path}.size`);
      first = uniform;
      second = uniform;
    } else {
      const pair = assertVectorTuple(value.size, 2, `${path}.size`, true);
      first = pair[0];
      second = pair[1];
    }
  }
  if (value[firstKey] !== undefined) {
    first = assertPositiveFloat32(value[firstKey], `${path}.${firstKey}`);
  }
  if (value[secondKey] !== undefined) {
    second = assertPositiveFloat32(value[secondKey], `${path}.${secondKey}`);
  }
  return [first, second];
}

function normalizeCutterTransform(transform, path) {
  if (transform === undefined) {
    return undefined;
  }
  if (!isPlainObject(transform)) {
    throw invalidField(path, transform, 'an object { translation?, rotation?, scale? }', TypeError);
  }
  checkAllowedKeys(transform, ['translation', 'rotation', 'scale'], path, false);
  const result = {};
  if (transform.translation !== undefined) {
    result.translation = assertVectorTuple(transform.translation, 3, `${path}.translation`);
  }
  if (transform.rotation !== undefined) {
    if (!Array.isArray(transform.rotation) || (transform.rotation.length !== 3 && transform.rotation.length !== 4)) {
      throw invalidField(`${path}.rotation`, transform.rotation, '[rx, ry, rz] Euler degrees or [x, y, z, w] nonzero quaternion', TypeError);
    }
    const entries = transform.rotation.map((component, index) => assertFiniteFloat32(component, `${path}.rotation[${index}]`));
    if (entries.length === 4) {
      const length = Math.hypot(entries[0], entries[1], entries[2], entries[3]);
      if (!(length > 1e-12)) {
        throw invalidField(`${path}.rotation`, transform.rotation, 'a nonzero quaternion [x, y, z, w]');
      }
      result.rotation = entries.map(component => component / length);
    } else {
      result.rotation = entries;
    }
  }
  if (transform.scale !== undefined) {
    result.scale = assertVectorTuple(transform.scale, 3, `${path}.scale`, true);
  }
  return result;
}

function normalizeBox(value, path) {
  let width = 1;
  let height = 1;
  let depth = 1;
  if (value.size !== undefined) {
    if (typeof value.size === 'number') {
      const side = assertPositiveFloat32(value.size, `${path}.size`);
      width = side;
      height = side;
      depth = side;
    } else {
      const triple = assertVectorTuple(value.size, 3, `${path}.size`, true);
      width = triple[0];
      height = triple[1];
      depth = triple[2];
    }
  }
  if (value.width !== undefined) width = assertPositiveFloat32(value.width, `${path}.width`);
  if (value.height !== undefined) height = assertPositiveFloat32(value.height, `${path}.height`);
  if (value.depth !== undefined) depth = assertPositiveFloat32(value.depth, `${path}.depth`);
  const bevel = value.bevel === undefined ? 0 : assertNonNegativeFloat32(value.bevel, `${path}.bevel`);
  const halfSizes = [width / 2, height / 2, depth / 2];
  const minimumHalf = Math.min(...halfSizes);
  const maximumHalf = Math.max(...halfSizes);
  if (bevel > 0 && (bevel >= minimumHalf || bevel < 1e-16 || maximumHalf - bevel === maximumHalf)) {
    throw invalidField(`${path}.bevel`, bevel, `0 or a positive number strictly less than half the shortest dimension (${minimumHalf}) without float precision underflow`);
  }
  const subdivisions = value.subdivisions === undefined ? 6 : assertIntegerRange(value.subdivisions, 1, 128, `${path}.subdivisions`);
  return { type: 'box', width, height, depth, bevel, subdivisions };
}

function normalizeCylinder(value, path) {
  const radius = value.radius === undefined ? 0.5 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const height = value.height === undefined ? 1 : assertPositiveFloat32(value.height, `${path}.height`);
  const segments = value.segments === undefined ? 64 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  const bevel = value.bevel === undefined ? 0 : assertNonNegativeFloat32(value.bevel, `${path}.bevel`);
  const maximumBevel = Math.min(radius, height / 2);
  if (bevel > maximumBevel || (bevel > 0 && Math.fround(bevel) === 0)) {
    throw invalidField(`${path}.bevel`, bevel, `0 or a positive Float32 number at most min(radius, height / 2) (${maximumBevel})`);
  }
  const bevelSegments = value.bevelSegments === undefined ? 6 : assertIntegerRange(value.bevelSegments, 1, 128, `${path}.bevelSegments`);
  return { type: 'cylinder', radius, height, segments, bevel, bevelSegments };
}

function normalizeSphere(value, path) {
  if (value.radius !== undefined && value.size !== undefined) {
    throw invalidField(`${path}.size`, value.size, 'either radius or size, not both');
  }
  let size;
  if (value.size !== undefined) {
    size = assertVectorTuple(value.size, 3, `${path}.size`, true);
  } else {
    const radius = value.radius === undefined ? 0.5 : assertPositiveFloat32(value.radius, `${path}.radius`);
    size = [radius * 2, radius * 2, radius * 2];
  }
  const segments = value.segments === undefined ? 64 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  const rings = value.rings === undefined ? 40 : assertIntegerRange(value.rings, 2, 2048, `${path}.rings`);
  return { type: 'sphere', size, segments, rings };
}

function normalizeCapsule(value, path) {
  const radius = value.radius === undefined ? 0.25 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const height = value.height === undefined ? 1 : assertPositiveFloat32(value.height, `${path}.height`);
  if (height < 2 * radius) {
    throw invalidField(`${path}.height`, height, `at least 2 * radius (${2 * radius})`);
  }
  const segments = value.segments === undefined ? 32 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  const rings = value.rings === undefined ? 8 : assertIntegerRange(value.rings, 2, 512, `${path}.rings`);
  return { type: 'capsule', radius, height, segments, rings };
}

function normalizePlane(value, path) {
  const [width, depth] = resolveTwoDimensions(value, 'width', 'depth', 1, 1, path);
  const segments = value.segments === undefined ? 1 : assertIntegerRange(value.segments, 1, 64, `${path}.segments`);
  return { type: 'plane', width, depth, segments };
}

function normalizeGrid(value, path) {
  const [width, height] = resolveTwoDimensions(value, 'width', 'height', 1, 1, path);
  const segments = value.segments === undefined ? 16 : assertIntegerRange(value.segments, 1, 64, `${path}.segments`);
  return { type: 'grid', width, height, segments };
}

function normalizeCone(value, path) {
  const radiusTop = value.radiusTop === undefined ? 0 : assertNonNegativeFloat32(value.radiusTop, `${path}.radiusTop`);
  const radiusBottom = value.radiusBottom === undefined ? 0.5 : assertNonNegativeFloat32(value.radiusBottom, `${path}.radiusBottom`);
  if (Math.fround(radiusTop) + Math.fround(radiusBottom) <= 0) {
    throw invalidField(`${path}.radiusBottom`, radiusBottom, 'radiusTop + radiusBottom > 0');
  }
  const height = value.height === undefined ? 1 : assertPositiveFloat32(value.height, `${path}.height`);
  const segments = value.segments === undefined ? 64 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  return { type: 'cone', radiusTop, radiusBottom, height, segments };
}

function normalizeIcoSphere(value, path) {
  const radius = value.radius === undefined ? 0.5 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const subdivisions = value.subdivisions === undefined ? 2 : assertIntegerRange(value.subdivisions, 0, 7, `${path}.subdivisions`);
  return { type: 'icoSphere', radius, subdivisions };
}

function normalizeTorus(value, path) {
  const radius = value.radius === undefined ? 0.5 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const tubeRadius = value.tubeRadius === undefined ? Math.min(0.08, radius * 0.5) : assertPositiveFloat32(value.tubeRadius, `${path}.tubeRadius`);
  if (tubeRadius >= radius) {
    throw invalidField(`${path}.tubeRadius`, tubeRadius, `a minor radius strictly less than major radius (${radius})`);
  }
  const segments = value.segments === undefined ? 96 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  const sides = value.sides === undefined ? 24 : assertIntegerRange(value.sides, 3, 128, `${path}.sides`);
  const arc = value.arc === undefined ? FULL_TURN : assertPositiveFloat32(value.arc, `${path}.arc`);
  if (arc > FULL_TURN) {
    throw invalidField(`${path}.arc`, arc, `at most ${FULL_TURN} (2 * Math.PI)`);
  }
  const start = value.start === undefined ? 0 : assertFiniteFloat32(value.start, `${path}.start`);
  return { type: 'torus', radius, tubeRadius, segments, sides, arc, start };
}

function normalizeCircle(value, path) {
  const radius = value.radius === undefined ? 0.5 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const innerRadius = value.innerRadius === undefined ? 0 : assertNonNegativeFloat32(value.innerRadius, `${path}.innerRadius`);
  if (innerRadius >= radius) {
    throw invalidField(`${path}.innerRadius`, innerRadius, `a radius in [0, ${radius})`);
  }
  const segments = value.segments === undefined ? 64 : assertIntegerRange(value.segments, 3, 2048, `${path}.segments`);
  return { type: 'circle', radius, innerRadius, segments };
}

function normalizeLine(value, path) {
  const from = assertVectorTuple(value.from, 3, `${path}.from`);
  const to = assertVectorTuple(value.to, 3, `${path}.to`);
  if (from.every((coordinate, axis) => coordinate === to[axis])) {
    throw invalidField(`${path}.to`, value.to, `a point different from ${JSON.stringify(from)}`);
  }
  const radius = value.radius === undefined ? 0.05 : assertPositiveFloat32(value.radius, `${path}.radius`);
  const radialSegments = value.radialSegments === undefined ? 8 : assertIntegerRange(value.radialSegments, 3, 128, `${path}.radialSegments`);
  return { type: 'line', from, to, radius, radialSegments };
}

function normalizeSweep(value, path) {
  const closed = value.closed === undefined ? false : value.closed;
  if (typeof closed !== 'boolean') {
    throw invalidField(`${path}.closed`, value.closed, 'true or false', TypeError);
  }
  const kind = value.kind === undefined ? 'bezier' : value.kind;
  if (kind !== 'bezier' && kind !== 'poly') {
    throw invalidField(`${path}.kind`, value.kind, '"bezier" or "poly"', TypeError);
  }
  const minimumPoints = closed ? 3 : 2;
  if (!Array.isArray(value.points) || value.points.length < minimumPoints || value.points.length > 1024) {
    throw invalidField(`${path}.points`, value.points, `an array of ${minimumPoints} to 1024 points`);
  }
  const points = value.points.map((entry, index) => {
    if (Array.isArray(entry)) {
      return assertVectorTuple(entry, 3, `${path}.points[${index}]`);
    }
    if (!isPlainObject(entry)) {
      throw invalidField(`${path}.points[${index}]`, entry, '[x, y, z] or { position, radius?, tilt? }', TypeError);
    }
    checkAllowedKeys(entry, ['position', 'radius', 'tilt', 'handleIn', 'handleOut'], `${path}.points[${index}]`, false);
    const position = assertVectorTuple(entry.position, 3, `${path}.points[${index}].position`);
    const normalized = { position };
    for (const field of ['handleIn', 'handleOut']) {
      if (entry[field] === undefined) continue;
      const handlePath = `${path}.points[${index}].${field}`;
      if (kind !== 'bezier') {
        throw invalidField(handlePath, entry[field], 'a handle only on a sweep with kind "bezier"', TypeError);
      }
      normalized[field] = assertVectorTuple(entry[field], 3, handlePath);
    }
    if (entry.radius !== undefined) {
      normalized.radius = assertNonNegativeFloat32(entry.radius, `${path}.points[${index}].radius`);
    }
    if (entry.tilt !== undefined) {
      normalized.tilt = assertFiniteFloat32(entry.tilt, `${path}.points[${index}].tilt`);
    }
    return normalized;
  });
  let profile;
  if (value.profile !== undefined) {
    if (!Array.isArray(value.profile) || value.profile.length < 3 || value.profile.length > 256) {
      throw invalidField(`${path}.profile`, value.profile, 'an array of 3 to 256 [x, y] points');
    }
    profile = value.profile.map((point, index) => assertVectorTuple(point, 2, `${path}.profile[${index}]`));
  }
  const radius = value.radius === undefined ? 0.05 : assertNonNegativeFloat32(value.radius, `${path}.radius`);
  let taper;
  if (value.taper !== undefined) {
    if (!Array.isArray(value.taper) || value.taper.length < 2 || value.taper.length > 64) {
      throw invalidField(`${path}.taper`, value.taper, 'an array of 2 to 64 non-negative scale factors');
    }
    taper = value.taper.map((factor, index) => assertNonNegativeFloat32(factor, `${path}.taper[${index}]`));
  }
  const twist = value.twist === undefined ? 0 : assertFiniteFloat32(value.twist, `${path}.twist`);
  if (closed) {
    const turns = twist / 360;
    if (Math.abs(turns - Math.round(turns)) > 1e-6) {
      throw invalidField(`${path}.twist`, twist, 'a multiple of 360 degrees on a closed sweep');
    }
  }
  const resolution = value.resolution === undefined ? 12 : assertIntegerRange(value.resolution, 1, MAX_SWEEP_RESOLUTION, `${path}.resolution`);
  const radialSegments = value.radialSegments === undefined ? 8 : assertIntegerRange(value.radialSegments, 3, 128, `${path}.radialSegments`);
  return {
    type: 'sweep',
    points,
    closed,
    kind,
    radius,
    twist,
    resolution,
    radialSegments,
    ...(profile ? { profile } : {}),
    ...(taper ? { taper } : {}),
  };
}

function normalizeCsg(value, path, context) {
  const operation = value.operation;
  if (operation !== 'union' && operation !== 'difference' && operation !== 'intersect') {
    throw invalidField(`${path}.operation`, operation, '"union", "difference", or "intersect"', TypeError);
  }
  if (context.csgDepth >= MAX_CUTTER_DEPTH) {
    throw invalidField(path, context.csgDepth + 1, `nested csg depth of at most ${MAX_CUTTER_DEPTH}`);
  }
  if (!isPlainObject(value.base)) {
    throw invalidField(`${path}.base`, value.base, 'a closed base geo object', TypeError);
  }
  if (!isPlainObject(value.cutter)) {
    throw invalidField(`${path}.cutter`, value.cutter, 'a closed cutter geo object', TypeError);
  }
  if (OPEN_PRIMITIVE_TYPES.includes(value.base.type)) {
    throw invalidField(`${path}.base.type`, value.base.type, 'a closed solid geo type (open plane, grid, circle, and line cannot be CSG operands)');
  }
  if (OPEN_PRIMITIVE_TYPES.includes(value.cutter.type)) {
    throw invalidField(`${path}.cutter.type`, value.cutter.type, 'a closed solid geo type (open plane, grid, circle, and line cannot be CSG operands)');
  }
  if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 64)) {
    throw invalidField(`${path}.name`, value.name, 'a non-empty string of at most 64 characters', TypeError);
  }
  const nextContext = { ...context, csgDepth: context.csgDepth + 1 };
  const base = normalizeGeoInternal(value.base, `${path}.base`, nextContext, false);
  const cutter = normalizeGeoInternal(value.cutter, `${path}.cutter`, nextContext, false);
  const cutterTransform = normalizeCutterTransform(value.cutterTransform, `${path}.cutterTransform`);
  return {
    type: 'csg',
    operation,
    base,
    cutter,
    ...(cutterTransform ? { cutterTransform } : {}),
    ...(value.name !== undefined ? { name: value.name } : {}),
  };
}

function normalizeArray(value, path, context) {
  if (!isPlainObject(value.item)) {
    throw invalidField(`${path}.item`, value.item, 'a geo object to repeat', TypeError);
  }
  const item = normalizeGeoInternal(value.item, `${path}.item`, context, false);
  const result = { type: 'array', item };
  if (value.count !== undefined) {
    result.count = assertIntegerRange(value.count, 1, MAX_ARRAY_COUNT, `${path}.count`);
  }
  if (value.offset !== undefined) {
    result.offset = assertVectorTuple(value.offset, 3, `${path}.offset`);
  }
  if (value.relativeOffset !== undefined) {
    result.relativeOffset = assertVectorTuple(value.relativeOffset, 3, `${path}.relativeOffset`);
  }
  if (value.grid !== undefined) {
    if (!isPlainObject(value.grid)) {
      throw invalidField(`${path}.grid`, value.grid, '{ counts: [nx, ny, nz], spacing: [sx, sy, sz] }', TypeError);
    }
    checkAllowedKeys(value.grid, ['counts', 'spacing'], `${path}.grid`, false);
    if (!Array.isArray(value.grid.counts) || value.grid.counts.length !== 3) {
      throw invalidField(`${path}.grid.counts`, value.grid.counts, 'three positive integers [nx, ny, nz]', TypeError);
    }
    const counts = value.grid.counts.map((count, index) => assertIntegerRange(count, 1, MAX_ARRAY_GRID_INSTANCES, `${path}.grid.counts[${index}]`));
    if (counts[0] * counts[1] * counts[2] > MAX_ARRAY_GRID_INSTANCES) {
      throw invalidField(`${path}.grid.counts`, value.grid.counts, `at most ${MAX_ARRAY_GRID_INSTANCES} total grid instances`);
    }
    const spacing = assertVectorTuple(value.grid.spacing, 3, `${path}.grid.spacing`);
    result.grid = { counts, spacing };
  }
  if (value.curve !== undefined) {
    if (!isPlainObject(value.curve)) {
      throw invalidField(`${path}.curve`, value.curve, '{ points, count, closed?, fillet? }', TypeError);
    }
    checkAllowedKeys(value.curve, ['points', 'count', 'closed', 'fillet'], `${path}.curve`, false);
    if (!Array.isArray(value.curve.points) || value.curve.points.length < 2 || value.curve.points.length > 256) {
      throw invalidField(`${path}.curve.points`, value.curve.points, '2 to 256 [x, y, z] points');
    }
    const points = value.curve.points.map((point, index) => assertVectorTuple(point, 3, `${path}.curve.points[${index}]`));
    const count = assertIntegerRange(value.curve.count, 1, MAX_ARRAY_GRID_INSTANCES, `${path}.curve.count`);
    const curve = { points, count };
    if (value.curve.closed !== undefined) {
      if (typeof value.curve.closed !== 'boolean') {
        throw invalidField(`${path}.curve.closed`, value.curve.closed, 'true or false', TypeError);
      }
      curve.closed = value.curve.closed;
    }
    if (value.curve.fillet !== undefined) {
      curve.fillet = assertPositiveFloat32(value.curve.fillet, `${path}.curve.fillet`);
    }
    result.curve = curve;
  }
  if (value.seed !== undefined) {
    result.seed = assertIntegerRange(value.seed, 0, 2147483647, `${path}.seed`);
  }
  if (value.merge !== undefined) {
    const merge = assertNonNegativeFloat32(value.merge, `${path}.merge`);
    if (merge > 1000) {
      throw invalidField(`${path}.merge`, merge, 'a merge threshold from 0 to 1000');
    }
    result.merge = merge;
  }
  if (value.realize !== undefined) {
    if (typeof value.realize !== 'boolean') {
      throw invalidField(`${path}.realize`, value.realize, 'true or false', TypeError);
    }
    result.realize = value.realize;
  } else {
    result.realize = true;
  }
  return result;
}

// Agents carry three.js names over (TorusGeometry tube, CylinderGeometry radiusTop/radiusBottom/radialSegments, ConeGeometry radius).
// Each one maps to exactly one canonical field, so it is renamed here instead of costing the agent a rejected recipe (#4279).
function renameThreeStyleField(value, alias, canonical, path) {
  if (value[alias] === undefined) {
    return value;
  }
  if (value[canonical] !== undefined) {
    throw invalidField(`${path}.${alias}`, value[alias], `only ${canonical}; ${alias} is the three.js name for the same field`);
  }
  const { [alias]: aliasValue, ...rest } = value;
  return { ...rest, [canonical]: aliasValue };
}

// A three.js cylinder with two radii: equal radii are a cylinder, different radii are the cone frustum Crucible calls cone.
function resolveTaperedCylinder(value, path) {
  if (value.radiusTop === undefined && value.radiusBottom === undefined) {
    return value;
  }
  if (value.radius !== undefined) {
    throw invalidField(`${path}.radiusTop`, value.radiusTop ?? value.radiusBottom, 'either radius, or radiusTop and radiusBottom, not both');
  }
  const { radiusTop = value.radiusBottom, radiusBottom = value.radiusTop, ...rest } = value;
  if (radiusTop === radiusBottom) {
    return { ...rest, radius: radiusTop };
  }
  if (rest.bevel !== undefined || rest.bevelSegments !== undefined) {
    throw invalidField(`${path}.bevel`, rest.bevel ?? rest.bevelSegments, 'no bevel on a tapered cylinder; it becomes a cone, which has none. Drop bevel or use equal radii');
  }
  return { ...rest, type: 'cone', radiusTop, radiusBottom };
}

function resolveThreeStyleFields(value, path) {
  switch (value.type) {
    case 'torus': return renameThreeStyleField(value, 'tube', 'tubeRadius', path);
    case 'cone': return renameThreeStyleField(renameThreeStyleField(value, 'radius', 'radiusBottom', path), 'radialSegments', 'segments', path);
    case 'cylinder': return resolveTaperedCylinder(renameThreeStyleField(value, 'radialSegments', 'segments', path), path);
    default: return value;
  }
}

function normalizeGeoInternal(input, path, context, allowId) {
  rejectThreeObject(input, path);
  if (!isPlainObject(input)) {
    throw invalidField(path, input, 'a geo object with a type field, such as { "type": "box", "size": [1, 1, 1] }', TypeError);
  }
  const value = resolveThreeStyleFields(input, path);
  const type = value.type;
  if (typeof type !== 'string' || !V2_GEO_TYPES.includes(type)) {
    throw invalidField(`${path}.type`, type, `one of ${V2_GEO_TYPES.join(', ')}`, TypeError);
  }
  if (PASSTHROUGH_GEO_TYPES.includes(type)) {
    return structuredClone(value);
  }
  checkAllowedKeys(value, GEO_ALLOWED_KEYS[type], path, allowId);
  const idField = allowId && value.id !== undefined ? { id: value.id } : {};
  switch (type) {
    case 'box': return { ...idField, ...normalizeBox(value, path) };
    case 'cylinder': return { ...idField, ...normalizeCylinder(value, path) };
    case 'sphere': return { ...idField, ...normalizeSphere(value, path) };
    case 'capsule': return { ...idField, ...normalizeCapsule(value, path) };
    case 'plane': return { ...idField, ...normalizePlane(value, path) };
    case 'grid': return { ...idField, ...normalizeGrid(value, path) };
    case 'cone': return { ...idField, ...normalizeCone(value, path) };
    case 'icoSphere': return { ...idField, ...normalizeIcoSphere(value, path) };
    case 'torus': return { ...idField, ...normalizeTorus(value, path) };
    case 'circle': return { ...idField, ...normalizeCircle(value, path) };
    case 'line': return { ...idField, ...normalizeLine(value, path) };
    case 'sweep': return { ...idField, ...normalizeSweep(value, path) };
    case 'csg': return { ...idField, ...normalizeCsg(value, path, context) };
    case 'array': return { ...idField, ...normalizeArray(value, path, context) };
    default: throw invalidField(`${path}.type`, type, `one of ${V2_GEO_TYPES.join(', ')}`, TypeError);
  }
}

/** Validate and normalize a v2 geometry descriptor into meter-canonical form. */
export function normalizeGeoDescriptor(geo, { path = 'geo', allowId = false } = {}) {
  return normalizeGeoInternal(geo, path, { csgDepth: 0 }, allowId);
}

function estimateRawVertices(normalized, stats) {
  switch (normalized.type) {
    case 'box':
      return normalized.bevel === 0 ? 24 : 6 * (2 * normalized.subdivisions + 2) ** 2;
    case 'cylinder': {
      const rings = normalized.bevel === 0 ? 2 : 2 * normalized.bevelSegments + 2;
      return (normalized.segments + 1) * rings + 2 * (normalized.segments + 2);
    }
    case 'sphere':
      return (normalized.segments + 1) * (normalized.rings + 1);
    case 'capsule':
      return (normalized.segments + 1) * (2 * normalized.rings + 2);
    case 'plane':
    case 'grid':
      return (normalized.segments + 1) ** 2;
    case 'cone':
      return (normalized.segments + 1) * 2 + 2 * (normalized.segments + 2);
    case 'icoSphere':
      return 10 * 4 ** normalized.subdivisions + 2;
    case 'torus':
      return (normalized.segments + 1) * (normalized.sides + 1) + 2 * (normalized.sides + 2);
    case 'circle':
      return normalized.innerRadius > 0 ? (normalized.segments + 1) * 2 : normalized.segments + 2;
    case 'line':
      return 2 * normalized.radialSegments * 2 + 2 * (normalized.radialSegments + 1);
    case 'sweep': {
      const sides = normalized.profile ? normalized.profile.length : normalized.radialSegments;
      const rings = (normalized.closed ? normalized.points.length : normalized.points.length - 1) * normalized.resolution + 1;
      return rings * sides * 2 + 2 * (sides + 1);
    }
    case 'csg': {
      const baseVertices = estimateRawVertices(normalized.base, stats);
      const cutterVertices = estimateRawVertices(normalized.cutter, stats);
      const work = baseVertices + cutterVertices;
      stats.csgWork += work;
      return work;
    }
    case 'array': {
      const itemVertices = estimateRawVertices(normalized.item, stats);
      const instanceCount = normalized.grid
        ? normalized.grid.counts[0] * normalized.grid.counts[1] * normalized.grid.counts[2]
        : (normalized.curve ? normalized.curve.count : (normalized.count ?? 1));
      return normalized.realize === false ? itemVertices : itemVertices * instanceCount;
    }
    default:
      return 256;
  }
}

/** Estimate conservative vertex count for a v2 geometry descriptor and enforce MAX_CUTTER_WORK_VERTICES. */
export function estimateGeoVertices(geo, { path = 'geo', maxVertices = MAX_CUTTER_WORK_VERTICES, allowId = false } = {}) {
  const normalized = normalizeGeoDescriptor(geo, { path, allowId });
  const stats = { csgWork: 0 };
  const vertices = estimateRawVertices(normalized, stats);
  if (stats.csgWork > MAX_CUTTER_WORK_VERTICES) {
    throw invalidField(path, `${stats.csgWork} estimated CSG work vertices`, `at most ${MAX_CUTTER_WORK_VERTICES} estimated CSG vertices`);
  }
  if (vertices > maxVertices) {
    throw invalidField(path, `${vertices} estimated vertices`, `at most ${maxVertices} estimated vertices`);
  }
  return vertices;
}

/** Estimate conservative local-space bounds `{ min, max }` for a normalized or raw geo descriptor. */
export function estimateGeoBounds(geo, options = {}) {
  const normalized = normalizeGeoDescriptor(geo, options);
  switch (normalized.type) {
    case 'box':
      return {
        min: [-normalized.width / 2, -normalized.height / 2, -normalized.depth / 2],
        max: [normalized.width / 2, normalized.height / 2, normalized.depth / 2],
      };
    case 'cylinder':
    case 'capsule':
      return {
        min: [-normalized.radius, -normalized.height / 2, -normalized.radius],
        max: [normalized.radius, normalized.height / 2, normalized.radius],
      };
    case 'sphere':
      return {
        min: [-normalized.size[0] / 2, -normalized.size[1] / 2, -normalized.size[2] / 2],
        max: [normalized.size[0] / 2, normalized.size[1] / 2, normalized.size[2] / 2],
      };
    case 'plane':
      return {
        min: [-normalized.width / 2, 0, -normalized.depth / 2],
        max: [normalized.width / 2, 0, normalized.depth / 2],
      };
    case 'grid':
      return {
        min: [-normalized.width / 2, -normalized.height / 2, 0],
        max: [normalized.width / 2, normalized.height / 2, 0],
      };
    case 'cone': {
      const maxRadius = Math.max(normalized.radiusTop, normalized.radiusBottom);
      return {
        min: [-maxRadius, -normalized.height / 2, -maxRadius],
        max: [maxRadius, normalized.height / 2, maxRadius],
      };
    }
    case 'icoSphere':
      return {
        min: [-normalized.radius, -normalized.radius, -normalized.radius],
        max: [normalized.radius, normalized.radius, normalized.radius],
      };
    case 'torus': {
      const extent = normalized.radius + normalized.tubeRadius;
      return {
        min: [-extent, -extent, -normalized.tubeRadius],
        max: [extent, extent, normalized.tubeRadius],
      };
    }
    case 'circle':
      return {
        min: [-normalized.radius, -normalized.radius, 0],
        max: [normalized.radius, normalized.radius, 0],
      };
    case 'line': {
      const radius = normalized.radius;
      return {
        min: [0, 1, 2].map(axis => Math.min(normalized.from[axis], normalized.to[axis]) - radius),
        max: [0, 1, 2].map(axis => Math.max(normalized.from[axis], normalized.to[axis]) + radius),
      };
    }
    case 'sweep': {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const [index, entry] of normalized.points.entries()) {
        const position = Array.isArray(entry) ? entry : entry.position;
        const radius = Array.isArray(entry) ? normalized.radius : (entry.radius ?? normalized.radius);
        const include = point => {
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], point[axis] - radius);
            max[axis] = Math.max(max[axis], point[axis] + radius);
          }
        };
        include(position);
        if (entry.handleIn || entry.handleOut) {
          // The sweep mirrors a lone handle across its knot. Open endpoints use only the inward-facing handle.
          const mirror = handle => position.map((value, axis) => 2 * value - handle[axis]);
          if (normalized.closed || index > 0) include(entry.handleIn ?? mirror(entry.handleOut));
          if (normalized.closed || index < normalized.points.length - 1) include(entry.handleOut ?? mirror(entry.handleIn));
        }
      }
      return { min, max };
    }
    case 'csg': {
      const baseBounds = estimateGeoBounds(normalized.base);
      if (normalized.operation !== 'union') {
        return baseBounds;
      }
      const cutterBounds = estimateGeoBounds(normalized.cutter);
      const transform = normalized.cutterTransform;
      if (!transform) {
        return {
          min: [0, 1, 2].map(axis => Math.min(baseBounds.min[axis], cutterBounds.min[axis])),
          max: [0, 1, 2].map(axis => Math.max(baseBounds.max[axis], cutterBounds.max[axis])),
        };
      }
      const matrix = cutterTransformMatrix(transform);
      const min = [...baseBounds.min];
      const max = [...baseBounds.max];
      for (let corner = 0; corner < 8; corner++) {
        const point = [
          corner & 1 ? cutterBounds.max[0] : cutterBounds.min[0],
          corner & 2 ? cutterBounds.max[1] : cutterBounds.min[1],
          corner & 4 ? cutterBounds.max[2] : cutterBounds.min[2],
        ];
        const transformed = vec3.transformMat4(vec3.create(), point, matrix);
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], transformed[axis]);
          max[axis] = Math.max(max[axis], transformed[axis]);
        }
      }
      return { min, max };
    }
    case 'array': {
      const itemBounds = estimateGeoBounds(normalized.item);
      if (normalized.grid) {
        const [countX, countY, countZ] = normalized.grid.counts;
        const [stepX, stepY, stepZ] = normalized.grid.spacing;
        const span = [
          (countX - 1) * stepX,
          (countY - 1) * stepY,
          (countZ - 1) * stepZ,
        ];
        return {
          min: [0, 1, 2].map(axis => itemBounds.min[axis] + Math.min(0, span[axis])),
          max: [0, 1, 2].map(axis => itemBounds.max[axis] + Math.max(0, span[axis])),
        };
      }
      if (normalized.curve) {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const point of normalized.curve.points) {
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], point[axis] + itemBounds.min[axis]);
            max[axis] = Math.max(max[axis], point[axis] + itemBounds.max[axis]);
          }
        }
        return { min, max };
      }
      const count = normalized.count ?? 1;
      const step = normalized.offset ?? (normalized.relativeOffset
        ? [0, 1, 2].map(axis => normalized.relativeOffset[axis] * (itemBounds.max[axis] - itemBounds.min[axis]))
        : [itemBounds.max[0] - itemBounds.min[0], 0, 0]);
      return {
        min: [0, 1, 2].map(axis => itemBounds.min[axis] + Math.min(0, (count - 1) * step[axis])),
        max: [0, 1, 2].map(axis => itemBounds.max[axis] + Math.max(0, (count - 1) * step[axis])),
      };
    }
    default:
      return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
  }
}

function cutterTransformMatrix(transform) {
  const translation = transform?.translation ?? [0, 0, 0];
  const scale = transform?.scale ?? [1, 1, 1];
  let rotationQuat = [0, 0, 0, 1];
  if (transform?.rotation) {
    if (transform.rotation.length === 3) {
      rotationQuat = quaternionFromEuler(
        quat.create(),
        transform.rotation[0] * DEGREE_TO_RADIAN,
        transform.rotation[1] * DEGREE_TO_RADIAN,
        transform.rotation[2] * DEGREE_TO_RADIAN,
      );
    } else {
      rotationQuat = transform.rotation;
    }
  }
  return mat4.fromRotationTranslationScale(mat4.create(), rotationQuat, translation, scale);
}

function canonicalSort(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalSort);
  }
  if (isPlainObject(value)) {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalSort(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

/** Canonical deterministic signature string for inline `node.geo` deduplication. */
export function geoSignature(geo, options = {}) {
  const normalized = normalizeGeoDescriptor(geo, options);
  const { id: _ignoredId, ...withoutId } = normalized;
  return JSON.stringify(canonicalSort(withoutId));
}

/** Validate a geo descriptor without throwing, returning `{ ok, normalized, estimatedVertices, bounds, error }`. */
export function validateGeoDescriptor(geo, options = {}) {
  try {
    const normalized = normalizeGeoDescriptor(geo, options);
    const estimatedVertices = estimateGeoVertices(normalized, options);
    const bounds = estimateGeoBounds(normalized, options);
    return { ok: true, normalized, estimatedVertices, bounds, error: null };
  } catch (error) {
    return { ok: false, normalized: null, estimatedVertices: 0, bounds: null, error };
  }
}

/**
 * Bake non-uniform meter dimensions `[sx, sy, sz]` directly into local vertex positions.
 * Normals scale by `[1/sx, 1/sy, 1/sz]` and renormalize to unit length when `recomputeNormals` is true.
 */
export function bakeDimensionsIntoGeometry(geometry, scale, recomputeNormals = true) {
  if (!geometry || !geometry.positions) {
    throw new TypeError('bakeDimensionsIntoGeometry requires a geometry with positions.');
  }
  const [scaleX, scaleY, scaleZ] = scale;
  if (!(scaleX > 0 && scaleY > 0 && scaleZ > 0 && Number.isFinite(scaleX) && Number.isFinite(scaleY) && Number.isFinite(scaleZ))) {
    throw new RangeError('bakeDimensionsIntoGeometry requires positive finite scale factors [sx, sy, sz].');
  }
  const sourcePositions = geometry.positions;
  const positions = new Float32Array(sourcePositions.length);
  for (let offset = 0; offset < sourcePositions.length; offset += 3) {
    positions[offset] = sourcePositions[offset] * scaleX;
    positions[offset + 1] = sourcePositions[offset + 1] * scaleY;
    positions[offset + 2] = sourcePositions[offset + 2] * scaleZ;
  }

  let normals = geometry.normals;
  if (geometry.normals) {
    const sourceNormals = geometry.normals;
    normals = new Float32Array(sourceNormals.length);
    if (recomputeNormals && (scaleX !== scaleY || scaleY !== scaleZ || scaleX !== 1)) {
      const invX = 1 / scaleX;
      const invY = 1 / scaleY;
      const invZ = 1 / scaleZ;
      for (let offset = 0; offset < sourceNormals.length; offset += 3) {
        const nx = sourceNormals[offset] * invX;
        const ny = sourceNormals[offset + 1] * invY;
        const nz = sourceNormals[offset + 2] * invZ;
        const length = Math.hypot(nx, ny, nz);
        if (length > 0) {
          normals[offset] = nx / length;
          normals[offset + 1] = ny / length;
          normals[offset + 2] = nz / length;
        } else {
          normals[offset] = sourceNormals[offset];
          normals[offset + 1] = sourceNormals[offset + 1];
          normals[offset + 2] = sourceNormals[offset + 2];
        }
      }
    } else {
      normals.set(sourceNormals);
    }
  }

  return {
    ...geometry,
    positions,
    ...(normals !== undefined ? { normals } : {}),
  };
}

/**
 * Compile a normalized or raw v2 geo descriptor into a geometry buffer using injected runtime builders.
 * Pure CPU: callers inject builders from `src/geometry.js`, `src/curve-sweep.js`, `src/mesh-boolean.js`, and `src/mesh-instances.js`.
 */
export function compileGeoDescriptor(geo, builders, options = {}) {
  if (!builders || typeof builders !== 'object') {
    throw new TypeError('compileGeoDescriptor requires an injected builders object.');
  }
  const normalized = normalizeGeoDescriptor(geo, options);
  estimateGeoVertices(normalized, options);

  switch (normalized.type) {
    case 'box': {
      if (typeof builders.sizedBox === 'function') {
        return builders.sizedBox(normalized.width, normalized.height, normalized.depth, normalized.bevel, normalized.subdivisions);
      }
      if (typeof builders.box === 'function') {
        const unit = builders.box(normalized.bevel === 0 ? 0 : normalized.bevel / Math.min(normalized.width, normalized.height, normalized.depth), normalized.subdivisions);
        return bakeDimensionsIntoGeometry(unit, [normalized.width, normalized.height, normalized.depth]);
      }
      throw new TypeError('builders.sizedBox or builders.box is required to compile box geo.');
    }
    case 'cylinder': {
      if (typeof builders.sizedCylinder === 'function') {
        return builders.sizedCylinder(normalized.radius, normalized.height, normalized.segments, normalized.bevel, normalized.bevelSegments);
      }
      if (typeof builders.cylinder === 'function') {
        const unit = builders.cylinder(normalized.segments, normalized.bevel / Math.max(normalized.radius, normalized.height), normalized.bevelSegments);
        return bakeDimensionsIntoGeometry(unit, [normalized.radius, normalized.height, normalized.radius]);
      }
      throw new TypeError('builders.sizedCylinder or builders.cylinder is required to compile cylinder geo.');
    }
    case 'sphere': {
      if (typeof builders.sphere !== 'function') {
        throw new TypeError('builders.sphere is required to compile sphere geo.');
      }
      const unit = builders.sphere(normalized.segments, normalized.rings);
      return bakeDimensionsIntoGeometry(unit, [normalized.size[0] / 2, normalized.size[1] / 2, normalized.size[2] / 2]);
    }
    case 'capsule': {
      if (typeof builders.capsule !== 'function') {
        throw new TypeError('builders.capsule is required to compile capsule geo.');
      }
      return builders.capsule(normalized.radius, normalized.height, normalized.segments, normalized.rings);
    }
    case 'plane': {
      if (typeof builders.plane !== 'function') {
        throw new TypeError('builders.plane is required to compile plane geo.');
      }
      return builders.plane(normalized.width, normalized.depth, normalized.segments);
    }
    case 'grid': {
      if (typeof builders.grid !== 'function') {
        throw new TypeError('builders.grid is required to compile grid geo.');
      }
      return bakeDimensionsIntoGeometry(builders.grid(normalized.segments), [normalized.width, normalized.height, 1]);
    }
    case 'cone': {
      if (typeof builders.cone !== 'function') {
        throw new TypeError('builders.cone is required to compile cone geo.');
      }
      const unitHeight = builders.cone(normalized.radiusTop, normalized.radiusBottom, normalized.segments);
      return bakeDimensionsIntoGeometry(unitHeight, [1, normalized.height, 1]);
    }
    case 'icoSphere': {
      if (typeof builders.icoSphere !== 'function') {
        throw new TypeError('builders.icoSphere is required to compile icoSphere geo.');
      }
      return bakeDimensionsIntoGeometry(builders.icoSphere(normalized.subdivisions), [normalized.radius, normalized.radius, normalized.radius]);
    }
    case 'torus': {
      if (typeof builders.torus !== 'function') {
        throw new TypeError('builders.torus is required to compile torus geo.');
      }
      const tubeRatio = normalized.tubeRadius / normalized.radius;
      const unit = builders.torus(tubeRatio, normalized.segments, normalized.sides, normalized.arc, normalized.start);
      return bakeDimensionsIntoGeometry(unit, [normalized.radius, normalized.radius, normalized.radius]);
    }
    case 'circle': {
      if (typeof builders.circle !== 'function') {
        throw new TypeError('builders.circle is required to compile circle geo.');
      }
      const innerRatio = normalized.innerRadius / normalized.radius;
      return bakeDimensionsIntoGeometry(builders.circle(normalized.segments, innerRatio), [normalized.radius, normalized.radius, 1]);
    }
    case 'line': {
      if (typeof builders.line !== 'function') {
        throw new TypeError('builders.line is required to compile line geo.');
      }
      return builders.line(normalized.from, normalized.to, {
        radius: normalized.radius,
        radialSegments: normalized.radialSegments,
        maxVertices: options.maxVertices,
      });
    }
    case 'sweep': {
      if (typeof builders.sweep !== 'function') {
        throw new TypeError('builders.sweep is required to compile sweep geo.');
      }
      return builders.sweep({
        ...normalized,
        twist: normalized.twist * DEGREE_TO_RADIAN,
        maxVertices: options.maxVertices,
      });
    }
    case 'csg': {
      if (typeof builders.csg !== 'function') {
        throw new TypeError('builders.csg is required to compile csg geo.');
      }
      const baseGeometry = compileGeoDescriptor(normalized.base, builders, options);
      const cutterGeometry = compileGeoDescriptor(normalized.cutter, builders, options);
      return builders.csg({
        operation: normalized.operation,
        base: baseGeometry,
        cutter: cutterGeometry,
        cutterTransform: normalized.cutterTransform,
        name: normalized.name,
      });
    }
    case 'array': {
      if (typeof builders.array !== 'function') {
        throw new TypeError('builders.array is required to compile array geo.');
      }
      const itemGeometry = compileGeoDescriptor(normalized.item, builders, options);
      return builders.array({
        ...normalized,
        itemGeometry,
        maxVertices: options.maxVertices,
      });
    }
    default: {
      if (typeof builders.passthrough !== 'function') {
        throw new TypeError(`builders.passthrough is required to compile ${normalized.type} geo.`);
      }
      return builders.passthrough(normalized, options);
    }
  }
}
