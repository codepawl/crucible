// Edit operations on an armature of the recipe `armatures` list: { id, bones: [{ name, parent, head, tail? }], ... }. Each
// function takes an armature and returns a new one, never changing its input. Same input gives the same bytes, and every result
// passes `normalizeArmatures` (parents first, unique names, at most MAX_BONES bones). A bone stores head, tail and parent only,
// so there is no roll to carry. Bones with a missing `tail` get an explicit one in a result, so adding a child never moves
// the end of a bone that used to take its end from its children.

// Private copies of MAX_BONES and boneTails from rig.js. Importing rig.js would pull gl-matrix, animation and skinning into the
// lazy mesh chunk, and moving them to a shared leaf module grows the core bundle. tests/armature-edit.test.js checks both
// copies stay equal to rig.js.
export const MAX_BONES = 128;

/** Where each bone ends, in bone order: its tail, the mean of its children's heads, or its parent's direction continued half as far. */
export function boneTails(armature) {
  const children = new Map();
  for (const bone of armature.bones) {
    if (bone.parent !== null) children.set(bone.parent, [...(children.get(bone.parent) ?? []), bone]);
  }
  const headByName = new Map(armature.bones.map(bone => [bone.name, bone.head]));
  return armature.bones.map(bone => {
    if (bone.tail) return bone.tail;
    const kids = children.get(bone.name);
    if (kids) return [0, 1, 2].map(axis => kids.reduce((total, kid) => total + kid.head[axis], 0) / kids.length);
    if (bone.parent !== null) return bone.head.map((component, axis) => component + (component - headByName.get(bone.parent)[axis]) * 0.5);
    return [bone.head[0], bone.head[1] + 0.1, bone.head[2]];
  });
}

const MAX_CUTS = 64;
const MAX_NAME_LENGTH = 64;
const AXES = { x: 0, y: 1, z: 2 };
const PLANE_TOLERANCE = 1e-6;
const SUFFIX_PAIRS = [['.L', '.R'], ['.l', '.r'], ['_L', '_R'], ['_l', '_r'], ['_left', '_right'], ['.left', '.right'], ['-left', '-right']];

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function readArmature(tool, armature) {
  if (!armature || typeof armature !== 'object' || !Array.isArray(armature.bones) || armature.bones.length === 0) {
    throw fail(tool, `needs an armature with a bones list, such as { id: "rig", bones: [{ name: "root", parent: null, head: [0, 0, 0], tail: [0, 1, 0] }] }; got ${JSON.stringify(armature)?.slice(0, 60)}.`);
  }
  return armature;
}

function readBoneName(tool, armature, name, role = 'bone') {
  if (!armature.bones.some(bone => bone.name === name)) {
    const known = armature.bones.slice(0, 8).map(bone => bone.name).join(', ');
    throw fail(tool, `${role} ${JSON.stringify(name)} is not a bone of armature ${JSON.stringify(armature.id)}; pass one of: ${known}${armature.bones.length > 8 ? ', ...' : ''}.`);
  }
  return name;
}

function readVector(tool, value, label) {
  if (!Array.isArray(value) || value.length !== 3 || value.some(component => !Number.isFinite(component))) {
    throw fail(tool, `${label} must be an array of 3 finite numbers, such as [0, 1, 0]; got ${JSON.stringify(value)}.`);
  }
  return value;
}

function readName(tool, value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_NAME_LENGTH) {
    throw fail(tool, `${label} must be a name of 1 to ${MAX_NAME_LENGTH} characters; got ${JSON.stringify(value)}.`);
  }
  return value;
}

function readGeneratedName(tool, name, fix) {
  if (name.length > MAX_NAME_LENGTH) throw fail(tool, `the generated name ${JSON.stringify(name)} is ${name.length} characters, over the limit of ${MAX_NAME_LENGTH}; pass ${fix}.`);
  return name;
}

function checkBoneCount(tool, bones) {
  if (bones.length > MAX_BONES) throw fail(tool, `the result has ${bones.length} bones, over the limit of ${MAX_BONES}; remove bones first or edit fewer.`);
}

function uniqueName(base, taken) {
  if (!taken.has(base)) return base;
  for (let counter = 1; counter <= MAX_BONES * 2; counter++) {
    const candidate = `${base}.${String(counter).padStart(3, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw fail('uniqueName', `no free name near ${JSON.stringify(base)}.`);
}

function withExplicitTails(armature) {
  const tails = boneTails(armature);
  return armature.bones.map((bone, index) => ({ name: bone.name, parent: bone.parent ?? null, head: bone.head.slice(), tail: tails[index].slice() }));
}

function withBones(armature, bones) {
  const rest = Object.fromEntries(Object.entries(armature).filter(([key]) => key !== 'bones'));
  return { ...structuredClone(rest), bones: bones.map(bone => structuredClone(bone)) };
}

function add(a, b) {
  return a.map((component, axis) => component + b[axis]);
}

function lerp(a, b, fraction) {
  return a.map((component, axis) => component + (b[axis] - component) * fraction);
}

function lengthOf(head, tail) {
  return Math.hypot(tail[0] - head[0], tail[1] - head[1], tail[2] - head[2]);
}

/** A child bone that starts at the tail of `bone`. Give `offset` (head to tail of the new bone) or `length` (along the parent's direction). */
export function extrudeBone(armature, bone, { offset, length, name } = {}) {
  const tool = 'extrudeBone';
  readArmature(tool, armature);
  readBoneName(tool, armature, bone);
  if ((offset === undefined) === (length === undefined)) throw fail(tool, 'pass exactly one of offset ([x, y, z] from the new bone head to its tail) or length (a number along the parent direction).');
  const bones = withExplicitTails(armature);
  const parent = bones.find(candidate => candidate.name === bone);
  let tailOffset;
  if (offset !== undefined) {
    tailOffset = readVector(tool, offset, 'offset');
    if (Math.hypot(...tailOffset) === 0) throw fail(tool, 'offset must not be [0, 0, 0]; pass a vector with some length, such as [0, 1, 0].');
  } else {
    if (!Number.isFinite(length) || length <= 0) throw fail(tool, `length must be a number above 0; got ${JSON.stringify(length)}.`);
    const parentLength = lengthOf(parent.head, parent.tail);
    if (parentLength === 0) throw fail(tool, `bone ${JSON.stringify(bone)} has no length to take a direction from; pass offset instead.`);
    tailOffset = parent.tail.map((component, axis) => ((component - parent.head[axis]) / parentLength) * length);
  }
  const taken = new Set(bones.map(candidate => candidate.name));
  const childName = name === undefined ? readGeneratedName(tool, uniqueName(bone, taken), 'a shorter name') : readName(tool, name, 'name');
  if (taken.has(childName)) throw fail(tool, `name ${JSON.stringify(childName)} is already a bone; pass a name no bone uses.`);
  bones.push({ name: childName, parent: bone, head: parent.tail.slice(), tail: add(parent.tail, tailOffset) });
  checkBoneCount(tool, bones);
  return withBones(armature, bones);
}

/** Copies of `bones` (names) with unique names, `suffix` appended and `offset` added. A copy of a bone whose parent is also copied hangs from that copy. */
export function duplicateBones(armature, bones, { suffix = '.copy', offset = [0, 0, 0] } = {}) {
  const tool = 'duplicateBones';
  readArmature(tool, armature);
  if (!Array.isArray(bones) || bones.length === 0) throw fail(tool, 'bones must be a list of bone names to copy, such as ["arm.L", "hand.L"].');
  bones.forEach(name => readBoneName(tool, armature, name));
  if (typeof suffix !== 'string') throw fail(tool, `suffix must be a string such as ".copy"; got ${JSON.stringify(suffix)}.`);
  readVector(tool, offset, 'offset');
  const copied = new Set(bones);
  const all = withExplicitTails(armature);
  const taken = new Set(all.map(bone => bone.name));
  const renamed = new Map();
  const copies = [];
  for (const bone of all) {
    if (!copied.has(bone.name)) continue;
    const copyName = readGeneratedName(tool, uniqueName(`${bone.name}${suffix}`, taken), 'a shorter suffix');
    taken.add(copyName);
    renamed.set(bone.name, copyName);
  }
  for (const bone of all) {
    if (!copied.has(bone.name)) continue;
    copies.push({ name: renamed.get(bone.name), parent: renamed.get(bone.parent) ?? bone.parent, head: add(bone.head, offset), tail: add(bone.tail, offset) });
  }
  const result = [...all, ...copies];
  checkBoneCount(tool, result);
  return withBones(armature, result);
}

/** Splits `bone` into `cuts` + 1 equal chained bones. The first keeps the name, the rest are named `<name>.001`, and children move to the last. */
export function subdivideBone(armature, bone, { cuts } = {}) {
  const tool = 'subdivideBone';
  readArmature(tool, armature);
  readBoneName(tool, armature, bone);
  if (!Number.isInteger(cuts) || cuts < 1 || cuts > MAX_CUTS) throw fail(tool, `cuts must be a whole number from 1 to ${MAX_CUTS}; got ${JSON.stringify(cuts)}.`);
  const all = withExplicitTails(armature);
  const source = all.find(candidate => candidate.name === bone);
  const taken = new Set(all.map(candidate => candidate.name));
  const pieces = [];
  for (let piece = 0; piece <= cuts; piece++) {
    const name = piece === 0 ? bone : readGeneratedName(tool, uniqueName(`${bone}.${String(piece).padStart(3, '0')}`, taken), 'a bone with a shorter name');
    taken.add(name);
    const head = piece === 0 ? source.head : pieces[piece - 1].tail;
    const tail = piece === cuts ? source.tail : lerp(source.head, source.tail, (piece + 1) / (cuts + 1));
    pieces.push({ name, parent: piece === 0 ? source.parent : pieces[piece - 1].name, head: head.slice(), tail: tail.slice() });
  }
  const lastName = pieces[cuts].name;
  const result = [];
  for (const candidate of all) {
    if (candidate.name === bone) result.push(...pieces);
    else result.push(candidate.parent === bone ? { ...candidate, parent: lastName } : candidate);
  }
  checkBoneCount(tool, result);
  return withBones(armature, result);
}

/** A bone from the tail of bone `from` to the head of bone `to`, a child of `from`. `to` keeps its own parent. */
export function fillBones(armature, from, to, { name } = {}) {
  const tool = 'fillBones';
  readArmature(tool, armature);
  readBoneName(tool, armature, from, 'from bone');
  readBoneName(tool, armature, to, 'to bone');
  if (from === to) throw fail(tool, `from and to are both ${JSON.stringify(from)}; pass two different bones.`);
  const all = withExplicitTails(armature);
  const start = all.find(bone => bone.name === from).tail;
  const end = all.find(bone => bone.name === to).head;
  if (lengthOf(start, end) === 0) throw fail(tool, `the tail of ${JSON.stringify(from)} and the head of ${JSON.stringify(to)} are at the same point, so there is no gap to fill.`);
  const taken = new Set(all.map(bone => bone.name));
  const fillName = name === undefined ? readGeneratedName(tool, uniqueName(`${from}.fill`, taken), 'a shorter name') : readName(tool, name, 'name');
  if (taken.has(fillName)) throw fail(tool, `name ${JSON.stringify(fillName)} is already a bone; pass a name no bone uses.`);
  const result = [...all, { name: fillName, parent: from, head: start.slice(), tail: end.slice() }];
  checkBoneCount(tool, result);
  return withBones(armature, result);
}

/** The other side of a side-marked name (`.L`, `_r`, `_left`, `.Left`, `armLeft`, `LeftArm`, a `left` prefix before a capital or separator), or null when the name has no side. */
export function oppositeSideName(name) {
  for (const [first, second] of SUFFIX_PAIRS) {
    if (name.length > first.length && name.endsWith(first)) return name.slice(0, -first.length) + second;
    if (name.length > second.length && name.endsWith(second)) return name.slice(0, -second.length) + first;
  }
  const prefix = /^(left|right)(?=[A-Z_.-])/.exec(name);
  if (prefix) return (prefix[1] === 'left' ? 'right' : 'left') + name.slice(prefix[1].length);
  const word = /(?<=^|[a-z0-9_.-])(Left|Right)(?![a-z])/.exec(name);
  if (word) return name.slice(0, word.index) + (word[1] === 'Left' ? 'Right' : 'Left') + name.slice(word.index + word[1].length);
  return null;
}

function parentFirst(bones) {
  const byName = new Map(bones.map(bone => [bone.name, bone]));
  const placed = new Set();
  const ordered = [];
  function place(bone) {
    if (placed.has(bone.name)) return;
    placed.add(bone.name);
    if (bone.parent !== null && byName.has(bone.parent)) place(byName.get(bone.parent));
    ordered.push(bone);
  }
  bones.forEach(place);
  return ordered;
}

function reflect(point, axisIndex) {
  return point.map((component, axis) => (axis === axisIndex ? -component + 0 : component));
}

/**
 * Mirrors the side-marked bones on one side of the plane through the armature origin onto the other, creating or overwriting
 * the opposite bone. `direction` 'positive' (default) copies from the positive side of `axis` ('x' default) to the negative one.
 * A bone counts as on a side by the middle of its head and tail. Bones on the plane or without a side in their name stay.
 */
export function symmetrizeBones(armature, { axis = 'x', direction = 'positive' } = {}) {
  const tool = 'symmetrizeBones';
  readArmature(tool, armature);
  if (!Object.hasOwn(AXES, axis)) throw fail(tool, `axis must be "x", "y" or "z"; got ${JSON.stringify(axis)}.`);
  if (direction !== 'positive' && direction !== 'negative') throw fail(tool, `direction must be "positive" or "negative" (the side copied from); got ${JSON.stringify(direction)}.`);
  const axisIndex = AXES[axis];
  const sign = direction === 'positive' ? 1 : -1;
  const all = withExplicitTails(armature);
  const sources = new Map();
  for (const bone of all) {
    const middle = (bone.head[axisIndex] + bone.tail[axisIndex]) / 2;
    const opposite = oppositeSideName(bone.name);
    if (opposite !== null && middle * sign > PLANE_TOLERANCE) sources.set(bone.name, opposite);
  }
  for (const [name, opposite] of sources) {
    if (sources.has(opposite)) throw fail(tool, `bones ${JSON.stringify(name)} and ${JSON.stringify(opposite)} are both on the ${direction} side of ${axis}; move one across the plane or rename it so each side-marked bone has one side.`);
  }
  const mirrors = new Map();
  for (const bone of all) {
    if (!sources.has(bone.name)) continue;
    const mirroredParent = bone.parent === null ? null : sources.get(bone.parent) ?? bone.parent;
    mirrors.set(sources.get(bone.name), { name: sources.get(bone.name), parent: mirroredParent, head: reflect(bone.head, axisIndex), tail: reflect(bone.tail, axisIndex) });
  }
  for (const opposite of sources.values()) readGeneratedName(tool, opposite, 'bones with shorter names');
  const kept = all.map(bone => mirrors.get(bone.name) ?? bone);
  const existing = new Set(all.map(bone => bone.name));
  const created = [...mirrors.values()].filter(bone => !existing.has(bone.name));
  const result = parentFirst([...kept, ...created]);
  checkBoneCount(tool, result);
  return withBones(armature, result);
}

/**
 * Swaps the side marker of bone names (`arm.L` to `arm.R`, `legLeft` to `legRight`) and every parent link to a renamed bone.
 * `bones` limits it to the named bones (all side-marked bones by default). Returns the new armature and `nameMap`, old name to
 * new name for every renamed bone. Meshes keep their vertex group names and motion tracks keep their node IDs: pass the name
 * map to whatever renames those.
 */
export function renameBoneSides(armature, { bones } = {}) {
  const tool = 'renameBoneSides';
  readArmature(tool, armature);
  if (bones !== undefined && !Array.isArray(bones)) throw fail(tool, `bones must be a list of bone names, such as ["arm.L", "arm.R"]; got ${JSON.stringify(bones)}.`);
  const chosen = bones === undefined ? null : new Set(bones.map(name => readBoneName(tool, armature, name)));
  const nameMap = new Map();
  const taken = new Set(armature.bones.map(bone => bone.name));
  for (const bone of armature.bones) {
    if (chosen && !chosen.has(bone.name)) continue;
    const opposite = oppositeSideName(bone.name);
    if (opposite === null) {
      if (chosen) throw fail(tool, `bone ${JSON.stringify(bone.name)} has no side marker to swap; use .L/.R, _l/_r, Left/Right or a left/right prefix.`);
      continue;
    }
    nameMap.set(bone.name, readGeneratedName(tool, opposite, 'bones with shorter names'));
  }
  const finalNames = new Set(armature.bones.map(bone => nameMap.get(bone.name) ?? bone.name));
  if (finalNames.size !== taken.size) throw fail(tool, 'a swapped name would match a bone that keeps its name; include both sides of each pair in bones, such as ["arm.L", "arm.R"].');
  const renamed = armature.bones.map(bone => ({ ...bone, name: nameMap.get(bone.name) ?? bone.name, parent: bone.parent === null || bone.parent === undefined ? null : nameMap.get(bone.parent) ?? bone.parent }));
  return { armature: withBones(armature, renamed), nameMap: Object.fromEntries(nameMap) };
}
