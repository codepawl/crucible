import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addPathBreaks, markdownTableMarkup, markdownTableRows } from '../src/documentation-table.js';

const identity = value => value;
const escapeQuotes = value => value.replace(/"/g, '&quot;');

test('a markdown table splits into rows without the delimiter row', () => {
  assert.deepEqual(markdownTableRows('| A | B |\n| --- | :-: |\n| 1 | 2 |'), [['A', 'B'], ['1', '2']]);
});

test('every body cell carries its plain column name, so a phone can label it', () => {
  const { html, wide } = markdownTableMarkup('| Harness | `Key` | **What differs** |\n| --- | --- | --- |\n| Zed | context_servers | Add "env" |', identity, escapeQuotes);
  assert.equal(wide, true);
  assert.equal(
    html,
    '<thead><tr><th>Harness</th><th>`Key`</th><th>**What differs**</th></tr></thead>'
      + '<tbody><tr><td data-label="Harness">Zed</td><td data-label="Key">context_servers</td><td data-label="What differs">Add "env"</td></tr></tbody>',
  );
});

test('a path in a table cell may break after a separator, never inside a word', () => {
  assert.equal(addPathBreaks('<code>~/.cursor/mcp.json</code> or <code>mcpServers</code>'), '<code>~/.<wbr>cursor/<wbr>mcp.<wbr>json</code> or <code>mcpServers</code>');
  assert.equal(addPathBreaks('<code>[mcp_servers.crucible-scene]</code>'), '<code>[mcp_<wbr>servers.<wbr>crucible-scene]</code>');
  assert.equal(addPathBreaks('<code>context_servers</code>'), '<code>context_servers</code>');
  assert.equal(addPathBreaks('plain text/with slash'), 'plain text/with slash');
});

test('a two-column table also becomes cards on phones, since a long name in it cannot break', () => {
  assert.equal(markdownTableMarkup('| Need | Detail |\n| --- | --- |\n| Node | 20.19 |', identity, identity).wide, true);
  assert.equal(markdownTableMarkup('| Step |\n| --- |\n| Run |', identity, identity).wide, false);
});

test('the docs page wraps commands, fits table cells and stacks wide tables on phones', () => {
  const styles = readFileSync(new URL('../src/documentation.css', import.meta.url), 'utf8');
  assert.match(styles, /\.documentation td code, \.documentation th code \{ overflow-wrap:break-word; \}/, 'long code in a cell must wrap, or the last column is pushed out of view');
  assert.match(styles, /\.code-soft-wrap pre \{ white-space:pre-wrap;/, 'shell commands must wrap instead of hiding their end');
  const phoneRules = styles.slice(styles.indexOf('@media (max-width:760px)'));
  assert.match(phoneRules, /\.table-wide td::before \{ content:attr\(data-label\);/, 'phone cards must name each cell');
  assert.match(styles, /\.documentation #doc-article p \{[^}]*text-wrap:wrap;/, 'docs paragraphs must wrap naturally without pretty-wrap gaps');
  assert.ok(!styles.includes('max-width:660px'), 'docs prose must align with the unified reading column width');
});
