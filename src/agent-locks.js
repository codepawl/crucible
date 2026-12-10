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

function refusal(id, owner, wouldDo) {
  return new Error(`${who(id, owner)} by a person, so this call is refused because it would ${wouldDo}. Nothing was changed. Work on other parts, or ask the person to unlock "${owner}".`);
}

function refuseLockEdit(id) {
  return new Error(`"${id}" has a lock setting that only a person sets or clears, so this call is refused. Nothing was changed. Leave properties.locked alone and work on other parts, or ask the person to change the lock.`);
}

const sameJson = (first, second) => JSON.stringify(first) === JSON.stringify(second);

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
    if (!sameJson(beforeById.get(id), next)) throw refusal(id, owner, 'change it, move it, rename it or re-parent it');
  }
  for (const [id, owner] of afterOwners) {
    if (!beforeOwners.has(id)) throw refusal(id, owner, 'put a node under it, or move one under it, which changes the locked part');
  }
}

// A geometry or material that a locked node uses is part of that node, even when other nodes share it.
function assertResourcesKept(beforeOwners, beforeById, before, after) {
  const pairs = [['geometry', 'geometries', 'geometry'], ['material', 'materials', 'material']];
  for (const [field, collection, noun] of pairs) {
    const previous = recordsById(before[collection]);
    const next = recordsById(after[collection]);
    for (const [id, owner] of beforeOwners) {
      const resourceId = beforeById.get(id)[field];
      if (typeof resourceId !== 'string' || !previous.has(resourceId)) continue;
      if (!sameJson(previous.get(resourceId), next.get(resourceId))) {
        throw refusal(id, owner, `change the ${noun} "${resourceId}" that "${id}" uses`);
      }
    }
  }
}

// Objects outside nodes, geometries and materials that name a locked node in one of their own fields: motion tracks,
// physics bodies, constraints, light parents, and the like. Compared as a list per locked node.
const NODE_SECTIONS = new Set(['nodes', 'geometries', 'materials']);

function collectReferences(value, lockedIds, found) {
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, lockedIds, found);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const mentioned = new Set(Object.values(value).filter(item => typeof item === 'string' && lockedIds.has(item)));
  if (mentioned.size > 0) {
    const text = JSON.stringify(value);
    for (const id of mentioned) found.get(id).push(text);
  }
  for (const item of Object.values(value)) collectReferences(item, lockedIds, found);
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

const hasLockValue = recipe => recipe.nodes.some(node => node.properties && LOCK_KEY in node.properties);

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
  const beforeOwners = lockOwners(before.nodes);
  assertNodesKept(beforeOwners, beforeById, recordsById(after.nodes), lockOwners(after.nodes));
  assertResourcesKept(beforeOwners, beforeById, before, after);
  assertReferencesKept(beforeOwners, before, after);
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
