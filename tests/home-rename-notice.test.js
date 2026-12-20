import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const homePage = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const landingScript = readFileSync(new URL('../src/landing.js', import.meta.url), 'utf8');
const landingStyles = readFileSync(new URL('../src/landing.css', import.meta.url), 'utf8');

test('the home hero keeps the showcase headline and leaves the rename note in the footer', () => {
  assert.match(homePage, /<h1 id="hero-title">Realtime 3D for the web and AI agents<\/h1>/);
  assert.doesNotMatch(homePage, /class="rename-note"/);
  assert.match(homePage, /<footer[\s\S]*formerly 67js/);
});

test('the landing page syntax-highlights commands and code examples without border clutter', () => {
  assert.match(landingScript, /highlightElement/);
  assert.ok(landingStyles.includes('.landing .hljs-string'));
  assert.ok(landingStyles.includes('--syntax-string'));
});
