import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { loadAgentSceneModules } from '../src/agent-scene-modules.js';
import { OPERATOR_CAPABILITIES } from '../src/agent-operators.js';

const TOLERANCE = 1e-6;

function sharedMeshRecipe(extraNodes = []) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    materials: [{ id: 'paint', color: [0.6, 0.3, 0.2] }],
    nodes: [
      { id: 'a', geometry: 'block', material: 'paint', translation: [0, 0, 0] },
      { id: 'b', geometry: 'block', material: 'paint', translation: [3, 0, 0] },
      ...extraNodes,
    ],
  };
}

function operate(scene, operation) {
  const before = scene.exportRecipe();
  const operations = [{ type: 'operator', ...operation }];
  scene.apply(operations, { expectedRevision: scene.inspect().revision });
  return describeApplication(before, scene.exportRecipe(), operations);
}

function nodeOf(scene, id) {
  return scene.exportRecipe().nodes.find(node => node.id === id);
}

async function sceneOf(recipe) {
  await loadAgentSceneModules(recipe);
  return createAgentScene(recipe);
}

function refused(scene, operation, pattern) {
  const bytes = JSON.stringify(scene.exportRecipe());
  const revision = scene.inspect().revision;
  assert.throws(() => scene.apply([{ type: 'operator', ...operation }], { expectedRevision: revision }), pattern);
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
  assert.equal(scene.inspect().revision, revision);
}

test('make-single-user copies a shared geometry and leaves the other node byte for byte', async () => {
  const scene = await sceneOf(sharedMeshRecipe());
  const otherBefore = JSON.stringify(nodeOf(scene, 'b'));
  const answer = operate(scene, { name: 'make-single-user', nodes: ['a'], what: 'geometry' });
  assert.match(answer.results[0].changed, /a geometry block -> block-a/);
  assert.equal(nodeOf(scene, 'a').geometry, 'block-a');
  assert.equal(nodeOf(scene, 'b').geometry, 'block');
  assert.equal(nodeOf(scene, 'a').material, 'paint');
  const editOperation = { type: 'edit-mesh', geometry: 'block-a', edits: [{ op: 'array', count: 2 }] };
  await loadAgentSceneModules(editOperation);
  const blockBefore = JSON.stringify(scene.exportRecipe().geometries.find(geometry => geometry.id === 'block'));
  scene.apply([editOperation], { expectedRevision: scene.inspect().revision });
  const after = scene.exportRecipe();
  assert.equal(JSON.stringify(after.geometries.find(geometry => geometry.id === 'block')), blockBefore);
  assert.notDeepEqual(after.geometries.find(geometry => geometry.id === 'block-a').edits, undefined);
  assert.equal(JSON.stringify(after.nodes.find(node => node.id === 'b')), otherBefore);
});

test('running make-single-user twice changes nothing the second time', async () => {
  const scene = await sceneOf(sharedMeshRecipe());
  operate(scene, { name: 'make-single-user', nodes: ['a'] });
  const bytes = JSON.stringify(scene.exportRecipe());
  const answer = operate(scene, { name: 'make-single-user', nodes: ['a'] });
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
  assert.match(answer.results[0].changed ?? answer.results[0].warning, /already single-user|no change/);
});

test('both splits geometry and material; ids follow old id plus node id, and a taken id gets a number', async () => {
  const recipe = sharedMeshRecipe();
  recipe.materials.push({ id: 'paint-a', color: [0, 0, 0] });
  recipe.nodes.push({ id: 'c', geometry: 'block', material: 'paint-a' });
  const scene = await sceneOf(recipe);
  operate(scene, { name: 'make-single-user', nodes: ['a'] });
  assert.equal(nodeOf(scene, 'a').material, 'paint-2');
  assert.equal(nodeOf(scene, 'a').geometry, 'block-a');
});

test('listed nodes that share are processed in order; the last one keeps the original', async () => {
  const scene = await sceneOf(sharedMeshRecipe());
  operate(scene, { name: 'make-single-user', nodes: ['b', 'a'], what: 'geometry' });
  assert.equal(nodeOf(scene, 'b').geometry, 'block-b');
  assert.equal(nodeOf(scene, 'a').geometry, 'block');
});

test('a shared material in a slots list is split along with its geometry', async () => {
  const recipe = sharedMeshRecipe();
  recipe.materials.push({ id: 'trim', color: [1, 1, 1] });
  recipe.geometries[0].slots = ['paint', 'trim'];
  delete recipe.nodes[0].material;
  delete recipe.nodes[1].material;
  const scene = await sceneOf(recipe);
  const answer = operate(scene, { name: 'make-single-user', nodes: ['a'], what: 'material' });
  assert.match(answer.results[0].changed, /a slot material paint -> paint-a/);
  const after = scene.exportRecipe();
  assert.deepEqual(after.geometries.find(geometry => geometry.id === 'block-a').slots, ['paint-a', 'trim-a']);
  assert.deepEqual(after.geometries.find(geometry => geometry.id === 'block').slots, ['paint', 'trim']);
  assert.equal(after.nodes.find(node => node.id === 'b').geometry, 'block');
});

test('link-data makes three nodes share one geometry and purge-unused removes the orphans', async () => {
  const recipe = sharedMeshRecipe();
  recipe.geometries.push({ id: 'round-shape', type: 'sphere' }, { id: 'point-shape', type: 'cone' });
  recipe.nodes.push({ id: 'c', geometry: 'round-shape', material: 'paint' }, { id: 'd', geometry: 'point-shape', material: 'paint' });
  const scene = await sceneOf(recipe);
  const answer = operate(scene, { name: 'link-data', from: 'a', to: ['c', 'd'], what: 'geometry' });
  assert.match(answer.results[0].changed, /purge-unused/);
  const linked = scene.exportRecipe();
  assert.deepEqual(['a', 'c', 'd'].map(id => linked.nodes.find(node => node.id === id).geometry), ['block', 'block', 'block']);
  assert.equal(linked.geometries.length, 3);
  operate(scene, { name: 'purge-unused' });
  assert.deepEqual(scene.exportRecipe().geometries.map(geometry => geometry.id), ['block']);
});

test('link-data refuses mismatched kinds, a from inside to, and unknown ids', async () => {
  const recipe = sharedMeshRecipe([{ id: 'group' }]);
  const scene = await sceneOf(recipe);
  refused(scene, { name: 'link-data', from: 'a', to: ['group'], what: 'both' }, /"group" is a group or empty node.*only mesh nodes/);
  refused(scene, { name: 'link-data', from: 'group', to: ['a'] }, /same kind as "group"/);
  refused(scene, { name: 'link-data', from: 'a', to: ['a', 'b'] }, /other than from/);
  refused(scene, { name: 'link-data', from: 'a', to: ['b', 'b'] }, /listed twice/);
  refused(scene, { name: 'link-data', from: 'zzz', to: ['b'] }, /"zzz" is not one/);
});

test('make-single-user refusals leave the recipe untouched', async () => {
  const scene = await sceneOf(sharedMeshRecipe([{ id: 'group' }]));
  refused(scene, { name: 'make-single-user', nodes: ['a', 'group'] }, /"group" is a group or empty node/);
  refused(scene, { name: 'make-single-user', nodes: ['a', 'a'] }, /listed twice/);
  refused(scene, { name: 'make-single-user', nodes: ['nope'] }, /"nope" is not one/);
  refused(scene, { name: 'make-single-user', nodes: ['a'], what: 'colour' }, /one of geometry, material, both/);
  refused(scene, { name: 'make-single-user', nodes: ['a'], extra: 1 }, /one of the fields nodes, what/);
  refused(scene, { name: 'make-single-user', nodes: [] }, /1 to 64 node IDs/);
});

function relatedScene() {
  return sceneOf({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.3, 0.2] }],
    nodes: [
      { id: 'base', geometry: 'cube', material: 'paint', translation: [2, 0, 1], scale: [2, 1, 3] },
      { id: 'plate', geometry: 'cube', material: 'paint', translation: [9, 5, 9], relations: [{ kind: 'attach', to: 'base', side: '+y' }] },
    ],
  });
}

function boundsOf(scene, id) {
  const inspected = scene.inspect({ ids: [id], includeBounds: true });
  return inspected.nodes[0].bounds;
}

test('apply-transform-visual keeps the world position and removes the relations', async () => {
  const scene = await relatedScene();
  const before = boundsOf(scene, 'plate');
  const answer = operate(scene, { name: 'apply-transform-visual', nodes: ['plate'] });
  assert.match(answer.results[0].changed, /baked relations into the transform of plate/);
  assert.equal(nodeOf(scene, 'plate').relations, undefined);
  const after = boundsOf(scene, 'plate');
  for (const corner of ['min', 'max']) {
    before[corner].forEach((value, axis) => assert.ok(Math.abs(value - after[corner][axis]) < TOLERANCE, `${corner}[${axis}] ${value} vs ${after[corner][axis]}`));
  }
  const bytes = JSON.stringify(scene.exportRecipe());
  operate(scene, { name: 'apply-transform-visual', nodes: ['plate'] });
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
});

test('apply-transform-visual refuses a constrained node and leaves bytes identical', async () => {
  const recipe = await relatedScene().then(scene => scene.exportRecipe());
  recipe.motion = { duration: 1, tracks: [], constraints: [{ type: 'copy_location', node: 'plate', target: 'base' }] };
  const scene = await sceneOf(recipe);
  refused(scene, { name: 'apply-transform-visual', nodes: ['plate'] }, /"plate".*constraint/);
});

test('one undo step restores the bytes', async () => {
  const scene = await sceneOf(sharedMeshRecipe());
  const bytes = JSON.stringify(scene.exportRecipe());
  const start = scene.inspect().revision;
  operate(scene, { name: 'make-single-user', nodes: ['a'] });
  assert.notEqual(JSON.stringify(scene.exportRecipe()), bytes);
  assert.equal(scene.inspect().revision, start + 1);
  scene.restoreRevision(start, { expectedRevision: scene.inspect().revision });
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
});

test('the operators topic lists each operator with its fields', async () => {
  assert.match(OPERATOR_CAPABILITIES['make-single-user'], /^\{ nodes, what \}/);
  assert.match(OPERATOR_CAPABILITIES['link-data'], /^\{ from, to, what \}/);
  assert.match(OPERATOR_CAPABILITIES['apply-transform-visual'], /^\{ nodes \}/);
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 64 });
  try {
    const topic = (await runtime.capabilities()).scene.operators;
    assert.deepEqual(topic, OPERATOR_CAPABILITIES);
  } finally {
    await runtime.close();
  }
});

test('scene_apply runs make-single-user through the MCP server', async context => {
  const scene = await sceneOf(sharedMeshRecipe());
  const runtime = {
    scene,
    activeSessionId: () => null,
    async close() {},
    async capabilities() { return { scene: {} }; },
    async apply({ operations, expectedRevision }) { return scene.apply(operations, { expectedRevision }); },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'object-data-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  const operations = [{ type: 'operator', name: 'make-single-user', nodes: ['a'] }];
  const applied = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 0, operations } });
  assert.notEqual(applied.isError, true, applied.content?.[0]?.text);
  assert.equal(nodeOf(scene, 'a').geometry, 'block-a');
  const refusal = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: scene.inspect().revision, operations: [{ type: 'operator', name: 'make-single-user', nodes: ['zzz'] }] } });
  assert.equal(refusal.isError, true);
  assert.match(refusal.content[0].text, /"zzz" is not one/);
});
