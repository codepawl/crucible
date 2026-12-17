import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { agentEnvironmentMap, normalizeAgentLook } from '../src/agent-look.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { displayColor, parseCube } from '../src/view-transform.js';
import {
  BUNDLED_CUBE_LOOK_NAMES, BUNDLED_ENVIRONMENT_NAMES, catalogLook, catalogLookReferences, registerCatalogEnvironment, registerCatalogLook,
} from '../src/look-catalog.js';

const shippedFile = (name, extension) => readFileSync(new URL(`../assets/looks/${name}.${extension}`, import.meta.url));

for (const name of BUNDLED_ENVIRONMENT_NAMES) registerCatalogEnvironment(name, parseRadianceHdr(shippedFile(name, 'hdr')));
for (const name of BUNDLED_CUBE_LOOK_NAMES) registerCatalogLook(name, parseCube(shippedFile(name, 'cube').toString('utf8')));

test('environment strength scales the HDRI light and the map is cached per setting', async () => {
  const { environment } = normalizeAgentLook({ environment: { hdri: 'sky-clouds', environmentIntensity: 2 } });
  assert.equal(agentEnvironmentMap(environment), agentEnvironmentMap(environment));
  assert.equal(agentEnvironmentMap(environment).intensity, 2);
});

test('a .cube look changes a pixel color and the shipped looks differ', () => {
  const linear = [0.35, 0.22, 0.14];
  const plain = displayColor(linear);
  const tealOrange = displayColor(linear, { look: catalogLook('teal-orange') });
  const noir = displayColor(linear, { look: catalogLook('noir') });
  assert.notDeepEqual(plain, tealOrange);
  assert.notDeepEqual(tealOrange, noir);
  assert.ok(Math.abs(noir[0] - noir[1]) < 1e-3, 'noir is monochrome');
});

test('recipes validate hdri and look names and never take a path or URL', () => {
  assert.equal(normalizeAgentLook({ environment: { hdri: 'studio-softbox', look: 'noir' } }).environment.hdri, 'studio-softbox');
  const catalogId = 'a'.repeat(64);
  assert.equal(normalizeAgentLook({ environment: { hdri: catalogId, look: catalogId } }).environment.look, catalogId);
  for (const hdri of ['moonlit', 'https://example.com/sky.hdr', '../sky.hdr', 'C:/sky.hdr', 7]) {
    assert.throws(() => normalizeAgentLook({ environment: { hdri } }), /environment\.hdri/);
  }
  for (const look of ['https://example.com/a.cube', '../a.cube', 'sepia']) {
    assert.throws(() => normalizeAgentLook({ environment: { look } }), /environment\.look/);
  }
  assert.equal('hdri' in normalizeAgentLook({ environment: { hdri: null } }).environment, false);
  assert.throws(() => agentEnvironmentMap({ hdri: catalogId }), /not loaded/);
});

test('catalogLookReferences finds names in recipes and set-environment operations', () => {
  const found = catalogLookReferences({ operations: [{ type: 'set-environment', environment: { hdri: 'sky-clouds', look: 'noir' } }, { type: 'set-environment', environment: { look: 'warm' } }] });
  assert.deepEqual(found, { environments: ['sky-clouds'], looks: ['noir'] });
});
