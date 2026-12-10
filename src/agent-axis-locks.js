// Axis locks: a person locks single axes of a node so that no agent call can change them (#3895).
//
// The setting is `properties.lockedAxes: { translation: 'xz', rotation: 'xyz', scale: '' }`. Each value is a string of the
// letters x, y, z in that order, with no repeats; a missing channel or an empty string leaves the channel free. It sits
// beside the whole-part lock of agent-locks.js and runs from the same check, so an agent call, an operator such as align
// and a relation solve are all held to it, while a person's call (no actor) is not restricted.

export const AXIS_LOCK_KEY = 'lockedAxes';

const CHANNELS = ['translation', 'rotation', 'scale'];
const AXIS_LETTERS = ['x', 'y', 'z'];
const DEFAULT_VALUES = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const EXAMPLE = `{ "translation": "xz", "rotation": "xyz", "scale": "" }`;

// The same tolerance agent-locks.js uses for a protected transform: 1e-6 absolute plus 1e-6 relative.
export const nearNumber = (first, second) => Math.abs(first - second) <= 1e-6 + 1e-6 * Math.max(Math.abs(first), Math.abs(second));

/**
 * Checks one `lockedAxes` value and returns it with only the channels that lock something, in a fixed order.
 * @param {object} value The value a person passed.
 * @returns {object} For example { translation: 'xz' }.
 */
export function normalizeLockedAxes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`properties.lockedAxes must be an object such as ${EXAMPLE}; got ${JSON.stringify(value)}.`);
  }
  const unknown = Object.keys(value).filter(key => !CHANNELS.includes(key));
  if (unknown.length > 0) {
    throw new TypeError(`properties.lockedAxes has an unknown key "${unknown[0]}". Pass only translation, rotation and scale, such as ${EXAMPLE}.`);
  }
  const result = {};
  for (const channel of CHANNELS) {
    const letters = value[channel];
    if (letters === undefined || letters === '') continue;
    if (typeof letters !== 'string' || !isAxisString(letters)) {
      throw new TypeError(`properties.lockedAxes.${channel} must be a string of the letters x, y, z in that order with no repeats, such as "xz", or "" for free; got ${JSON.stringify(letters)}.`);
    }
    result[channel] = letters;
  }
  return result;
}

function isAxisString(letters) {
  let lastIndex = -1;
  for (const letter of letters) {
    const index = AXIS_LETTERS.indexOf(letter);
    if (index <= lastIndex) return false;
    lastIndex = index;
  }
  return true;
}

const sameJson = (first, second) => JSON.stringify(first) === JSON.stringify(second);

export const hasAxisLockValue = recipe => recipe.nodes.some(node => node.properties && AXIS_LOCK_KEY in node.properties);

/** An agent may not set, clear or change the axis locks of any node, new or old. */
export function assertAxisLockValuesKept(beforeById, after) {
  for (const node of after.nodes) {
    if (sameJson(beforeById.get(node.id)?.properties?.[AXIS_LOCK_KEY], node.properties?.[AXIS_LOCK_KEY])) continue;
    throw new Error(`"${node.id}" has an axis lock setting that only a person sets or clears, so this call is refused. Nothing was changed. Leave properties.lockedAxes alone and work on other parts or free axes, or ask the person to change it.`);
  }
}

// Euler angles in the XYZ order (the matrix is Rx * Ry * Rz), in radians.
function eulerFromQuaternion([x, y, z, w]) {
  const length = Math.hypot(x, y, z, w) || 1;
  const [qx, qy, qz, qw] = [x / length, y / length, z / length, w / length];
  const m11 = 1 - 2 * (qy * qy + qz * qz);
  const m12 = 2 * (qx * qy - qz * qw);
  const m13 = 2 * (qx * qz + qy * qw);
  const m23 = 2 * (qy * qz - qx * qw);
  const m33 = 1 - 2 * (qx * qx + qy * qy);
  const pitch = Math.asin(Math.max(-1, Math.min(1, m13)));
  if (Math.abs(m13) < 0.9999999) return [Math.atan2(-m23, m33), pitch, Math.atan2(-m12, m11)];
  return [Math.atan2(2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qz * qz)), pitch, 0];
}

function quaternionFromEuler([x, y, z]) {
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(x / 2), Math.cos(x / 2), Math.sin(y / 2), Math.cos(y / 2), Math.sin(z / 2), Math.cos(z / 2)];
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
}

function nearAngle(first, second) {
  const turn = Math.PI * 2;
  const difference = Math.abs(first - second) % turn;
  return Math.min(difference, turn - difference) <= 1e-6;
}

const valueOf = (node, channel) => (Array.isArray(node[channel]) ? node[channel] : DEFAULT_VALUES[channel]);

function refusal(id, channel, axes, owner) {
  const free = AXIS_LETTERS.filter(letter => !owner.includes(letter));
  const advice = free.length > 0 ? `Change ${channel} along ${free.join(', ')} instead, or ask` : 'Ask';
  const what = channel === 'rotation' ? `rotation XYZ Euler component ${axes}` : `${channel} ${axes}`;
  return new Error(`"${id}" has ${channel} locked on axis ${owner} by a person, so this call is refused because it would change its ${what}. Nothing was changed. ${advice} a person to change properties.lockedAxes.`);
}

function checkLinearChannel(id, channel, owner, previous, next) {
  const before = valueOf(previous, channel);
  const after = valueOf(next, channel);
  const written = [...after];
  for (const letter of owner) {
    const index = AXIS_LETTERS.indexOf(letter);
    if (!nearNumber(before[index], after[index])) throw refusal(id, channel, letter, owner);
    written[index] = before[index];
  }
  if (!sameJson(written, after) || !Array.isArray(next[channel])) next[channel] = written;
}

function checkRotation(id, owner, previous, next) {
  const before = valueOf(previous, 'rotation');
  const after = valueOf(next, 'rotation');
  if (sameJson(before, after)) return;
  const eulerBefore = eulerFromQuaternion(before);
  const eulerAfter = eulerFromQuaternion(after);
  const written = [...eulerAfter];
  let drifted = false;
  for (const letter of owner) {
    const index = AXIS_LETTERS.indexOf(letter);
    if (!nearAngle(eulerBefore[index], eulerAfter[index])) throw refusal(id, 'rotation', letter, owner);
    if (eulerBefore[index] !== eulerAfter[index]) drifted = true;
    written[index] = eulerBefore[index];
  }
  if (!drifted) return;
  next.rotation = owner.length === 3 ? [...before] : quaternionFromEuler(written);
}

// What writes a channel besides the node record: motion tracks and drivers name the channel, a constraint by its type.
// A constraint type that is not listed may write any channel, so it counts for all three.
const CONSTRAINT_CHANNELS = {
  copy_location: 'translation', limit_location: 'translation',
  copy_rotation: 'rotation', limit_rotation: 'rotation', track_to: 'rotation', damped_track: 'rotation', locked_track: 'rotation',
  copy_scale: 'scale', limit_scale: 'scale',
};

const writesChannel = (property, channel) => typeof property === 'string' && (property === channel || property.startsWith(`${channel}.`));

function animationWriters(recipe, id, channel) {
  const motion = recipe.motion ?? {};
  const tracks = (motion.tracks ?? []).filter(track => track.kind === 'node' && track.id === id && writesChannel(track.property, channel));
  const drivers = (motion.drivers ?? []).filter(driver => driver.target?.kind === 'node' && driver.target.id === id && writesChannel(driver.target.property, channel));
  const constraints = (motion.constraints ?? []).filter(constraint => constraint.node === id && (CONSTRAINT_CHANNELS[constraint.type] ?? channel) === channel);
  return [...tracks, ...drivers, ...constraints].map(entry => JSON.stringify(entry)).sort();
}

function assertAnimationKept(id, locks, before, after) {
  for (const channel of CHANNELS) {
    if (!locks[channel]) continue;
    if (sameJson(animationWriters(before, id, channel), animationWriters(after, id, channel))) continue;
    throw new Error(`"${id}" has ${channel} locked on axis ${locks[channel]} by a person, so this call is refused because it would add, change or remove a motion track, driver or constraint that writes its ${channel}, and animation on a channel with a locked axis is refused even along a free axis. Nothing was changed. Animate another channel of the node, or ask a person to change properties.lockedAxes.`);
  }
}

function refuseRemoval(id, locks) {
  const channels = CHANNELS.filter(channel => locks[channel]).join(', ');
  return new Error(`"${id}" has ${channels} locked by a person, so this call is refused because it would remove it, which changes every locked component. Nothing was changed. Keep the node, or ask a person to change properties.lockedAxes.`);
}

/**
 * Throws when an agent transaction would change a locked axis of a node, remove the node, or change the animation that
 * writes a locked channel; it writes the old numbers back over differences below the tolerance so solver rounding never
 * adds up across calls. Runs after the whole-part lock check.
 */
export function assertAxisLocksKept(beforeById, afterById, before, after) {
  for (const [id, previous] of beforeById) {
    const locks = previous.properties?.[AXIS_LOCK_KEY];
    if (!locks || CHANNELS.every(channel => !locks[channel])) continue;
    const next = afterById.get(id);
    if (!next) throw refuseRemoval(id, locks);
    assertAnimationKept(id, locks, before, after);
    if (locks.translation) checkLinearChannel(id, 'translation', locks.translation, previous, next);
    if (locks.scale) checkLinearChannel(id, 'scale', locks.scale, previous, next);
    if (locks.rotation) checkRotation(id, locks.rotation, previous, next);
  }
}
