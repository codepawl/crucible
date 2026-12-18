import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { TEXTURE_SEQUENCE_CAPABILITIES } from '../src/texture-sequence-limits.js';
import { TEXTURE_SET_CAPABILITIES } from '../src/texture-set-names.js';
import { USER_PASS_CAPABILITIES } from '../src/user-pass.js';

// The path tracer and the final tier are gone (#4326, #4332), so no note an agent reads may point at them (#4391).

test('capability notes never point an agent at the removed path tracer or settings.renderer', () => {
  const notes = { AGENT_SCENE_CAPABILITIES, TEXTURE_SEQUENCE_CAPABILITIES, TEXTURE_SET_CAPABILITIES, USER_PASS_CAPABILITIES };
  for (const [name, value] of Object.entries(notes)) {
    const text = JSON.stringify(value);
    assert.doesNotMatch(text, /path[ -]?trac/i, name);
    assert.doesNotMatch(text, /settings\.renderer\b/, name);
  }
});
