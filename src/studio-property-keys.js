// Keys of animated properties across nodes and scene channels (position, rotation, scale, visible, light, camera, material, morph):
// read, retimed, re-valued, re-eased, re-interpolated, F-curve modified, and removed. Every edit commits as one undo step.
import { parseEasing, EASING_HELP } from './easing.js';

export const POSE_PROPERTIES = Object.freeze(['translation', 'rotation', 'scale']);
export const EXTRA_NODE_PROPERTIES = Object.freeze(['visible', 'opacity']);
export const KEYFRAME_TIME_TOLERANCE = 0.005;
export const TRACK_INTERPOLATIONS = Object.freeze(['LINEAR', 'STEP', 'SMOOTH', 'CUBICSPLINE']);
export const F_CURVE_MODIFIER_TYPES = Object.freeze(['cycles', 'stepped', 'noise', 'generator', 'limits', 'envelope']);
export const SINGLETON_TRACK_KINDS = Object.freeze(['camera', 'sun', 'environment', 'effects']);

export const CHANNEL_PROPERTY_SHAPES = Object.freeze({
  node: Object.freeze({ translation: 3, rotation: 4, scale: 3, visible: 1, opacity: 1 }),
  material: Object.freeze({ color: 3, emissiveColor: 3, emission: 1, metallic: 1, roughness: 1 }),
  camera: Object.freeze({ eye: 3, target: 3, fov: 1, roll: 1 }),
  morph: Object.freeze({ weight: 1 }),
  geometry: Object.freeze({ oceanTime: 1, waveTime: 1 }),
  light: Object.freeze({ position: 3, direction: 3, color: 3, intensity: 1 }),
  sun: Object.freeze({ direction: 3, color: 3, intensity: 1 }),
  environment: Object.freeze({
    skyTop: 3, skyBottom: 3, fogColor: 3, fogDensity: 1, volumeFogDensity: 1,
    ambientIntensity: 1, fillIntensity: 1, environmentIntensity: 1, environmentRotation: 1,
    sunElevation: 1, sunRotation: 1, turbidity: 1, groundAlbedo: 1, aerialPerspective: 1, ozone: 1,
  }),
  effects: Object.freeze({
    exposure: 1, focusDistance: 1, distortionStrength: 1, flashIntensity: 1,
    bloomStrength: 1, glareStreaks: 1, lensDispersion: 1,
  }),
});

const EASING_INTERPOLATIONS = Object.freeze(['LINEAR', 'SMOOTH']);
const ROTATION_ALLOWED_MODIFIERS = Object.freeze(['cycles', 'stepped']);
const LIGHT_LIST_BY_TYPE = Object.freeze({ point: 'pointLights', spot: 'spotLights', area: 'areaLights' });
const DEFAULT_DURATION_SECONDS = 4;
const MAX_DURATION_SECONDS = 3600;

const DEFAULT_MODIFIER_TEMPLATES = Object.freeze({
  cycles: Object.freeze({ type: 'cycles', before: 'repeat', after: 'repeat', beforeCount: 0, afterCount: 0 }),
  stepped: Object.freeze({ type: 'stepped', step: 0.1, offset: 0 }),
  noise: Object.freeze({ type: 'noise', scale: 0.5, strength: 0.25, phase: 0, seed: 1 }),
  generator: Object.freeze({ type: 'generator', coefficients: Object.freeze([0, 1]), additive: true }),
  limits: Object.freeze({ type: 'limits', min: 0, max: 1 }),
  envelope: Object.freeze({
    type: 'envelope',
    points: Object.freeze([
      Object.freeze({ time: 0, min: -1, max: 1 }),
      Object.freeze({ time: 1, min: -1, max: 1 }),
    ]),
    referenceMin: -1,
    referenceMax: 1,
  }),
});

function isSingletonKind(kind) {
  return SINGLETON_TRACK_KINDS.includes(kind);
}

function keyIndexAt(keyframes, time) {
  return keyframes.findIndex(keyframe => Math.abs(keyframe.time - time) < KEYFRAME_TIME_TOLERANCE);
}

function roundTo(value, precision) {
  return Math.round(value * precision) / precision;
}

function zeroTangentFor(value) {
  return Array.isArray(value) ? Array(value.length).fill(0) : 0;
}

function roundedChannelValue(value) {
  if (typeof value === 'number') {
    return roundTo(value, 10000);
  }
  return Array.from(value, component => roundTo(component, 10000));
}

function describeTarget(target) {
  return target.id === null ? `${target.kind}.${target.property}` : `${target.kind} "${target.id}" ${target.property}`;
}

/** Validates and normalizes a track target `{ kind, id, property }`. */
export function normalizeChannelTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new TypeError('Track target must be an object such as { kind: "node", id: "hero", property: "translation" }.');
  }
  const kind = target.kind ?? 'node';
  const shapes = CHANNEL_PROPERTY_SHAPES[kind];
  if (!shapes) {
    throw new RangeError(`Track kind must be one of ${Object.keys(CHANNEL_PROPERTY_SHAPES).join(', ')}, got ${JSON.stringify(kind)}.`);
  }
  const property = target.property;
  if (typeof property !== 'string' || !Object.hasOwn(shapes, property)) {
    throw new RangeError(`Property for ${kind} must be one of ${Object.keys(shapes).join(', ')}, got ${JSON.stringify(property)}.`);
  }
  if (isSingletonKind(kind)) {
    return { kind, id: null, property };
  }
  if (typeof target.id !== 'string' || target.id.trim().length === 0) {
    throw new TypeError(`A ${kind} track requires a non-empty id string, got ${JSON.stringify(target.id)}.`);
  }
  return { kind, id: target.id, property };
}

function matchesTarget(track, target) {
  if (track.kind !== target.kind || track.property !== target.property) {
    return false;
  }
  return target.id === null ? track.id === undefined || track.id === null : track.id === target.id;
}

function checkedChannelValue(target, value) {
  const length = CHANNEL_PROPERTY_SHAPES[target.kind][target.property];
  if (length === 1) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError(`A ${target.kind}.${target.property} key value is 1 finite number, such as 1, got ${JSON.stringify(value)}.`);
    }
    if (target.kind === 'node' && target.property === 'visible' && value !== 0 && value !== 1) {
      throw new RangeError(`A node.visible key value must be 0 or 1, got ${JSON.stringify(value)}.`);
    }
    return value;
  }
  if (!Array.isArray(value) || value.length !== length || !value.every(component => typeof component === 'number' && Number.isFinite(component))) {
    const example = target.property === 'rotation' ? [0, 0, 0, 1] : [0, 0, 0];
    throw new RangeError(`A ${target.property} key value is ${length} finite numbers, such as ${JSON.stringify(example)}, got ${JSON.stringify(value)}.`);
  }
  return value;
}

function checkedEasing(track, easing) {
  if (easing === null || easing === '') {
    return undefined;
  }
  if (!EASING_INTERPOLATIONS.includes(track.interpolation ?? 'LINEAR')) {
    throw new RangeError(`An easing applies to a LINEAR or SMOOTH track; this ${track.property} track is ${track.interpolation}.`);
  }
  try {
    parseEasing(easing);
  } catch {
    throw new RangeError(`Easing "${String(easing)}" is not one Crucible knows. Use ${EASING_HELP}.`);
  }
  return easing.trim();
}

function requireTrackKey(track, target, time) {
  const index = track ? keyIndexAt(track.keyframes, time) : -1;
  if (index < 0) {
    if (target.kind === 'node') {
      throw new RangeError(`Node "${target.id}" has no ${target.property} key at ${time} s. Pass the time of one of its keys.`);
    }
    throw new RangeError(`Track ${describeTarget(target)} has no key at ${time} s. Pass the time of one of its keys.`);
  }
  return index;
}

function trackToEntry(track) {
  const interpolation = track.interpolation ?? 'LINEAR';
  const keys = track.keyframes.map(keyframe => ({
    time: keyframe.time,
    value: keyframe.value,
    easing: keyframe.easing ?? null,
  }));
  return {
    kind: track.kind,
    id: track.id ?? null,
    property: track.property,
    interpolation,
    canEase: EASING_INTERPOLATIONS.includes(interpolation),
    modifiers: (track.modifiers ?? []).map(modifier => structuredClone(modifier)),
    extrapolation: track.extrapolation ?? 'constant',
    muted: track.muted === true,
    keys,
  };
}

/** Creates a valid default F-curve modifier object for one of the 6 engine types. */
export function createDefaultFCurveModifier(type) {
  if (!F_CURVE_MODIFIER_TYPES.includes(type)) {
    throw new RangeError(`F-curve modifier type must be one of ${F_CURVE_MODIFIER_TYPES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  return structuredClone(DEFAULT_MODIFIER_TEMPLATES[type]);
}

/** The channel track matching `target`, or undefined. */
export function findChannelTrack(tracks, target) {
  const normalized = normalizeChannelTarget(target);
  return tracks.find(track => matchesTarget(track, normalized));
}

/** The key on `target` at `time`, or undefined. */
export function channelKeyAt(tracks, target, time) {
  const track = findChannelTrack(tracks, target);
  return track?.keyframes[keyIndexAt(track.keyframes, time)];
}

/** The tracks with a key of `value` at `time` on `target` (creating the track when missing); an existing key there is replaced. */
export function upsertChannelKeyframeTrack(tracks, target, time, value, options = {}) {
  const normalized = normalizeChannelTarget(target);
  const validValue = checkedChannelValue(normalized, value);
  const nextTracks = tracks.slice();
  const existingIndex = nextTracks.findIndex(track => matchesTarget(track, normalized));
  const roundedTime = roundTo(time, 1000);
  const roundedValue = roundedChannelValue(validValue);
  const existing = existingIndex >= 0 ? nextTracks[existingIndex] : null;
  const interpolation = existing?.interpolation ?? options.interpolation ?? (normalized.kind === 'node' && normalized.property === 'visible' ? 'STEP' : undefined);
  const entry = { time: roundedTime, value: roundedValue };
  if (interpolation === 'CUBICSPLINE') {
    entry.inTangent = zeroTangentFor(roundedValue);
    entry.outTangent = zeroTangentFor(roundedValue);
  }
  if (!existing) {
    const created = { kind: normalized.kind, ...(normalized.id === null ? {} : { id: normalized.id }), property: normalized.property, keyframes: [entry] };
    if (interpolation !== undefined) {
      created.interpolation = interpolation;
    }
    nextTracks.push(created);
    return nextTracks;
  }
  const nextKeyframes = existing.keyframes.slice();
  const matchIndex = keyIndexAt(nextKeyframes, roundedTime);
  if (matchIndex >= 0) {
    nextKeyframes[matchIndex] = entry;
  } else {
    nextKeyframes.push(entry);
    nextKeyframes.sort((first, second) => first.time - second.time);
  }
  nextTracks[existingIndex] = { ...existing, keyframes: nextKeyframes };
  return nextTracks;
}

/** The tracks with a key on the translation, rotation and scale of `node` at `time`, from the pose the node holds. */
export function upsertPoseKeys(tracks, node, time) {
  const keyed = upsertNodeKeyframeTrack(tracks, node.id, 'translation', time, node.translation ?? [0, 0, 0]);
  const rotated = upsertNodeKeyframeTrack(keyed, node.id, 'rotation', time, node.rotation ?? [0, 0, 0, 1]);
  return upsertNodeKeyframeTrack(rotated, node.id, 'scale', time, node.scale ?? [1, 1, 1]);
}

/** The tracks with a key of `value` at `time` on the node's property track (made when missing); a key already there is replaced. */
export function upsertNodeKeyframeTrack(tracks, nodeId, property, time, value) {
  return upsertChannelKeyframeTrack(tracks, { kind: 'node', id: nodeId, property }, time, value);
}

/** The property's track of a node, or undefined. */
export function findPropertyTrack(tracks, nodeId, property) {
  return tracks.find(track => track.kind === 'node' && track.id === nodeId && track.property === property);
}

/** The animated pose properties of a node, in position, rotation, scale order, each with its keys ({ time, value, easing }) by time. */
export function propertyKeysOf(tracks, nodeId) {
  return POSE_PROPERTIES.flatMap(property => {
    const track = findPropertyTrack(tracks, nodeId, property);
    if (!track) {
      return [];
    }
    const interpolation = track.interpolation ?? 'LINEAR';
    const keys = track.keyframes.map(keyframe => ({ time: keyframe.time, value: keyframe.value, easing: keyframe.easing ?? null }));
    return [{ property, interpolation, canEase: EASING_INTERPOLATIONS.includes(interpolation), keys }];
  });
}

/** All animated tracks of a single node (pose properties first, followed by extra node properties like visible and opacity). */
export function nodeAnimatedEntries(tracks, nodeId) {
  const orderedProperties = [...POSE_PROPERTIES, ...EXTRA_NODE_PROPERTIES];
  return orderedProperties.flatMap(property => {
    const track = findPropertyTrack(tracks, nodeId, property);
    return track ? [trackToEntry(track)] : [];
  });
}

/** All animated tracks across the entire recipe, grouped stably by kind and id for multi-object dope sheet display. */
export function allAnimatedEntries(tracks) {
  const nodeOrder = new Map();
  const nodeEntries = [];
  const otherEntries = [];
  for (const track of tracks) {
    if (track.kind === 'node') {
      if (!nodeOrder.has(track.id)) {
        nodeOrder.set(track.id, nodeOrder.size);
      }
      nodeEntries.push(trackToEntry(track));
    } else {
      otherEntries.push(trackToEntry(track));
    }
  }
  const propertyRank = property => {
    const index = [...POSE_PROPERTIES, ...EXTRA_NODE_PROPERTIES].indexOf(property);
    return index < 0 ? 99 : index;
  };
  nodeEntries.sort((first, second) => {
    const nodeDelta = nodeOrder.get(first.id) - nodeOrder.get(second.id);
    return nodeDelta !== 0 ? nodeDelta : propertyRank(first.property) - propertyRank(second.property);
  });
  return [...nodeEntries, ...otherEntries];
}

/** The key of the property at `time`, or undefined. */
export function propertyKeyAt(tracks, nodeId, property, time) {
  const track = findPropertyTrack(tracks, nodeId, property);
  return track?.keyframes[keyIndexAt(track.keyframes, time)];
}

/** Edits a key at `time` on any channel track (`{ time, value, easing }`) immutably. */
export function editChannelKey(tracks, target, time, patch) {
  const normalized = normalizeChannelTarget(target);
  const nextTracks = tracks.map(track => structuredClone(track));
  const track = nextTracks.find(candidate => matchesTarget(candidate, normalized));
  const index = requireTrackKey(track, normalized, time);
  const [keyframe] = track.keyframes.splice(index, 1);
  if (patch.value !== undefined) {
    keyframe.value = checkedChannelValue(normalized, patch.value);
    if (track.interpolation === 'CUBICSPLINE') {
      keyframe.inTangent = keyframe.inTangent ?? zeroTangentFor(keyframe.value);
      keyframe.outTangent = keyframe.outTangent ?? zeroTangentFor(keyframe.value);
    }
  }
  if (patch.easing !== undefined) {
    const easing = checkedEasing(track, patch.easing);
    if (easing === undefined) {
      delete keyframe.easing;
    } else {
      keyframe.easing = easing;
    }
  }
  if (patch.time !== undefined) {
    keyframe.time = patch.time;
    const occupiedIndex = keyIndexAt(track.keyframes, patch.time);
    if (occupiedIndex >= 0) {
      track.keyframes.splice(occupiedIndex, 1);
    }
  }
  track.keyframes.push(keyframe);
  track.keyframes.sort((first, second) => first.time - second.time);
  return nextTracks;
}

/**
 * The tracks with the property's key at `time` changed by `patch` ({ time, value, easing }); a field left out stays as it is,
 * `easing: null` removes the easing. A key already at the new time on that track is replaced.
 */
export function editPropertyKey(tracks, nodeId, property, time, patch) {
  return editChannelKey(tracks, { kind: 'node', id: nodeId, property }, time, patch);
}

/** Removes the key at `time` on any channel track immutably; a track left empty is dropped. */
export function removeChannelKey(tracks, target, time) {
  const normalized = normalizeChannelTarget(target);
  const nextTracks = tracks.map(track => structuredClone(track));
  const track = nextTracks.find(candidate => matchesTarget(candidate, normalized));
  const index = requireTrackKey(track, normalized, time);
  track.keyframes.splice(index, 1);
  return nextTracks.filter(candidate => candidate.keyframes.length > 0);
}

/** The tracks without the property's key at `time`; a track left with no key is dropped. */
export function removePropertyKey(tracks, nodeId, property, time) {
  return removeChannelKey(tracks, { kind: 'node', id: nodeId, property }, time);
}

/** Sets a track's interpolation mode (`LINEAR`, `STEP`, `SMOOTH`, `CUBICSPLINE`), adjusting tangents and easing to stay schema-valid. */
export function setTrackInterpolation(tracks, target, interpolation) {
  const normalized = normalizeChannelTarget(target);
  if (!TRACK_INTERPOLATIONS.includes(interpolation)) {
    throw new RangeError(`Track interpolation must be one of ${TRACK_INTERPOLATIONS.join(', ')}, got ${JSON.stringify(interpolation)}.`);
  }
  const nextTracks = tracks.map(track => structuredClone(track));
  const track = nextTracks.find(candidate => matchesTarget(candidate, normalized));
  if (!track) {
    throw new RangeError(`No motion track found for ${describeTarget(normalized)}. Add a keyframe first.`);
  }
  track.interpolation = interpolation;
  const allowsEasing = EASING_INTERPOLATIONS.includes(interpolation);
  for (const keyframe of track.keyframes) {
    if (!allowsEasing) {
      delete keyframe.easing;
    }
    if (interpolation === 'CUBICSPLINE') {
      keyframe.inTangent = keyframe.inTangent ?? zeroTangentFor(keyframe.value);
      keyframe.outTangent = keyframe.outTangent ?? zeroTangentFor(keyframe.value);
    } else {
      delete keyframe.inTangent;
      delete keyframe.outTangent;
    }
  }
  return nextTracks;
}

/** Appends an F-curve modifier to a track immutably, validating modifier type and rotation-track limits. */
export function addTrackModifier(tracks, target, modifier) {
  const normalized = normalizeChannelTarget(target);
  if (!modifier || typeof modifier !== 'object' || Array.isArray(modifier) || !F_CURVE_MODIFIER_TYPES.includes(modifier.type)) {
    throw new RangeError(`F-curve modifier must have type in ${F_CURVE_MODIFIER_TYPES.join(', ')}.`);
  }
  if (normalized.property === 'rotation' && !ROTATION_ALLOWED_MODIFIERS.includes(modifier.type)) {
    throw new RangeError(`Rotation tracks accept only ${ROTATION_ALLOWED_MODIFIERS.join(' and ')} modifiers, not ${modifier.type}.`);
  }
  const nextTracks = tracks.map(track => structuredClone(track));
  const track = nextTracks.find(candidate => matchesTarget(candidate, normalized));
  if (!track) {
    throw new RangeError(`No motion track found for ${describeTarget(normalized)}. Add a keyframe first.`);
  }
  const modifiers = track.modifiers ?? [];
  if (modifiers.length >= 8) {
    throw new RangeError(`Track ${describeTarget(normalized)} already has the maximum of 8 F-curve modifiers.`);
  }
  track.modifiers = [...modifiers, structuredClone(modifier)];
  return nextTracks;
}

/** Removes the F-curve modifier at `modifierIndex` on a track immutably. */
export function removeTrackModifier(tracks, target, modifierIndex) {
  const normalized = normalizeChannelTarget(target);
  const nextTracks = tracks.map(track => structuredClone(track));
  const track = nextTracks.find(candidate => matchesTarget(candidate, normalized));
  if (!track) {
    throw new RangeError(`No motion track found for ${describeTarget(normalized)}.`);
  }
  const modifiers = track.modifiers ?? [];
  if (!Number.isInteger(modifierIndex) || modifierIndex < 0 || modifierIndex >= modifiers.length) {
    throw new RangeError(`Modifier index must be between 0 and ${Math.max(0, modifiers.length - 1)}, got ${JSON.stringify(modifierIndex)}.`);
  }
  modifiers.splice(modifierIndex, 1);
  if (modifiers.length === 0) {
    delete track.modifiers;
  } else {
    track.modifiers = modifiers;
  }
  return nextTracks;
}

function readLightValue(recipe, lightId, property) {
  const [lightType, rawIndex] = String(lightId).split(':');
  const listName = LIGHT_LIST_BY_TYPE[lightType];
  const index = Number(rawIndex);
  const light = listName && Number.isInteger(index) ? recipe.environment?.[listName]?.[index] : null;
  if (!light) {
    throw new RangeError(`Unknown light "${lightId}". Use point:N, spot:N or area:N for an existing scene light.`);
  }
  const defaults = { position: [0, 3, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 };
  return light[property] ?? defaults[property];
}

function readMaterialValue(recipe, materialId, property) {
  const material = recipe.materials?.find(candidate => candidate.id === materialId);
  if (!material) {
    throw new RangeError(`Unknown material "${materialId}".`);
  }
  const defaults = { color: [0.8, 0.8, 0.8], emissiveColor: [0, 0, 0], emission: 0, metallic: 0, roughness: 0.5 };
  return material[property] ?? defaults[property];
}

function readMorphValue(recipe, morphName) {
  for (const geometry of recipe.geometries ?? []) {
    const shapeKey = geometry.shapeKeys?.find(candidate => candidate.name === morphName);
    if (shapeKey) {
      return shapeKey.value ?? 0;
    }
  }
  return 0;
}

/** Reads the current default/authored value for a channel target from `recipe`. */
export function readChannelValue(recipe, target, host = null) {
  const normalized = normalizeChannelTarget(target);
  if (normalized.kind === 'node') {
    const node = recipe.nodes?.find(candidate => candidate.id === normalized.id);
    if (!node) {
      throw new RangeError(`Unknown node "${normalized.id}".`);
    }
    if (normalized.property === 'visible') {
      return node.visible === false ? 0 : 1;
    }
    if (normalized.property === 'opacity') {
      return node.opacity ?? 1;
    }
    if (host?.nodePose) {
      return host.nodePose(normalized.id)[normalized.property];
    }
    const defaults = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    return node[normalized.property] ?? defaults[normalized.property];
  }
  if (normalized.kind === 'camera') {
    const defaults = { eye: [0, 2, 6], target: [0, 0, 0], fov: 45, roll: 0 };
    return recipe.camera?.[normalized.property] ?? defaults[normalized.property];
  }
  if (normalized.kind === 'light') {
    return readLightValue(recipe, normalized.id, normalized.property);
  }
  if (normalized.kind === 'material') {
    return readMaterialValue(recipe, normalized.id, normalized.property);
  }
  if (normalized.kind === 'morph') {
    return readMorphValue(recipe, normalized.id);
  }
  throw new RangeError(`Pass an explicit value when keying ${normalized.kind}.${normalized.property}.`);
}

function validateMotionDuration(duration) {
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SECONDS) {
    throw new RangeError(`Motion duration must be above 0 and at most ${MAX_DURATION_SECONDS} s, got ${JSON.stringify(duration)}.`);
  }
  return roundTo(duration, 1000);
}

/**
 * The controller's per-property and multi-channel key actions, built on its own helpers (`host`): `recipe()`, `requireNode(recipe, nodeId)`,
 * `commitNodeTracks(recipe, tracks, duration, nodeId)` (one undo step), `validatedKeyTime(time, label)`, `motionTime()`,
 * `nodePose(nodeId)` and `selectedNodeId()`.
 */
export function createPropertyKeyActions(host) {
  const tracksOf = recipe => recipe.motion?.tracks ?? [];

  function targetNodeId(normalized) {
    return normalized.kind === 'node' ? normalized.id : host.selectedNodeId();
  }

  return {
    /** Registers the lock guard of the timeline; see studio-key-lock.js. */
    setKeyLockGuard: guard => host.keyLockGate.setGuard(guard),
    /** Throws the lock sentence when the change from `beforeTracks` to `afterTracks` touches a locked row; for panels that write motion directly. */
    assertKeyTracksUnlocked: (beforeTracks, afterTracks) => host.keyLockGate.assertTracksUnlocked(beforeTracks, afterTracks),
    /** The node's animated properties with their keys ({ property, canEase, keys: [{ time, value, easing }] }), for the timeline rows. */
    nodePropertyKeys(nodeId = host.selectedNodeId()) {
      return propertyKeysOf(tracksOf(host.recipe()), nodeId);
    },
    /**
     * Mutes or unmutes the tracks `[{ kind, id, property }]` as one undo step; a muted track keeps its keys and the part holds its base value.
     * A locked row refuses it with the lock sentence, like any other edit of its track.
     */
    setTracksMuted(targets, muted) {
      const recipe = host.recipe();
      const isTarget = track => targets.some(target => target.kind === track.kind && (target.id ?? null) === (track.id ?? null) && target.property === track.property);
      const tracks = tracksOf(recipe).map(track => {
        if (!isTarget(track)) return track;
        const { muted: wasMuted, ...rest } = track;
        return muted ? { ...rest, muted: true } : rest;
      });
      host.commitNodeTracks(recipe, tracks, recipe.motion.duration, targets[0]?.id ?? null);
    },
    /** All animated tracks across all objects and scene channels, for the multi-object dope sheet. */
    allPropertyKeys() {
      return allAnimatedEntries(tracksOf(host.recipe()));
    },
    /** Puts a key on one property at the playhead from the pose shown there, or removes it when one is already there. Returns true when a key was added. */
    togglePropertyKeyframe(nodeId, property) {
      const recipe = host.recipe();
      host.requireNode(recipe, nodeId);
      if (!POSE_PROPERTIES.includes(property)) {
        throw new RangeError(`Property must be one of ${POSE_PROPERTIES.join(', ')}, got ${JSON.stringify(property)}.`);
      }
      const time = host.motionTime();
      if (propertyKeyAt(tracksOf(recipe), nodeId, property, time)) {
        host.commitNodeTracks(recipe, removePropertyKey(tracksOf(recipe), nodeId, property, time), recipe.motion.duration, nodeId);
        return false;
      }
      const tracks = upsertNodeKeyframeTrack(tracksOf(recipe), nodeId, property, time, host.nodePose(nodeId)[property]);
      host.commitNodeTracks({ ...recipe, motion: { loop: true, ...recipe.motion } }, tracks, Math.max(DEFAULT_DURATION_SECONDS, recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS, time), nodeId);
      return true;
    },
    /** Toggles a key at the playhead on any engine channel (`node.visible`, `light`, `camera`, `material`, `morph`, etc.). Returns true when added. */
    toggleChannelKeyframe(target, explicitValue) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      if (normalized.kind === 'node') {
        host.requireNode(recipe, normalized.id);
      }
      const time = host.motionTime();
      const tracks = tracksOf(recipe);
      if (channelKeyAt(tracks, normalized, time)) {
        host.commitNodeTracks(recipe, removeChannelKey(tracks, normalized, time), recipe.motion.duration, targetNodeId(normalized));
        return false;
      }
      const value = explicitValue === undefined ? readChannelValue(recipe, normalized, host) : explicitValue;
      const nextTracks = upsertChannelKeyframeTrack(tracks, normalized, time, value);
      const duration = Math.max(DEFAULT_DURATION_SECONDS, recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS, time);
      host.commitNodeTracks({ ...recipe, motion: { loop: true, ...recipe.motion } }, nextTracks, duration, targetNodeId(normalized));
      return true;
    },
    /** Changes the key of a property at `time` ({ time, value, easing }; a field left out stays) as one undo step. */
    updatePropertyKeyframe(nodeId, property, time, patch) {
      const recipe = host.recipe();
      host.requireNode(recipe, nodeId);
      const edit = { ...patch };
      if (edit.time !== undefined) {
        edit.time = host.validatedKeyTime(edit.time, 'patch.time');
      }
      const tracks = editPropertyKey(tracksOf(recipe), nodeId, property, host.validatedKeyTime(time, 'time'), edit);
      return host.commitNodeTracks(recipe, tracks, Math.max(recipe.motion.duration ?? 0, edit.time ?? 0), nodeId);
    },
    /** Changes a key on any channel track (`{ kind, id, property }`) as one undo step. */
    updateChannelKeyframe(target, time, patch) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      if (normalized.kind === 'node') {
        host.requireNode(recipe, normalized.id);
      }
      const edit = { ...patch };
      if (edit.time !== undefined) {
        edit.time = host.validatedKeyTime(edit.time, 'patch.time');
      }
      const tracks = editChannelKey(tracksOf(recipe), normalized, host.validatedKeyTime(time, 'time'), edit);
      return host.commitNodeTracks(recipe, tracks, Math.max(recipe.motion.duration ?? 0, edit.time ?? 0), targetNodeId(normalized));
    },
    /** Deletes the key of one property at `time` as one undo step; a track left empty is removed. */
    deletePropertyKeyframe(nodeId, property, time) {
      const recipe = host.recipe();
      host.requireNode(recipe, nodeId);
      const tracks = removePropertyKey(tracksOf(recipe), nodeId, property, host.validatedKeyTime(time, 'time'));
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration, nodeId);
    },
    /** Deletes a key on any channel track (`{ kind, id, property }`) as one undo step. */
    deleteChannelKeyframe(target, time) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      if (normalized.kind === 'node') {
        host.requireNode(recipe, normalized.id);
      }
      const tracks = removeChannelKey(tracksOf(recipe), normalized, host.validatedKeyTime(time, 'time'));
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration, targetNodeId(normalized));
    },
    /**
     * Retimes several keys as one undo step: `moves` is `[{ target, time, toTime }]` with the target as `{ kind, id, property }`.
     * Moves are applied in the order given, so the caller sends the keys that lead the drag first; a key already at a target time is replaced.
     */
    moveChannelKeyframes(moves) {
      if (!Array.isArray(moves) || moves.length === 0) {
        throw new RangeError('Pass at least one move such as [{ target: { kind: "node", id: "hero", property: "translation" }, time: 1, toTime: 1.5 }].');
      }
      const recipe = host.recipe();
      let tracks = tracksOf(recipe);
      let duration = recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS;
      for (const move of moves) {
        const normalized = normalizeChannelTarget(move.target);
        if (normalized.kind === 'node') {
          host.requireNode(recipe, normalized.id);
        }
        const toTime = host.validatedKeyTime(move.toTime, 'toTime');
        tracks = editChannelKey(tracks, normalized, host.validatedKeyTime(move.time, 'time'), { time: toTime });
        duration = Math.max(duration, toTime);
      }
      return host.commitNodeTracks(recipe, tracks, duration, targetNodeId(normalizeChannelTarget(moves[0].target)));
    },
    /** Deletes several keys as one undo step: `keys` is `[{ target, time }]`; a track left empty is removed. */
    deleteChannelKeyframes(keys) {
      if (!Array.isArray(keys) || keys.length === 0) {
        throw new RangeError('Pass at least one key such as [{ target: { kind: "node", id: "hero", property: "translation" }, time: 1 }].');
      }
      const recipe = host.recipe();
      let tracks = tracksOf(recipe);
      for (const key of keys) {
        const normalized = normalizeChannelTarget(key.target);
        if (normalized.kind === 'node') {
          host.requireNode(recipe, normalized.id);
        }
        tracks = removeChannelKey(tracks, normalized, host.validatedKeyTime(key.time, 'time'));
      }
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration, targetNodeId(normalizeChannelTarget(keys[0].target)));
    },
    /** Changes the interpolation mode (`LINEAR`, `STEP`, `SMOOTH`, `CUBICSPLINE`) of a track as one undo step. */
    setTrackInterpolationMode(target, interpolation) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      const tracks = setTrackInterpolation(tracksOf(recipe), normalized, interpolation);
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS, targetNodeId(normalized));
    },
    /** Appends an F-curve modifier to a track as one undo step. */
    addTrackFModifier(target, modifier) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      const tracks = addTrackModifier(tracksOf(recipe), normalized, modifier);
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS, targetNodeId(normalized));
    },
    /** Removes an F-curve modifier by index on a track as one undo step. */
    removeTrackFModifier(target, modifierIndex) {
      const recipe = host.recipe();
      const normalized = normalizeChannelTarget(target);
      const tracks = removeTrackModifier(tracksOf(recipe), normalized, modifierIndex);
      return host.commitNodeTracks(recipe, tracks, recipe.motion?.duration ?? DEFAULT_DURATION_SECONDS, targetNodeId(normalized));
    },
    /** Updates top-level motion duration and/or loop flag as one undo step when motion exists. */
    updateMotionSettings(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new TypeError('updateMotionSettings expects an object with duration and/or loop.');
      }
      const recipe = host.recipe();
      if (!recipe.motion) {
        throw new RangeError('Add a keyframe or motion layer before changing motion duration or loop.');
      }
      const duration = patch.duration === undefined ? recipe.motion.duration : validateMotionDuration(patch.duration);
      const loop = patch.loop === undefined ? (recipe.motion.loop ?? true) : patch.loop;
      if (typeof loop !== 'boolean') {
        throw new TypeError(`Motion loop must be true or false, got ${JSON.stringify(loop)}.`);
      }
      const nextRecipe = { ...recipe, motion: { ...recipe.motion, duration, loop } };
      return host.commitNodeTracks(nextRecipe, tracksOf(recipe), duration, host.selectedNodeId());
    },
  };
}
