import assert from 'node:assert/strict';
import test from 'node:test';
import { loadArmatureEnvelopes } from '../src/mesh.js';
import { poseJointMatrices } from '../src/pose-library.js';
import { normalizeArmatures } from '../src/rig.js';
import { setBoneDeform, stripBoneFlags } from '../src/armature-bone-flags.js';
import { skinPositionsDualQuaternion } from '../src/skinning-dual-quaternion.js';
import {
  bonesWithEnvelope,
  computeEnvelopeSkinWeights,
  MAX_ENVELOPE_WORK,
  setBoneEnvelope,
} from '../src/armature-envelopes.js';

const SQRT_HALF = Math.SQRT1_2;

function arm() {
  return {
    id: 'rig',
    bones: [
      { name: 'upper', parent: null, head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'lower', parent: 'upper', head: [0, 1, 0], tail: [0, 2, 0] },
    ],
  };
}

function armWithEnvelopes() {
  return setBoneEnvelope(setBoneEnvelope(arm(), 'upper', { headRadius: 0.3, distance: 0.1 }), 'lower', { headRadius: 0.3, distance: 0.1 });
}

function slots(result, vertex) {
  return [0, 1, 2, 3].map(slot => ({ bone: result.skinIndices[vertex * 4 + slot], weight: result.skinWeights[vertex * 4 + slot] }));
}

test('the lazy loader exposes the envelope functions', async () => {
  const module = await loadArmatureEnvelopes();
  assert.equal(module.computeEnvelopeSkinWeights, computeEnvelopeSkinWeights);
  assert.equal(module.setBoneEnvelope, setBoneEnvelope);
});

test('setBoneEnvelope writes the fields, leaves its input alone and does not write a weight of 1', () => {
  const original = arm();
  const edited = setBoneEnvelope(original, 'lower', { headRadius: 0.4, tailRadius: 0.2, distance: 0.5, weight: 2 });
  assert.equal(original.bones[1].envelopeHeadRadius, undefined);
  assert.deepEqual(
    [edited.bones[1].envelopeHeadRadius, edited.bones[1].envelopeTailRadius, edited.bones[1].envelopeDistance, edited.bones[1].envelopeWeight],
    [0.4, 0.2, 0.5, 2],
  );
  assert.deepEqual(bonesWithEnvelope(edited), ['lower']);
  const reset = setBoneEnvelope(edited, 'lower', { headRadius: 0.4 });
  assert.equal(reset.bones[1].envelopeTailRadius, 0.4);
  assert.equal(reset.bones[1].envelopeDistance, 0);
  assert.equal('envelopeWeight' in reset.bones[1], false);
});

test('setBoneEnvelope refuses bad radii, distances, weights and bones', () => {
  for (const bad of [-1, NaN, Infinity, 1e6 + 1, '1', null]) {
    assert.throws(() => setBoneEnvelope(arm(), 'upper', { headRadius: bad }), /headRadius must be a finite number from 0 to 1000000/);
  }
  assert.throws(() => setBoneEnvelope(arm(), 'upper', { headRadius: 1, tailRadius: -0.1 }), /tailRadius/);
  assert.throws(() => setBoneEnvelope(arm(), 'upper', { headRadius: 1, distance: Infinity }), /distance/);
  assert.throws(() => setBoneEnvelope(arm(), 'upper', { headRadius: 1, weight: 101 }), /weight must be a finite number from 0 to 100/);
  assert.throws(() => setBoneEnvelope(arm(), 'nope', { headRadius: 1 }), /not a bone of armature "rig"; pass one of: upper, lower/);
  assert.throws(() => setBoneEnvelope(arm(), 'upper'), /headRadius/);
});

test('a vertex inside one capsule gets weight 1 and follows that bone rigidly when posed', () => {
  const armature = armWithEnvelopes();
  const positions = new Float32Array([0.2, 0.5, 0, 0.2, 1.5, 0]);
  const weights = computeEnvelopeSkinWeights(armature, positions);
  assert.deepEqual(weights.unreached, []);
  assert.deepEqual(slots(weights, 0)[0], { bone: 0, weight: 1 });
  assert.deepEqual(slots(weights, 1)[0], { bone: 1, weight: 1 });
  const palette = poseJointMatrices(armature, { lower: { rotation: [0, 0, SQRT_HALF, SQRT_HALF] } });
  const skinned = skinPositionsDualQuaternion({ positions, skinIndices: weights.skinIndices, skinWeights: weights.skinWeights }, palette).positions;
  // The upper vertex stays; the lower vertex turns 90 degrees about z around the lower head (0, 1, 0): (0.2, 0.5) becomes (-0.5, 0.2).
  assert.deepEqual([...skinned.slice(0, 3)].map(value => Math.round(value * 1e5) / 1e5), [0.2, 0.5, 0]);
  assert.deepEqual([...skinned.slice(3)].map(value => Math.round(value * 1e5) / 1e5), [-0.5, 1.2, 0]);
});

test('a vertex in a falloff band gets the smoothstep weight and competes with its neighbours by hand-checked numbers', () => {
  // Bone a: capsule radius 0.5 along y at x = 0, distance 1. Bone b: radius 0.5 along y at x = 3, distance 2.
  const rig = {
    id: 'rig',
    bones: [
      { name: 'a', parent: null, head: [0, 0, 0], tail: [0, 2, 0] },
      { name: 'b', parent: null, head: [3, 0, 0], tail: [3, 2, 0] },
    ],
  };
  let armature = setBoneEnvelope(rig, 'a', { headRadius: 0.5, distance: 1 });
  armature = setBoneEnvelope(armature, 'b', { headRadius: 0.5, distance: 2 });
  // Vertex (1, 1, 0): a is 1.0 away, so s = (0.5 + 1 - 1) / 1 = 0.5 and smoothstep(0.5) = 0.5.
  // b is 2.0 away, so s = (0.5 + 2 - 2) / 2 = 0.25 and smoothstep(0.25) = 0.0625 * 2.5 = 0.15625.
  const plain = computeEnvelopeSkinWeights(armature, [1, 1, 0]);
  assert.ok(Math.abs(plain.skinWeights[0] - 0.5 / 0.65625) < 1e-6);
  assert.ok(Math.abs(plain.skinWeights[1] - 0.15625 / 0.65625) < 1e-6);
  assert.deepEqual([plain.skinIndices[0], plain.skinIndices[1]], [0, 1]);
  // A multiplier of 2 on b doubles its share: 0.3125 against 0.5.
  const boosted = computeEnvelopeSkinWeights(setBoneEnvelope(armature, 'b', { headRadius: 0.5, distance: 2, weight: 2 }), [1, 1, 0]);
  assert.ok(Math.abs(boosted.skinWeights[0] - 0.5 / 0.8125) < 1e-6);
  assert.ok(Math.abs(boosted.skinWeights[1] - 0.3125 / 0.8125) < 1e-6);
  // Multiplier 0 removes b.
  const muted = computeEnvelopeSkinWeights(setBoneEnvelope(armature, 'b', { headRadius: 0.5, distance: 2, weight: 0 }), [1, 1, 0]);
  assert.deepEqual([muted.skinIndices[0], muted.skinWeights[0], muted.skinWeights[1]], [0, 1, 0]);
});

test('the radius runs from the head radius to the tail radius and a zero distance is a hard edge', () => {
  const rig = { id: 'rig', bones: [{ name: 'a', parent: null, head: [0, 0, 0], tail: [0, 2, 0] }] };
  const tapered = setBoneEnvelope(rig, 'a', { headRadius: 1, tailRadius: 0.2 });
  // At height 1.5 the radius is 1 + (0.2 - 1) * 0.75 = 0.4, so x = 0.3 is inside and x = 0.5 is outside.
  const result = computeEnvelopeSkinWeights(tapered, [0.3, 1.5, 0, 0.5, 1.5, 0, 0.9, 0.5, 0, 0.3, 0.5, 0], { onUnreached: 'zero' });
  assert.deepEqual(result.unreached, [1, 2]);
  assert.equal(result.skinWeights[0], 1);
  assert.equal(result.skinWeights[4], 0);
  // At height 0.5 the radius is 0.8, so x = 0.9 is outside and x = 0.3 inside.
  assert.equal(result.skinWeights[8], 0);
  assert.equal(result.skinWeights[12], 1);
});

test('a zero-length bone is a sphere of its head radius', () => {
  const rig = { id: 'rig', bones: [{ name: 'ball', parent: null, head: [1, 1, 1], tail: [1, 1, 1] }] };
  const armature = setBoneEnvelope(rig, 'ball', { headRadius: 0.5, tailRadius: 9 });
  const result = computeEnvelopeSkinWeights(armature, [1, 1.4, 1, 1, 1.6, 1, 1.5, 1, 1], { onUnreached: 'zero' });
  assert.deepEqual(result.unreached, [1]);
  assert.equal(result.skinWeights[0], 1);
  assert.equal(result.skinWeights[8], 1);
});

test('at most 4 influences are kept, the heaviest first, and weights sum to 1', () => {
  const bones = [0, 1, 2, 3, 4, 5].map(index => ({ name: `b${index}`, parent: null, head: [0, 0, 0], tail: [0, 1, 0] }));
  let armature = { id: 'rig', bones };
  // Same capsule for all six; multipliers 1, 2, 3, 4, 5, 6 so b2..b5 are the 4 heaviest.
  bones.forEach((bone, index) => { armature = setBoneEnvelope(armature, bone.name, { headRadius: 1, weight: index + 1 }); });
  const result = computeEnvelopeSkinWeights(armature, [0.2, 0.5, 0]);
  assert.deepEqual(slots(result, 0).map(slot => slot.bone), [5, 4, 3, 2]);
  slots(result, 0).forEach((slot, position) => assert.ok(Math.abs(slot.weight - [6, 5, 4, 3][position] / 18) < 1e-6));
  assert.ok(Math.abs(result.skinWeights.reduce((sum, value) => sum + value, 0) - 1) < 1e-6);
});

test('onUnreached chooses between the nearest bone, zero weights and an error, and unreached lists the vertices', () => {
  const armature = armWithEnvelopes();
  const positions = [0.2, 0.5, 0, 5, 1.6, 0, -4, 0.2, 0];
  const nearest = computeEnvelopeSkinWeights(armature, positions);
  assert.deepEqual(nearest.unreached, [1, 2]);
  assert.deepEqual(slots(nearest, 1)[0], { bone: 1, weight: 1 });
  assert.deepEqual(slots(nearest, 2)[0], { bone: 0, weight: 1 });
  assert.deepEqual(computeEnvelopeSkinWeights(armature, positions, { onUnreached: 'nearest' }).skinIndices, nearest.skinIndices);
  const zero = computeEnvelopeSkinWeights(armature, positions, { onUnreached: 'zero' });
  assert.deepEqual(zero.unreached, [1, 2]);
  assert.deepEqual([...zero.skinWeights.slice(4)], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => computeEnvelopeSkinWeights(armature, positions, { onUnreached: 'error' }), /2 vertices are outside every envelope, the first is vertex 1/);
  assert.throws(() => computeEnvelopeSkinWeights(armature, positions, { onUnreached: 'drop' }), /onUnreached must be one of nearest, zero, error; got "drop"/);
});

test('a non-deforming bone gets no weight and is skipped when binding unreached vertices', () => {
  const armature = setBoneDeform(armWithEnvelopes(), 'lower', false);
  const result = computeEnvelopeSkinWeights(armature, [0.2, 1.5, 0]);
  assert.deepEqual(result.unreached, [0]);
  assert.deepEqual(slots(result, 0)[0], { bone: 0, weight: 1 });
  const overlap = computeEnvelopeSkinWeights(armature, [0.2, 1.05, 0], { onUnreached: 'zero' });
  assert.equal(overlap.skinIndices[0], 0);
  assert.throws(() => computeEnvelopeSkinWeights(setBoneDeform(armature, 'upper', false), [0, 0, 0]), /every bone is marked deform: false/);
});

test('a bone without an envelope gives no weight, and an armature with none is refused', () => {
  const half = setBoneEnvelope(arm(), 'upper', { headRadius: 0.3 });
  const result = computeEnvelopeSkinWeights(half, [0.1, 1.5, 0], { onUnreached: 'zero' });
  assert.deepEqual(result.unreached, [0]);
  assert.throws(() => computeEnvelopeSkinWeights(arm(), [0, 0, 0]), /no bone carries an envelope/);
});

test('stored envelope keys and positions are validated, and the work is bounded', () => {
  const broken = armWithEnvelopes();
  broken.bones[0] = { ...broken.bones[0], envelopeDistance: -1 };
  assert.throws(() => computeEnvelopeSkinWeights(broken, [0, 0, 0]), /bone "upper" envelopeDistance must be a finite number/);
  assert.throws(() => computeEnvelopeSkinWeights(armWithEnvelopes(), [0, 0]), /positions must be/);
  assert.throws(() => computeEnvelopeSkinWeights(armWithEnvelopes(), [0, NaN, 0]), /positions\[1\] \(vertex 0\) must be finite/);
  const wide = { id: 'rig', bones: Array.from({ length: 128 }, (_, index) => ({ name: `b${index}`, parent: null, head: [index, 0, 0], tail: [index, 1, 0], envelopeHeadRadius: 0.5, envelopeTailRadius: 0.5, envelopeDistance: 0 })) };
  const tooMany = Math.floor(MAX_ENVELOPE_WORK / 128) + 1;
  assert.throws(() => computeEnvelopeSkinWeights(wide, new Float32Array(tooMany * 3)), /pass at most 156250 vertices/);
});

test('the same input gives the same bytes and the inputs are not changed', () => {
  const armature = armWithEnvelopes();
  const before = JSON.stringify(armature);
  const positions = new Float32Array([0.2, 0.5, 0, 0.1, 1.05, 0, 3, 3, 3]);
  const positionsBefore = [...positions];
  const first = computeEnvelopeSkinWeights(armature, positions);
  const second = computeEnvelopeSkinWeights(armature, positions);
  assert.deepEqual(first.skinIndices, second.skinIndices);
  assert.deepEqual(first.skinWeights, second.skinWeights);
  assert.equal(JSON.stringify(armature), before);
  assert.deepEqual([...positions], positionsBefore);
});

test('100,000 vertices against 128 bones finish well inside the time bound', () => {
  const bones = Array.from({ length: 128 }, (_, index) => ({ name: `b${index}`, parent: null, head: [index, 0, 0], tail: [index, 1, 0], envelopeHeadRadius: 0.4, envelopeTailRadius: 0.4, envelopeDistance: 0.5 }));
  const positions = new Float32Array(100_000 * 3);
  for (let vertex = 0; vertex < 100_000; vertex++) positions.set([(vertex % 1280) / 10, (vertex % 7) / 7, (vertex % 5) / 10], vertex * 3);
  const started = performance.now();
  const result = computeEnvelopeSkinWeights({ id: 'rig', bones }, positions);
  const elapsed = performance.now() - started;
  assert.equal(result.skinWeights.length, 400_000);
  assert.ok(elapsed < 40_000, `took ${elapsed} ms`);
});

test('stripBoneFlags removes the envelope fields so normalizeArmatures accepts the armature', () => {
  let armature = setBoneEnvelope(arm(), 'lower', { headRadius: 0.4, tailRadius: 0.2, distance: 0.5, weight: 2 });
  armature = setBoneEnvelope(armature, 'upper', { headRadius: 0.3 });
  assert.throws(() => normalizeArmatures([armature], { resolveBounds: () => null }));
  const stripped = stripBoneFlags(armature);
  assert.deepEqual(Object.keys(stripped.bones[1]), ['name', 'parent', 'head', 'tail']);
  assert.deepEqual(Object.keys(stripped.bones[0]), ['name', 'parent', 'head', 'tail']);
  assert.equal(normalizeArmatures([stripped], { resolveBounds: () => null })[0].bones.length, 2);
});
