import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { convertAttribute, getAttribute, setAttribute } from '../src/mesh-attributes.js';
import { buildPointTree } from '../src/point-kd-tree.js';
import { loadAttributeSampling } from '../src/mesh.js';
import {
  axisAngleFromQuaternion, convertRotationAttribute, eulerFromQuaternion, normalizeRotation, quaternionFromAxisAngle, quaternionFromEuler,
  randomAttribute, rotationFromNormalAndTangent, sampleNearest, setRotationAttribute,
} from '../src/mesh-attribute-sampling.js';

// A size x size grid of quads in the z = 0 plane, spaced one apart, starting at `origin`.
function grid(size, origin = [0, 0, 0]) {
  const side = size + 1;
  const positions = new Float32Array(side * side * 3);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) positions.set([origin[0] + x, origin[1] + y, origin[2]], (y * side + x) * 3);
  }
  const faceOffsets = new Uint32Array(size * size + 1);
  const cornerVertices = new Uint32Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const face = y * size + x;
      faceOffsets[face + 1] = (face + 1) * 4;
      cornerVertices.set([y * side + x, y * side + x + 1, (y + 1) * side + x + 1, (y + 1) * side + x], face * 4);
    }
  }
  const derived = createMeshData({ positions, faceOffsets, cornerVertices });
  return createMeshData({ positions, faceOffsets, cornerVertices, edgeVertices: derived.edgeVertices, cornerEdges: derived.cornerEdges });
}

const bytesOf = typed => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('hex');
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const nearAll = (actual, expected, tolerance = 1e-6) => expected.forEach((value, index) => near(actual[index], value, tolerance));

function rotate([x, y, z, w], [vx, vy, vz]) {
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

test('the kd tree matches a brute-force search and breaks ties to the lowest index', () => {
  const points = new Float64Array(600 * 3);
  for (let index = 0; index < points.length; index++) points[index] = Math.round(Math.sin(index * 12.9898) * 43758.5453 % 7);
  const tree = buildPointTree(points);
  for (let query = 0; query < 200; query++) {
    const target = [Math.sin(query) * 8, Math.cos(query * 3) * 8, Math.sin(query * 7) * 8];
    let best = -1;
    let bestDistance = Infinity;
    for (let index = 0; index < 600; index++) {
      const distance = (points[index * 3] - target[0]) ** 2 + (points[index * 3 + 1] - target[1]) ** 2 + (points[index * 3 + 2] - target[2]) ** 2;
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    }
    assert.equal(tree.nearest(...target), best);
  }
});

test('sampleNearest copies the value at the closest point, face centre or edge middle', () => {
  const source = setAttribute(grid(2), { name: 'height', domain: 'point', type: 'float', values: Array.from({ length: 9 }, (_, index) => index * 10) });
  const target = grid(1, [0.1, 0.9, 0]);
  const sampled = sampleNearest(target, source, { attribute: 'height', domain: 'point', as: 'ground' });
  assert.deepEqual(Array.from(getAttribute(sampled, 'ground').data), [30, 40, 60, 70]);
  assert.deepEqual(Object.keys(target.attributes.point), []);
  assert.deepEqual(Object.keys(source.attributes.point), ['height']);
});

test('the input meshes are not changed and the target keeps its own bytes without the new attribute', () => {
  const source = setAttribute(grid(1), { name: 'tag', domain: 'face', type: 'int', value: 7 });
  const target = grid(2);
  const before = bytesOf(target.positions);
  const sampled = sampleNearest(target, source, { attribute: 'tag', domain: 'face' });
  assert.deepEqual(Array.from(getAttribute(sampled, 'tag').data), [7, 7, 7, 7]);
  assert.equal(bytesOf(sampled.positions), before);
  assert.deepEqual(Object.keys(target.attributes.face), []);
});

test('sampleNearest reads face and edge attributes at their element centres', () => {
  const source = setAttribute(grid(2), { name: 'cell', domain: 'face', type: 'int', values: [0, 1, 2, 3] });
  const target = grid(1, [0.4, 0.4, 0.3]);
  const onPoints = sampleNearest(target, source, { attribute: 'cell', domain: 'point' });
  assert.deepEqual(Array.from(getAttribute(onPoints, 'cell').data), [0, 1, 2, 3]);
  const edgeSource = setAttribute(grid(1), { name: 'rank', domain: 'edge', type: 'float', values: [1, 2, 3, 4] });
  const rightEdge = Array.from({ length: 4 }, (_, edge) => edge).find(edge => [edgeSource.edgeVertices[edge * 2], edgeSource.edgeVertices[edge * 2 + 1]].sort().join() === '1,3');
  const onFaces = sampleNearest(grid(1, [0.1, 0, 0]), edgeSource, { attribute: 'rank', domain: 'face', as: 'near_edge' });
  assert.deepEqual(Array.from(getAttribute(onFaces, 'near_edge').data), [rightEdge + 1]);
});

test('a tie goes to the lowest source index and both matrices place the meshes before measuring', () => {
  const source = setAttribute(grid(2), { name: 'id', domain: 'point', type: 'int', values: Array.from({ length: 9 }, (_, index) => index) });
  const middle = createMeshData({ positions: Float32Array.from([0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 0]), faceOffsets: Uint32Array.from([0, 3]), cornerVertices: Uint32Array.from([0, 1, 2]) });
  const tie = sampleNearest(middle, source, { attribute: 'id', domain: 'point' });
  assert.deepEqual(Array.from(getAttribute(tie, 'id').data), [0, 0, 0]);
  const lift = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 2, 0, 1];
  const moved = sampleNearest(grid(1), source, { attribute: 'id', domain: 'point', sourceMatrix: lift });
  assert.deepEqual(Array.from(getAttribute(moved, 'id').data), [0, 0, 0, 0]);
  const shiftedTarget = sampleNearest(grid(1), source, { attribute: 'id', domain: 'point', targetMatrix: lift });
  assert.deepEqual(Array.from(getAttribute(shiftedTarget, 'id').data), [8, 8, 8, 8]);
});

test('sampleNearest rejects what it cannot sample and says what to pass', () => {
  const source = setAttribute(grid(1), { name: 'h', domain: 'point', type: 'float', value: 1 });
  const target = grid(1);
  assert.throws(() => sampleNearest(target, source, { domain: 'point' }), /attribute, the name of the source attribute/);
  assert.throws(() => sampleNearest(target, source, { attribute: 'h', domain: 'volume' }), /domain \(the target domain to fill\) must be one of/);
  assert.throws(() => sampleNearest(target, source, { attribute: 'missing', domain: 'point' }), /Unknown attribute missing/);
  assert.throws(() => sampleNearest(target, source, { attribute: 'h', domain: 'point', sourceMatrix: [1, 2] }), /sourceMatrix needs 16 numbers/);
  assert.throws(() => sampleNearest(target, source, { attribute: 'h', domain: 'point', as: 'uv' }), /built-in attribute/);
});

test('euler, axis-angle and quaternion forms agree', () => {
  const quarter = quaternionFromAxisAngle([0, 0, 2], Math.PI / 2);
  nearAll(quarter, [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
  nearAll(quaternionFromEuler([0, 0, Math.PI / 2]), quarter);
  nearAll(eulerFromQuaternion(quarter), [0, 0, Math.PI / 2]);
  const { axis, angle } = axisAngleFromQuaternion(quarter.map(value => -value));
  nearAll(axis, [0, 0, 1]);
  near(angle, Math.PI / 2);
  for (const euler of [[0.3, -0.8, 1.2], [-2, 0.5, 0.1], [1, 1, -1]]) nearAll(eulerFromQuaternion(quaternionFromEuler(euler)), euler, 1e-9);
  assert.deepEqual(axisAngleFromQuaternion([0, 0, 0, 1]), { axis: [1, 0, 0], angle: 0 });
  nearAll(normalizeRotation([0, 0, 0, 5]), [0, 0, 0, 1]);
  assert.throws(() => normalizeRotation([0, 0, 0, 0]), /zero quaternion/);
  assert.throws(() => quaternionFromAxisAngle([0, 0, 0], 1), /axis has no length/);
  assert.throws(() => quaternionFromEuler([0, 1]), /euler needs 3 numbers/);
});

test('rotationFromNormalAndTangent turns +z to the normal and +x to the tangent', () => {
  nearAll(rotationFromNormalAndTangent([0, 0, 1], [1, 0, 0]), [0, 0, 0, 1]);
  const turned = rotationFromNormalAndTangent([1, 0, 0], [3, 1, 0]);
  nearAll(rotate(turned, [0, 0, 1]), [1, 0, 0]);
  nearAll(rotate(turned, [1, 0, 0]), [0, 1, 0]);
  nearAll(rotate(turned, [0, 1, 0]), [0, 0, 1]);
  const flipped = rotationFromNormalAndTangent([0, 0, -1], [1, 0, 0]);
  nearAll(rotate(flipped, [0, 0, 1]), [0, 0, -1]);
  nearAll(rotate(flipped, [1, 0, 0]), [1, 0, 0]);
  assert.throws(() => rotationFromNormalAndTangent([0, 0, 1], [0, 0, 3]), /runs along the normal/);
  assert.throws(() => rotationFromNormalAndTangent([0, 0, 0], [1, 0, 0]), /normal has no length/);
});

test('setRotationAttribute normalises on write and refuses a zero rotation', () => {
  const mesh = grid(1);
  const fromValues = setRotationAttribute(mesh, { name: 'spin', domain: 'face', values: [0, 0, 0, 4] });
  assert.deepEqual(Array.from(getAttribute(fromValues, 'spin').data), [0, 0, 0, 1]);
  const fromEulers = setRotationAttribute(mesh, { name: 'spin', domain: 'point', eulers: new Array(12).fill(0).map((_, index) => (index % 3 === 2 ? Math.PI : 0)) });
  nearAll(getAttribute(fromEulers, 'spin').data.subarray(0, 4), [0, 0, 1, 0]);
  const constant = setRotationAttribute(mesh, { name: 'spin', domain: 'face', value: [0, 3, 0, 0] });
  assert.deepEqual(Array.from(getAttribute(constant, 'spin').data), [0, 1, 0, 0]);
  assert.throws(() => setRotationAttribute(mesh, { name: 'spin', domain: 'face', values: [0, 0, 0, 0] }), /rotation 0 of spin is the zero quaternion/);
  assert.throws(() => setRotationAttribute(mesh, { name: 'spin', domain: 'face' }), /exactly one of values/);
  assert.throws(() => setRotationAttribute(mesh, { name: 'spin', domain: 'face', values: [0, 0, 0, 1], value: [0, 0, 0, 1] }), /exactly one of values/);
  assert.throws(() => setRotationAttribute(mesh, { name: 'spin', domain: 'face', values: [0, 0, 1] }), /needs 4 numbers/);
});

test('convertRotationAttribute blends by normalised sum and treats q and -q as one rotation', () => {
  const mesh = setRotationAttribute(grid(1), { name: 'spin', domain: 'point', value: [0, 0, 0, 1] });
  const half = Math.SQRT1_2;
  const pair = setRotationAttribute(mesh, { name: 'spin', domain: 'point', values: [0, 0, 0, 1, 0, 0, 0, -1, 0, 0, half, half, 0, 0, -half, -half] });
  const onFace = convertRotationAttribute(pair, 'spin', { domain: 'face' });
  assert.equal(getAttribute(onFace, 'spin').domain, 'face');
  nearAll(getAttribute(onFace, 'spin').data, [0, 0, 2 * half, 2 + 2 * half].map(value => value / Math.hypot(2 * half, 2 + 2 * half)), 1e-6);
  const unit = Math.hypot(...getAttribute(onFace, 'spin').data);
  near(unit, 1);
  const onEdges = convertRotationAttribute(pair, 'spin', { domain: 'edge' });
  assert.equal(getAttribute(onEdges, 'spin').count, 4);
  assert.throws(() => convertRotationAttribute(setAttribute(grid(1), { name: 'h', domain: 'point', type: 'float', value: 1 }), 'h', { domain: 'face' }), /holds 1 numbers per element; a rotation holds 4/);
});

test('randomAttribute is the same bytes for the same seed and does not depend on other attributes', () => {
  const mesh = grid(6);
  const first = randomAttribute(mesh, { name: 'jitter', domain: 'point', type: 'float3', min: -1, max: 1, seed: 5 });
  const withOther = randomAttribute(setAttribute(mesh, { name: 'other', domain: 'point', type: 'float', value: 3 }), { name: 'jitter', domain: 'point', type: 'float3', min: -1, max: 1, seed: 5 });
  assert.equal(bytesOf(getAttribute(first, 'jitter').data), bytesOf(getAttribute(withOther, 'jitter').data));
  const again = randomAttribute(mesh, { name: 'jitter', domain: 'point', type: 'float3', min: -1, max: 1, seed: 5 });
  assert.equal(bytesOf(getAttribute(again, 'jitter').data), bytesOf(getAttribute(first, 'jitter').data));
  const other = randomAttribute(mesh, { name: 'jitter', domain: 'point', type: 'float3', min: -1, max: 1, seed: 6 });
  assert.notEqual(bytesOf(getAttribute(other, 'jitter').data), bytesOf(getAttribute(first, 'jitter').data));
  assert.deepEqual(Object.keys(mesh.attributes.point), []);
});

test('randomAttribute fills every type inside its range', () => {
  const mesh = grid(10);
  const floats = getAttribute(randomAttribute(mesh, { name: 'a', domain: 'face', type: 'float', min: 2, max: 3, seed: 1 }), 'a').data;
  assert.ok(floats.every(value => value >= 2 && value <= 3));
  assert.ok(new Set(floats).size > 90);
  const vectors = getAttribute(randomAttribute(mesh, { name: 'a', domain: 'point', type: 'float3', min: [0, 10, 20], max: [1, 11, 21], seed: 1 }), 'a').data;
  for (let index = 0; index < vectors.length; index += 3) {
    assert.ok(vectors[index] <= 1 && vectors[index + 1] >= 10 && vectors[index + 2] >= 20);
  }
  const colors = getAttribute(randomAttribute(mesh, { name: 'a', domain: 'face', type: 'color', seed: 1 }), 'a').data;
  for (let index = 3; index < colors.length; index += 4) assert.equal(colors[index], 1);
  const ints = getAttribute(randomAttribute(mesh, { name: 'a', domain: 'corner', type: 'int', min: -2, max: 2, seed: 1 }), 'a');
  assert.equal(ints.type, 'int');
  assert.deepEqual(Array.from(new Set(ints.data)).sort((first, second) => first - second), [-2, -1, 0, 1, 2]);
  const never = getAttribute(randomAttribute(mesh, { name: 'a', domain: 'face', type: 'bool', probability: 0, seed: 1 }), 'a');
  assert.equal(never.type, 'bool');
  assert.ok(never.data.every(value => value === 0));
  assert.ok(getAttribute(randomAttribute(mesh, { name: 'a', domain: 'face', type: 'bool', probability: 1, seed: 1 }), 'a').data.every(value => value === 1));
  const half = getAttribute(randomAttribute(grid(40), { name: 'a', domain: 'face', type: 'bool', seed: 3 }), 'a').data.reduce((sum, value) => sum + value, 0);
  assert.ok(half > 700 && half < 900, `about half of 1600 faces are true, got ${half}`);
});

test('random rotations are unit quaternions that cover the whole sphere of orientations', () => {
  const rotations = getAttribute(randomAttribute(grid(40), { name: 'spin', domain: 'face', type: 'rotation', seed: 9 }), 'spin').data;
  const mean = [0, 0, 0];
  for (let index = 0; index < rotations.length; index += 4) {
    near(Math.hypot(rotations[index], rotations[index + 1], rotations[index + 2], rotations[index + 3]), 1, 1e-6);
    const turned = rotate(Array.from(rotations.subarray(index, index + 4)), [0, 0, 1]);
    for (let axis = 0; axis < 3; axis++) mean[axis] += turned[axis] / 1600;
  }
  for (const component of mean) assert.ok(Math.abs(component) < 0.08, `the turned +z averages near zero, got ${mean}`);
});

test('randomAttribute rejects bad input and says what to pass', () => {
  const mesh = grid(1);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'vector' }), /type must be one of float, float2/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'edges', type: 'float' }), /domain must be one of/);
  assert.throws(() => randomAttribute(mesh, { domain: 'face', type: 'float' }), /needs name/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'float', seed: 1.5 }), /seed must be a whole number/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'float', min: 2, max: 1 }), /min 2 is above max 1/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'int', min: 0.5, max: 3 }), /whole numbers/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'bool', probability: 2 }), /probability must be a number from 0 to 1/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'float', probability: 0.5 }), /probability applies to type bool only/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'rotation', min: 0 }), /takes no min or max/);
  assert.throws(() => randomAttribute(mesh, { name: 'a', domain: 'face', type: 'float2', min: [0] }), /min needs 2 numbers/);
});

test('the module loads on demand from the mesh entry', async () => {
  const loaded = await loadAttributeSampling();
  assert.equal(loaded.sampleNearest, sampleNearest);
  assert.equal(loaded.randomAttribute, randomAttribute);
});

test('the generic convertAttribute refuses a rotation and names the function that blends it', () => {
  const spun = randomAttribute(grid(1), { name: 'spin', domain: 'point', type: 'rotation', seed: 2 });
  assert.throws(() => convertAttribute(spun, 'spin', { domain: 'face' }), /is a rotation.*convertRotationAttribute/);
  const sampled = sampleNearest(grid(1), spun, { attribute: 'spin', domain: 'face', as: 'copied' });
  assert.throws(() => convertAttribute(sampled, 'copied', { domain: 'point' }), /convertRotationAttribute/);
  const colored = randomAttribute(grid(1), { name: 'tint', domain: 'point', type: 'color', seed: 2 });
  assert.equal(getAttribute(convertAttribute(colored, 'tint', { domain: 'face' }), 'tint').domain, 'face');
});
