import { invalidField } from './field-error.js';
import { PART_BYTE_CAP, canonicalJson, extractPart, insertPart } from './part-library.js';

// The extract-part and insert-part scene operators (#3895). The operator answer is one text line, so extract-part puts the part
// as JSON at the end of that line; the scene is not changed. insert-part takes that JSON object as its `part` field.

function extractPartOperator(recipe, fields) {
  if (typeof fields.node !== 'string') {
    throw invalidField('extract-part.node', fields.node, 'the ID of the node to keep as a part, such as "wheel"', TypeError);
  }
  const part = extractPart(recipe, fields.node, { name: fields.partName });
  const json = canonicalJson(part);
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > PART_BYTE_CAP) {
    throw invalidField('extract-part.node', fields.node, `a part of at most ${PART_BYTE_CAP} bytes of JSON, but "${fields.node}" with its children and entries is ${bytes}; pick a smaller part, or call extractPart from src/part-library.js in code, which has no size cap`);
  }
  const { counts } = part;
  return { summary: `extracted part ${part.id} "${part.name}" (${counts.nodes} nodes, ${counts.geometries} geometries, ${counts.materials} materials, ${bytes} bytes; the scene content is unchanged, but this call still counts as one revision) part=${json}` };
}

function insertPartOperator(recipe, fields) {
  if (fields.part === null || typeof fields.part !== 'object' || Array.isArray(fields.part)) {
    throw invalidField('insert-part.part', fields.part, 'the part object that extract-part returned', TypeError);
  }
  const bytes = new TextEncoder().encode(canonicalJson(fields.part)).length;
  if (bytes > PART_BYTE_CAP) {
    throw invalidField('insert-part.part', `${bytes} bytes`, `a part of at most ${PART_BYTE_CAP} bytes of JSON`, RangeError);
  }
  const added = insertPart(recipe, fields.part, { at: fields.at, idPrefix: fields.idPrefix });
  const reused = added.reused.length > 0 ? `; reused ${added.reused.join(', ')}` : '';
  return { summary: `inserted part ${fields.part.id} as ${added.root} (${added.nodes.length} nodes, ${added.geometries.length} geometries, ${added.materials.length} materials added${reused})` };
}

export const PART_OPERATORS = Object.freeze({
  'extract-part': {
    fields: ['node', 'partName'],
    describe: 'returns the node and its children as a self-contained part (JSON at the end of the answer, with a stable content id, at most 32768 bytes) and leaves the scene content unchanged (the call still counts as one revision); the scene keeps its locks and its motion, so a part that a motion track, physics or another section names, that names a node outside itself or that has a rig is refused; locks are not kept in the part',
    run: extractPartOperator,
  },
  'insert-part': {
    fields: ['part', 'at', 'idPrefix'],
    describe: 'adds a part from extract-part as new nodes with every ID renamed so none collides (idPrefix, then <id>-2 when taken); geometries and materials equal to existing ones are reused; at [x, y, z] places the root (its own rotation and scale stay); existing nodes are not touched',
    run: insertPartOperator,
  },
});
