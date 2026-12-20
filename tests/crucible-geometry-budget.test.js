import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareOperations, prepareRecipe } from '../bin/crucible-geometry-budget.mjs';
import { estimateGeoVertices } from '../packages/scene-v2/index.mjs';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';

const box = { type: 'box', size: [1, 1, 2], bevel: 0.05 };
const array = (count, item = box, offset = [2, 0, 0]) => ({ type: 'array', count, offset, item });
const scene = (...nodes) => ({ format: 'crucible.scene', schemaVersion: 2, nodes });
const row = (id, count) => ({ id, geo: array(count) });

test('share an over-budget row before compilation, preserving material, pose and authored input', async () => {
  const recipe = scene({ ...row('rail', 220), translation: [1, 2, 3], material: 'steel' });
  recipe.materials = [{ id: 'steel', color: [0.2, 0.2, 0.2] }];
  const before = structuredClone(recipe);
  assert.throws(() => estimateGeoVertices(recipe.nodes[0].geo), /258720 estimated vertices/);
  const result = prepareRecipe(recipe);
  assert.deepEqual(recipe, before);
  assert.deepEqual(prepareRecipe(recipe), result);
  assert.equal(prepareRecipe(result.recipe).recipe, result.recipe);
  assert.equal(estimateGeoVertices(result.recipe.nodes[0].geo), 1176);
  assert.deepEqual(result.hints, []);
  await loadAgentSceneModules(result.recipe);
  const live = createAgentScene(result.recipe);
  assert.equal(live.parts.length, 220);
  const last = live.parts.find(part => part.name === 'rail.__inst.219');
  assert.deepEqual(Array.from(last.matrix.slice(12, 15)), [439, 2, 3]);
  const exported = live.exportRecipe();
  assert.equal(exported.nodes.length, 1);
  assert.equal(exported.nodes[0].material, 'steel');
});

test('a repeated stack can share both independent axes and keep a repeated offset on the same axis', () => {
  const layer = array(7, array(4, box, [0, 3, 0]), [5, 0, 0]);
  const stack = array(12, array(4, layer, [0, 0, -3]), [0, 0, -45]);
  const { recipe } = prepareRecipe(scene({ id: 'yard', geo: stack }));
  const geo = recipe.nodes[0].geo;
  assert.deepEqual(geo.grid, { counts: [7, 1, 12], spacing: [5, 0, -45] });
  assert.deepEqual(geo.item, array(4, layer.item, [0, 0, -3]));
  assert.equal(estimateGeoVertices(geo), 16 * 1176);
});

test('the combined scene budget triggers sharing of the largest array only', () => {
  const first = row('posts', 100);
  const second = row('rails', 150);
  const result = prepareRecipe(scene(first, second));
  assert.equal(result.recipe.nodes[0], first);
  assert.equal(result.recipe.nodes[1].geo.realize, false);
  assert.equal(prepareRecipe(scene(first)).recipe.nodes[0], first);
});

test('edits charge the live scene and change only eligible set-node and add-node geometry', () => {
  const existing = scene(row('existing', 120), { id: 'trim' });
  const material = { type: 'set-material', id: 'steel', roughness: 0.3 };
  const edit = { type: 'set-node', id: 'trim', geo: array(125) };
  const added = { type: 'add-node', node: row('bolts', 100) };
  const batch = [material, edit, added];
  const original = structuredClone(batch);
  const { operations, hints } = prepareOperations(batch, existing);
  assert.deepEqual(hints, []);
  assert.deepEqual(batch, original);
  assert.equal(operations[0], material);
  assert.deepEqual(operations[1], { ...edit, geo: { ...edit.geo, realize: false } });
  assert.deepEqual(operations[2].node.geo, { ...added.node.geo, realize: false });
  assert.equal(existing.nodes[0].geo.realize, undefined);
});

test('honour explicit realization and welding, and leave constrained nodes intact with a local remedy', () => {
  for (const extra of [{ realize: true }, { merge: 0.01 }, { relativeOffset: [1, 0, 0] }]) {
    const input = scene({ id: 'fin', geo: { ...array(220), ...extra } });
    const { recipe, hints } = prepareRecipe(input);
    assert.equal(recipe, input);
    assert.match(hints[0], /258720.*subdivisions.*fin/);
  }
  const batch = [{ type: 'set-node', id: 'fin', geo: array(220) }];
  const result = prepareOperations(batch, scene({ id: 'fin', place: { kind: 'rest_on', to: 'ground' } }));
  assert.equal(result.operations, batch);
  assert.match(result.hints[0], /fin/);
});

test('bound expanded nodes for grid and curved placements, including existing instances', () => {
  const grid = { type: 'array', grid: { counts: [32, 64, 1], spacing: [2, 2, 0] }, item: box };
  const curve = { type: 'array', curve: { count: 2048, points: [[0, 0, 0], [0, 80, 0]] }, item: box };
  const result = prepareRecipe(scene({ id: 'rail', geo: grid }, { id: 'rim', geo: curve }));
  assert.equal(result.recipe.nodes[0].geo.realize, false);
  assert.equal(result.recipe.nodes[1].geo.realize, undefined);
  assert.match(result.hints[0], /rim/);
  const edits = [{ type: 'add-node', node: { id: 'rim', geo: curve } }];
  assert.equal(prepareOperations(edits, scene(result.recipe.nodes[0])).operations, edits);
});

test('leave unsupported versions, malformed arrays and excessive sizes to MCP validation', () => {
  const deep = array(2);
  deep.item = deep;
  for (const input of [
    { ...scene(row('legacy', 220)), schemaVersion: 1 },
    { nodes: null }, scene({ id: 'too-deep', geo: deep }),
    scene(row('count', 999999)), scene({ id: 'invalid', geo: { type: 'array', grid: {}, item: box } }),
    scene(...Array(4097).fill(row('item', 220))),
  ]) assert.equal(prepareRecipe(input).recipe, input);
  const batch = Array(257).fill({ type: 'add-node', node: row('item', 220) });
  assert.equal(prepareOperations(batch).operations, batch);
});

test('preserve user IDs that would collide with generated instance names', () => {
  const recipe = scene(row('fin', 220), { id: 'fin.__inst.0' });
  assert.equal(prepareRecipe(recipe).recipe, recipe);
});

test('preflight estimates agree with scene-v2 defaults on repeated primitive geometry', () => {
  const shapes = [
    { type: 'box' },
    { type: 'sphere' },
    { type: 'torus' },
    { type: 'line', from: [0, 0, 0], to: [0, 1, 0] },
    { type: 'cone', segments: 12 },
    { type: 'cylinder' },
    { type: 'cylinder', bevel: 0.01, bevelSegments: 3 },
  ];
  for (const shape of shapes) {
    const geo = { ...array(128, array(128, shape)), realize: true };
    const vertices = estimateGeoVertices(geo, { maxVertices: Number.MAX_SAFE_INTEGER });
    const { hints } = prepareRecipe(scene({ id: 'repeat', geo }));
    assert.ok(hints[0].startsWith('Estimated ' + vertices + ' vertices'), shape.type);
  }
});
