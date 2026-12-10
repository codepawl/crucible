import { stringsIn } from './recipe-unused-entries.js';
import { assertAxisLockValuesKept, assertAxisLocksKept, hasAxisLockValue, nearNumber } from './agent-axis-locks.js';

export { normalizeLockedAxes } from './agent-axis-locks.js';

// Part locks: a person locks nodes so that no agent call can change them (#3887).
//
// A lock is `properties.locked: true` on a node of the recipe. It covers the node and every descendant. The scene runs
// assertAgentLocks on every transaction that an agent call marks with `{ actor: 'agent' }` (scene_apply, mesh edits,
// scene_restore, branches), comparing the recipe before with the recipe the call would publish. A library or Studio call
// leaves the marker out and is not restricted, which is how a person sets and clears locks (setPartsLocked below).

const LOCK_KEY = 'locked';
const AGENT_ACTOR = 'agent';

const ownLock = node => node.properties?.[LOCK_KEY] === true;

/** Node ID to the ID of the locked node that covers it: itself, or its nearest locked ancestor. Nodes no lock covers are absent. */
function lockOwners(nodes) {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const owners = new Map();
  const ownerOf = (node, trail) => {
    if (owners.has(node.id)) return owners.get(node.id);
    const parent = nodeById.get(node.parent);
    trail.add(node.id);
    const owner = ownLock(node) ? node.id : parent && !trail.has(parent.id) ? ownerOf(parent, trail) : null;
    owners.set(node.id, owner);
    return owner;
  };
  const covered = new Map();
  for (const node of nodes) {
    const owner = ownerOf(node, new Set());
    if (owner !== null) covered.set(node.id, owner);
  }
  return covered;
}

function who(id, owner) {
  return id === owner ? `"${id}" is locked` : `"${id}" is part of "${owner}", which is locked`;
}

function refusal(id, owner, wouldDo, advice = `Work on other parts, or ask the person to unlock "${owner}".`) {
  return new Error(`${who(id, owner)} by a person, so this call is refused because it would ${wouldDo}. Nothing was changed. ${advice}`);
}

function refuseLockEdit(id) {
  return new Error(`"${id}" has a lock setting that only a person sets or clears, so this call is refused. Nothing was changed. Leave properties.locked alone and work on other parts, or ask the person to change the lock.`);
}

const sameJson = (first, second) => JSON.stringify(first) === JSON.stringify(second);

// A relation, constraint or solver rewrites the transform of a node on every publish, and float rounding moves the
// result by a few millionths. These three fields compare with a tolerance of 1e-6 absolute plus 1e-6 relative; a real move is far larger.
const TOLERANT_FIELDS = ['translation', 'rotation', 'scale'];

function sameTransformField(first, second) {
  if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) return sameJson(first, second);
  return first.every((value, index) => (typeof value === 'number' && typeof second[index] === 'number' ? nearNumber(value, second[index]) : sameJson(value, second[index])));
}

function sameNode(first, second, onlyFields) {
  if (!first || !second) return first === second;
  const keys = onlyFields ?? new Set([...Object.keys(first), ...Object.keys(second)]);
  return [...keys].every(key => (TOLERANT_FIELDS.includes(key) ? sameTransformField(first[key], second[key]) : sameJson(first[key], second[key])));
}

function recordsById(records) {
  return new Map(records.map(record => [record.id, record]));
}

// An agent may not set, clear or change the lock value of any node, new or old.
function assertLockValuesKept(beforeById, after) {
  for (const node of after.nodes) {
    const previous = beforeById.get(node.id);
    if (!sameJson(previous?.properties?.[LOCK_KEY], node.properties?.[LOCK_KEY])) throw refuseLockEdit(node.id);
  }
}

// A node a lock covers stays in the recipe, record for record; nothing new goes under a locked node, in or out of the recipe's order.
function assertNodesKept(beforeOwners, beforeById, afterById, afterOwners) {
  for (const [id, owner] of beforeOwners) {
    const next = afterById.get(id);
    if (!next) throw refusal(id, owner, 'remove it');
    if (!sameNode(beforeById.get(id), next)) throw refusal(id, owner, 'change, move, rename or re-parent it');
  }
  for (const [id, owner] of afterOwners) {
    if (!beforeOwners.has(id)) throw refusal(id, owner, 'put a node under it, or move one under it, which changes the locked part');
  }
}

// Everything a locked node depends on is part of that node, found by one walk from the node:
// - entries (geometries, materials, armatures and the nodes it names) must stay record for record: its geometry and the
//   geometries it cuts with, the materials of those and of its slots, its armature and the bones of it, instancing sources.
//   The strings come from the same scan purge-unused uses, so both features agree on what a record references.
// - pose nodes must not move, hide or disappear: its parents, the nodes its relations, constraints and drivers read, its
//   armature root and bones, and the parents of all of those, and so on down the chain, because a locked part must not move.
const ENTRY_COLLECTIONS = ['geometries', 'materials', 'armatures', 'nodes'];
const ENTRY_NOUNS = { geometries: 'geometry', materials: 'material', armatures: 'armature', nodes: 'node' };
// Free text and fields other rules cover: a label that happens to equal an entry ID is not a reference.
const NON_REFERENCE_KEYS = new Set(['label', 'name', 'description', 'notes', 'text', 'properties', 'relations', 'parent', 'bones']);
const PLACEMENT_FIELDS = ['translation', 'rotation', 'scale', 'pivot', 'parent', 'visible', 'relations', 'billboard'];
const ROUTES = {
  parent: id => `its parent "${id}"`,
  follows: id => `"${id}", which it follows`,
  armature: id => `"${id}", part of its armature`,
  uses: id => `"${id}", which it uses`,
};

function entryIndex(recipe) {
  const index = new Map();
  const add = (key, entry) => {
    if (!index.has(key)) index.set(key, []);
    if (!index.get(key).some(known => known[1] === entry[1])) index.get(key).push(entry);
  };
  for (const collection of ENTRY_COLLECTIONS) {
    for (const record of recipe[collection] ?? []) {
      add(record.id, [collection, record]);
      if (collection === 'nodes' && typeof record.armature === 'string') add(record.armature, [collection, record]);
    }
  }
  return index;
}

// Nodes whose pose a node reads: the targets of its own relations, constraints and drivers.
function followedBy(node, before) {
  const names = (node.relations ?? []).map(relation => relation.to);
  for (const constraint of before.motion?.constraints ?? []) {
    if (constraint.node === node.id) names.push(constraint.target, ...(constraint.targets ?? []).map(entry => entry.target));
  }
  for (const driver of before.motion?.drivers ?? []) {
    if (driver.target?.kind === 'node' && driver.target.id === node.id) names.push(...stringsIn({ ...driver, target: null }));
  }
  return names.filter(name => typeof name === 'string' && name !== node.id);
}

function walkDependencies(start, { beforeOwners, beforeById, before, index }) {
  const entries = [];
  const poseNodes = new Map();
  const seen = new Set([start]);
  const queue = [start];
  const visit = record => {
    if (seen.has(record)) return;
    seen.add(record);
    queue.push(record);
  };
  const addPose = (headId, how) => {
    for (let node = beforeById.get(headId), trail = new Set(); node && !trail.has(node.id); node = beforeById.get(node.parent)) {
      trail.add(node.id);
      if (beforeOwners.has(node.id) || poseNodes.has(node.id)) continue;
      poseNodes.set(node.id, how === 'parent' || node.id === headId ? ROUTES[how](node.id) : `"${node.id}", a parent of "${headId}" that it depends on`);
      visit(node);
    }
  };
  while (queue.length > 0) {
    const record = queue.pop();
    if (beforeById.get(record.id) === record) {
      addPose(record.parent, 'parent');
      for (const name of followedBy(record, before)) addPose(name, 'follows');
    }
    const { id, ...fields } = record;
    for (const text of stringsIn(fields, NON_REFERENCE_KEYS)) {
      for (const [collection, found] of index.get(text) ?? []) {
        if (found === start || (collection === 'nodes' && beforeOwners.has(found.id))) continue;
        if (!entries.some(([, known]) => known === found)) entries.push([collection, found]);
        if (collection === 'nodes') addPose(found.id, typeof found.armature === 'string' ? 'armature' : 'uses');
        else visit(found);
      }
    }
  }
  return { entries, poseNodes };
}

function dependencyWalks(beforeOwners, beforeById, before) {
  const context = { beforeOwners, beforeById, before, index: entryIndex(before) };
  return new Map([...beforeOwners].map(([id, owner]) => [id, { owner, ...walkDependencies(beforeById.get(id), context) }]));
}

function assertEntriesKept(walks, after) {
  const next = Object.fromEntries(ENTRY_COLLECTIONS.map(collection => [collection, recordsById(after[collection] ?? [])]));
  for (const [id, { owner, entries }] of walks) {
    for (const [collection, record] of entries) {
      if (!(collection === 'nodes' ? sameNode : sameJson)(record, next[collection].get(record.id))) {
        throw refusal(id, owner, `change "${id}" through the shared ${ENTRY_NOUNS[collection]} "${record.id}" that it depends on`);
      }
    }
  }
}

function assertPoseKept(walks, beforeById, afterById, before, after) {
  const protectedNodes = new Map();
  for (const [id, { owner, poseNodes }] of walks) {
    for (const [nodeId, route] of poseNodes) if (!protectedNodes.has(nodeId)) protectedNodes.set(nodeId, { id, owner, route });
  }
  if (protectedNodes.size === 0) return;
  const refuse = ({ id, owner, route }) => refusal(id, owner, `move or hide it through ${route}`, `Ask the person to unlock "${owner}", or work on parts outside that group.`);
  for (const [nodeId, locked] of protectedNodes) {
    const previous = beforeById.get(nodeId);
    const next = afterById.get(nodeId);
    if (!next || !sameNode(previous, next, PLACEMENT_FIELDS)) throw refuse(locked);
  }
  const ids = new Set(protectedNodes.keys());
  const previous = referencesTo(before, ids);
  const next = referencesTo(after, ids);
  for (const [nodeId, locked] of protectedNodes) {
    if (!sameJson(previous.get(nodeId), next.get(nodeId))) throw refuse(locked);
  }
}

// Objects outside nodes, geometries and materials that name a locked node in one of their own fields: motion tracks,
// physics bodies, constraints, light parents, and the like. Compared as a list per locked node.
const NODE_SECTIONS = new Set(['nodes', 'geometries', 'materials']);

// A constraint writes its `node` and only reads its `target` and `targets`, so a node that follows a locked one stays free.
const CONSTRAINT_READ_KEYS = ['target', 'targets'];
const isConstraint = value => typeof value.node === 'string' && typeof value.type === 'string';

function collectReferences(value, lockedIds, found) {
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, lockedIds, found);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const fields = Object.entries(value).filter(([key]) => !(isConstraint(value) && CONSTRAINT_READ_KEYS.includes(key))).map(([, item]) => item);
  const mentioned = new Set(fields.filter(item => typeof item === 'string' && lockedIds.has(item)));
  if (mentioned.size > 0) {
    const text = JSON.stringify(value);
    for (const id of mentioned) found.get(id).push(text);
  }
  for (const item of fields) collectReferences(item, lockedIds, found);
}

function referencesTo(recipe, lockedIds) {
  const found = new Map([...lockedIds].map(id => [id, []]));
  for (const [section, value] of Object.entries(recipe)) {
    if (!NODE_SECTIONS.has(section)) collectReferences(value, lockedIds, found);
  }
  for (const list of found.values()) list.sort();
  return found;
}

function assertReferencesKept(beforeOwners, before, after) {
  const lockedIds = new Set(beforeOwners.keys());
  const previous = referencesTo(before, lockedIds);
  const next = referencesTo(after, lockedIds);
  for (const [id, owner] of beforeOwners) {
    if (!sameJson(previous.get(id), next.get(id))) throw refusal(id, owner, `change the motion, physics or another setting that refers to "${id}"`);
  }
}

const hasLockValue = recipe => hasAxisLockValue(recipe) || recipe.nodes.some(node => node.properties && LOCK_KEY in node.properties);

/**
 * Throws when an agent transaction would change what a person locked. The scene calls it, before it publishes anything,
 * with the recipe in place and the recipe the transaction would publish.
 * @param {{ recipe: object }} currentState The scene state in place.
 * @param {{ recipe: object }} stagedState The state the transaction would publish.
 * @param {string} actor Who is calling; only 'agent' is restricted, so any other value is refused as a typo.
 */
export function assertAgentLocks({ recipe: before }, { recipe: after }, actor) {
  if (actor !== AGENT_ACTOR) throw new TypeError(`actor must be 'agent' for an agent call, or left out for a person; got ${JSON.stringify(actor)}.`);
  if (!hasLockValue(before) && !hasLockValue(after)) return;
  const beforeById = recordsById(before.nodes);
  assertLockValuesKept(beforeById, after);
  assertAxisLockValuesKept(beforeById, after);
  const beforeOwners = lockOwners(before.nodes);
  const afterById = recordsById(after.nodes);
  const walks = dependencyWalks(beforeOwners, beforeById, before);
  assertPoseKept(walks, beforeById, afterById, before, after);
  assertNodesKept(beforeOwners, beforeById, afterById, lockOwners(after.nodes));
  assertEntriesKept(walks, after);
  assertReferencesKept(beforeOwners, before, after);
  const protectedIds = new Set([...beforeOwners.keys(), ...[...walks.values()].flatMap(({ poseNodes }) => [...poseNodes.keys()])]);
  snapTransforms(protectedIds, beforeById, afterById);
  assertAxisLocksKept(beforeById, afterById, before, after);
}

// A protected node's transform may differ from the one in place only by solver rounding (the checks above allow that much),
// and each call is compared with the one before it, so the rounding would add up across calls. Writing the old numbers back
// makes the bytes of a protected transform identical after any number of agent calls.
function snapTransforms(ids, beforeById, afterById) {
  for (const id of ids) {
    const previous = beforeById.get(id);
    const next = afterById.get(id);
    for (const field of TOLERANT_FIELDS) {
      if (!sameJson(previous[field], next[field])) next[field] = structuredClone(previous[field]);
    }
  }
}

const ownersByNodeList = new WeakMap();

/** The scene_inspect answer for one node, with `locked: true` when a lock covers it and `lockedBy` when an ancestor holds the lock. Unlocked nodes come back untouched. */
export function withLockFlag(inspected, { nodes }) {
  if (!ownersByNodeList.has(nodes)) ownersByNodeList.set(nodes, nodes.some(ownLock) ? lockOwners(nodes) : new Map());
  const owner = ownersByNodeList.get(nodes).get(inspected.id);
  if (owner === undefined) return inspected;
  return { ...inspected, locked: true, ...(owner === inspected.id ? {} : { lockedBy: owner }) };
}

/**
 * The person's side: lock or unlock nodes (and so everything under them) with one library call. It is a plain edit
 * without the agent marker, so Studio and host code can use it and an agent call cannot.
 * @param {object} scene A scene from createAgentScene.
 * @param {string[]} nodeIds Nodes to lock or unlock.
 * @param {boolean} [locked] true locks, false unlocks.
 * @returns {number} The scene revision after the change.
 */
export function setPartsLocked(scene, nodeIds, locked = true) {
  if (!Array.isArray(nodeIds) || nodeIds.length === 0 || nodeIds.some(id => typeof id !== 'string')) {
    throw new TypeError(`nodeIds must be a non-empty list of node IDs, such as ["door"]; got ${JSON.stringify(nodeIds)}.`);
  }
  if (typeof locked !== 'boolean') throw new TypeError(`locked must be true or false; got ${JSON.stringify(locked)}.`);
  const ids = [...new Set(nodeIds)];
  const { nodes } = scene.inspect({ ids, limit: ids.length });
  const operations = nodes
    .filter(node => (node.properties?.[LOCK_KEY] === true) !== locked)
    .map(node => {
      const { [LOCK_KEY]: removed, ...others } = node.properties ?? {};
      return { type: 'set-node', id: node.id, properties: locked ? { ...others, [LOCK_KEY]: true } : others };
    });
  if (operations.length === 0) return scene.revision;
  scene.apply(operations, { expectedRevision: scene.revision });
  return scene.revision;
}
