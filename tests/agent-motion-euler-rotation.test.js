// Issue 4336: a schemaVersion 2 node rotation track takes Euler degrees like a node rotation does.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileAgentMotion, normalizeAgentMotion } from '../src/agent-motion.js';
import { normalizeV2Rotation } from '../src/agent-scene-v2.js';

const camera = { eye: [1, 0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const recipeV2 = { schemaVersion: 2, nodes: [{ id: 'arm' }], materials: [], camera };
const recipeV1 = { schemaVersion: 1, nodes: [{ id: 'arm' }], materials: [], camera };
const eulerKeys = [[0, [0, 0, 0]], [1, [30, 60, 90]], [2, [-45, 10, 170]]];
const motionWith = (values, extra = {}) => ({
  duration: 2,
  tracks: [{ kind: 'node', id: 'arm', property: 'rotation', ...extra, keyframes: values.map(([time, value]) => ({ time, value })) }],
});
const rotationAt = (sampler, time) => Array.from(sampler.sample(time).nodes.get('arm').rotation);

test('Euler degree keyframes equal the node rotation quaternions sample for sample', () => {
  const euler = compileAgentMotion(motionWith(eulerKeys), recipeV2);
  const quaternionKeys = eulerKeys.map(([time, angles]) => [time, normalizeV2Rotation(angles)]);
  const quaternion = compileAgentMotion(motionWith(quaternionKeys), recipeV2);
  for (const time of [0, 0.25, 0.5, 1, 1.5, 2]) {
    assert.deepEqual(rotationAt(euler, time), rotationAt(quaternion, time), `time ${time}`);
  }
});

test('Euler keyframes are stored as quaternions', () => {
  const stored = normalizeAgentMotion(motionWith(eulerKeys), recipeV2);
  const expected = normalizeV2Rotation([30, 60, 90]);
  stored.tracks[0].keyframes[1].value.forEach((component, index) => assert.ok(Math.abs(component - expected[index]) < 1e-6));
});

test('quaternion tracks stay unchanged, with or without schemaVersion 2', () => {
  const keys = [[0, [0, 0, 0, 1]], [2, [0, 1, 0, 0]]];
  const forV1 = normalizeAgentMotion(motionWith(keys), recipeV1);
  const forV2 = normalizeAgentMotion(motionWith(keys), recipeV2);
  assert.equal(JSON.stringify(forV2), JSON.stringify(forV1));
  assert.deepEqual(forV1.tracks[0].keyframes[1].value, keys[1][1]);
});

test('a wrong width names both forms', () => {
  assert.throws(() => normalizeAgentMotion(motionWith([[0, [0, 90]]]), recipeV2), /quaternion[\s\S]*Euler/);
  assert.throws(() => normalizeAgentMotion(motionWith([[0, [0, 1, 2, 3, 4]]]), recipeV2), /quaternion[\s\S]*Euler/);
});

test('Euler degrees are refused outside schemaVersion 2 and with CUBICSPLINE', () => {
  assert.throws(() => normalizeAgentMotion(motionWith(eulerKeys), recipeV1), /not schemaVersion 2/);
  assert.throws(() => normalizeAgentMotion(motionWith(eulerKeys, { interpolation: 'CUBICSPLINE' }), recipeV2), /CUBICSPLINE/);
});

// Convention: src/rotation-euler.js header, XYZ order, X turns first, so R = Rz * Ry * Rx (docs/agent-motion.md says the same).
test('Euler degrees follow the XYZ node rotation order of src/rotation-euler.js, hand computed', () => {
  const half = Math.SQRT1_2;
  const storedFor = angles => normalizeAgentMotion(motionWith([[0, angles]]), recipeV2).tracks[0].keyframes[0].value;
  const expectNear = (actual, expected) => expected.forEach((component, index) => assert.ok(Math.abs(actual[index] - component) < 1e-6, `${actual} vs ${expected}`));
  expectNear(storedFor([90, 0, 0]), [half, 0, 0, half]);
  expectNear(storedFor([0, 90, 0]), [0, half, 0, half]);
  expectNear(storedFor([0, 0, 90]), [0, 0, half, half]);
  // Rz(90) * Rx(90) = [0.5, 0.5, 0.5, 0.5]; the reverse order Rx * Rz would give [0.5, -0.5, 0.5, 0.5].
  expectNear(storedFor([90, 0, 90]), [0.5, 0.5, 0.5, 0.5]);
});
