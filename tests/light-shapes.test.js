import test from 'node:test';
import assert from 'node:assert/strict';
import { IES_PROFILE_NAMES, parseIesPhotometry, profileGain, profileSamples, resolveIesProfile } from '../src/light-shapes.js';
import { createLightingState, updateLightingState, NO_SHADOW_TILE } from '../src/lighting.js';
import { effectiveShadowCascades } from '../src/cascaded-shadows.js';
import { normalizeAgentLook } from '../src/agent-look.js';
import { loadAgentSceneModules } from '../src/agent-scene-modules.js';

const areaLight = { position: [0, 3, 0], direction: [0, -1, 0], width: 1, height: 1 };

test('a bundled profile is 1 on the axis and falls to the plane of the lamp', () => {
  for (const name of IES_PROFILE_NAMES) assert.equal(profileSamples(name)[0], 1, name);
  const narrow = profileSamples('narrow-spot');
  assert.ok(narrow[8] < 0.05, 'a narrow spot has almost nothing at 48 degrees');
  assert.equal(profileGain(narrow, 1), 1);
  assert.equal(profileGain(narrow, -0.2), 0);
  assert.ok(profileSamples('batwing')[5] > 0.95, 'a batwing peaks near 30 to 60 degrees');
});

test('an inline profile is checked and normalized to its axis value', () => {
  const samples = profileSamples(resolveIesProfile({ angles: [0, 90], candela: [200, 100] }));
  assert.equal(samples[0], 1);
  assert.ok(Math.abs(samples[15] - 0.5) < 1e-6);
  assert.throws(() => resolveIesProfile('floodlight'), /must be one of/);
  assert.throws(() => resolveIesProfile({ angles: [0, 0], candela: [1, 1] }), /strictly rising/);
  assert.throws(() => resolveIesProfile({ angles: [0, 45], candela: [0, 0] }), /above zero/);
});

test('an IES file averages its horizontal planes and applies the multiplier', () => {
  const text = ['IESNA:LM-63-2002', '[TEST] sample', 'TILT=NONE', '1 1000 2 3 2 1 2 0 0 0', '1 1 100', '0 45 90', '0 90', '100 80 0', '300 120 0'].join('\n');
  const profile = parseIesPhotometry(text);
  assert.deepEqual(profile.angles, [0, 45, 90]);
  assert.deepEqual(profile.candela, [400, 200, 0]);
  assert.throws(() => parseIesPhotometry('TILT=INCLUDE\n1'), /not supported/);
});

test('an area light that casts a shadow takes one tile after the spot lights, and the default takes none', () => {
  const plain = updateLightingState(createLightingState(), { areaLights: [areaLight] });
  assert.equal(plain.shadowCasters.length, 0);
  assert.deepEqual(plain.extraFeatures, []);
  assert.equal(plain.areaPositions[3], NO_SHADOW_TILE);
  const shadowed = updateLightingState(createLightingState(), {
    spotLights: [{ position: [0, 2, 0], direction: [0, -1, 0], castShadow: true }],
    areaLights: [areaLight, { ...areaLight, castShadow: true }],
  });
  assert.equal(shadowed.shadowCasters.length, 2);
  assert.deepEqual(shadowed.extraFeatures, ['areaShadows']);
  assert.equal(shadowed.areaPositions[3], NO_SHADOW_TILE);
  assert.equal(shadowed.areaPositions[7], 1);
  assert.throws(() => updateLightingState(createLightingState(), { pointLights: Array.from({ length: 5 }, () => ({ position: [0, 1, 0], castShadow: true })) }), /atlas/);
});

test('a lamp with an ies profile is counted so the renderer compiles the profile code', () => {
  const state = updateLightingState(createLightingState(), { spotLights: [{ position: [0, 2, 0], direction: [0, -1, 0], ies: 'downlight' }], areaLights: [areaLight] });
  assert.deepEqual(state.extraFeatures, ['lightProfiles']);
  assert.equal(typeof state.bind, 'function');
  assert.deepEqual(updateLightingState(createLightingState(), {}).extraFeatures, []);
});

test('a named sun angle gives the sun at least one cascade, and an explicit count wins', () => {
  assert.equal(effectiveShadowCascades({}, { extent: 3.5 }), 0);
  assert.equal(effectiveShadowCascades({ sunAngularRadius: 0.02 }, { extent: 3.5 }), 1);
  assert.equal(effectiveShadowCascades({ sunAngularRadius: 0.02 }, { extent: 60 }), 3);
  assert.equal(effectiveShadowCascades({ sunAngularRadius: 0.02, shadowCascades: 0 }, { extent: 3.5 }), 0);
});

test('a recipe look carries the sun angle, area shadows and profiles, and refuses bad values', async () => {
  await loadAgentSceneModules({ environment: { sunAngularRadius: 0.01, areaLights: [{}], spotLights: [{ ies: 'x' }] } });
  const { environment } = normalizeAgentLook({ environment: {
    sunAngularRadius: 0.02,
    areaLights: [{ ...areaLight, castShadow: true, ies: 'batwing' }],
    spotLights: [{ position: [0, 2, 0], direction: [0, -1, 0], ies: { angles: [0, 60], candela: [10, 5] } }],
  } });
  assert.equal(environment.sunAngularRadius, 0.02);
  assert.equal(environment.areaLights[0].castShadow, true);
  assert.equal(environment.areaLights[0].ies, 'batwing');
  assert.deepEqual(environment.spotLights[0].ies, { angles: [0, 60], candela: [10, 5] });
  assert.throws(() => normalizeAgentLook({ environment: { sunAngularRadius: 1 } }), /sunAngularRadius/);
  assert.throws(() => normalizeAgentLook({ environment: { areaLights: [{ ...areaLight, ies: 'nope' }] } }), /ies/);
  assert.equal(Object.hasOwn(normalizeAgentLook().environment, 'sunAngularRadius'), false);
});

test('a profile whose axis value is tiny against its peak stays finite', () => {
  for (const axis of [5e-324, 1e-300, 1e-30]) {
    const samples = profileSamples(resolveIesProfile({ angles: [0, 90], candela: [axis, 1e7] }));
    assert.ok(Array.from(samples).every(value => Number.isFinite(value) && value <= 1), `axis ${axis}`);
  }
});

test('an IES file with a fractional angle count says so instead of blaming the candela', () => {
  const text = ['TILT=NONE', '1 1000 1 2.5 1 1 2 0 0 0', '1 1 100', '0 90', '0', '100 50 7'].join('\n');
  assert.throws(() => parseIesPhotometry(text), /whole numbers/);
});

test('the atlas error counts point, spot and area lights and names the field to turn off (#2092)', () => {
  const caster = { castShadow: true };
  const environment = {
    pointLights: Array.from({ length: 3 }, () => ({ position: [0, 1, 0], ...caster })),
    spotLights: Array.from({ length: 5 }, () => ({ position: [0, 2, 0], direction: [0, -1, 0], ...caster })),
    areaLights: Array.from({ length: 2 }, () => ({ ...areaLight, ...caster })),
  };
  assert.throws(() => updateLightingState(createLightingState(), environment), error => {
    assert.match(error.message, /need 25 atlas tiles, and the atlas holds 24/);
    assert.match(error.message, /3 point lights x 6 tiles, 5 spot, 2 area x 1/);
    assert.match(error.message, /castShadow false on some environment\.pointLights\[i\]/);
    return true;
  });
  const spotsOnly = { ...environment, areaLights: [], spotLights: Array.from({ length: 8 }, () => ({ position: [0, 2, 0], direction: [0, -1, 0], ...caster })), pointLights: Array.from({ length: 4 }, () => ({ position: [0, 1, 0], ...caster })) };
  assert.throws(() => updateLightingState(createLightingState(), spotsOnly), /need 32 atlas tiles.*4 point lights x 6 tiles, 8 spot, 0 area x 1/);
});

test('scene_capabilities localShadows lists area lights and their tile cost (#2092)', async () => {
  const { AGENT_SCENE_CAPABILITIES } = await import('../src/agent-scene-capabilities.js');
  const { localShadows } = AGENT_SCENE_CAPABILITIES;
  assert.deepEqual(localShadows.lights, ['pointLights', 'spotLights', 'areaLights']);
  assert.equal(localShadows.areaLightTiles, 1);
});

test('an IES profile with a hole in angles or candela is refused and names the index', () => {
  const holedCandela = [1, 1, 1];
  delete holedCandela[1];
  assert.throws(() => resolveIesProfile({ angles: [0, 10, 20], candela: holedCandela }), /no value at index 1/);
  const holedAngles = [0, 10, 20];
  delete holedAngles[2];
  assert.throws(() => resolveIesProfile({ angles: holedAngles, candela: [1, 1, 1] }), /no value at index 2/);
});

test('an IES profile that is zero from 0 to 90 degrees is refused, one that emits there is kept', () => {
  assert.throws(() => resolveIesProfile({ angles: [0, 100, 120], candela: [0, 0, 5] }), /zero from 0 to 90 degrees/);
  assert.throws(() => resolveIesProfile({ angles: [95, 120], candela: [0, 5] }), /zero from 0 to 90 degrees/, 'a profile that starts past 90 reads its first value');
  assert.doesNotThrow(() => resolveIesProfile({ angles: [95, 120], candela: [3, 5] }));
  assert.doesNotThrow(() => resolveIesProfile({ angles: [0, 120], candela: [0, 5] }), 'it rises above zero before 90');
  assert.doesNotThrow(() => resolveIesProfile({ angles: [0, 60, 120], candela: [0, 2, 0] }));
  for (const name of IES_PROFILE_NAMES) assert.ok(profileSamples(resolveIesProfile(name)).some(sample => sample > 0), name);
});
