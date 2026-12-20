import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';

const box = (id, translation, scale = [1, 1, 1]) => ({ id, geometry: 'box', material: 'plain', translation, scale });
const clear = { from: 'sheet', to: 'base', relation: 'clear' };
const touch = { from: 'stand', to: 'floor', relation: 'touch' };
const attached = { from: 'rope', to: 'pin', relation: 'attached', fromPoint: [0, 0.5, 0] };
const sweep = { kind: 'contacts', fps: 24, endFrame: 23, pairs: [clear, touch, attached] };

function fixture() {
  const x = { attr: 'position', component: 'x' };
  const bend = { mul: [-2, { exp: [{ mul: [-32, { mul: [x, x] }] }] }] };
  return {
    format: 'crucible.scene', schemaVersion: 2,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }, {
      id: 'flex', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 4 },
      shapeKeys: [{ name: 'bend', edits: [{ op: 'set_position', offset: { vec: [0, bend, 0] } }] }],
    }],
    materials: [{ id: 'plain' }],
    nodes: [
      { ...box('sheet', [0, 0.04, 0], [1, 0.02, 1]), geometry: 'flex' },
      box('base', [0, 0, 0], [2, 0.02, 2]),
      box('stand', [3, 1.03, 0]), box('floor', [3, 0, 0], [2, 1, 2]),
      { id: 'pivot' }, { ...box('pin', [1, 0, 0]), parent: 'pivot' },
      box('rope', [1, -0.5, 0], [0.01, 1, 0.01]),
    ],
    motion: { duration: 1, tracks: [
      { kind: 'morph', id: 'bend', property: 'weight', keyframes: [
        { time: 11 / 24, value: 0 }, { time: 12 / 24, value: 1 }, { time: 13 / 24, value: 0 },
      ] },
      { kind: 'node', id: 'pivot', property: 'rotation', keyframes: [
        { time: 0, value: [0, 0, 0, 1] }, { time: 0.5, value: [0, 0, 1, 0] },
      ] },
    ] },
  };
}

function inspect(scene, measure) {
  return scene.inspect({ measure }).measure;
}

test('a bent sheet crosses only in frame 12, a stand floats and a rotating parent loses its anchor', context => {
  const recipe = fixture();
  recipe.motion.tracks.push({ kind: 'sun', property: 'intensity', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 3 }] });
  const scene = createAgentScene(recipe);
  scene.sampleMotion(0.75);
  const revision = scene.topologyRevision;
  const intensity = scene.environment.keyIntensity;
  const matrices = scene.parts.map(part => part.matrix.slice());
  const baseline = performance.now();
  scene.inspect();
  const before = performance.now();
  const result = inspect(scene, sweep);
  context.diagnostic(`plain: ${(before - baseline).toFixed(2)} ms, 24 frames and 3 pairs: ${(performance.now() - before).toFixed(2)} ms`);
  assert.equal(scene.motionTime, 0.75);
  assert.equal(scene.environment.keyIntensity, intensity);
  assert.equal(scene.topologyRevision, revision);
  assert.deepEqual(scene.parts.map(part => part.matrix), matrices);
  assert.equal(scene.parts[0].morph.weights[0], 0);
  const [sheet, stand, rope] = result.pairs;
  assert.equal(result.complete, true);
  assert.equal(result.unit, 'm');
  assert.equal(sheet.firstFrame, 12);
  assert.equal(sheet.worstFrame, 12);
  assert.equal(sheet.review.motionTime, 0.5);
  assert.ok(sheet.maxDeviation > 0.001);
  assert.equal(sheet.checked, 24);
  for (const [startFrame, endFrame] of [[0, 11], [13, 23]]) {
    assert.equal(inspect(scene, { ...sweep, startFrame, endFrame, pairs: [clear] }).pairs[0].firstFrame, null);
  }
  assert.equal(stand.firstFrame, 0);
  assert.ok(Math.abs(stand.maxDeviation - 0.03) < 1e-6);
  assert.equal(rope.firstFrame, 1);
  assert.ok(Math.abs(rope.maxDeviation - 2) < 1e-6);
});

test('a deliberate joint, a resting face and a gap within tolerance pass', () => {
  const recipe = fixture();
  recipe.nodes.push(box('rest', [3, 1, 0]), box('joint', [3, 0.9, 0]));
  const scene = createAgentScene(recipe);
  const pairs = [{ ...touch, tolerance: 0.031 }, { ...touch, from: 'joint' }, { ...touch, from: 'rest', relation: 'clear' }];
  const report = scene.inspect({ measure: { ...sweep, endFrame: 0, pairs } }).measure;
  assert.ok(report.pairs.every(pair => pair.checked === 1 && pair.firstFrame === null));
});

test('parallel rotated bars overlap in their world bounds but remain separate on their surfaces', () => {
  const recipe = fixture();
  delete recipe.motion;
  const rotation = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];
  recipe.nodes = [
    { ...box('base', [0, 0, 0], [2, 0.05, 0.2]), rotation },
    { ...box('sheet', [0, 0.2, 0], [2, 0.05, 0.2]), rotation },
  ];
  const pairs = [clear, { ...clear, relation: 'touch' }];
  const report = inspect(createAgentScene(recipe), { ...sweep, endFrame: 0, pairs });
  assert.equal(report.pairs[0].firstFrame, null);
  assert.ok(Math.abs(report.pairs[1].maxDeviation - (Math.SQRT2 * 0.1 - 0.05)) < 1e-6);
});

test('static coincident boxes report a crossing and a review camera without a motion clock', () => {
  const recipe = fixture();
  delete recipe.motion;
  recipe.nodes.push(box('copy', [3, 1.03, 0]));
  const pairs = [{ ...clear, from: 'copy', to: 'stand' }];
  const report = inspect(createAgentScene(recipe), { ...sweep, endFrame: 0, pairs });
  assert.equal(report.pairs[0].firstFrame, 0);
  assert.ok(report.pairs[0].review.camera.eye.every(Number.isFinite));
  assert.equal(report.pairs[0].review.motionTime, undefined);
});

test('a contained mesh has depth, unsupported geometry stays unchecked and names and sample counts are bounded', () => {
  const recipe = fixture();
  recipe.nodes.push(box('inside', [3, 0, 0], [0.1, 0.1, 0.1]));
  const scene = createAgentScene(recipe);
  const pairs = [{ ...clear, from: 'inside', to: 'floor' }, { ...clear, to: 'pivot' }];
  const result = inspect(scene, { ...sweep, endFrame: 0, pairs });
  assert.equal(result.complete, false);
  assert.equal(result.pairs[0].firstFrame, 0);
  assert.ok(result.pairs[0].maxDeviation > 0.4);
  assert.match(result.pairs[1].unchecked.reason, /surface/);
  for (const bad of [
    { endFrame: 240 }, { startFrame: 24 }, { fps: 0 }, { pairs: [] }, { pairs: Array(9).fill(clear) },
    { pairs: [{ ...clear, to: 'ghost' }] }, { pairs: [{ ...clear, tolerance: -1 }] },
    { pairs: [{ ...clear, relation: 'near' }] }, { pairs: [{ ...clear, fromPoint: [0, 0, 0] }] },
    { pairs: [{ ...attached, toPoint: [NaN, 0, 0] }] }, { arbitrary: true },
  ]) assert.throws(() => inspect(scene, { ...sweep, ...bad }), /measure/);
});
