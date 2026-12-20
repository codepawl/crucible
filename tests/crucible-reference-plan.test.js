import assert from 'node:assert/strict';
import test from 'node:test';
import { alignmentHints, buildGuidance, planningPrompt, referencePlan } from '../bin/crucible-reference-plan.mjs';
import { parseVisualDecision } from '../bin/crucible-visual-review.mjs';

const measurement = {
  anchor: 'front post', height: 2, x: 26, top: 15, bottom: 90, yaw: -35, fov: 42, horizon: 20,
  pitch: 5, keyAzimuth: 90, keyElevation: 30, light: 'right side sun', parts: ['hollow frame 0.3 times height'],
};

// Project back with the camera basis, independently of the ray solver.
function project(camera, y) {
  const { eye, target, fov } = camera;
  const delta = target.map((v, i) => v - eye[i]);
  const forward = delta.map(v => v / Math.hypot(...delta));
  const horizontal = Math.hypot(forward[0], forward[2]);
  const right = [-forward[2] / horizontal, 0, forward[0] / horizontal];
  const up = [-forward[0] * forward[1] / horizontal, horizontal, -forward[2] * forward[1] / horizontal];
  const vector = [-eye[0], y - eye[1], -eye[2]];
  const dot = axis => vector.reduce((sum, component, i) => sum + component * axis[i], 0);
  const scale = 50 / (dot(forward) * Math.tan(fov * Math.PI / 360));
  return [50 + dot(right) * scale / 1.5, 50 - dot(up) * scale];
}

test('camera matches the upright endpoints and midpoint x under different lenses and viewing sides', () => {
  for (const overrides of [{}, { yaw: 180, x: 80, horizon: 53 }, { horizon: null, pitch: 38, fov: 24 }]) {
    const estimate = { ...measurement, ...overrides };
    const { camera } = referencePlan(estimate);
    assert.ok(Math.abs(project(camera, 0)[1] - estimate.bottom) < 0.01);
    assert.ok(Math.abs(project(camera, estimate.height)[1] - estimate.top) < 0.01);
    assert.ok(Math.abs(project(camera, estimate.height / 2)[0] - estimate.x) < 0.01);
  }
});

test('key follows camera yaw and rises above the horizon, including at the side of the object', () => {
  const plan = referencePlan({ ...measurement, yaw: 90 });
  assert.deepEqual(plan.lightDirection, [0, 0.5, -0.866]);
  const hints = alignmentHints(plan, { camera: plan.camera, lighting: plan });
  assert.match(hints, /"horizon":20/);
  assert.match(hints, /"key":\[90,30\]/);
  assert.match(hints, /front post/);
  for (const camera of [{}, { ...plan.camera, projection: 'orthographic' }, { ...plan.camera, up: [0, 0, 1] }]) {
    assert.doesNotMatch(alignmentHints(plan, { camera }), /Current /);
  }
  assert.equal(alignmentHints(null, {}), '');
});

test('unreliable measurements keep useful parts without suggesting a broken camera', () => {
  for (const patch of [{ height: -1 }, { yaw: NaN }, { bottom: 9 }, { fov: 180 }, { x: 130 },
    { horizon: null, pitch: 80 }, { horizon: '5%', pitch: undefined }, { anchor: '' }]) {
    const plan = referencePlan({ ...measurement, ...patch });
    assert.equal(plan.camera, undefined);
    assert.equal(plan.lightDirection, undefined);
    assert.deepEqual(plan.parts, measurement.parts);
  }
  assert.equal(referencePlan({ ...measurement, keyElevation: 95 }).lightDirection, undefined);
  assert.match(buildGuidance(null), /horizon/);
  assert.match(planningPrompt('Test'), /Brief: Test/);
});

test('planning output accepts fenced JSON and limits the data passed to the draft', () => {
  const value = { ...measurement, parts: Array(12).fill('a'.repeat(500)), light: 'b'.repeat(900), extra: 'never include' };
  const plan = referencePlan('```json\n' + JSON.stringify(value) + '\n```');
  assert.equal(plan.parts.length, 7);
  assert.equal(plan.parts[0].length, 180);
  assert.equal(plan.light.length, 260);
  assert.doesNotMatch(buildGuidance(plan), /never include/);
  for (const bad of [null, '', '[]', 'bad', { parts: [null, 3, {}] }]) assert.equal(referencePlan(bad), null);
});

test('a reviewer can correct colour casts without changing external assets or injecting invalid colours', () => {
  const check = environment => parseVisualDecision({ decision: 'repair', evidence: 'flat highlights',
    operations: [{ type: 'set-environment', environment }] });
  for (const key of ['keyColor', 'fillColor', 'ambientColor']) {
    assert.ok(check({ [key]: [0.3, 0.6, 1] }));
    for (const colour of [[1, 2], [-0.1, 1, 1], [0, 0, 11], [0, 1, NaN], [0, 0, '1']]) {
      assert.throws(() => check({ [key]: colour }), /local edits/);
    }
  }
  assert.throws(() => check({ keyColor: [1, 1, 1], hdri: 'untrusted' }), /local edits/);
});

test('sky and haze adjustments stay bounded and require a new scene plan', () => {
  const check = (environment, allowSky) => parseVisualDecision({ decision: 'repair', evidence: 'grey sky',
    operations: [{ type: 'set-environment', environment }] }, { allowSky });
  const sky = { world: true, skyTop: [0.2, 0.4, 0.7], skyBottom: [0.7, 0.6, 0.4], fogColor: [1, 1, 1], fogDensity: 0.001 };
  assert.deepEqual(check(sky, true).operations[0].environment, sky);
  assert.throws(() => check(sky, false), /local edits/);
  const overbright = [0, 0, 2];
  for (const patch of [{ world: false }, { world: 'true' }, { fogDensity: -1 }, { fogDensity: 2 },
    { fogColor: overbright }, { skyTop: [1] }, { skyBottom: [0, 1, NaN] }, { hdri: 'other' }]) {
    assert.throws(() => check(patch, true), /local edits/);
  }
});