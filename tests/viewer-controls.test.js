import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tuneViewerResolution } from '../src/viewer-resolution.js';

test('interactive viewers use the shared select, button and range components', () => {
  for (const name of ['showcase', 'waterfall', 'object', 'nature', 'film', 'motion', 'assets', 'view2d']) {
    const page = readFileSync(new URL('../site/' + name + '.html', import.meta.url), 'utf8');
    const main = page.slice(page.indexOf('<main'), page.indexOf('</main>'));
    assert.match(main, /showcase-frame|viewer-main|class="waterfall"/);
    for (const [tag] of main.matchAll(/<(?:select|button|input)\b[^>]*>/g)) {
      if (tag.startsWith('<input') && !tag.includes('type="range"')) continue;
      const component = tag.startsWith('<input') ? 'range' : tag.slice(1).split(' ')[0];
      assert.ok(tag.includes('brand-' + component), name + ' needs the shared component on ' + tag);
    }
  }
});

test('live resolution responds to sustained GPU load and leaves exports alone', () => {
  const viewer = { pixelRatio: 1.5, cpuMilliseconds: 4, gpuMilliseconds: 55, resize() { this.resizes++; }, resizes: 0 };
  const sample = (count, exporting = false) => {
    for (let i = 0; i < count; i++) tuneViewerResolution(viewer, exporting);
  };
  sample(40, true);
  sample(19);
  assert.equal(viewer.resizes, 0);
  sample(1);
  assert.equal(viewer.resizes, 1);
  assert.ok(viewer.pixelRatio < 1.5);
  sample(200);
  assert.equal(viewer.pixelRatio, 1.5 * 0.625);
  viewer.gpuMilliseconds = null;
  sample(60);
  assert.equal(viewer.pixelRatio, 1.5);
});
