import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FULL_MODE, LIGHT_MODE, classifyChangedFiles, selectLightTests, touchesOverlayPath } from '../scripts/ci-plan.mjs';

const LIGHT_EXAMPLES = [
  ['docs/controls.md'],
  ['docs/images/flow.png'],
  ['changes/3378.md'],
  ['README.md', 'CONTRIBUTING.md'],
  ['packages/blender-addon/README.md'],
  ['site/index.html'],
  ['src/landing.js', 'src/landing.css', 'src/landing-scene.js', 'src/landing-story.js'],
  ['src/site-links.js', 'src/site-tokens.css', 'src/site.css'],
  ['public/previews/demo.mp4', 'public/_headers', 'public/sitemap.xml'],
  ['tests/landing-story.test.js', 'tests/site-chrome.test.js'],
  ['src\\site-styles.js'],
];

const FULL_EXAMPLES = [
  ['src/renderer.js'],
  ['src/shaders/glass.glsl'],
  ['src/mcp-server.js'],
  ['src/agent-tools.js'],
  ['scripts/ci-plan.mjs'],
  ['bin/crucible-mcp.mjs'],
  ['packages/blender-addon/addon.py'],
  ['skills/build-crucible-scene/SKILL.md'],
  ['skills/README.md'],
  ['package.json'],
  ['package-lock.json'],
  ['.github/workflows/test.yml'],
  ['.github/CONTRIBUTING.md'],
  ['config/test-timings.json'],
  ['bench/size/budgets.json'],
  ['docs/controls.md', 'src/renderer.js'],
  ['src/studio-shadow-fit.js'],
  ['tests/studio-shadow-fit.test.js'],
  ['src/scene-pack-refusal.js'],
  ['public/recipes/cumulus-towers.json'],
  ['tests/renderer.test.js'],
];

test('paths that only touch docs, notes, markdown, or the site run light', () => {
  for (const paths of LIGHT_EXAMPLES) {
    assert.equal(classifyChangedFiles(paths).mode, LIGHT_MODE, paths.join(', '));
  }
});

test('any other path runs the full workflow and the reason names it', () => {
  for (const paths of FULL_EXAMPLES) {
    const { mode, reason } = classifyChangedFiles(paths);
    assert.equal(mode, FULL_MODE, paths.join(', '));
    assert.match(reason, /not on the low-risk list/);
  }
});

test('one heavy path among light ones forces a full run', () => {
  const { mode, reason } = classifyChangedFiles(['docs/a.md', 'src/site.js', 'src/shadows.js']);
  assert.equal(mode, FULL_MODE);
  assert.match(reason, /src\/shadows\.js/);
});

test('an empty list runs full', () => {
  assert.equal(classifyChangedFiles([]).mode, FULL_MODE);
  assert.equal(classifyChangedFiles(['', '']).mode, FULL_MODE);
});

test('the command line prints the mode and the tests that mention a changed file', () => {
  const result = spawnSync(process.execPath, ['scripts/ci-plan.mjs', 'tests/site-chrome.test.js', 'docs/mcp.md'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const lines = Object.fromEntries(result.stdout.trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2)));
  assert.equal(lines.mode, LIGHT_MODE);
  assert.ok(lines.tests.split(' ').includes('tests/site-chrome.test.js'), lines.tests);
});

test('the command line prints no tests in full mode', () => {
  const result = spawnSync(process.execPath, ['scripts/ci-plan.mjs', 'src/renderer.js'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^mode=full$/m);
  assert.match(result.stdout, /^tests=$/m);
  assert.match(result.stdout, /^overlays=false$/m);
});

test('a change on the overlay render path asks for the overlay smoke', () => {
  for (const path of ['src/film-overlays.js', 'src/canvas2d-overlay.js', 'scripts/frame-compositor.js', 'scripts/agent-preview-browser.js', 'scripts\\smoke-film-overlays.mjs']) {
    assert.equal(touchesOverlayPath(['docs/a.md', path]), true, path);
  }
  for (const paths of [['src/renderer.js'], ['docs/agent-render-jobs.md'], ['src/film-overlays.test.js']]) {
    assert.equal(touchesOverlayPath(paths), false, paths.join(', '));
  }
  assert.equal(touchesOverlayPath(['scripts/agent-runtime.mjs']), true);
  assert.equal(touchesOverlayPath(['public/fonts/inter-vietnamese-4.woff2']), true);
  assert.equal(touchesOverlayPath([]), true, 'a failed or empty comparison runs the smoke');
  const result = spawnSync(process.execPath, ['scripts/ci-plan.mjs', 'src/film-overlays.js'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^overlays=true$/m);
});

function makeFixtureRepository(testFiles) {
  const folder = mkdtempSync(join(tmpdir(), 'ci-plan-'));
  mkdirSync(join(folder, 'tests'));
  for (const [name, source] of Object.entries(testFiles)) writeFileSync(join(folder, 'tests', name), source);
  return folder;
}

const FIXTURE_TESTS = {
  'reads-docs.test.js': "readdirSync('docs/');",
  'reads-notes.test.js': "readFileSync('changes/README.md');",
  'reads-site.test.js': "readFileSync('site/index.html');",
  'imports-landing.test.js': "import '../src/landing-story.js';",
  'site-chrome.test.js': 'nothing to see',
  'renderer.test.js': "import '../src/renderer.js';",
};

test('a document change also selects every test that mentions docs, notes, markdown or site pages', () => {
  const folder = makeFixtureRepository(FIXTURE_TESTS);
  for (const changed of ['docs/guide.md', 'changes/12.md', 'site/index.html', 'public/previews/trailer.mp4', 'README.md']) {
    assert.deepEqual(selectLightTests([changed], folder), ['tests/reads-docs.test.js', 'tests/reads-notes.test.js', 'tests/reads-site.test.js'], changed);
  }
});

test('a landing or site source change also selects every landing/site test and every test that imports landing/site modules', () => {
  const folder = makeFixtureRepository(FIXTURE_TESTS);
  assert.deepEqual(selectLightTests(['src/landing.js'], folder), ['tests/imports-landing.test.js', 'tests/site-chrome.test.js']);
  assert.deepEqual(selectLightTests(['src/site-tokens.css'], folder), ['tests/imports-landing.test.js', 'tests/site-chrome.test.js']);
});

test('a change that is neither a document nor site code selects only the tests that mention it', () => {
  const folder = makeFixtureRepository(FIXTURE_TESTS);
  assert.deepEqual(selectLightTests(['src/renderer.js'], folder), ['tests/renderer.test.js']);
});
