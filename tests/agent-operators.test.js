import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { OPERATOR_NAMES, OPERATOR_CAPABILITIES, runOperator } from '../src/agent-operators.js';
import { findUnusedEntries } from '../src/recipe-unused-entries.js';

function recipeWithSpares() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'slab', type: 'box', bevel: 0 }, { id: 'spare-ball', type: 'sphere' }],
    materials: [{ id: 'brick', color: [0.6, 0.3, 0.2] }, { id: 'spare-red', color: [1, 0, 0] }, { id: 'spare-blue', color: [0, 0, 1] }],
    nodes: [
      { id: 'wall', geometry: 'slab', material: 'brick', translation: [0, 1, 0], scale: [3, 2, 0.4] },
      { id: 'floor', geometry: 'slab', material: 'brick' },
    ],
  };
}

function without(recipe, removed) {
  return {
    ...recipe,
    materials: recipe.materials.filter(entry => !removed.materials.includes(entry.id)),
    geometries: recipe.geometries.filter(entry => !removed.geometries.includes(entry.id)),
  };
}

function run(scene, operations) {
  const before = scene.exportRecipe();
  scene.apply(operations, { expectedRevision: scene.inspect().revision });
  return describeApplication(before, scene.exportRecipe(), operations);
}

const operatorOperation = fields => ({ type: 'operator', name: 'purge-unused', ...fields });

test('an unknown operator name fails with the list of names', () => {
  const scene = createAgentScene(recipeWithSpares());
  assert.throws(() => run(scene, [{ type: 'operator', name: 'sparkle' }]), error => error.message.includes(OPERATOR_NAMES.join(', ')));
  assert.throws(() => run(scene, [{ type: 'operator' }]), /one of the operators purge-unused/);
});

test('an unknown field fails with the operator field list', () => {
  const scene = createAgentScene(recipeWithSpares());
  assert.throws(() => run(scene, [operatorOperation({ dryRun: true })]), /one of the fields preview of operator purge-unused/);
  assert.throws(() => run(scene, [operatorOperation({ preview: 'yes' })]), /true or false/);
});

test('purge-unused removes exactly the unused materials and geometries and keeps the rest of the recipe', () => {
  const scene = createAgentScene(recipeWithSpares());
  const before = scene.exportRecipe();
  run(scene, [operatorOperation({})]);
  const after = scene.exportRecipe();
  assert.deepEqual(after, without(before, { materials: ['spare-red', 'spare-blue'], geometries: ['spare-ball'] }));
  assert.deepEqual(after.geometries.map(entry => entry.id), ['slab']);
});

test('the answer names what was removed', () => {
  const scene = createAgentScene(recipeWithSpares());
  const report = run(scene, [operatorOperation({})]);
  assert.match(JSON.stringify(report), /removed materials spare-red, spare-blue; geometries spare-ball/);
});

test('preview lists the entries and changes nothing', () => {
  const scene = createAgentScene(recipeWithSpares());
  const before = scene.exportRecipe();
  const report = run(scene, [operatorOperation({ preview: true })]);
  assert.deepEqual(scene.exportRecipe(), before);
  assert.match(JSON.stringify(report), /would remove materials spare-red, spare-blue; geometries spare-ball/);
});

test('a geometry only an instancing edit of another geometry names is kept', () => {
  const recipe = {
    materials: [{ id: 'm' }],
    geometries: [{ id: 'host', base: { type: 'box' }, edits: [{ op: 'instance', geometry: 'blade', source: { type: 'scatter', count: 4 } }] }, { id: 'blade' }, { id: 'loose' }],
    nodes: [{ id: 'n', geometry: 'host', material: 'm' }],
  };
  assert.deepEqual(findUnusedEntries(recipe).geometries, ['loose']);
});

test('a material named only inside another material graph is kept, and a chain of unused entries goes together', () => {
  const recipe = {
    materials: [
      { id: 'top', pattern: { type: 'graph', graph: { out: { mix: { a: { material: 'under' } } } } } },
      { id: 'under' }, { id: 'orphan-a' }, { id: 'orphan-b' },
    ],
    geometries: [{ id: 'first', stack: [{ op: 'boolean', geometry: 'second' }] }, { id: 'second' }, { id: 'used' }],
    nodes: [{ id: 'n', geometry: 'used', material: 'top' }],
  };
  assert.deepEqual(findUnusedEntries(recipe), { materials: ['orphan-a', 'orphan-b'], geometries: ['first', 'second'] });
  const removedMaterials = new Set();
  const result = runOperator(recipe, operatorOperation({}), { removedMaterials });
  assert.deepEqual(recipe.materials.map(entry => entry.id), ['top', 'under']);
  assert.deepEqual([...removedMaterials], ['orphan-a', 'orphan-b']);
  assert.match(result.summary, /^removed materials/);
});

test('a recipe with nothing unused is left as it was', () => {
  const recipe = { materials: [{ id: 'm' }], geometries: [{ id: 'g' }], nodes: [{ id: 'n', geometry: 'g', material: 'm' }] };
  assert.equal(runOperator(recipe, operatorOperation({})).summary, 'nothing unused to remove');
  assert.equal(recipe.materials.length, 1);
});

test('undo restores every purged entry', () => {
  const scene = createAgentScene(recipeWithSpares());
  const before = scene.exportRecipe();
  run(scene, [operatorOperation({})]);
  assert.notDeepEqual(scene.exportRecipe(), before);
  scene.restoreRevision(0, { expectedRevision: scene.inspect().revision });
  assert.deepEqual(scene.exportRecipe(), before);
});

test('a batch that fails after the operator leaves the scene unchanged', () => {
  const scene = createAgentScene(recipeWithSpares());
  const before = scene.exportRecipe();
  assert.throws(() => run(scene, [operatorOperation({}), { type: 'operator', name: 'sparkle' }]));
  assert.deepEqual(scene.exportRecipe(), before);
});

async function connectedClient(context, runtime) {
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'operators-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

test('the operators topic lists each operator with its fields', async context => {
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 64 });
  context.after(() => runtime.close());
  const client = await connectedClient(context, runtime);
  assert.deepEqual((await runtime.capabilities()).scene.operators, OPERATOR_CAPABILITIES);
  const topic = await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'operators' } });
  assert.notEqual(topic.isError, true, topic.content?.[0]?.text);
  assert.match(JSON.stringify(topic.structuredContent), /purge-unused.*preview/);
});

test('scene_apply runs an operator through the MCP server', async context => {
  const scene = createAgentScene(recipeWithSpares());
  const runtime = {
    scene,
    activeSessionId: () => null,
    async close() {},
    async capabilities() { return { scene: {} }; },
    async apply({ operations, expectedRevision }) { return scene.apply(operations, { expectedRevision }); },
  };
  const client = await connectedClient(context, runtime);
  const applied = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 0, operations: [operatorOperation({})] } });
  assert.notEqual(applied.isError, true, applied.content?.[0]?.text);
    assert.equal(scene.exportRecipe().materials.length, 1);
});
