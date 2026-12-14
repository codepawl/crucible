import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  desktopDownloadHref,
  desktopDownloadLabel,
  desktopSignInUrl,
  detectDesktopPlatform,
  formatBytesMb,
  initInstallSwitcher,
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

test('public/_headers CSP allows accounts.codepawl.com and Turnstile for the Desktop app early-access gate', () => {
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const csp = headers.match(/Content-Security-Policy:\s*(.+)/)?.[1] ?? '';
  const directives = new Map(
    csp.split(';').map((part) => {
      const tokens = part.trim().split(/\s+/);
      return [tokens[0], new Set(tokens.slice(1))];
    }),
  );
  assert.ok(directives.get('connect-src')?.has('https://accounts.codepawl.com'));
  assert.ok(directives.get('connect-src')?.has('https://challenges.cloudflare.com'));
  assert.ok(directives.get('script-src')?.has('https://challenges.cloudflare.com'));
  assert.ok(directives.get('frame-src')?.has('https://challenges.cloudflare.com'));
});

test('public/desktop-release.json parses cleanly and lists all five installers without an R2 URL', () => {
  const parsed = parseDesktopRelease(manifest);
  assert.ok(parsed);
  assert.equal(parsed.version, '0.2.0');
  assert.equal(parsed.downloads.length, 5);
  for (const entry of manifest.downloads) {
    assert.equal('url' in entry, false);
    assert.equal(typeof entry.file, 'string');
  }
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
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    assert.notEqual(new URL(href, 'https://crucible.codepawl.com').hostname, 'studio.codepawl.com');
  }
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

function createFakeElement(tag) {
  const attributes = new Map();
  const listeners = new Map();
  const element = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    dataset: {},
    children: [],
    parentNode: null,
    tabIndex: 0,
    open: false,
    disabled: false,
    hidden: false,
    focused: false,
    get firstChild() {
      return this.children[0] ?? null;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (typeof node === 'string') {
          this.textContent += node;
        } else {
          node.parentNode = this;
          this.children.push(node);
        }
      }
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index !== -1) this.children.splice(index, 1);
      return child;
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
      if (name === 'hidden') this.hidden = true;
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
    },
    toggleAttribute(name, force) {
      const on = force === undefined ? !attributes.has(name) : Boolean(force);
      if (on) attributes.set(name, '');
      else attributes.delete(name);
      return on;
    },
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    dispatch(type, event = {}) {
      const payload = { preventDefault() {}, ...event };
      for (const handler of listeners.get(type) ?? []) handler(payload);
    },
    focus() {
      this.focused = true;
      globalThis.document.activeElement = this;
    },
    findAll(predicate) {
      const matches = [];
      const walk = (node) => {
        if (predicate(node)) matches.push(node);
        for (const child of node.children ?? []) walk(child);
      };
      walk(this);
      return matches;
    },
  };
  return element;
}

function createFakeRoot() {
  const tablist = createFakeElement('div');
  const desktopTab = createFakeElement('button');
  desktopTab.dataset.installTab = 'desktop';
  const mcpTab = createFakeElement('button');
  mcpTab.dataset.installTab = 'mcp';
  const desktopPanel = createFakeElement('div');
  desktopPanel.dataset.installPanel = 'desktop';
  const mcpPanel = createFakeElement('div');
  mcpPanel.dataset.installPanel = 'mcp';
  const gate = createFakeElement('div');
  const heroTrigger = createFakeElement('a');
  heroTrigger.dataset.selectInstall = 'mcp';
  return {
    tablist,
    desktopTab,
    mcpTab,
    desktopPanel,
    mcpPanel,
    gate,
    heroTrigger,
    querySelector(selector) {
      if (selector === '[data-install-tablist]') return tablist;
      if (selector === '[data-desktop-gate]') return gate;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-install-tab]') return [desktopTab, mcpTab];
      if (selector === '[data-install-panel]') return [desktopPanel, mcpPanel];
      if (selector === '[data-select-install]') return [heroTrigger];
      return [];
    },
  };
}

function installFakeDomGlobals() {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousFormData = globalThis.FormData;
  globalThis.document = {
    activeElement: null,
    head: createFakeElement('head'),
    createElement: createFakeElement,
    createElementNS: (_namespace, tag) => createFakeElement(tag),
  };
  globalThis.window = {};
  globalThis.FormData = class FakeFormData {
    constructor(form) {
      this.values = new Map();
      for (const field of form.findAll((node) => node.name)) {
        this.values.set(field.name, field.value ?? '');
      }
    }
    get(name) {
      return this.values.get(name) ?? '';
    }
  };
  return () => {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
    globalThis.FormData = previousFormData;
  };
}

test('initInstallSwitcher handles tabs, keyboard navigation, beforematch, and all early-access states', async () => {
  const restore = installFakeDomGlobals();
  try {
    const location = new URL('https://crucible.codepawl.com/?ref=launch');
    const navigatorStub = { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' };

    // 1. Approved state + tab/keyboard/beforematch switching
    const approvedRoot = createFakeRoot();
    const switcher = initInstallSwitcher(approvedRoot, {
      location,
      navigator: navigatorStub,
      fetch: async (url) => {
        if (String(url).includes('desktop-release.json')) return { ok: true, json: async () => manifest };
        if (String(url).includes('/api/session')) return { ok: true, json: async () => ({ signedIn: true, user: { email: 'a@b.c', earlyAccess: 'approved' } }) };
        return { ok: true, json: async () => ({ turnstileSiteKey: null }) };
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(approvedRoot.gate.dataset.status, 'approved');
    assert.equal(switcher.getMode(), 'desktop');
    approvedRoot.desktopTab.focus();
    approvedRoot.tablist.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(switcher.getMode(), 'mcp');
    approvedRoot.tablist.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(switcher.getMode(), 'desktop');
    approvedRoot.tablist.dispatch('keydown', { key: 'End' });
    assert.equal(switcher.getMode(), 'mcp');
    approvedRoot.tablist.dispatch('keydown', { key: 'Home' });
    assert.equal(switcher.getMode(), 'desktop');
    approvedRoot.heroTrigger.dispatch('click');
    assert.equal(switcher.getMode(), 'mcp');
    approvedRoot.desktopPanel.dispatch('beforematch');
    assert.equal(switcher.getMode(), 'desktop');
    const picker = approvedRoot.gate.findAll((node) => node.className === 'desktop-picker')[0];
    picker.open = true;
    picker.dispatch('keydown', { key: 'Escape' });
    assert.equal(picker.open, false);

    // 2. Pending & rejected states
    for (const status of ['pending', 'rejected']) {
      const stateRoot = createFakeRoot();
      initInstallSwitcher(stateRoot, {
        location,
        navigator: navigatorStub,
        fetch: async (url) => {
          if (String(url).includes('/api/session')) return { ok: true, json: async () => ({ signedIn: true, user: { earlyAccess: status } }) };
          return { ok: false };
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(stateRoot.gate.dataset.status, status);
    }

    // 3. Request form error handling and successful submission
    const formRoot = createFakeRoot();
    const responses = [
      { ok: false, status: 400, json: async () => ({ field: 'email' }) },
      { ok: false, status: 429 },
      { ok: false, status: 500 },
      { ok: true, status: 202 },
    ];
    initInstallSwitcher(formRoot, {
      location,
      navigator: navigatorStub,
      fetch: async (url, init) => {
        if (init?.method === 'POST') return responses.shift();
        if (String(url).includes('/api/session')) return { ok: true, json: async () => ({ signedIn: false }) };
        return { ok: false };
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(formRoot.gate.dataset.status, 'none');
    const form = formRoot.gate.findAll((node) => node.tagName === 'FORM')[0];
    for (let attempt = 0; attempt < 3; attempt++) {
      form.dispatch('submit');
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(formRoot.gate.dataset.status, 'none');
    }
    form.dispatch('submit');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(formRoot.gate.dataset.status, 'pending');
  } finally {
    restore();
  }
});
