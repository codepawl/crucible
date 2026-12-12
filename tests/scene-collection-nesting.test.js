// Nested collections (issue 3752): a collection may name a parent, and a hidden parent hides what its children hold.
import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { hiddenCollectionIds, MAXIMUM_COLLECTION_DEPTH, normalizeCollections } from '../src/scene-collections.js';

function recipe(collections) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'finish', color: [0.2, 0.4, 0.6], emission: 0 }],
    nodes: [
      { id: 'lamp', geometry: 'box', material: 'finish', collections: ['small'] },
      { id: 'crate', geometry: 'box', material: 'finish', translation: [2, 0, 0], collections: ['props'] },
      { id: 'floor', geometry: 'box', material: 'finish', translation: [0, -1, 0], collections: ['set'] },
    ],
    collections,
    camera: { eye: [4, 3, 5], target: [0, 0, 0] },
  };
}

const NESTED = [{ id: 'set' }, { id: 'props', parent: 'set' }, { id: 'small', parent: 'props' }];

function hiddenNames(scene) {
  return scene.parts.filter(part => part.visibility?.visible === false).map(part => part.name).sort();
}

function chain(length) {
  return Array.from({ length }, (_, index) => (index === 0 ? { id: 'c0' } : { id: `c${index}`, parent: `c${index - 1}` }));
}

test('a hidden parent hides the members of every collection below it', () => {
  const hiddenTop = NESTED.map(record => (record.id === 'set' ? { ...record, visible: false } : record));
  assert.deepEqual(hiddenNames(createAgentScene(recipe(hiddenTop))), ['crate', 'floor', 'lamp']);
});

test('a hidden middle collection hides itself and its children but not its parent', () => {
  const hiddenMiddle = NESTED.map(record => (record.id === 'props' ? { ...record, visible: false } : record));
  assert.deepEqual(hiddenNames(createAgentScene(recipe(hiddenMiddle))), ['crate', 'lamp']);
});

test('a hidden child leaves its parent and the parent members shown', () => {
  const hiddenChild = NESTED.map(record => (record.id === 'small' ? { ...record, visible: false } : record));
  assert.deepEqual(hiddenNames(createAgentScene(recipe(hiddenChild))), ['lamp']);
});

test('set-collections can hide a parent later and show it again', () => {
  const scene = createAgentScene(recipe(NESTED));
  assert.deepEqual(hiddenNames(scene), []);
  scene.apply([{ type: 'set-collections', collections: [{ id: 'set', visible: false }, ...NESTED.slice(1)] }], { expectedRevision: scene.revision });
  assert.deepEqual(hiddenNames(scene), ['crate', 'floor', 'lamp']);
  scene.apply([{ type: 'set-collections', collections: NESTED }], { expectedRevision: scene.revision });
  assert.deepEqual(hiddenNames(scene), []);
});

test('hiddenCollectionIds lists own and inherited hidden collections', () => {
  const list = [{ id: 'a', visible: false }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'b' }, { id: 'd' }];
  assert.deepEqual([...hiddenCollectionIds(list)].sort(), ['a', 'b', 'c']);
});

test('the parent field exports and reads back unchanged', () => {
  const exported = createAgentScene(recipe(NESTED)).exportRecipe();
  assert.deepEqual(exported.collections, NESTED);
});

test('an unknown parent is refused and names the collection and the parent', () => {
  assert.throws(() => normalizeCollections([{ id: 'props', parent: 'ghost' }, { id: 'set' }], []), /collections\.props\.parent.*ghost/s);
});

test('a collection that names itself or loops back is refused with the loop named', () => {
  assert.throws(() => normalizeCollections([{ id: 'a', parent: 'a' }], []), /collections\.a\.parent.*a > a/s);
  assert.throws(() => normalizeCollections([{ id: 'a', parent: 'b' }, { id: 'b', parent: 'c' }, { id: 'c', parent: 'a' }], []), /a > b > c > a/);
});

test('nesting is allowed to the limit and refused one level past it', () => {
  assert.equal(MAXIMUM_COLLECTION_DEPTH, 8);
  assert.equal(normalizeCollections(chain(8), []).length, 8);
  assert.throws(() => normalizeCollections(chain(9), []), /collections\.c8\.parent.*at most 8 levels/s);
});

test('a parent that is not a string is refused', () => {
  assert.throws(() => normalizeCollections([{ id: 'a', parent: 3 }], []), TypeError);
});

test('a recipe without parent normalizes and hides exactly as before', () => {
  const flat = [{ id: 'set', label: 'Set', visible: false }, { id: 'props' }, { id: 'small' }];
  const normalized = normalizeCollections(flat, []);
  assert.equal(JSON.stringify(normalized), JSON.stringify(flat));
  assert.equal(normalized.some(record => Object.hasOwn(record, 'parent')), false);
  assert.deepEqual(hiddenNames(createAgentScene(recipe(flat))), ['floor']);
});

test('parent null clears the parent like leaving the key out', () => {
  const normalized = normalizeCollections([{ id: 'a' }, { id: 'b', parent: null }], []);
  assert.deepEqual(normalized, [{ id: 'a' }, { id: 'b' }]);
  assert.equal(Object.hasOwn(normalized[1], 'parent'), false);
});

test('a loop longer than the depth limit is reported as a loop with the printed chain capped', () => {
  const ring = Array.from({ length: 12 }, (_, index) => ({ id: `r${index}`, parent: `r${(index + 1) % 12}` }));
  assert.throws(() => normalizeCollections(ring, []), error => /does not return/.test(error.message) && !/at most 8 levels/.test(error.message) && /r0 > r1 > r2 > r3 > r4 > r5 > r6 > r7 > r8 > r9 > \.\.\./.test(error.message));
  const short = Array.from({ length: 9 }, (_, index) => ({ id: `s${index}`, parent: `s${(index + 1) % 9}` }));
  assert.throws(() => normalizeCollections(short, []), /s0 > s1 > .* > s0\)/s);
});

test('a hidden top collection hides a member at the bottom of an 8 level chain, and showing it restores', () => {
  const levels = chain(MAXIMUM_COLLECTION_DEPTH);
  const deepRecipe = recipe(levels);
  deepRecipe.nodes[0].collections = ['c7'];
  delete deepRecipe.nodes[1].collections;
  delete deepRecipe.nodes[2].collections;
  const scene = createAgentScene(deepRecipe);
  assert.deepEqual(hiddenNames(scene), []);
  scene.apply([{ type: 'set-collections', collections: levels.map(record => (record.id === 'c0' ? { ...record, visible: false } : record)) }], { expectedRevision: scene.revision });
  assert.deepEqual(hiddenNames(scene), ['lamp']);
  scene.apply([{ type: 'set-collections', collections: levels }], { expectedRevision: scene.revision });
  assert.deepEqual(hiddenNames(scene), []);
});
