import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BEAT_STARTS, beatIndexAt, isForcedLiveStory, isSoftwareWebGLRenderer, prefersStillStory } from '../src/landing-story.js';

const landingPage = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

test('each beat takes over the text column at its own scroll progress', () => {
  assert.equal(beatIndexAt(0), 0);
  assert.equal(beatIndexAt(0.09), 0);
  BEAT_STARTS.forEach((start, index) => assert.equal(beatIndexAt(start), index));
  assert.equal(beatIndexAt(0.5), 2);
  assert.equal(beatIndexAt(1), BEAT_STARTS.length - 1);
});

test('a visitor on a light connection or a small device gets the stills', () => {
  assert.equal(prefersStillStory({ connection: { saveData: true } }), true);
  assert.equal(prefersStillStory({ connection: { effectiveType: '3g' } }), true);
  assert.equal(prefersStillStory({ connection: { effectiveType: 'slow-2g' } }), true);
  assert.equal(prefersStillStory({ deviceMemory: 4 }), true);
});

test('a fast connection with enough memory gets the live scene', () => {
  assert.equal(prefersStillStory({ connection: { effectiveType: '4g' }, deviceMemory: 8 }), false);
  assert.equal(prefersStillStory({}), false);
  assert.equal(prefersStillStory(), false);
});

test('a capture, measure or scout page always shows the live scene', () => {
  for (const name of ['capture', 'measure', 'scout']) {
    assert.equal(isForcedLiveStory(`?${name}=1`), true);
    assert.equal(prefersStillStory({ connection: { saveData: true }, deviceMemory: 2, search: `?${name}=1` }), false);
  }
  assert.equal(isForcedLiveStory(''), false);
});

test('software WebGL renderers are detected while hardware GPUs stay on the full profile (#4146)', () => {
  for (const name of [
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Microsoft, D3D11 WARP)',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
  ]) {
    assert.equal(isSoftwareWebGLRenderer(name), true, name);
  }
  for (const name of [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002487) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)',
    'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)',
    '',
    null,
  ]) {
    assert.equal(isSoftwareWebGLRenderer(name), false, String(name));
  }
});

test('the page ships five beats and a fallback still for each one', () => {
  assert.equal((landingPage.match(/class="beat/g) ?? []).length, BEAT_STARTS.length);
  const stills = [...landingPage.matchAll(/class="still" src="(\/previews\/foundry-splats-\d\.webp)"/g)].map((match) => match[1]);
  assert.equal(stills.length, BEAT_STARTS.length);
  stills.forEach((still) => assert.ok(existsSync(new URL(`../public${still}`, import.meta.url)), `${still} is missing`));
});

test('the Pour note has a phone placement beside the stream for when the mould covers its corner', () => {
  assert.match(landingPage, /<div class="callout" data-anchor="pour" data-aside data-from="0\.12" data-to="0\.31">/);
  const landingStyles = readFileSync(new URL('../src/landing.css', import.meta.url), 'utf8');
  assert.match(landingStyles, /\.landing \.callout\.aside \{[^}]*bottom: auto/);
  const landingScript = readFileSync(new URL('../src/landing.js', import.meta.url), 'utf8');
  assert.match(landingScript, /shown\.classList\.add\('aside'\)/);
});

test('the hero shows the first still as a poster until the live scene draws', () => {
  assert.match(landingPage, /<div class="frame"><img class="poster" src="\/previews\/foundry-splats-0\.webp"/);
  const landingScript = readFileSync(new URL('../src/landing.js', import.meta.url), 'utf8');
  assert.match(landingScript, /story\.classList\.add\('scene-live'\)/);
});

test('the page keeps the sections, release hooks and links to the dedicated install wizard', () => {
  for (const id of ['content', 'install', 'trailer', 'code', 'showcase', 'agents']) {
    assert.match(landingPage, new RegExp(`id="${id}"`), `section #${id} is missing`);
  }
  for (const href of ['/install', '/install?mode=desktop', '/install?mode=mcp', '/docs.html', '/recipes.html', '/showcase.html', '/marketplace.html', '/changelog.html', 'https://github.com/codepawl/crucible']) {
    assert.ok(landingPage.includes(`href="${href}"`), `link ${href} is missing`);
  }
  assert.ok(landingPage.includes('data-release-version'));
  assert.ok(landingPage.includes('data-release-commit'));
});

test('the home page drops the redundant hero HUD gauges, step ladder, chip wall, and duplicate agent cards while keeping skip link', () => {
  for (const removed of ['id="ladder"', 'id="hud-fill"', 'id="hud-heat"', 'class="chips"', 'class="cards"']) {
    assert.ok(!landingPage.includes(removed), `${removed} should be removed from site/index.html`);
  }
  assert.ok(landingPage.includes('class="skip" href="#code"'), 'Skip the story link stays in .hud');
});
