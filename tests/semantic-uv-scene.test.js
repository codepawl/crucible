import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { needsSemanticUv } from '../src/agent-scene.js';
import { previewHarness } from './support/preview-harness.mjs';

const SEMANTIC = { op: 'uv_unwrap', method: 'semantic' };

function recipeWith(geometry) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'part', type: 'mesh', base: { type: 'box', bevel: 0 }, ...geometry }],
    materials: [{ id: 'paint', color: [0.4, 0.5, 0.6] }],
    nodes: [{ id: 'part', geometry: 'part', material: 'paint' }],
  };
}

test('needsSemanticUv finds a semantic unwrap in edits, stacks, operations and nested v2 geometry', () => {
  assert.equal(needsSemanticUv(recipeWith({ edits: [SEMANTIC] })), true);
  assert.equal(needsSemanticUv(recipeWith({ stack: [{ op: 'mirror', axis: 'x' }, SEMANTIC] })), true);
  assert.equal(needsSemanticUv([{ type: 'edit-mesh', geometry: 'part', edits: [SEMANTIC] }]), true);
  assert.equal(needsSemanticUv([{ type: 'add-geometry', geometry: recipeWith({ stack: [SEMANTIC] }).geometries[0] }]), true);
  assert.equal(needsSemanticUv([{ op: 'bevel' }, SEMANTIC]), true);
  const nestedV2 = { nodes: [{ id: 'a', geo: { type: 'array', item: { type: 'mesh', base: { type: 'box' }, edits: [SEMANTIC] } } }] };
  assert.equal(needsSemanticUv(nestedV2), true);
});

test('needsSemanticUv ignores the other unwrap methods and unrelated mentions', () => {
  assert.equal(needsSemanticUv(null), false);
  assert.equal(needsSemanticUv(undefined), false);
  assert.equal(needsSemanticUv(recipeWith({ edits: [{ op: 'uv_unwrap', method: 'conformal' }, { op: 'uv_unwrap' }] })), false);
  assert.equal(needsSemanticUv(recipeWith({ stack: [{ op: 'uv_project', method: 'semantic' }] })), false);
  assert.equal(needsSemanticUv({ name: 'semantic', note: 'uv_unwrap semantic' }), false);
});

test('the preview page fetches the semantic kernel only for a build that names it, then builds the scene', async () => {
  const harness = previewHarness();
  const plain = harness.preview.create({ recipe: recipeWith({ edits: [{ op: 'uv_unwrap', method: 'conformal' }] }), sessionId: 'plain', backend: 'cpu', memoryBudgetMiB: 192 });
  await plain;
  assert.deepEqual(harness.fetchedUrls(), []);

  await harness.preview.create({ recipe: recipeWith({ edits: [SEMANTIC] }), sessionId: 'edits', backend: 'cpu', memoryBudgetMiB: 192 });
  assert.equal(harness.fetchedUrls().length, 1);
  assert.match(harness.fetchedUrls()[0], /\/vendor\/foil_wasm\.wasm$/);

  await harness.preview.create({ recipe: recipeWith({ stack: [SEMANTIC] }), sessionId: 'stack', backend: 'cpu', memoryBudgetMiB: 192 });
  assert.equal(harness.fetchedUrls().length, 1, 'the kernel loads once and later builds reuse it');
  assert.ok(harness.scene().parts.length > 0);
});

test('scene_apply and edit operations that add a semantic unwrap build on the page', async () => {
  const harness = previewHarness();
  await harness.preview.create({ recipe: recipeWith({ edits: [{ op: 'bevel', width: 0.1, segments: 1 }] }), sessionId: 'apply', backend: 'cpu', memoryBudgetMiB: 192 });
  const applied = await harness.preview.apply({ sessionId: 'apply', expectedRevision: 0, operations: [
    { type: 'edit-mesh', geometry: 'part', edits: [SEMANTIC] },
  ] });
  assert.equal(applied.committed, true);
  const exported = JSON.stringify(harness.preview.exportRecipe({ sessionId: 'apply' }));
  assert.match(exported, /"method":"semantic"/);
});
