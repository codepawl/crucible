import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { sceneResources } from '../scripts/large-scene-transfer.mjs';

function movingNodes(lastCount) {
  const counts = [...Array(9).fill(182), 180, lastCount];
  const nodes = counts.map((_, index) => ({ id: 'part' + index, geometry: 'box', material: 'plain' }));
  const tracks = counts.map((count, index) => ({
    kind: 'node', id: nodes[index].id, property: 'translation',
    keyframes: Array.from({ length: count }, (_, frame) => ({
      time: frame / (count - 1), value: [index, frame / (count - 1), 0],
    })),
  }));
  return {
    format: 'crucible.scene', schemaVersion: 2, geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'plain' }], nodes, motion: { duration: 1, tracks },
  };
}

const estimate = recipe => sceneResources(recipe, [], false, 100);

test('the estimate and creation agree at 2047, 2048, 2049 and 2067 keys without changing the samples', () => {
  for (const count of [229, 230, 231, 249]) {
    const recipe = movingNodes(count);
    const before = structuredClone(recipe);
    const { keyframeBudget, measured, exceeded } = estimate(recipe);
    assert.deepEqual(recipe, before);
    assert.equal(measured.keyframes, 1818 + count);
    assert.equal(keyframeBudget.remaining, Math.max(0, 230 - count));
    assert.equal(keyframeBudget.excess, Math.max(0, count - 230));
    if (count <= 230) {
      assert.deepEqual(exceeded, []);
      assert.equal(keyframeBudget.firstOverflow, undefined);
      const scene = createAgentScene(recipe);
      const pair = { from: 'part0', to: 'part10', relation: 'attached', fromPoint: [10, 0, 0] };
      const { measure } = scene.inspect({ measure: { kind: 'contacts', fps: 24, endFrame: 23, pairs: [pair] } });
      assert.equal(measure.pairs[0].checked, 24);
      assert.ok(measure.pairs[0].maxDeviation < 1e-6);
    } else {
      assert.deepEqual(exceeded, ['keyframes']);
      assert.deepEqual(keyframeBudget.firstOverflow, {
        path: 'motion.tracks[10].keyframes', count, available: 230, excess: count - 230,
      });
      assert.throws(() => createAgentScene(recipe), /tracks\[10\].*230.*2048/);
    }
  }
});

test('a repeated endpoint is separate from overflow and respects endpoint rounding', () => {
  const recipe = movingNodes(229);
  const keys = recipe.motion.tracks[10].keyframes;
  keys.push({ ...keys.at(-1), time: 1 + 1e-10 });
  const { keyframeBudget, exceeded } = estimate(recipe);
  assert.deepEqual(exceeded, []);
  assert.deepEqual(keyframeBudget.duplicate, { path: 'motion.tracks[10].keyframes[229].time', time: 1 });
  assert.throws(() => createAgentScene(recipe), /distinct times/);
});

test('IK shares the total and the larger host budget stays explicit', () => {
  const recipe = movingNodes(229);
  recipe.motion.ik = [{ type: 'aim', joint: 'part0', forward: [1, 0, 0], target: {
    keyframes: [{ time: 0, value: [2, 0, 0] }, { time: 1, value: [2, 2, 0] }],
  } }];
  const { keyframeBudget } = estimate(recipe);
  assert.equal(keyframeBudget.ik, 2);
  assert.equal(keyframeBudget.firstOverflow.path, 'motion.ik[0].target.keyframes');
  assert.equal(keyframeBudget.firstOverflow.available, 1);
  assert.throws(() => createAgentScene(recipe), /motion.ik\[0\].target.keyframes.*2048/);
  assert.equal(sceneResources(recipe, [], true, 100).keyframeBudget.remaining, 65536 - 2049);
});

test('track limits and generated face keys are included in the estimate', () => {
  const recipe = movingNodes(257);
  recipe.motion.tracks = recipe.motion.tracks.slice(-1);
  assert.equal(estimate(recipe).keyframeBudget.firstOverflow.available, 256);
  recipe.motion = { duration: 3, face: { blink: { start: 1 } } };
  recipe.geometries = [{ id: 'box', type: 'mesh', base: { type: 'box', bevel: 0 },
    shapeKeys: [{ name: 'blink', offsets: [{ select: { tag: 'top' }, offset: [0, -0.1, 0] }] }] }];
  assert.ok(estimate(recipe).measured.keyframes > 0);
  assert.doesNotThrow(() => createAgentScene(recipe));
});
