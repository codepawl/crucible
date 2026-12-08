// Collections (issue 3752): named node sets shown or hidden together through set-collections and a node's collections field.
import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';

function recipe(overrides = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'finish', color: [0.2, 0.4, 0.6], emission: 0 }],
    nodes: [
      { id: 'props' },
      { id: 'lamp', parent: 'props', geometry: 'box', material: 'finish', collections: ['clutter'] },
      { id: 'crate', geometry: 'box', material: 'finish', translation: [2, 0, 0], collections: ['clutter', 'set'] },
      { id: 'floor', geometry: 'box', material: 'finish', translation: [0, -1, 0], collections: ['set'] },
    ],
    collections: [{ id: 'clutter', label: 'Clutter' }, { id: 'set' }],
    camera: { eye: [4, 3, 5], target: [0, 0, 0] },
    ...overrides,
  };
}

function hiddenNames(scene) {
  return scene.parts.filter(part => part.visibility?.visible === false).map(part => part.name).sort();
}

function apply(scene, operations) {
  return scene.apply(operations, { expectedRevision: scene.revision });
}

test('a hidden collection hides its member nodes and keeps the others', () => {
  const scene = createAgentScene(recipe({ collections: [{ id: 'clutter', visible: false }, { id: 'set' }] }));
  assert.deepEqual(hiddenNames(scene), ['crate', 'lamp']);
});

test('set-collections toggles a collection and a null clears every collection', () => {
  assert.ok(AGENT_SCENE_CAPABILITIES.operations.includes('set-collections'));
  const scene = createAgentScene(recipe());
  assert.deepEqual(hiddenNames(scene), []);
  apply(scene, [{ type: 'set-collections', collections: [{ id: 'clutter', visible: false }, { id: 'set' }] }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'lamp']);
  apply(scene, [{ type: 'set-collections', collections: [{ id: 'clutter' }, { id: 'set', visible: false }] }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'floor']);
  apply(scene, [{ type: 'set-node', id: 'crate', collections: null }, { type: 'set-collections', collections: [{ id: 'clutter' }, { id: 'set' }] }]);
  assert.deepEqual(hiddenNames(scene), []);
});

test('an empty collections list on a node leaves every collection, so hiding them no longer hides it', () => {
  const scene = createAgentScene(recipe({ collections: [{ id: 'clutter', visible: false }, { id: 'set' }] }));
  apply(scene, [{ type: 'set-node', id: 'crate', collections: [] }]);
  assert.deepEqual(hiddenNames(scene), ['lamp']);
  assert.equal(Object.hasOwn(scene.exportRecipe().nodes.find(node => node.id === 'crate'), 'collections'), false);
});

test('a hidden collection on a group hides the children under it', () => {
  const scene = createAgentScene(recipe());
  apply(scene, [{ type: 'set-node', id: 'props', collections: ['set'] }, { type: 'set-collections', collections: [{ id: 'clutter' }, { id: 'set', visible: false }] }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'floor', 'lamp']);
});

test('collections refuse unknown IDs, repeats and too many members with the fix', () => {
  const scene = createAgentScene(recipe());
  assert.throws(() => apply(scene, [{ type: 'set-node', id: 'floor', collections: ['missing'] }]), /missing.*set-collections/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: [{ id: 'set' }] }]), /clutter/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: [{ id: 'set' }, { id: 'set' }] }]), /distinct IDs/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: [{ id: 'set', hidden: true }] }]), /one of the fields id, label, visible/);
  assert.throws(() => apply(scene, [{ type: 'set-node', id: 'floor', collections: ['a', 'b', 'c', 'd', 'e'] }]), /at most 4/);
});

test('collections round trip through the exported recipe', () => {
  const scene = createAgentScene(recipe());
  const exported = scene.exportRecipe();
  assert.deepEqual(exported.collections, [{ id: 'clutter', label: 'Clutter' }, { id: 'set' }]);
  assert.deepEqual(exported.nodes.find(node => node.id === 'crate').collections, ['clutter', 'set']);
  assert.deepEqual(hiddenNames(createAgentScene(exported)), []);
});

test('a lone set-node adds a node to a hidden collection and null brings it back', () => {
  const scene = createAgentScene(recipe({ collections: [{ id: 'clutter', visible: false }, { id: 'set' }] }));
  assert.deepEqual(hiddenNames(scene), ['crate', 'lamp']);
  apply(scene, [{ type: 'set-node', id: 'floor', collections: ['clutter'] }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'floor', 'lamp']);
  apply(scene, [{ type: 'set-node', id: 'floor', collections: null }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'lamp']);
  apply(scene, [{ type: 'add-node', node: { id: 'extra', geometry: 'box', material: 'finish', collections: ['clutter'] } }]);
  assert.deepEqual(hiddenNames(scene), ['crate', 'extra', 'lamp']);
});

test('scene_inspect lists the collections a node joins', () => {
  const scene = createAgentScene(recipe());
  const crate = scene.inspect().nodes.find(node => node.id === 'crate');
  assert.deepEqual(crate.collections, ['clutter', 'set']);
  assert.equal(Object.hasOwn(scene.inspect().nodes.find(node => node.id === 'props'), 'collections'), false);
});

test('collection records refuse a bad visible, label, repeat and shape', () => {
  const scene = createAgentScene(recipe());
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: [{ id: 'set', visible: 'no' }] }]), /visible/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: [{ id: 'set', label: 7 }] }]), /label/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: ['set'] }]), /an object such as/);
  assert.throws(() => apply(scene, [{ type: 'set-collections', collections: 'set' }]), /list of at most 32/);
  assert.throws(() => apply(scene, [{ type: 'set-node', id: 'floor', collections: ['set', 'set'] }]), /repeated/);
  assert.throws(() => apply(scene, [{ type: 'set-node', id: 'floor', collections: [''] }]), /collection ID/);
});
