import {LAUNCH_SPEED} from '../../src/launch-wake.js'
import { oceanSurfaceAt } from '../../src/ocean-waves.js';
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
// Long folds define the skyline. Smaller ridges only emerge beyond the lake banks.
function rockFolds(x, z) {
  const flank = z * 0.042 + x * 0.086;
  const strata = noise(x * 0.72, z * 0.36);
  return 7 * sin(flank + strata * 0.19) + 6 * cos(x * 0.053 - z * 0.06) + 2.7 * strata;
}

export function height(x, z) {
  const edge = Math.min(abs(x) - 24 - 7 * sin(z * 0.135) - 4 * cos(z * 0.31) - 8 * cos(z * 0.052), z + 128);
  const shore = edge * 0.31 + noise(x, z);
  const range = Math.max(abs(x) * 0.95, -z * 0.46);
  const mountain = Math.min(1, Math.max(0, (range - 56) / 32));
  return (
    Math.min(shore, 8 + noise(x * 0.4, z * 0.4) * 3) +
    mountain * (19 + ridge(x, z) * 0.85 + rockFolds(x, z))
  );
}
const sternAt = (t) => ({ x: 0, z: 22 - LAUNCH_SPEED * t, speed: LAUNCH_SPEED });
export function sampleLake(time, panorama = false) {
  if (!Number.isFinite(time) || time < 0 || time > 25) throw new RangeError('Pass a lake time from 0 to 25 seconds.');

  const { z } = sternAt(time);
  const dusk = panorama || time < 18 ? 0 : 1;
  let eye,
    target,
    fov = 46;
  if (panorama) {
    ({ eye, target, fov } = panoramaCamera(time, z));
  } else if (time < 5) {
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
    lifetime: ((18 / LAUNCH_SPEED) * 36) / 32,
    width: 1.73,
    strength: 1,
    count: 36,
  }).slice(0, 32);
  // The opening shot looks across undisturbed water.
  return { eye, target, z, fov, dusk, wake, visible: time >= 5 };
}

// Sample on the same wave clock as the surface. Positive pitch raises the bow (negative Z).
export function sampleHull(waves, sternZ, time) {
  const level = (x, offset) => oceanSurfaceAt(waves, x, sternZ - 2.4 + offset, time * 0.74, 0.4).height * 0.69;
  const bow = level(0, -1.83);
  const stern = level(0, 1.83);
  const port = level(-0.87, 0);
  const starboard = level(0.87, 0);
  return {
    height: (bow + stern + port + starboard) / 4 - 0.052,
    pitch: 0.03 + Math.atan2(bow - stern, 3.66),
    roll: Math.atan2(starboard - port, 1.74),
  };
}

// Keep all four shots within the photographed field of view.
function panoramaCamera(time, z) {
  let eye,
    target,
    fov = 44;
  if (time < 5) {
    eye = [-2.8 + time * 0.73, 1.15 + 0.15 * time, 9 - time * 2.55];
    target = [2.6 + time * 0.95, 3.6, -24];
  } else if (time < 12) {
    const t = time - 5;
    eye = [-3.25 + 0.45 * t, 2.15 + 0.15 * t, z + 7.4];
    target = [0, 1.8, z - 5.3];
  } else if (time < 18) {
    const t = time - 12;
    eye = [7.15 - 0.48 * t, 7.4 - 0.5 * t, z + 1.8 + t * 0.74];
    target = [0, 0, z - 2.4];
  } else {
    const t = time - 18;
    eye = [-2.1 - t * 0.45, 2.1 + 0.45 * t, z + 6.75 + t * 0.54];
    target = [0, 2.5, z - 7];
  }
  return { eye, target, fov };
}
