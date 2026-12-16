import { createNoiseHeight } from '../../src/terrain.js';
import { wakeTrail } from '../../src/ocean-wake.js';
const { sin, cos, abs } = Math;
const noise = createNoiseHeight(
  { featureSize: 9, amplitude: 3, warp: 3, warpFeatureSize: 11, mountainMask: () => 0 },
  17,
);
const ridge = createNoiseHeight(
  { featureSize: 48, amplitude: 12, mountainAmplitude: 64, warp: 15, warpFeatureSize: 42, mountainMask: () => 1 },
  59,
);
export function height(x, z) {
  const edge = Math.min(abs(x) - 24 - 7 * sin(z * 0.135) - 4 * cos(z * 0.31) - 8 * cos(z * 0.052), z + 128);
  const shore = edge * 0.31 + noise(x, z);
  const range = Math.max(abs(x) * 0.95, -z * 0.46);
  const mountain = Math.min(1, Math.max(0, (range - 56) / 32));
  return (
    Math.min(shore, 8 + noise(x * 0.4, z * 0.4) * 3) +
    mountain * (12 + ridge(x, z) * 0.72 + 10 * sin(x * 0.078 + z * 0.03))
  );
}
const sternAt = (t) => ({ x: 0, z: 22 - 3.25 * t, speed: 3.25 });
export function sampleLake(time) {
  if (!Number.isFinite(time) || time < 0 || time > 25) throw new RangeError('Pass a lake time from 0 to 25 seconds.');

  const { z } = sternAt(time);
  const dusk = time < 18 ? 0 : 1;
  let eye,
    target,
    fov = 46;
  if (time < 5) {
    eye = [-8 + time * 1.25, 1.25 + time * 0.16, 8 - time * 2];
    target = [1, 2, -39];
  } else if (time < 12) {
    const u = time - 5;
    eye = [-2.65 + u * 0.41, 2.4 + 0.35 * sin(u * 0.49), z + 7.4];
    target = [0, 1.62, z - 4.5];
  } else if (time < 18) {
    const u = time - 12;
    eye = [10 * cos(u * 0.175), 7.9 - 0.55 * u, z - 2.5 + 10 * sin(u * 0.175)];
    target = [0, 0.1, z - 3];
  } else {
    const u = time - 18;
    eye = [0.35 * u, 2.1 + u * 0.47, z + 7.8 + u * 0.86];
    target = [0, 1.99, z - 7];
  }

  // Leave four fading samples past the visible 18 m so wakeTrail can cull its weakest points.
  const wake = wakeTrail({
    sample: sternAt,
    time,
    lifetime: ((18 / 3.25) * 36) / 32,
    width: 1.73,
    strength: 1,
    count: 36,
  }).slice(0, 32);
  // The opening shot looks across undisturbed water.
  return { eye, target, z, fov, dusk, wake, visible: time >= 5 };
}
