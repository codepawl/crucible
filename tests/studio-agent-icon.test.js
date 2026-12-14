import assert from 'node:assert/strict';
import test from 'node:test';
import { STUDIO_ICON_PATHS, STUDIO_PROPERTY_SECTION_ICONS } from '../src/studio-icons.js';

test('the agent icon is the crucible pot and the sparkle keeps its own name', () => {
  assert.ok(STUDIO_ICON_PATHS.agent, 'agent icon exists');
  assert.ok(STUDIO_ICON_PATHS.sparkle, 'sparkle icon exists');
  assert.notEqual(STUDIO_ICON_PATHS.agent, STUDIO_ICON_PATHS.sparkle);
  assert.equal(STUDIO_ICON_PATHS.agent.split('M').length - 1, 4, 'rim, body and two eyes');
  assert.match(STUDIO_ICON_PATHS.sparkle, /^M12 3l1\.8 5\.2L19 10/, 'the sparkle is the old agent star');
});

test('the effects section keeps the sparkle look', () => {
  assert.equal(STUDIO_PROPERTY_SECTION_ICONS.effects, 'sparkle');
});
