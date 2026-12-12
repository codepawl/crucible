import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { loadAttributeWeights } from '../src/mesh.js';
import { getAttribute, listAttributes, setAttribute } from '../src/mesh-attributes.js';

const { convertAttributeDomain } = await loadAttributeWeights();

function build(positions, faceOffsets, cornerVertices) {
  const derived = createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
  return createMeshData({
    positions: derived.positions, faceOffsets: derived.faceOffsets, cornerVertices: derived.cornerVertices,
    edgeVertices: derived.edgeVertices, cornerEdges: derived.cornerEdges,
  });
}

// A box 2 wide, 1 deep, 1 tall; vertex = x + 2y + 4z with x scaled by 2. Face areas: -x 1, +x 1, -y 2, +y 2, -z 2, +z 2.
function box(scale = 1) {
  const positions = [];
  for (let index = 0; index < 8; index++) positions.push((index & 1) * 2 * scale, ((index >> 1) & 1) * scale, ((index >> 2) & 1) * scale);
  const corners = [0, 4, 6, 2, 1, 3, 7, 5, 0, 1, 5, 4, 2, 6, 7, 3, 0, 2, 3, 1, 4, 5, 7, 6];
  return build(positions, [0, 4, 8, 12, 16, 20, 24], corners);
}

// A unit quad [0 1 2 3] (area 1) beside a pentagon [1 4 5 6 2] (area 4.5 by the shoelace sum 9 / 2), sharing points 1 and 2.
function strip(scale = 1) {
  const points = [[0, 0], [1, 0], [1, 1], [0, 1], [3, 0], [3, 2], [2, 3]];
  return build(points.flatMap(([x, y]) => [x * scale, y * scale, 0]), [0, 4, 9], [0, 1, 2, 3, 1, 4, 5, 6, 2]);
}

const faceFloat = (mesh, values, name = 'v') => setAttribute(mesh, { name, domain: 'face', type: 'float', values });
const read = (mesh, name, domain) => Array.from(getAttribute(mesh, name, domain).data);
const close = (actual, expected, label) => {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-5, `${label}[${index}]: ${value} vs ${expected[index]}`));
};

test('area mode on a box weighs the faces at a corner by their area', () => {
  const mesh = faceFloat(box(), [1, 2, 3, 4, 5, 6]);
  const byArea = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  assert.ok(Math.abs(byArea[0] - 3.4) < 1e-5, `point 0 is (1*1 + 2*3 + 2*5) / 5 = 3.4, got ${byArea[0]}`);
  assert.ok(Math.abs(byArea[7] - 4.4) < 1e-5, `point 7 is (1*2 + 2*4 + 2*6) / 5 = 4.4, got ${byArea[7]}`);
});

test('mean mode (and no mode) weighs those faces equally', () => {
  const mesh = faceFloat(box(), [1, 2, 3, 4, 5, 6]);
  for (const options of [{ mode: 'mean' }, {}]) {
    const mean = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', ...options }), 'v');
    assert.ok(Math.abs(mean[0] - 3) < 1e-5, `point 0 is (1 + 3 + 5) / 3 = 3, got ${mean[0]}`);
    assert.ok(Math.abs(mean[7] - 4) < 1e-5, `point 7 is (2 + 4 + 6) / 3 = 4, got ${mean[7]}`);
  }
});

test('a quad beside a pentagon: shared points lean to the larger face under area, sit midway under mean', () => {
  const mesh = faceFloat(strip(), [10, 20]);
  const area = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  close(area, [10, 100 / 5.5, 100 / 5.5, 10, 20, 20, 20], 'area');
  const mean = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'mean' }), 'v');
  close(mean, [10, 15, 15, 10, 20, 20, 20], 'mean');
});

test('area weights do not depend on the scale of the mesh', () => {
  const mesh = faceFloat(strip(1e-9), [10, 20]);
  const area = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  close(area, [10, 100 / 5.5, 100 / 5.5, 10, 20, 20, 20], 'tiny strip');
});

test('area mode keeps vector and colour channels together', () => {
  const mesh = setAttribute(strip(), { name: 'c', domain: 'face', type: 'float2', values: [0, 10, 1, 20] });
  const moved = convertAttributeDomain(mesh, { name: 'c', from: 'face', to: 'point', mode: 'area' });
  assert.equal(getAttribute(moved, 'c').type, 'float2');
  close(read(moved, 'c').slice(2, 4), [4.5 / 5.5, 100 / 5.5], 'shared point 1');
});

test('faces with no area fall back to the plain mean instead of dividing by zero', () => {
  const flat = build([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0, 5, 0, 0], [0, 3, 6], [0, 1, 2, 3, 4, 5]);
  const mesh = faceFloat(flat, [4, 8]);
  const moved = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  close(moved, [4, 4, 4, 8, 8, 8], 'collinear faces');
});

test('area mode handles a mesh of 200,000 faces', () => {
  const faceCount = 200_000;
  const offsets = Array.from({ length: faceCount + 1 }, (_, face) => face * 3);
  const corners = Array.from({ length: faceCount * 3 }, (_, corner) => corner % 3);
  const many = build([0, 0, 0, 1, 0, 0, 0, 1, 0], offsets, corners);
  const mesh = setAttribute(many, { name: 'v', domain: 'face', type: 'float', value: 7 });
  const moved = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  close(moved, [7, 7, 7], 'every face has the same value and area');
});

test('a point no face reaches gets 0, and the input and attribute order are untouched', () => {
  const lonely = build([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5], [0, 3], [0, 1, 2]);
  const mesh = setAttribute(faceFloat(lonely, [7]), { name: 'first', domain: 'point', type: 'float', value: 1 });
  const before = listAttributes(mesh).map(entry => `${entry.name}:${entry.domain}`);
  const moved = convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' });
  close(read(moved, 'v'), [7, 7, 7, 0], 'point values');
  assert.deepEqual(listAttributes(mesh).map(entry => `${entry.name}:${entry.domain}`), before);
  assert.deepEqual(listAttributes(moved).map(entry => `${entry.name}:${entry.domain}`), ['first:point', 'v:point']);
  assert.equal(getAttribute(mesh, 'v', 'face').domain, 'face');
});

test('point to face and corner to point follow the equal-weight table', () => {
  const points = setAttribute(strip(), { name: 'p', domain: 'point', type: 'float', values: [0, 1, 2, 3, 4, 5, 6] });
  close(read(convertAttributeDomain(points, { name: 'p', from: 'point', to: 'face' }), 'p'), [1.5, (1 + 4 + 5 + 6 + 2) / 5], 'point to face');
  const copied = convertAttributeDomain(points, { name: 'p', from: 'point', to: 'corner' });
  close(read(copied, 'p'), [0, 1, 2, 3, 1, 4, 5, 6, 2], 'point to corner is a copy');
  const back = convertAttributeDomain(copied, { name: 'p', from: 'corner', to: 'point' });
  close(read(back, 'p'), [0, 1, 2, 3, 4, 5, 6], 'corner back to point');
});

test('options of the wrong shape are refused with what to pass', () => {
  const mesh = faceFloat(strip(), [10, 20]);
  const move = options => () => convertAttributeDomain(mesh, options);
  assert.throws(move(null), /takes \{ name, from, to, mode\? \}/);
  assert.throws(move([]), /takes \{ name, from, to, mode\? \}/);
  assert.throws(move({ name: 3, from: 'face', to: 'point' }), /name must be the attribute name/);
  assert.throws(move({ name: 'v', from: 'faces', to: 'point' }), /from must be one of point, edge, face, corner/);
  assert.throws(move({ name: 'v', from: 'face' }), /to must be one of/);
  assert.throws(move({ name: 'v', from: 'face', to: 'point', mode: 'AREA' }), /mode must be one of mean, area/);
  assert.throws(move({ name: 'v', from: 'face', to: 'point', mode: true }), /mode must be one of mean, area/);
  assert.throws(move({ name: 'missing', from: 'face', to: 'point' }), /Unknown attribute missing/);
});

test('area mode refuses other moves, int and bool data, rotations and a taken name', () => {
  const mesh = faceFloat(strip(), [10, 20]);
  assert.throws(() => convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'corner', mode: 'area' }), /face values to points only.*mode: "mean"/);
  const ints = setAttribute(strip(), { name: 'n', domain: 'face', type: 'int', values: [1, 2] });
  assert.throws(() => convertAttributeDomain(ints, { name: 'n', from: 'face', to: 'point', mode: 'area' }), /needs a float, float2, float3 or color attribute; n is int/);
  const both = setAttribute(mesh, { name: 'v', domain: 'point', type: 'float', value: 0 });
  assert.throws(() => convertAttributeDomain(both, { name: 'v', from: 'face', to: 'point', mode: 'area' }), /already has v/);
});

test('a point whose faces are each below the floor takes the mean even when their sum is above it', () => {
  const side = Math.sqrt(2 * 3e-13);
  const wide = Math.sqrt(2 * 9e-13);
  const positions = [0, 0, 0, side, 0, 0, 0, side, 0, -wide, 0, 0, 0, -wide, 0, 10, 10, 10, 11, 10, 10, 11, 11, 10, 10, 11, 10];
  const tiny = build(positions, [0, 3, 6, 10], [0, 1, 2, 0, 3, 4, 5, 6, 7, 8]);
  const mesh = faceFloat(tiny, [0, 10, 100]);
  const moved = read(convertAttributeDomain(mesh, { name: 'v', from: 'face', to: 'point', mode: 'area' }), 'v');
  close(moved.slice(0, 1), [5], 'both incident faces are below 1e-12 of the largest face, so the plain mean');
});

test('a stored attribute name survives an area move, as it does a mean move', () => {
  const flat = strip();
  const stored = createMeshData({ ...flat, attributes: { point: { 'attr:heat': { data: Float32Array.from([0, 1, 2, 3, 4, 5, 6]), size: 1 } }, edge: {}, face: {}, corner: {} } });
  const onFaces = convertAttributeDomain(stored, { name: 'attr:heat', from: 'point', to: 'face' });
  for (const mode of ['mean', 'area']) {
    const back = convertAttributeDomain(onFaces, { name: 'attr:heat', from: 'face', to: 'point', mode });
    assert.equal(getAttribute(back, 'attr:heat').domain, 'point', mode);
    assert.equal(read(back, 'attr:heat').length, 7, mode);
    assert.equal(Object.hasOwn(back.attributes.face, 'attr:heat'), false, mode);
  }
});

test('a value that is not finite is refused with its real name and what to pass', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => faceFloat(strip(), [10, bad]), new RegExp(`v value 1 must be a finite number, got ${bad}; pass a finite number such as 0 instead`));
  }
  assert.throws(() => faceFloat(strip(), [10, 'x']), /got "x"; pass a finite number/);
});

test('area mode refuses a mesh over the element limit and says what to pass', () => {
  const pointCount = 1_000_001;
  const positions = new Array(pointCount * 3).fill(0);
  positions.splice(0, 9, 0, 0, 0, 1, 0, 0, 0, 1, 0);
  const huge = faceFloat(build(positions, [0, 3], [0, 1, 2]), [4]);
  assert.throws(() => convertAttributeDomain(huge, { name: 'v', from: 'face', to: 'point', mode: 'area' }), /works on up to 1000000 elements.*Split the mesh into parts of at most 1000000 elements first\.$/);
  assert.throws(() => convertAttributeDomain(huge, { name: 'v', from: 'face', to: 'point' }), /works on up to 1000000 elements/);
});

test('built-in names are refused', () => {
  const builtIn = createMeshData({ ...strip(), attributes: { point: {}, edge: {}, face: { crease: { data: Float32Array.from([0, 1]), size: 1 } }, corner: {} } });
  for (const mode of ['area', 'mean']) {
    assert.throws(() => convertAttributeDomain(builtIn, { name: 'crease', from: 'face', to: 'point', mode }), /built-in attribute/);
  }
});
