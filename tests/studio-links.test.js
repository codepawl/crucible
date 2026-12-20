import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MCP_GUIDE_PATH,
  PORTFOLIO_URL,
  USE_CASE_LIMIT,
  installRedirectUrl,
  legacyHomeRedirectUrl,
  promptFromSearch,
  refFromSearch,
} from '../src/studio-links.js';
import { handleSiteRequest } from '../scripts/site-worker.mjs';
import { ANALYTICS_SCRIPT_TAG, FONT_PRELOAD_META, THEME_COLOR_META } from '../scripts/site-chrome.mjs';

test('public/_headers CSP and analytics script are configured without third-party PostHog keys', () => {
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const csp = headers.match(/Content-Security-Policy:\s*(.+)/)?.[1] ?? '';
  const directives = new Map(
    csp.split(';').map((part) => {
      const tokens = part.trim().split(/\s+/);
      return [tokens[0], new Set(tokens.slice(1))];
    }),
  );
  assert.ok(directives.get('connect-src')?.has('https://codepawl.com'));
  assert.ok(directives.get('script-src')?.has('https://codepawl.com'));
  assert.ok(!headers.includes('/desktop-release.json'));

  const analyticsScript = readFileSync(new URL('../public/analytics.js', import.meta.url), 'utf8');
  assert.ok(analyticsScript.includes('https://codepawl.com/pulse/boot.js'));
  assert.ok(!analyticsScript.includes('phc_'));
});

test('URL helper functions sanitize ref/prompt and route retired install links locally', () => {
  assert.equal(refFromSearch('?ref=X-Launch-1'), 'x-launch-1');
  assert.equal(refFromSearch('?ref=bad/value'), undefined);

  assert.equal(promptFromSearch('?prompt=  make   a   windmill  '), 'make a windmill');
  assert.equal(promptFromSearch(`?prompt=${'a'.repeat(USE_CASE_LIMIT + 50)}`)?.length, USE_CASE_LIMIT);
  assert.equal(promptFromSearch('?prompt=%20%20'), undefined);

  assert.equal(legacyHomeRedirectUrl(), null);
  assert.equal(installRedirectUrl({ search: '', hash: '' }), '/#install');
  assert.equal(installRedirectUrl({ search: '?mode=mcp&prompt=hello', hash: '' }), MCP_GUIDE_PATH);
  assert.equal(installRedirectUrl({ search: '?mode=studio&prompt=Glowing+lighthouse', hash: '' }), '/#install');
});

test('site/index.html is a showcase landing page with no Studio, accounts, or licensing links', () => {
  const homeHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.ok(homeHtml.includes(THEME_COLOR_META), 'index.html should include theme-color meta');
  assert.ok(homeHtml.includes(FONT_PRELOAD_META), 'index.html should preload Inter font');
  assert.ok(homeHtml.includes(ANALYTICS_SCRIPT_TAG), 'index.html should load /analytics.js');
  const portfolioMatches = homeHtml.match(new RegExp(PORTFOLIO_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? [];
  assert.equal(portfolioMatches.length, 2, 'index.html should link to Portfolio only in the desktop and mobile topbar');
  assert.ok(!homeHtml.includes('Nguyễn Xuân An'), 'index.html must not put personal name on the Crucible page');
  assert.ok(!homeHtml.includes('Open to remote AI'), 'index.html must not put recruiter banners on the Crucible page');
  assert.ok(!homeHtml.includes('studio.codepawl.com'), 'index.html must not link to retired Studio');
  assert.ok(!homeHtml.includes('accounts.codepawl.com'), 'index.html must not load accounts widget');
  assert.ok(!homeHtml.includes('codepawl.com/licensing'), 'index.html must not link to retired licensing');
  assert.ok(homeHtml.includes(`href="${MCP_GUIDE_PATH}"`), 'the home page install band links to the MCP guide');
  assert.ok(!existsSync(new URL('../site/marketplace.html', import.meta.url)), 'marketplace.html is retired');
  assert.ok(!existsSync(new URL('../site/downloads.html', import.meta.url)), 'downloads.html is retired');
  assert.ok(!existsSync(new URL('../site/pricing.html', import.meta.url)), 'pricing.html is retired');
});

test('the retired Marketplace is absent from the sitemap and reaches the Worker once per route', () => {
  const sitemap = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8');
  assert.ok(!sitemap.includes('/marketplace'));
  const settings = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const routes = settings.assets.run_worker_first;
  for (const path of ['/marketplace', '/marketplace.html', '/marketplace/']) {
    assert.equal(routes.filter(route => route === path).length, 1, path);
  }
});

test('site-worker redirects legacy install, pricing, marketplace, and get routes locally', async () => {
  let assetCalls = 0;
  const env = {
    ASSETS: {
      fetch: async () => {
        assetCalls += 1;
        return new Response('ok', { status: 200 });
      },
    },
  };

  for (const [legacyPath, expectedLocation] of [
    ['/downloads', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/downloads.html', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/getting-started', 'https://crucible.codepawl.com/docs#install'],
    ['/getting-started.html', 'https://crucible.codepawl.com/docs#install'],
    ['/modeling', 'https://crucible.codepawl.com/docs#procedural-modeling'],
    ['/modeling.html', 'https://crucible.codepawl.com/docs#procedural-modeling'],
    ['/pricing', 'https://crucible.codepawl.com/'],
    ['/pricing.html', 'https://crucible.codepawl.com/'],
    ['/pricing/', 'https://crucible.codepawl.com/'],
    ['/marketplace', 'https://crucible.codepawl.com/showcase'],
    ['/marketplace.html', 'https://crucible.codepawl.com/showcase'],
    ['/marketplace/', 'https://crucible.codepawl.com/showcase'],
    ['/install', 'https://crucible.codepawl.com/#install'],
    ['/install.html?mode=mcp', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/get/0.2.0/crucible-studio-0.2.0-win-x64.exe', 'https://crucible.codepawl.com/'],
  ]) {
    const response = await handleSiteRequest(new Request(`https://crucible.codepawl.com${legacyPath}`), env);
    assert.equal(response.status, 301, legacyPath);
    assert.equal(response.headers.get('location'), expectedLocation, legacyPath);
  }

  const home = await handleSiteRequest(new Request('https://crucible.codepawl.com/'), env);
  assert.equal(home.status, 200);
  assert.equal(assetCalls, 1);
});
