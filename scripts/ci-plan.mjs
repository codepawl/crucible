// Decides how much of the Test workflow a pull request needs: node scripts/ci-plan.mjs
// A pull request that touches only docs, change notes, markdown, the site/landing pages or the Studio UI runs "light": the
// affected test files in one job instead of eight shards, the coverage gate and the bun smoke. Any other
// path, or no paths at all, runs "full". The workflow runs this on the merge commit (needs fetch-depth 2) and needs no npm install.
// Prints mode=, reason=, tests= and overlays= lines, ready to append to $GITHUB_OUTPUT.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findAffectedTests } from './test-affected.mjs';
import { isMainModule, listTestFiles, repositoryRoot } from './test-run.mjs';
import { OVERLAY_FONT_FILES } from '../src/overlay-fonts.js';

export const LIGHT_MODE = 'light';
export const FULL_MODE = 'full';

const GITHUB_FOLDER = /^\.github\//;
const SKILLS_FOLDER = /^skills\//;
const MARKDOWN_FILE = /\.md$/;

const REPO_METADATA_FILES = new Set([
  '.coderabbit.yaml',
  '.github/CODEOWNERS',
  '.github/dependabot.yml',
  '.github/pull_request_template.md',
]);

const SITE_PUBLIC_FOLDERS = ['public/previews/', 'public/docs-media/', 'public/media/'];
const SITE_PUBLIC_FILES = new Set([
  'public/_headers',
  'public/og.jpg',
  'public/robots.txt',
  'public/sitemap.xml',
]);
const SITE_SOURCE_PATH = /^src\/(landing|site)(-[^/]*)?\.(js|css)$/;
const SITE_TEST_FILE = /^tests\/(landing|site)(-[^/]*)?\.test\.js$/;

function isSitePublicPath(path) {
  return SITE_PUBLIC_FILES.has(path) || SITE_PUBLIC_FOLDERS.some(folder => path.startsWith(folder));
}

// A path is low risk when no shipped runtime code, build input, workflow or dependency list depends on it.
const LIGHT_PATH_RULES = [
  { name: 'docs', matches: path => path.startsWith('docs/') },
  { name: 'change notes', matches: path => path.startsWith('changes/') },
  { name: 'markdown outside skills', matches: path => MARKDOWN_FILE.test(path) && !SKILLS_FOLDER.test(path) && !GITHUB_FOLDER.test(path) },
  { name: 'repo metadata', matches: path => REPO_METADATA_FILES.has(path) || path.startsWith('.github/ISSUE_TEMPLATE/') || path.startsWith('.github/DISCUSSION_TEMPLATE/') },
  { name: 'site pages', matches: path => path.startsWith('site/') || isSitePublicPath(path) },
  { name: 'site source', matches: path => SITE_SOURCE_PATH.test(path) },
  { name: 'site tests', matches: path => SITE_TEST_FILE.test(path) },
  { name: 'Studio source', matches: path => /^src\/studio(-[^/]*)?\.(js|css)$/.test(path) },
  { name: 'Studio tests', matches: path => /^tests\/studio(-[^/]*)?\.test\.js$/.test(path) },
];

function toPosix(path) {
  return path.replace(/\\/g, '/');
}

function lightRuleFor(path) {
  return LIGHT_PATH_RULES.find(rule => rule.matches(path));
}

// Pure: repo-relative paths in, { mode, reason } out. The reason names the first path that forces a full run.
export function classifyChangedFiles(paths) {
  const normalized = paths.map(toPosix).filter(Boolean);
  if (normalized.length === 0) return { mode: FULL_MODE, reason: 'no changed files were found, so everything runs' };
  const heavyPath = normalized.find(path => !lightRuleFor(path));
  if (heavyPath) return { mode: FULL_MODE, reason: `${heavyPath} is not on the low-risk list` };
  const groups = [...new Set(normalized.map(path => lightRuleFor(path).name))];
  return { mode: LIGHT_MODE, reason: `only ${groups.join(', ')} changed` };
}

const DOCUMENT_FOLDERS = ['docs/', 'changes/', 'site/'];
const STUDIO_SOURCE_PATH = /^src\/studio(-[^/]*)?\.(js|css)$/;
const STUDIO_TEST_FILE = /^tests\/studio(-[^/]*)?\.test\.js$/;

function isDocumentPath(path) {
  return DOCUMENT_FOLDERS.some(folder => path.startsWith(folder)) || isSitePublicPath(path) || path.endsWith('.md');
}

// Tests that read documents, change notes or site pages by pattern never name the one file that changed.
// These search test source text, not paths, so plain substring checks are what is meant.
function mentionsDocuments(source) {
  return DOCUMENT_FOLDERS.some(folder => source.includes(folder)) || /\.md\b/.test(source);
}

function mentionsStudioSource(source) {
  return source.includes('src/studio');
}

function mentionsSiteSource(source) {
  return source.includes('src/landing') || source.includes('src/site');
}

function testsWhere(folder, keep) {
  return listTestFiles(folder).filter(testFile => keep(testFile, readFileSync(join(folder, testFile), 'utf8')));
}

// Every test the light run needs: those that mention a changed file, plus the wide nets for documents, the site and the Studio.
export function selectLightTests(paths, folder = repositoryRoot) {
  const normalized = paths.map(toPosix);
  const selected = new Set(findAffectedTests(normalized, folder));
  if (normalized.some(isDocumentPath)) {
    testsWhere(folder, (_testFile, source) => mentionsDocuments(source)).forEach(testFile => selected.add(testFile));
  }
  if (normalized.some(path => SITE_SOURCE_PATH.test(path))) {
    testsWhere(folder, (testFile, source) => SITE_TEST_FILE.test(testFile) || mentionsSiteSource(source)).forEach(testFile => selected.add(testFile));
  }
  if (normalized.some(path => STUDIO_SOURCE_PATH.test(path))) {
    testsWhere(folder, (testFile, source) => STUDIO_TEST_FILE.test(testFile) || mentionsStudioSource(source)).forEach(testFile => selected.add(testFile));
  }
  return [...selected].sort();
}

// The files a timeline overlay passes through on its way to a rendered frame (#4374): the schema and sampler, the painter
// and its fonts, the page, the compositor and the render-job runtime. The smoke itself and the CI wiring are listed so a
// change to them proves itself. The font files come from the list the runtime loads, so a new font is covered too.
const OVERLAY_PATHS = new Set([
  'src/film-overlays.js',
  'src/film-timeline.js',
  'src/canvas2d-overlay.js',
  'src/overlay-fonts.js',
  'src/cru-v2-video.js',
  'scripts/agent-preview-browser.js',
  'scripts/frame-compositor.js',
  'scripts/agent-render-jobs.mjs',
  'scripts/render-job-loop.js',
  'scripts/agent-runtime.mjs',
  'scripts/smoke-film-overlays.mjs',
  'scripts/ci-plan.mjs',
  '.github/workflows/test.yml',
  ...OVERLAY_FONT_FILES.map(font => `public/fonts/${font.file}`),
]);

// Pure: true when a changed path is on the overlay render path, so the overlay smoke must run. No paths means the
// comparison found nothing or failed, so the smoke runs, as the full mode does.
export function touchesOverlayPath(paths) {
  const normalized = paths.map(toPosix).filter(Boolean);
  if (normalized.length === 0) return true;
  return normalized.some(path => OVERLAY_PATHS.has(path));
}

function changedPathsOfMergeCommit() {
  const result = spawnSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return result.stdout.split('\n').filter(Boolean);
}

function main(arguments_) {
  const requested = arguments_.filter(argument => !argument.startsWith('--'));
  const changedPaths = requested.length > 0 ? requested : changedPathsOfMergeCommit();
  const { mode, reason } = classifyChangedFiles(changedPaths);
  const tests = mode === LIGHT_MODE ? selectLightTests(changedPaths) : [];
  console.log(`mode=${mode}`);
  console.log(`reason=${reason}`);
  console.log(`tests=${tests.join(' ')}`);
  console.log(`overlays=${touchesOverlayPath(changedPaths)}`);
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2));
