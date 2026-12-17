import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { KEPT_README_PICTURES, PREVIEWS, PREVIEW_STILL_WIDTH, parseArguments, previewNamesInReadme, drawSize, renderSize, selectPreviews } from '../scripts/readme-previews-plan.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('the plan lists exactly the pictures README.md shows, less the kept ones, each with a published file', () => {
  assert.deepEqual([...PREVIEWS.map(preview => preview.name), ...KEPT_README_PICTURES].sort(), [...new Set(previewNamesInReadme(readme))].sort());
  for (const preview of PREVIEWS) assert.ok(existsSync(new URL(`../public/previews/${preview.name}.webp`, import.meta.url)), `${preview.name}.webp is missing`);
});

test('every recipe preview has its recipe file and every clip states its frame budget', () => {
  for (const preview of PREVIEWS.filter(entry => entry.renderer === 'recipe')) {
    assert.ok(existsSync(new URL(`../scripts/readme-previews/${preview.recipe}.recipe.mjs`, import.meta.url)), `${preview.recipe}.recipe.mjs is missing`);
  }
  for (const preview of PREVIEWS.filter(entry => entry.kind === 'clip')) {
    assert.ok(preview.renderFps > 0 && preview.renderSeconds > 0 && preview.playFps > 0 && preview.maxBytes > 0, `${preview.name} lacks clip timing`);
  }
});

test('parseArguments reads names and options and rejects what it cannot use', () => {
  const options = parseArguments(['showcase-port', 'showcase-hydro', '--preview', 'out', '--pairs', 'pairs']);
  assert.deepEqual(options.names, ['showcase-port', 'showcase-hydro']);
  assert.equal(options.preview, 'out');
  assert.equal(options.pairs, 'pairs');
  assert.throws(() => parseArguments(['not-a-preview']), /Unknown preview "not-a-preview"\. Pass one of: showcase-hydro/);
  assert.throws(() => parseArguments(['--preview']), /--preview needs a folder/);
  assert.throws(() => parseArguments(['--fast']), /Unknown option --fast/);
});

test('selectPreviews keeps table order and requested subset', () => {
  assert.equal(selectPreviews(parseArguments([])).length, PREVIEWS.length);
  assert.deepEqual(selectPreviews(parseArguments(['showcase-port', 'showcase-hydro'])).map(preview => preview.name), ['showcase-hydro', 'showcase-port']);
});

test('renderSize keeps the published size, and shrinks wide stills in preview mode', () => {
  const byName = name => PREVIEWS.find(preview => preview.name === name);
  assert.deepEqual(renderSize(byName('showcase-hydro'), false), { width: 1280, height: 720 });
  assert.deepEqual(renderSize(byName('showcase-hydro'), true), { width: PREVIEW_STILL_WIDTH, height: 360 });
  assert.deepEqual(renderSize(byName('showcase-airport'), true), { width: PREVIEW_STILL_WIDTH, height: 360 });
  assert.deepEqual(renderSize(byName('showcase-port'), true), { width: PREVIEW_STILL_WIDTH, height: 360 });
});

test('drawSize draws media stills at twice the published size in full-quality mode', () => {
  const byName = name => PREVIEWS.find(preview => preview.name === name);
  assert.deepEqual(drawSize(byName('showcase-port'), false), { width: 2560, height: 1440 });
  assert.deepEqual(drawSize(byName('showcase-port'), true), { width: PREVIEW_STILL_WIDTH, height: 360 });
  assert.deepEqual(drawSize(byName('showcase-hydro'), false), { width: 2560, height: 1440 });
  assert.deepEqual(drawSize(byName('showcase-airport'), false), { width: 2560, height: 1440 });
});
