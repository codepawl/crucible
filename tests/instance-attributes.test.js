import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { getAttribute } from '../src/mesh-attributes.js';
import { loadInstanceAttributes } from '../src/mesh.js';

const tools = await loadInstanceAttributes();
const {
  alignInstances, createInstances, filterInstances, instancesFromPlacements, placementsFromInstances, randomInstanceAttribute,
  readInstances, realizeInstances, removeInstanceAttribute, setInstanceAttribute, transformInstances,
} = tools;

const HALF = Math.SQRT1_2;
const QUARTER_TURN_Z = [0, 0, HALF, HALF];

function sample() {
  return createInstances({
    positions: [0, 0, 0, 1, 0, 0, 0, 2, 0, 3, 3, 3],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1, ...QUARTER_TURN_Z, 0, 0, 0, 1],
    scales: [1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 2, 3],
  });
}

function snapshot(set) {
  return JSON.stringify({ ...set, positions: [...set.positions], rotations: [...set.rotations], scales: [...set.scales], attributes: Object.fromEntries(Object.entries(set.attributes).map(([name, attribute]) => [name, [...attribute.values]])) });
}

function close(actual, expected, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index++) assert.ok(Math.abs(actual[index] - expected[index]) <= tolerance, `index ${index}: ${actual[index]} vs ${expected[index]}`);
}

function rotated(quaternion, vector) {
  const [x, y, z, w] = quaternion;
  const crossX = y * vector[2] - z * vector[1];
  const crossY = z * vector[0] - x * vector[2];
  const crossZ = x * vector[1] - y * vector[0];
  return [
    vector[0] + 2 * (w * crossX + y * crossZ - z * crossY),
    vector[1] + 2 * (w * crossY + z * crossX - x * crossZ),
    vector[2] + 2 * (w * crossZ + x * crossY - y * crossX),
  ];
}

test('reading and rebuilding an instance set gives the same bytes', () => {
  const set = sample();
  const placements = placementsFromInstances(set);
  const rebuilt = instancesFromPlacements(placements);
  assert.deepEqual(Buffer.from(rebuilt.positions.buffer), Buffer.from(set.positions.buffer));
  assert.deepEqual(Buffer.from(rebuilt.rotations.buffer), Buffer.from(set.rotations.buffer));
  assert.deepEqual(Buffer.from(rebuilt.scales.buffer), Buffer.from(set.scales.buffer));
  const read = readInstances(set);
  assert.equal(read.count, 4);
  read.positions[0] = 99;
  assert.equal(set.positions[0], 0, 'readInstances hands out copies');
});

test('placements shaped like the instances node read as typed arrays', () => {
  const set = instancesFromPlacements([{ translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [2, 2, 2], geometry: 'rock', material: 'stone' }, { translation: [4, 5, 6] }]);
  close(set.positions, [1, 2, 3, 4, 5, 6]);
  close(set.scales, [2, 2, 2, 1, 1, 1]);
  close(set.rotations, [0, 0, 0, 1, 0, 0, 0, 1]);
});

test('translate adds a constant, a per-instance list or a function of index and position', () => {
  const set = sample();
  close(transformInstances(set, { translate: [1, 1, 1] }).positions, [1, 1, 1, 2, 1, 1, 1, 3, 1, 4, 4, 4]);
  const perInstance = transformInstances(set, { translate: { values: [0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4] } });
  close(perInstance.positions, [0, 0, 1, 1, 0, 2, 0, 2, 3, 3, 3, 7]);
  const byFunction = transformInstances(set, { translate: (index, position) => [0, position[1] * 10, index] });
  close(byFunction.positions, [0, 0, 0, 1, 0, 1, 0, 22, 2, 3, 33, 6]);
});

test('scale multiplies by a number, a vector, one number per instance or a function', () => {
  const set = sample();
  close(transformInstances(set, { scale: 2 }).scales, [2, 2, 2, 4, 4, 4, 2, 2, 2, 2, 4, 6]);
  close(transformInstances(set, { scale: [1, 2, 3] }).scales, [1, 2, 3, 2, 4, 6, 1, 2, 3, 1, 4, 9]);
  close(transformInstances(set, { scale: { values: [1, 2, 3, 4] } }).scales, [1, 1, 1, 4, 4, 4, 3, 3, 3, 4, 8, 12]);
  close(transformInstances(set, { scale: index => (index === 0 ? 5 : [1, 1, 1]) }).scales, [5, 5, 5, 2, 2, 2, 1, 1, 1, 1, 2, 3]);
});

test('rotate turns each instance in place in world space', () => {
  const set = sample();
  const turned = transformInstances(set, { rotate: QUARTER_TURN_Z });
  close(turned.rotations.subarray(0, 4), QUARTER_TURN_Z);
  // A quarter turn then a quarter turn is a half turn about z: [0, 0, 1, 0].
  close(turned.rotations.subarray(8, 12), [0, 0, 1, 0]);
  close(turned.positions, set.positions);
  const longQuaternion = transformInstances(set, { rotate: [0, 0, 2 * HALF, 2 * HALF] });
  close(longQuaternion.rotations.subarray(0, 4), QUARTER_TURN_Z);
});

test('transforms compose scale, rotate and translate in one call', () => {
  const result = transformInstances(sample(), { scale: 2, rotate: QUARTER_TURN_Z, translate: [0, 0, 1] });
  close(result.scales.subarray(0, 3), [2, 2, 2]);
  close(result.rotations.subarray(0, 4), QUARTER_TURN_Z);
  close(result.positions.subarray(0, 3), [0, 0, 1]);
});

test('alignInstances points the chosen axis at a point within 1e-5', () => {
  const set = sample();
  const point = [5, -2, 4];
  const aligned = alignInstances(set, { point });
  for (let index = 0; index < set.count; index++) {
    const direction = [point[0] - set.positions[index * 3], point[1] - set.positions[index * 3 + 1], point[2] - set.positions[index * 3 + 2]];
    const length = Math.hypot(...direction);
    const axis = rotated(Array.from(aligned.rotations.subarray(index * 4, index * 4 + 4)), [0, 1, 0]);
    close(axis, direction.map(value => value / length), 1e-5);
  }
  const alongX = alignInstances(set, { point, axis: [1, 0, 0] });
  const axisX = rotated(Array.from(alongX.rotations.subarray(0, 4)), [1, 0, 0]);
  close(axisX, [5 / Math.hypot(5, 2, 4), -2 / Math.hypot(5, 2, 4), 4 / Math.hypot(5, 2, 4)], 1e-5);
});

test('alignInstances follows given normals, handles a flip and leaves an instance at the point alone', () => {
  const set = sample();
  const aligned = alignInstances(set, { normals: [0, 0, 1, 0, -1, 0, 1, 0, 0, 0, 1, 0] });
  close(rotated(Array.from(aligned.rotations.subarray(0, 4)), [0, 1, 0]), [0, 0, 1], 1e-5);
  close(rotated(Array.from(aligned.rotations.subarray(4, 8)), [0, 1, 0]), [0, -1, 0], 1e-5);
  close(rotated(Array.from(aligned.rotations.subarray(8, 12)), [0, 1, 0]), [1, 0, 0], 1e-5);
  const atPoint = alignInstances(set, { point: [0, 0, 0] });
  close(atPoint.rotations.subarray(0, 4), [0, 0, 0, 1]);
});

test('filterInstances keeps instances and their attributes in step and returns a new set', () => {
  const tagged = setInstanceAttribute(sample(), { name: 'height', type: 'float', values: [10, 20, 30, 40] });
  const tinted = setInstanceAttribute(tagged, { name: 'tint', type: 'color', values: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1] });
  const before = snapshot(tinted);
  const kept = filterInstances(tinted, [true, false, 1, 0]);
  assert.equal(kept.count, 2);
  close(kept.positions, [0, 0, 0, 0, 2, 0]);
  close(kept.attributes.height.values, [10, 30]);
  close(kept.attributes.tint.values, [1, 0, 0, 1, 0, 0, 1, 1]);
  const byFunction = filterInstances(tinted, (index, position) => position[1] === 0);
  close(byFunction.attributes.height.values, [10, 20]);
  assert.equal(snapshot(tinted), before);
  assert.notEqual(kept, tinted);
});

test('a filter that keeps nothing gives an empty set and a wrong mask length names the fix', () => {
  assert.equal(filterInstances(sample(), [0, 0, 0, 0]).count, 0);
  assert.throws(() => filterInstances(sample(), [true]), /one entry per instance \(4\)/);
});

test('attributes survive a re-transform and can be removed', () => {
  const tagged = setInstanceAttribute(sample(), { name: 'phase', type: 'vector', values: Array.from({ length: 12 }, (_, index) => index) });
  const moved = transformInstances(tagged, { translate: [1, 0, 0] });
  close(moved.attributes.phase.values, tagged.attributes.phase.values);
  assert.notEqual(moved.attributes.phase.values, tagged.attributes.phase.values);
  assert.deepEqual(Object.keys(alignInstances(tagged, { point: [0, 9, 0] }).attributes), ['phase']);
  assert.deepEqual(Object.keys(removeInstanceAttribute(tagged, 'phase').attributes), []);
  assert.throws(() => removeInstanceAttribute(tagged, 'nope'), /no instance attribute "nope"/);
});

test('random attributes are seeded and stay inside their range', () => {
  const set = createInstances({ positions: Array.from({ length: 300 }, (_, index) => index) });
  const first = randomInstanceAttribute(set, { name: 'wobble', type: 'float', min: 2, max: 3, seed: 7 });
  const again = randomInstanceAttribute(set, { name: 'wobble', type: 'float', min: 2, max: 3, seed: 7 });
  const other = randomInstanceAttribute(set, { name: 'wobble', type: 'float', min: 2, max: 3, seed: 8 });
  assert.deepEqual(Buffer.from(first.attributes.wobble.values.buffer), Buffer.from(again.attributes.wobble.values.buffer));
  assert.notDeepEqual(Buffer.from(first.attributes.wobble.values.buffer), Buffer.from(other.attributes.wobble.values.buffer));
  for (const value of first.attributes.wobble.values) assert.ok(value >= 2 && value <= 3);
  assert.ok(new Set(first.attributes.wobble.values).size > 50);
  const tint = randomInstanceAttribute(set, { name: 'tint', type: 'color', min: [0.2, 0.2, 0.2], max: 0.4, seed: 1 });
  assert.equal(tint.attributes.tint.values.length, 100 * 4);
  for (let index = 0; index < 100; index++) {
    assert.equal(tint.attributes.tint.values[index * 4 + 3], 1);
    for (let channel = 0; channel < 3; channel++) assert.ok(tint.attributes.tint.values[index * 4 + channel] >= 0.2 && tint.attributes.tint.values[index * 4 + channel] <= 0.4 + 1e-7);
  }
  const vector = randomInstanceAttribute(set, { name: 'axis', type: 'vector', min: [-1, 0, 5], max: [1, 0, 6] });
  assert.equal(vector.attributes.axis.values[1], 0);
});

test('realize merges the copies and copies each attribute to the vertices of its copy', () => {
  const part = createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: new Uint32Array([0, 3]),
    cornerVertices: new Uint32Array([0, 1, 2]),
  });
  const set = createInstances({ positions: [10, 0, 0, 0, 20, 0], rotations: [0, 0, 0, 1, ...QUARTER_TURN_Z], scales: [1, 1, 1, 2, 2, 2] });
  const tagged = setInstanceAttribute(setInstanceAttribute(set, { name: 'height', type: 'float', values: [5, 6] }), { name: 'tint', type: 'color', values: [1, 0, 0, 1, 0, 0, 1, 1] });
  const merged = realizeInstances(tagged, part);
  assert.equal(merged.vertexCount, 6);
  assert.equal(merged.faceCount, 2);
  // Second copy: scale 2 then a quarter turn about z sends (1, 0, 0) to (0, 2, 0) and (0, 1, 0) to (-2, 0, 0), then adds (0, 20, 0).
  close(merged.positions, [10, 0, 0, 11, 0, 0, 10, 1, 0, 0, 20, 0, 0, 22, 0, -2, 20, 0]);
  assert.deepEqual(Array.from(merged.cornerVertices), [0, 1, 2, 3, 4, 5]);
  close(getAttribute(merged, 'height', 'point').data, [5, 5, 5, 6, 6, 6]);
  const tint = getAttribute(merged, 'tint', 'point');
  assert.equal(tint.type, 'color');
  close(tint.data.subarray(0, 4), [1, 0, 0, 1]);
  close(tint.data.subarray(20, 24), [0, 0, 1, 1]);
});

test('realize flips the faces of a mirrored copy and refuses too many vertices or an empty set', () => {
  const part = createMeshData({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faceOffsets: new Uint32Array([0, 3]), cornerVertices: new Uint32Array([0, 1, 2]) });
  const mirrored = realizeInstances(createInstances({ positions: [0, 0, 0], scales: [-1, 1, 1] }), part);
  assert.deepEqual(Array.from(mirrored.cornerVertices), [2, 1, 0]);
  assert.throws(() => realizeInstances(createInstances({ positions: [0, 0, 0, 1, 1, 1] }), part, { maxVertices: 5 }), /makes 6 vertices, over the limit of 5/);
  assert.throws(() => realizeInstances(filterInstances(sample(), [0, 0, 0, 0]), part), /at least one instance/);
});

test('no function changes its input', () => {
  const set = setInstanceAttribute(sample(), { name: 'height', type: 'float', values: [1, 2, 3, 4] });
  const before = snapshot(set);
  const part = createMeshData({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faceOffsets: new Uint32Array([0, 3]), cornerVertices: new Uint32Array([0, 1, 2]) });
  transformInstances(set, { translate: [1, 2, 3], rotate: QUARTER_TURN_Z, scale: 2 });
  alignInstances(set, { point: [1, 1, 1] });
  filterInstances(set, [1, 0, 1, 0]);
  setInstanceAttribute(set, { name: 'other', type: 'float', values: [1, 2, 3, 4] });
  randomInstanceAttribute(set, { name: 'noise', type: 'float' });
  removeInstanceAttribute(set, 'height');
  realizeInstances(set, part);
  readInstances(set);
  placementsFromInstances(set);
  assert.equal(snapshot(set), before);
});

test('errors name what to pass', () => {
  const set = sample();
  assert.throws(() => createInstances({}), /needs positions/);
  assert.throws(() => createInstances({ positions: [0, 0] }), /multiple of 3/);
  assert.throws(() => createInstances({ positions: [0, 0, NaN] }), /finite numbers/);
  assert.throws(() => createInstances({ positions: [0, 0, 0], rotations: [0, 0, 0, 0] }), /zero quaternion/);
  assert.throws(() => createInstances({ positions: new Array(300_003).fill(0) }), /at most 100000 instances/);
  assert.throws(() => transformInstances({}, { scale: 2 }), /needs an instance set/);
  assert.throws(() => transformInstances(set, { translate: 'up' }), /translate takes a number, a list of 3 numbers/);
  assert.throws(() => transformInstances(set, { translate: { values: [1, 2] } }), /needs 12 numbers, got 2/);
  assert.throws(() => transformInstances(set, { translate: () => [1, NaN, 0] }), /finite numbers/);
  assert.throws(() => transformInstances(set, { rotate: [0, 0, 0, 0] }), /zero quaternion/);
  assert.throws(() => alignInstances(set, {}), /either point .* or normals/);
  assert.throws(() => alignInstances(set, { point: [0, 0, 0], normals: [] }), /not both/);
  assert.throws(() => alignInstances(set, { normals: new Array(12).fill(0) }), /normals\[0\] has no length/);
  assert.throws(() => setInstanceAttribute(set, { name: 'a b', type: 'float', values: [1, 2, 3, 4] }), /name of 1 to 48/);
  assert.throws(() => setInstanceAttribute(set, { name: 'a', type: 'matrix', values: [] }), /one of float, vector, color/);
  assert.throws(() => setInstanceAttribute(set, { name: 'a', type: 'vector', values: [1, 2, 3, 4] }), /needs 12 numbers, got 4/);
  assert.throws(() => setInstanceAttribute(set, { name: 'a', type: 'float', values: [1, 2, Infinity, 4] }), /finite numbers/);
  assert.throws(() => randomInstanceAttribute(set, { name: 'a', type: 'float', min: 3, max: 1 }), /min 3 is above max 1/);
  assert.throws(() => randomInstanceAttribute(set, { name: 'a', type: 'float', seed: 1.5 }), /seed must be a whole number/);
  assert.throws(() => realizeInstances(set, {}), /needs a source mesh/);
  let crowded = set;
  for (let index = 0; index < 16; index++) crowded = setInstanceAttribute(crowded, { name: `a${index}`, type: 'float', values: [1, 2, 3, 4] });
  assert.throws(() => setInstanceAttribute(crowded, { name: 'extra', type: 'float', values: [1, 2, 3, 4] }), /at most 16 attributes/);
  assert.equal(setInstanceAttribute(crowded, { name: 'a3', type: 'float', values: [4, 3, 2, 1] }).attributes.a3.values[0], 4);
});
