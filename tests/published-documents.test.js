import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { publishedDocuments, staleDocumentCopies } from '../scripts/published-documents.mjs';

test('a guide that left the published list is a stale copy, and the files a release writes are not', () => {
  const publicFiles = ['changelog.md', 'guide.md', 'gltf.md', publishedDocuments[0], 'webgpu-decision.md', 'path-tracer.md', 'release.json', 'logo.svg'];
  assert.deepEqual(staleDocumentCopies(publicFiles), ['webgpu-decision.md', 'path-tracer.md']);
});

test('prepare-release removes stale copies before it copies the guides', () => {
  const source = readFileSync(new URL('../scripts/prepare-release.mjs', import.meta.url), 'utf8');
  const removal = source.indexOf('staleDocumentCopies(await readdir(');
  const copy = source.indexOf('for (const name of publishedDocuments)');
  assert.ok(removal > 0, 'prepare-release must remove the public/*.md files that no release writes, or a deploy serves a guide that is gone');
  assert.ok(removal < copy, 'remove stale copies before copying the published guides');
});
