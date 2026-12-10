import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene } from '../src/agent-scene.js';
import { setPartsLocked } from '../src/agent-locks.js';
import { previewHarness } from './support/preview-harness.mjs';

function recipeWithLocks({ locked = true } = {}) {
  const lock = locked ? { properties: { locked: true } } : {};
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'shared', type: 'mesh', base: { type: 'box', bevel: 0 } },
      { id: 'plain', type: 'box' },
      { id: 'spare-ball', type: 'sphere' },
    ],
    materials: [
      { id: 'red', color: [1, 0, 0] }, { id: 'blue', color: [0, 0, 1] }, { id: 'green', color: [0, 1, 0] },
      { id: 'spare-paint', color: [1, 1, 0] },
    ],
    nodes: [
      { id: 'A', geometry: 'shared', material: 'red', ...lock },
      { id: 'B', geometry: 'shared', material: 'blue', translation: [3, 0, 0] },
      { id: 'D', geometry: 'plain', material: 'green', translation: [0, 0, 3] },
      { id: 'G', ...lock },
      { id: 'C', parent: 'G', geometry: 'plain', material: 'green', translation: [0, 1, 0] },
    ],
  };
}

function lockedScene() {
  return createAgentScene(recipeWithLocks());
}

function agentApply(scene, operations) {
  return scene.apply(operations, { expectedRevision: scene.revision, actor: 'agent' });
}

function personApply(scene, operations) {
  return scene.apply(operations, { expectedRevision: scene.revision });
}

function refusesAtomically(scene, operations, namedNode) {
  const recipeBefore = JSON.stringify(scene.exportRecipe());
  const revisionBefore = scene.revision;
  const matrixBefore = JSON.stringify(scene.parts.map(part => [part.name, [...part.matrix]]));
  assert.throws(() => agentApply(scene, operations), error => {
    assert.match(error.message, new RegExp(`"${namedNode}"`));
    assert.match(error.message, /by a person|only a person/);
    assert.match(error.message, /Nothing was changed/);
    return true;
  });
  assert.equal(JSON.stringify(scene.exportRecipe()), recipeBefore);
  assert.equal(scene.revision, revisionBefore);
  assert.equal(JSON.stringify(scene.parts.map(part => [part.name, [...part.matrix]])), matrixBefore);
}

const SPARES_OPERATION = [{ type: 'operator', name: 'purge-unused' }];

test('an agent batch that moves a locked node is refused, naming it, and the scene is unchanged', () => {
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'D', translation: [1, 1, 1] }, { type: 'set-node', id: 'A', translation: [1, 0, 0] }], 'A');
});

test('an agent batch that deletes, renames or re-parents a locked node is refused', () => {
  refusesAtomically(lockedScene(), [{ type: 'remove-node', id: 'A' }], 'A');
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', label: 'Renamed' }], 'A');
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', parent: 'D' }], 'A');
});

test('an agent batch that changes the material of a locked node is refused, and another material is free to edit', () => {
  refusesAtomically(lockedScene(), [{ type: 'set-material', id: 'red', color: [0.5, 0, 0] }], 'A');
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', material: 'blue' }], 'A');
  const scene = lockedScene();
  agentApply(scene, [{ type: 'set-material', id: 'blue', color: [0, 0.5, 1] }]);
  assert.equal(scene.revision, 1);
});

test('editing a mesh shared by a locked and an unlocked node is refused and names the locked one', () => {
  const scene = lockedScene();
  refusesAtomically(scene, [{ type: 'edit-mesh', geometry: 'shared', edits: [{ op: 'flip_normals' }] }], 'A');
});

test('a batch that touches only unlocked nodes succeeds, and a new node elsewhere may be added', () => {
  const scene = lockedScene();
  agentApply(scene, [
    { type: 'set-node', id: 'D', translation: [2, 0, 2] },
    { type: 'add-node', node: { id: 'E', geometry: 'plain', material: 'green' } },
  ]);
  assert.equal(scene.revision, 1);
  assert.deepEqual(scene.exportRecipe().nodes.find(node => node.id === 'E').geometry, 'plain');
});

test('a child of a locked group is refused, naming the group, and nothing may be added under the group', () => {
  const scene = lockedScene();
  refusesAtomically(scene, [{ type: 'set-node', id: 'C', translation: [0, 5, 0] }], 'G');
  refusesAtomically(scene, [{ type: 'remove-node', id: 'C' }], 'G');
  refusesAtomically(scene, [{ type: 'add-node', node: { id: 'F', parent: 'G', geometry: 'plain', material: 'green' } }], 'G');
  refusesAtomically(scene, [{ type: 'set-node', id: 'D', parent: 'G' }], 'G');
});

test('the purge-unused operator keeps every locked node and its resources, and still removes spares', () => {
  const scene = lockedScene();
  const before = scene.exportRecipe();
  agentApply(scene, SPARES_OPERATION);
  const after = scene.exportRecipe();
  assert.deepEqual(after.nodes, before.nodes);
  assert.ok(after.geometries.some(entry => entry.id === 'shared'));
  assert.ok(after.materials.some(entry => entry.id === 'red'));
  assert.equal(after.geometries.some(entry => entry.id === 'spare-ball'), false);
});

test('a motion track that moves a locked node is refused', () => {
  const track = { kind: 'node', id: 'A', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [2, 0, 0] }] };
  refusesAtomically(lockedScene(), [{ type: 'set-motion', motion: { duration: 1, tracks: [track] } }], 'A');
});

test('an agent cannot set a lock, clear one or write the lock value some other way', () => {
  const scene = lockedScene();
  refusesAtomically(scene, [{ type: 'set-node', id: 'A', properties: {} }], 'A');
  refusesAtomically(scene, [{ type: 'set-node', id: 'A', properties: { locked: false } }], 'A');
  refusesAtomically(scene, [{ type: 'set-node', id: 'D', properties: { locked: true } }], 'D');
  refusesAtomically(scene, [{ type: 'add-node', node: { id: 'F', geometry: 'plain', material: 'green', properties: { locked: true } } }], 'F');
});

test('an agent cannot undo a lock by restoring a revision, a checkpoint or a whole recipe from before it', () => {
  const scene = createAgentScene(recipeWithLocks({ locked: false }));
  const handle = scene.checkpoint();
  const unlockedRecipe = scene.exportRecipe();
  setPartsLocked(scene, ['A']);
  const recipeBefore = JSON.stringify(scene.exportRecipe());
  const options = { expectedRevision: scene.revision, actor: 'agent' };
  assert.throws(() => scene.restoreRevision(0, options), /"A" has a lock setting that only a person/);
  assert.throws(() => scene.restore(handle, options), /only a person/);
  assert.throws(() => scene.restoreRecipe(unlockedRecipe, options), /only a person/);
  assert.equal(JSON.stringify(scene.exportRecipe()), recipeBefore);
  scene.restoreRevision(0, { expectedRevision: scene.revision });
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'A').properties, undefined);
});

test('the same calls without the agent marker succeed, and a person locks and unlocks through setPartsLocked', () => {
  const scene = lockedScene();
  personApply(scene, [{ type: 'set-node', id: 'A', translation: [9, 0, 0] }, { type: 'set-node', id: 'C', translation: [0, 7, 0] }, { type: 'remove-node', id: 'D' }]);
  personApply(scene, [{ type: 'set-node', id: 'A', properties: {} }]);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'A').properties, undefined);
  setPartsLocked(scene, ['A']);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'A').properties.locked, true);
  const revision = scene.revision;
  setPartsLocked(scene, ['A']);
  assert.equal(scene.revision, revision, 'locking a locked node changes nothing');
  setPartsLocked(scene, ['A'], false);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'A').properties, undefined);
  assert.throws(() => setPartsLocked(scene, []), /non-empty list of node IDs/);
  assert.throws(() => setPartsLocked(scene, ['nope']), /nope/);
});

test('a mistyped actor is refused instead of being treated as a person', () => {
  const scene = lockedScene();
  assert.throws(() => scene.apply([{ type: 'set-node', id: 'D', translation: [1, 0, 0] }], { expectedRevision: 0, actor: 'Agent' }), /actor must be 'agent'/);
});

test('scene_inspect marks locked nodes and the children they hold, and adds nothing to an unlocked scene', () => {
  const nodes = Object.fromEntries(lockedScene().inspect().nodes.map(node => [node.id, node]));
  assert.equal(nodes.A.locked, true);
  assert.equal(nodes.A.lockedBy, undefined);
  assert.equal(nodes.G.locked, true);
  assert.equal(nodes.C.locked, true);
  assert.equal(nodes.C.lockedBy, 'G');
  assert.equal('locked' in nodes.B, false);
  assert.equal('locked' in nodes.D, false);
  const plain = createAgentScene(recipeWithLocks({ locked: false })).inspect().nodes;
  assert.ok(plain.every(node => !('locked' in node) && !('lockedBy' in node)));
});

test('scene_apply through the MCP server refuses a locked part and applies an unlocked one', async context => {
  const { preview } = previewHarness();
  preview.create({ recipe: recipeWithLocks(), sessionId: 'locks', backend: 'cpu', memoryBudgetMiB: 64 });
  const runtime = {
    activeSessionId: () => 'locks',
    async close() {},
    async capabilities() { return { scene: {} }; },
    async apply(input) { return preview.apply({ ...input, sessionId: 'locks' }); },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'locks-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  const refused = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 0, operations: [{ type: 'set-node', id: 'A', translation: [4, 0, 0] }] } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /"A" is locked by a person/);
  const allowed = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 0, operations: [{ type: 'set-node', id: 'B', translation: [4, 0, 0] }] } });
  assert.notEqual(allowed.isError, true, allowed.content?.[0]?.text);
  const cleared = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 1, operations: [{ type: 'set-node', id: 'A', properties: {} }] } });
  assert.equal(cleared.isError, true);
  assert.match(cleared.content[0].text, /only a person/);
});
