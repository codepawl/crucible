import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const landingPage = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

test('the home page excludes the old composer and trailer', () => {
  assert.ok(!landingPage.includes('id="composer-title"'));
  assert.ok(!landingPage.includes('class="starter-btn"'));
  assert.ok(!landingPage.includes('id="trailer"'));
  assert.doesNotMatch(landingPage, /-trailer\.mp4/);
});
