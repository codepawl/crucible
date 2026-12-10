// Shared pieces of the force fields: the seeded lattice noise and the distance weight. No state and no random call
// outside the seeded lattice hash, so the same seed gives the same frames.

const SEED_MIXER = 0x9e3779b1;
const LATTICE_PRIME = [73856093, 19349663, 83492791];

function latticeValue(seed, x, y, z, channel) {
  let hash = Math.imul(seed ^ SEED_MIXER, 0x85ebca6b) ^ Math.imul(channel + 1, 0xc2b2ae35);
  hash ^= Math.imul(x, LATTICE_PRIME[0]) ^ Math.imul(y, LATTICE_PRIME[1]) ^ Math.imul(z, LATTICE_PRIME[2]);
  hash = Math.imul(hash ^ hash >>> 16, 0x7feb352d);
  hash = Math.imul(hash ^ hash >>> 15, 0x846ca68b);
  return ((hash ^ hash >>> 16) >>> 0) / 4294967296 * 2 - 1;
}

function smooth(fraction) {
  return fraction * fraction * (3 - 2 * fraction);
}

/** Trilinear value noise in [-1, 1] on an integer lattice, one independent channel per axis of the result. */
export function valueNoise(seed, x, y, z, channel) {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const cellZ = Math.floor(z);
  const fractionX = smooth(x - cellX);
  const fractionY = smooth(y - cellY);
  const fractionZ = smooth(z - cellZ);
  let total = 0;
  for (let corner = 0; corner < 8; corner++) {
    const offsetX = corner & 1;
    const offsetY = corner >> 1 & 1;
    const offsetZ = corner >> 2 & 1;
    const weight = (offsetX ? fractionX : 1 - fractionX) * (offsetY ? fractionY : 1 - fractionY) * (offsetZ ? fractionZ : 1 - fractionZ);
    total += weight * latticeValue(seed, cellX + offsetX, cellY + offsetY, cellZ + offsetZ, channel);
  }
  return total;
}

/** Weight of one field at `distance`: 1 at the source, shrinking with the falloff exponent, 0 beyond the radius. */
export function distanceWeight(field, distance) {
  if (field.radius > 0 && distance > field.radius) {
    return 0;
  }
  return field.falloff === 0 ? 1 : (1 + distance) ** -field.falloff;
}

export function checkedNumber(value, label, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be a number from ${minimum} to ${maximum}.`);
  }
  return value;
}

export function checkedVector(value, label, limit) {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new TypeError(`${label} must be [x, y, z].`);
  }
  return value.map(component => checkedNumber(component, label, -limit, limit));
}
