import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostFragment, POST_STEPS, POST_STEPS_WITH_OPTIONAL_CODE, KEEP_HUE_STEP } from '../src/post.js';
import { registeredFeatureCode, postStepSupport } from '../src/shader-registry.js';
import {
  resolveChromaticAberration,
  resolveScanlines,
  isChromaticAberrationActive,
  isScanlinesActive,
  chromaticAberrationFragment,
  MAXIMUM_ABERRATION,
  SCANLINE_LIMITS,
} from '../src/post-finish.js';
import { resolvePostSteps } from '../src/post-steps.js';
import { agentSceneModulesNeeded } from '../src/agent-scene-modules.js';

// Chromatic aberration and scanlines finish a title still inside Crucible (#4379).

test('chromatic aberration and scanlines resolve their defaults and ranges', () => {
  assert.deepEqual(resolveChromaticAberration({}), { strength: 0.5 });
  assert.deepEqual(resolveChromaticAberration({ strength: 1 }), { strength: 1 });
  assert.deepEqual(resolveScanlines({}), { strength: 0.3, count: SCANLINE_LIMITS.defaultCount });
  assert.deepEqual(resolveScanlines({ strength: 0.5, count: 480 }), { strength: 0.5, count: 480 });
  assert.equal(MAXIMUM_ABERRATION, 0.02);
});

test('out of range or unknown fields fail with what to pass instead', () => {
  assert.throws(() => resolveChromaticAberration({ strength: 2 }), /chromaticAberration\.strength/);
  assert.throws(() => resolveChromaticAberration({ amount: 0.5 }), /amount/);
  assert.throws(() => resolveScanlines({ count: 8 }), /scanlines\.count/);
  assert.throws(() => resolveScanlines({ count: 4000 }), /scanlines\.count/);
  assert.throws(() => resolveScanlines({ count: 240.5 }), /whole number.*Fix: 240/);
  assert.throws(() => resolveScanlines({ strength: -0.1 }), /scanlines\.strength/);
});

test('a step at zero strength is off and draws nothing', () => {
  assert.equal(isChromaticAberrationActive({}), false);
  assert.equal(isChromaticAberrationActive({ chromaticAberration: { strength: 0 } }), false);
  assert.equal(isChromaticAberrationActive({ chromaticAberration: { strength: 0.3 } }), true);
  assert.equal(isScanlinesActive({ scanlines: { strength: 0 } }), false);
  assert.equal(isScanlinesActive({ scanlines: {} }), true);
});

test('resolvePostSteps carries both steps and the look accepts them as named steps', () => {
  const steps = resolvePostSteps({ chromaticAberration: { strength: 0.4 }, scanlines: { count: 300 } });
  assert.deepEqual(steps.chromaticAberration, { strength: 0.4 });
  assert.deepEqual(steps.scanlines, { strength: 0.3, count: 300 });
  assert.ok(postStepSupport.fields.includes('chromaticAberration'));
  assert.ok(postStepSupport.fields.includes('scanlines'));
});

test('a recipe that names either step loads the post steps module', () => {
  assert.ok(agentSceneModulesNeeded({ effects: { chromaticAberration: { strength: 0.5 } } }).includes('postSteps'));
  assert.ok(agentSceneModulesNeeded({ effects: { scanlines: { strength: 0.2 } } }).includes('postSteps'));
});

test('the aberration shader keeps green centred and weighs every channel to one', () => {
  assert.match(chromaticAberrationFragment, /uniform float aberration;/);
  assert.match(chromaticAberrationFragment, /outputColor = vec4\(sum \/ weightSum, center\.a\);/);
  assert.match(chromaticAberrationFragment, /index < 9;/);
});

test('scanlines add code only to the program that asks for them, after the alpha line', () => {
  const plain = createPostFragment(POST_STEPS);
  assert.doesNotMatch(plain, /scanlines/);
  assert.equal(createPostFragment(POST_STEPS), plain);
  const lined = createPostFragment([...POST_STEPS, 'scanlines']);
  assert.match(lined, /uniform vec2 scanlines;/);
  const alpha = lined.indexOf('float alpha = POST_TRANSPARENT ? coverage : 1.0;');
  const rows = lined.indexOf('float scanlinePeriod = resolution.y / scanlines.y;');
  assert.ok(alpha > 0 && rows > alpha, 'scanlines follow the alpha line');
  assert.doesNotThrow(() => createPostFragment([...POST_STEPS, 'scanlines', KEEP_HUE_STEP, 'dither']));
});

test('scanlines and keepHue wait for their program instead of drawing a frame without them', () => {
  assert.ok(POST_STEPS_WITH_OPTIONAL_CODE.includes('scanlines'));
  assert.ok(POST_STEPS_WITH_OPTIONAL_CODE.includes(KEEP_HUE_STEP));
});

test('the scanline step names itself and binds strength and count', () => {
  const feature = registeredFeatureCode.get('scanlines');
  assert.equal(feature.postStep(null, null, { scanlines: { strength: 0.4 } }), 'scanlines');
  assert.equal(feature.postStep(null, null, {}), null);
  const calls = [];
  const backend = { uniform2f: (...args) => calls.push(args) };
  feature.bindPost(backend, { scanlines: 'location' }, { scanlines: { strength: 0.4, count: 320 } });
  feature.bindPost(backend, { scanlines: 'location' }, { scanlines: { strength: 0 } });
  feature.bindPost(backend, {}, { scanlines: { strength: 0.4 } });
  assert.deepEqual(calls, [['location', 0.4, 320]]);
});

test('a v2 recipe or a showcase look with only one of the new steps loads the post step addon', async () => {
  const { v2ModulesNeeded } = await import('../src/agent-scene-v2.js');
  const { resolveShowcaseAtmosphere } = await import('../src/showcase-atmosphere.js');
  for (const key of ['chromaticAberration', 'scanlines']) {
    const recipe = { format: 'crucible.scene', schemaVersion: 2, nodes: [], materials: [], effects: { [key]: {} } };
    assert.ok(v2ModulesNeeded(recipe).includes('postSteps'), `v2 schema, ${key}`);
    assert.ok(agentSceneModulesNeeded(recipe).includes('postSteps'), `v2 before its module loads, ${key}`);
    assert.equal(resolveShowcaseAtmosphere({}, null, {}, { [key]: {} }).needsPostStepsAddon, true, `showcase, ${key}`);
  }
});
