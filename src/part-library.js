import { mat4 } from 'gl-matrix';
import { invalidField } from './field-error.js';
import { localMatrixOf } from './agent-align.js';
import { localBounds } from './oriented-size.js';
import { stringsIn } from './recipe-unused-entries.js';
import { AXIS_LOCK_KEY } from './agent-axis-locks.js';

// A part is a self-contained piece of a recipe that can be kept and put into another recipe (#3895).
//
// What travels: the node and every descendant, and exactly the geometries and materials those nodes name, directly or through
// another entry (a boolean cutter geometry, for instance). The root's translation becomes [0, 0, 0] and its parent is dropped, so
// the part sits at the origin of its own frame; the root keeps its own rotation and scale, and every other node keeps its local
// transform, which already is relative to the root.
// What is left behind on purpose: `properties.locked` and `properties.lockedAxes`, because a lock belongs to the scene where a
// person set it; collections (membership belongs to the scene); the camera, environment and every other scene-wide section.
// What is refused, each with the fix in the message:
//   a node of the part that names a node outside it (relation, parent chain, any ID field);
//   a skin or armature (the rig is generated outside the part);
//   a motion, physics, cloth, particle, timeline or other section that names a node, geometry or material of the part
//   (the part would silently lose that behaviour);
//   an entry that names an armature; a URL in any string (no remote assets travel).

export const PART_VERSION = 1;
export const PART_BYTE_CAP = 32768;
export const PART_ENTRY_COLLECTIONS = Object.freeze(['geometries', 'materials']);

const LOCK_PROPERTIES = Object.freeze(['locked', AXIS_LOCK_KEY]);
const PART_KEYS = Object.freeze(['id', 'name', 'version', 'size', 'counts', 'nodes', 'geometries', 'materials']);
const CONTENT_KEYS = Object.freeze(['version', 'nodes', 'geometries', 'materials']);
// `type`, `op`, `tag` and `kind` hold a name from a fixed list, so a node called "cone" must not turn a cone geometry's type into "cone-2".
const NOT_REFERENCES = new Set(['label', 'name', 'description', 'notes', 'text', 'properties', 'type', 'op', 'tag', 'kind']);
const SCENE_WIDE_SECTIONS = new Set(['format', 'schemaVersion', 'nodes', 'geometries', 'materials', 'collections', 'camera', 'environment', 'effects', 'shadow', 'output', 'pixelGrid', 'postPasses', 'postPassesAntialias']);
const MAXIMUM_ID_LENGTH = 128;
const MAXIMUM_LABEL_LENGTH = 256;
const SIGNIFICANT_DIGITS = 9;
const NEGLIGIBLE_NUMBER = 1e-12;
const UNSAFE_ID_PATTERN = /[\u0000-\u001f\u007f/\\]|^\.{1,2}$/;
const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const ID_PREFIX_PATTERN = /^[A-Za-z0-9._-]{0,24}$/;

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

/** The JSON of a value with every object's keys in sorted order, so equal data gives equal bytes on any machine. */
export function canonicalJson(value) {
  return JSON.stringify(sorted(value));
}

const FIRST_PRIMES = [];
for (let candidate = 2; FIRST_PRIMES.length < 64; candidate += 1) {
  if (FIRST_PRIMES.every(prime => candidate % prime !== 0)) FIRST_PRIMES.push(candidate);
}
const ROUND_CONSTANTS = FIRST_PRIMES.map(prime => Math.floor((Math.cbrt(prime) % 1) * 2 ** 32) >>> 0);
const INITIAL_HASH = FIRST_PRIMES.slice(0, 8).map(prime => Math.floor((Math.sqrt(prime) % 1) * 2 ** 32) >>> 0);

const rotateRight = (value, bits) => (value >>> bits) | (value << (32 - bits));

function compressBlock(hash, words) {
  for (let index = 16; index < 64; index += 1) {
    const small0 = rotateRight(words[index - 15], 7) ^ rotateRight(words[index - 15], 18) ^ (words[index - 15] >>> 3);
    const small1 = rotateRight(words[index - 2], 17) ^ rotateRight(words[index - 2], 19) ^ (words[index - 2] >>> 10);
    words[index] = (words[index - 16] + small0 + words[index - 7] + small1) | 0;
  }
  let state = [...hash];
  for (let index = 0; index < 64; index += 1) {
    const [first, second, third, fourth, fifth, sixth, seventh, eighth] = state;
    const sum1 = rotateRight(fifth, 6) ^ rotateRight(fifth, 11) ^ rotateRight(fifth, 25);
    const choose = (fifth & sixth) ^ (~fifth & seventh);
    const temporary1 = (eighth + sum1 + choose + ROUND_CONSTANTS[index] + words[index]) | 0;
    const sum0 = rotateRight(first, 2) ^ rotateRight(first, 13) ^ rotateRight(first, 22);
    const majority = (first & second) ^ (first & third) ^ (second & third);
    const temporary2 = (sum0 + majority) | 0;
    state = [(temporary1 + temporary2) | 0, first, second, third, (fourth + temporary1) | 0, fifth, sixth, seventh];
  }
  state.forEach((value, index) => { hash[index] = (hash[index] + value) | 0; });
}

/** SHA-256 of a string as 64 lowercase hex digits; pure, so it runs in a browser and in Node alike. */
export function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, (bytes.length * 8) >>> 0);
  view.setUint32(padded.length - 8, Math.floor((bytes.length * 8) / 2 ** 32));
  const hash = [...INITIAL_HASH];
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Array(64);
    for (let index = 0; index < 16; index += 1) words[index] = view.getInt32(offset + index * 4);
    compressBlock(hash, words);
  }
  return hash.map(value => (value >>> 0).toString(16).padStart(8, '0')).join('');
}

// The id hashes a rounded form of the part so that the last-digit drift of the scene's own normalising (a quaternion is
// renormalised on every commit) cannot change it. The stored part keeps its exact numbers.
function roundedNumber(value) {
  if (!Number.isFinite(value) || Math.abs(value) < NEGLIGIBLE_NUMBER) return 0;
  return Number(value.toPrecision(SIGNIFICANT_DIGITS));
}

function normalizedQuaternion(rotation) {
  const length = Math.hypot(...rotation);
  return length > 0 ? rotation.map(component => component / length) : rotation;
}

function roundedForId(value) {
  if (typeof value === 'number') return roundedNumber(value);
  if (Array.isArray(value)) return value.map(roundedForId);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, roundedForId(child)]));
}

function idContent(content) {
  const nodes = content.nodes.map(node => (Array.isArray(node.rotation) && node.rotation.length === 4 && node.rotation.every(Number.isFinite) ? { ...node, rotation: normalizedQuaternion(node.rotation) } : node));
  return roundedForId({ ...content, nodes });
}

const partIdOf = content => `part-${sha256Hex(canonicalJson(idContent(content))).slice(0, 16)}`;

function contentOf(part) {
  return Object.fromEntries(CONTENT_KEYS.map(key => [key, part[key]]));
}

function childrenIndex(nodes) {
  const children = new Map();
  for (const node of nodes) {
    if (typeof node.parent !== 'string') continue;
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(node);
  }
  return children;
}

function subtreeOf(root, nodes) {
  const children = childrenIndex(nodes);
  const found = [];
  const visit = (node, trail) => {
    if (trail.has(node.id)) return;
    trail.add(node.id);
    found.push(node);
    for (const child of children.get(node.id) ?? []) visit(child, trail);
  };
  visit(root, new Set());
  return found;
}

function refuse(field, received, expected) {
  return invalidField(field, received, expected);
}

function refuseNonTravelling(recipe, nodes, ids) {
  const partNodeIds = new Set(nodes.map(node => node.id));
  const outsideNodeIds = new Set(recipe.nodes.filter(node => !partNodeIds.has(node.id)).map(node => node.id));
  for (const node of nodes) {
    if (node.collections !== undefined) {
      throw refuse('extract-part.node', node.id, `a part whose nodes belong to no collection, but "${node.id}" is a member of ${JSON.stringify(node.collections)}; a collection belongs to the scene, so remove the node from it first`);
    }
    if (node.skin !== undefined || node.armature !== undefined) {
      throw refuse('extract-part.node', node.id, `a part without a rig, but "${node.id}" has a skin or armature that is generated outside the part; bake or remove the rig first`);
    }
    const { id, parent, ...fields } = node;
    const named = [...stringsIn(fields, NOT_REFERENCES)].find(text => outsideNodeIds.has(text));
    if (named) {
      throw refuse('extract-part.node', node.id, `a part that only names things inside itself, but "${node.id}" names the node "${named}" outside it (a relation or other reference); move "${named}" under the part root, remove the reference, or pick a larger part`);
    }
  }
  const armatureIds = new Set((recipe.armatures ?? []).map(armature => armature.id));
  for (const [collection, entryIds] of Object.entries(ids)) {
    for (const entryId of entryIds) {
      const entry = recipe[collection].find(record => record.id === entryId);
      const { id, ...fields } = entry;
      const named = [...stringsIn(fields, NOT_REFERENCES)].find(text => armatureIds.has(text) || outsideNodeIds.has(text));
      if (named) throw refuse('extract-part.node', entryId, `an entry that stays inside the part, but ${collection} "${entryId}" names "${named}" outside it; use another entry or pick a larger part`);
    }
  }
}

function refuseSceneSections(recipe, partNodeIds, ids) {
  const named = new Set([...partNodeIds, ...ids.geometries, ...ids.materials]);
  for (const [section, value] of Object.entries(recipe)) {
    if (SCENE_WIDE_SECTIONS.has(section) || section === 'armatures') continue;
    const hit = [...stringsIn(value)].find(text => named.has(text));
    if (hit) {
      throw refuse('extract-part.node', hit, `a part that no scene section depends on, but "${section}" names "${hit}"; remove that ${section} entry (a motion track, physics body, particle system and the like belongs to the scene, not to the part) or keep the part in its scene`);
    }
  }
}

function refuseUrls(part) {
  const url = [...stringsIn(contentOf(part))].find(text => URL_PATTERN.test(text));
  if (url) throw refuse('part', url, 'a part without remote addresses; parts carry no URLs, so remove the string or use a catalog asset ID');
}

function closureOf(recipe, nodes) {
  const entryById = {
    geometries: new Map((recipe.geometries ?? []).map(entry => [entry.id, entry])),
    materials: new Map((recipe.materials ?? []).map(entry => [entry.id, entry])),
  };
  const used = { geometries: new Set(), materials: new Set() };
  const pending = [];
  const visitStrings = (value, skipped) => {
    for (const text of stringsIn(value, skipped)) {
      for (const collection of PART_ENTRY_COLLECTIONS) {
        if (entryById[collection].has(text) && !used[collection].has(text)) {
          used[collection].add(text);
          pending.push(entryById[collection].get(text));
        }
      }
    }
  };
  for (const node of nodes) {
    const { id, parent, ...fields } = node;
    visitStrings(fields, NOT_REFERENCES);
  }
  while (pending.length > 0) {
    const { id, ...fields } = pending.pop();
    visitStrings(fields, NOT_REFERENCES);
  }
  return { geometries: [...used.geometries].sort(), materials: [...used.materials].sort() };
}

function withoutLocks(node) {
  const copy = structuredClone(node);
  if (!copy.properties) return copy;
  for (const key of LOCK_PROPERTIES) delete copy.properties[key];
  if (Object.keys(copy.properties).length === 0) delete copy.properties;
  return copy;
}

function rootedNode(node) {
  const copy = withoutLocks(node);
  delete copy.parent;
  copy.translation = [0, 0, 0];
  return copy;
}

function boundingSize(nodes, sourceGeometry) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const node of nodes) {
    if (typeof node.geometry !== 'string') continue;
    const positions = sourceGeometry(node.geometry)?.positions;
    if (!positions || positions.length === 0) continue;
    let matrix = localMatrixOf(node);
    for (let parent = byId.get(node.parent), depth = 0; parent && depth < nodes.length; parent = byId.get(parent.parent), depth += 1) {
      matrix = mat4.multiply(mat4.create(), localMatrixOf(parent), matrix);
    }
    const local = localBounds(positions);
    for (let corner = 0; corner < 8; corner += 1) {
      const point = [0, 1, 2].map(axis => ((corner >> axis) & 1 ? local.max[axis] : local.min[axis]));
      for (let axis = 0; axis < 3; axis += 1) {
        const value = matrix[axis] * point[0] + matrix[4 + axis] * point[1] + matrix[8 + axis] * point[2] + matrix[12 + axis];
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return min.every(Number.isFinite) ? max.map((value, axis) => Math.round((value - min[axis]) * 1e6) / 1e6) : null;
}

/**
 * Cuts a node and everything under it out of a recipe as a self-contained part.
 * @param {object} recipe A scene recipe; it is not changed.
 * @param {string} nodeId The part root.
 * @param {{ name?: string, sourceGeometry?: (geometryId: string) => { positions: ArrayLike<number> } }} [options] name defaults to the node ID; sourceGeometry fills `size`.
 * @returns {{ id: string, name: string, version: 1, size: number[]|null, counts: object, nodes: object[], geometries: object[], materials: object[] }}
 */
export function extractPart(recipe, nodeId, options = {}) {
  const root = (recipe?.nodes ?? []).find(node => node.id === nodeId);
  if (!root) throw refuse('extract-part.node', nodeId, 'the ID of an existing node; scene_inspect lists them');
  const subtree = subtreeOf(root, recipe.nodes);
  const ids = closureOf(recipe, subtree);
  refuseNonTravelling(recipe, subtree, ids);
  refuseSceneSections(recipe, subtree.map(node => node.id), ids);
  const part = {
    version: PART_VERSION,
    nodes: subtree.map((node, index) => (index === 0 ? rootedNode(node) : withoutLocks(node))),
    geometries: ids.geometries.map(entryId => structuredClone(recipe.geometries.find(entry => entry.id === entryId))),
    materials: ids.materials.map(entryId => structuredClone(recipe.materials.find(entry => entry.id === entryId))),
  };
  refuseUrls(part);
  const name = options.name ?? nodeId;
  if (typeof name !== 'string' || name.length < 1 || name.length > 64) throw refuse('extract-part.partName', name, 'a name of 1 to 64 characters');
  return assertPart({
    id: partIdOf(part),
    name,
    version: PART_VERSION,
    size: typeof options.sourceGeometry === 'function' ? boundingSize(part.nodes, options.sourceGeometry) : null,
    counts: { nodes: part.nodes.length, geometries: part.geometries.length, materials: part.materials.length },
    nodes: part.nodes,
    geometries: part.geometries,
    materials: part.materials,
  });
}

// The scene's own rule for an id is 1 to 128 characters that are not blank; a part also refuses control characters, slashes
// and the names "." and "..", because a part's ids may become file names and paths later.
function assertSafeId(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > MAXIMUM_ID_LENGTH || UNSAFE_ID_PATTERN.test(id)) {
    throw refuse('part.id', id, `an id of 1 to ${MAXIMUM_ID_LENGTH} characters with no control characters, slashes or backslashes, and not "." or "..", such as "wheel-left"; rename it in the scene first`);
  }
}

/** Throws unless a value is a well-formed part whose id matches its content; returns it. */
export function assertPart(part) {
  if (part === null || typeof part !== 'object' || Array.isArray(part)) throw refuse('part', part, 'a part object from extract-part');
  const unknown = Object.keys(part).find(key => !PART_KEYS.includes(key));
  if (unknown) throw refuse(`part.${unknown}`, part[unknown], `only the fields ${PART_KEYS.join(', ')}; remove ${unknown}`);
  if (part.version !== PART_VERSION) throw refuse('part.version', part.version, `version ${PART_VERSION}`);
  for (const key of ['nodes', 'geometries', 'materials']) {
    if (!Array.isArray(part[key])) throw refuse(`part.${key}`, part[key], 'a list, as extract-part returns it');
  }
  if (part.nodes.length === 0 || part.nodes.some(node => typeof node?.id !== 'string') || typeof part.nodes[0].parent === 'string') {
    throw refuse('part.nodes', part.nodes.length, 'a root node first, with no parent, then its descendants, each with an id');
  }
  for (const collection of ['nodes', ...PART_ENTRY_COLLECTIONS]) {
    const ids = part[collection].map(record => record?.id);
    if (ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
      throw refuse(`part.${collection}`, 'duplicate or missing ids', `one unique string id on every record of ${collection}`);
    }
  }
  for (const record of [...part.nodes, ...part.geometries, ...part.materials]) assertSafeId(record.id);
  const tooLong = part.nodes.find(node => typeof node.label === 'string' && node.label.length > MAXIMUM_LABEL_LENGTH);
  if (tooLong) throw refuse('part.nodes', `${tooLong.label.length} characters`, `a label of at most ${MAXIMUM_LABEL_LENGTH} characters on "${tooLong.id}", as the scene allows`);
  const nodeIds = new Set(part.nodes.map(node => node.id));
  const orphan = part.nodes.slice(1).find(node => !nodeIds.has(node.parent));
  if (orphan) throw refuse('part.nodes', orphan.id, `nodes whose parent is a node of the part, but the parent of "${orphan.id}" is ${JSON.stringify(orphan.parent)}`);
  refuseUrls(part);
  if (partIdOf(contentOf(part)) !== part.id) throw refuse('part.id', part.id, 'the id extract-part gave; the part content was changed, so extract it again');
  return part;
}

function rewriteStrings(value, mapping) {
  if (typeof value === 'string') return mapping.has(value) ? mapping.get(value) : value;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => rewriteStrings(item, mapping));
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, NOT_REFERENCES.has(key) ? child : rewriteStrings(child, mapping)]));
}

function allIds(value, found) {
  if (value === null || typeof value !== 'object') return;
  if (!Array.isArray(value) && typeof value.id === 'string') found.add(value.id);
  for (const child of Object.values(value)) allIds(child, found);
}

function freshIdFor(base, taken) {
  const stem = base.slice(0, MAXIMUM_ID_LENGTH - 6);
  if (base.length <= MAXIMUM_ID_LENGTH && !taken.has(base)) return base;
  for (let counter = 2; ; counter += 1) {
    if (!taken.has(`${stem}-${counter}`)) return `${stem}-${counter}`;
  }
}

function withoutId(entry) {
  const { id, ...fields } = entry;
  return canonicalJson(fields);
}

function readPlacement(at) {
  if (at === undefined) return [0, 0, 0];
  if (!Array.isArray(at) || at.length !== 3 || at.some(value => !Number.isFinite(value))) {
    throw refuse('insert-part.at', at, 'a translation [x, y, z] of three finite numbers, such as [2, 0, 0]');
  }
  return [...at];
}

function readPrefix(idPrefix) {
  if (idPrefix === undefined) return '';
  if (typeof idPrefix !== 'string' || !ID_PREFIX_PATTERN.test(idPrefix)) {
    throw refuse('insert-part.idPrefix', idPrefix, 'up to 24 letters, digits, dots, dashes or underscores, such as "left-"');
  }
  return idPrefix;
}

function assignFreshId(oldId, mapping, taken, prefix) {
  if (mapping.has(oldId)) return;
  const fresh = freshIdFor(`${prefix}${oldId}`, taken);
  taken.add(fresh);
  mapping.set(oldId, fresh);
}

// An entry the recipe already holds with the same content (any ID) is reused. Passes repeat until nothing changes, so an entry
// that names a reused cutter is compared after that rename.
function reuseIdenticalEntries(recipe, part, mapping) {
  const known = Object.fromEntries(PART_ENTRY_COLLECTIONS.map(collection => [collection, new Map((recipe[collection] ?? []).map(entry => [withoutId(entry), entry.id]))]));
  const nodeIds = new Set(part.nodes.map(node => node.id));
  const entryCount = part.geometries.length + part.materials.length;
  for (let pass = 0; pass <= entryCount; pass += 1) {
    let changed = false;
    for (const collection of PART_ENTRY_COLLECTIONS) {
      for (const entry of part[collection]) {
        const reusable = known[collection].get(withoutId(rewriteStrings(entry, mapping)));
        if (reusable === undefined || reusable === mapping.get(entry.id) || nodeIds.has(entry.id)) continue;
        mapping.set(entry.id, reusable);
        changed = true;
      }
    }
    if (!changed) return;
  }
}

function addEntries(recipe, part, mapping, added) {
  for (const collection of PART_ENTRY_COLLECTIONS) {
    const present = new Set((recipe[collection] ?? []).map(entry => entry.id));
    for (const entry of part[collection]) {
      const finalId = mapping.get(entry.id);
      if (present.has(finalId)) {
        added.reused.push(finalId);
        continue;
      }
      present.add(finalId);
      recipe[collection] = [...(recipe[collection] ?? []), { ...rewriteStrings(entry, mapping), id: finalId }];
      added[collection].push(finalId);
    }
  }
}

/**
 * Puts a part into a recipe and returns what was added. Every ID of the part is renamed so that it collides with no ID of any
 * kind in the recipe: prefix plus the old ID, or `<id>-2`, `-3` when taken. A geometry or material whose content equals an
 * existing one is reused. The root lands at `at`; its rotation and scale are kept. The recipe only grows: nothing in it is edited.
 * @param {object} recipe The candidate recipe; changed in place.
 * @param {object} part A part from extractPart.
 * @param {{ idPrefix?: string, at?: number[] }} [options]
 * @returns {{ root: string, nodes: string[], geometries: string[], materials: string[], reused: string[] }}
 */
export function insertPart(recipe, part, options = {}) {
  assertPart(part);
  const prefix = readPrefix(options.idPrefix);
  const at = readPlacement(options.at);
  const taken = new Set();
  allIds(recipe, taken);
  const mapping = new Map();
  for (const record of [...part.geometries, ...part.materials, ...part.nodes]) assignFreshId(record.id, mapping, taken, prefix);
  reuseIdenticalEntries(recipe, part, mapping);
  const added = { root: mapping.get(part.nodes[0].id), nodes: [], geometries: [], materials: [], reused: [] };
  addEntries(recipe, part, mapping, added);
  const nodes = part.nodes.map((node, index) => {
    const copy = { ...rewriteStrings(node, mapping), id: mapping.get(node.id) };
    if (index === 0) copy.translation = at;
    return copy;
  });
  recipe.nodes = [...recipe.nodes, ...nodes];
  added.nodes = nodes.map(node => node.id);
  return added;
}
