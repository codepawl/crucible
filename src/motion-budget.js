import { LARGE_SCENE } from './large-scene.js';
import { MAX_KEYS_PER_TRACK } from './motion-validation.js';

const standard = Object.freeze({ maxTracks: 128, maxKeyframes: 2048, maxKeyframesPerTrack: MAX_KEYS_PER_TRACK });

export function motionLimits(large) {
  return large ? LARGE_SCENE : standard;
}

export function ikChannels(solvers) {
  const channels = [];
  for (const [index, solver] of solvers.entries()) {
    for (const name of ['target', 'pole', 'weight']) {
      const keys = solver[name]?.keyframes;
      if (keys) channels.push({ path: `motion.ik[${index}].${name}.keyframes`, keys });
    }
  }
  return channels;
}

export function keyCapacity(used, count, limit, perTrack) {
  const available = Math.max(0, Math.min(limit - used, perTrack));
  return { available, excess: Math.max(0, count - available) };
}

export function repeatedTime(keys) {
  const seen = new Set();
  for (const [index, key] of keys.entries()) {
    if (seen.has(key.time)) return index;
    seen.add(key.time);
  }
  return -1;
}
