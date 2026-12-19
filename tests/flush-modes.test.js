import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { coplanarMode } from '../src/coplanar-overlap.js';
import { carryFrameFlush, frameFlushes } from '../src/depth-layer.js';
import { orderedRuns } from '../src/flush-mode.js';
import { rankIslands, wideRanks } from '../src/flush-islands.js';
import { layerPlan } from '../src/glaze-webgpu-layer-plan.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

function tile(name, x, size, side = 1) {
  const matrix = mat4.create();
  matrix[12] = x;
  const positions = new Float32Array(side * side * 9);
  const indices = Uint32Array.from({ length: side * side * 3 }, (_, index) => index);
  for (let index = 0; index < side * side; index++) {
    const u = 4 * (index % side);
    const v = 4 * Math.floor(index / side);
    positions.set([u, v, 0, u + size, v, 0, u, v + size, 0], index * 9);
  }
  return { name, matrix, geometry: { positions, indices }, material: { tag: 'surface' } };
}

test('a mode follows a scene and is explicit about backend support', () => {
  assert.throws(() => coplanarMode('fast'), /realtime.*accurate/);
  for (const mode of ['realtime', 'accurate']) {
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      environment: { resolveCoplanar: mode },
      geometries: [{ id: 'box', type: 'box' }],
      materials: [{ id: 'red', color: [1, 0, 0] }],
      nodes: [{ id: 'panel', geometry: 'box', material: 'red' }],
    };
    const scene = createAgentScene(recipe);
    assert.equal(typeof frameFlushes.get(scene.parts).program, 'function');
    const parts = carryFrameFlush(scene.parts, [...scene.parts]);
    assert.equal(supportsWebGpuGlazeScene(parts).supported, true);
    const actor = { ...parts[0], skin: {} };
    assert.match(supportsWebGpuGlazeScene(carryFrameFlush(parts, [actor])).reason, /WebGL2.*4378/);
    const options = { resolveCoplanar: coplanarMode(mode), hdr: true };
    const light = { ...parts[0], material: { alphaMode: 'add' } };
    const glass = { ...parts[0], material: { transmission: 1, thickness: 0.25, roughness: 0.45 } };
    assert.equal(supportsWebGpuGlazeScene([light, glass], options).supported, true);
    assert.equal(supportsWebGpuGlazeScene([light, glass], { hdr: true }).supported, false);
    const sheets = Array.from({ length: 257 }, (_, i) => tile('sheet' + i, 0, 0.1));
    const renderer = {
      canvas: { width: 640, height: 480 }, device: { limits: { maxTextureArrayLayers: 256 } },
      batches: [{ parts: sheets, alphaMode: 'blend', indexCount: 3, instanceCount: 257 }],
      frameFlush: { mode }, samples: 4, viewProjection: mat4.create(),
    };
    if (mode === 'accurate') {
      assert.match(layerPlan(renderer).reason, /256.*4378/);
      sheets.pop();
      renderer.batches[0].instanceCount--;
      assert.equal(layerPlan(renderer).bound, 256);
      for (const [i, sheet] of sheets.entries()) sheet.matrix[12] = (i % 8) * 0.2 - 0.8;
      assert.equal(layerPlan(renderer).bound, 32);
    } else assert.equal(layerPlan(renderer).bound, 257);
  }
});

test('a reverse chain uses wide ranks and cycles are reported', () => {
  const count = 1024;
  const edges = [];
  for (let i = count - 1; i > 0; i--) edges.push(i - 1, i);
  const result = wideRanks(new Uint32Array(count), edges);
  assert.equal(result.ranks[count - 1], 1023);
  assert.ok(result.overflow.every(value => value === 0));
  assert.deepEqual([...wideRanks(new Uint32Array(3), [0, 1, 1, 0]).overflow], [1, 1, 0]);
  const stack = Array.from({ length: 65 }, (_, index) => tile('copy' + index, 0, 1));
  const notes = [];
  const ranked = rankIslands(stack, true, notes);
  assert.deepEqual(notes, []);
  assert.equal(ranked.get(stack[64])[0], 64);
});

test('three islands preserve the last contact of each 4096-triangle panel in both modes', () => {
  const parts = [];
  for (let i = 0; i < 3; i++) parts.push(tile('wall' + i, i * 1000, 2, 64), tile('panel' + i, i * 1000, 1, 64));
  for (const accurate of [true, false]) {
    const notes = [];
    const ranks = rankIslands(parts, accurate, notes);
    assert.deepEqual(notes, []);
    assert.equal(ranks.size, 3);
    for (const values of ranks.values()) assert.ok(values.length === 4096 && values.every(rank => rank === 1));
  }
});

test('alternating ranks share two opaque draws without changing a transparent or source order', () => {
  const { indices } = tile('panel', 0, 1, 24).geometry;
  const original = indices.slice();
  const ranks = Uint32Array.from({ length: 576 }, (_, index) => 1 - index % 2);
  const opaque = orderedRuns(ranks, indices, false);
  assert.deepEqual(opaque.ranges, [{ start: 0, count: 864, rank: 1 }, { start: 864, count: 864, rank: 0 }]);
  assert.deepEqual([...opaque.indices.slice(0, 6)], [0, 1, 2, 6, 7, 8]);
  assert.equal(orderedRuns(ranks, indices, true).ranges.length, 576);
  assert.deepEqual(indices, original);
});

test('realtime reports an oversized pose and accurate refuses incomplete output', () => {
  for (const mode of ['realtime', 'accurate']) {
    const part = tile('crowd', 0, 1);
    part.crowd = {};
    part.geometry.positions = new Float32Array(786433 * 3);
    const parts = [part];
    coplanarMode(mode)(parts);
    const renderer = { batches: [{ parts, instanceCount: 1 }] };
    const resolve = () => frameFlushes.get(parts)(renderer, {}, {});
    if (mode === 'accurate') assert.throws(resolve, /crowd.*realtime/);
    else resolve();
    assert.equal(renderer.depthReport.leftovers[0].reason, 'unchecked');
  }
});
