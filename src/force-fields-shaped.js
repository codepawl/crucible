// Five force fields that read the position more closely than wind or drag do: harmonic (a damped spring), charge
// (softened inverse square), lennardJones (repel close, attract far), guide (pull along a curve) and texture (gradient
// or curl of seeded noise). They plug into
// the same evaluation as the older fields (`force-fields.js`), so particles, hair, cloth and bodies all get them.
import { checkedNumber, checkedVector, distanceWeight, valueNoise } from './force-field-math.js';

export const SHAPED_FORCE_FIELD_TYPES = Object.freeze(['harmonic', 'charge', 'lennardJones', 'guide', 'texture']);
export const SHAPED_FIELD_KEYS = Object.freeze(['stiffness', 'damping', 'restLength', 'softening', 'curve', 'closed', 'along', 'swirl', 'mode', 'size']);
export const SHAPED_FORCE_FIELD_LIMITS = Object.freeze({ maxCurvePoints: 128, maxSoftening: 100, minSoftening: 0.001, maxRestLength: 100, minSize: 0.001, maxSize: 100, closestApproach: 0.8 });
export const TEXTURE_MODES = Object.freeze(['gradient', 'curl']);

// A step this long is the longest any solver here takes (rigid bodies at 60 Hz); a shorter step allows a stiffer spring.
export const DEFAULT_SPRING_STEP_SECONDS = 1 / 60;
const NOISE_DERIVATIVE_STEP = 1 / 64;
const TINY = 1e-12;

/**
 * Largest spring constant and damping that stay stable for one solver step. With semi-implicit Euler a spring of
 * stiffness k and damping c is stable when sqrt(k) * step <= 1 and c * step <= 1 (the exact bound is 2 and 1; this keeps
 * a margin so the motion does not ring), which is `k <= 1 / step^2` and `c <= 1 / step`.
 */
export function stableSpringLimits(stepSeconds = DEFAULT_SPRING_STEP_SECONDS) {
  if (typeof stepSeconds !== 'number' || !Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new RangeError('stepSeconds must be a number above 0.');
  }
  // Rounded so a step like 1/60 gives 3600, not 3599.9996.
  return { stiffness: Number((1 / (stepSeconds * stepSeconds)).toPrecision(6)), damping: Number((1 / stepSeconds).toPrecision(6)) };
}

const pathCache = new WeakMap();

// The curve is the polyline through the points (closed adds the segment back to the first), so at most 128 segments are searched.
function pathOf(field) {
  let path = pathCache.get(field);
  if (!path) {
    path = field.closed ? [...field.curve, field.curve[0]] : field.curve;
    pathCache.set(field, path);
  }
  return path;
}

function normalizeCurve(field, name, maxRange) {
  const limit = SHAPED_FORCE_FIELD_LIMITS.maxCurvePoints;
  if (!Array.isArray(field.curve) || field.curve.length < 2 || field.curve.length > limit) {
    throw new RangeError(`${name} curve must be a list of 2 to ${limit} points, each [x, y, z].`);
  }
  const curve = field.curve.map((point, index) => checkedVector(point, `${name} curve point ${index + 1}`, maxRange));
  if (field.closed !== undefined && typeof field.closed !== 'boolean') {
    throw new TypeError(`${name} closed must be true or false.`);
  }
  return { curve, closed: field.closed ?? false };
}

const SPRING_RAW_LIMIT = 1e6;

// The spring that reaches the solver is strength * stiffness and strength * damping (the weight never exceeds strength),
// so those products are what must stay under the stable limit for the solver's step.
function normalizeHarmonic(field, name, maxRange, stepSeconds) {
  const limits = stableSpringLimits(stepSeconds);
  const strength = field.strength ?? 1;
  if (strength < 0) {
    throw new RangeError(`${name} strength must be a number from 0 to 1000 for a harmonic field (a negative spring pushes away and grows without bound).`);
  }
  const stiffness = checkedNumber(field.stiffness ?? 1, `${name} stiffness`, 0, SPRING_RAW_LIMIT);
  const damping = checkedNumber(field.damping ?? 0, `${name} damping`, 0, SPRING_RAW_LIMIT);
  const step = `a ${Number(stepSeconds.toPrecision(4))} s step`;
  if (strength * stiffness > limits.stiffness) {
    throw new RangeError(`${name} effective stiffness (strength ${strength} * stiffness ${stiffness} = ${strength * stiffness}) must be at most ${limits.stiffness} for ${step}. Lower strength or stiffness.`);
  }
  if (strength * damping > limits.damping) {
    throw new RangeError(`${name} effective damping (strength ${strength} * damping ${damping} = ${strength * damping}) must be at most ${limits.damping} for ${step}. Lower strength or damping.`);
  }
  return { stiffness, damping, restLength: checkedNumber(field.restLength ?? 0, `${name} restLength (metres)`, 0, SHAPED_FORCE_FIELD_LIMITS.maxRestLength) };
}

/**
 * Springs on one object add, and in the worst case they all overlap, so the stable limit applies to the sum of
 * strength * stiffness and the sum of strength * damping over every harmonic field of the list.
 */
export function checkSpringSum(fields, label, stepSeconds = DEFAULT_SPRING_STEP_SECONDS) {
  const springs = fields.filter(field => field.type === 'harmonic');
  if (springs.length < 2) return;
  const limits = stableSpringLimits(stepSeconds);
  const step = `a ${Number(stepSeconds.toPrecision(4))} s step`;
  const stiffness = springs.reduce((total, field) => total + field.strength * field.stiffness, 0);
  const damping = springs.reduce((total, field) => total + field.strength * field.damping, 0);
  if (stiffness > limits.stiffness) {
    throw new RangeError(`${label}: the ${springs.length} harmonic fields add up to an effective stiffness of ${stiffness}, over the limit ${limits.stiffness} for ${step}. Lower their strength or stiffness.`);
  }
  if (damping > limits.damping) {
    throw new RangeError(`${label}: the ${springs.length} harmonic fields add up to an effective damping of ${damping}, over the limit ${limits.damping} for ${step}. Lower their strength or damping.`);
  }
}

/** The extra checked keys of a harmonic, charge, guide or texture field; `maxStrength` bounds the signed gains. */
export function normalizeShapedField(field, name, { maxStrength, maxRange, stepSeconds = DEFAULT_SPRING_STEP_SECONDS }) {
  if (field.type === 'harmonic') {
    return normalizeHarmonic(field, name, maxRange, stepSeconds);
  }
  if (field.type === 'charge') {
    const { minSoftening, maxSoftening } = SHAPED_FORCE_FIELD_LIMITS;
    return { softening: checkedNumber(field.softening ?? 0.1, `${name} softening`, minSoftening, maxSoftening) };
  }
  if (field.type === 'lennardJones') {
    const { minSize, maxSize } = SHAPED_FORCE_FIELD_LIMITS;
    return { size: checkedNumber(field.size ?? 0.5, `${name} size (metres)`, minSize, maxSize) };
  }
  if (field.type === 'guide') {
    const result = normalizeCurve(field, name, maxRange);
    result.along = checkedNumber(field.along ?? 0, `${name} along`, -maxStrength, maxStrength);
    result.swirl = checkedNumber(field.swirl ?? 0, `${name} swirl`, -maxStrength, maxStrength);
    result.softening = checkedNumber(field.softening ?? 0.05, `${name} softening`, SHAPED_FORCE_FIELD_LIMITS.minSoftening, SHAPED_FORCE_FIELD_LIMITS.maxSoftening);
    return result;
  }
  if (field.mode !== undefined && !TEXTURE_MODES.includes(field.mode)) {
    throw new RangeError(`${name} mode must be one of ${TEXTURE_MODES.join(', ')}.`);
  }
  return {
    mode: field.mode ?? 'gradient',
    scale: checkedNumber(field.scale ?? 1, `${name} scale`, 0.001, 1000),
    rate: checkedNumber(field.rate ?? 0, `${name} rate`, 0, 100),
  };
}

// A non-finite component (from a non-finite input a solver already lost) becomes 0 instead of spreading. Nothing else is clamped:
// inside the checked limits the spring is a stable linear system, so a valid run is never altered.
const finiteOrZero = value => (Number.isFinite(value) ? value : 0);

function addHarmonic(field, offsetX, offsetY, offsetZ, velocity, weight, target, targetOffset) {
  const distance = Math.hypot(offsetX, offsetY, offsetZ);
  // Stretch beyond the rest shell pulls inward; a point inside the shell is pushed out. On the shell centre there is no direction.
  const stretch = field.restLength === 0 ? 1 : (distance < TINY ? 0 : 1 - field.restLength / distance);
  target[targetOffset] += finiteOrZero(-weight * (field.stiffness * stretch * offsetX + field.damping * velocity[0]));
  target[targetOffset + 1] += finiteOrZero(-weight * (field.stiffness * stretch * offsetY + field.damping * velocity[1]));
  target[targetOffset + 2] += finiteOrZero(-weight * (field.stiffness * stretch * offsetZ + field.damping * velocity[2]));
}

function addCharge(field, offsetX, offsetY, offsetZ, weight, target, targetOffset) {
  const softenedSquare = offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ + field.softening * field.softening;
  const scale = weight / (softenedSquare * Math.sqrt(softenedSquare));
  target[targetOffset] -= offsetX * scale;
  target[targetOffset + 1] -= offsetY * scale;
  target[targetOffset + 2] -= offsetZ * scale;
}

// Radial push of the 12-6 potential, 2 x^13 - x^7 with x = size / distance: zero at distance size * 2^(1/6), outward
// (repelling) inside it and inward beyond it. The distance is held at 0.8 * size so the push stays at most about 31.6
// times `strength`, and a particle on the centre gets no direction instead of an infinite push.
function addLennardJones(field, offsetX, offsetY, offsetZ, weight, target, targetOffset) {
  const distance = Math.hypot(offsetX, offsetY, offsetZ);
  if (distance < TINY) return;
  const ratio = field.size / Math.max(distance, field.size * SHAPED_FORCE_FIELD_LIMITS.closestApproach);
  const ratioSixth = (ratio * ratio * ratio) ** 2;
  const push = weight * ratio * ratioSixth * (2 * ratioSixth - 1) / distance;
  target[targetOffset] += offsetX * push;
  target[targetOffset + 1] += offsetY * push;
  target[targetOffset + 2] += offsetZ * push;
}

// Closest point of the sampled polyline: writes the point to `nearest` and the unit tangent of its segment to `tangent`.
function nearestOnPath(path, position, nearest, tangent) {
  let best = Infinity;
  for (let index = 0; index + 1 < path.length; index++) {
    const start = path[index];
    const segmentX = path[index + 1][0] - start[0];
    const segmentY = path[index + 1][1] - start[1];
    const segmentZ = path[index + 1][2] - start[2];
    const lengthSquared = segmentX * segmentX + segmentY * segmentY + segmentZ * segmentZ;
    if (lengthSquared < TINY) continue;
    const along = ((position[0] - start[0]) * segmentX + (position[1] - start[1]) * segmentY + (position[2] - start[2]) * segmentZ) / lengthSquared;
    const fraction = Math.min(1, Math.max(0, along));
    const pointX = start[0] + segmentX * fraction;
    const pointY = start[1] + segmentY * fraction;
    const pointZ = start[2] + segmentZ * fraction;
    const distanceSquared = (position[0] - pointX) ** 2 + (position[1] - pointY) ** 2 + (position[2] - pointZ) ** 2;
    if (distanceSquared < best) {
      best = distanceSquared;
      const length = Math.sqrt(lengthSquared);
      nearest[0] = pointX;
      nearest[1] = pointY;
      nearest[2] = pointZ;
      tangent[0] = segmentX / length;
      tangent[1] = segmentY / length;
      tangent[2] = segmentZ / length;
    }
  }
  return best < Infinity;
}

const scratchNearest = [0, 0, 0];
const scratchTangent = [0, 0, 0];

function addGuide(field, position, target, targetOffset) {
  if (!nearestOnPath(pathOf(field), position, scratchNearest, scratchTangent)) return;
  const towardX = scratchNearest[0] - position[0];
  const towardY = scratchNearest[1] - position[1];
  const towardZ = scratchNearest[2] - position[2];
  const distance = Math.hypot(towardX, towardY, towardZ);
  const weight = distanceWeight(field, distance);
  if (weight === 0) return;
  // Near the curve the pull and swirl fade to zero over `softening` metres, so a particle settles instead of jittering.
  const core = distance / (distance + field.softening);
  const inverseDistance = distance < TINY ? 0 : 1 / distance;
  const [tangentX, tangentY, tangentZ] = scratchTangent;
  const radialX = -towardX * inverseDistance;
  const radialY = -towardY * inverseDistance;
  const radialZ = -towardZ * inverseDistance;
  const swirlX = tangentY * radialZ - tangentZ * radialY;
  const swirlY = tangentZ * radialX - tangentX * radialZ;
  const swirlZ = tangentX * radialY - tangentY * radialX;
  const pull = field.strength * core * inverseDistance;
  target[targetOffset] += weight * (towardX * pull + tangentX * field.along + swirlX * field.swirl * core);
  target[targetOffset + 1] += weight * (towardY * pull + tangentY * field.along + swirlY * field.swirl * core);
  target[targetOffset + 2] += weight * (towardZ * pull + tangentZ * field.along + swirlZ * field.swirl * core);
}

function noiseAt(field, x, y, z, channel) {
  return valueNoise(field.seed, x, y, z, channel);
}

// Central difference of one noise channel along one axis, in noise units per lattice cell.
function noiseSlope(field, x, y, z, channel, axis) {
  const step = NOISE_DERIVATIVE_STEP;
  const ahead = [x, y, z];
  const behind = [x, y, z];
  ahead[axis] += step;
  behind[axis] -= step;
  return (noiseAt(field, ahead[0], ahead[1], ahead[2], channel) - noiseAt(field, behind[0], behind[1], behind[2], channel)) / (2 * step);
}

function addTexture(field, position, time, weight, target, targetOffset) {
  const drift = time * field.rate;
  const x = position[0] * field.scale + drift;
  const y = position[1] * field.scale + drift;
  const z = position[2] * field.scale + drift;
  if (field.mode === 'gradient') {
    for (let axis = 0; axis < 3; axis++) {
      target[targetOffset + axis] -= weight * noiseSlope(field, x, y, z, 0, axis);
    }
    return;
  }
  // Curl of a noise vector potential: divergence free, so it swirls and never piles particles up.
  target[targetOffset] += weight * (noiseSlope(field, x, y, z, 2, 1) - noiseSlope(field, x, y, z, 1, 2));
  target[targetOffset + 1] += weight * (noiseSlope(field, x, y, z, 0, 2) - noiseSlope(field, x, y, z, 2, 0));
  target[targetOffset + 2] += weight * (noiseSlope(field, x, y, z, 1, 0) - noiseSlope(field, x, y, z, 0, 1));
}

/** Adds the acceleration of one shaped field into `target`. Same contract as `addFieldAcceleration`. */
export function addShapedAcceleration(field, position, velocity, time, target, targetOffset) {
  if (field.type === 'guide') {
    addGuide(field, position, target, targetOffset);
    return;
  }
  const offsetX = position[0] - field.position[0];
  const offsetY = position[1] - field.position[1];
  const offsetZ = position[2] - field.position[2];
  const weight = distanceWeight(field, Math.hypot(offsetX, offsetY, offsetZ)) * field.strength;
  if (weight === 0) return;
  if (field.type === 'harmonic') {
    addHarmonic(field, offsetX, offsetY, offsetZ, velocity, weight, target, targetOffset);
  } else if (field.type === 'charge') {
    addCharge(field, offsetX, offsetY, offsetZ, weight, target, targetOffset);
  } else if (field.type === 'lennardJones') {
    addLennardJones(field, offsetX, offsetY, offsetZ, weight, target, targetOffset);
  } else {
    addTexture(field, position, time, weight, target, targetOffset);
  }
}
