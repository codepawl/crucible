import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_BRAND_ICONS, createBrandIcon } from '../src/studio-brand-icons.js';
import { installStudioDom } from './support/studio-dom.mjs';

test('AGENT_BRAND_ICONS provides clean 24x24 geometry for all supported harnesses and MCP', () => {
  assert.deepEqual(
    Object.keys(AGENT_BRAND_ICONS),
    ['claude-code', 'cursor', 'antigravity', 'codex', 'windsurf', 'opencode', 'mcp'],
  );
  for (const [id, paths] of Object.entries(AGENT_BRAND_ICONS)) {
    assert.ok(Array.isArray(paths) && paths.length >= 1, `${id} has at least one path`);
    for (const spec of paths) {
      assert.equal(typeof spec.d, 'string');
      assert.ok(spec.d.length > 0);
    }
  }
});

test('createBrandIcon builds monochrome SVG elements with default/custom options and rejects unknown IDs', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());

  for (const id of Object.keys(AGENT_BRAND_ICONS)) {
    const icon = createBrandIcon(dom.document, id);
    assert.equal(icon.tagName, 'SVG');
    assert.equal(icon.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(icon.getAttribute('width'), '16');
    assert.equal(icon.getAttribute('height'), '16');
    assert.equal(icon.getAttribute('fill'), 'currentColor');
    assert.equal(icon.getAttribute('aria-hidden'), 'true');
    assert.equal(icon.getAttribute('class'), 'crucible-studio-icon crucible-studio-brand-icon');
    assert.equal(icon.dataset.brand, 'true');
    assert.equal(icon.dataset.brandIcon, id);
    assert.equal(icon.style.inlineSize, '16px');
    assert.equal(icon.style.blockSize, '16px');
    assert.equal(icon.children.length, AGENT_BRAND_ICONS[id].length);
    for (let index = 0; index < AGENT_BRAND_ICONS[id].length; index += 1) {
      const spec = AGENT_BRAND_ICONS[id][index];
      const path = icon.children[index];
      assert.equal(path.getAttribute('d'), spec.d);
      assert.equal(path.getAttribute('fill-rule'), spec.fillRule ?? null);
      assert.equal(path.getAttribute('clip-rule'), spec.clipRule ?? null);
    }
  }

  const custom = createBrandIcon(dom.document, 'mcp', { size: 20, className: 'custom-brand' });
  assert.equal(custom.getAttribute('width'), '20');
  assert.equal(custom.getAttribute('height'), '20');
  assert.equal(custom.getAttribute('class'), 'custom-brand');
  assert.equal(custom.style.inlineSize, '20px');
  assert.equal(custom.style.blockSize, '20px');

  assert.throws(() => createBrandIcon(dom.document, 'unknown-agent'), /Unknown brand icon/);
});
