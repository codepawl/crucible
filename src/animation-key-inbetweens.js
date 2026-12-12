import { refreshKeyHandles } from './animation-key-handles.js';

// In-between tools for the keys of motion tracks { kind?, id, property, interpolation, keyframes: [{ time, value, inTangent?,
// outTangent?, handleType? }] }, the same tracks `animation-key-handles.js` takes. Each function returns { tracks, report } with new
// tracks, never changes its input and gives the same bytes for the same input. A `selection` is a list of { id, property, kind?,
// times? } (`times` lists key times; left out it means every key of that channel); left out, every key of every track is chosen.
// Neighbours are always read from the input track, so the result does not depend on the order keys are visited. A track that
// changed has its keys sorted and its automatic handles recomputed with `refreshKeyHandles`; other tracks are copied as they are.

export const MAX_KEYS_PER_TRACK = 256;
export const MAX_TRACKS = 128;
// breakdownKeys accepts a little overshoot on either side of the two neighbours; the other tools have their own bounds.
export const BREAKDOWN_FACTOR_RANGE = Object.freeze([-0.5, 1.5]);
export const PUSH_FACTOR_RANGE = Object.freeze([0, 4]);
export const RELAX_FACTOR_RANGE = Object.freeze([0, 1]);
export const BLEND_FACTOR_RANGE = Object.freeze([-1, 1]);
const TIME_TOLERANCE = 1e-9;
const NEARLY_PARALLEL = 0.9995;
const NEIGHBOUR_OPTIONS = ['selection', 'factor'];
const UNIT_LENGTH_TOLERANCE = 1e-9;

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function shown(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function componentsOf(value) {
  return Array.isArray(value) ? value : [value];
}

function shapedLike(template, components) {
  return Array.isArray(template) ? components : components[0];
}

function sortedKeys(keyframes) {
  return keyframes.slice().sort((first, second) => first.time - second.time);
}

function sameChannel(track, channel) {
  return track.id === channel.id && track.property === channel.property && (track.kind ?? 'node') === (channel.kind ?? 'node');
}

function isQuaternionTrack(track) {
  return track.property === 'rotation' && componentsOf(track.keyframes[0].value).length === 4;
}

function readTrack(tool, track, label) {
  const valid = isPlainObject(track)
    && typeof track.id === 'string'
    && typeof track.property === 'string'
    && Array.isArray(track.keyframes)
    && track.keyframes.length >= 1
    && track.keyframes.length <= MAX_KEYS_PER_TRACK;
  if (!valid) {
    throw fail(tool, `${label} must be a motion track with 1 to ${MAX_KEYS_PER_TRACK} keyframes, such as { id: "arm.L", property: "translation", interpolation: "LINEAR", keyframes: [{ time: 0, value: [0, 0, 0] }] }; got ${shown(track)}.`);
  }
  const size = componentsOf(track.keyframes[0]?.value).length;
  track.keyframes.forEach((key, index) => {
    const components = isPlainObject(key) ? componentsOf(key.value) : [];
    const good = isPlainObject(key) && Number.isFinite(key.time) && key.time >= 0
      && components.length === size && components.every(Number.isFinite);
    if (!good) throw fail(tool, `${label} keyframes[${index}] needs a finite time of 0 or more and a value of ${size} finite numbers, such as { time: 1, value: ${shown(Array(size).fill(0))} }; got ${shown(key)}.`);
  });
  const keys = sortedKeys(track.keyframes);
  for (let index = 1; index < keys.length; index += 1) {
    if (keys[index].time - keys[index - 1].time <= TIME_TOLERANCE) {
      throw fail(tool, `${label} (${shown(track.id)} ${track.property}) has two keys at the same time (${keys[index].time} s), so there is no neighbour to measure from; move one key or delete it, then try again.`);
    }
  }
}

function readTracks(tool, tracks) {
  if (!Array.isArray(tracks) || tracks.length > MAX_TRACKS) {
    throw fail(tool, `tracks must be the list of motion tracks, at most ${MAX_TRACKS}; got ${Array.isArray(tracks) ? `${tracks.length} tracks` : shown(tracks)}.`);
  }
  tracks.forEach((track, index) => readTrack(tool, track, `tracks[${index}]`));
}

function readOptions(tool, options, allowed) {
  if (!isPlainObject(options)) throw fail(tool, `pass an options object with ${allowed.join(', ')}; got ${shown(options)}.`);
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw fail(tool, `unknown option ${shown(key)}; pass ${allowed.join(', ')}.`);
  }
  return options;
}

function readFactor(tool, factor, [low, high], meaning) {
  if (!Number.isFinite(factor) || factor < low || factor > high) {
    throw fail(tool, `factor must be a number from ${low} to ${high} (${meaning}); got ${shown(factor)}.`);
  }
}

function readChannelEntry(tool, tracks, entry, index, allowTimes) {
  const valid = isPlainObject(entry) && typeof entry.id === 'string' && typeof entry.property === 'string';
  if (!valid) throw fail(tool, `selection[${index}] must be { id, property, times? }, such as { id: "arm.L", property: "rotation", times: [1] }; got ${shown(entry)}.`);
  const trackIndex = tracks.findIndex(track => sameChannel(track, entry));
  if (trackIndex === -1) throw fail(tool, `selection[${index}] names ${shown(entry.id)} ${shown(entry.property)}, which tracks does not hold; pass one of: ${tracks.slice(0, 8).map(track => `${track.id} ${track.property}`).join(', ')}.`);
  if (entry.times === undefined) return { trackIndex, times: null };
  if (!allowTimes) throw fail(tool, `selection[${index}].times is not used by ${tool}, which acts on whole channels; remove times and pass only { id, property }.`);
  const times = entry.times;
  if (!Array.isArray(times) || times.length === 0 || times.some(time => !Number.isFinite(time))) {
    throw fail(tool, `selection[${index}].times must be a non-empty list of key times in seconds, such as [1, 2], or left out for every key; got ${shown(times)}.`);
  }
  const keys = sortedKeys(tracks[trackIndex].keyframes);
  for (const time of times) {
    if (!keys.some(key => Math.abs(key.time - time) <= TIME_TOLERANCE)) {
      throw fail(tool, `selection[${index}].times names ${shown(time)}, which is not a key time of ${shown(entry.id)} ${entry.property}; pass one of: ${keys.slice(0, 8).map(key => key.time).join(', ')}.`);
    }
  }
  return { trackIndex, times };
}

// Maps a track index to the chosen key times (null: every key). No selection chooses every key of every track.
function readSelection(tool, tracks, selection, allowTimes) {
  const chosen = new Map();
  if (selection === undefined) {
    tracks.forEach((track, index) => chosen.set(index, null));
    return chosen;
  }
  if (!Array.isArray(selection) || selection.length === 0) {
    throw fail(tool, `selection must be a non-empty list of { id, property, times? }, such as [{ id: "arm.L", property: "rotation" }], or left out for every track; got ${shown(selection)}.`);
  }
  selection.forEach((entry, index) => {
    const { trackIndex, times } = readChannelEntry(tool, tracks, entry, index, allowTimes);
    const earlier = chosen.get(trackIndex);
    if (earlier === null) return;
    chosen.set(trackIndex, times === null ? null : [...(earlier ?? []), ...times]);
  });
  return chosen;
}

function quaternionDot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2] + first[3] * second[3];
}

function normalized(quaternion) {
  const length = Math.hypot(...quaternion);
  return length === 0 ? quaternion : quaternion.map(part => part / length);
}

// A directly authored key may not be unit length; a unit one is left exactly as it is so its bytes do not change.
function toUnitLength(quaternion) {
  return Math.abs(Math.hypot(...quaternion) - 1) > UNIT_LENGTH_TOLERANCE ? normalized(quaternion) : quaternion;
}

// Shortest-arc slerp (the second quaternion is negated when the dot is negative); t outside 0..1 carries on past the ends.
function slerpShortest(rawFrom, rawTo, factor) {
  const from = toUnitLength(rawFrom);
  const to = toUnitLength(rawTo);
  const flip = quaternionDot(from, to) < 0 ? -1 : 1;
  const target = to.map(part => part * flip);
  const cosine = quaternionDot(from, target);
  if (cosine > NEARLY_PARALLEL) {
    return normalized(from.map((part, axis) => part + (target[axis] - part) * factor));
  }
  const angle = Math.acos(cosine);
  const sine = Math.sin(angle);
  const fromWeight = Math.sin((1 - factor) * angle) / sine;
  const toWeight = Math.sin(factor * angle) / sine;
  return normalized(from.map((part, axis) => part * fromWeight + target[axis] * toWeight));
}

function multiplyQuaternions([ax, ay, az, aw], [bx, by, bz, bw]) {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

// The rotation `line` to `value`, written relative to `line`, with its angle multiplied by `scale`, applied on `line` again.
function scaleRotationFrom(line, value, scale) {
  const inverse = [-line[0], -line[1], -line[2], line[3]];
  let delta = normalized(multiplyQuaternions(inverse, value));
  if (delta[3] < 0) delta = delta.map(part => -part);
  const sine = Math.hypot(delta[0], delta[1], delta[2]);
  if (sine < 1e-12) return normalized(value);
  const angle = 2 * Math.atan2(sine, delta[3]) * scale;
  const axisScale = Math.sin(angle / 2) / sine;
  const scaled = [delta[0] * axisScale, delta[1] * axisScale, delta[2] * axisScale, Math.cos(angle / 2)];
  const result = normalized(multiplyQuaternions(line, scaled));
  return quaternionDot(result, value) < 0 ? result.map(part => -part) : result;
}

// Factor 1 returns the neighbour as it is: from + (to - from) loses digits when the two differ in size.
function lerpComponents(from, to, factor) {
  if (factor === 1) return Array.from(to);
  return from.map((part, axis) => part + (to[axis] - part) * factor);
}

function copyOf(track) {
  return structuredClone(track);
}

function finishTrack(track, keys) {
  const result = { ...track, keyframes: keys };
  return track.interpolation === 'CUBICSPLINE' && keys.length >= 2 ? refreshKeyHandles(result) : result;
}

function neighbourReport(changedKeys, skippedEndKeys) {
  return { changedKeys, skippedEndKeys };
}

function editNeighbourKeys(tool, tracks, selection, newValueFor) {
  readTracks(tool, tracks);
  const chosen = readSelection(tool, tracks, selection, true);
  let changedKeys = 0;
  let skippedEndKeys = 0;
  const result = tracks.map((track, trackIndex) => {
    if (!chosen.has(trackIndex)) return copyOf(track);
    const times = chosen.get(trackIndex);
    const keys = sortedKeys(copyOf(track).keyframes);
    const original = keys.map(key => componentsOf(key.value));
    const quaternion = isQuaternionTrack(track);
    let trackChanged = false;
    keys.forEach((key, index) => {
      if (times !== null && !times.some(time => Math.abs(time - key.time) <= TIME_TOLERANCE)) return;
      const previous = index > 0 ? { time: keys[index - 1].time, value: original[index - 1] } : undefined;
      const next = index < keys.length - 1 ? { time: keys[index + 1].time, value: original[index + 1] } : undefined;
      const value = newValueFor({ time: key.time, value: original[index] }, previous, next, quaternion);
      if (value === undefined) {
        skippedEndKeys += 1;
        return;
      }
      if (value.every((part, axis) => part === original[index][axis])) return;
      key.value = shapedLike(key.value, value);
      changedKeys += 1;
      trackChanged = true;
    });
    return trackChanged ? finishTrack(track, keys) : copyOf(track);
  });
  return { tracks: result, report: neighbourReport(changedKeys, skippedEndKeys) };
}

function lineBetween(key, previous, next, quaternion) {
  const along = (key.time - previous.time) / (next.time - previous.time);
  return quaternion ? slerpShortest(previous.value, next.value, along) : lerpComponents(previous.value, next.value, along);
}

function scaleAwayFromLine(scale) {
  return (key, previous, next, quaternion) => {
    if (!previous || !next) return undefined;
    // Scale 1 is a no-op; the line arithmetic would only add rounding noise.
    if (scale === 1) return key.value;
    const line = lineBetween(key, previous, next, quaternion);
    if (quaternion) return scaleRotationFrom(line, key.value, scale);
    return line.map((part, axis) => part + (key.value[axis] - part) * scale);
  };
}

/**
 * Pushes each chosen key away from the straight line between its two neighbouring keys, as that line stands at the key's time:
 * value = line + (value - line) * (1 + factor). `factor` is 0 to 4 (0 changes nothing). The first and last key of a track have
 * no two neighbours and stay as they are; the report counts them in `skippedEndKeys`. On a rotation track (four values) the
 * line is the shortest-arc slerp of the neighbours and the key is turned about that line: its rotation relative to the line has
 * its angle multiplied by 1 + factor. Returns { tracks, report: { changedKeys, skippedEndKeys } }; times never change.
 */
export function pushKeys(tracks, options = {}) {
  const tool = 'pushKeys';
  const { selection, factor } = readOptions(tool, options, NEIGHBOUR_OPTIONS);
  readFactor(tool, factor, PUSH_FACTOR_RANGE, '0 changes nothing, 1 doubles the distance from the line');
  return editNeighbourKeys(tool, tracks, selection, scaleAwayFromLine(1 + factor));
}

/**
 * Moves each chosen key toward the straight line between its two neighbouring keys: value = line + (value - line) * (1 - factor).
 * `factor` is 0 to 1 (1 puts the key on the line). Ends are left alone and counted as in `pushKeys`, and a rotation track is
 * handled the same way, with the angle to the line multiplied by 1 - factor.
 */
export function relaxKeys(tracks, options = {}) {
  const tool = 'relaxKeys';
  const { selection, factor } = readOptions(tool, options, NEIGHBOUR_OPTIONS);
  readFactor(tool, factor, RELAX_FACTOR_RANGE, '0 changes nothing, 1 puts the key on the line between its neighbours');
  return editNeighbourKeys(tool, tracks, selection, scaleAwayFromLine(1 - factor));
}

/**
 * Blends each chosen key toward a neighbour: factor -1 gives the previous key's value, 1 the next key's, 0 leaves it, and a value
 * between moves that share of the way (value + (neighbour - value) * |factor|; a rotation uses the shortest-arc slerp). A key with
 * no neighbour on the side asked for (the first key with a negative factor, the last with a positive one) is left alone and
 * counted in `skippedEndKeys`. Neighbours are read from the input, so a run of keys all blend to their original neighbours.
 */
export function blendToNeighbourKeys(tracks, options = {}) {
  const tool = 'blendToNeighbourKeys';
  const { selection, factor } = readOptions(tool, options, NEIGHBOUR_OPTIONS);
  readFactor(tool, factor, BLEND_FACTOR_RANGE, '-1 is the previous key, 1 the next key, 0 changes nothing');
  return editNeighbourKeys(tool, tracks, selection, (key, previous, next, quaternion) => {
    if (factor === 0) return key.value;
    const neighbour = factor < 0 ? previous : next;
    if (!neighbour) return undefined;
    const share = Math.abs(factor);
    return quaternion ? slerpShortest(key.value, neighbour.value, share) : lerpComponents(key.value, neighbour.value, share);
  });
}

function breakdownValue(track, previous, next, factor) {
  const from = componentsOf(previous.value);
  const to = componentsOf(next.value);
  const value = isQuaternionTrack(track) ? slerpShortest(from, to, factor) : lerpComponents(from, to, factor);
  return shapedLike(previous.value, value);
}

function neighboursAround(keys, time) {
  const previous = keys.filter(key => key.time < time - TIME_TOLERANCE).pop();
  const next = keys.find(key => key.time > time + TIME_TOLERANCE);
  return { previous, next };
}

function insertBreakdown(tool, track, time, factor) {
  const keys = sortedKeys(copyOf(track).keyframes);
  const { previous, next } = neighboursAround(keys, time);
  if (!previous || !next) {
    throw fail(tool, `time ${time} is not between two keys of ${shown(track.id)} ${track.property} (keys run from ${keys[0].time} to ${keys[keys.length - 1].time} s); pass a time after ${keys[0].time} and before ${keys[keys.length - 1].time}.`);
  }
  const value = breakdownValue(track, previous, next, factor);
  const existing = keys.find(key => Math.abs(key.time - time) <= TIME_TOLERANCE);
  if (existing) {
    existing.value = value;
    return { keys, inserted: false };
  }
  if (keys.length >= MAX_KEYS_PER_TRACK) {
    throw fail(tool, `${shown(track.id)} ${track.property} already has ${MAX_KEYS_PER_TRACK} keys, the most a track holds; delete a key before adding a breakdown.`);
  }
  const added = { time, value };
  if (track.interpolation === 'CUBICSPLINE') {
    const flat = shapedLike(value, componentsOf(value).map(() => 0));
    added.inTangent = flat;
    added.outTangent = Array.isArray(flat) ? flat.slice() : flat;
    added.handleType = 'auto';
  }
  return { keys: sortedKeys([...keys, added]), inserted: true };
}

/**
 * Adds a key at `time` on each chosen track whose value runs from the previous key's value to the next key's by `factor`
 * (default 0.5, the middle; allowed from -0.5 to 1.5, so a little overshoot past either neighbour is possible). A rotation track
 * (four values) uses the shortest-arc slerp. A key already at `time` has its value replaced and keeps its other fields; a new key
 * on a spline track gets an `auto` handle and the automatic handles of that track are recomputed. The tool takes whole channels:
 * `selection` is a list of { id, property } (left out: every track). A `time` at or before the first key, or at or after the last
 * key, of a chosen track is refused. Returns { tracks, report: { insertedKeys, overwrittenKeys } }.
 */
export function breakdownKeys(tracks, options = {}) {
  const tool = 'breakdownKeys';
  const { time, factor = 0.5, selection } = readOptions(tool, options, ['time', 'factor', 'selection']);
  readTracks(tool, tracks);
  if (!Number.isFinite(time) || time < 0) throw fail(tool, `time must be a time in seconds of 0 or more that lies between two keys, such as 0.5; got ${shown(time)}.`);
  readFactor(tool, factor, BREAKDOWN_FACTOR_RANGE, '0 is the previous key, 1 the next key, 0.5 the middle');
  const chosen = readSelection(tool, tracks, selection, false);
  let insertedKeys = 0;
  let overwrittenKeys = 0;
  const result = tracks.map((track, trackIndex) => {
    if (!chosen.has(trackIndex)) return copyOf(track);
    const { keys, inserted } = insertBreakdown(tool, track, time, factor);
    if (inserted) insertedKeys += 1;
    else overwrittenKeys += 1;
    return finishTrack(track, keys);
  });
  return { tracks: result, report: { insertedKeys, overwrittenKeys } };
}
