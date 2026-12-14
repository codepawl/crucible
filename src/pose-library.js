// Pose functions on an armature of the recipe `armatures` list: apply a pose as the new rest, keep poses as named plain data
// (capture, blend, mirror) and copy a pose onto later keys of the motion tracks. Every function takes plain data and returns new
// data, never changing its input. Same input gives the same bytes.
//
// A pose is { [boneName]: { rotation?, translation?, scale? } }. A bone node of an armature rests with identity rotation and
// unit scale and sits at its head minus its parent's head (src/rig.js `armatureNodes`). `rotation` is a unit quaternion
// [x, y, z, w] in that frame, `translation` is added to the rest offset and `scale` multiplies. A bone left out is at rest.

import { mat4, quat, vec3 } from 'gl-matrix';
import { skinnedWorldPositions } from './skinning-pose.js';
import { skinPositionsDualQuaternion } from './skinning-dual-quaternion.js';
import { boneTails, MAX_BONES, oppositeSideName } from './armature-edit.js';

// Private copies of the motion limits (src/motion-validation.js MAX_KEYS_PER_TRACK, capabilities motionLimits.maxTracks);
// tests/pose-library.test.js checks they stay equal.
const MAX_KEYS_PER_TRACK = 256;
const MAX_TRACKS = 128;
const IDENTITY_QUATERNION = [0, 0, 0, 1];
const POSE_FIELDS = ['rotation', 'translation', 'scale'];
const NODE_PROPERTIES = new Set(POSE_FIELDS);
const PROPAGATE_MODES = ['nextKey', 'allKeys', 'toTime'];
const TIME_TOLERANCE = 1e-9;
const UNIT_TOLERANCE = 1e-9;

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function shown(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function readArmature(tool, armature) {
  const valid = armature && typeof armature === 'object' && Array.isArray(armature.bones) && armature.bones.length > 0 && armature.bones.length <= MAX_BONES;
  if (!valid) {
    throw fail(tool, `needs an armature with 1 to ${MAX_BONES} bones, such as { id: "rig", bones: [{ name: "root", parent: null, head: [0, 0, 0], tail: [0, 1, 0] }] }; got ${shown(armature)}.`);
  }
  return armature;
}

function readVector(tool, value, size, label, example) {
  if (!Array.isArray(value) || value.length !== size || value.some(component => !Number.isFinite(component))) {
    throw fail(tool, `${label} must be an array of ${size} finite numbers, such as ${example}; got ${shown(value)}.`);
  }
  return value.slice();
}

function readUnitQuaternion(tool, value, label) {
  const rotation = readVector(tool, value, 4, label, '[0, 0, 0.7071, 0.7071]');
  const length = Math.hypot(...rotation);
  if (length === 0) throw fail(tool, `${label} must be a nonzero quaternion [x, y, z, w], such as [0, 0, 0, 1]; got ${shown(value)}.`);
  return Math.abs(length - 1) <= UNIT_TOLERANCE ? rotation : rotation.map(component => component / length);
}

function readBoneNames(tool, armature, names, label) {
  if (!Array.isArray(names)) throw fail(tool, `${label} must be a list of bone names, such as ["arm.L"]; got ${shown(names)}.`);
  const known = new Set(armature.bones.map(bone => bone.name));
  for (const name of names) {
    if (!known.has(name)) {
      const list = armature.bones.slice(0, 8).map(bone => bone.name).join(', ');
      throw fail(tool, `${label} names ${shown(name)}, which is not a bone of armature ${shown(armature.id)}; pass one of: ${list}${armature.bones.length > 8 ? ', ...' : ''}.`);
    }
  }
  return names;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Reads a pose into { rotation, translation, scale } per bone name, filling the rest values and checking every name and number. */
function readPose(tool, armature, pose) {
  if (!isPlainObject(pose)) throw fail(tool, `pose must be an object of bone name to { rotation, translation, scale }, such as { "arm.L": { rotation: [0, 0, 0.7071, 0.7071] } }; got ${shown(pose)}.`);
  readBoneNames(tool, armature, Object.keys(pose), 'pose');
  const result = new Map();
  for (const [name, entry] of Object.entries(pose)) {
    if (!isPlainObject(entry)) throw fail(tool, `pose ${shown(name)} must be { rotation, translation, scale }; got ${shown(entry)}.`);
    for (const key of Object.keys(entry)) {
      if (!POSE_FIELDS.includes(key)) throw fail(tool, `pose ${shown(name)} has the field ${shown(key)}; pass only rotation, translation and scale.`);
    }
    result.set(name, {
      rotation: entry.rotation === undefined ? IDENTITY_QUATERNION.slice() : readUnitQuaternion(tool, entry.rotation, `pose ${shown(name)} rotation`),
      translation: entry.translation === undefined ? [0, 0, 0] : readVector(tool, entry.translation, 3, `pose ${shown(name)} translation`, '[0, 0.1, 0]'),
      scale: entry.scale === undefined ? [1, 1, 1] : readVector(tool, entry.scale, 3, `pose ${shown(name)} scale`, '[1, 1, 1]'),
    });
  }
  return result;
}

function restOffsets(armature) {
  const headByName = new Map(armature.bones.map(bone => [bone.name, bone.head]));
  return armature.bones.map(bone => {
    const parentHead = bone.parent === null || bone.parent === undefined ? [0, 0, 0] : headByName.get(bone.parent);
    if (!parentHead) throw fail('pose', `bone ${shown(bone.name)} has the parent ${shown(bone.parent)}, which is not a bone; pass an armature that normalizeArmatures accepts.`);
    return bone.head.map((component, axis) => component - parentHead[axis]);
  });
}

function composeMatrix(rotation, translation, scale) {
  return mat4.fromRotationTranslationScale(new Array(16), rotation, translation, scale);
}

function multiplyMatrices(a, b) {
  return mat4.multiply(new Array(16), a, b);
}

function transformPoint(matrix, point) {
  return vec3.transformMat4([0, 0, 0], point, matrix);
}

/** World matrices (armature space) of every bone, in bone order, for a read pose. */
function poseWorldMatrices(armature, poses) {
  const offsets = restOffsets(armature);
  const indexByName = new Map(armature.bones.map((bone, index) => [bone.name, index]));
  const worlds = [];
  armature.bones.forEach((bone, index) => {
    const posed = poses.get(bone.name);
    const local = composeMatrix(
      posed?.rotation ?? IDENTITY_QUATERNION,
      offsets[index].map((component, axis) => component + (posed?.translation[axis] ?? 0)),
      posed?.scale ?? [1, 1, 1],
    );
    const parentIndex = bone.parent === null || bone.parent === undefined ? -1 : indexByName.get(bone.parent);
    if (parentIndex >= index) throw fail('pose', `bone ${shown(bone.name)} comes before its parent ${shown(bone.parent)}; list parents first, as normalizeArmatures requires.`);
    worlds.push(parentIndex < 0 ? local : multiplyMatrices(worlds[parentIndex], local));
  });
  return worlds;
}

function inverseOfTranslation(head) {
  return composeMatrix(IDENTITY_QUATERNION, [-head[0], -head[1], -head[2]], [1, 1, 1]);
}

/**
 * The joint palette of a pose in armature space: one column-major 4 x 4 per bone in bone order, `pose world * inverse(rest
 * world)`. It is the matrix the engine skins with (src/skinning.js updateSkinPose with an identity mesh matrix), so
 * `skinnedWorldPositions(mesh, identity, palette)` shows the pose. An empty pose gives identity matrices.
 */
export function poseJointMatrices(armature, pose = {}) {
  const tool = 'poseJointMatrices';
  readArmature(tool, armature);
  const worlds = poseWorldMatrices(armature, readPose(tool, armature, pose));
  const palette = new Float64Array(armature.bones.length * 16);
  armature.bones.forEach((bone, index) => palette.set(multiplyMatrices(worlds[index], inverseOfTranslation(bone.head)), index * 16));
  return palette;
}

function readMesh(tool, mesh, index, boneCount) {
  const label = `meshes[${index}]`;
  if (!isPlainObject(mesh) || !mesh.positions || !mesh.skinIndices || !mesh.skinWeights) {
    throw fail(tool, `${label} needs positions (3 numbers per vertex), skinIndices and skinWeights (4 per vertex), such as { positions: [0, 0, 0], skinIndices: [0, 0, 0, 0], skinWeights: [1, 0, 0, 0] }; got ${shown(mesh && Object.keys(mesh))}.`);
  }
  const vertexCount = mesh.positions.length / 3;
  if (!Number.isInteger(vertexCount) || mesh.skinIndices.length !== vertexCount * 4 || mesh.skinWeights.length !== vertexCount * 4) {
    throw fail(tool, `${label} positions must hold 3 numbers and skinIndices and skinWeights 4 numbers per vertex; got ${mesh.positions.length}, ${mesh.skinIndices.length} and ${mesh.skinWeights.length} numbers.`);
  }
  for (let offset = 0; offset < mesh.positions.length; offset++) {
    if (!Number.isFinite(mesh.positions[offset])) throw fail(tool, `${label} positions[${offset}] must be a finite number; got ${shown(mesh.positions[offset])}.`);
  }
  for (let offset = 0; offset < mesh.skinIndices.length; offset++) {
    const joint = mesh.skinIndices[offset];
    const weight = mesh.skinWeights[offset];
    if (!Number.isInteger(joint) || joint < 0 || joint >= boneCount) throw fail(tool, `${label} skinIndices[${offset}] must be a bone index from 0 to ${boneCount - 1}; got ${shown(joint)}.`);
    if (!Number.isFinite(weight) || weight < 0) throw fail(tool, `${label} skinWeights[${offset}] must be a finite number of 0 or more; got ${shown(weight)}.`);
  }
  return mesh;
}

function skinMesh(mesh, identityMesh, palette, preserveVolume) {
  const geometry = { positions: mesh.positions, skinIndices: mesh.skinIndices, skinWeights: mesh.skinWeights };
  return preserveVolume ? skinPositionsDualQuaternion(geometry, palette).positions : skinnedWorldPositions(geometry, identityMesh, palette);
}

/**
 * Makes the pose the new rest. Returns `{ armature, meshes }`: every bone head and tail moved to where the pose puts it (the
 * tail is the rest tail offset carried through the bone's posed matrix, so scale stretches it), and each mesh in `meshes` with
 * its positions deformed by the pose. Skinning is the engine's own linear blend: each vertex takes the weight-normalized sum
 * of its joint matrices (`poseJointMatrices`, `pose world * inverse(rest world)`) from `skinnedWorldPositions` of
 * src/skinning-pose.js, which the renderer's palette follows. Meshes are in armature space, with `skinIndices` as bone
 * indices of this armature and their weights unchanged. The identity pose on the result gives the same vertices the old rest
 * showed with the pose. Positions come back as Float32Array, the precision the renderer skins in. `preserveVolume: true` (default
 * false) blends the joints as dual quaternions instead (src/skinning-dual-quaternion.js), so a twisted limb keeps its width; it
 * throws when a joint the meshes use carries scale or shear.
 */
export function applyPoseAsRest(armature, pose, { meshes = [], preserveVolume = false } = {}) {
  const tool = 'applyPoseAsRest';
  readArmature(tool, armature);
  if (typeof preserveVolume !== 'boolean') throw fail(tool, `preserveVolume must be true or false; got ${shown(preserveVolume)}.`);
  if (!Array.isArray(meshes)) throw fail(tool, `meshes must be a list of { positions, skinIndices, skinWeights }, or left out; got ${shown(meshes)}.`);
  meshes.forEach((mesh, index) => readMesh(tool, mesh, index, armature.bones.length));
  const worlds = poseWorldMatrices(armature, readPose(tool, armature, pose));
  const tails = boneTails(armature);
  const palette = poseJointMatrices(armature, pose);
  const bones = armature.bones.map((bone, index) => ({
    name: bone.name,
    parent: bone.parent ?? null,
    head: transformPoint(worlds[index], [0, 0, 0]),
    tail: transformPoint(worlds[index], tails[index].map((component, axis) => component - bone.head[axis])),
  }));
  const rest = Object.fromEntries(Object.entries(armature).filter(([key]) => key !== 'bones'));
  const identityMesh = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const deformed = meshes.map(mesh => ({
    ...mesh,
    positions: skinMesh(mesh, identityMesh, palette, preserveVolume),
  }));
  return { armature: { ...structuredClone(rest), bones }, meshes: deformed };
}

function recordEntry(source) {
  return { rotation: source.rotation.slice(), translation: source.translation.slice(), scale: source.scale.slice() };
}

function readRecord(tool, record) {
  if (!isPlainObject(record) || typeof record.name !== 'string' || !isPlainObject(record.bones)) {
    throw fail(tool, `record must be { name, bones } as capturePose returns, such as { name: "wave", bones: { "arm.L": { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] } } }; got ${shown(record)}.`);
  }
  const bones = new Map();
  for (const [name, entry] of Object.entries(record.bones)) {
    const label = `record ${shown(record.name)} bone ${shown(name)}`;
    if (!isPlainObject(entry)) throw fail(tool, `${label} must be { rotation, translation, scale }; got ${shown(entry)}.`);
    bones.set(name, {
      rotation: readUnitQuaternion(tool, entry.rotation, `${label} rotation`),
      translation: readVector(tool, entry.translation, 3, `${label} translation`, '[0, 0, 0]'),
      scale: readVector(tool, entry.scale, 3, `${label} scale`, '[1, 1, 1]'),
    });
  }
  return bones;
}

/**
 * A named pose record of the posed bones: `{ name, bones: { [bone]: { rotation, translation, scale } } }`, plain data to store
 * as JSON. `bones` limits it to the listed bones (default every bone of the armature); a listed bone the pose leaves out is
 * recorded at rest.
 */
export function capturePose(armature, pose, { name, bones } = {}) {
  const tool = 'capturePose';
  readArmature(tool, armature);
  if (typeof name !== 'string' || !name.trim() || name.length > 64) throw fail(tool, `name must be a name of 1 to 64 characters, such as "wave"; got ${shown(name)}.`);
  const poses = readPose(tool, armature, pose);
  const chosen = bones === undefined ? armature.bones.map(bone => bone.name) : readBoneNames(tool, armature, bones, 'bones');
  const captured = {};
  for (const bone of chosen) {
    captured[bone] = recordEntry(poses.get(bone) ?? { rotation: IDENTITY_QUATERNION, translation: [0, 0, 0], scale: [1, 1, 1] });
  }
  return { name, bones: captured };
}

function blendEntry(from, to, weight) {
  const rotation = quat.slerp([0, 0, 0, 1], from.rotation, to.rotation, weight);
  const mix = (a, b) => a.map((component, axis) => component + (b[axis] - component) * weight);
  return { rotation: Array.from(rotation), translation: mix(from.translation, to.translation), scale: mix(from.scale, to.scale) };
}

/**
 * Blends a record into a pose and returns the new pose. `weight` 0 keeps the pose, 1 gives the record (default 1), and between
 * the rotation takes the shortest quaternion slerp while translation and scale blend linearly. `bones` limits it to the listed
 * bones of the record (default every bone in it). Bones the record does not name keep their pose values.
 */
export function applyPoseRecord(pose, record, { weight = 1, bones } = {}) {
  const tool = 'applyPoseRecord';
  const entries = readRecord(tool, record);
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw fail(tool, `weight must be a number from 0 to 1, such as 0.5; got ${shown(weight)}.`);
  if (!isPlainObject(pose)) throw fail(tool, `pose must be an object of bone name to { rotation, translation, scale }; got ${shown(pose)}.`);
  const chosen = bones === undefined ? [...entries.keys()] : bones;
  if (!Array.isArray(chosen)) throw fail(tool, `bones must be a list of bone names in the record, such as ["arm.L"]; got ${shown(bones)}.`);
  for (const name of chosen) {
    if (!entries.has(name)) throw fail(tool, `bones names ${shown(name)}, which record ${shown(record.name)} does not hold; pass one of: ${[...entries.keys()].slice(0, 8).join(', ')}.`);
  }
  const result = structuredClone(pose);
  for (const name of chosen) {
    const target = entries.get(name);
    const current = {
      rotation: pose[name]?.rotation === undefined ? IDENTITY_QUATERNION.slice() : readUnitQuaternion(tool, pose[name].rotation, `pose ${shown(name)} rotation`),
      translation: pose[name]?.translation === undefined ? [0, 0, 0] : readVector(tool, pose[name].translation, 3, `pose ${shown(name)} translation`, '[0, 0, 0]'),
      scale: pose[name]?.scale === undefined ? [1, 1, 1] : readVector(tool, pose[name].scale, 3, `pose ${shown(name)} scale`, '[1, 1, 1]'),
    };
    if (weight === 0) continue;
    result[name] = weight === 1 ? recordEntry(target) : blendEntry(current, target, weight);
  }
  return result;
}

/**
 * Mirrors a record across the x plane and swaps the side markers of its bone names (the rules of `renameBoneSides`: `.L`/`.R`,
 * `_l`/`_r`, `Left`/`Right`). A rotation about z by +30 degrees on `arm.L` becomes a rotation about z by -30 degrees on
 * `arm.R`. The quaternion [x, y, z, w] becomes [x, -y, -z, w], translation x flips and scale stays. Bones without a side
 * marker keep their name and are mirrored in place.
 */
export function flipPoseRecord(record) {
  const tool = 'flipPoseRecord';
  const entries = readRecord(tool, record);
  const flipped = {};
  for (const [name, entry] of entries) {
    const mirroredName = oppositeSideName(name) ?? name;
    flipped[mirroredName] = {
      rotation: [entry.rotation[0], -entry.rotation[1] + 0, -entry.rotation[2] + 0, entry.rotation[3]],
      translation: [-entry.translation[0] + 0, entry.translation[1], entry.translation[2]],
      scale: entry.scale.slice(),
    };
  }
  return { name: record.name, bones: flipped };
}

function readTracks(tool, keys) {
  if (!Array.isArray(keys) || keys.length > MAX_TRACKS) throw fail(tool, `keys must be the list of motion tracks, at most ${MAX_TRACKS}, such as [{ kind: "node", id: "arm.L", property: "rotation", keyframes: [{ time: 0, value: [0, 0, 0, 1] }] }]; got ${Array.isArray(keys) ? `${keys.length} tracks` : shown(keys)}.`);
  keys.forEach((track, index) => {
    if (!isPlainObject(track) || !Array.isArray(track.keyframes) || track.keyframes.length > MAX_KEYS_PER_TRACK) {
      throw fail(tool, `keys[${index}] must be a track with 1 to ${MAX_KEYS_PER_TRACK} keyframes of { time, value }; got ${shown(track)}.`);
    }
  });
  return keys;
}

function readFromTime(tool, value, label) {
  if (!Number.isFinite(value) || value < 0) throw fail(tool, `${label} must be a time in seconds of 0 or more, such as 1.5; got ${shown(value)}.`);
  return value;
}

function valueAtTime(track, time) {
  const sorted = track.keyframes.slice().sort((a, b) => a.time - b.time);
  const next = sorted.findIndex(key => key.time >= time - TIME_TOLERANCE);
  if (next === -1) return sorted[sorted.length - 1].value.slice();
  if (next === 0 || Math.abs(sorted[next].time - time) <= TIME_TOLERANCE) return sorted[next].value.slice();
  const before = sorted[next - 1];
  const after = sorted[next];
  if (track.interpolation === 'STEP') return before.value.slice();
  const fraction = (time - before.time) / (after.time - before.time);
  if (track.property === 'rotation') return Array.from(quat.slerp([0, 0, 0, 1], before.value, after.value, fraction));
  return before.value.map((component, axis) => component + (after.value[axis] - component) * fraction);
}

/**
 * Copies the value a bone has at `fromTime` onto later keys of the same tracks, and returns new tracks. `bone` (one node ID) or
 * `bones` (a list) name the bones, the way a track's `id` does (a bone's node ID is its armature prefix plus its name). Only the
 * translation, rotation and scale tracks of those nodes change, and each key keeps its time, interpolation, tangents and easing.
 * The value at `fromTime` is a key's own value, or a linear (rotation: slerp, `STEP`: held) blend of its neighbours; a SMOOTH
 * or CUBICSPLINE track is read linearly between keys. `mode`: 'nextKey' changes the first key after `fromTime` of each track,
 * 'allKeys' every key after it, 'toTime' every key after it up to and including `toTime`. A track without a later key is
 * unchanged.
 */
export function propagatePose(keys, { bone, bones, fromTime, mode = 'nextKey', toTime } = {}) {
  const tool = 'propagatePose';
  const tracks = readTracks(tool, keys);
  if ((bone === undefined) === (bones === undefined)) throw fail(tool, `pass exactly one of bone (a node ID such as "arm.L") or bones (a list of node IDs); got bone ${shown(bone)} and bones ${shown(bones)}.`);
  const targets = bone === undefined ? bones : [bone];
  if (!Array.isArray(targets) || targets.length === 0 || targets.some(target => typeof target !== 'string')) throw fail(tool, `bones must be a non-empty list of node IDs, such as ["arm.L", "hand.L"]; got ${shown(bones)}.`);
  readFromTime(tool, fromTime, 'fromTime');
  if (!PROPAGATE_MODES.includes(mode)) throw fail(tool, `mode must be one of ${PROPAGATE_MODES.join(', ')}; got ${shown(mode)}.`);
  if (mode === 'toTime') {
    readFromTime(tool, toTime, 'toTime');
    if (toTime < fromTime) throw fail(tool, `toTime must be at or after fromTime ${fromTime}; got ${shown(toTime)}.`);
  } else if (toTime !== undefined) {
    throw fail(tool, `toTime only applies to mode "toTime"; got mode ${shown(mode)} with toTime ${shown(toTime)}. Leave toTime out or pass mode "toTime".`);
  }
  const chosen = new Set(targets);
  const isChannel = track => (track.kind === undefined || track.kind === 'node') && chosen.has(track.id) && NODE_PROPERTIES.has(track.property);
  for (const target of chosen) {
    if (!tracks.some(track => isChannel(track) && track.id === target)) {
      const available = [...new Set(tracks.filter(track => (track.kind === undefined || track.kind === 'node') && NODE_PROPERTIES.has(track.property)).map(track => track.id))].slice(0, 8);
      throw fail(tool, `${shown(target)} has no translation, rotation or scale track in keys; pass one of: ${available.join(', ') || 'none (keys has no node tracks)'}.`);
    }
  }
  return tracks.map(track => {
    const copy = structuredClone(track);
    if (!isChannel(track) || track.keyframes.length === 0) return copy;
    const value = valueAtTime(track, fromTime);
    const later = copy.keyframes
      .map((keyframe, index) => ({ keyframe, index }))
      .filter(({ keyframe }) => keyframe.time > fromTime + TIME_TOLERANCE)
      .sort((a, b) => a.keyframe.time - b.keyframe.time);
    const changed = mode === 'nextKey' ? later.slice(0, 1) : mode === 'allKeys' ? later : later.filter(({ keyframe }) => keyframe.time <= toTime + TIME_TOLERANCE);
    for (const { keyframe } of changed) {
      keyframe.value = value.slice();
      // A copied pose is a hold: an old slope on the key would bend the curve away from it.
      if (keyframe.inTangent) keyframe.inTangent = keyframe.inTangent.map(() => 0);
      if (keyframe.outTangent) keyframe.outTangent = keyframe.outTangent.map(() => 0);
    }
    return copy;
  });
}
