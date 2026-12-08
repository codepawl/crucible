import { describeKind, scalarValue, vectorValue } from './expression.js';
import { matrixValue, readCells, sharedCells } from './field-matrix.js';
import { registerFieldOperator } from './mesh-fields.js';

// The list value of the field language: up to 64 items of one kind (numbers, vectors or matrices), written inside one
// expression. A list is not stored and holds no other list; read it with item or reduce it with listSum, listMin or
// listMax. The 64-node limit of an expression counts every item, so a list is shorter than 64 in practice.
//
//   { "list": [a, b, c] }          items of one kind
//   { "item": [list, index] }      the item at a number expression; the index rounds down and clamps to the list
//   { "listLength": [list] }       a number
//   { "listSum": [list] }  { "listMin": [list] }  { "listMax": [list] }   numbers or vectors, per component

export const MAX_LIST_ITEMS = 64;
const ITEM_KINDS = ['scalar', 'vector', 'matrix'];

function fieldError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function listOperand(value, operator) {
  if (value.kind !== 'list') throw fieldError(`${operator} takes a list, not ${describeKind(value)}; make one with list.`);
  return value;
}

function buildList(items) {
  const [first] = items;
  if (!ITEM_KINDS.includes(first.kind)) throw fieldError(`list holds numbers, vectors or matrices, not ${describeKind(first)}.`);
  const mismatch = items.find(item => item.kind !== first.kind);
  if (mismatch) throw fieldError(`list items must all be one kind: the first is ${describeKind(first)} and another is ${describeKind(mismatch)}.`);
  return { kind: 'list', itemKind: first.kind, items };
}

// The position is read once per element and shared by every part or cell of the picked item, so an index expression is
// not re-evaluated for each of the 3 vector parts or 16 matrix cells (that multiplied the work by 16 per nesting level).
function clampedPosition(indexAt, length) {
  let cachedArgument = -1;
  let cachedPosition = 0;
  return argument => {
    if (argument === cachedArgument) return cachedPosition;
    const position = Math.floor(indexAt(argument));
    cachedPosition = Number.isNaN(position) ? 0 : Math.min(length - 1, Math.max(0, position));
    cachedArgument = argument;
    return cachedPosition;
  };
}

function buildItem([list, index]) {
  const { items, itemKind } = listOperand(list, 'item');
  if (index.kind !== 'scalar') throw fieldError(`item index needs a number, not ${describeKind(index)}.`);
  const positionAt = clampedPosition(index.evaluate, items.length);
  const pick = (read, slot) => argument => read(items[positionAt(argument)], slot)(argument);
  if (itemKind === 'scalar') return scalarValue(pick(item => item.evaluate));
  if (itemKind === 'vector') return vectorValue(...[0, 1, 2].map(slot => pick((item, part) => item.parts[part], slot)));
  return matrixValue(sharedCells(16, argument => readCells(items[positionAt(argument)].cells, argument)));
}

function buildLength([list]) {
  const { items } = listOperand(list, 'listLength');
  return scalarValue(() => items.length);
}

function foldOperator(name, combine) {
  return ([list]) => {
    const { items, itemKind } = listOperand(list, name);
    if (itemKind === 'matrix') throw fieldError(`${name} takes numbers and vectors, not a matrix; use matmul.`);
    const partsOfItem = item => (item.kind === 'vector' ? item.parts : [item.evaluate]);
    const columns = items.map(partsOfItem);
    const fold = slot => argument => columns.slice(1).reduce((total, parts) => combine(total, parts[slot](argument)), columns[0][slot](argument));
    return itemKind === 'scalar' ? scalarValue(fold(0)) : vectorValue(fold(0), fold(1), fold(2));
  };
}

export const LIST_OPERATORS = Object.freeze({
  list: { min: 1, max: MAX_LIST_ITEMS, build: buildList },
  item: { min: 2, max: 2, build: buildItem },
  listLength: { min: 1, max: 1, build: buildLength },
  listSum: { min: 1, max: 1, build: foldOperator('listSum', (total, next) => total + next) },
  listMin: { min: 1, max: 1, build: foldOperator('listMin', Math.min) },
  listMax: { min: 1, max: 1, build: foldOperator('listMax', Math.max) },
});

for (const [name, operator] of Object.entries(LIST_OPERATORS)) registerFieldOperator(name, operator);
