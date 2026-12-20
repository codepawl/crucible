import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('the retired 640vh Cook crisp 3D scroll story is removed from the landing page', () => {
  assert.ok(!landingPage.includes('id="story"'), 'retired #story section should be removed');
  assert.ok(!landingPage.includes('class="story-title"'), 'retired Cook crisp 3D heading should be removed');
  assert.ok(!landingPage.includes('id="foundry"'), 'retired #foundry splat canvas should be removed');
});

test('the page keeps the sections, release hooks, the MCP setup guide and topbar portfolio link', () => {
  for (const id of ['content', 'install', 'code', 'showcase', 'agents']) {
    assert.match(landingPage, new RegExp(`id="${id}"`), `section #${id} is missing`);
  }
  for (const href of ['https://an.codepawl.com/', '/docs#connect-mcp', '/docs', '/recipes', '/showcase', '/changelog', 'https://github.com/codepawl/crucible']) {
    assert.ok(landingPage.includes(`href="${href}"`), `link ${href} is missing`);
  }
  assert.ok(!landingPage.includes('Open to remote AI'), 'retired recruiter CTA must not appear');
  assert.ok(!landingPage.includes('Nguyễn Xuân An'), 'personal name must not appear on Crucible home');
  assert.ok(!landingPage.includes('studio.codepawl.com'), 'retired Studio links must not appear');
  assert.ok(!landingPage.includes('href="/install'), 'the retired /install page must not be linked');
  assert.ok(!landingPage.includes('data-release-version'), 'the top bar no longer shows the release version next to the logo');
  assert.ok(landingPage.includes('data-release-commit'));
});

test('the home page drops the redundant hero HUD gauges, step ladder, chip wall, and duplicate agent cards', () => {
  for (const removed of ['id="ladder"', 'id="hud-fill"', 'id="hud-heat"', 'class="chips"', 'class="cards"', 'class="skip" href="#code"']) {
    assert.ok(!landingPage.includes(removed), `${removed} should be removed from site/index.html`);
  }
});
