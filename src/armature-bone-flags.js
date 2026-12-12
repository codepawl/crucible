import { computeSkinWeights } from './rig.js';

// Per-bone flags and bone collections for an armature of the recipe `armatures` list: { id, bones: [{ name, parent, head, tail?,
// roll?, connected?, inheritRotation?, inheritScale?, deform? }], boneCollections? }. Each edit takes an armature and returns a
// new one, never changing its input; same input gives the same bytes. A flag at its default is not written, so an armature
// that uses no flag is byte-identical to one without this module. `normalizeArmatures` does not accept these keys yet and no
// recipe field or tool reaches them: they are library data for code that evaluates or exports an armature itself.
//
// Matrices are 16 numbers, column-major, in the armature's own space. A pose is { boneName: { translation, rotation, scale } }
// with every field optional: `rotation` is a unit quaternion [x, y, z, w], and all three act in the bone's own rest frame.

export const MAX_BONES = 128;
export const MAX_BONE_COLLECTIONS = 32;
const MAX_NAME_LENGTH = 64;
const ZERO_LENGTH = 1e-9;

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function readArmature(tool, armature) {
  if (!armature || typeof armature !== 'object' || !Array.isArray(armature.bones) || armature.bones.length === 0 || armature.bones.length > MAX_BONES) {
    throw fail(tool, `needs an armature with 1 to ${MAX_BONES} bones, such as { id: "rig", bones: [{ name: "root", parent: null, head: [0, 0, 0], tail: [0, 1, 0] }] }; got ${JSON.stringify(armature)?.slice(0, 60)}.`);
  }
  return armature;
}

function readBone(tool, armature, name) {
  const index = armature.bones.findIndex(bone => bone.name === name);
  if (index < 0) {
    const known = armature.bones.slice(0, 8).map(bone => bone.name).join(', ');
    throw fail(tool, `bone ${JSON.stringify(name)} is not a bone of armature ${JSON.stringify(armature.id)}; pass one of: ${known}${armature.bones.length > 8 ? ', ...' : ''}.`);
  }
  return index;
}

function readBoneList(tool, armature, names) {
  if (!Array.isArray(names) || names.length === 0) throw fail(tool, `bones must be a list of bone names, such as ["arm.L"]; got ${JSON.stringify(names)}.`);
  names.forEach(name => readBone(tool, armature, name));
  return [...new Set(names)];
}

function readFinite(tool, value, label, hint) {
  if (!Number.isFinite(value)) throw fail(tool, `${label} must be a finite number${hint}; got ${JSON.stringify(value)}.`);
  return value;
}

function readVector(tool, value, label) {
  if (!Array.isArray(value) || value.length !== 3 || value.some(component => !Number.isFinite(component))) {
    throw fail(tool, `${label} must be an array of 3 finite numbers, such as [0, 1, 0]; got ${JSON.stringify(value)}.`);
  }
  return value;
}

function withBones(armature, bones) {
  return { ...armature, bones };
}

function replaceBone(armature, index, change) {
  return withBones(armature, armature.bones.map((bone, position) => (position === index ? change({ ...bone }) : bone)));
}

/** Where each bone ends, in bone order: its tail, the mean of its children's heads, or its parent's direction continued half as far. */
function boneTails(armature) {
  const children = new Map();
  for (const bone of armature.bones) {
    if (bone.parent !== null && bone.parent !== undefined) children.set(bone.parent, [...(children.get(bone.parent) ?? []), bone]);
  }
  const headByName = new Map(armature.bones.map(bone => [bone.name, bone.head]));
  return armature.bones.map(bone => {
    if (bone.tail) return bone.tail;
    const kids = children.get(bone.name);
    if (kids) return [0, 1, 2].map(axis => kids.reduce((total, kid) => total + kid.head[axis], 0) / kids.length);
    if (bone.parent !== null && bone.parent !== undefined) return bone.head.map((component, axis) => component + (component - headByName.get(bone.parent)[axis]) * 0.5);
    return [bone.head[0], bone.head[1] + 0.1, bone.head[2]];
  });
}

function withExplicitTails(armature) {
  const tails = boneTails(armature);
  return withBones(armature, armature.bones.map((bone, index) => ({ ...bone, tail: bone.tail ?? tails[index] })));
}

function subtract(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function scaled(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

function normalized(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return scaled(vector, 1 / length);
}

/** The x and z axes of a bone with no roll, given its unit direction (the y axis): the shortest turn from +y onto it. */
function zeroRollAxes(direction) {
  const cosine = direction[1];
  if (cosine < -1 + 1e-12) return { xAxis: [1, 0, 0], zAxis: [0, 0, -1] };
  const vx = direction[2];
  const vz = 0 - direction[0];
  const factor = 1 / (1 + cosine);
  // Rodrigues' formula for the turn from +y onto `direction`, with axis (vx, 0, vz).
  const xAxis = [1 - vz * vz * factor, vz, vx * vz * factor];
  const zAxis = [vx * vz * factor, 0 - vx, 1 - vx * vx * factor];
  return { xAxis, zAxis };
}

function boneFrame(armature, index, tails) {
  const bone = armature.bones[index];
  const direction = subtract(tails[index], bone.head);
  if (Math.hypot(...direction) < ZERO_LENGTH) {
    throw fail('boneRestMatrices', `bone ${JSON.stringify(bone.name)} has its head and tail at the same point, so it has no direction to roll about; move its tail.`);
  }
  const yAxis = normalized(direction);
  const { xAxis: flatX, zAxis: flatZ } = zeroRollAxes(yAxis);
  const roll = bone.roll ?? 0;
  const cosine = Math.cos(roll);
  const sine = Math.sin(roll);
  const xAxis = [0, 1, 2].map(axis => cosine * flatX[axis] - sine * flatZ[axis]);
  const zAxis = [0, 1, 2].map(axis => sine * flatX[axis] + cosine * flatZ[axis]);
  return { xAxis, yAxis, zAxis, head: bone.head };
}

function matrixFrom(xAxis, yAxis, zAxis, translation) {
  return [...xAxis, 0, ...yAxis, 0, ...zAxis, 0, ...translation, 1];
}

/** The rest matrix of each bone, in bone order: origin at the head, y axis along head to tail, x and z turned by `roll` about y. */
export function boneRestMatrices(armature) {
  readArmature('boneRestMatrices', armature);
  const tails = boneTails(armature);
  return armature.bones.map((_, index) => {
    const { xAxis, yAxis, zAxis, head } = boneFrame(armature, index, tails);
    return matrixFrom(xAxis, yAxis, zAxis, head);
  });
}

/** Sets the roll of `bone` in radians about its own y axis (0 removes it). Heads and tails do not move, so no other bone's rest position changes. */
export function setBoneRoll(armature, bone, radians) {
  const tool = 'setBoneRoll';
  readArmature(tool, armature);
  const index = readBone(tool, armature, bone);
  readFinite(tool, radians, 'radians', ', such as Math.PI / 2');
  return replaceBone(armature, index, copy => {
    if (radians === 0) delete copy.roll;
    else copy.roll = radians;
    return copy;
  });
}

/** Sets the roll of `bone` so its z axis points as near `worldVector` as it can while staying square to the bone. */
export function alignBoneRoll(armature, bone, worldVector) {
  const tool = 'alignBoneRoll';
  readArmature(tool, armature);
  const index = readBone(tool, armature, bone);
  readVector(tool, worldVector, 'worldVector');
  const tails = boneTails(armature);
  const flat = boneFrame(setBoneRoll(armature, bone, 0), index, tails);
  const across = subtract(worldVector, scaled(flat.yAxis, dot(worldVector, flat.yAxis)));
  if (Math.hypot(...across) < 1e-9) {
    throw fail(tool, `worldVector ${JSON.stringify(worldVector)} is zero or runs along bone ${JSON.stringify(bone)}, so it picks no roll; pass a vector with a part across the bone.`);
  }
  const direction = normalized(across);
  return setBoneRoll(armature, bone, Math.atan2(dot(direction, flat.xAxis), dot(direction, flat.zAxis)));
}

/**
 * `connected: true` moves the head of `bone` onto the tail of its parent and pins it there: a pose translation on a connected
 * bone is ignored by `boneWorldMatrices`. Every bone keeps an explicit tail in the result, and children keep their world rest
 * positions because their heads are absolute. `false` unpins and moves nothing.
 */
export function setBoneConnected(armature, bone, connected) {
  const tool = 'setBoneConnected';
  readArmature(tool, armature);
  const index = readBone(tool, armature, bone);
  if (typeof connected !== 'boolean') throw fail(tool, `connected must be true or false; got ${JSON.stringify(connected)}.`);
  const target = armature.bones[index];
  if (connected && (target.parent === null || target.parent === undefined)) {
    throw fail(tool, `bone ${JSON.stringify(bone)} has no parent to connect to; connect a bone that has one.`);
  }
  const explicit = withExplicitTails(armature);
  const parentTail = connected ? explicit.bones.find(candidate => candidate.name === target.parent).tail : null;
  return replaceBone(explicit, index, copy => {
    if (connected) {
      copy.head = parentTail.slice();
      copy.connected = true;
    } else {
      delete copy.connected;
    }
    return copy;
  });
}

/** Names of connected bones whose head is no longer at their parent's tail, so a later edit can find and repair them. */
export function connectedBoneProblems(armature) {
  readArmature('connectedBoneProblems', armature);
  const tails = boneTails(armature);
  const indexByName = new Map(armature.bones.map((bone, index) => [bone.name, index]));
  return armature.bones.filter(bone => {
    if (!bone.connected || bone.parent === null || bone.parent === undefined) return false;
    const parentTail = tails[indexByName.get(bone.parent)];
    return bone.head.some((component, axis) => component !== parentTail[axis]);
  }).map(bone => bone.name);
}

/** `rotation` (true or false) and `scale` ('full' or 'none') say what `bone` takes from its parent's pose. Both default to taking everything. */
export function setBoneInherit(armature, bone, { rotation, scale } = {}) {
  const tool = 'setBoneInherit';
  readArmature(tool, armature);
  const index = readBone(tool, armature, bone);
  if (rotation !== undefined && typeof rotation !== 'boolean') throw fail(tool, `rotation must be true or false; got ${JSON.stringify(rotation)}.`);
  if (scale !== undefined && scale !== 'full' && scale !== 'none') throw fail(tool, `scale must be "full" or "none"; got ${JSON.stringify(scale)}.`);
  return replaceBone(armature, index, copy => {
    if (rotation === false) copy.inheritRotation = false;
    else if (rotation === true) delete copy.inheritRotation;
    if (scale === 'none') copy.inheritScale = 'none';
    else if (scale === 'full') delete copy.inheritScale;
    return copy;
  });
}

/** `deform: false` marks a bone that only helps posing: binding gives it no weight, and `nonDeformingBones` lists it for an exporter. */
export function setBoneDeform(armature, bone, deform) {
  const tool = 'setBoneDeform';
  readArmature(tool, armature);
  const index = readBone(tool, armature, bone);
  if (typeof deform !== 'boolean') throw fail(tool, `deform must be true or false; got ${JSON.stringify(deform)}.`);
  return replaceBone(armature, index, copy => {
    if (deform) delete copy.deform;
    else copy.deform = false;
    return copy;
  });
}

/** Names of the bones marked `deform: false`, in bone order. */
export function nonDeformingBones(armature) {
  readArmature('nonDeformingBones', armature);
  return armature.bones.filter(bone => bone.deform === false).map(bone => bone.name);
}

function quaternionLinear(rotation, tool, name) {
  if (!Array.isArray(rotation) || rotation.length !== 4 || rotation.some(component => !Number.isFinite(component))) {
    throw fail(tool, `pose rotation of ${JSON.stringify(name)} must be a quaternion [x, y, z, w]; got ${JSON.stringify(rotation)}.`);
  }
  const length = Math.hypot(...rotation);
  if (length < ZERO_LENGTH) throw fail(tool, `pose rotation of ${JSON.stringify(name)} must not be all zeros; pass [0, 0, 0, 1] for no turn.`);
  const [x, y, z, w] = rotation.map(component => component / length);
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
}

function localPoseMatrix(entry, bone, tool) {
  const columns = quaternionLinear(entry.rotation ?? [0, 0, 0, 1], tool, bone.name);
  const scale = entry.scale === undefined ? [1, 1, 1] : readVector(tool, entry.scale, `pose scale of ${JSON.stringify(bone.name)}`);
  const translation = bone.connected ? [0, 0, 0] : readVector(tool, entry.translation ?? [0, 0, 0], `pose translation of ${JSON.stringify(bone.name)}`);
  return matrixFrom(scaled(columns[0], scale[0]), scaled(columns[1], scale[1]), scaled(columns[2], scale[2]), translation);
}

function multiply(left, right) {
  const result = new Array(16).fill(0);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      for (let inner = 0; inner < 4; inner++) result[column * 4 + row] += left[inner * 4 + row] * right[column * 4 + inner];
    }
  }
  return result;
}

function invertRigid(matrix) {
  const result = new Array(16).fill(0);
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) result[column * 4 + row] = matrix[row * 4 + column];
  }
  for (let row = 0; row < 3; row++) {
    result[12 + row] = -(result[row] * matrix[12] + result[4 + row] * matrix[13] + result[8 + row] * matrix[14]);
  }
  result[15] = 1;
  return result;
}

function transformPoint(matrix, point) {
  return [0, 1, 2].map(row => matrix[row] * point[0] + matrix[4 + row] * point[1] + matrix[8 + row] * point[2] + matrix[12 + row]);
}

// What a bone takes from its parent: the parent's pose change `change` (parent world times inverse parent rest) with the turn
// and scale of its axes removed as the flags ask. The head always follows the parent, so only the axes are filtered.
function inheritedAxes(change, bone) {
  const lengths = [0, 1, 2].map(column => Math.hypot(change[column * 4], change[column * 4 + 1], change[column * 4 + 2]));
  const keepRotation = bone.inheritRotation !== false;
  const keepScale = bone.inheritScale !== 'none';
  return [0, 1, 2].map(column => {
    const unit = [0, 1, 2].map(row => change[column * 4 + row] / lengths[column]);
    const axis = keepRotation ? unit : [column === 0 ? 1 : 0, column === 1 ? 1 : 0, column === 2 ? 1 : 0];
    return keepScale ? scaled(axis, lengths[column]) : axis;
  });
}

function inheritedBase(rest, parentWorld, parentRest, bone) {
  if (!parentWorld) return rest;
  const change = multiply(parentWorld, invertRigid(parentRest));
  const axes = inheritedAxes(change, bone);
  const restLinear = [0, 1, 2].map(column => rest.slice(column * 4, column * 4 + 3));
  const linear = restLinear.map(restColumn => [0, 1, 2].map(row => axes[0][row] * restColumn[0] + axes[1][row] * restColumn[1] + axes[2][row] * restColumn[2]));
  return matrixFrom(linear[0], linear[1], linear[2], transformPoint(change, rest.slice(12, 15)));
}

/**
 * The world matrix of each bone, in bone order, for a pose. A bone's pose acts in its own rest frame, so an empty pose gives
 * `boneRestMatrices`. `inheritRotation: false` makes a bone ignore the turn of its parent's pose, `inheritScale: 'none'` its
 * scale; its head still rides the parent. A connected bone ignores a pose translation, since its head is its parent's tail.
 * Parents must come before children, as `normalizeArmatures` orders them. The scale of a parent is read as the length of the
 * axes of its pose change, which is exact when the scale lies along the axes the parent turned with.
 */
export function boneWorldMatrices(armature, pose = {}) {
  const tool = 'boneWorldMatrices';
  readArmature(tool, armature);
  if (!pose || typeof pose !== 'object' || Array.isArray(pose)) throw fail(tool, `pose must be an object of bone name to { translation, rotation, scale }; got ${JSON.stringify(pose)?.slice(0, 60)}.`);
  Object.keys(pose).forEach(name => readBone(tool, armature, name));
  const rests = boneRestMatrices(armature);
  const indexByName = new Map(armature.bones.map((bone, index) => [bone.name, index]));
  const worlds = [];
  armature.bones.forEach((bone, index) => {
    const parentIndex = bone.parent === null || bone.parent === undefined ? -1 : indexByName.get(bone.parent);
    if (parentIndex >= index) throw fail(tool, `bone ${JSON.stringify(bone.name)} comes before its parent ${JSON.stringify(bone.parent)}; list parents first.`);
    const base = parentIndex < 0 ? rests[index] : inheritedBase(rests[index], worlds[parentIndex], rests[parentIndex], bone);
    worlds.push(multiply(base, localPoseMatrix(pose[bone.name] ?? {}, bone, tool)));
  });
  return worlds;
}

/**
 * `computeSkinWeights` for the bones that deform: `options` are its options, with `segments` listing every bone in bone order
 * and `paintedWeights` optionally the same. A bone marked `deform: false` gets no weight, and the result's `indices` and
 * `boneTotals` still count every bone, so they match the skin built from the whole armature.
 */
export function computeDeformSkinWeights(armature, options) {
  const tool = 'computeDeformSkinWeights';
  readArmature(tool, armature);
  const segments = options?.segments;
  if (!Array.isArray(segments) || segments.length !== armature.bones.length) {
    throw fail(tool, `options.segments must list one { head, tail } per bone (${armature.bones.length}); got ${Array.isArray(segments) ? segments.length : JSON.stringify(segments)}.`);
  }
  const deforming = armature.bones.map((bone, index) => (bone.deform === false ? -1 : index)).filter(index => index >= 0);
  if (deforming.length === 0) throw fail(tool, 'every bone is marked deform: false, so nothing can carry weight; set deform back to true on at least one bone.');
  const painted = options.paintedWeights ?? [];
  const result = computeSkinWeights({
    ...options,
    segments: deforming.map(index => segments[index]),
    paintedWeights: deforming.map(index => painted[index]),
  });
  const indices = Uint16Array.from(result.indices, (slot, position) => (result.weights[position] > 0 ? deforming[slot] : 0));
  const boneTotals = new Float64Array(armature.bones.length);
  deforming.forEach((index, slot) => { boneTotals[index] = result.boneTotals[slot]; });
  return { indices, weights: result.weights, unweighted: result.unweighted, boneTotals };
}

/**
 * Removes the weight of non-deforming bones from skinned render geometry (four joints per vertex, joint = bone index) and scales
 * the rest to sum to 1. Returns { geometry, summary: { changedVertices, unweightedVertices } }; a vertex left with no weight keeps zeros.
 */
export function dropNonDeformingInfluences(armature, geometry) {
  const tool = 'dropNonDeformingInfluences';
  readArmature(tool, armature);
  const vertexCount = (geometry?.positions?.length ?? 0) / 3;
  if (!Number.isInteger(vertexCount) || vertexCount === 0 || geometry.skinIndices?.length !== vertexCount * 4 || geometry.skinWeights?.length !== vertexCount * 4) {
    throw fail(tool, 'geometry needs positions with skinIndices and skinWeights of four values per vertex. Bind or import the mesh to a skeleton first.');
  }
  const silent = new Set(armature.bones.map((bone, index) => (bone.deform === false ? index : -1)).filter(index => index >= 0));
  const skinIndices = Uint16Array.from(geometry.skinIndices);
  const skinWeights = Float32Array.from(geometry.skinWeights);
  let changedVertices = 0;
  let unweightedVertices = 0;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const slots = [0, 1, 2, 3].map(slot => vertex * 4 + slot);
    if (!slots.some(slot => skinWeights[slot] > 0 && silent.has(skinIndices[slot]))) continue;
    changedVertices++;
    slots.forEach(slot => { if (silent.has(skinIndices[slot])) skinWeights[slot] = 0; });
    const total = slots.reduce((sum, slot) => sum + skinWeights[slot], 0);
    if (total > 0) slots.forEach(slot => { skinWeights[slot] /= total; });
    else unweightedVertices++;
  }
  return { geometry: { ...geometry, skinIndices, skinWeights }, summary: { changedVertices, unweightedVertices } };
}

function readCollectionName(tool, value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_NAME_LENGTH) {
    throw fail(tool, `name must be text of 1 to ${MAX_NAME_LENGTH} characters, such as "Fingers"; got ${JSON.stringify(value)?.slice(0, 60)}.`);
  }
  return value;
}

function collectionsOf(armature) {
  return armature.boneCollections ?? [];
}

function findCollection(tool, armature, name) {
  const index = collectionsOf(armature).findIndex(collection => collection.name === name);
  if (index < 0) {
    const known = collectionsOf(armature).map(collection => collection.name).join(', ') || 'none yet';
    throw fail(tool, `collection ${JSON.stringify(name)} does not exist; pass one of: ${known}.`);
  }
  return index;
}

function withCollections(armature, collections) {
  const { boneCollections: _dropped, ...rest } = armature;
  return collections.length === 0 ? rest : { ...rest, boneCollections: collections };
}

function editCollection(armature, index, change) {
  return withCollections(armature, collectionsOf(armature).map((collection, position) => (position === index ? change(collection) : collection)));
}

/** Adds an empty collection (at most 32 per armature, unique names). Pass `visible: false` to start it hidden. */
export function addBoneCollection(armature, name, { visible = true } = {}) {
  const tool = 'addBoneCollection';
  readArmature(tool, armature);
  readCollectionName(tool, name);
  if (typeof visible !== 'boolean') throw fail(tool, `visible must be true or false; got ${JSON.stringify(visible)}.`);
  const collections = collectionsOf(armature);
  if (collections.some(collection => collection.name === name)) throw fail(tool, `collection ${JSON.stringify(name)} already exists; pass a name no collection uses.`);
  if (collections.length >= MAX_BONE_COLLECTIONS) throw fail(tool, `an armature holds at most ${MAX_BONE_COLLECTIONS} collections; remove one first.`);
  return withCollections(armature, [...collections, { name, visible, bones: [] }]);
}

/** Removes a collection. Its bones stay in the armature and in any other collection. */
export function removeBoneCollection(armature, name) {
  const tool = 'removeBoneCollection';
  readArmature(tool, armature);
  const index = findCollection(tool, armature, name);
  return withCollections(armature, collectionsOf(armature).filter((_, position) => position !== index));
}

/** Shows or hides a collection. */
export function setBoneCollectionVisible(armature, name, visible) {
  const tool = 'setBoneCollectionVisible';
  readArmature(tool, armature);
  const index = findCollection(tool, armature, name);
  if (typeof visible !== 'boolean') throw fail(tool, `visible must be true or false; got ${JSON.stringify(visible)}.`);
  return editCollection(armature, index, collection => ({ ...collection, visible }));
}

/** Puts `bones` (names) into a collection. A bone may be in several; bones are kept in armature order. */
export function assignBonesToCollection(armature, name, bones) {
  const tool = 'assignBonesToCollection';
  readArmature(tool, armature);
  const index = findCollection(tool, armature, name);
  const added = readBoneList(tool, armature, bones);
  return editCollection(armature, index, collection => {
    const members = new Set([...collection.bones, ...added]);
    return { ...collection, bones: armature.bones.map(bone => bone.name).filter(boneName => members.has(boneName)) };
  });
}

/** Takes `bones` (names) out of a collection; a bone that was not in it is skipped. */
export function unassignBonesFromCollection(armature, name, bones) {
  const tool = 'unassignBonesFromCollection';
  readArmature(tool, armature);
  const index = findCollection(tool, armature, name);
  const removed = new Set(readBoneList(tool, armature, bones));
  return editCollection(armature, index, collection => ({ ...collection, bones: collection.bones.filter(boneName => !removed.has(boneName)) }));
}

/** Names of the bones to show, in bone order: a bone in no collection, or in at least one visible collection. */
export function visibleBones(armature) {
  readArmature('visibleBones', armature);
  const collections = collectionsOf(armature);
  const shown = new Set(collections.filter(collection => collection.visible !== false).flatMap(collection => collection.bones));
  const listed = new Set(collections.flatMap(collection => collection.bones));
  return armature.bones.filter(bone => !listed.has(bone.name) || shown.has(bone.name)).map(bone => bone.name);
}
