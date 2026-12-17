import { hashUnit } from './light-bake.js';
import { resolveVolumeFog } from './volumetric.js';

function resolveTraceVolume(volumeFog) {
  if (!volumeFog) return null;
  const resolved = resolveVolumeFog(volumeFog);
  if (!(resolved.density > 0)) return null;
  return {
    density: resolved.density,
    minimum: resolved.minimum,
    maximum: resolved.maximum,
    albedo: resolved.color,
    anisotropy: resolved.anisotropy,
    maxDistance: resolved.maxDistance,
  };
}

function volumeInterval(volume, originX, originY, originZ, directionX, directionY, directionZ, limit, out) {
  let entry = 0;
  let exit = Math.min(limit, volume.maxDistance);
  for (let axis = 0; axis < 3; axis++) {
    const origin = axis === 0 ? originX : axis === 1 ? originY : originZ;
    const direction = axis === 0 ? directionX : axis === 1 ? directionY : directionZ;
    if (direction === 0) {
      if (origin < volume.minimum[axis] || origin > volume.maximum[axis]) return false;
      continue;
    }
    const first = (volume.minimum[axis] - origin) / direction;
    const second = (volume.maximum[axis] - origin) / direction;
    entry = Math.max(entry, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
  }
  if (!(entry < exit)) return false;
  out[0] = entry;
  out[1] = exit;
  return true;
}

function henyeyGreensteinPhase(anisotropy, cosine) {
  const squared = anisotropy * anisotropy;
  return (1 - squared) / (4 * Math.PI * (1 + squared - 2 * anisotropy * cosine) ** 1.5);
}

function sampleHenyeyGreensteinCosine(anisotropy, unit) {
  if (Math.abs(anisotropy) < 1e-3) return 1 - 2 * unit;
  const squared = anisotropy * anisotropy;
  const ratio = (1 - squared) / (1 - anisotropy + 2 * anisotropy * unit);
  return Math.max(-1, Math.min(1, (1 + squared - ratio * ratio) / (2 * anisotropy)));
}

// The fog a path of the irradiance grid crosses. It is optional and lives here, so a trace of a scene without fog runs the plain gatherer.

/** Scattering events one path may have, as many orders as Cycles keeps for the fog of the reference scenes. */
export const MAXIMUM_FOG_SCATTERS = 8;

/**
 * The fog along one leg of a grid path, from the same box, density, colour and Henyey-Greenstein anisotropy the renderer's
 * `environment.volumeFog` uses. It returns null when the lighting has no fog. Otherwise it returns
 * `medium(origin, direction, distance, throughput, sum, texelIndex, sample, leg)`, which treats the leg as a volumetric path:
 * the path scatters inside the fog with the probability that a photon would, and otherwise reaches the surface beyond with
 * its throughput intact. A scattering adds the sun the point sees (one shadow ray, phase weighted) to `sum`, multiplies
 * `throughput` by the fog colour, moves `origin` to the point, turns `direction` by a Henyey-Greenstein draw, and returns
 * true: the path goes on from there, so light that the fog scatters again and again stays in the fog instead of being lost.
 */
export function createGridMedium({ lighting, sun, tracer, scale }) {
  const volume = resolveTraceVolume(lighting.volumeFog);
  if (!volume) return null;
  const interval = [0, 0];
  const reachInterval = [0, 0];
  const skyMean = lighting.skyMean ?? null;
  const shadowReach = scale * 1e6;
  function medium(origin, direction, distance, throughput, sum, texelIndex, sample, leg, singleSum = null) {
    if (!volumeInterval(volume, origin[0], origin[1], origin[2], direction[0], direction[1], direction[2], distance, interval)) return false;
    const scatteredShare = 1 - Math.exp(-volume.density * (interval[1] - interval[0]));
    const seed = leg * 4;
    if (hashUnit(texelIndex, sample, seed + 200) >= scatteredShare) return false;
    const along = interval[0] - Math.log(1 - hashUnit(texelIndex, sample, seed + 201) * scatteredShare) / volume.density;
    for (let axis = 0; axis < 3; axis++) origin[axis] += direction[axis] * along;
    if (sun) {
      const sunBlocked = tracer.trace(origin[0], origin[1], origin[2], sun.direction[0], sun.direction[1], sun.direction[2], shadowReach, true).nearestTriangle >= 0;
      if (!sunBlocked) {
        const phase = henyeyGreensteinPhase(volume.anisotropy, direction[0] * sun.direction[0] + direction[1] * sun.direction[1] + direction[2] * sun.direction[2]);
        const sunLight = sunTransmittance(volume, origin, sun.direction, interval);
        for (let channel = 0; channel < 3; channel++) {
          const scattered = throughput[channel] * volume.albedo[channel] * sun.color[channel] * phase * sunLight;
          sum[channel] += scattered;
          // The sun scattered once on the first leg is what the fog on screen adds along the view ray.
          if (singleSum && leg === 0) singleSum[channel] += scattered;
        }
      }
    }
    for (let channel = 0; channel < 3; channel++) throughput[channel] *= volume.albedo[channel];
    turnDirection(direction, sampleHenyeyGreensteinCosine(volume.anisotropy, hashUnit(texelIndex, sample, seed + 202)), 2 * Math.PI * hashUnit(texelIndex, sample, seed + 203));
    return true;
  }
  // How much of the sun the fog lets through to a point on a surface.
  medium.sunReaching = point => (sun ? sunTransmittance(volume, point, sun.direction, reachInterval) : 1);
  // The sky the path sees after it left the fog, as the mean radiance of the sky (an even sky, not one per direction).
  medium.addSky = (throughput, sum) => {
    if (!skyMean) return;
    for (let channel = 0; channel < 3; channel++) sum[channel] += throughput[channel] * skyMean[channel];
  };
  return medium;
}

/** The mean radiance of an environment map over the sphere, or null when there is no map. */
export function meanSkyRadiance(map) {
  if (!map?.data) return null;
  const { width, height, channels, data, intensity } = map;
  const total = [0, 0, 0];
  let weightSum = 0;
  for (let row = 0; row < height; row++) {
    const weight = Math.sin(((row + 0.5) / height) * Math.PI);
    for (let column = 0; column < width; column++) {
      const base = (row * width + column) * channels;
      for (let channel = 0; channel < 3; channel++) total[channel] += data[base + channel] * weight;
      weightSum += weight;
    }
  }
  return total.map(value => (value * intensity) / weightSum);
}

/** The share of the sun that reaches a point inside the fog: the fog's extinction along the way to the sun. */
function sunTransmittance(volume, origin, sunDirection, interval) {
  if (!volumeInterval(volume, origin[0], origin[1], origin[2], sunDirection[0], sunDirection[1], sunDirection[2], Infinity, interval)) return 1;
  return Math.exp(-volume.density * (interval[1] - interval[0]));
}

/** Turns `direction` (a unit vector) in place by the polar angle whose cosine is given, around it by `azimuth`. */
function turnDirection(direction, cosine, azimuth) {
  const [x, y, z] = direction;
  const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  const helperIsX = Math.abs(x) < 0.9;
  // tangent = normalize(helper x direction), bitangent = direction x tangent
  const tangentX = helperIsX ? 0 : -z;
  const tangentY = helperIsX ? z : 0;
  const tangentZ = helperIsX ? -y : x;
  const tangentLength = Math.hypot(tangentX, tangentY, tangentZ);
  const firstX = tangentX / tangentLength;
  const firstY = tangentY / tangentLength;
  const firstZ = tangentZ / tangentLength;
  const secondX = y * firstZ - z * firstY;
  const secondY = z * firstX - x * firstZ;
  const secondZ = x * firstY - y * firstX;
  const cosineAzimuth = Math.cos(azimuth) * sine;
  const sineAzimuth = Math.sin(azimuth) * sine;
  direction[0] = x * cosine + firstX * cosineAzimuth + secondX * sineAzimuth;
  direction[1] = y * cosine + firstY * cosineAzimuth + secondY * sineAzimuth;
  direction[2] = z * cosine + firstZ * cosineAzimuth + secondZ * sineAzimuth;
}
