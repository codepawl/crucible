import { invalidField } from './field-error.js';

// The revert-operation scene operator (#3887): takes one operation of an earlier batch back and keeps the rest.
// The scene keeps the operations and the starting recipe of its last REVISION_HISTORY_LIMIT batches. The operator builds a
// scratch scene from the recipe before the named batch, applies that batch without the named operation and then every later
// batch in order. The finished scratch recipe replaces the candidate, so scene_apply commits it as one new undoable revision
// through the same lock check as any other edit; a replay that fails refuses the whole call.

let lastSummary = null;
const MAXIMUM_LISTED = 8;

function keptRevisions(entries) {
  return entries.map(entry => entry.revision + 1);
}

function batchEntryOf(history, fields) {
  const { entries, revision: latest } = history;
  const kept = keptRevisions(entries);
  if (kept.length === 0) {
    throw invalidField('revision', fields.revision, 'a revision whose batch is kept, but none is kept yet because nothing has been edited; apply an edit first');
  }
  const revision = fields.revision ?? latest;
  const entry = entries.find(candidate => candidate.revision + 1 === revision);
  if (!Number.isSafeInteger(revision) || !entry) {
    throw invalidField('revision', fields.revision, `one of the kept revisions: ${kept.join(', ')} (only the most recent batches are kept; older ones are dropped), or leave it out for the latest`);
  }
  return entry;
}

function checkIndex(operations, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= operations.length) {
    throw invalidField('index', index, `a whole number from 0 to ${operations.length - 1}, the position of the operation in that batch of ${operations.length}`);
  }
}

function requireOperations(entry, label) {
  if (!Array.isArray(entry.operations)) {
    throw invalidField('revision', label, 'a revision made by scene_apply; this one came from a restore, which keeps no operations, so it cannot be split. Restore the earlier revision instead');
  }
}

function applyBatch(scratch, operations) {
  scratch.apply(operations, { expectedRevision: scratch.revision });
}

function firstFailingOperation(scratch, operations) {
  for (const [position, operation] of operations.entries()) {
    try {
      applyBatch(scratch, [operation]);
    } catch (error) {
      return { position, error };
    }
  }
  return null;
}

function replayRefusal(batch, reverted, failure, error) {
  const which = failure ? `operation ${failure.position} (${batch.operations[failure.position].type})` : 'the batch';
  const cause = (failure?.error ?? error).message;
  return new Error(`Cannot revert operation ${reverted.index} of revision ${reverted.revision}: ${which} of revision ${batch.revision} no longer applies without it, so it depended on it (${cause}). Revert or undo revision ${batch.revision} first, then revert this one.`);
}

function replay(base, batches, reverted, { createScene, limits }) {
  const scratch = createScene(base.snapshot.recipe, limits);
  const replayed = [];
  for (const batch of batches) {
    if (batch.operations.length === 0) continue;
    try {
      applyBatch(scratch, batch.operations);
    } catch (error) {
      const retry = createScene(base.snapshot.recipe, limits);
      throw replayRefusal(batch, reverted, locateFailure(batches, batch, retry), error);
    }
    if (batch.revision !== reverted.revision) replayed.push(...batch.operations.map((operation, index) => `r${batch.revision}#${index} ${operation.type === 'operator' ? operation.name : operation.type}`));
  }
  return { recipe: scratch.exportRecipe(), replayed };
}

function nodeJsonById(recipe) {
  return new Map(recipe.nodes.map(node => [node.id, JSON.stringify(node)]));
}

function differingNodeIds(first, second) {
  const firstById = nodeJsonById(first);
  const secondById = nodeJsonById(second);
  return [...new Set([...firstById.keys(), ...secondById.keys()])].filter(id => firstById.get(id) !== secondById.get(id));
}

function listBounded(items) {
  return items.length > MAXIMUM_LISTED ? `${items.slice(0, MAXIMUM_LISTED).join(', ')} and ${items.length - MAXIMUM_LISTED} more` : items.join(', ');
}

// Nodes that differ from the scene before the revert, apart from those the reverted operation itself changes in its own batch.
function nodesAlsoChanged(before, after, base, fields, history) {
  const whole = replay(base, [{ revision: base.revision + 1, operations: base.operations }], { revision: base.revision + 1, index: fields.index }, history).recipe;
  const without = replay(base, [{ revision: base.revision + 1, operations: base.operations.filter((operation, position) => position !== fields.index) }], { revision: base.revision + 1, index: fields.index }, history).recipe;
  const touched = new Set(differingNodeIds(whole, without));
  return differingNodeIds(before, after).filter(id => !touched.has(id));
}

function refuseNestedRevert(batches) {
  const nested = batches.find(batch => batch.operations.some(operation => operation.type === 'operator' && operation.name === 'revert-operation'));
  if (nested) {
    throw new Error(`Cannot revert here: revision ${nested.revision} holds a revert-operation, which cannot be replayed from the kept history. Restore the revision before it with scene_restore, or revert the newer batch first.`);
  }
}

// A failed batch is atomic and does not say which operation broke, so the same history is replayed one operation at a time.
function locateFailure(batches, failedBatch, scratch) {
  for (const batch of batches) {
    if (batch === failedBatch) return firstFailingOperation(scratch, batch.operations);
    if (batch.operations.length > 0) applyBatch(scratch, batch.operations);
  }
  return null;
}

function replaceRecipe(target, source) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, structuredClone(source));
}

function revertOperation(candidate, fields, context) {
  const { history } = context;
  if (history.batch.length !== 1) {
    throw invalidField('operations', `${history.batch.length} operations`, 'revert-operation alone in its batch, because it replaces the whole scene with the replayed history');
  }
  const base = batchEntryOf(history, fields);
  requireOperations(base, base.revision + 1);
  checkIndex(base.operations, fields.index);
  const reverted = { revision: base.revision + 1, index: fields.index };
  const later = history.entries.filter(entry => entry.revision > base.revision);
  for (const entry of later) requireOperations(entry, entry.revision + 1);
  const kept = base.operations.filter((operation, position) => position !== fields.index);
  refuseNestedRevert([base, ...later].map(entry => ({ revision: entry.revision + 1, operations: entry.operations })));
  const batches = [base, ...later].map((entry, position) => ({ revision: entry.revision + 1, operations: position === 0 ? kept : entry.operations }));
  const { recipe, replayed } = replay(base, batches, reverted, history);
  const alsoChanged = nodesAlsoChanged(candidate, recipe, base, fields, history);
  const survivingMaterials = new Set(recipe.materials.map(material => material.id));
  for (const material of candidate.materials) {
    if (!survivingMaterials.has(material.id)) context.removedMaterials?.add(material.id);
  }
  replaceRecipe(candidate, recipe);
  const type = base.operations[fields.index].type;
  lastSummary = `reverted operation ${fields.index} (${type}) of revision ${reverted.revision}; replayed ${replayed.length} later ${replayed.length === 1 ? 'operation' : 'operations'}${replayed.length ? ` (${listBounded(replayed)})` : ''}; alsoChanged: ${alsoChanged.length ? listBounded(alsoChanged) : 'none'}`;
  return { summary: lastSummary };
}

function reportRevert(working, fields, after) {
  replaceRecipe(working, after);
  return { summary: lastSummary ?? `reverted operation ${fields.index}` };
}

export const REVERT_OPERATORS = Object.freeze({
  'revert-operation': {
    fields: ['revision', 'index'],
    describe: 'takes back one operation of an earlier scene_apply batch and keeps the rest: index is the 0-based position in that batch, revision the revision that batch produced (default the latest); the later batches are replayed on top, and a later operation that needed the reverted one refuses the call and is named. Only the last 4 batches are kept, so revision must be one of them; send it alone',
    run: revertOperation,
    report: reportRevert,
  },
});
