import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { flushPlanFor } from '../src/agent-flush.js';
import { agentSceneModulesNeeded, createAgentScene } from '../src/agent-scene.js';
import { clearFlushParts, resolveFlushParts } from '../src/coplanar-overlap.js';
import { carryFrameFlush, flushOrderOf, frameFlushes } from '../src/depth-layer.js';
import { framePositions, registerFrameFlush } from '../src/flush-frame.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { drawRanked, updateWaterRanks } from '../src/glaze-webgpu-flush.js';
import { uploadLiveWater } from '../src/glaze-webgpu-water.js';
import { markLiveGeometry } from '../src/live-geometry.js';

function sheet(name, scale = 1, tag = 'surface') {
  const positions = new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]);
  const geometry = { positions, indices: new Uint32Array([0, 1, 2]) };
  return { name, matrix: mat4.create(), geometry, material: { tag } };
}

function preview(parts, groups = parts.map(part => [part])) {
  const draws = [];
  const batches = groups.map(group => ({ parts: group, instanceCount: group.length, indexCount: group[0].geometry.indices.length }));
  const renderer = {
    sceneParts: parts, batches, renderingPass: true, takesObjectIds: () => true, uniforms: {},
    backend: { bindVertexArray() {}, uniform1f(_, id) { draws.push(id); } },
    drawFlushRanges(_, ranges) { draws.push(ranges); },
    drawSelectedLevels(_, selection, batch, ranges) { draws.push([selection.indices, ranges]); },
  };
  return (frame = {}, selection) => {
    draws.length = 0;
    const commands = frameFlushes.get(parts)?.(renderer, frame, {});
    for (const batch of batches) commands?.get(batch.parts)?.(batch, selection);
    return draws;
  };
}

const raised = { rank: 1, start: 0, count: 3 };

test('a live index swap moves the offset with the triangle and leaves both buffers intact', () => {
  const sea = sheet('sea');
  sea.geometry.positions = new Float32Array([...sea.geometry.positions, 4, 0, 0, 5, 0, 0, 4, 1, 0]);
  const indices = sea.geometry.indices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  markLiveGeometry(sea.geometry, { reindexed: true });
  const parts = [sheet('dock', 2), sea];
  assert.equal(resolveFlushParts(parts).ranked, 0);
  assert.match(supportsWebGpuGlazeScene(parts).reason, /live.*#4364/);
  const draw = preview(carryFrameFlush(parts, [...parts]));
  assert.deepEqual(draw(), [[raised, { rank: 0, start: 3, count: 3 }]]);
  indices.set([3, 4, 5, 0, 1, 2]);
  assert.deepEqual(draw(), [[{ ...raised, rank: 0 }, { ...raised, start: 3 }]]);
  sea.geometry.positions[2] = 1;
  assert.deepEqual(draw(), []);
  sea.geometry.positions[2] = 0;
  assert.equal(draw().length, 1);
  assert.equal(sea.geometry.indices, indices);
  assert.deepEqual([...indices], [3, 4, 5, 0, 1, 2]);
  assert.equal(flushOrderOf(sea), null);
  clearFlushParts(parts);
  assert.deepEqual(draw(), []);
});

test('wind, swell and expansion follow the vertex shader and loop clock', () => {
  const part = sheet('world', 1, 'water');
  const sample = (time, extra = {}) => framePositions(part, { time, ...extra }, Math.PI / 2, { explosionCenter: [1, 1, 0] });
  assert.ok(Math.abs(sample(1)[1] - (0.025 * Math.sin(0.8) - 0.02 * Math.sin(1))) < 1e-7);
  part.material.tag = 'foliage';
  part.material.windScale = 0.5;
  assert.ok(Math.abs(sample(1, { wind: 2 })[2] - (0.05 * Math.sin(1.2) + 0.08 * Math.sin(3.1))) < 1e-7);
  part.material.tag = 'grass';
  part.geometry.uvs = new Float32Array([1200, 0, 1, 1, 1, 1]);
  assert.ok(Math.abs(sample(0, { wind: 2 })[1] + 0.475 * 0.14) < 1e-7);
  for (const tag of ['grass', 'water', 'foliage']) {
    part.material.tag = tag;
    const loop = { seconds: 4 };
    assert.deepEqual(sample(0.25, { loop }), sample(4.25, { loop }));
  }
  for (const tag of ['fire', 'smoke']) {
    part.material.tag = tag;
    assert.deepEqual(sample(0, { explosionProgress: 0 }).slice(0, 3), new Float32Array([0.97, 0.97, 0]));
  }
});

test('a selected instance keeps its object number and only its own contacts', () => {
  const first = sheet('first', 1, 'foliage');
  const second = { ...first, name: 'second', matrix: mat4.create() };
  first.matrix[12] = 4;
  const parts = [sheet('wall', 2), first, second];
  resolveFlushParts(parts);
  const draw = preview(parts, [[parts[0]], [first, second]]);
  assert.deepEqual(draw({ wind: 0 }, { counts: [1], indices: [[1]] }), [2, [[[1]], [raised]], 1]);
  assert.deepEqual(draw({ wind: 0 }), [1, [[[0]], undefined], 2, [[[1]], [raised]], 1]);
  second.matrix[14] = 2;
  assert.deepEqual(draw({ wind: 0 }), []);
});

test('custom deformation and a draw past the run limit report unchecked faces', () => {
  const crowd = { ...sheet('crowd'), crowd: {} };
  const small = sheet('small', 1, 'water');
  const parts = [sheet('wall', 2), small, crowd];
  let notes;
  registerFrameFlush(parts, new Set(), result => { notes = result; });
  preview(parts)();
  assert.deepEqual(notes, [{ reason: 'unchecked', part: 'crowd', triangles: 1 }]);
  small.material.tag = 'foliage';
  const draw = preview(parts, [Array(513).fill(small)]);
  assert.deepEqual(draw({ wind: 0 }), []);
  assert.equal(notes.at(-1).part, 'small');
});

test('a morphed panel and a live surface meet only at the sampled pose', () => {
  const leaf = sheet('leaf');
  leaf.morph = { weights: new Float32Array([0]) };
  leaf.geometry.morphTargets = [{ positions: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) }];
  const parts = [sheet('wall', 2), leaf];
  markLiveGeometry(parts[0].geometry);
  const cache = { list: { resolved: { ranked: 0, leftovers: [] } } };
  const plan = flushPlanFor({ nodes: parts.map(part => ({ id: part.name })) });
  const draw = preview(plan.rankPose(parts, cache));
  assert.deepEqual(draw({ wind: 0 }), [[raised]]);
  leaf.morph.weights[0] = 1;
  assert.deepEqual(draw({ wind: 0 }), []);
  assert.deepEqual(cache.leftovers, []);
});

test('a dense live stack ranks exact copies but never offsets a mesh that moved away', () => {
  const first = sheet('sea');
  first.geometry.indices = new Uint32Array(20_000 * 3);
  markLiveGeometry(first.geometry);
  const parts = [first, { ...first, name: 'second' }, { ...first, name: 'third', matrix: mat4.create() }];
  let notes;
  registerFrameFlush(parts, new Set(), result => { notes = result; });
  const draw = preview(parts);
  assert.deepEqual(draw(), [[{ ...raised, count: 60_000 }], [{ rank: 2, count: 60_000, start: 0 }]]);
  assert.deepEqual(notes, [{ reason: 'unchecked', part: 'sea', triangles: 20_000 }]);
  parts[2].matrix[14] = 2;
  assert.deepEqual(draw(), []);
});

test('a moving stack that shares a geometry ranks more than two copies and reports overflow', () => {
  const first = sheet('first');
  const parts = Array.from({ length: 17 }, (_, index) => ({ ...first, name: 'part' + index }));
  const cache = { list: { resolved: { ranked: 0, leftovers: [] } } };
  const plan = flushPlanFor({ nodes: parts.map(part => ({ id: part.name, billboard: true })) });
  const result = plan.rankPose(parts, cache);
  assert.equal(flushOrderOf(result[15]).triangleRanks[0], 15);
  assert.equal(cache.leftovers.at(-1).reason, 'rank-overflow');
});

test('two sampled particle systems can overlap, expire and return on a seek', () => {
  const ids = ['first', 'second'];
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'red', color: [1, 0, 0] }],
    nodes: ids.map(id => ({ id, geometry: 'box', material: 'red' })),
    particles: { systems: ids.map(node => ({ node, count: 1, lifetime: [1, 1], seed: 17, size: 0.3 })) },
  };
  assert.ok(agentSceneModulesNeeded(recipe).includes('coplanar'));
  const scene = createAgentScene(recipe);
  for (const time of [0, 0.4, 2, 0.4]) {
    scene.sampleMotion(time);
    assert.equal(flushOrderOf(scene.parts[0]), null);
    const order = flushOrderOf(scene.parts[1]);
    if (time === 2) assert.equal(order, null);
    else assert.deepEqual(order.ranges, [{ ...raised, count: 36 }]);
  }
});

test('a live water batch updates all four streams, and the culled draw reads the surviving instance rank', () => {
  const first = sheet('first', 1, 'water');
  markLiveGeometry(first.geometry, { reindexed: true });
  const parts = [first, { ...first, name: 'second', matrix: mat4.create() }];
  resolveFlushParts(parts);
  const batch = {
    parts, instanceCount: 2, depthLayer: 0, indexCount: 3, water: { surface: true },
    positionBuffer: 'positions', normalBuffer: 'normals', indexBuffer: 'indices', skyVisibilityBuffer: 'sky',
  };
  const writes = [];
  const device = { queue: { writeBuffer: (buffer, offset, data) => writes.push([buffer, data.length]) } };
  const renderer = { device, waterModule: {}, sceneParts: parts, batches: [batch], frameFlush: frameFlushes.get(parts) };
  assert.equal(uploadLiveWater(renderer, batch), true);
  assert.deepEqual(writes, [['positions', 9], ['normals', 9], ['indices', 3], ['sky', 3]]);
  updateWaterRanks(renderer, { time: 1 });
  const calls = [];
  const pass = { drawIndexed: (...args) => calls.push(args) };
  assert.equal(drawRanked(pass, { ...batch, instanceOrder: [1] }, 1, 0), 1);
  assert.deepEqual(calls, [[3, 1, 0, 0, 2 ** 24]]);
  parts[1].matrix[14] = 4;
  updateWaterRanks(renderer, { time: 2 });
  assert.equal(batch.frameRanges, undefined);
});
