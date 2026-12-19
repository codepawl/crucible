import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline } from '../src/documentation-inline.js';

test('a link whose text holds a code span becomes a link', () => {
  assert.equal(inline('Read [`/llms.txt`](/llms.txt) first.'), 'Read <a href="/llms.txt"><code>/llms.txt</code></a> first.');
  assert.equal(
    inline('[showcase viewer and `crucible init`](/showcase.md)'),
    '<a href="/showcase.md">showcase viewer and <code>crucible init</code></a>',
  );
});

test('markdown inside a code span stays literal', () => {
  assert.equal(inline('Use `[x](y)` and `**bold**` as text.'), 'Use <code>[x](y)</code> and <code>**bold**</code> as text.');
});

test('text and code are escaped, and outside links get rel=noopener', () => {
  assert.equal(inline('`<b>` & **[GitHub](https://github.com)**'), '<code>&lt;b&gt;</code> &amp; <strong><a href="https://github.com" rel="noopener">GitHub</a></strong>');
});

test('short code with a hyphen stays on one line, so a flag never loses its leading dashes', () => {
  assert.equal(inline('Pass `--backend cpu` here.'), 'Pass <code class="code-unbroken">--backend cpu</code> here.');
  const longPath = '`@codepawlhq/crucible/addons/crucible-scene`';
  assert.equal(inline(longPath), '<code>@codepawlhq/crucible/addons/crucible-scene</code>');
});
