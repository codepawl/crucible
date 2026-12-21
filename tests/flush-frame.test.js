import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { flushPlanFor } from '../src/agent-flush.js';
import { agentSceneModulesNeeded, createAgentScene } from '../src/agent-scene.js';
import { clearFlushParts, resolveFlushParts, setCrowdFlushSampler } from '../src/coplanar-overlap.js';
import { carryFrameFlush, flushOrderOf, frameFlushes } from '../src/depth-layer.js';
import { framePositions, registerFrameFlush } from '../src/flush-frame.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { drawRanked, updateWaterRanks } from '../src/glaze-webgpu-flush.js';
import { uploadLiveWater } from '../src/glaze-webgpu-water.js';
import { CrucibleRenderer } from '../src/renderer.js';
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
  assert.equal(supportsWebGpuGlazeScene(parts).supported, true, 'live geometry runs on WebGPU (#4364)');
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
  part.material.tag = 'surface';
  part.assembly = { offset: [1, 2, -3], detailOffset: [0, 1, 0] };
  const exploded = sample(0, { assemblyAmount: 1 });
  assert.ok(Math.abs(exploded[0] - 1) < 1e-6 && Math.abs(exploded[1] - 3) < 1e-6 && Math.abs(exploded[2] + 3) < 1e-6);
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

test('a custom crowd sampler follows world positions on every draw and can be removed', () => {
  const crowd = Object.freeze({});
  const actor = { ...sheet('actor'), crowd, assembly: {} };
  actor.matrix[14] = 5;
  const parts = [sheet('wall', 2), actor];
  resolveFlushParts(parts);
  const draw = preview(parts);
  const positions = actor.geometry.positions.slice();
  assert.deepEqual(draw(), []);
  assert.throws(() => setCrowdFlushSampler(crowd, {}), /function/);
  setCrowdFlushSampler(crowd, (part, frame) => {
    assert.equal(part, actor);
    if (frame.time === undefined) return null;
    positions[2] = frame.time;
    return positions;
  });
  assert.deepEqual(draw({ time: 0 }), [[raised]]);
  assert.deepEqual(draw({ time: 1 }), []);
  assert.deepEqual(draw(), []);
  assert.throws(() => draw({ time: NaN }), /finite world XYZ/);
  setCrowdFlushSampler(crowd, () => new Float32Array(3));
  assert.throws(() => draw(), /Float32Array/);
  setCrowdFlushSampler(crowd, null);
  assert.deepEqual(draw({ time: 0 }), []);
});

test('a flush film is visible over a smaller solid in either order and respects a real gap', () => {
  for (const alphaMode of ['blend', 'add']) {
    const film = sheet('film', 2);
    film.material.alphaMode = alphaMode;
    const solid = sheet('solid');
    for (const parts of [[film, solid], [solid, film]]) {
      resolveFlushParts(parts);
      assert.equal(flushOrderOf(solid), null);
      assert.equal(flushOrderOf(film).triangleRanks[0], 1);
    }
    film.matrix[14] = -1;
    resolveFlushParts([film, solid]);
    assert.equal(flushOrderOf(film), null);
  }
});

test('sorted transparent runs keep the source contact after another batch interleaves', () => {
  const film = sheet('film', 2, 'foliage');
  film.material.alphaMode = 'blend';
  const far = { ...film, name: 'far', matrix: mat4.create() };
  far.matrix[14] = -4;
  const parts = [film, far, sheet('solid')];
  const batch = { parts: [film, far], instanceCount: 2, indexCount: 3, alphaMode: 'blend', instanceData: new Float32Array(84), sortCenter: [0, 0, 0] };
  batch.instanceData[56] = -4;
  const middle = { instanceCount: 1, instanceData: new Float32Array(42), sortCenter: [0, 0, 0] };
  middle.instanceData[14] = -2;
  const draws = [];
  const renderer = Object.create(CrucibleRenderer.prototype);
  renderer.context = { ARRAY_BUFFER: 34962, bindBuffer() {}, bufferSubData() {} };
  renderer.sceneParts = parts;
  renderer.batches = [batch];
  renderer.drawSelectedLevels = (_, selection, source, ranges) => draws.push([selection.indices[0][0], ranges]);
  resolveFlushParts(parts);
  const commands = frameFlushes.get(parts)(renderer, { wind: 0 }, {});
  renderer.drawAlphaBatch = current => current === middle ? draws.push('middle') : commands.get(batch.parts)(current);
  renderer.drawBlendedInOrder([batch, middle]);
  assert.deepEqual(draws, [[1, undefined], 'middle', [0, [raised]]]);
  assert.equal(batch.blendStart, undefined);
  assert.equal(batch.instanceCount, 2);
});

test('one contact in 600 blades keeps plain runs instanced on both backends', () => {
  const blade = sheet('blade', 1, 'foliage');
  const blades = Array.from({ length: 600 }, (_, index) => {
    const matrix = mat4.create();
    matrix[12] = (index - 300) * 3;
    return { ...blade, name: 'blade' + index, matrix };
  });
  const parts = [sheet('wall', 2), ...blades];
  resolveFlushParts(parts);
  const draw = preview(parts, [[parts[0]], blades]);
  const calls = draw({ wind: 0 });
  assert.deepEqual(calls.filter(Number.isInteger), [1, 301, 302, 1]);
  assert.equal(calls[1][0][0].length, 300);
  assert.deepEqual(calls[3], [[[300]], [raised]]);
  assert.equal(calls[5][0][0].length, 299);
  const batch = { parts: blades, instanceCount: 600, depthLayer: 0, indexCount: 3, levels: [{ indexCount: 3 }] };
  const renderer = { waterModule: {}, sceneParts: parts, batches: [batch], frameFlush: frameFlushes.get(parts) };
  updateWaterRanks(renderer, { wind: 0 });
  const draws = [];
  const pass = { drawIndexed: (...args) => draws.push(args) };
  assert.equal(drawRanked(pass, batch, 600, 5), 3);
  assert.deepEqual(draws, [[3, 300, 0, 0, 5], [3, 1, 0, 0, 305 + 2 ** 24], [3, 299, 0, 0, 306]]);
});
