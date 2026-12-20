import assert from 'node:assert/strict';

const publicHosts = new Set(['codepawl.com', 'crucible.codepawl.com', 'an.codepawl.com']);

export function assertPublicHosts(text) {
  for (const [host] of text.matchAll(/(?:[a-z0-9-]+\.)*codepawl\.com\b/gi)) {
    assert.ok(publicHosts.has(host.toLowerCase()), host + ' is not a public site destination');
  }
}
