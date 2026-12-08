// Collections: named sets of nodes that are shown or hidden together, like the groups of a 3D editor's outliner. A node lists the
// collections it belongs to in `collections`; the recipe lists the collections in `collections` with a `visible` flag.
// A node is hidden when any of its collections is hidden, and so is everything under it. Membership does not move a node.
import { invalidField } from './field-error.js';

export const MAXIMUM_COLLECTIONS = 32;
export const MAXIMUM_NODE_COLLECTIONS = 4;
const COLLECTION_FIELDS = ['id', 'label', 'visible'];
const MAXIMUM_ID_LENGTH = 64;
const MAXIMUM_LABEL_LENGTH = 128;

function collectionId(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAXIMUM_ID_LENGTH) {
    throw invalidField(field, value, `a collection ID of 1 to ${MAXIMUM_ID_LENGTH} characters, such as "props"`, TypeError);
  }
  return value;
}

/** A node's `collections` field as a list of distinct IDs; null or an empty list returns undefined, which removes the field. */
export function normalizeNodeCollections(value) {
  if (value === null) return undefined;
  if (!Array.isArray(value) || value.length > MAXIMUM_NODE_COLLECTIONS) {
    throw invalidField('collections', value, `a list of at most ${MAXIMUM_NODE_COLLECTIONS} collection IDs, such as ["props"], or null to leave every collection`, TypeError);
  }
  const ids = value.map(id => collectionId(id, 'collections'));
  if (new Set(ids).size !== ids.length) throw invalidField('collections', value, 'a list without repeated collection IDs', TypeError);
  return ids.length === 0 ? undefined : ids;
}

function normalizeCollection(record, index) {
  const field = `collections[${index}]`;
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw invalidField(field, record, 'an object such as { "id": "props", "visible": false }', TypeError);
  }
  const unknown = Object.keys(record).find(key => !COLLECTION_FIELDS.includes(key));
  if (unknown !== undefined) throw invalidField(`${field}.${unknown}`, record[unknown], `one of the fields ${COLLECTION_FIELDS.join(', ')}; remove ${unknown}`, TypeError);
  const result = { id: collectionId(record.id, `${field}.id`) };
  if (record.label !== undefined) {
    if (typeof record.label !== 'string' || record.label.length > MAXIMUM_LABEL_LENGTH) {
      throw invalidField(`${field}.label`, record.label, `a string of at most ${MAXIMUM_LABEL_LENGTH} characters`, TypeError);
    }
    result.label = record.label;
  }
  if (record.visible !== undefined) {
    if (typeof record.visible !== 'boolean') throw invalidField(`${field}.visible`, record.visible, 'true or false', TypeError);
    result.visible = record.visible;
  }
  return result;
}

/** Sets or removes a normalized node's collections field. */
export function applyNodeCollections(node, value) {
  const ids = normalizeNodeCollections(value);
  if (ids === undefined) delete node.collections;
  else node.collections = ids;
}

/** Replaces the recipe's collections with the checked list, or removes the field when none remain. */
export function applyRecipeCollections(recipe) {
  const records = normalizeCollections(recipe.collections, recipe.nodes);
  if (records === null) delete recipe.collections;
  else recipe.collections = records;
}

/** The recipe's collections as plain records, checked against the nodes that join them; null or an empty list returns null. */
export function normalizeCollections(collections, nodes) {
  if (collections === null || collections === undefined) collections = [];
  if (!Array.isArray(collections) || collections.length > MAXIMUM_COLLECTIONS) {
    throw invalidField('collections', collections, `a list of at most ${MAXIMUM_COLLECTIONS} collections, such as [{ "id": "props" }], or null to clear them`, TypeError);
  }
  const records = collections.map(normalizeCollection);
  const known = new Set(records.map(record => record.id));
  if (known.size !== records.length) throw invalidField('collections', collections, 'collections with distinct IDs', TypeError);
  for (const node of nodes) {
    const unknown = (node.collections ?? []).find(id => !known.has(id));
    if (unknown !== undefined) {
      throw invalidField(`nodes.${node.id}.collections`, unknown, `an ID from the recipe collections (${[...known].slice(0, 8).join(', ') || 'none defined yet'}); send set-collections first, or remove the ID from the node`);
    }
  }
  return records.length === 0 ? null : records;
}
