import { oppositeSideName } from './armature-edit.js';

// Handle types and copy and paste for keys of a motion track { kind?, id, property, interpolation, keyframes: [{ time, value,
// inTangent?, outTangent? }] }. A handle is the slope (value per second) a CUBICSPLINE key leaves with (`outTangent`) and arrives
// with (`inTangent`), one number per value component. A key may also carry `handleType`: free, aligned, vector, auto or
// auto_clamped. `normalizeAgentMotion` does not accept that field yet, so call `stripKeyHandleTypes` before `set-motion`; the
// sampler never reads it, so a track without it samples exactly as before. Every function returns new data, never changes its
// input and gives the same bytes for the same input.

export const KEY_HANDLE_TYPES = Object.freeze(['free', 'aligned', 'vector', 'auto', 'auto_clamped']);
export const PASTE_MODES = Object.freeze(['mix', 'replace_range']);
// Private copies of the motion limits (src/motion-validation.js MAX_KEYS_PER_TRACK, capabilities motionLimits.maxTracks);
// tests/animation-key-handles.test.js checks they stay equal.
export const MAX_KEYS_PER_TRACK = 256;
export const MAX_TRACKS = 128;
const TIME_TOLERANCE = 1e-9;
const CLAMP_FACTOR = 3;
const SIDES = ['in', 'out'];
const INTERPOLATIONS = ['LINEAR', 'STEP', 'SMOOTH', 'CUBICSPLINE'];
// Kinds with one target in the scene, so their tracks and channels name no id (src/agent-motion.js SINGLETON_KINDS).
const SINGLETON_KINDS = new Set(['camera', 'sun', 'environment', 'effects']);
// Values per key of the properties that hold more than one number; every other property holds one (src/agent-motion.js PROPERTIES).
const VECTOR_SIZES = {
  node: { translation: 3, rotation: 4, scale: 3 },
  material: { color: 3, emissiveColor: 3 },
  camera: { eye: 3, target: 3 },
  light: { position: 3, direction: 3, color: 3 },
  sun: { direction: 3, color: 3 },
  environment: { skyTop: 3, skyBottom: 3, fogColor: 3 },
};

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

// A singleton channel (camera, sun, environment, effects) has no id; every other channel needs one.
function hasValidId(channel) {
  return SINGLETON_KINDS.has(channel.kind) ? channel.id === undefined : typeof channel.id === 'string';
}

function nameOf(channel) {
  return channel.id === undefined ? `${channel.kind} ${channel.property}` : `${shown(channel.id)} ${channel.property}`;
}

function defaultInterpolation(property) {
  return property === 'visible' ? 'STEP' : 'LINEAR';
}

function readTrack(tool, track, label = 'track') {
  const valid = isPlainObject(track)
    && hasValidId(track)
    && typeof track.property === 'string'
    && Array.isArray(track.keyframes)
    && track.keyframes.length >= 1
    && track.keyframes.length <= MAX_KEYS_PER_TRACK;
  if (!valid) {
    throw fail(tool, `${label} must be a motion track with 1 to ${MAX_KEYS_PER_TRACK} keyframes, such as { kind: "node", id: "arm.L", property: "translation", interpolation: "CUBICSPLINE", keyframes: [{ time: 0, value: [0, 0, 0] }] } (a camera, sun, environment or effects track has no id); got ${shown(track)}.`);
  }
  track.keyframes.forEach((key, index) => {
    const size = componentsOf(track.keyframes[0].value).length;
    const components = key && componentsOf(key.value);
    const good = isPlainObject(key) && Number.isFinite(key.time) && key.time >= 0
      && components.length === size && components.every(Number.isFinite);
    if (!good) throw fail(tool, `${label} keyframes[${index}] needs a finite time of 0 or more and a value of ${size} finite numbers, such as { time: 1, value: ${shown(Array(size).fill(0))} }; got ${shown(key)}.`);
  });
  return track;
}

function readTracks(tool, tracks) {
  if (!Array.isArray(tracks) || tracks.length > MAX_TRACKS) {
    throw fail(tool, `tracks must be the list of motion tracks, at most ${MAX_TRACKS}; got ${Array.isArray(tracks) ? `${tracks.length} tracks` : shown(tracks)}.`);
  }
  tracks.forEach((track, index) => readTrack(tool, track, `tracks[${index}]`));
  return tracks;
}

function sortedKeys(keyframes) {
  return keyframes.slice().sort((first, second) => first.time - second.time);
}

function refuseSameTimeKeys(tool, track, keys) {
  for (let index = 1; index < keys.length; index += 1) {
    if (keys[index].time - keys[index - 1].time <= TIME_TOLERANCE) {
      throw fail(tool, `${nameOf(track)} has keys ${index - 1} and ${index} at the same time (${keys[index].time} s), so a handle has no slope; move one key or delete it, then try again.`);
    }
  }
}

function chord(from, to) {
  return componentsOf(from.value).map((value, axis) => (componentsOf(to.value)[axis] - value) / (to.time - from.time));
}

function zeros(key) {
  return componentsOf(key.value).map(() => 0);
}

function vectorHandles(keys, index) {
  const key = keys[index];
  return {
    inSlope: index > 0 ? chord(keys[index - 1], key) : zeros(key),
    outSlope: index < keys.length - 1 ? chord(key, keys[index + 1]) : zeros(key),
  };
}

function autoHandles(keys, index, clamped) {
  const key = keys[index];
  if (index === 0 || index === keys.length - 1) return { inSlope: zeros(key), outSlope: zeros(key) };
  const previous = keys[index - 1];
  const next = keys[index + 1];
  const through = chord(previous, next);
  if (!clamped) return { inSlope: through, outSlope: through.slice() };
  const before = chord(previous, key);
  const after = chord(key, next);
  const slope = through.map((value, axis) => {
    if (before[axis] * after[axis] <= 0) return 0;
    const limit = CLAMP_FACTOR * Math.min(Math.abs(before[axis]), Math.abs(after[axis]));
    return Math.sign(value) * Math.min(Math.abs(value), limit);
  });
  return { inSlope: slope, outSlope: slope.slice() };
}

function handlesFor(type, keys, index) {
  if (type === 'vector') return vectorHandles(keys, index);
  return autoHandles(keys, index, type === 'auto_clamped');
}

function writeHandles(key, inSlope, outSlope) {
  key.inTangent = shapedLike(key.value, inSlope.slice());
  key.outTangent = shapedLike(key.value, outSlope.slice());
}

function applyType(keys, index, type) {
  const key = keys[index];
  key.handleType = type;
  if (type === 'free') {
    if (key.inTangent === undefined || key.outTangent === undefined) {
      const { inSlope, outSlope } = vectorHandles(keys, index);
      writeHandles(key, inSlope, outSlope);
    }
    return;
  }
  if (type === 'aligned') {
    const { inSlope, outSlope } = key.inTangent === undefined || key.outTangent === undefined
      ? autoHandles(keys, index, false)
      : { inSlope: componentsOf(key.inTangent), outSlope: componentsOf(key.outTangent) };
    const shared = outSlope.map((value, axis) => (value + inSlope[axis]) / 2);
    writeHandles(key, shared, shared);
    return;
  }
  const { inSlope, outSlope } = handlesFor(type, keys, index);
  writeHandles(key, inSlope, outSlope);
}

function refuseEasing(tool, keys) {
  if (keys.some(key => key.easing !== undefined)) throw fail(tool, 'a keyframe has an easing, which a spline track cannot hold; remove easing from every keyframe, or leave the track as it is.');
}

// A spline needs both tangents on every key. A key the edit does not touch gets the slopes toward its neighbours, which keep a
// linear segment between two such keys exactly as it was; a tangent a key already has stays.
function fillMissingTangents(keys, skipped) {
  keys.forEach((key, index) => {
    if (skipped.has(index) || (key.inTangent !== undefined && key.outTangent !== undefined)) return;
    const { inSlope, outSlope } = vectorHandles(keys, index);
    if (key.inTangent === undefined) key.inTangent = shapedLike(key.value, inSlope);
    if (key.outTangent === undefined) key.outTangent = shapedLike(key.value, outSlope);
  });
}

// A LINEAR rotation track slerps the short way, so key `q` followed by key `-q` is a hold. A spline interpolates the numbers, and
// the middle of `q` and `-q` is the zero quaternion, so a track that becomes a spline gets each key on the side of the one before.
function keepQuaternionSignsContinuous(keys) {
  for (let index = 1; index < keys.length; index += 1) {
    const before = componentsOf(keys[index - 1].value);
    const current = componentsOf(keys[index].value);
    const dot = current.reduce((sum, value, axis) => sum + value * before[axis], 0);
    if (dot < 0) keys[index].value = shapedLike(keys[index].value, current.map(value => 0 - value));
  }
}

function indexOfTime(keys, time) {
  return keys.findIndex(key => Math.abs(key.time - time) <= TIME_TOLERANCE);
}

/**
 * Sets the handle type of the keys at `times` (all keys when left out) and recomputes their handles, returning a new CUBICSPLINE
 * track. `auto` leaves a key with the slope that runs through its two neighbours (flat at the first and last key);
 * `auto_clamped` is `auto` with the slope zero at a peak or dip and limited to three times the smaller neighbouring chord slope
 * elsewhere, so the curve stays between the values of its two keys; `vector` points each handle at the neighbouring key, so a
 * segment between two vector keys is a straight line; `aligned` keeps the two handles of a key on one line (equal slopes) and
 * `free` leaves the handles as they are. Other keys keep their handles. A key that carries an `easing` cannot be on a spline:
 * remove the easing first.
 */
export function setKeyHandleTypes(track, { type, times } = {}) {
  const tool = 'setKeyHandleTypes';
  readTrack(tool, track);
  if (track.property === 'visible') throw fail(tool, `${nameOf(track)} is a visibility track, which steps between shown and hidden and cannot be a spline; set handle types on a numeric track such as translation.`);
  if (!KEY_HANDLE_TYPES.includes(type)) throw fail(tool, `type must be one of ${KEY_HANDLE_TYPES.join(', ')}; got ${shown(type)}.`);
  if (times !== undefined && (!Array.isArray(times) || times.length === 0 || times.some(time => !Number.isFinite(time)))) {
    throw fail(tool, `times must be a non-empty list of key times in seconds, such as [0, 1.5], or left out for every key; got ${shown(times)}.`);
  }
  const copy = structuredClone(track);
  copy.keyframes = sortedKeys(copy.keyframes);
  refuseSameTimeKeys(tool, track, copy.keyframes);
  refuseEasing(tool, copy.keyframes);
  const chosen = times === undefined ? copy.keyframes.map((key, index) => index) : times.map(time => {
    const index = indexOfTime(copy.keyframes, time);
    if (index === -1) throw fail(tool, `times names ${shown(time)}, which is not a key time of ${nameOf(track)}; pass one of: ${copy.keyframes.slice(0, 8).map(key => key.time).join(', ')}.`);
    return index;
  });
  if (copy.keyframes.length < 2) throw fail(tool, 'a spline track needs at least two keyframes; add a key first.');
  if (copy.property === 'rotation' && copy.interpolation !== 'CUBICSPLINE') keepQuaternionSignsContinuous(copy.keyframes);
  copy.interpolation = 'CUBICSPLINE';
  fillMissingTangents(copy.keyframes, new Set(chosen));
  for (const index of chosen) applyType(copy.keyframes, index, type);
  return copy;
}

/** Recomputes the handles of every `auto`, `auto_clamped` and `vector` key of a track, for use after values or times moved. */
export function refreshKeyHandles(track) {
  const tool = 'refreshKeyHandles';
  readTrack(tool, track);
  const copy = structuredClone(track);
  copy.keyframes = sortedKeys(copy.keyframes);
  refuseSameTimeKeys(tool, track, copy.keyframes);
  copy.keyframes.forEach((key, index) => {
    if (key.handleType === 'auto' || key.handleType === 'auto_clamped' || key.handleType === 'vector') applyType(copy.keyframes, index, key.handleType);
  });
  return copy;
}

/**
 * Sets one handle of the key at `time` to `slope` (a number, or one number per value component) and returns a new track. `side` is
 * 'in' or 'out'. A `free` key changes only that side; an `aligned` key moves both so they stay on one line; a `vector` key becomes
 * `free` and an `auto` or `auto_clamped` key becomes `aligned`, the way pulling a computed handle makes it hand set.
 */
export function moveKeyHandle(track, { time, side, slope } = {}) {
  const tool = 'moveKeyHandle';
  readTrack(tool, track);
  if (!SIDES.includes(side)) throw fail(tool, `side must be "in" or "out"; got ${shown(side)}.`);
  const copy = structuredClone(track);
  copy.keyframes = sortedKeys(copy.keyframes);
  refuseSameTimeKeys(tool, track, copy.keyframes);
  const index = indexOfTime(copy.keyframes, time);
  if (index === -1) throw fail(tool, `time ${shown(time)} is not a key time of ${nameOf(track)}; pass one of: ${copy.keyframes.slice(0, 8).map(key => key.time).join(', ')}.`);
  refuseEasing(tool, copy.keyframes);
  if (copy.keyframes.length < 2) throw fail(tool, 'a spline track needs at least two keyframes; add a key first.');
  const key = copy.keyframes[index];
  const size = componentsOf(key.value).length;
  const wanted = componentsOf(slope);
  if (wanted.length !== size || !wanted.every(Number.isFinite) || (size > 1 && !Array.isArray(slope))) {
    throw fail(tool, `slope must be ${size === 1 ? 'a finite number' : `a list of ${size} finite numbers`} (value change per second); got ${shown(slope)}.`);
  }
  if (key.inTangent === undefined || key.outTangent === undefined) applyType(copy.keyframes, index, key.handleType ?? 'free');
  fillMissingTangents(copy.keyframes, new Set([index]));
  const type = key.handleType ?? 'free';
  const current = { in: componentsOf(key.inTangent), out: componentsOf(key.outTangent) };
  const linked = type === 'aligned' || type === 'auto' || type === 'auto_clamped';
  const next = linked ? { in: wanted, out: wanted } : { ...current, [side]: wanted };
  writeHandles(key, next.in, next.out);
  key.handleType = type === 'free' || type === 'vector' ? 'free' : 'aligned';
  copy.interpolation = 'CUBICSPLINE';
  return copy;
}

/** Removes `handleType` from every key so the tracks pass `normalizeAgentMotion`; the tangents stay. */
export function stripKeyHandleTypes(tracks) {
  readTracks('stripKeyHandleTypes', tracks);
  return tracks.map(track => {
    const copy = structuredClone(track);
    for (const key of copy.keyframes) delete key.handleType;
    return copy;
  });
}

function channelOf(track) {
  return { ...(track.kind === undefined ? {} : { kind: track.kind }), ...(track.id === undefined ? {} : { id: track.id }), property: track.property };
}

function sameChannel(track, channel) {
  return track.id === channel.id && track.property === channel.property && (track.kind ?? 'node') === (channel.kind ?? 'node');
}

/**
 * Copies the keys of the chosen channels between `fromTime` and `toTime` (inclusive, all times when left out) into a plain record
 * { channels: [{ kind?, id, property, interpolation, size, keys }] } of JSON that you can store and paste later. `channels` is a list of
 * { id, property, kind? } and defaults to every track. A channel with no key in the range is left out; no key at all is refused.
 */
export function copyKeys(tracks, { channels, fromTime = 0, toTime = Infinity } = {}) {
  const tool = 'copyKeys';
  readTracks(tool, tracks);
  if (!Number.isFinite(fromTime) || fromTime < 0 || !(toTime >= fromTime)) throw fail(tool, `fromTime and toTime must be times in seconds with 0 <= fromTime <= toTime, such as 0 and 2; got ${shown(fromTime)} and ${shown(toTime)}.`);
  if (channels !== undefined && (!Array.isArray(channels) || channels.length === 0 || channels.some(channel => !isPlainObject(channel) || !hasValidId(channel) || typeof channel.property !== 'string'))) {
    throw fail(tool, `channels must be a non-empty list of { id, property }, such as [{ id: "arm.L", property: "rotation" }] (a camera, sun, environment or effects channel is { kind: "camera", property: "eye" } with no id), or left out for every track; got ${shown(channels)}.`);
  }
  const chosen = channels === undefined ? tracks : channels.map(channel => {
    const track = tracks.find(candidate => sameChannel(candidate, channel));
    if (!track) throw fail(tool, `channels names ${nameOf(channel)}, which tracks does not hold; pass one of: ${tracks.slice(0, 8).map(nameOf).join(', ')}.`);
    return track;
  });
  const copied = [];
  for (const track of chosen) {
    const keys = sortedKeys(structuredClone(track.keyframes)).filter(key => key.time >= fromTime - TIME_TOLERANCE && key.time <= toTime + TIME_TOLERANCE);
    if (keys.length === 0) continue;
    copied.push({ ...channelOf(track), interpolation: track.interpolation ?? defaultInterpolation(track.property), size: componentsOf(keys[0].value).length, keys });
  }
  if (copied.length === 0) throw fail(tool, `no key lies between ${fromTime} and ${toTime} s in the chosen channels; widen the range or pick other channels.`);
  return { channels: copied };
}

function flipComponents(property, components) {
  if (property === 'rotation' && components.length === 4) return [components[0], -components[1] + 0, -components[2] + 0, components[3]];
  if (property === 'translation' && components.length === 3) return [-components[0] + 0, components[1], components[2]];
  return components;
}

function flippedKey(property, key) {
  const copy = structuredClone(key);
  const mirror = field => (copy[field] === undefined ? undefined : shapedLike(copy[field], flipComponents(property, componentsOf(copy[field]))));
  copy.value = mirror('value');
  for (const field of ['inTangent', 'outTangent']) {
    if (copy[field] !== undefined) copy[field] = mirror(field);
  }
  return copy;
}

function readRecord(tool, record) {
  const valid = isPlainObject(record) && Array.isArray(record.channels) && record.channels.length >= 1 && record.channels.length <= MAX_TRACKS
    && record.channels.every(channel => isPlainObject(channel) && hasValidId(channel) && typeof channel.property === 'string'
      && Array.isArray(channel.keys) && channel.keys.length >= 1 && channel.keys.length <= MAX_KEYS_PER_TRACK);
  if (!valid) throw fail(tool, `record must be the result of copyKeys, { channels: [{ id, property, interpolation, size, keys }] } with at most ${MAX_TRACKS} channels of 1 to ${MAX_KEYS_PER_TRACK} keys; got ${shown(record)}.`);
  record.channels.forEach(channel => readRecordKeys(tool, channel));
  return record;
}

function readRecordKeys(tool, channel) {
  const name = nameOf(channel);
  if (!Number.isInteger(channel.size) || channel.size < 1) {
    throw fail(tool, `record channel ${name} has size ${shown(channel.size)}; pass the size from copyKeys, a whole number of 1 or more.`);
  }
  if (channel.interpolation !== undefined && !INTERPOLATIONS.includes(channel.interpolation)) {
    throw fail(tool, `record channel ${name} has interpolation ${shown(channel.interpolation)}; pass one of ${INTERPOLATIONS.join(', ')}, or the record from copyKeys.`);
  }
  channel.keys.forEach((key, index) => {
    const bad = (what, fix) => fail(tool, `record channel ${name} key ${index} ${what}; ${fix}.`);
    if (!isPlainObject(key) || !Number.isFinite(key.time)) throw bad('has no finite time', 'pass a record from copyKeys');
    if (index > 0 && !(key.time > channel.keys[index - 1].time)) throw bad(`has time ${key.time}, not after key ${index - 1}`, 'pass keys sorted by strictly rising time');
    const values = componentsOf(key.value);
    if (values.length !== channel.size || !values.every(Number.isFinite)) throw bad(`needs a value of ${channel.size} finite numbers`, 'pass a record from copyKeys');
    for (const field of ['inTangent', 'outTangent']) {
      if (key[field] === undefined) continue;
      const tangent = componentsOf(key[field]);
      if (tangent.length !== channel.size || !tangent.every(Number.isFinite)) throw bad(`has a ${field} that is not ${channel.size} finite numbers`, 'pass finite slopes or leave the tangent out');
    }
  });
}

function readTargets(tool, record, into) {
  if (into === undefined) return record.channels.map(channelOf);
  const kindOf = index => into[index].kind ?? record.channels[index].kind;
  const valid = Array.isArray(into) && into.length === record.channels.length
    && into.every(target => isPlainObject(target) && typeof target.property === 'string')
    && into.every((target, index) => hasValidId({ ...target, kind: kindOf(index) }));
  if (!valid) throw fail(tool, `into must list one { id, property } per copied channel (${record.channels.length}), in the order of the record, such as ${shown(record.channels.map(channelOf))}; got ${shown(into)}.`);
  return into.map((target, index) => (kindOf(index) === undefined ? target : { ...target, kind: kindOf(index) }));
}

function trackKeyFrom(source, target, key, offset, flip) {
  const prepared = flip ? flippedKey(source.property, key) : structuredClone(key);
  const time = key.time + offset;
  prepared.time = time < 0 && time >= -TIME_TOLERANCE ? 0 : time;
  const interpolation = target.interpolation ?? defaultInterpolation(target.property);
  if (interpolation !== 'CUBICSPLINE') {
    delete prepared.inTangent;
    delete prepared.outTangent;
    delete prepared.handleType;
  } else {
    delete prepared.easing;
    if (prepared.inTangent === undefined || prepared.outTangent === undefined) {
      const slope = zeros(prepared);
      prepared.inTangent = shapedLike(prepared.value, slope.slice());
      prepared.outTangent = shapedLike(prepared.value, slope.slice());
      prepared.handleType = 'auto';
    }
  }
  if (interpolation !== 'LINEAR' && interpolation !== 'SMOOTH') delete prepared.easing;
  return prepared;
}

function expectedSize(track) {
  if (track.keyframes.length > 0) return componentsOf(track.keyframes[0].value).length;
  return VECTOR_SIZES[track.kind ?? 'node']?.[track.property] ?? 1;
}

function pasteIntoTrack(tool, track, source, offset, mode, flip) {
  const size = expectedSize(track);
  if (size !== source.size) {
    throw fail(tool, `cannot paste ${nameOf(source)} (${source.size} values per key) into ${nameOf(track)} (${size} values per key); pass an into channel whose values have ${source.size} numbers.`);
  }
  const pasted = source.keys.map(key => trackKeyFrom(source, track, key, offset, flip));
  const first = pasted[0].time;
  const last = pasted[pasted.length - 1].time;
  const kept = track.keyframes.filter(key => {
    const inside = mode === 'replace_range' ? key.time >= first - TIME_TOLERANCE && key.time <= last + TIME_TOLERANCE : false;
    const replaced = pasted.some(added => Math.abs(added.time - key.time) <= TIME_TOLERANCE);
    return !inside && !replaced;
  });
  const pastedTimes = new Set();
  for (const added of pasted) {
    if (pastedTimes.has(added.time)) throw fail(tool, `two pasted keys of ${nameOf(source)} land on the same time (${added.time} s) after the offset ${offset} and the clamp at 0; pass an offset that keeps them apart.`);
    pastedTimes.add(added.time);
  }
  const merged = sortedKeys([...kept, ...pasted]);
  if (merged.length > MAX_KEYS_PER_TRACK) throw fail(tool, `pasting into ${shown(track.id)} ${track.property} would make ${merged.length} keys, over the limit of ${MAX_KEYS_PER_TRACK}; paste fewer keys, or use mode "replace_range" to clear the span first.`);
  const result = { ...track, keyframes: merged };
  if (track.interpolation !== 'CUBICSPLINE') return result;
  if (merged.length < 2) throw fail(tool, `pasting into ${nameOf(track)} would leave a spline track with ${merged.length} key, and a spline needs at least two; paste more keys, or paste into a LINEAR track.`);
  return refreshKeyHandles(result);
}

/**
 * Pastes a `copyKeys` record into `tracks` and returns new tracks. `offset` (seconds, default 0) is added to every pasted key time.
 * `into` lists the target { id, property } of each copied channel (default: the channel it came from; a missing track is created).
 * `mode` 'mix' keeps existing keys except those at a pasted time, which are replaced; 'replace_range' also clears every existing
 * key between the first and last pasted time. `flip` pastes onto the opposite side (`arm.L` to `arm.R`, the rules of
 * `renameBoneSides`) and mirrors the values across x, as `flipPoseRecord` does. A channel of another value size is refused.
 * Keys stay sorted, and the automatic handles of a spline track are recomputed.
 */
export function pasteKeys(tracks, record, { offset = 0, mode = 'mix', flip = false, into } = {}) {
  const tool = 'pasteKeys';
  readTracks(tool, tracks);
  readRecord(tool, record);
  if (!Number.isFinite(offset)) throw fail(tool, `offset must be a number of seconds, such as 1.5; got ${shown(offset)}.`);
  if (!PASTE_MODES.includes(mode)) throw fail(tool, `mode must be one of ${PASTE_MODES.join(', ')}; got ${shown(mode)}.`);
  if (typeof flip !== 'boolean') throw fail(tool, `flip must be true or false; got ${shown(flip)}.`);
  const flipped = target => (target.id === undefined ? target : { ...target, id: oppositeSideName(target.id) ?? target.id });
  const targets = readTargets(tool, record, into).map(target => (flip ? flipped(target) : target));
  const result = tracks.map(track => structuredClone(track));
  record.channels.forEach((source, index) => {
    const target = targets[index];
    const position = result.findIndex(track => sameChannel(track, target));
    const earliest = source.keys.reduce((least, key) => Math.min(least, key.time), Infinity) + offset;
    if (!Number.isFinite(earliest) || earliest < -TIME_TOLERANCE) throw fail(tool, `offset ${offset} would put a key of ${nameOf(source)} before 0 s; pass an offset of ${-Math.min(...source.keys.map(key => key.time))} or more.`);
    if (position === -1) {
      if (result.length >= MAX_TRACKS) throw fail(tool, `pasting would make more than ${MAX_TRACKS} tracks; paste into existing channels with into.`);
      const empty = { ...channelOf(target), interpolation: source.interpolation, keyframes: [] };
      result.push(pasteIntoTrack(tool, empty, source, offset, mode, flip));
      return;
    }
    result[position] = pasteIntoTrack(tool, result[position], source, offset, mode, flip);
  });
  return result;
}
