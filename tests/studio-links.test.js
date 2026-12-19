import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MCP_GUIDE_PATH,
  STUDIO_PRICING_URL,
  STUDIO_URL,
  USE_CASE_LIMIT,
  installRedirectUrl,
  legacyHomeRedirectUrl,
  modeFromLocation,
  promptFromSearch,
  refFromSearch,
  studioLaunchUrl,
  studioRedirectFromLocation,
} from '../src/studio-links.js';
import { GRANT_GATE_ORIGIN, handleSiteRequest } from '../scripts/site-worker.mjs';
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

test('URL helper functions sanitize ref/prompt, preserve studio/mcp modes, and build studio.codepawl.com links', () => {
  assert.equal(refFromSearch('?ref=X-Launch-1'), 'x-launch-1');
  assert.equal(refFromSearch('?ref=bad/value'), undefined);

  assert.equal(promptFromSearch('?prompt=  make   a   windmill  '), 'make a windmill');
  assert.equal(promptFromSearch(`?prompt=${'a'.repeat(USE_CASE_LIMIT + 50)}`)?.length, USE_CASE_LIMIT);
  assert.equal(promptFromSearch('?prompt=%20%20'), undefined);

  assert.equal(studioLaunchUrl(undefined, undefined), `${STUDIO_URL}/`);
  assert.equal(
    studioLaunchUrl('A cozy ramen shop', 'hero'),
    `${STUDIO_URL}/?prompt=A+cozy+ramen+shop&ref=hero`,
  );

  assert.equal(modeFromLocation('?mode=studio', ''), 'studio');
  assert.equal(modeFromLocation('?mode=desktop', ''), 'studio');
  assert.equal(modeFromLocation('?mode=mcp', ''), 'mcp');
  assert.equal(modeFromLocation('', '#mcp'), 'mcp');
  assert.equal(modeFromLocation('', '#desktop'), 'studio');
  assert.equal(modeFromLocation('', ''), undefined);

  assert.equal(
    legacyHomeRedirectUrl({ pathname: '/', search: '?mode=studio&prompt=hello&ref=site', hash: '' }),
    `${STUDIO_URL}/?prompt=hello&ref=site`,
  );
  assert.equal(legacyHomeRedirectUrl({ pathname: '/index.html', search: '', hash: '#mcp' }), MCP_GUIDE_PATH);
  assert.equal(legacyHomeRedirectUrl({ pathname: '/', search: '?mode=mcp', hash: '' }), MCP_GUIDE_PATH);
  assert.equal(legacyHomeRedirectUrl({ pathname: '/', search: '?mode=desktop', hash: '' }), `${STUDIO_URL}/`);
  assert.equal(legacyHomeRedirectUrl({ pathname: '/', search: '?early-access=1', hash: '' }), `${STUDIO_URL}/`);
  assert.equal(legacyHomeRedirectUrl({ pathname: '/', search: '', hash: '#install' }), null, 'the home page has its own install section');
  assert.equal(legacyHomeRedirectUrl({ pathname: '/', search: '', hash: '' }), null);
  assert.equal(legacyHomeRedirectUrl({ pathname: '/docs', search: '?mode=mcp', hash: '' }), null);

  assert.equal(installRedirectUrl({ search: '', hash: '' }), MCP_GUIDE_PATH);
  assert.equal(installRedirectUrl({ search: '?mode=mcp&prompt=hello', hash: '' }), MCP_GUIDE_PATH);
  assert.equal(installRedirectUrl({ search: '?mode=studio&prompt=Glowing+lighthouse&ref=landing', hash: '' }), `${STUDIO_URL}/?prompt=Glowing+lighthouse&ref=landing`);
  assert.equal(installRedirectUrl({ search: '?prompt=Glowing+lighthouse', hash: '' }), `${STUDIO_URL}/?prompt=Glowing+lighthouse`);
  assert.equal(studioRedirectFromLocation({ search: '', hash: '' }), null);
});

test('the site has no /install page, and its setup links open the MCP guide in the docs', () => {
  const pageExists = (name) => {
    try {
      readFileSync(new URL(`../site/${name}`, import.meta.url));
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(pageExists('install.html'), false, 'setup lives in docs/learn/connect-mcp.md, not a page of its own');
  const homeHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.ok(!homeHtml.includes('href="/install'), 'the home page must not link to the retired /install page');
  assert.ok(homeHtml.includes(`href="${MCP_GUIDE_PATH}"`), 'the home page install band links to the MCP guide');
  const topics = readFileSync(new URL('../src/documentation-topics.js', import.meta.url), 'utf8');
  assert.ok(topics.includes(`'${MCP_GUIDE_PATH.split('#')[1]}'`), 'the MCP guide anchor must be a docs topic');
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  for (const path of ['/install', '/install.html', '/install/', '/pricing', '/pricing.html', '/pricing/']) {
    assert.ok(wrangler.includes(`"${path}"`), `${path} must run the Worker so old links redirect`);
  }
});

test('site/index.html and site/downloads.html share chrome and drop desktop installer / waitlist copy', () => {
  const homeHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  const downloadsHtml = readFileSync(new URL('../site/downloads.html', import.meta.url), 'utf8');

  for (const [label, html] of [
    ['index.html', homeHtml],
  ]) {
    assert.ok(html.includes(THEME_COLOR_META), `${label} should include theme-color meta`);
    assert.ok(html.includes(FONT_PRELOAD_META), `${label} should preload Inter font`);
    assert.ok(html.includes(ANALYTICS_SCRIPT_TAG), `${label} should load /analytics.js`);
    assert.ok(!/early access/i.test(html), `${label} must not mention early access waitlist`);
    assert.ok(!/desktop app/i.test(html), `${label} must not advertise a desktop app`);
    assert.ok(!/no desktop|no download|no waitlist/i.test(html), `${label} must not include defensive negative copy`);
  }

  for (const [label, html] of [['index.html', homeHtml]]) {
    assert.ok(html.includes(`href="${STUDIO_URL}"`), `${label} should open Crucible Studio directly`);
    assert.ok(!html.includes('/install?mode=studio'), `${label} must not route Studio through the /install chooser`);
  }
  assert.ok(downloadsHtml.includes(`url=${MCP_GUIDE_PATH}"`));
  assert.ok(!downloadsHtml.includes('/install'));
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

  for (const [legacyPath, expectedLocation] of [
    ['/downloads', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/downloads.html', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/getting-started', 'https://crucible.codepawl.com/docs#install'],
    ['/getting-started.html', 'https://crucible.codepawl.com/docs#install'],
    ['/modeling', 'https://crucible.codepawl.com/docs#procedural-modeling'],
    ['/modeling.html', 'https://crucible.codepawl.com/docs#procedural-modeling'],
    ['/marketplace', 'https://crucible.codepawl.com/docs#addons-and-limits'],
    ['/marketplace.html', 'https://crucible.codepawl.com/docs#addons-and-limits'],
    ['/marketplace/', 'https://crucible.codepawl.com/docs#addons-and-limits'],
  ]) {
    const legacyRedirect = await handleSiteRequest(new Request(`https://crucible.codepawl.com${legacyPath}`), env);
    assert.equal(legacyRedirect.status, 301, legacyPath);
    assert.equal(legacyRedirect.headers.get('location'), expectedLocation, legacyPath);
  }

  for (const [installPath, expectedLocation] of [
    ['/install', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/install.html?mode=mcp', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/install/', 'https://crucible.codepawl.com/docs#connect-mcp'],
    ['/install?mode=studio&prompt=Glowing+lighthouse&ref=x', `${STUDIO_URL}/?prompt=Glowing+lighthouse&ref=x`],
  ]) {
    const installRedirect = await handleSiteRequest(new Request(`https://crucible.codepawl.com${installPath}`), env);
    assert.equal(installRedirect.status, 302, installPath);
    assert.equal(installRedirect.headers.get('location'), expectedLocation, installPath);
    assert.equal(installRedirect.headers.get('cache-control'), 'no-store', installPath);
  }
  for (const pricingPath of ['/pricing', '/pricing.html', '/pricing/']) {
    const pricingRedirect = await handleSiteRequest(new Request(`https://crucible.codepawl.com${pricingPath}?plan=spark`), env);
    assert.equal(pricingRedirect.status, 301, pricingPath);
    assert.equal(pricingRedirect.headers.get('location'), `${STUDIO_PRICING_URL}?plan=spark`, pricingPath);
  }
  assert.ok(!existsSync(new URL('../site/pricing.html', import.meta.url)), 'Studio plans live on studio.codepawl.com, not a page of the engine site');
  assert.equal(assetCalls, 1);
});
