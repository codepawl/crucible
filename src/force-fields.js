// Force fields: wind, turbulence, vortex, drag and magnet, plus harmonic, charge, lennardJones, guide and texture (force-fields-shaped.js).
// One evaluation turns a field, a position, a velocity and a time into an acceleration, so particles, hair, cloth and
// bodies all read the same fields. There is no state and no random call outside the seeded lattice hash, so the same
// seed gives the same frames.
import { checkedNumber, checkedVector, distanceWeight, valueNoise } from './force-field-math.js';
import { SHAPED_FIELD_KEYS, SHAPED_FORCE_FIELD_TYPES, addShapedAcceleration, checkSpringSum, normalizeShapedField } from './force-fields-shaped.js';

export const FORCE_FIELD_TYPES = Object.freeze(['wind', 'turbulence', 'vortex', 'drag', 'magnet']);
export const FORCE_FIELD_LIMITS = Object.freeze({ maxFields: 8, maxStrength: 1000, maxRange: 10000 });

export const ALL_FORCE_FIELD_TYPES = Object.freeze([...FORCE_FIELD_TYPES, ...SHAPED_FORCE_FIELD_TYPES]);
const FIELD_KEYS = ['type', 'strength', 'position', 'direction', 'axis', 'falloff', 'radius', 'seed', 'scale', 'rate', ...SHAPED_FIELD_KEYS];

function unitVector(vector, label) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (length === 0) {
    throw new RangeError(`${label} must not be the zero vector.`);
  }
  return vector.map(component => component / length);
}

/**
 * Validate a list of force fields into plain bounded objects. `strength` is an acceleration in m/s2 (for drag, a rate
 * in 1/s). `falloff` is the exponent of 1 / (1 + distance) from `position` (0 means no falloff) and `radius` cuts the
 * field off beyond that distance (0 means no cutoff). Turbulence takes `scale` (cycles per metre) and `rate`
 * (cycles per second). The shaped types (harmonic, charge, guide, texture) add their own keys; `stepSeconds` is the
 * longest solver step the springs must stay stable for.
 */
export function normalizeForceFields(input, label = 'Force fields', { stepSeconds } = {}) {
  if (!Array.isArray(input) || input.length > FORCE_FIELD_LIMITS.maxFields) {
    throw new RangeError(`${label} must be a list of at most ${FORCE_FIELD_LIMITS.maxFields} fields.`);
  }
  const fields = input.map((field, index) => {
    const name = `${label} ${index + 1}`;
    if (field === null || typeof field !== 'object' || Array.isArray(field)) {
      throw new TypeError(`${name} must be an object.`);
    }
    const unknown = Object.keys(field).filter(key => !FIELD_KEYS.includes(key));
    if (unknown.length) {
      throw new RangeError(`${name} has unknown fields: ${unknown.join(', ')}. Known: ${FIELD_KEYS.join(', ')}.`);
    }
    if (!ALL_FORCE_FIELD_TYPES.includes(field.type)) {
      throw new RangeError(`${name} type must be one of ${ALL_FORCE_FIELD_TYPES.join(', ')}.`);
    }
    const seed = field.seed ?? 1;
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError(`${name} seed must be an integer from 0 to 4294967295.`);
    }
    const result = {
      type: field.type,
      strength: checkedNumber(field.strength ?? 1, `${name} strength`, -FORCE_FIELD_LIMITS.maxStrength, FORCE_FIELD_LIMITS.maxStrength),
      position: checkedVector(field.position ?? [0, 0, 0], `${name} position`, FORCE_FIELD_LIMITS.maxRange),
      falloff: checkedNumber(field.falloff ?? 0, `${name} falloff`, 0, 8),
      radius: checkedNumber(field.radius ?? 0, `${name} radius`, 0, FORCE_FIELD_LIMITS.maxRange),
      seed,
    };
    if (field.type === 'wind') {
      result.direction = unitVector(checkedVector(field.direction ?? [1, 0, 0], `${name} direction`, 1000), `${name} direction`);
    }
    if (field.type === 'vortex') {
      result.axis = unitVector(checkedVector(field.axis ?? [0, 1, 0], `${name} axis`, 1000), `${name} axis`);
    }
    if (field.type === 'turbulence') {
      result.scale = checkedNumber(field.scale ?? 1, `${name} scale`, 0.001, 1000);
      result.rate = checkedNumber(field.rate ?? 0.5, `${name} rate`, 0, 100);
    }
    if (SHAPED_FORCE_FIELD_TYPES.includes(field.type)) {
      Object.assign(result, normalizeShapedField({ ...field }, name, { maxStrength: FORCE_FIELD_LIMITS.maxStrength, maxRange: FORCE_FIELD_LIMITS.maxRange, stepSeconds }));
    }
    return Object.freeze(result);
  });
  checkSpringSum(fields, label, stepSeconds);
  return fields;
}

// Distance weight of one field at a point: 1 at the field's position, shrinking with the falloff exponent.
function reach(field, offsetX, offsetY, offsetZ) {
  if (field.falloff === 0 && field.radius === 0) {
    return 1;
  }
  return distanceWeight(field, Math.hypot(offsetX, offsetY, offsetZ));
}

/**
 * Adds the acceleration of one field at `position` (moving at `velocity`, at `time`) into `target`, a 3-number array
 * or typed array at `targetOffset`. Allocation free, so a solver can call it for every particle every substep.
 */
export function addFieldAcceleration(field, position, velocity, time, target, targetOffset = 0) {
  if (SHAPED_FORCE_FIELD_TYPES.includes(field.type)) {
    addShapedAcceleration(field, position, velocity, time, target, targetOffset);
    return;
  }
  const offsetX = position[0] - field.position[0];
  const offsetY = position[1] - field.position[1];
  const offsetZ = position[2] - field.position[2];
  const weight = reach(field, offsetX, offsetY, offsetZ) * field.strength;
  if (weight === 0) {
    return;
  }
  if (field.type === 'wind') {
    for (let axis = 0; axis < 3; axis++) target[targetOffset + axis] += field.direction[axis] * weight;
  } else if (field.type === 'drag') {
    for (let axis = 0; axis < 3; axis++) target[targetOffset + axis] -= velocity[axis] * weight;
  } else if (field.type === 'magnet') {
    const distance = Math.hypot(offsetX, offsetY, offsetZ);
    if (distance < 1e-9) return;
    target[targetOffset] -= offsetX / distance * weight;
    target[targetOffset + 1] -= offsetY / distance * weight;
    target[targetOffset + 2] -= offsetZ / distance * weight;
  } else if (field.type === 'vortex') {
    const [axisX, axisY, axisZ] = field.axis;
    const swirlX = axisY * offsetZ - axisZ * offsetY;
    const swirlY = axisZ * offsetX - axisX * offsetZ;
    const swirlZ = axisX * offsetY - axisY * offsetX;
    const swirlLength = Math.hypot(swirlX, swirlY, swirlZ);
    if (swirlLength < 1e-9) return;
    target[targetOffset] += swirlX / swirlLength * weight;
    target[targetOffset + 1] += swirlY / swirlLength * weight;
    target[targetOffset + 2] += swirlZ / swirlLength * weight;
  } else {
    const frequency = field.scale;
    const drift = time * field.rate;
    for (let axis = 0; axis < 3; axis++) {
      target[targetOffset + axis] += weight * valueNoise(field.seed, position[0] * frequency + drift, position[1] * frequency + drift, position[2] * frequency + drift, axis);
    }
  }
}

/** Sum of every field's acceleration into `target` (zeroed first). Returns `target`. */
export function evaluateForceFields(fields, position, velocity, time, target) {
  target[0] = 0;
  target[1] = 0;
  target[2] = 0;
  for (const field of fields) {
    addFieldAcceleration(field, position, velocity, time, target);
  }
  return target;
}

/** True when a field's value depends on time, so a hair build or a cached frame cannot be reused across times. */
export function isTimeVarying(field) {
  return field.type === 'turbulence' || (field.type === 'texture' && field.rate > 0);
}
