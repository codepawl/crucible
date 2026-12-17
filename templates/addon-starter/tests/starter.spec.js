import assert from 'node:assert/strict';
import test from 'node:test';
import { createTintPass } from '../src/index.js';

test('the tint pass normalizes and exposes strength uniform', () => {
  const passes = createTintPass(0.4);
  assert.equal(passes.length, 1);
  assert.equal(passes[0].name, 'starter-tint');
  assert.equal(passes[0].uniforms.strength.value, 0.4);
});

test('non-finite uniform values are rejected', () => {
  assert.throws(() => createTintPass(Number.NaN), /strength/);
});
