import assert from 'node:assert/strict';
import test from 'node:test';
import { agentLitEnvironment } from '../src/agent-lit-environment.js';
import { agentEnvironmentMap } from '../src/agent-look.js';
import { FLOOR_COLOR } from '../src/agent-ground.js';
import { groundBounceEnvironment } from '../src/ground-bounce.js';
import { createAgentScene } from '../src/agent-scene.js';
import { duskRecipe } from '../bench/agent-modeling/dusk.mjs';

test('the lit environment adds the sky map and the floor bounce the preview and the look harness both draw with (#4280)', () => {
  const scene = createAgentScene(duskRecipe('golden'));
  const lit = agentLitEnvironment(scene.parts, scene.environment, true);
  const expected = groundBounceEnvironment(scene.parts, { ...scene.environment, map: agentEnvironmentMap(scene.environment) }, { automaticAlbedo: FLOOR_COLOR });
  assert.ok(lit.map, 'the setup sky map is attached');
  assert.deepEqual(lit, expected);
  const plainMap = agentEnvironmentMap(scene.environment);
  assert.notDeepEqual(lit.map, plainMap, 'the floor bounce adds light to the sky map');
});
