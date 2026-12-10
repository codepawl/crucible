// Finds the materials and geometries of a recipe that nothing points at, and removes them.
// A recipe names its entries by ID in many places (nodes, instances, material graphs, modifiers that name another geometry,
// constraints, motion tracks, asset overrides), so instead of knowing every path this reads every string of the recipe.
// A string equal to an entry ID keeps the entry. That errs toward keeping: an ID that only looks like a reference is kept.

export const PURGEABLE_COLLECTIONS = Object.freeze(['materials', 'geometries']);
// The collections whose own `id` field names the record rather than pointing at another one.
const RECORD_COLLECTIONS = Object.freeze(['materials', 'geometries', 'nodes']);
const MAXIMUM_PASSES = 16;

const NO_KEYS = new Set();

function collectStrings(value, found, skippedKeys = NO_KEYS) {
  if (typeof value === 'string') {
    found.add(value);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (skippedKeys.has(key)) continue;
    if (!Array.isArray(value)) found.add(key);
    collectStrings(child, found, skippedKeys);
  }
}

/** Every string of a value: its values and its keys, the same scan that decides which entries are used. `skippedKeys` leaves out those fields, such as free text. */
export function stringsIn(value, skippedKeys = NO_KEYS) {
  const found = new Set();
  collectStrings(value, found, skippedKeys);
  return found;
}

function referencedStrings(recipe, skippedEntries) {
  const found = new Set();
  for (const [key, value] of Object.entries(recipe)) {
    if (!RECORD_COLLECTIONS.includes(key) || !Array.isArray(value)) {
      collectStrings(value, found);
      continue;
    }
    for (const record of value) {
      if (skippedEntries.has(record)) continue;
      const { id, ...fields } = record;
      collectStrings(fields, found);
    }
  }
  return found;
}

/**
 * The entries nothing references, as `{ materials: [ids], geometries: [ids] }`. An entry only an unused entry points at is
 * unused as well, so this repeats until nothing more is found.
 */
export function findUnusedEntries(recipe) {
  const skipped = new Set();
  const unused = Object.fromEntries(PURGEABLE_COLLECTIONS.map(collection => [collection, []]));
  for (let pass = 0; pass < MAXIMUM_PASSES; pass += 1) {
    const referenced = referencedStrings(recipe, skipped);
    let foundMore = false;
    for (const collection of PURGEABLE_COLLECTIONS) {
      for (const record of recipe[collection] ?? []) {
        if (skipped.has(record) || referenced.has(record.id)) continue;
        skipped.add(record);
        unused[collection].push(record.id);
        foundMore = true;
      }
    }
    if (!foundMore) break;
  }
  return unused;
}

/** Removes the listed entries from the recipe in place. */
export function removeEntries(recipe, ids) {
  for (const collection of PURGEABLE_COLLECTIONS) {
    const removed = new Set(ids[collection]);
    if (removed.size > 0) recipe[collection] = recipe[collection].filter(record => !removed.has(record.id));
  }
}
