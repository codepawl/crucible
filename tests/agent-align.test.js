import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { OPERATOR_CAPABILITIES } from '../src/agent-operators.js';

const TOLERANCE = 1e-6;
const QUARTER_TURN_Y = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const TILT = [Math.sin(0.3), 0, Math.sin(0.2), Math.sqrt(1 - Math.sin(0.3) ** 2 - Math.sin(0.2) ** 2)];

function recipeWith(nodes, extra = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.3, 0.2] }],
    nodes: nodes.map(({ group, ...node }) => (group ? node : { geometry: 'cube', material: 'paint', ...node })),
    ...extra,
  };
}

function threeTurnedBoxes() {
  return recipeWith([
    { id: 'a', translation: [0.4, 0, 0], scale: [1, 1, 1] },
    { id: 'b', translation: [3, 1, 0.5], scale: [2, 1, 1], rotation: QUARTER_TURN_Y },
    { id: 'c', translation: [-2, 0.2, 2], scale: [1, 0.5, 3], rotation: TILT },
  ]);
}

function rotate([x, y, z, w], [px, py, pz]) {
  const tx = 2 * (y * pz - z * py);
  const ty = 2 * (z * px - x * pz);
  const tz = 2 * (x * py - y * px);
  return [px + w * tx + y * tz - z * ty, py + w * ty + z * tx - x * tz, pz + w * tz + x * ty - y * tx];
}

// World bounds computed here from the recipe, independent of the code under test; the cube is 1 m on a side.
function worldBounds(recipe, id) {
  const node = recipe.nodes.find(entry => entry.id === id);
  const scale = node.scale ?? [1, 1, 1];
  const corners = [];
  for (let corner = 0; corner < 8; corner++) {
    const local = [0, 1, 2].map(axis => ((corner >> axis) & 1 ? 0.5 : -0.5) * scale[axis]);
    const turned = rotate(node.rotation ?? [0, 0, 0, 1], local);
    corners.push(turned.map((value, axis) => value + (node.translation ?? [0, 0, 0])[axis]));
  }
  const min = [0, 1, 2].map(axis => Math.min(...corners.map(corner => corner[axis])));
  const max = [0, 1, 2].map(axis => Math.max(...corners.map(corner => corner[axis])));
  return { min, max, center: min.map((value, axis) => (value + max[axis]) / 2) };
}

function apply(scene, operation) {
  const before = scene.exportRecipe();
  scene.apply([{ type: 'operator', ...operation }], { expectedRevision: scene.inspect().revision });
  return describeApplication(before, scene.exportRecipe(), [{ type: 'operator', ...operation }]);
}

function close(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < TOLERANCE, `${label}: ${actual} is not ${expected}`);
}

test('align min on x gives three turned, differently sized boxes one world minimum', () => {
  const scene = createAgentScene(threeTurnedBoxes());
  const before = scene.exportRecipe();
  const lowest = Math.min(...['a', 'b', 'c'].map(id => worldBounds(before, id).min[0]));
  apply(scene, { name: 'align', nodes: ['a', 'b', 'c'], axis: 'x', mode: 'min' });
  const after = scene.exportRecipe();
  for (const id of ['a', 'b', 'c']) close(worldBounds(after, id).min[0], lowest, `${id} min x`);
  for (const id of ['a', 'b', 'c']) {
    const index = (recipe, axis) => recipe.nodes.find(node => node.id === id).translation[axis];
    close(index(after, 1), index(before, 1), `${id} y unchanged`);
    close(index(after, 2), index(before, 2), `${id} z unchanged`);
  }
});

test('center on two axes at once lands every centre on the selection centre', () => {
  const scene = createAgentScene(threeTurnedBoxes());
  const before = scene.exportRecipe();
  const bounds = ['a', 'b', 'c'].map(id => worldBounds(before, id));
  const middle = axis => (Math.min(...bounds.map(entry => entry.min[axis])) + Math.max(...bounds.map(entry => entry.max[axis]))) / 2;
  const answer = apply(scene, { name: 'align', nodes: ['a', 'b', 'c'], axis: ['x', 'z'], mode: 'center' });
  const after = scene.exportRecipe();
  for (const id of ['a', 'b', 'c']) {
    close(worldBounds(after, id).center[0], middle(0), `${id} centre x`);
    close(worldBounds(after, id).center[2], middle(2), `${id} centre z`);
  }
  assert.match(answer.results[0].changed, /aligned center on xz to selection: moved 3 of 3, now at /);
});

test('to a node id and to a number', () => {
  const scene = createAgentScene(threeTurnedBoxes());
  const before = scene.exportRecipe();
  apply(scene, { name: 'align', nodes: ['a', 'c'], axis: 'y', mode: 'max', to: 'b' });
  let after = scene.exportRecipe();
  close(worldBounds(after, 'a').max[1], worldBounds(before, 'b').max[1], 'a to b');
  close(worldBounds(after, 'c').max[1], worldBounds(before, 'b').max[1], 'c to b');
  assert.deepEqual(after.nodes.find(node => node.id === 'b'), before.nodes.find(node => node.id === 'b'));
  apply(scene, { name: 'align', nodes: ['a', 'b', 'c'], axis: 'z', mode: 'min', to: 7.5 });
  after = scene.exportRecipe();
  for (const id of ['a', 'b', 'c']) close(worldBounds(after, id).min[2], 7.5, `${id} to 7.5`);
});

test('to first and to last use that node as the line', () => {
  const scene = createAgentScene(threeTurnedBoxes());
  const before = scene.exportRecipe();
  apply(scene, { name: 'align', nodes: ['c', 'a', 'b'], axis: 'x', mode: 'center', to: 'last' });
  for (const id of ['a', 'c']) close(worldBounds(scene.exportRecipe(), id).center[0], worldBounds(before, 'b').center[0], id);
  apply(scene, { name: 'align', nodes: ['c', 'a', 'b'], axis: 'y', mode: 'max', to: 'first' });
  for (const id of ['a', 'b']) close(worldBounds(scene.exportRecipe(), id).max[1], worldBounds(before, 'c').max[1], id);
});

function fiveBoxes() {
  return recipeWith([
    { id: 'p1', translation: [0, 0, 0] },
    { id: 'p2', translation: [1.5, 0, 0], scale: [3, 1, 1] },
    { id: 'p3', translation: [2.2, 0, 0], scale: [1, 1, 1], rotation: TILT },
    { id: 'p4', translation: [7, 0, 0], scale: [0.5, 1, 1] },
    { id: 'p5', translation: [10, 0, 0], scale: [2, 1, 1], rotation: QUARTER_TURN_Y },
  ]);
}

test('distribute gaps gives equal gaps and leaves the two outermost where they are', () => {
  const scene = createAgentScene(fiveBoxes());
  const before = scene.exportRecipe();
  apply(scene, { name: 'distribute', nodes: ['p5', 'p3', 'p1', 'p4', 'p2'], axis: 'x', mode: 'gaps' });
  const after = scene.exportRecipe();
  const ordered = ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => worldBounds(after, id)).sort((left, right) => left.center[0] - right.center[0]);
  const gaps = ordered.slice(1).map((entry, index) => entry.min[0] - ordered[index].max[0]);
  for (const gap of gaps) close(gap, gaps[0], 'gap');
  for (const id of ['p1', 'p5']) assert.deepEqual(after.nodes.find(node => node.id === id).translation, before.nodes.find(node => node.id === id).translation);
});

test('distribute centers gives equal pitch; spacing is exact', () => {
  const scene = createAgentScene(fiveBoxes());
  apply(scene, { name: 'distribute', nodes: ['p1', 'p2', 'p3', 'p4', 'p5'], axis: 'x', mode: 'centers' });
  const centers = ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => worldBounds(scene.exportRecipe(), id).center[0]);
  const pitch = centers[1] - centers[0];
  centers.slice(1).forEach((value, index) => close(value - centers[index], pitch, 'pitch'));
  const spaced = createAgentScene(fiveBoxes());
  const first = worldBounds(spaced.exportRecipe(), 'p1');
  apply(spaced, { name: 'distribute', nodes: ['p1', 'p2', 'p3', 'p4', 'p5'], axis: 'x', mode: 'gaps', spacing: 0.5 });
  const placed = ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => worldBounds(spaced.exportRecipe(), id));
  close(placed[0].min[0], first.min[0], 'first stays');
  placed.slice(1).forEach((entry, index) => close(entry.min[0] - placed[index].max[0], 0.5, 'gap 0.5'));
});

test('a child of a moved parent keeps its local transform and moves with it', () => {
  const recipe = recipeWith([
    { id: 'arm', translation: [5, 0, 0], scale: [1, 1, 1] },
    { id: 'hand', parent: 'arm', translation: [0, 2, 0], rotation: QUARTER_TURN_Y },
    { id: 'post', translation: [0, 0, 0] },
  ]);
  const scene = createAgentScene(recipe);
  const handBefore = structuredClone(scene.exportRecipe().nodes.find(node => node.id === 'hand'));
  apply(scene, { name: 'align', nodes: ['arm', 'post'], axis: 'x', mode: 'min' });
  const after = scene.exportRecipe();
  assert.deepEqual(after.nodes.find(node => node.id === 'hand'), handBefore);
  close(worldBounds(after, 'arm').min[0], worldBounds(after, 'post').min[0], 'arm and post');
});

test('a node under a scaled, turned parent still lands on the line', () => {
  const recipe = recipeWith([
    { id: 'rig', group: true, translation: [1, 0, 0], scale: [2, 2, 2], rotation: QUARTER_TURN_Y },
    { id: 'part', parent: 'rig', translation: [0.5, 0, 0] },
    { id: 'post', translation: [-4, 0, 0] },
  ]);
  const scene = createAgentScene(recipe);
  apply(scene, { name: 'align', nodes: ['part', 'post'], axis: 'z', mode: 'center', to: 3 });
  // Turning a quarter about y sends the rig's local x to world -z, and the rig scales by 2: the part's centre z is 3 now.
  const part = scene.exportRecipe().nodes.find(node => node.id === 'part');
  const worldZ = -2 * part.translation[0];
  close(worldZ, 3, 'part centre z');
  part.translation.slice(1).forEach(value => close(value, 0, 'other axes'));
});

function refused(recipe, operation, pattern) {
  const scene = createAgentScene(recipe);
  const bytes = JSON.stringify(scene.exportRecipe());
  const revision = scene.inspect().revision;
  assert.throws(() => scene.apply([{ type: 'operator', ...operation }], { expectedRevision: revision }), pattern);
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
  assert.equal(scene.inspect().revision, revision);
}

test('refusals name the node and leave the recipe byte-identical', () => {
  const animated = recipeWith(
    [{ id: 'a' }, { id: 'b', translation: [3, 0, 0] }],
    { motion: { duration: 1, tracks: [{ kind: 'node', id: 'b', property: 'translation', keyframes: [{ time: 0, value: [3, 0, 0] }, { time: 1, value: [4, 0, 0] }] }] } },
  );
  refused(animated, { name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'min' }, /"b".*motion track/);
  const constrained = recipeWith(
    [{ id: 'a' }, { id: 'b', translation: [3, 0, 0] }, { id: 'c', translation: [6, 0, 0] }],
    { motion: { duration: 1, tracks: [], constraints: [{ type: 'copy_location', node: 'b', target: 'c' }] } },
  );
  refused(constrained, { name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'min' }, /"b".*constraint/);
  const related = recipeWith([{ id: 'a' }, { id: 'b', translation: [3, 0, 0], relations: [{ kind: 'attach', to: 'a', side: '+x' }] }]);
  refused(related, { name: 'distribute', nodes: ['a', 'b', 'a'], axis: 'x', mode: 'gaps' }, /"a" is listed twice/);
  refused(related, { name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'min' }, /"b".*relations/);
  const plain = recipeWith([{ id: 'a' }, { id: 'b', translation: [3, 0, 0] }, { id: 'c', translation: [6, 0, 0] }]);
  refused(plain, { name: 'align', nodes: ['a', 'ghost'], axis: 'x', mode: 'min' }, /"ghost" is not one/);
  refused(plain, { name: 'align', nodes: ['a', 'b', 'a'], axis: 'x', mode: 'min' }, /"a" is listed twice/);
  refused(plain, { name: 'align', nodes: ['a'], axis: 'x', mode: 'min' }, /2 to 64/);
  refused(plain, { name: 'align', nodes: ['a', 'b'], axis: 'w', mode: 'min' }, /x, y or z/);
  refused(plain, { name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'left' }, /one of min, center, max/);
  refused(plain, { name: 'align', nodes: ['a', 'b'], axis: 'x', mode: 'min', to: 'nowhere' }, /first, last, selection/);
  refused(plain, { name: 'distribute', nodes: ['a', 'b', 'c'], axis: 'x', mode: 'gaps', spacing: -1 }, /0 or more/);
});

test('an empty group has no bounds and a parent listed with its child is refused by name', () => {
  const grouped = recipeWith([
    { id: 'crate' },
    { id: 'empty-rig', group: true, translation: [4, 0, 0] },
    { id: 'rig', group: true, translation: [4, 0, 0] },
    { id: 'tip', parent: 'rig', translation: [0, 1, 0] },
  ]);
  refused(grouped, { name: 'align', nodes: ['crate', 'empty-rig'], axis: 'x', mode: 'min' }, /"empty-rig" is a group/);
  refused(grouped, { name: 'align', nodes: ['rig', 'tip'], axis: 'x', mode: 'min' }, /"tip" is under "rig"/);
});

test('non-empty groups align and distribute using their recursive subtree bounds', () => {
  const grouped = recipeWith([
    { id: 'anchor', translation: [0, 0, 0] },
    { id: 'rig', group: true, translation: [5, 2, 0] },
    { id: 'sub', group: true, parent: 'rig', translation: [1, 0, 0] },
    { id: 'arm-a', parent: 'sub', translation: [-1, 0, 0] },
    { id: 'arm-b', parent: 'sub', translation: [1, 0, 0] },
    { id: 'far', translation: [12, 0, 0] },
  ]);
  const scene = createAgentScene(grouped);
  apply(scene, { name: 'align', nodes: ['anchor', 'rig'], axis: ['x', 'y'], mode: 'min', to: 'first' });
  const anchorBounds = scene.inspect({ ids: ['anchor'], includeBounds: true }).nodes[0].bounds;
  const rigBounds = scene.inspect({ ids: ['rig'], includeBounds: true }).nodes[0].bounds;
  assert.ok(Math.abs(rigBounds.min[0] - anchorBounds.min[0]) < TOLERANCE, 'group min x aligns to anchor min x');
  assert.ok(Math.abs(rigBounds.min[1] - anchorBounds.min[1]) < TOLERANCE, 'group min y aligns to anchor min y');
  assert.ok(Math.abs((rigBounds.max[0] - rigBounds.min[0]) - 3) < TOLERANCE, 'group preserves full nested width of 3 m');

  apply(scene, { name: 'distribute', nodes: ['anchor', 'rig', 'far'], axis: 'x', mode: 'gaps' });
  const [aAfter, rigAfter, farAfter] = scene.inspect({ ids: ['anchor', 'rig', 'far'], includeBounds: true }).nodes.map(node => node.bounds);
  const leftGap = rigAfter.min[0] - aAfter.max[0];
  const rightGap = farAfter.min[0] - rigAfter.max[0];
  assert.ok(Math.abs(leftGap - rightGap) < TOLERANCE, `equal gaps around distributed group (${leftGap} vs ${rightGap})`);
});

test('parts too wide for the span are refused with the way out', () => {
  const crowded = recipeWith([{ id: 'a' }, { id: 'b', translation: [0.2, 0, 0], scale: [4, 1, 1] }, { id: 'c', translation: [1, 0, 0] }]);
  refused(crowded, { name: 'distribute', nodes: ['a', 'b', 'c'], axis: 'x', mode: 'gaps' }, /pass spacing/);
});

test('one undo step restores the bytes', () => {
  const scene = createAgentScene(threeTurnedBoxes());
  const bytes = JSON.stringify(scene.exportRecipe());
  const start = scene.inspect().revision;
  apply(scene, { name: 'align', nodes: ['a', 'b', 'c'], axis: ['x', 'y'], mode: 'min' });
  assert.notEqual(JSON.stringify(scene.exportRecipe()), bytes);
  assert.equal(scene.inspect().revision, start + 1);
  scene.restoreRevision(start, { expectedRevision: scene.inspect().revision });
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
});

test('the same input gives the same bytes and a second call finds nothing to move', () => {
  const first = createAgentScene(threeTurnedBoxes());
  const second = createAgentScene(threeTurnedBoxes());
  const operation = { name: 'align', nodes: ['a', 'b', 'c'], axis: ['x', 'y'], mode: 'min' };
  apply(first, operation);
  apply(second, operation);
  assert.equal(JSON.stringify(first.exportRecipe()), JSON.stringify(second.exportRecipe()));
  const again = apply(first, operation);
  assert.match(again.results[0].changed ?? again.results[0].warning, /already in place|no change/);
});

test('the answer lists moved nodes with a cap and a count', () => {
  const many = recipeWith(Array.from({ length: 12 }, (_, index) => ({ id: `n${index}`, translation: [index * 3, 0, 0] })));
  const scene = createAgentScene(many);
  const answer = apply(scene, { name: 'align', nodes: many.nodes.map(node => node.id), axis: 'x', mode: 'min', to: -0.5 });
  assert.match(answer.results[0].changed, /moved 11 of 12, now at n1 \(0, 0, 0\), n2 .* and 3 more$/);
});

test('the operators topic lists both with their fields', async () => {
  assert.match(OPERATOR_CAPABILITIES.align, /^\{ nodes, axis, mode, to \}/);
  assert.match(OPERATOR_CAPABILITIES.distribute, /^\{ nodes, axis, mode, spacing \}/);
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 64 });
  try {
    const topic = (await runtime.capabilities()).scene.operators;
    assert.deepEqual(Object.keys(topic).sort(), ['align', 'apply-transform-visual', 'bake-sculpt-to-low', 'bake-sim-keys', 'distribute', 'extract-part', 'insert-part', 'link-data', 'make-single-user', 'purge-unused', 'revert-operation', 'set-display']);
  } finally {
    await runtime.close();
  }
});

test('scene_apply aligns through the MCP server', async context => {
  const scene = createAgentScene(threeTurnedBoxes());
  const runtime = {
    scene,
    activeSessionId: () => null,
    async close() {},
    async capabilities() { return { scene: {} }; },
    async apply({ operations, expectedRevision }) { return scene.apply(operations, { expectedRevision }); },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'align-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  const operations = [{ type: 'operator', name: 'align', nodes: ['a', 'b', 'c'], axis: 'x', mode: 'min' }];
  const applied = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: 0, operations } });
  assert.notEqual(applied.isError, true, applied.content?.[0]?.text);
  const after = scene.exportRecipe();
  close(worldBounds(after, 'a').min[0], worldBounds(after, 'c').min[0], 'through MCP');
  const refusal = await client.callTool({ name: 'scene_apply', arguments: { expectedRevision: scene.inspect().revision, operations: [{ type: 'operator', name: 'align', nodes: ['a', 'zzz'], axis: 'x', mode: 'min' }] } });
  assert.equal(refusal.isError, true);
  assert.match(refusal.content[0].text, /"zzz" is not one/);
});
