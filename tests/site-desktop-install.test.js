import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  desktopDownloadHref,
  desktopDownloadLabel,
  desktopSignInUrl,
  detectDesktopPlatform,
  formatBytesMb,
  isTrustedCodePawlOrigin,
  landingReturnUrl,
  modeFromLocation,
  parseDesktopRelease,
  parseEarlyAccessStatus,
  recommendedDesktopDownload,
  refFromSearch,
  statusHintFromSearch,
} from '../src/site-desktop-install.js';
import { GRANT_GATE_ORIGIN, handleSiteRequest } from '../scripts/site-worker.mjs';

const manifest = JSON.parse(readFileSync(new URL('../public/desktop-release.json', import.meta.url), 'utf8'));

test('public/desktop-release.json parses cleanly and lists all five installers without an R2 URL', () => {
  const parsed = parseDesktopRelease(manifest);
  assert.ok(parsed);
  assert.equal(parsed.version, '0.2.0');
  assert.equal(parsed.downloads.length, 5);
  assert.ok(!JSON.stringify(manifest).includes('downloads.codepawl.com'));
});

test('modeFromLocation picks desktop by default and switches cleanly for query and hash', () => {
  assert.equal(modeFromLocation('', ''), 'desktop');
  assert.equal(modeFromLocation('?mode=mcp', ''), 'mcp');
  assert.equal(modeFromLocation('', '#mcp'), 'mcp');
  assert.equal(modeFromLocation('?mode=desktop', '#mcp'), 'desktop');
  assert.equal(modeFromLocation('?early-access=pending', ''), 'desktop');
});

test('platform detection and recommended download match desktop OSes and ignore phones', () => {
  const parsed = parseDesktopRelease(manifest);
  assert.equal(detectDesktopPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' }), 'macos');
  assert.equal(detectDesktopPlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }), 'windows');
  assert.equal(detectDesktopPlatform({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'linux');
  assert.equal(detectDesktopPlatform({ platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }), undefined);

  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'MacIntel' })?.file, 'crucible-studio-0.2.0-mac-arm64.dmg');
  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'Win32' })?.file, 'crucible-studio-0.2.0-win-x64.exe');
  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'Linux x86_64' })?.file, 'crucible-studio-0.2.0-linux-x86_64.AppImage');
  assert.equal(desktopDownloadLabel(parsed.downloads[0]), 'Windows, x64');
  assert.equal(formatBytesMb(parsed.downloads[0].bytes), '211 MB');
});

test('early access status, ref and return_to URLs point back to crucible.codepawl.com', () => {
  assert.equal(parseEarlyAccessStatus('approved'), 'approved');
  assert.equal(parseEarlyAccessStatus('bogus'), undefined);
  assert.equal(statusHintFromSearch('?early-access=pending'), 'pending');
  assert.equal(refFromSearch('?ref=Trailer-2026'), 'trailer-2026');
  assert.equal(refFromSearch('?ref=bad ref!'), undefined);

  const parsed = parseDesktopRelease(manifest);
  assert.equal(
    landingReturnUrl('https://crucible.codepawl.com/?early-access=none#install', 'trailer'),
    'https://crucible.codepawl.com/?mode=desktop&ref=trailer#install',
  );
  const href = desktopDownloadHref(parsed.downloads[0], 'https://crucible.codepawl.com/', 'trailer');
  const url = new URL(href);
  assert.equal(url.origin, 'https://accounts.codepawl.com');
  assert.equal(url.pathname, '/download/crucible-studio/0.2.0/crucible-studio-0.2.0-win-x64.exe');
  assert.equal(url.searchParams.get('return_to'), 'https://crucible.codepawl.com/?mode=desktop&ref=trailer#install');
  assert.equal(url.searchParams.get('ref'), 'trailer');

  const signIn = new URL(desktopSignInUrl('https://crucible.codepawl.com/', 'trailer'));
  assert.equal(signIn.pathname, '/sign-in');
  assert.equal(signIn.searchParams.get('return_to'), 'https://crucible.codepawl.com/?mode=desktop&ref=trailer#install');

  assert.equal(isTrustedCodePawlOrigin('https://crucible.codepawl.com'), true);
  assert.equal(isTrustedCodePawlOrigin('https://codepawl.com'), true);
  assert.equal(isTrustedCodePawlOrigin('http://127.0.0.1:4179'), false);
  assert.equal(isTrustedCodePawlOrigin('https://evilcodepawl.com'), false);
});

test('site/index.html renders both Desktop app and MCP & npm tabs with until-found panel', () => {
  const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="install-tab-desktop"[^>]*aria-selected="true"/);
  assert.match(html, /id="install-tab-mcp"[^>]*aria-selected="false"/);
  assert.match(html, /id="install-panel-mcp"[^>]*hidden="until-found"/);
  assert.ok(!html.includes('https://studio.codepawl.com'));
});

test('site-worker forwards valid /get/* callbacks to the grant gate and serves static assets otherwise', async () => {
  let assetCalls = 0;
  const env = {
    ASSETS: {
      fetch: async () => {
        assetCalls += 1;
        return new Response('ok', { status: 200 });
      },
    },
  };

  const redirected = await handleSiteRequest(
    new Request('https://crucible.codepawl.com/get/0.2.0/crucible-studio-0.2.0-win-x64.exe?grant=abc&ref=x'),
    env,
  );
  assert.equal(redirected.status, 302);
  assert.equal(
    redirected.headers.get('location'),
    `${GRANT_GATE_ORIGIN}/get/0.2.0/crucible-studio-0.2.0-win-x64.exe?grant=abc&ref=x`,
  );
  assert.equal(redirected.headers.get('cache-control'), 'no-store');
  assert.equal(assetCalls, 0);

  const badPath = await handleSiteRequest(new Request('https://crucible.codepawl.com/get/0.2.0/../secret'), env);
  assert.equal(badPath.status, 404);

  const badMethod = await handleSiteRequest(
    new Request('https://crucible.codepawl.com/get/0.2.0/crucible-studio-0.2.0-win-x64.exe', { method: 'POST' }),
    env,
  );
  assert.equal(badMethod.status, 405);

  const home = await handleSiteRequest(new Request('https://crucible.codepawl.com/'), env);
  assert.equal(home.status, 200);
  assert.equal(assetCalls, 1);
});
