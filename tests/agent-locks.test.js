import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene, loadMeshBooleans } from '../src/agent-scene.js';
import { setPartsLocked } from '../src/agent-locks.js';
import { createAgentAssetScene } from '../src/agent-asset.js';
import { parseGltf } from '../src/gltf.js';
import { carAsset } from './fixtures/car-glb.js';
import { previewHarness } from './support/preview-harness.mjs';

await loadMeshBooleans();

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

function refusesAtomically(scene, operations, namedNode, rule) {
  const recipeBefore = JSON.stringify(scene.exportRecipe());
  const revisionBefore = scene.revision;
  const matrixBefore = JSON.stringify(scene.parts.map(part => [part.name, [...part.matrix]]));
  assert.throws(() => agentApply(scene, operations), error => {
    assert.match(error.message, new RegExp(`"${namedNode}"`));
    assert.match(error.message, /by a person|only a person/);
    assert.match(error.message, rule);
    assert.match(error.message, /Nothing was changed/);
    return true;
  });
  assert.equal(JSON.stringify(scene.exportRecipe()), recipeBefore);
  assert.equal(scene.revision, revisionBefore);
  assert.equal(JSON.stringify(scene.parts.map(part => [part.name, [...part.matrix]])), matrixBefore);
}

const SPARES_OPERATION = [{ type: 'operator', name: 'purge-unused' }];

test('an agent batch that moves a locked node is refused, naming it, and the scene is unchanged', () => {
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'D', translation: [1, 1, 1] }, { type: 'set-node', id: 'A', translation: [1, 0, 0] }], 'A', /would change, move, rename or re-parent it/);
});

test('an agent batch that deletes, renames or re-parents a locked node is refused', () => {
  refusesAtomically(lockedScene(), [{ type: 'remove-node', id: 'A' }], 'A', /would remove it/);
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', label: 'Renamed' }], 'A', /would change, move, rename or re-parent it/);
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', parent: 'D' }], 'A', /would change, move, rename or re-parent it/);
});

test('an agent batch that changes the material of a locked node is refused, and another material is free to edit', () => {
  refusesAtomically(lockedScene(), [{ type: 'set-material', id: 'red', color: [0.5, 0, 0] }], 'A', /through the shared material/);
  refusesAtomically(lockedScene(), [{ type: 'set-node', id: 'A', material: 'blue' }], 'A', /would change, move, rename or re-parent it/);
  const scene = lockedScene();
  agentApply(scene, [{ type: 'set-material', id: 'blue', color: [0, 0.5, 1] }]);
  assert.equal(scene.revision, 1);
});

test('editing a mesh shared by a locked and an unlocked node is refused and names the locked one', () => {
  const scene = lockedScene();
  refusesAtomically(scene, [{ type: 'edit-mesh', geometry: 'shared', edits: [{ op: 'flip_normals' }] }], 'A', /through the shared geometry/);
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
  refusesAtomically(scene, [{ type: 'set-node', id: 'C', translation: [0, 5, 0] }], 'G', /would change, move, rename or re-parent it/);
  refusesAtomically(scene, [{ type: 'remove-node', id: 'C' }], 'G', /would remove it/);
  refusesAtomically(scene, [{ type: 'add-node', node: { id: 'F', parent: 'G', geometry: 'plain', material: 'green' } }], 'G', /put a node under it/);
  refusesAtomically(scene, [{ type: 'set-node', id: 'D', parent: 'G' }], 'G', /put a node under it/);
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
  refusesAtomically(lockedScene(), [{ type: 'set-motion', motion: { duration: 1, tracks: [track] } }], 'A', /motion, physics or another setting/);
});

test('an agent cannot set a lock, clear one or write the lock value some other way', () => {
  const scene = lockedScene();
  refusesAtomically(scene, [{ type: 'set-node', id: 'A', properties: {} }], 'A', /lock setting/);
  refusesAtomically(scene, [{ type: 'set-node', id: 'A', properties: { locked: false } }], 'A', /lock setting/);
  refusesAtomically(scene, [{ type: 'set-node', id: 'D', properties: { locked: true } }], 'D', /lock setting/);
  refusesAtomically(scene, [{ type: 'add-node', node: { id: 'F', geometry: 'plain', material: 'green', properties: { locked: true } } }], 'F', /lock setting/);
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

function nestedRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'cutter', type: 'mesh', base: { type: 'box', bevel: 0 } },
      { id: 'host', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'boolean', operation: 'difference', scale: [0.5, 0.5, 2], cutter: { geometry: 'cutter' } }] },
      { id: 'slotted', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: ['red', 'blue'], edits: [{ op: 'material_slot', select: { tag: 'top' }, slot: 1 }] },
      { id: 'plain', type: 'box' },
    ],
    materials: [{ id: 'red', color: [1, 0, 0] }, { id: 'blue', color: [0, 0, 1] }, { id: 'green', color: [0, 1, 0] }, { id: 'extra', color: [1, 1, 1] }],
    nodes: [
      { id: 'Gp', translation: [1, 0, 0] },
      { id: 'P', parent: 'Gp' },
      { id: 'L', parent: 'P', geometry: 'host', material: 'red', properties: { locked: true } },
      { id: 'M', label: 'extra', geometry: 'slotted', material: 'red', translation: [0, 0, 4], properties: { locked: true } },
      { id: 'U', geometry: 'cutter', material: 'green', translation: [5, 0, 0] },
      { id: 'T', geometry: 'plain', material: 'green', translation: [8, 0, 0] },
      { id: 'F', geometry: 'plain', material: 'red', translation: [0, 0, 8], relations: [{ kind: 'attach', to: 'T', side: '+x' }], properties: { locked: true } },
    ],
  };
}

const THROUGH_SHARED = /through the shared/;
const THROUGH_PARENT = /through its parent/;

test('editing a geometry that only a locked node cuts with is refused, even though an unlocked node uses it directly', () => {
  const scene = createAgentScene(nestedRecipe());
  refusesAtomically(scene, [{ type: 'edit-mesh', geometry: 'cutter', edits: [{ op: 'translate', offset: [0, 0.1, 0] }] }], 'L', /through the shared geometry "cutter"/);
});

test('a material that a locked node reaches only through its geometry slots is refused', () => {
  const scene = createAgentScene(nestedRecipe());
  refusesAtomically(scene, [{ type: 'set-material', id: 'blue', color: [0, 0.5, 1] }], 'M', /through the shared material "blue"/);
  refusesAtomically(scene, [{ type: 'edit-mesh', geometry: 'host', edits: [{ op: 'translate', offset: [0, 0.1, 0] }] }], 'L', THROUGH_SHARED);
});

test('a change to a parent that would move, re-parent, delete or hide a locked child is refused', () => {
  const scene = createAgentScene(nestedRecipe());
  refusesAtomically(scene, [{ type: 'set-node', id: 'P', translation: [0, 2, 0] }], 'L', THROUGH_PARENT);
  refusesAtomically(scene, [{ type: 'set-node', id: 'Gp', scale: [2, 2, 2] }], 'L', THROUGH_PARENT);
  refusesAtomically(scene, [{ type: 'set-node', id: 'P', parent: 'U' }], 'L', THROUGH_PARENT);
  refusesAtomically(scene, [{ type: 'remove-node', id: 'P', recursive: true }], 'L', THROUGH_PARENT);
  refusesAtomically(scene, [{ type: 'set-node', id: 'P', visible: false }], 'L', THROUGH_PARENT);
  const track = { kind: 'node', id: 'P', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [2, 0, 0] }] };
  refusesAtomically(scene, [{ type: 'set-motion', motion: { duration: 1, tracks: [track] } }], 'L', THROUGH_PARENT);
});

test('the refusal for a parent tells the agent to ask the person or to work outside the group', () => {
  const scene = createAgentScene(nestedRecipe());
  assert.throws(() => agentApply(scene, [{ type: 'set-node', id: 'P', visible: false }]), /unlock "L", or work on parts outside that group/);
});

test('a parent can still be relabelled and given an unlocked sibling for the locked child', () => {
  const scene = createAgentScene(nestedRecipe());
  agentApply(scene, [{ type: 'set-node', id: 'P', label: 'Group' }, { type: 'add-node', node: { id: 'N', parent: 'P', geometry: 'plain', material: 'green' } }]);
  assert.equal(scene.revision, 1);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'N').parent, 'P');
});

test('an unlocked node that follows a locked one by a relation stays allowed, because it does not change the locked part', () => {
  const scene = createAgentScene(nestedRecipe());
  agentApply(scene, [{ type: 'set-node', id: 'U', relations: [{ kind: 'attach', to: 'M', side: '+x' }] }]);
  assert.equal(scene.revision, 1);
  assert.equal(scene.exportRecipe().nodes.find(node => node.id === 'M').translation[2], 4);
});

test('a node that a locked node follows cannot be moved, hidden, deleted or driven, and its other fields stay free', () => {
  const scene = createAgentScene(nestedRecipe());
  const FOLLOWS = /through "T", which it follows/;
  refusesAtomically(scene, [{ type: 'set-node', id: 'T', translation: [9, 0, 0] }], 'F', FOLLOWS);
  refusesAtomically(scene, [{ type: 'set-node', id: 'T', visible: false }], 'F', FOLLOWS);
  assert.throws(() => agentApply(scene, [{ type: 'remove-node', id: 'T' }]), /relations\[0\]\.to/);
  const track = { kind: 'node', id: 'T', property: 'translation', keyframes: [{ time: 0, value: [8, 0, 0] }, { time: 1, value: [9, 0, 0] }] };
  refusesAtomically(scene, [{ type: 'set-motion', motion: { duration: 1, tracks: [track] } }], 'F', FOLLOWS);
  agentApply(scene, [{ type: 'set-node', id: 'T', material: 'blue' }]);
  assert.equal(scene.revision, 1);
});

test('a label equal to an entry ID is not a reference, and a true reference still blocks', () => {
  const scene = createAgentScene(nestedRecipe());
  agentApply(scene, [{ type: 'set-material', id: 'extra', color: [0.5, 0.5, 0.5] }]);
  assert.equal(scene.revision, 1);
  refusesAtomically(scene, [{ type: 'set-material', id: 'red', color: [0.5, 0, 0] }], 'L', /through the shared material "red"/);
});

function skinnedRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'block', type: 'box', bevel: 0 }, { id: 'ground', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    materials: [{ id: 'paint', color: [1, 0, 0] }],
    armatures: [
      { id: 'rig', prefix: 'rig-', parent: 'RP', bones: [{ name: 'root', parent: null, head: [0, 0, 0], tail: [0, 0.5, 0] }, { name: 'arm', parent: 'root', head: [0, 0.5, 0], tail: [0, 1, 0] }] },
      { id: 'free', prefix: 'free-', bones: [{ name: 'root', parent: null, head: [0, 0, 0], tail: [0, 0.5, 0] }] },
    ],
    nodes: [
      { id: 'RP' },
      { id: 'LK', geometry: 'block', material: 'paint', skin: { armature: 'rig', maxDistance: 5 }, properties: { locked: true } },
      { id: 'I', geometry: 'ground', material: 'paint', instances: { grid: { counts: [2, 1, 1], spacing: [2, 1, 1] } }, properties: { locked: true } },
      { id: 'X', geometry: 'ground', material: 'paint', translation: [6, 0, 0] },
      { id: 'Y', geometry: 'ground', material: 'paint', translation: [7, 0, 0] },
      { id: 'Q', geometry: 'ground', material: 'paint', translation: [0, 0, 9] },
      { id: 'LC', parent: 'Q', geometry: 'block', material: 'paint', properties: { locked: true } },
    ],
  };
}

function trackFor(id, property, value) {
  return { kind: 'node', id, property, keyframes: [{ time: 0, value: property === 'rotation' ? [0, 0, 0, 1] : [0, 0, 0] }, { time: 1, value }] };
}

const POSE_ROUTES = /part of its armature|a parent of "rig"/;

test('a locked skinned mesh cannot be posed through its bones, its armature root or the root parent', () => {
  const scene = createAgentScene(skinnedRecipe());
  const motion = track => [{ type: 'set-motion', motion: { duration: 1, tracks: [track] } }];
  refusesAtomically(scene, motion(trackFor('rig-arm', 'rotation', [0, 0.7, 0, 0.7])), 'LK', POSE_ROUTES);
  refusesAtomically(scene, motion(trackFor('rig', 'translation', [0, 3, 0])), 'LK', POSE_ROUTES);
  const driver = { target: { kind: 'node', id: 'rig-arm', property: 'translation', component: 'x' }, expression: 1 };
  refusesAtomically(scene, [{ type: 'set-motion', motion: { duration: 1, drivers: [driver] } }], 'LK', POSE_ROUTES);
  refusesAtomically(scene, [{ type: 'set-node', id: 'RP', translation: [0, 4, 0] }], 'LK', /a parent of "rig"/);
});

test('an armature that no locked node uses can still be posed', () => {
  const scene = createAgentScene(skinnedRecipe());
  agentApply(scene, [{ type: 'set-motion', motion: { duration: 1, tracks: [trackFor('free-root', 'rotation', [0, 0.7, 0, 0.7])] } }]);
  assert.equal(scene.revision, 1);
});

test('align works on unrelated nodes and is refused for a locked node or a parent that carries one', () => {
  const scene = createAgentScene(skinnedRecipe());
  const align = (nodes, mode = 'max') => [{ type: 'operator', name: 'align', nodes, axis: 'x', mode }];
  agentApply(scene, align(['X', 'Y']));
  assert.equal(scene.revision, 1);
  refusesAtomically(scene, align(['X', 'LC']), 'LC', /would change, move, rename or re-parent it/);
  refusesAtomically(scene, align(['X', 'Q']), 'LC', /through its parent "Q"/);
});

test('editing the geometry of an instanced locked node is refused even though an unlocked node uses it', () => {
  const scene = createAgentScene(skinnedRecipe());
  refusesAtomically(scene, [{ type: 'edit-mesh', geometry: 'ground', edits: [{ op: 'translate', offset: [0, 0.1, 0] }] }], 'I', /through the shared geometry "ground"/);
});

test('an agent can still change the camera, the environment lights and an unlocked node in a scene with a lock', () => {
  const scene = createAgentScene(skinnedRecipe());
  agentApply(scene, [
    { type: 'set-camera', eye: [3, 3, 9] },
    { type: 'set-environment', environment: { pointLights: [{ position: [1, 2, 3], intensity: 12 }] } },
  ]);
  agentApply(scene, [{ type: 'set-environment', environment: { pointLights: [{ position: [2, 2, 3], intensity: 5 }] } }]);
  assert.equal(scene.revision, 2);
  assert.deepEqual(scene.exportRecipe().camera.eye, [3, 3, 9]);
});

function relatedRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [1, 0, 0] }],
    nodes: [
      { id: 'FL', geometry: 'box', material: 'paint', scale: [10, 0.1, 10] },
      { id: 'LF', geometry: 'box', material: 'paint', relations: [{ kind: 'attach', to: 'FL', side: '+y' }] },
      { id: 'U', geometry: 'box', material: 'paint', translation: [5, 0, 0] },
    ],
  };
}

test('a locked node that a relation places keeps accepting unrelated agent calls despite float drift in the solve', () => {
  const scene = createAgentScene(relatedRecipe());
  setPartsLocked(scene, ['LF']);
  const read = () => scene.exportRecipe().nodes.find(node => node.id === 'LF').translation;
  const start = read();
  agentApply(scene, [{ type: 'set-camera', eye: [3, 3, 9] }]);
  for (let step = 0; step < 50; step += 1) agentApply(scene, [{ type: 'set-node', id: 'U', translation: [5 + step, 0, 0] }]);
  assert.equal(scene.revision, 52);
  assert.equal(JSON.stringify(read()), JSON.stringify(start));
  refusesAtomically(scene, [{ type: 'set-node', id: 'LF', scale: [1.001, 1, 1] }], 'LF', /would change, move, rename or re-parent it/);
});

function walkRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [1, 0, 0] }],
    nodes: [
      { id: 'G', geometry: 'box', material: 'paint', translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      { id: 'C', parent: 'G', geometry: 'box', material: 'paint', translation: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    ],
  };
}

for (const [lockedId, walkedId] of [['G', 'G'], ['C', 'G']]) {
  for (const field of ['translation', 'scale', 'rotation']) {
    test(`2000 agent steps of 5e-7 on the ${field} of ${walkedId === lockedId ? 'a locked node' : 'a pose-protected parent'} leave its bytes as they were`, () => {
      const scene = createAgentScene(walkRecipe());
      setPartsLocked(scene, [lockedId]);
      const read = () => scene.exportRecipe().nodes.find(node => node.id === walkedId)[field];
      const start = JSON.stringify(read());
      for (let step = 0; step < 2000; step += 1) {
        const next = [...read()];
        next[0] += 5e-7;
        try {
          agentApply(scene, [{ type: 'set-node', id: walkedId, [field]: next }]);
        } catch (error) {
          assert.match(error.message, /by a person/);
        }
        assert.equal(JSON.stringify(read()), start);
      }
      personApply(scene, [{ type: 'set-node', id: walkedId, [field]: field === 'rotation' ? [0, 0, 0.1, 0.99] : [2, 2, 2] }]);
      assert.notEqual(JSON.stringify(read()), start, 'a person call still moves it');
    });
  }
}

test('an imported asset scene cannot hold a lock, so no lock goes unenforced there', async () => {
  const asset = await parseGltf(carAsset());
  try {
    const recipe = { format: 'crucible.asset', schemaVersion: 1, assetId: 'ca'.repeat(32) };
    assert.throws(() => createAgentAssetScene(asset, { ...recipe, root: { properties: { locked: true } } }), /properties/);
    assert.throws(() => createAgentAssetScene(asset, { ...recipe, nodeOverrides: [{ id: 'body', properties: { locked: true } }] }), /properties/);
    assert.throws(() => createAgentAssetScene(asset, recipe).apply([{ type: 'set-root', properties: { locked: true } }], { expectedRevision: 0 }), /properties/);
  } finally {
    asset.dispose();
  }
});
