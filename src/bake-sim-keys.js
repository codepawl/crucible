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
// Errors this close (relative) count as equal when choosing where to split.
const TIE_RATIO = 1e-9;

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

function refuseNotFinite(label, index, value, caller) {
  throw new RangeError(`${caller} ${label}[${index}] is ${value}; pass finite numbers (a NaN means the solver blew up at that frame).`);
}

function copyFinite(source, destination, offset, label, caller) {
  const bad = copyFiniteOrFindBad(source, destination, offset);
  if (bad >= 0) refuseNotFinite(label, bad, source[bad], caller);
}

// Returns the index of the first value that is not a finite number, or -1. Builds no label, so the hot path allocates nothing.
function copyFiniteOrFindBad(source, destination, offset) {
  for (let index = 0; index < source.length; index++) {
    const value = source[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) return index;
    destination[offset + index] = value;
  }
  return -1;
}

function groupError(original, stored, stride, size, rotation, first, last, index) {
  const span = last - first;
  const along = span === 0 ? 0 : (index - first) / span;
  let worst = 0;
  for (let group = 0; group < stride; group += size) {
    const startAt = first * stride + group;
    const endAt = last * stride + group;
    const actualAt = index * stride + group;
    if (rotation) {
      prepareSlerp(stored, startAt, endAt);
      worst = Math.max(worst, rotationAngle(original, actualAt, along));
    } else {
      let squared = 0;
      for (let axis = 0; axis < size; axis++) {
        const start = stored[startAt + axis];
        const blended = start + (stored[endAt + axis] - start) * along;
        squared += (original[actualAt + axis] - blended) ** 2;
      }
      worst = Math.max(worst, Math.sqrt(squared));
    }
  }
  return worst;
}

// The slerp of the two stored quaternions, split so the arc (acos, sin) is worked out once per span, not once per frame.
// Same arithmetic as gl-matrix's quat.slerp, in float64 so the error is not rounded to float32.
const arc = { ax: 0, ay: 0, az: 0, aw: 0, bx: 0, by: 0, bz: 0, bw: 0, omega: 0, sinom: 0, linear: false };
const SLERP_EPSILON = 1e-6;

function prepareSlerp(stored, startAt, endAt) {
  arc.ax = stored[startAt];
  arc.ay = stored[startAt + 1];
  arc.az = stored[startAt + 2];
  arc.aw = stored[startAt + 3];
  arc.bx = stored[endAt];
  arc.by = stored[endAt + 1];
  arc.bz = stored[endAt + 2];
  arc.bw = stored[endAt + 3];
  let cosom = arc.ax * arc.bx + arc.ay * arc.by + arc.az * arc.bz + arc.aw * arc.bw;
  if (cosom < 0) {
    cosom = -cosom;
    arc.bx = -arc.bx;
    arc.by = -arc.by;
    arc.bz = -arc.bz;
    arc.bw = -arc.bw;
  }
  arc.linear = !(1 - cosom > SLERP_EPSILON);
  if (!arc.linear) {
    arc.omega = Math.acos(cosom);
    arc.sinom = Math.sin(arc.omega);
  }
}

// Fills `pieces` with the squared distances from the replayed rotation to the original and to its negation.
const pieces = { difference: 0, sum: 0 };

function measureRotation(original, actualAt, along) {
  let scale0 = 1 - along;
  let scale1 = along;
  if (!arc.linear) {
    scale0 = Math.sin((1 - along) * arc.omega) / arc.sinom;
    scale1 = Math.sin(along * arc.omega) / arc.sinom;
  }
  const x = scale0 * arc.ax + scale1 * arc.bx;
  const y = scale0 * arc.ay + scale1 * arc.by;
  const z = scale0 * arc.az + scale1 * arc.bz;
  const w = scale0 * arc.aw + scale1 * arc.bw;
  const ox = original[actualAt];
  const oy = original[actualAt + 1];
  const oz = original[actualAt + 2];
  const ow = original[actualAt + 3];
  const sign = x * ox + y * oy + z * oz + w * ow < 0 ? -1 : 1;
  pieces.difference = (x - sign * ox) ** 2 + (y - sign * oy) ** 2 + (z - sign * oz) ** 2 + (w - sign * ow) ** 2;
  pieces.sum = (x + sign * ox) ** 2 + (y + sign * oy) ** 2 + (z + sign * oz) ** 2 + (w + sign * ow) ** 2;
}

function rotationAngle(original, actualAt, along) {
  measureRotation(original, actualAt, along);
  // atan2 gives a quarter of the rotation angle: the unit quaternions sit half the rotation apart on their sphere.
  return 4 * Math.atan2(Math.sqrt(pieces.difference), Math.sqrt(pieces.sum));
}

// A frame this far (relative) under the current worst cannot tie it, so its exact error is never needed.
const SKIP_MARGIN = 1 - 1e-6;

/**
 * The frame in (first, last) that the chord misses most. Frames within TIE_RATIO of the worst tie, and the tied frame
 * nearest the middle wins, so a sawtooth halves its span instead of peeling one end at a time.
 * A frame clearly under the worst so far is skipped without its square root or atan2.
 */
function worstFrameOf(channel, first, last) {
  const { original, stored, stride, size, rotation } = channel;
  const middle = (first + last) / 2;
  const span = last - first;
  const single = stride === size;
  const startAt = first * stride;
  const endAt = last * stride;
  if (rotation && single) prepareSlerp(stored, startAt, endAt);
  let worstIndex = -1;
  let worstError = 0;
  // For rotation: (difference / sum) under this is a smaller angle than the worst. Otherwise: a squared distance.
  let skipBelow = 0;
  for (let index = first + 1; index < last; index++) {
    const along = (index - first) / span;
    let error;
    if (single && rotation) {
      measureRotation(original, index * stride, along);
      if (worstIndex >= 0 && pieces.difference < skipBelow * pieces.sum) continue;
      error = 4 * Math.atan2(Math.sqrt(pieces.difference), Math.sqrt(pieces.sum));
    } else if (single && size === 3) {
      const at = index * stride;
      const sx = stored[startAt];
      const sy = stored[startAt + 1];
      const sz = stored[startAt + 2];
      const squared = (original[at] - (sx + (stored[endAt] - sx) * along)) ** 2
        + (original[at + 1] - (sy + (stored[endAt + 1] - sy) * along)) ** 2
        + (original[at + 2] - (sz + (stored[endAt + 2] - sz) * along)) ** 2;
      if (worstIndex >= 0 && squared < skipBelow) continue;
      error = Math.sqrt(squared);
    } else {
      error = groupError(original, stored, stride, size, rotation, first, last, index);
    }
    if (worstIndex < 0 || error > worstError * (1 + TIE_RATIO)) {
      worstError = error;
      worstIndex = index;
    } else if (error >= worstError * (1 - TIE_RATIO)) {
      worstError = Math.max(worstError, error);
      if (Math.abs(index - middle) < Math.abs(worstIndex - middle)) worstIndex = index;
    }
    skipBelow = rotation && single ? Math.tan(worstError / 4) ** 2 * SKIP_MARGIN : worstError * worstError * SKIP_MARGIN;
  }
  return { index: worstIndex, error: worstError };
}

function spanBefore(left, right) {
  return left.error > right.error || (left.error === right.error && left.first < right.first);
}

/** Max-heap of spans waiting to be split: largest error first, then lowest first frame, so insertion order never matters. */
function createSpanHeap() {
  const items = [];
  return {
    get size() {
      return items.length;
    },
    peek: () => items[0],
    push(span) {
      items.push(span);
      let child = items.length - 1;
      while (child > 0) {
        const parent = (child - 1) >> 1;
        if (!spanBefore(items[child], items[parent])) break;
        [items[child], items[parent]] = [items[parent], items[child]];
        child = parent;
      }
    },
    pop() {
      const top = items[0];
      const lastItem = items.pop();
      if (items.length) {
        items[0] = lastItem;
        let parent = 0;
        for (;;) {
          let best = parent;
          if (parent * 2 + 1 < items.length && spanBefore(items[parent * 2 + 1], items[best])) best = parent * 2 + 1;
          if (parent * 2 + 2 < items.length && spanBefore(items[parent * 2 + 2], items[best])) best = parent * 2 + 2;
          if (best === parent) break;
          [items[best], items[parent]] = [items[parent], items[best]];
          parent = best;
        }
      }
      return top;
    },
  };
}

/**
 * Frames to keep for one channel: the first, the last and every frame that linear interpolation of the kept neighbours
 * (read from `stored`, the values as the output holds them) would miss by more than `tolerance` at some point. Splits
 * at the worst frame of a span, largest error first, so the result depends on nothing but the values. Returns
 * `{ exceeded, nextError }` as soon as more than `maxKept` frames are needed: `nextError` is a tolerance that fits.
 * Otherwise returns the kept indices (ascending) and the largest error of any frame against its replay.
 */
function reduceChannel(channel, frameCount, tolerance, maxKept = Infinity) {
  // A tolerance of 0 means "exactly linear": the replay may differ by float64 rounding alone.
  const limit = tolerance === 0 ? FLOAT_SLACK : tolerance;
  const keep = new Uint8Array(frameCount);
  keep[0] = 1;
  keep[frameCount - 1] = 1;
  let keptCount = 2;
  const pending = createSpanHeap();
  const consider = (first, last) => {
    const worst = worstFrameOf(channel, first, last);
    if (worst.index >= 0 && worst.error > limit) pending.push({ first, last, index: worst.index, error: worst.error });
  };
  consider(0, frameCount - 1);
  while (pending.size) {
    if (keptCount >= maxKept) return { exceeded: true, nextError: pending.peek().error };
    const { first, last, index } = pending.pop();
    keep[index] = 1;
    keptCount++;
    consider(first, index);
    consider(index, last);
  }
  const kept = [];
  for (let index = 0; index < frameCount; index++) if (keep[index]) kept.push(index);
  return { kept, maxError: replayError(channel, kept) };
}

function replayError(channel, kept) {
  const { original, stored, stride, size, rotation } = channel;
  let worst = 0;
  if (stored !== original) {
    for (const frame of kept) worst = Math.max(worst, groupError(original, stored, stride, size, rotation, frame, frame, frame));
  }
  for (let segment = 1; segment < kept.length; segment++) {
    for (let index = kept[segment - 1] + 1; index < kept[segment]; index++) {
      worst = Math.max(worst, groupError(original, stored, stride, size, rotation, kept[segment - 1], kept[segment], index));
    }
  }
  return worst;
}

function keyframesOf(values, kept, size, framesPerSecond) {
  return kept.map(frame => {
    const value = new Array(size);
    for (let axis = 0; axis < size; axis++) value[axis] = values[frame * size + axis];
    return { time: frame / framesPerSecond, value };
  });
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

function deltaOf(values, frame, stride) {
  const delta = new Float32Array(stride);
  for (let index = 0; index < stride; index++) delta[index] = values[frame * stride + index] - values[index];
  return delta;
}

// What the output holds for each frame: the float32 base plus the float32 delta, which is what a replay lands on.
function storedPoints(values, basePositions, frameCount, stride) {
  const stored = new Float64Array(frameCount * stride);
  for (let frame = 0; frame < frameCount; frame++) {
    for (let index = 0; index < stride; index++) {
      stored[frame * stride + index] = basePositions[index] + Math.fround(values[frame * stride + index] - values[index]);
    }
  }
  return stored;
}

// Rounded up to 3 digits, so the number printed is never just under the one that fits.
function toleranceThatFits(nextError) {
  return Number((nextError * 1.01).toPrecision(3));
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
  const basePositions = Float32Array.from(values.subarray(0, stride));
  const channel = { original: values, stored: storedPoints(values, basePositions, frameCount, stride), stride, size: 3, rotation: false };
  const reduced = reduceChannel(channel, frameCount, tolerance, MAX_STORED_MORPH_TARGETS + 1);
  if (reduced.exceeded) {
    throw new RangeError(`bakePointsToKeys needs more than ${MAX_STORED_MORPH_TARGETS} morph targets at tolerance ${tolerance}, the most a mesh stores. Raise tolerance to ${toleranceThatFits(reduced.nextError)} or more.`);
  }
  const { kept, maxError } = reduced;
  const morphTargets = [];
  const tracks = [];
  for (let slot = 1; slot < kept.length; slot++) {
    const delta = deltaOf(values, kept[slot], stride);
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

const IDENTITY_TRANSLATION = Object.freeze([0, 0, 0]);
const IDENTITY_ROTATION = Object.freeze([0, 0, 0, 1]);
const IDENTITY_SCALE = Object.freeze([1, 1, 1]);

function readVector(source, fallback, destination, offset, place, field, caller) {
  const list = source ?? fallback;
  if (!list || typeof list.length !== 'number' || list.length !== fallback.length) {
    throw new RangeError(`${caller} frames[${place.frame}][${place.index}].${field} needs ${fallback.length} numbers; found ${list?.length}.`);
  }
  const bad = copyFiniteOrFindBad(list, destination, offset);
  if (bad >= 0) refuseNotFinite(`frames[${place.frame}][${place.index}].${field}`, bad, list[bad], caller);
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
    const place = { frame: frameIndex, index: 0 };
    for (let index = 0; index < count; index++) {
      place.index = index;
      readPlacement(placementOf(frame, index), channels, index * frames.length + frameIndex, place, caller);
    }
  });
  return { channels, count };
}

function readPlacement(placement, channels, slot, place, caller) {
  const isRecord = placement !== null && typeof placement === 'object' && !Array.isArray(placement) && !ArrayBuffer.isView(placement);
  if (!isRecord || (placement.translation === undefined && placement.rotation === undefined && placement.scale === undefined)) {
    throw new TypeError(`${caller} frames[${place.frame}][${place.index}] must be { translation, rotation, scale } (a matrix is not read); pass { translation: [x, y, z], rotation: [x, y, z, w], scale: [x, y, z] } per instance, each field optional but at least one present.`);
  }
  readVector(placement.translation, IDENTITY_TRANSLATION, channels.translation, slot * 3, place, 'translation', caller);
  readVector(placement.rotation, IDENTITY_ROTATION, channels.rotation, slot * 4, place, 'rotation', caller);
  readVector(placement.scale, IDENTITY_SCALE, channels.scale, slot * 3, place, 'scale', caller);
  const rotation = channels.rotation;
  const at = slot * 4;
  const length = Math.hypot(rotation[at], rotation[at + 1], rotation[at + 2], rotation[at + 3]);
  if (length < 1e-8) throw new RangeError(`${caller} frames[${place.frame}][${place.index}].rotation is a zero quaternion; pass a unit quaternion such as [0, 0, 0, 1].`);
  for (let axis = 0; axis < 4; axis++) rotation[at + axis] /= length;
  for (let axis = 0; axis < 3; axis++) {
    if (channels.scale[slot * 3 + axis] < 0) throw new RangeError(`${caller} frames[${place.frame}][${place.index}].scale is negative; animation tracks take 0 or more (0 hides the instance).`);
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
      const { kept, maxError } = reduceChannel({ original: values, stored: values, stride: size, size, rotation }, frameCount, limit);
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
