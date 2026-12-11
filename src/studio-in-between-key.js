// An in-between key: for each channel of a node that has a key before and after a time, a key at that time a chosen
// fraction of the way from the previous key to the next one, whatever easing the segment has.
import { quat } from 'gl-matrix';
import { KEYFRAME_TIME_TOLERANCE } from './studio-property-keys.js';
import { nodeTracksOf } from './studio-node-poses.js';
import { roundValue, roundVector } from './studio-rounding.js';

export const DEFAULT_IN_BETWEEN_FACTOR = 0.5;

// Channels whose values blend: a switch (`visible`) has nothing between its two states, and a spline key carries tangents a blend cannot make.
const BLENDABLE_PROPERTIES = Object.freeze(['translation', 'rotation', 'scale', 'opacity']);

export function validatedInBetweenFactor(factor = DEFAULT_IN_BETWEEN_FACTOR) {
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0 || factor > 1) {
    throw new RangeError(`factor must be a number from 0 to 1 (0.5 is halfway), got ${JSON.stringify(factor)}.`);
  }
  return factor;
}

function blendedValue(property, previousValue, nextValue, factor) {
  if (property === 'rotation') {
    return roundVector(quat.slerp(quat.create(), previousValue, nextValue, factor));
  }
  if (typeof previousValue === 'number') {
    return roundValue(previousValue + (nextValue - previousValue) * factor);
  }
  return roundVector(previousValue.map((component, axis) => component + (nextValue[axis] - component) * factor));
}

function keyBefore(keyframes, time) {
  return keyframes.filter(keyframe => keyframe.time < time - KEYFRAME_TIME_TOLERANCE).at(-1);
}

function keyAfter(keyframes, time) {
  return keyframes.find(keyframe => keyframe.time > time + KEYFRAME_TIME_TOLERANCE);
}

function canBlend(track) {
  return BLENDABLE_PROPERTIES.includes(track.property) && track.interpolation !== 'CUBICSPLINE';
}

/** Copies of `tracks` with the node's in-between keys written at `time`; throws when no channel has a key on each side. */
export function insertInBetweenKeysInTracks(tracks, nodeId, time, factor = DEFAULT_IN_BETWEEN_FACTOR) {
  const amount = validatedInBetweenFactor(factor);
  const nextTracks = tracks.map(track => structuredClone(track));
  let written = 0;
  for (const track of nodeTracksOf(nextTracks, nodeId).filter(canBlend)) {
    const previous = keyBefore(track.keyframes, time);
    const next = keyAfter(track.keyframes, time);
    if (!previous || !next) {
      continue;
    }
    const value = blendedValue(track.property, previous.value, next.value, amount);
    track.keyframes = track.keyframes.filter(keyframe => Math.abs(keyframe.time - time) >= KEYFRAME_TIME_TOLERANCE);
    track.keyframes.push({ time, value });
    track.keyframes.sort((first, second) => first.time - second.time);
    written += 1;
  }
  if (written === 0) {
    throw new RangeError(`Node "${nodeId}" needs a key on each side of ${time} s on a position, rotation, scale or opacity channel to add an in-between key there. Key the part before and after that time first.`);
  }
  return nextTracks;
}
