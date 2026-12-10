import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { loadAgentSceneModules } from '../src/agent-scene-modules.js';
import { runOperator, OPERATOR_CAPABILITIES } from '../src/agent-operators.js';
import { PART_BYTE_CAP, assertPart, canonicalJson, extractPart, insertPart, sha256Hex } from '../src/part-library.js';

function wheelScene(extra = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'tire-shape', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: ['rubber', 'steel'] },
      { id: 'hub-shape', type: 'sphere' },
      { id: 'spare-shape', type: 'box' },
    ],
    materials: [
      { id: 'rubber', color: [0.1, 0.1, 0.1] },
      { id: 'steel', color: [0.7, 0.7, 0.8] },
      { id: 'paint', color: [1, 0, 0] },
    ],
    nodes: [
      { id: 'ground', geometry: 'spare-shape', material: 'paint' },
      { id: 'wheel', parent: 'ground', translation: [5, 1, 0], rotation: [0, 1, 0, 0], scale: [2, 2, 2], properties: { locked: true, lockedAxes: { translation: 'x' }, weight: 3 } },
      { id: 'tire', parent: 'wheel', geometry: 'tire-shape', material: 'rubber', translation: [0, 0.5, 0] },
      { id: 'hub', parent: 'wheel', geometry: 'hub-shape', material: 'steel', translation: [0.2, 0, 0] },
      { id: 'other', geometry: 'spare-shape', material: 'paint', translation: [9, 0, 0] },
    ],
    ...extra,
  };
}

const sceneOf = async recipe => {
  await loadAgentSceneModules(recipe);
  return createAgentScene(recipe);
};

const ids = records => records.map(record => record.id);

test('the hash helper equals the platform SHA-256', () => {
  for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'tạo 🙂'.repeat(40)]) {
    assert.equal(sha256Hex(text), createHash('sha256').update(text).digest('hex'));
  }
});

test('the closure is exact: the subtree, its slot materials and geometries, and nothing else', () => {
  const part = extractPart(wheelScene(), 'wheel');
  assert.deepEqual(ids(part.nodes), ['wheel', 'tire', 'hub']);
  assert.deepEqual(ids(part.geometries), ['hub-shape', 'tire-shape']);
  assert.deepEqual(ids(part.materials), ['rubber', 'steel']);
  assert.deepEqual(part.counts, { nodes: 3, geometries: 2, materials: 2 });
  assert.equal(part.name, 'wheel');
  assert.equal(part.version, 1);
  assert.match(part.id, /^part-[0-9a-f]{16}$/);
});

test('the root sits at the origin of its own frame and keeps rotation and scale; children keep their local transform', () => {
  const [root, tire] = extractPart(wheelScene(), 'wheel').nodes;
  assert.deepEqual(root.translation, [0, 0, 0]);
  assert.deepEqual(root.scale, [2, 2, 2]);
  assert.deepEqual(root.rotation, [0, 1, 0, 0]);
  assert.equal(root.parent, undefined);
  assert.deepEqual(tire.translation, [0, 0.5, 0]);
  assert.equal(tire.parent, 'wheel');
});

test('the id ignores key order and name, and holds across two extractions', () => {
  const recipe = wheelScene();
  const first = extractPart(recipe, 'wheel');
  const shuffled = structuredClone(recipe);
  shuffled.materials = shuffled.materials.map(material => Object.fromEntries(Object.entries(material).reverse()));
  shuffled.nodes = shuffled.nodes.map(node => Object.fromEntries(Object.entries(node).reverse()));
  assert.equal(extractPart(shuffled, 'wheel').id, first.id);
  assert.equal(extractPart(recipe, 'wheel', { name: 'front wheel' }).id, first.id);
});

test('the id changes when a material value changes', () => {
  const recipe = wheelScene();
  const before = extractPart(recipe, 'wheel').id;
  recipe.materials[0].color = [0.2, 0.1, 0.1];
  assert.notEqual(extractPart(recipe, 'wheel').id, before);
});

test('a lock stays in the scene: the part carries no locked or lockedAxes, but keeps other properties', () => {
  const [root] = extractPart(wheelScene(), 'wheel').nodes;
  assert.deepEqual(root.properties, { weight: 3 });
  const lockedOnly = wheelScene();
  lockedOnly.nodes[1].properties = { locked: true };
  assert.equal('properties' in extractPart(lockedOnly, 'wheel').nodes[0], false);
});

test('each kind of dependency that cannot travel is refused with the fix', () => {
  const relation = wheelScene();
  relation.nodes[2].relations = [{ kind: 'attach', to: 'other', side: '+x' }];
  assert.throws(() => extractPart(relation, 'wheel'), /"tire" names the node "other" outside it/);
  const rig = wheelScene();
  rig.nodes[2].skin = { armature: 'rig' };
  assert.throws(() => extractPart(rig, 'wheel'), /skin or armature/);
  const motion = wheelScene({ motion: { duration: 1, tracks: [{ kind: 'node', id: 'hub', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }] }] } });
  assert.throws(() => extractPart(motion, 'wheel'), /"motion" names "hub"/);
  const animatedMaterial = wheelScene({ motion: { duration: 1, tracks: [{ kind: 'material', id: 'steel', property: 'roughness', keyframes: [{ time: 0, value: 0.1 }, { time: 1, value: 0.9 }] }] } });
  assert.throws(() => extractPart(animatedMaterial, 'wheel'), /"motion" names "steel"/);
  const cutter = wheelScene();
  cutter.geometries[0].cutterNode = 'other';
  assert.throws(() => extractPart(cutter, 'wheel'), /geometries "tire-shape" names "other" outside it/);
  const remote = wheelScene();
  remote.materials[0].map = 'https://example.com/rubber.png';
  assert.throws(() => extractPart(remote, 'wheel'), /no URLs|remote addresses/);
  assert.throws(() => extractPart(wheelScene(), 'missing'), /ID of an existing node/);
});

test('a motion track on a node outside the part does not block it, and collections are left behind', () => {
  const recipe = wheelScene({
    motion: { duration: 1, tracks: [{ kind: 'node', id: 'other', property: 'translation', keyframes: [{ time: 0, value: [9, 0, 0] }, { time: 1, value: [8, 0, 0] }] }] },
  });
  assert.equal(extractPart(recipe, 'wheel').counts.nodes, 3);
});

test('insert renames every ID without collisions across kinds, and leaves existing records alone', () => {
  const part = extractPart(wheelScene(), 'wheel');
  const target = wheelScene();
  target.geometries.push({ id: 'wheel', type: 'box' });
  target.materials.push({ id: 'hub', color: [0, 1, 0] });
  const original = structuredClone(target);
  const added = insertPart(target, part);
  assert.deepEqual(target.nodes.slice(0, original.nodes.length), original.nodes);
  assert.deepEqual(target.materials.slice(0, original.materials.length), original.materials);
  assert.equal(added.nodes.length, 3);
  const everyId = [...target.nodes, ...target.geometries, ...target.materials].map(record => record.id);
  const taken = new Set([...original.nodes, ...original.geometries, ...original.materials].map(record => record.id));
  for (const nodeId of added.nodes) assert.equal(taken.has(nodeId), false, `${nodeId} collides`);
  for (const entryId of [...added.geometries, ...added.materials]) assert.equal(taken.has(entryId), false, `${entryId} collides`);
  assert.equal(everyId.filter(id => added.nodes.includes(id)).length, 3);
  const inserted = new Map(target.nodes.map(node => [node.id, node]));
  assert.equal(inserted.get(added.root).parent, undefined);
  const tire = target.nodes.find(node => node.id === added.nodes[1]);
  assert.equal(tire.parent, added.root);
  assert.ok(target.geometries.some(geometry => geometry.id === tire.geometry));
  assert.ok(target.materials.some(material => material.id === tire.material));
});

test('idPrefix, at, and kept rotation and scale', () => {
  const part = extractPart(wheelScene(), 'wheel');
  const target = { format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] };
  const added = insertPart(target, part, { idPrefix: 'left-', at: [3, 0, -1] });
  assert.equal(added.root, 'left-wheel');
  const root = target.nodes[0];
  assert.deepEqual(root.translation, [3, 0, -1]);
  assert.deepEqual(root.scale, [2, 2, 2]);
  assert.deepEqual(root.rotation, [0, 1, 0, 0]);
  assert.throws(() => insertPart(target, part, { at: [1, 2] }), /insert-part\.at/);
  assert.throws(() => insertPart(target, part, { idPrefix: 'a b' }), /idPrefix/);
});

test('identical entries are reused instead of duplicated; different ones are added', () => {
  const part = extractPart(wheelScene(), 'wheel');
  const target = wheelScene();
  target.geometries.find(geometry => geometry.id === 'hub-shape').type = 'cylinder';
  const added = insertPart(target, part, { idPrefix: 'b-' });
  assert.deepEqual(added.materials, []);
  assert.deepEqual(added.reused.sort(), ['rubber', 'steel', 'tire-shape']);
  assert.equal(target.materials.length, 3);
  assert.deepEqual(added.geometries.length, 1);
  const twin = insertPart(target, part, { idPrefix: 'c-' });
  assert.deepEqual(twin.geometries.length, 0);
  assert.equal(target.nodes.find(node => node.id === 'c-tire').material, 'rubber');
});

test('the round trip is exact: extract, insert into an empty scene, extract again gives the same id and bytes', () => {
  const part = extractPart(wheelScene(), 'wheel', { name: 'wheel' });
  const empty = { format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] };
  insertPart(empty, part, { at: [4, 4, 4] });
  const again = extractPart(empty, 'wheel');
  assert.equal(again.id, part.id);
  assert.equal(canonicalJson(again), canonicalJson(part));
});

test('an inserted part builds the same geometry bytes as the original subtree', async () => {
  const recipe = wheelScene();
  const part = extractPart(recipe, 'wheel');
  const target = { format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] };
  insertPart(target, part, { idPrefix: 'copy-' });
  const original = await sceneOf(recipe);
  const copy = await sceneOf(target);
  const fingerprint = (scene, name) => {
    const { positions } = scene.parts.find(entry => entry.name === name).geometry;
    return createHash('sha256').update(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength)).digest('hex');
  };
  for (const name of ['tire', 'hub']) assert.equal(fingerprint(copy, `copy-${name}`), fingerprint(original, name));
});

test('assertPart refuses a part whose content was changed, with unknown fields and with URLs', () => {
  const part = extractPart(wheelScene(), 'wheel');
  const edited = structuredClone(part);
  edited.materials[0].color = [1, 1, 1];
  assert.throws(() => assertPart(edited), /part\.id.*extract it again/s);
  assert.throws(() => assertPart({ ...part, script: 'x' }), /part\.script/);
  assert.throws(() => assertPart({ ...part, version: 2 }), /version 1/);
  assert.throws(() => assertPart('nope'), /part object/);
});

const operate = (scene, operation) => {
  const before = scene.exportRecipe();
  const operations = [{ type: 'operator', ...operation }];
  scene.apply(operations, { expectedRevision: scene.inspect().revision });
  return describeApplication(before, scene.exportRecipe(), operations);
};

test('extract-part answers with the part JSON and changes nothing; insert-part takes it back', async () => {
  const source = await sceneOf(wheelScene());
  const revision = source.revision;
  const recipeBefore = JSON.stringify(source.exportRecipe());
  const report = operate(source, { name: 'extract-part', node: 'wheel', partName: 'front wheel' });
  assert.equal(JSON.stringify(source.exportRecipe()), recipeBefore);
  assert.ok(source.revision >= revision);
  const line = JSON.stringify(report);
  const match = /part=(\{.*\})/.exec(JSON.parse(line).results?.[0]?.changed ?? line.replaceAll('\\"', '"'));
  assert.ok(match, 'the answer carries part=<json>');
  const part = JSON.parse(match[1]);
  assert.equal(part.id, extractPart(source.exportRecipe(), "wheel").id);
  const target = await sceneOf({ format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] });
  operate(target, { name: 'insert-part', part, at: [1, 0, 0], idPrefix: 'p-' });
  assert.equal(target.exportRecipe().nodes[0].id, 'p-wheel');
  assert.equal(extractPart(target.exportRecipe(), 'p-wheel').counts.nodes, 3);
});

test('extract-part refuses a part over the byte cap and says the cap', () => {
  const recipe = wheelScene();
  recipe.nodes[1].properties = { weight: 'x'.repeat(PART_BYTE_CAP) };
  assert.throws(() => runOperator(recipe, { type: 'operator', name: 'extract-part', node: 'wheel' }), new RegExp(`at most ${PART_BYTE_CAP} bytes`));
  assert.throws(() => runOperator(wheelScene(), { type: 'operator', name: 'insert-part', part: 'x' }), /insert-part\.part/);
  assert.throws(() => runOperator(wheelScene(), { type: 'operator', name: 'extract-part' }), /extract-part\.node/);
});

test('both operators are listed with their fields', () => {
  assert.match(OPERATOR_CAPABILITIES['extract-part'], /^\{ node, partName \}/);
  assert.match(OPERATOR_CAPABILITIES['insert-part'], /^\{ part, at, idPrefix \}/);
});

test('an agent inserting a part never alters a locked part, and undo restores the bytes', async () => {
  const scene = await sceneOf(wheelScene());
  const part = extractPart(wheelScene(), 'wheel');
  const before = JSON.stringify(scene.exportRecipe());
  const revisionBefore = scene.inspect().revision;
  scene.apply([{ type: 'operator', name: 'insert-part', part, idPrefix: 'copy-', at: [0, 0, 5] }], { expectedRevision: scene.inspect().revision, actor: 'agent' });
  const after = scene.exportRecipe();
  const locked = after.nodes.find(node => node.id === 'wheel');
  assert.deepEqual(locked, JSON.parse(before).nodes.find(node => node.id === 'wheel'));
  assert.equal(after.nodes.find(node => node.id === 'copy-wheel').properties?.locked, undefined);
  assert.equal(after.nodes.length, 8);

  scene.restoreRevision(revisionBefore, { expectedRevision: scene.inspect().revision });
  assert.equal(JSON.stringify(scene.exportRecipe()), before);
});

test('a part cannot be inserted under a locked node by naming no parent: the inserted root has no parent', () => {
  const target = wheelScene();
  insertPart(target, extractPart(wheelScene(), 'wheel'));
  assert.equal(target.nodes.filter(node => node.parent === 'wheel' && node.id !== 'tire' && node.id !== 'hub').length, 0);
});

test('a part whose node names a parent outside the part is refused, so nothing can be attached under a locked node', () => {
  const part = extractPart(wheelScene(), 'wheel');
  const forged = structuredClone(part);
  forged.nodes[1].parent = 'wheel-outside';
  assert.throws(() => assertPart(forged), /part\.nodes.*parent/s);
});
