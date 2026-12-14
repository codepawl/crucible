import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, quat } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeConstraints } from '../src/node-constraints.js';
import { EULER_ORDERS, eulerFromQuaternionOrder, quaternionFromEuler, quaternionFromEulerOrder } from '../src/rotation-euler.js';

const DEGREES = Math.PI / 180;

function sampledMatrix(nodes, constraint, ownerId = 'owner') {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', color: [0.6, 0.6, 0.6] }],
    nodes: nodes.map(node => ({ geometry: 'box', material: 'paint', ...node })),
    motion: { duration: 1, tracks: [], constraints: [{ node: 'owner', ...constraint }] },
  });
  scene.sampleMotion(0);
  return Array.from(scene.parts.find(part => part.name === ownerId).matrix);
}

function assertClose(actual, expected, label, tolerance = 1e-5) {
  assert.equal(actual.length, expected.length, label);
  expected.forEach((value, index) => {
    assert.ok(Math.abs(actual[index] - value) <= tolerance, `${label}: ${JSON.stringify(Array.from(actual))} vs ${JSON.stringify(expected)}`);
  });
}

function assertSameRotation(matrix, expectedQuaternion, label) {
  const actual = mat4.getRotation(new Float64Array(4), matrix);
  const sign = quat.dot(actual, expectedQuaternion) < 0 ? -1 : 1;
  assertClose(actual.map(component => component * sign), Array.from(expectedQuaternion), label);
}

const turn = (axis, degrees) => quat.setAxisAngle(new Float64Array(4), axis, degrees * DEGREES);
const product = (...rotations) => rotations.reduce((total, next) => quat.multiply(new Float64Array(4), total, next));
const toArray = rotation => Array.from(rotation);

test('defaults leave every existing constraint result unchanged', () => {
  const owner = { id: 'owner', translation: [1, 2, 3], rotation: toArray(quaternionFromEuler(new Float64Array(4), 10 * DEGREES, 20 * DEGREES, 30 * DEGREES)), scale: [1, 2, 1] };
  const target = { id: 'target', translation: [4, -1, 2], rotation: toArray(quaternionFromEuler(new Float64Array(4), 25 * DEGREES, 40 * DEGREES, -35 * DEGREES)), scale: [2, 1, 3] };
  // Matrices recorded from origin/main before the rotation modes and headTail were added.
  const pinned = [
    [{ type: 'copy_rotation', target: 'target' }, [0.627506852, -0.439385056, -0.642787635, 0, 1.484725118, 1.173179388, 0.647488713, 0, 0.234804139, -0.680333257, 0.694272041, 0, 1, 2, 3, 1]],
    [{ type: 'copy_rotation', target: 'target', mix: 'add' }, [0.49809736, -0.043577872, -0.866025388, 0, 1.132470727, 1.545483828, 0.57357645, 0, 0.656716466, -0.63322264, 0.409576029, 0, 1, 2, 3, 1]],
    [{ type: 'copy_rotation', target: 'target', axes: ['x', 'z'], invert: ['z'] }, [0.769751132, 0.53898555, -0.342020154, 0, -0.802866638, 1.650621772, 0.794262528, 0, 0.496320963, -0.168393955, 0.851650715, 0, 1, 2, 3, 1]],
    [{ type: 'copy_rotation', target: 'target', space: 'local', mix: 'add', influence: 0.5 }, [0.764885426, 0.165146932, -0.622636914, 0, 0.125339657, 1.885829687, 0.654168546, 0, 0.641110539, -0.289202541, 0.710872114, 0, 1, 2, 3, 1]],
    [{ type: 'copy_location', target: 'target', axes: ['x', 'y'], invert: ['y'] }, [0.813797653, 0.469846308, -0.342020154, 0, -0.881939232, 1.765128255, 0.326351821, 0, 0.378522307, 0.018028311, 0.925416589, 0, 4, 1, 3, 1]],
    [{ type: 'track_to', target: 'target' }, [0.316227764, 0, 0.948683321, 0, 1.305857301, 1.45095253, -0.435285747, 0, -0.688247204, 0.688247204, 0.22941573, 0, 1, 2, 3, 1]],
    [{ type: 'damped_track', target: 'target' }, [-0.695288777, -0.716031551, 0.062228423, 0, 1.376494408, -1.376494408, -0.458831429, 0, 0.207097426, -0.116681628, 0.971337259, 0, 1, 2, 3, 1]],
    [{ type: 'locked_track', target: 'target' }, [-0.633185387, -0.724218667, 0.273099959, 0, 1.350255013, -1.378669381, -0.525435328, 0, 0.378522307, 0.018028311, 0.925416589, 0, 1, 2, 3, 1]],
    [{ type: 'stretch_to', target: 'target' }, [0.316227764, 0, 0.948683321, 0, 1.376494408, -1.376494408, -0.458831459, 0, 0.65292865, 0.725476265, -0.217642874, 0, 1, 2, 3, 1]],
    [{ type: 'limit_distance', target: 'target', distance: 2 }, [0.813797653, 0.469846308, -0.342020154, 0, -0.881939232, 1.765128255, 0.326351821, 0, 0.378522307, 0.018028315, 0.925416589, 0, 2.623505592, 0.376494408, 2.458831549, 1]],
  ];
  for (const [constraint, expected] of pinned) {
    assertClose(sampledMatrix([owner, target], constraint), expected, JSON.stringify(constraint), 1e-6);
  }
});

test('Euler decomposition in every order recomposes to the same rotation', () => {
  const compound = product(turn([0, 0, 1], 40), turn([0, 1, 0], 30), turn([1, 0, 0], 20));
  assert.deepEqual(EULER_ORDERS, ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX']);
  for (const order of EULER_ORDERS) {
    const angles = eulerFromQuaternionOrder(compound, order);
    const [first, middle, last] = [...order].map(letter => 'XYZ'.indexOf(letter));
    const step = index => turn([[1, 0, 0], [0, 1, 0], [0, 0, 1]][index], angles[index] / DEGREES);
    const rebuilt = product(step(last), step(middle), step(first));
    assert.ok(Math.abs(quat.dot(rebuilt, compound)) > 1 - 1e-12, `${order} rebuilds the rotation`);
    assert.ok(Math.abs(quat.dot(quaternionFromEulerOrder(new Float64Array(4), angles, order), compound)) > 1 - 1e-12, `${order} round trip`);
  }
});

test('a compound rotation has different Euler triples in XYZ and YXZ', () => {
  const compound = product(turn([0, 1, 0], 90), turn([1, 0, 0], 30));
  const degrees = order => eulerFromQuaternionOrder(compound, order).map(radians => Math.round(radians / DEGREES * 1e6) / 1e6 + 0);
  assert.deepEqual(degrees('XYZ'), [30, 90, 0]);
  assert.deepEqual(degrees('YXZ'), [0, 90, -30]);
  const general = product(turn([0, 0, 1], 40), turn([0, 1, 0], 30), turn([1, 0, 0], 20));
  const generalDegrees = order => eulerFromQuaternionOrder(general, order).map(radians => Math.round(radians / DEGREES * 1e5) / 1e5);
  assert.deepEqual(generalDegrees('XYZ'), [20, 30, 40]);
  assert.deepEqual(generalDegrees('YXZ'), [17.2294, 31.5667, 29.6859]);
});

test('copy_rotation order changes a per-axis copy but not a full replace', () => {
  const compound = product(turn([0, 1, 0], 90), turn([1, 0, 0], 30));
  const nodes = [{ id: 'owner' }, { id: 'target', rotation: toArray(compound) }];
  const base = { type: 'copy_rotation', target: 'target' };
  assertSameRotation(sampledMatrix(nodes, base), compound, 'default replace');
  for (const order of EULER_ORDERS) {
    assertSameRotation(sampledMatrix(nodes, { ...base, order }), compound, `replace in ${order}`);
  }
  const xOnlyXyz = sampledMatrix(nodes, { ...base, axes: ['x'] });
  const xOnlyYxz = sampledMatrix(nodes, { ...base, axes: ['x'], order: 'YXZ' });
  assertSameRotation(xOnlyXyz, turn([1, 0, 0], 30), 'x only, XYZ takes 30 degrees');
  assertSameRotation(xOnlyYxz, quat.create(), 'x only, YXZ takes 0 degrees');
  const addXyz = sampledMatrix([{ id: 'owner', rotation: toArray(turn([0, 0, 1], 10)) }, nodes[1]], { ...base, mix: 'add', axes: ['x'] });
  const addYxz = sampledMatrix([{ id: 'owner', rotation: toArray(turn([0, 0, 1], 10)) }, nodes[1]], { ...base, mix: 'add', axes: ['x'], order: 'YXZ' });
  assertSameRotation(addXyz, product(turn([0, 0, 1], 10), turn([1, 0, 0], 30)), 'add x, XYZ');
  assertSameRotation(addYxz, turn([0, 0, 1], 10), 'add x, YXZ');
});

test('copy_rotation before and after are the two quaternion products', () => {
  const ownerRotation = turn([1, 0, 0], 90);
  const targetRotation = turn([0, 1, 0], 90);
  const nodes = [{ id: 'owner', rotation: toArray(ownerRotation) }, { id: 'target', rotation: toArray(targetRotation) }];
  const before = sampledMatrix(nodes, { type: 'copy_rotation', target: 'target', mix: 'before' });
  const after = sampledMatrix(nodes, { type: 'copy_rotation', target: 'target', mix: 'after' });
  assertSameRotation(before, Float64Array.of(0.5, 0.5, 0.5, 0.5), 'owner times target');
  assertSameRotation(after, Float64Array.of(0.5, 0.5, -0.5, 0.5), 'target times owner');
});

test('copy_rotation before in local space multiplies below the parent', () => {
  const parentRotation = turn([0, 0, 1], 90);
  const nodes = [
    { id: 'parent', rotation: toArray(parentRotation) },
    { id: 'owner', parent: 'parent', rotation: toArray(turn([1, 0, 0], 90)) },
    { id: 'target', rotation: toArray(turn([0, 1, 0], 90)) },
  ];
  const matrix = sampledMatrix(nodes, { type: 'copy_rotation', target: 'target', mix: 'before', space: 'local' });
  assertSameRotation(matrix, product(parentRotation, Float64Array.of(0.5, 0.5, 0.5, 0.5)), 'parent times local product');
});

test('copy_rotation refuses Euler-only fields with before or after and names the fix', () => {
  const check = extra => normalizeConstraints([{ type: 'copy_rotation', node: 'owner', target: 'target', ...extra }], new Set(['owner']), new Set(['owner', 'target']));
  assert.throws(() => check({ order: 'ABC' }), /order must be one of XYZ, XZY, YXZ, YZX, ZXY, ZYX/);
  assert.throws(() => check({ mix: 'between' }), /mix must be one of replace, add, before, after/);
  assert.throws(() => check({ mix: 'before', order: 'YXZ' }), /order only applies to mix replace or add; mix before multiplies the whole rotation/);
  assert.throws(() => check({ mix: 'after', invert: ['x'] }), /invert only applies to mix replace or add/);
  assert.throws(() => check({ mix: 'after', axes: ['x'] }), /axes only applies to mix replace or add/);
  assert.equal(check({ mix: 'before' })[0].mix, 'before');
  assert.equal(check({})[0].order, 'XYZ');
});

const bone = { id: 'target', translation: [1, 2, 3] };

test('headTail 1 on a bone of length 2 along +y is the point 2 further along, 0.5 the midpoint, 0 the head', () => {
  const copy = extra => sampledMatrix([{ id: 'owner' }, bone], { type: 'copy_location', target: 'target', ...extra }).slice(12, 15);
  assertClose(copy({ headTail: 1, boneLength: 2 }), [1, 4, 3], 'tail');
  assertClose(copy({ headTail: 0.5, boneLength: 2 }), [1, 3, 3], 'midpoint');
  assertClose(copy({ headTail: 0, boneLength: 2 }), [1, 2, 3], 'head');
  assertClose(copy({}), [1, 2, 3], 'omitted is the head');
});

test('headTail follows the bone rotation and a child node can mark the tail', () => {
  const turned = { ...bone, rotation: toArray(turn([0, 0, 1], 90)) };
  const copy = (nodes, extra) => sampledMatrix([{ id: 'owner' }, ...nodes], { type: 'copy_location', target: 'target', ...extra }).slice(12, 15);
  assertClose(copy([turned], { headTail: 1, boneLength: 2 }), [-1, 2, 3], 'turned about z, +y points to -x');
  const withChild = [bone, { id: 'tip', parent: 'target', translation: [0, 2, 0] }];
  assertClose(copy(withChild, { headTail: 1 }), [1, 4, 3], 'child at the tail');
  assertClose(copy(withChild, { headTail: 0.25 }), [1, 2.5, 3], 'quarter of the way to the child');
});

test('headTail reaches the constraints that read a target position', () => {
  const owner = { id: 'owner', translation: [10, 0, 0] };
  const pulled = sampledMatrix([owner, bone], { type: 'limit_distance', target: 'target', distance: 0, headTail: 1, boneLength: 2 });
  assertClose(pulled.slice(12, 15), [1, 4, 3], 'limit_distance distance 0 lands on the tail');
  const lookAt = sampledMatrix([{ id: 'owner' }, { id: 'target', translation: [0, 0, 5] }], { type: 'track_to', target: 'target', trackAxis: '+x', upAxis: 'y', headTail: 0.5, boneLength: 2 });
  const length = Math.hypot(1, 5);
  assertClose(lookAt.slice(0, 3), [0, 1 / length, 5 / length], 'track_to aims +x at the midpoint');
  const flat = sampledMatrix([{ id: 'owner' }, { id: 'target', translation: [0, 0, 5] }], { type: 'track_to', target: 'target', trackAxis: '+x', upAxis: 'y' });
  assertClose(flat.slice(0, 3), [0, 0, 1], 'without headTail it aims at the head');
});

test('headTail errors name the value and what to pass', () => {
  const check = extra => normalizeConstraints([{ type: 'copy_location', node: 'owner', target: 'target', ...extra }], new Set(['owner']), new Set(['owner', 'target']));
  assert.throws(() => check({ headTail: 1.5 }), /headTail.*1\.5.*0 to 1/);
  assert.throws(() => check({ headTail: -0.1 }), /headTail.*-0\.1/);
  assert.throws(() => check({ headTail: 'tail' }), /headTail/);
  assert.throws(() => check({ boneLength: 2 }), /boneLength needs headTail, from 0 \(head\) to 1 \(tail\)/);
  assert.throws(() => check({ headTail: 1, boneLength: -2 }), /boneLength.*-2/);
  assert.throws(() => check({ headTail: 1, space: 'local' }), /headTail reads the target in world space; leave space out or pass world/);
  assert.throws(
    () => sampledMatrix([{ id: 'owner' }, bone], { type: 'copy_location', target: 'target', headTail: 1 }),
    /headTail on target target, which has no child node to end the bone at\. Pass boneLength in metres/,
  );
});

test('stretch_to uses the bone point for both the rest length and the current distance', () => {
  const stretched = sampledMatrix([{ id: 'owner' }, { id: 'target', translation: [0, 6, 0] }], { type: 'stretch_to', target: 'target', headTail: 1, boneLength: 2, restLength: 8, volume: 'none' });
  const squashed = sampledMatrix([{ id: 'owner' }, { id: 'target', translation: [0, 6, 0] }], { type: 'stretch_to', target: 'target', restLength: 8, volume: 'none' });
  const lengthOf = matrix => Math.hypot(matrix[4], matrix[5], matrix[6]);
  assert.ok(Math.abs(lengthOf(stretched) - 1) < 1e-5, 'owner at distance 8 with rest 8 keeps its length');
  assert.ok(Math.abs(lengthOf(squashed) - 6 / 8) < 1e-5, 'owner at distance 6 with rest 8 shrinks to 0.75');
});
