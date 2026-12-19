import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { flushPlanFor } from '../src/agent-flush.js';
import { flushOrderOf, setFlushOrder } from '../src/depth-layer.js';
import { drawRanked, rankedLevel } from '../src/glaze-webgpu-flush.js';
import { skinPositionsDualQuaternion } from '../src/skinning-dual-quaternion.js';

function triangle(name, size = 1) {
  const positions = new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0]);
  return { name, geometry: { positions, indices: new Uint32Array([0, 1, 2]) }, matrix: mat4.create() };
}

function ranker(parts, tracks = []) {
  const recipe = { nodes: parts.map(part => ({ id: part.name })), motion: { tracks } };
  const plan = flushPlanFor(recipe, () => ({ oceanTrackNodeIds: () => [], skinPositionsDualQuaternion }));
  const cache = { list: { resolved: { ranked: 0, leftovers: [] } } };
  return () => ({ parts: plan.rankPose(parts, cache), leftovers: cache.leftovers });
}

test('skin and morph are measured together, then the original GPU mesh gets the index order', () => {
  const part = triangle('detail');
  const palette = mat4.create();
  palette[14] = 1;
  part.skin = { jointMatrices: palette };
  part.geometry.skinIndices = new Uint16Array(12);
  part.geometry.skinWeights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  part.geometry.morphTargets = [{ positions: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1]) }];
  part.morph = { weights: new Float32Array([0]) };
  const sample = ranker([triangle('wall', 2), part]);
  assert.equal(flushOrderOf(sample().parts[1]), null);
  part.morph.weights[0] = 1;
  const contact = sample().parts[1];
  assert.equal(flushOrderOf(contact).triangleRanks[0], 1);
  assert.equal(contact.geometry, part.geometry);
  assert.equal(contact.skin, part.skin);
  assert.equal(sample().parts[1], contact);
  palette[14] = 2;
  assert.equal(flushOrderOf(sample().parts[1]), null);
  part.skin.preserveVolume = true;
  palette[14] = 1;
  assert.equal(flushOrderOf(sample().parts[1]).triangleRanks[0], 1);
  palette[0] = 2;
  assert.deepEqual(sample().leftovers, [{ part: 'detail', reason: 'unchecked', triangles: 1 }]);
});

test('a small contact at the end of a large static mesh uses original triangle numbers', () => {
  const count = 20_000;
  const wall = triangle('wall');
  const positions = new Float32Array(count * 9);
  for (let index = 0; index < count; index++) {
    const x = index * 4;
    positions.set([x, 0, 0, x + 1, 0, 0, x, 1, 0], index * 9);
  }
  wall.geometry = { positions, indices: Uint32Array.from({ length: count * 3 }, (_, index) => index) };
  const moving = triangle('cover', 2);
  const sample = ranker([wall, moving], [{ kind: 'node', id: moving.name, property: 'translation' }]);
  moving.matrix[12] = (count - 1) * 4;
  const end = sample();
  assert.deepEqual(end.leftovers, []);
  const ranks = flushOrderOf(end.parts[0]).triangleRanks;
  assert.equal(ranks[count - 1], 1);
  assert.equal(ranks[0], 0);
  moving.matrix[12] = 0;
  const start = flushOrderOf(sample().parts[0]).triangleRanks;
  assert.equal(start[0], 1);
  assert.equal(start[count - 1], 0);
  const slideWall = ranker([wall, moving], [{ kind: 'node', id: wall.name, property: 'translation' }]);
  wall.matrix[12] = -(count - 1) * 4;
  const shifted = slideWall();
  assert.equal(flushOrderOf(shifted.parts[0]).triangleRanks[count - 1], 1);
  assert.equal(shifted.leftovers[0].reason, 'unchecked', 'distant self-overlaps outside the contact remain unchecked');
});

test('an opaque subdivision fully covers a panel only at contact, retaining its indices for the next seek', () => {
  const back = triangle('wall');
  const cover = triangle('cover');
  cover.geometry.positions = new Float32Array([...cover.geometry.positions, 0.5, 0.5, 0]);
  cover.geometry.indices = new Uint32Array([0, 1, 3, 0, 3, 2]);
  const tracks = [{ kind: 'node', id: cover.name, property: 'translation' }];
  const sample = ranker([back, cover], tracks);
  const hidden = sample().parts[0];
  const order = flushOrderOf(hidden);
  assert.deepEqual(order.ranges, []);
  assert.equal(order.indices, back.geometry.indices);
  assert.equal(flushOrderOf(back), null);
  const level = rankedLevel(hidden, () => ({ indexCount: 3 }));
  assert.equal(drawRanked({ drawIndexed: assert.fail }, level, 1, 0), 0);
  for (const axis of [12, 14]) {
    cover.matrix[axis] = axis === 12 ? 0.1 : 0.00001;
    assert.equal(flushOrderOf(sample().parts[0]), null);
    cover.matrix[axis] = 0;
    assert.deepEqual(flushOrderOf(sample().parts[0]).ranges, []);
  }
  for (const patch of [{ material: { alphaMode: 'mask' } }, { clipPlanes: [] }, { shadowOnly: true }]) {
    const result = ranker([back, { ...cover, ...patch }], tracks)();
    assert.equal(flushOrderOf(result.parts[0]), null);
  }
  const tilted = { ...cover, geometry: { ...cover.geometry, positions: cover.geometry.positions.slice() } };
  tilted.geometry.positions[11] = 0.00001;
  assert.equal(flushOrderOf(ranker([back, tilted], tracks)().parts[0]), null);
});

test('WebGPU combines rank ranges with explicit layers and preserves the visible instance offset', () => {
  const part = triangle('cut');
  part.depthLayer = 2;
  const geometry = { ...part.geometry, indices: new Uint32Array([0, 1, 2, 2, 1, 0]) };
  const order = { geometry, indices: geometry.indices, ranges: [{ start: 0, count: 3, rank: 0 }, { start: 3, count: 3, rank: 3 }] };
  setFlushOrder(part, order);
  const gpu = rankedLevel(part, (mesh, selected) => {
    assert.equal(mesh, geometry);
    assert.equal(selected, order);
    return { indexCount: 6 };
  });
  const calls = [];
  const pass = { drawIndexed: (...args) => calls.push(args) };
  assert.equal(drawRanked(pass, gpu, 2, 7), 2);
  assert.deepEqual(calls, [[3, 2, 0, 0, 32 * 2 ** 24 + 7], [3, 2, 3, 0, 35 * 2 ** 24 + 7]]);
  assert.throws(() => drawRanked(pass, gpu, 2, 2 ** 24 - 1), /Split the WebGPU batch/);
});

test('two moving meshes over the combined budget retain a contact at either end', () => {
  const count = 9000;
  const first = triangle('left');
  const positions = new Float32Array(count * 9);
  for (let index = 0; index < count; index++) {
    const x = index * 2;
    positions.set([x, 0, 0, x + 1, 0, 0, x, 1, 0], index * 9);
  }
  first.geometry = { positions, indices: Uint32Array.from({ length: count * 3 }, (_, index) => index) };
  const second = { ...first, name: 'right', matrix: mat4.create() };
  const parts = [first, second];
  const sample = ranker(parts, parts.map(part => ({ kind: 'node', id: part.name, property: 'translation' })));
  for (const direction of [1, -1, 1]) {
    second.matrix[12] = direction * (count - 1) * 2;
    const result = sample();
    assert.equal(result.leftovers[0].reason, 'unchecked');
    const ranks = flushOrderOf(result.parts[1]).triangleRanks;
    assert.equal(ranks[direction > 0 ? 0 : count - 1], 1);
    assert.equal(ranks[direction > 0 ? count - 1 : 0], 0);
  }
});
