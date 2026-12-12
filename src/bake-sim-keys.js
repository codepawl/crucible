import { quat } from 'gl-matrix';
import { MAX_STORED_MORPH_TARGETS } from './shader-registry.js';

export const BAKE_KEY_LIMITS = Object.freeze({
  frames: 2000,
  points: 100_000,
  instances: 10_000,
  samples: 1_000_000,
  framesPerSecond: 1000,
});

const DEFAULT_FRAMES_PER_SECOND = 30;
// Keeps a tolerance of 0 meaning "exactly linear" when the replay differs from the input by rounding alone.
const FLOAT_SLACK = 1e-12;
// Float64 so the error is not rounded to float32 the way quat.create() arrays are.
const scratchA = new Float64Array(4);
const scratchB = new Float64Array(4);
const scratchSlerp = new Float64Array(4);

function readOptions(options, caller) {
  if (options === undefined) options = {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${caller} options must be an object such as { framesPerSecond: 30, tolerance: 0.001 }.`);
  }
  const framesPerSecond = options.framesPerSecond ?? DEFAULT_FRAMES_PER_SECOND;
  if (!Number.isFinite(framesPerSecond) || framesPerSecond <= 0 || framesPerSecond > BAKE_KEY_LIMITS.framesPerSecond) {
    throw new RangeError(`${caller} framesPerSecond must be above 0 and at most ${BAKE_KEY_LIMITS.framesPerSecond}, such as 30; found ${framesPerSecond}.`);
  }
  const tolerance = options.tolerance ?? 0;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError(`${caller} tolerance must be a finite number of 0 or more, in the units of the positions; found ${tolerance}.`);
  }
  const angleTolerance = options.angleTolerance ?? tolerance;
  if (!Number.isFinite(angleTolerance) || angleTolerance < 0) {
    throw new RangeError(`${caller} angleTolerance must be a finite number of 0 or more, in radians; found ${angleTolerance}.`);
  }
  const target = options.target ?? 'baked';
  if (typeof target !== 'string' || !target.trim()) {
    throw new TypeError(`${caller} target must be a non-empty name for the tracks, such as "cloth"; found ${String(target)}.`);
  }
  return { framesPerSecond, tolerance, angleTolerance, target };
}

function checkFrameCount(frames, caller) {
  if (!Array.isArray(frames)) throw new TypeError(`${caller} frames must be an array with one entry per frame.`);
  if (frames.length < 2) throw new RangeError(`${caller} needs at least 2 frames to make keys; found ${frames.length}.`);
  if (frames.length > BAKE_KEY_LIMITS.frames) {
    throw new RangeError(`${caller} takes at most ${BAKE_KEY_LIMITS.frames} frames; found ${frames.length}. Bake a shorter range or drop frames first.`);
  }
}

function checkSampleCount(frameCount, perFrame, caller, what, fewer) {
  if (frameCount * perFrame > BAKE_KEY_LIMITS.samples) {
    throw new RangeError(`${caller} takes at most ${BAKE_KEY_LIMITS.samples} (frames times ${what}); found ${frameCount * perFrame}. Pass fewer frames or fewer ${fewer}.`);
  }
}

function copyFinite(source, destination, offset, label, caller) {
  for (let index = 0; index < source.length; index++) {
    const value = source[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError(`${caller} ${label}[${index}] is ${value}; pass finite numbers (a NaN means the solver blew up at that frame).`);
    }
    destination[offset + index] = value;
  }
}

function groupError(values, stride, size, rotation, first, last, index) {
  const span = last - first;
  const along = (index - first) / span;
  let worst = 0;
  for (let group = 0; group < stride; group += size) {
    const startAt = first * stride + group;
    const endAt = last * stride + group;
    const actualAt = index * stride + group;
    if (rotation) {
      worst = Math.max(worst, rotationAngle(values, startAt, endAt, actualAt, along));
    } else {
      let squared = 0;
      for (let axis = 0; axis < size; axis++) {
        const start = values[startAt + axis];
        const blended = start + (values[endAt + axis] - start) * along;
        squared += (values[actualAt + axis] - blended) ** 2;
      }
      worst = Math.max(worst, Math.sqrt(squared));
    }
  }
  return worst;
}

function rotationAngle(values, startAt, endAt, actualAt, along) {
  for (let axis = 0; axis < 4; axis++) {
    scratchA[axis] = values[startAt + axis];
    scratchB[axis] = values[endAt + axis];
  }
  quat.slerp(scratchSlerp, scratchA, scratchB, along);
  let dot = 0;
  for (let axis = 0; axis < 4; axis++) dot += scratchSlerp[axis] * values[actualAt + axis];
  const sign = dot < 0 ? -1 : 1;
  let difference = 0;
  let sum = 0;
  for (let axis = 0; axis < 4; axis++) {
    difference += (scratchSlerp[axis] - sign * values[actualAt + axis]) ** 2;
    sum += (scratchSlerp[axis] + sign * values[actualAt + axis]) ** 2;
  }
  // atan2 gives a quarter of the rotation angle: the unit quaternions sit half the rotation apart on their sphere.
  return 4 * Math.atan2(Math.sqrt(difference), Math.sqrt(sum));
}

/**
 * Frames to keep for one channel: the first, the last and every frame that linear interpolation of the kept neighbours
 * would miss by more than `tolerance` at some point. Splits at the worst frame of a span, so the result does not
 * depend on anything but the values. Returns the kept indices (ascending) and the largest error of a dropped frame.
 */
function reduceChannel(values, frameCount, { stride, size, rotation, tolerance }) {
  const keep = new Uint8Array(frameCount);
  keep[0] = 1;
  keep[frameCount - 1] = 1;
  const spans = [[0, frameCount - 1]];
  while (spans.length) {
    const [first, last] = spans.pop();
    let worstIndex = -1;
    let worstError = 0;
    for (let index = first + 1; index < last; index++) {
      const error = groupError(values, stride, size, rotation, first, last, index);
      if (error > worstError || worstIndex < 0) {
        worstError = error;
        worstIndex = index;
      }
    }
    if (worstIndex >= 0 && worstError > tolerance + FLOAT_SLACK) {
      keep[worstIndex] = 1;
      spans.push([first, worstIndex], [worstIndex, last]);
    }
  }
  const kept = [];
  for (let index = 0; index < frameCount; index++) if (keep[index]) kept.push(index);
  return { kept, maxError: replayError(values, kept, { stride, size, rotation }) };
}

function replayError(values, kept, { stride, size, rotation }) {
  let worst = 0;
  for (let segment = 1; segment < kept.length; segment++) {
    for (let index = kept[segment - 1] + 1; index < kept[segment]; index++) {
      worst = Math.max(worst, groupError(values, stride, size, rotation, kept[segment - 1], kept[segment], index));
    }
  }
  return worst;
}

function keyframesOf(values, kept, size, framesPerSecond) {
  return kept.map(frame => ({ time: frame / framesPerSecond, value: Array.from(values.subarray(frame * size, (frame + 1) * size)) }));
}

function readPointFrames(frames, caller) {
  checkFrameCount(frames, caller);
  const first = frames[0];
  if (first === null || typeof first !== 'object' || typeof first.length !== 'number') {
    throw new TypeError(`${caller} frames[0] must be an array or typed array of x, y, z numbers per point.`);
  }
  const stride = first.length;
  if (stride === 0 || stride % 3 !== 0) {
    throw new RangeError(`${caller} frames[0] has ${stride} numbers; pass x, y, z for each point (a multiple of 3).`);
  }
  if (stride / 3 > BAKE_KEY_LIMITS.points) {
    throw new RangeError(`${caller} takes at most ${BAKE_KEY_LIMITS.points} points; found ${stride / 3}. Bake a coarser proxy mesh.`);
  }
  checkSampleCount(frames.length, stride / 3, caller, 'points', 'points');
  const values = new Float64Array(frames.length * stride);
  frames.forEach((frame, index) => {
    if (frame === null || typeof frame !== 'object' || frame.length !== stride) {
      throw new RangeError(`${caller} frames[${index}] has ${frame?.length} numbers but frames[0] has ${stride}; every frame needs the same point count in the same order.`);
    }
    copyFinite(frame, values, index * stride, `frames[${index}]`, caller);
  });
  return { values, stride, pointCount: stride / 3 };
}

/**
 * Bakes per-frame point positions (cloth or soft body vertices, same count and order every frame) to morph targets and
 * keyed weights, so the motion plays without the solver.
 * `frames` is an array of flat x, y, z lists. Options: `framesPerSecond` (default 30), `tolerance` (default 0: drop only
 * frames that linear interpolation of the kept ones reproduces exactly; a frame is dropped when that interpolation is
 * within `tolerance` of it at every point) and `target` (track name prefix, default "baked").
 * Returns { basePositions, morphTargets, tracks, duration, keyTimes, keyFrames, maxError, ... }: frame 0 is the base shape;
 * morph target j is the delta of kept frame j + 1 from it; track j is a LINEAR scalar track of that target's weight (1 at
 * its own key, 0 at the neighbouring keys), so base + sum of weight * delta lands on every kept frame and blends the
 * frames between them linearly. `maxError` is the largest distance from any original point to the replay.
 */
export function bakePointsToKeys(frames, options) {
  const { framesPerSecond, tolerance, target } = readOptions(options, 'bakePointsToKeys');
  const { values, stride, pointCount } = readPointFrames(frames, 'bakePointsToKeys');
  const frameCount = frames.length;
  const { kept, maxError } = reduceChannel(values, frameCount, { stride, size: 3, rotation: false, tolerance });
  if (kept.length - 1 > MAX_STORED_MORPH_TARGETS) {
    throw new RangeError(`bakePointsToKeys needs ${kept.length - 1} morph targets at tolerance ${tolerance}, above the ${MAX_STORED_MORPH_TARGETS} a mesh stores. Raise tolerance (try ${Math.max(tolerance * 4, 0.001)}).`);
  }
  const basePositions = Float32Array.from(values.subarray(0, stride));
  const morphTargets = [];
  const tracks = [];
  for (let slot = 1; slot < kept.length; slot++) {
    const delta = new Float32Array(stride);
    for (let index = 0; index < stride; index++) delta[index] = values[kept[slot] * stride + index] - values[index];
    morphTargets.push({ positions: delta });
    const keyframes = [{ time: kept[slot - 1] / framesPerSecond, value: 0 }, { time: kept[slot] / framesPerSecond, value: 1 }];
    if (slot + 1 < kept.length) keyframes.push({ time: kept[slot + 1] / framesPerSecond, value: 0 });
    tracks.push({ target: `${target}.morph${slot - 1}`, property: 'value', interpolation: 'LINEAR', keyframes });
  }
  return {
    pointCount,
    frameCount,
    framesPerSecond,
    duration: (frameCount - 1) / framesPerSecond,
    tolerance,
    basePositions,
    morphTargets,
    tracks,
    keyFrames: kept,
    keyTimes: kept.map(frame => frame / framesPerSecond),
    maxError,
  };
}

function placementOf(frame, index) {
  if (Array.isArray(frame)) return frame[index];
  return {
    translation: frame.positions?.subarray(index * 3, index * 3 + 3),
    rotation: frame.rotations?.subarray(index * 4, index * 4 + 4),
    scale: frame.scales?.subarray(index * 3, index * 3 + 3),
  };
}

function instanceCountOf(frame) {
  if (Array.isArray(frame)) return frame.length;
  if (frame && frame.positions && typeof frame.positions.length === 'number') return frame.positions.length / 3;
  return -1;
}

function readVector(source, fallback, destination, offset, label, caller) {
  const list = source ?? fallback;
  if (!list || typeof list.length !== 'number' || list.length !== fallback.length) {
    throw new RangeError(`${caller} ${label} needs ${fallback.length} numbers; found ${list?.length}.`);
  }
  copyFinite(list, destination, offset, label, caller);
}

function readInstanceFrames(frames, caller) {
  checkFrameCount(frames, caller);
  const count = instanceCountOf(frames[0]);
  if (!Number.isInteger(count) || count < 1) {
    throw new TypeError(`${caller} frames[0] must be an array of { translation, rotation, scale } or a set with positions, rotations and scales; with at least 1 instance.`);
  }
  if (count > BAKE_KEY_LIMITS.instances) {
    throw new RangeError(`${caller} takes at most ${BAKE_KEY_LIMITS.instances} instances; found ${count}.`);
  }
  checkSampleCount(frames.length, count, caller, 'instances', 'instances');
  const channels = {
    translation: new Float64Array(count * frames.length * 3),
    rotation: new Float64Array(count * frames.length * 4),
    scale: new Float64Array(count * frames.length * 3),
  };
  frames.forEach((frame, frameIndex) => {
    if (instanceCountOf(frame) !== count) {
      throw new RangeError(`${caller} frames[${frameIndex}] has ${instanceCountOf(frame)} instances but frames[0] has ${count}; every frame needs the same instances in the same order.`);
    }
    for (let index = 0; index < count; index++) readPlacement(placementOf(frame, index), channels, (index * frames.length + frameIndex), `frames[${frameIndex}][${index}]`, caller);
  });
  return { channels, count };
}

function readPlacement(placement, channels, slot, label, caller) {
  readVector(placement.translation, [0, 0, 0], channels.translation, slot * 3, `${label}.translation`, caller);
  readVector(placement.rotation, [0, 0, 0, 1], channels.rotation, slot * 4, `${label}.rotation`, caller);
  readVector(placement.scale, [1, 1, 1], channels.scale, slot * 3, `${label}.scale`, caller);
  const length = Math.hypot(...channels.rotation.subarray(slot * 4, slot * 4 + 4));
  if (length < 1e-8) throw new RangeError(`${caller} ${label}.rotation is a zero quaternion; pass a unit quaternion such as [0, 0, 0, 1].`);
  for (let axis = 0; axis < 4; axis++) channels.rotation[slot * 4 + axis] /= length;
  for (let axis = 0; axis < 3; axis++) {
    if (channels.scale[slot * 3 + axis] < 0) throw new RangeError(`${caller} ${label}.scale is negative; animation tracks take 0 or more (0 hides the instance).`);
  }
}

/**
 * Bakes per-frame instance transforms (particles as instances, same count and order every frame) to one translation, one
 * rotation and one scale track per instance, named `<target>.<index>`, with the same key reduction as `bakePointsToKeys`.
 * A frame is an array of { translation, rotation, scale } (each optional) or a set with positions, rotations and scales.
 * `tolerance` bounds translation and scale error in the units of the values, `angleTolerance` (default: `tolerance`)
 * rotation error in radians. Returns { tracks, duration, keyCount, maxPositionError, maxScaleError, maxAngleError, ... }.
 */
export function bakeInstancesToKeys(frames, options) {
  const { framesPerSecond, tolerance, angleTolerance, target } = readOptions(options, 'bakeInstancesToKeys');
  const { channels, count } = readInstanceFrames(frames, 'bakeInstancesToKeys');
  const frameCount = frames.length;
  const tracks = [];
  const worst = { translation: 0, rotation: 0, scale: 0 };
  const kinds = [
    ['translation', 3, false, tolerance],
    ['rotation', 4, true, angleTolerance],
    ['scale', 3, false, tolerance],
  ];
  for (let index = 0; index < count; index++) {
    for (const [property, size, rotation, limit] of kinds) {
      const values = channels[property].subarray(index * frameCount * size, (index + 1) * frameCount * size);
      const { kept, maxError } = reduceChannel(values, frameCount, { stride: size, size, rotation, tolerance: limit });
      worst[property] = Math.max(worst[property], maxError);
      tracks.push({ target: `${target}.${index}`, property, interpolation: 'LINEAR', keyframes: keyframesOf(values, kept, size, framesPerSecond) });
    }
  }
  return {
    instanceCount: count,
    frameCount,
    framesPerSecond,
    duration: (frameCount - 1) / framesPerSecond,
    tolerance,
    angleTolerance,
    tracks,
    keyCount: tracks.reduce((total, track) => total + track.keyframes.length, 0),
    maxPositionError: worst.translation,
    maxAngleError: worst.rotation,
    maxScaleError: worst.scale,
  };
}
