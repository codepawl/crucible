import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { loadAgentSceneModules } from '../src/agent-scene-modules.js';
import { runOperator, OPERATOR_CAPABILITIES } from '../src/agent-operators.js';
import { loadMeshBooleans } from '../src/agent-scene.js';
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

const EMPTY_SCENE = () => ({ format: 'crucible.scene', schemaVersion: 1, geometries: [], materials: [], nodes: [] });

function partOf(report) {
  const answer = report.results[0].changed;
  const match = /part=(\{.*\})$/s.exec(answer);
  assert.ok(match, 'the answer carries part=<json> at its end');
  return JSON.parse(match[1]);
}

const extractThrough = (scene, node, partName) => partOf(operate(scene, { name: 'extract-part', node, ...(partName ? { partName } : {}) }));
const insertThrough = (scene, part, fields = {}) => operate(scene, { name: 'insert-part', part, ...fields });

test('extract-part leaves the recipe bytes identical, counts as exactly one revision, and says so', async () => {
  const source = await sceneOf(wheelScene());
  const first = operate(source, { name: 'extract-part', node: 'wheel' });
  const revision = source.inspect().revision;
  const bytesBefore = JSON.stringify(source.exportRecipe());
  const report = operate(source, { name: 'extract-part', node: 'wheel', partName: 'front wheel' });
  assert.equal(JSON.stringify(source.exportRecipe()), bytesBefore);
  assert.equal(source.inspect().revision, revision + 1);
  assert.match(report.results[0].changed, /the scene content is unchanged, but this call still counts as one revision/);
  const part = partOf(report);
  assert.equal(part.name, 'front wheel');
  assert.equal(part.id, partOf(first).id);
  assert.equal(part.id, extractPart(source.exportRecipe(), 'wheel').id);
  const target = await sceneOf(EMPTY_SCENE());
  insertThrough(target, part, { at: [1, 0, 0], idPrefix: 'p-' });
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

function awkwardScene(rotation, scale, translation = [1.234567891, -2.5, 3.3]) {
  return {
    ...EMPTY_SCENE(),
    geometries: [{ id: 'body-shape', type: 'box' }],
    materials: [{ id: 'paint', color: [0.3, 0.4, 0.5] }],
    nodes: [
      { id: 'root', geometry: 'body-shape', material: 'paint', translation, rotation, scale },
      { id: 'kid', parent: 'root', geometry: 'body-shape', material: 'paint', translation: [0.1, 0.2, 0.3], rotation: [0.3, 0.1, 0.2, 0.7] },
    ],
  };
}

function quaternionFromEuler(x, y, z) {
  const [cx, cy, cz] = [x, y, z].map(angle => Math.cos(angle / 2));
  const [sx, sy, sz] = [x, y, z].map(angle => Math.sin(angle / 2));
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
}

const AWKWARD_ROTATIONS = [
  [0, 0.5, 0, 0.9], [0.1, 0.2, 0.3, 0.4], [1, 2, 3, 4], [0.001, 0, 0, 0.0003], [0, 0, 0, 1], [-0.3, 0.2, 0.9, -0.1],
  quaternionFromEuler(0.7, 1.1, -2.3), quaternionFromEuler(33.3, 0.01, 1e-4), quaternionFromEuler(Math.PI, 0, 1e-9),
];
const AWKWARD_SCALES = [[1, 1, 1], [1.7, 0.3, 2.9]];

test('the id survives the scene: extract, insert into an empty scene, extract again, a second generation, and a fresh build', async () => {
  for (const rotation of AWKWARD_ROTATIONS) {
    for (const scale of AWKWARD_SCALES) {
      const label = `${JSON.stringify(rotation)} scale ${JSON.stringify(scale)}`;
      const first = extractThrough(await sceneOf(awkwardScene(rotation, scale)), 'root');
      const secondScene = await sceneOf(EMPTY_SCENE());
      insertThrough(secondScene, first, { at: [5, 6, 7] });
      const second = extractThrough(secondScene, 'root');
      const thirdScene = await sceneOf(EMPTY_SCENE());
      insertThrough(thirdScene, second, { at: [0, 1, 0] });
      const third = extractThrough(thirdScene, 'root');
      const fresh = extractThrough(await sceneOf(awkwardScene(rotation, scale)), 'root');
      assert.equal(second.id, first.id, `first to second generation ${label}`);
      assert.equal(third.id, first.id, `third generation ${label}`);
      assert.equal(fresh.id, first.id, `the same subtree in a fresh scene ${label}`);
    }
  }
});

test('the id of the [0, 0.5, 0, 0.9] round trip is pinned', async () => {
  const source = await sceneOf(awkwardScene([0, 0.5, 0, 0.9], [1, 1, 1]));
  const part = extractThrough(source, 'root');
  const target = await sceneOf(EMPTY_SCENE());
  insertThrough(target, part, { at: [9, 9, 9] });
  assert.equal(part.id, 'part-383f2060b01bf1d5');
  assert.equal(extractThrough(target, 'root').id, 'part-383f2060b01bf1d5');
});

test('the stored part keeps exact numbers while only the id is rounded', () => {
  const part = extractPart(awkwardScene([0, 0.5, 0, 0.9], [1.7, 0.3, 2.9], [0.123456789012, 0, 0]), 'root');
  assert.deepEqual(part.nodes[0].rotation, [0, 0.5, 0, 0.9]);
  const other = awkwardScene([0, 0.5, 0, 0.9], [1.7, 0.3, 2.9], [0.123456789012, 0, 0]);
  other.nodes[1].translation = [0.1 + 1e-13, 0.2, 0.3];
  assert.equal(extractPart(other, 'root').id, part.id);
  assert.equal(extractPart(other, 'root').nodes[1].translation[0], 0.1 + 1e-13);
});

test('the id precision: a material change above 9 significant digits changes the id, one below it does not', () => {
  const recipe = wheelScene();
  const before = extractPart(recipe, 'wheel').id;
  recipe.materials[0].color = [0.1 + 1e-6, 0.1, 0.1];
  assert.notEqual(extractPart(recipe, 'wheel').id, before);
  recipe.materials[0].color = [0.1 + 1e-12, 0.1, 0.1];
  assert.equal(extractPart(recipe, 'wheel').id, before);
});

test('ids that a file name or path could misread are refused with what to pass', () => {
  const refusedIds = ['', ' ', '   ', 'x'.repeat(129), 'a\u0001b', 'a\u007fb', 'a/b', 'a\\b', '.', '..'];
  for (const badId of refusedIds) {
    for (const where of ['node', 'geometry', 'material']) {
      if (badId === '' && where !== 'node') continue;
      const recipe = wheelScene();
      if (where === 'node') recipe.nodes[2].id = badId;
      if (where === 'geometry') {
        recipe.geometries[0].id = badId;
        recipe.nodes[2].geometry = badId;
      }
      if (where === 'material') {
        recipe.materials[0].id = badId;
        recipe.nodes[2].material = badId;
      }
      assert.throws(() => extractPart(recipe, 'wheel'), /part\.id.*an id of 1 to 128 characters.*not "\." or "\.\."/s, `${where} id ${JSON.stringify(badId)}`);
    }
  }
  const longEnough = wheelScene();
  longEnough.nodes[2].id = 'x'.repeat(128);
  assert.equal(extractPart(longEnough, 'wheel').nodes[1].id.length, 128);
});

test('a label over 256 characters is refused, 256 is kept', () => {
  const recipe = wheelScene();
  recipe.nodes[2].label = 'l'.repeat(256);
  assert.equal(extractPart(recipe, 'wheel').nodes[1].label.length, 256);
  recipe.nodes[2].label = 'l'.repeat(257);
  assert.throws(() => extractPart(recipe, 'wheel'), /a label of at most 256 characters on "tire"/);
});

test('a node that is a member of a collection is refused by name, through the operator', async () => {
  const scene = await sceneOf(wheelScene());
  scene.apply([{ type: 'set-collections', collections: [{ id: 'clutter', label: 'Clutter' }] }, { type: 'set-node', id: 'tire', collections: ['clutter'] }], { expectedRevision: scene.inspect().revision });
  assert.throws(() => operate(scene, { name: 'extract-part', node: 'wheel' }), /"tire" is a member of \["clutter"\].*remove the node from it first/s);
  assert.equal(operate(scene, { name: 'extract-part', node: 'other' }).results.length, 1);
});

const fingerprintsOf = (scene, partNodes, prefix = '') => Object.fromEntries(partNodes.map(node => {
  const entry = scene.parts.find(candidate => candidate.name === `${prefix}${node.id}`);
  if (!entry) return [node.id, null];
  const hash = createHash('sha256');
  for (const key of ['positions', 'normals', 'uvs']) {
    const array = entry.geometry[key];
    if (array) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  }
  return [node.id, hash.digest('hex')];
}));

async function travelsAndBuildsTheSame(recipe, root, buildOptions = {}) {
  const build = async source => {
    await loadAgentSceneModules(source);
    return createAgentScene(source, {}, buildOptions);
  };
  const source = await build(recipe);
  const part = extractPart(source.exportRecipe(), root);
  const target = EMPTY_SCENE();
  insertPart(target, part, { idPrefix: 'c-' });
  const copy = await build(target);
  const before = fingerprintsOf(source, part.nodes);
  const after = fingerprintsOf(copy, part.nodes, 'c-');
  assert.ok(Object.values(before).some(Boolean), 'the part builds at least one mesh');
  assert.deepEqual(after, before);
  return part;
}

const IMAGE_ID = 'a'.repeat(64);
const imageFrame = () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(128) });

test('a material with a catalog image map travels as its id and builds the same mesh given the same image', async () => {
  const recipe = {
    ...EMPTY_SCENE(),
    geometries: [{ id: 'quad', type: 'grid', segments: 2 }],
    materials: [{ id: 'skin', colorMap: IMAGE_ID, uvScale: 2 }],
    nodes: [{ id: 'sheet', geometry: 'quad', material: 'skin' }, { id: 'floor', geometry: 'quad', material: 'skin' }],
  };
  const part = await travelsAndBuildsTheSame(recipe, 'sheet', { sequenceFrames: new Map([[IMAGE_ID, imageFrame()]]) });
  assert.equal(part.materials[0].colorMap, IMAGE_ID);
  assert.deepEqual(part.materials[0].uvScale, [2, 2]);
});

test('a geometry edit that names another geometry carries it, whether or not another node uses it', async () => {
  const recipe = {
    ...EMPTY_SCENE(),
    geometries: [
      { id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'boolean', operation: 'difference', cutter: { geometry: 'tool' }, scale: [0.3, 2, 0.3] }, { op: 'array', count: 2 }] },
      { id: 'tool', type: 'cylinder' },
    ],
    materials: [{ id: 'paint', color: [1, 0, 0] }],
    nodes: [{ id: 'part-root', geometry: 'block', material: 'paint' }, { id: 'tool-user', geometry: 'tool', material: 'paint' }],
  };
  await loadMeshBooleans();
  const part = await travelsAndBuildsTheSame(recipe, 'part-root');
  assert.deepEqual(ids(part.geometries), ['block', 'tool']);
});

test('an entry or node that names a node outside the part is refused by name, one that names a node inside travels', async () => {
  const outside = wheelScene();
  outside.geometries[0].edits = [{ op: 'array', count: 2, anchor: 'other' }];
  assert.throws(() => extractPart(outside, 'wheel'), /geometries "tire-shape" names "other" outside it/);
  const inside = wheelScene();
  inside.nodes[2].relations = [{ kind: 'attach', to: 'hub', side: '+x' }];
  const part = await travelsAndBuildsTheSame(inside, 'wheel');
  assert.deepEqual(part.nodes[1].relations, [{ kind: 'attach', to: 'hub', side: '+x' }]);
  const target = EMPTY_SCENE();
  insertPart(target, part, { idPrefix: 'c-' });
  assert.equal(target.nodes.find(node => node.id === 'c-tire').relations[0].to, 'c-hub');
});

test('an instance or scatter node travels as its placed nodes and builds the same meshes', async () => {
  const recipe = {
    ...EMPTY_SCENE(),
    geometries: [{ id: 'blade', type: 'box' }, { id: 'ground-shape', type: 'box' }],
    materials: [{ id: 'green', color: [0, 1, 0] }],
    nodes: [
      { id: 'ground', geometry: 'ground-shape', material: 'green' },
      { id: 'grass', geometry: 'blade', material: 'green', instances: { scatter: { count: 5, min: [-1, 0, -1], max: [1, 0, 1] }, seed: 3 } },
      { id: 'weeds', geometry: 'blade', material: 'green', instances: { surface: { geometry: 'ground-shape', count: 4 }, seed: 7 } },
    ],
  };
  const grass = await travelsAndBuildsTheSame(recipe, 'grass');
  assert.equal(grass.counts.nodes, 6);
  const weeds = await travelsAndBuildsTheSame(recipe, 'weeds');
  assert.deepEqual(ids(weeds.geometries), ['blade']);
  assert.equal(weeds.nodes.some(node => node.instances !== undefined), false, 'the placed nodes travel, not the recipe-only source field');
});

test('particles or hair on a node of the part are refused by name, from either end', () => {
  const recipe = {
    ...EMPTY_SCENE(),
    geometries: [{ id: 'head-shape', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [{ id: 'head', geometry: 'head-shape', material: 'fur' }, { id: 'fur-node', geometry: 'strands', material: 'fur' }],
    particles: { systems: [{ type: 'hair', node: 'fur-node', surface: 'head', seed: 5, count: 10, length: 0.3, segments: 4 }] },
  };
  assert.throws(() => extractPart(recipe, 'head'), /"particles" names "head"/);
  assert.throws(() => extractPart(recipe, 'fur-node'), /"particles" names "fur-node"/);
});

test('a part over the cap reached through scene.apply names its size and points to extractPart in the library', async () => {
  const scene = await sceneOf(wheelScene());
  const additions = Array.from({ length: 130 }, (unused, index) => ({ type: 'add-node', node: { id: `extra-${index}`, parent: 'wheel', label: 'x'.repeat(256) } }));
  scene.apply(additions, { expectedRevision: scene.inspect().revision });
  assert.ok(additions.length <= 256);
  let message = '';
  try {
    operate(scene, { name: 'extract-part', node: 'wheel' });
  } catch (error) {
    message = error.message;
  }
  assert.match(message, new RegExp(`at most ${PART_BYTE_CAP} bytes`));
  assert.match(message, /is \d{5}; pick/);
  assert.match(message, /extractPart from src\/part-library\.js/);
  const part = extractPart(scene.exportRecipe(), 'wheel');
  assert.equal(part.nodes.length, 133);
});

test('an id equal to a fixed-list word (a geometry called "cone") does not rewrite the geometry type on insert', () => {
  const recipe = {
    ...EMPTY_SCENE(),
    geometries: [{ id: 'cone', type: 'cone', radiusTop: 0, radiusBottom: 1, segments: 8 }],
    materials: [{ id: 'surface', tag: 'surface', color: [1, 1, 1], roughness: 0.5, metallic: 0 }],
    nodes: [{ id: 'cone', geometry: 'cone', material: 'surface' }],
  };
  const part = extractPart(recipe, 'cone');
  const added = insertPart(recipe, part, { at: [1, 0, 0] });
  const copy = recipe.geometries.find(entry => entry.id === added.geometries[0]);
  assert.equal(copy.type, 'cone');
  assert.notEqual(copy.id, 'cone');
  assert.equal(recipe.materials.find(entry => entry.id === added.materials[0])?.tag ?? 'surface', 'surface');
});
