import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STARTER_PROMPTS, pickStarters } from '../src/landing-starters.js';

const landingPage = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

function sequence(...values) {
  let index = 0;
  return () => values[index++ % values.length];
}

test('every starter has a short label that fits a phone row and a full prompt', () => {
  const labels = new Set();
  for (const { label, prompt } of STARTER_PROMPTS) {
    assert.ok(label.length <= 24, `label "${label}" is longer than 24 characters`);
    assert.ok(prompt.length > label.length, `prompt for "${label}" should say more than its label`);
    assert.ok(!labels.has(label), `label "${label}" appears twice`);
    labels.add(label);
  }
});

test('pickStarters returns distinct starters and stops at the pool size', () => {
  const picked = pickStarters(4, sequence(0.99, 0, 0.5, 0.25));
  assert.equal(picked.length, 4);
  assert.equal(new Set(picked.map((starter) => starter.label)).size, 4);
  assert.equal(picked[0], STARTER_PROMPTS.at(-1));
  assert.equal(pickStarters(99, sequence(0)).length, STARTER_PROMPTS.length);
  assert.deepEqual(pickStarters(0), []);
});

test('pickStarters names what it needs when the count is wrong', () => {
  assert.throws(() => pickStarters(-1), /whole count of 0 or more/);
  assert.throws(() => pickStarters(1.5), /whole count of 0 or more/);
});

test('the starters in the page markup come from the pool, so the row reads the same before the script runs', () => {
  const pool = new Map(STARTER_PROMPTS.map(({ label, prompt }) => [label, prompt]));
  const buttons = [...landingPage.matchAll(/<button type="button" class="starter-btn" data-prompt="([^"]+)">([^<]+)<\/button>/g)];
  assert.equal(buttons.length, 4);
  for (const [, prompt, label] of buttons) assert.equal(pool.get(label), prompt, `markup starter "${label}" is not in the pool`);
});

test('the retired Studio trailer section is gone from the home page', () => {
  assert.ok(!landingPage.includes('id="trailer"'));
  assert.ok(!landingPage.includes('crucible-studio-trailer'));
});
