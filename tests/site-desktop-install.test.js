import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  desktopDownloadHref,
  desktopDownloadLabel,
  desktopSignInUrl,
  detectDesktopPlatform,
  formatBytesMb,
  initInstallWizard,
  isTrustedCodePawlOrigin,
  landingReturnUrl,
  legacyInstallRedirectUrl,
  modeFromLocation,
  parseDesktopRelease,
  parseEarlyAccessStatus,
  promptFromSearch,
  recommendedDesktopDownload,
  refFromSearch,
  statusHintFromSearch,
} from '../src/site-desktop-install.js';
import { GRANT_GATE_ORIGIN, handleSiteRequest } from '../scripts/site-worker.mjs';
import { ANALYTICS_SCRIPT_TAG, FONT_PRELOAD_META, THEME_COLOR_META } from '../scripts/site-chrome.mjs';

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
  assert.ok(directives.get('connect-src')?.has('https://codepawl.com'));
  assert.ok(directives.get('script-src')?.has('https://challenges.cloudflare.com'));
  assert.ok(directives.get('script-src')?.has('https://codepawl.com'));
  assert.ok(directives.get('frame-src')?.has('https://challenges.cloudflare.com'));

  const analyticsScript = readFileSync(new URL('../public/analytics.js', import.meta.url), 'utf8');
  assert.ok(analyticsScript.includes('https://codepawl.com/pulse/boot.js'));
  assert.ok(!analyticsScript.includes('phc_'));
});

test('desktopDownloadHref builds direct /get/ links when earlyAccessOpen is true', () => {
  const sample = manifest.downloads[0];
  const direct = desktopDownloadHref(
    { ...sample, version: manifest.version },
    'https://crucible.codepawl.com/install?mode=desktop&ref=producthunt',
    'producthunt',
    undefined,
    true,
  );
  assert.equal(direct, `https://studio.codepawl.com/get/${manifest.version}/${sample.file}?ref=producthunt`);
});

test('public/desktop-release.json parses cleanly and lists all five installers without an R2 URL', () => {
  const parsed = parseDesktopRelease(manifest);
  assert.ok(parsed);
  assert.equal(parsed.version, '0.2.1');
  assert.equal(parsed.downloads.length, 5);
  for (const entry of manifest.downloads) {
    assert.equal('url' in entry, false);
    assert.equal(typeof entry.file, 'string');
  }
});

test('modeFromLocation and legacyInstallRedirectUrl route /#install links cleanly to /install', () => {
  assert.equal(modeFromLocation('', ''), undefined);
  assert.equal(modeFromLocation('?mode=mcp', ''), 'mcp');
  assert.equal(modeFromLocation('', '#mcp'), 'mcp');
  assert.equal(modeFromLocation('?mode=desktop', '#mcp'), 'desktop');
  assert.equal(modeFromLocation('?early-access=pending', ''), 'desktop');

  assert.equal(legacyInstallRedirectUrl({ pathname: '/', search: '', hash: '' }), null);
  assert.equal(legacyInstallRedirectUrl({ pathname: '/docs.html', search: '', hash: '#install' }), null);
  assert.equal(legacyInstallRedirectUrl({ pathname: '/', search: '', hash: '#install' }), '/install');
  assert.equal(legacyInstallRedirectUrl({ pathname: '/', search: '', hash: '#mcp' }), '/install?mode=mcp');
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/', search: '?early-access=pending&ref=X-Launch', hash: '#install' }),
    '/install?early-access=pending&ref=x-launch',
  );
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/', search: '?mode=desktop&ref=trailer', hash: '#install' }),
    '/install?mode=desktop&ref=trailer',
  );
});

test('platform detection and recommended download match desktop OSes and ignore phones', () => {
  const parsed = parseDesktopRelease(manifest);
  assert.equal(detectDesktopPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' }), 'macos');
  assert.equal(detectDesktopPlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }), 'windows');
  assert.equal(detectDesktopPlatform({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'linux');
  assert.equal(detectDesktopPlatform({ platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }), undefined);

  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'MacIntel' })?.file, 'crucible-studio-0.2.1-mac-arm64.dmg');
  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'Win32' })?.file, 'crucible-studio-0.2.1-win-x64.exe');
  assert.equal(recommendedDesktopDownload(parsed.downloads, { platform: 'Linux x86_64' })?.file, 'crucible-studio-0.2.1-linux-x86_64.AppImage');
  assert.equal(desktopDownloadLabel(parsed.downloads[0]), 'Windows, x64');
  assert.equal(formatBytesMb(parsed.downloads[0].bytes), '217 MB');
});

test('early access status, ref and return_to URLs point back to crucible.codepawl.com/install', () => {
  assert.equal(parseEarlyAccessStatus('approved'), 'approved');
  assert.equal(parseEarlyAccessStatus('bogus'), undefined);
  assert.equal(statusHintFromSearch('?early-access=pending'), 'pending');
  assert.equal(refFromSearch('?ref=Trailer-2026'), 'trailer-2026');
  assert.equal(refFromSearch('?ref=bad ref!'), undefined);

  const parsed = parseDesktopRelease(manifest);
  assert.equal(
    landingReturnUrl('https://crucible.codepawl.com/install?early-access=none', 'trailer'),
    'https://crucible.codepawl.com/install?mode=desktop&ref=trailer',
  );
  const href = desktopDownloadHref(parsed.downloads[0], 'https://crucible.codepawl.com/install', 'trailer');
  const url = new URL(href);
  assert.equal(url.origin, 'https://accounts.codepawl.com');
  assert.equal(url.pathname, '/download/crucible-studio/0.2.1/crucible-studio-0.2.1-win-x64.exe');
  assert.equal(url.searchParams.get('return_to'), 'https://crucible.codepawl.com/install?mode=desktop&ref=trailer');
  assert.equal(url.searchParams.get('ref'), 'trailer');

  const signIn = new URL(desktopSignInUrl('https://crucible.codepawl.com/install', 'trailer'));
  assert.equal(signIn.pathname, '/sign-in');
  assert.equal(signIn.searchParams.get('return_to'), 'https://crucible.codepawl.com/install?mode=desktop&ref=trailer');

  assert.equal(isTrustedCodePawlOrigin('https://crucible.codepawl.com'), true);
  assert.equal(isTrustedCodePawlOrigin('https://codepawl.com'), true);
  assert.equal(isTrustedCodePawlOrigin('http://127.0.0.1:4179'), false);
  assert.equal(isTrustedCodePawlOrigin('https://evilcodepawl.com'), false);
});

test('site/install.html shares the site top bar and footer and site/index.html links to /install', () => {
  const installHtml = readFileSync(new URL('../site/install.html', import.meta.url), 'utf8');
  assert.ok(installHtml.includes('<header class="nav">'), 'install page carries the shared top site navbar');
  assert.ok(installHtml.includes('<footer class="footer">'), 'install page carries the shared site footer');
  assert.ok(installHtml.includes(THEME_COLOR_META), 'install page carries THEME_COLOR_META');
  assert.ok(installHtml.includes(FONT_PRELOAD_META), 'install page carries font preloads');
  assert.ok(installHtml.includes(ANALYTICS_SCRIPT_TAG), 'install page carries analytics tag');
  assert.ok(installHtml.includes('data-wizard-stage'), 'install page mounts the interactive wizard stage');
  assert.ok(installHtml.includes('/src/site-install.js'), 'install page loads site-install.js');

  const homeHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.ok(homeHtml.includes('href="/install?mode=desktop"'), 'home page links Desktop app directly to /install');
  assert.ok(homeHtml.includes('href="/install?mode=mcp"'), 'home page links MCP & npm directly to /install');
  assert.ok(!homeHtml.includes('hidden="until-found"'), 'home page has no overlapping until-found install panel');
  for (const [, href] of homeHtml.matchAll(/href="([^"]+)"/g)) {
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

  for (const [legacyPath, expectedLocation] of [
    ['/downloads', 'https://crucible.codepawl.com/install#desktop'],
    ['/downloads.html', 'https://crucible.codepawl.com/install#desktop'],
    ['/getting-started', 'https://crucible.codepawl.com/docs#install'],
    ['/getting-started.html', 'https://crucible.codepawl.com/docs#install'],
    ['/modeling', 'https://crucible.codepawl.com/docs#procedural-modeling'],
    ['/modeling.html', 'https://crucible.codepawl.com/docs#procedural-modeling'],
  ]) {
    const legacyRedirect = await handleSiteRequest(new Request(`https://crucible.codepawl.com${legacyPath}`), env);
    assert.equal(legacyRedirect.status, 301, legacyPath);
    assert.equal(legacyRedirect.headers.get('location'), expectedLocation, legacyPath);
  }
  assert.equal(assetCalls, 1);
});

function createFakeElement(tag) {
  const attributes = new Map();
  const listeners = new Map();
  const classes = new Set();
  const element = {
    tagName: tag.toUpperCase(),
    id: '',
    name: '',
    type: '',
    value: '',
    href: '',
    textContent: '',
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    tabIndex: 0,
    open: false,
    disabled: false,
    hidden: false,
    focused: false,
    noValidate: false,
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      contains: (name) => classes.has(name),
    },
    get className() {
      return [...classes].join(' ');
    },
    set className(value) {
      classes.clear();
      for (const token of String(value).split(/\s+/).filter(Boolean)) classes.add(token);
    },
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
      if (name === 'class') this.className = value;
      if (name === 'id') this.id = String(value);
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
    },
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    dispatchEvent(event) {
      const payload = { preventDefault() {}, ...event };
      for (const handler of listeners.get(event.type) ?? []) handler(payload);
    },
    dispatch(type, event = {}) {
      this.dispatchEvent({ type, ...event });
    },
    focus() {
      this.focused = true;
      globalThis.document.activeElement = this;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const selectors = selector.split(',').map((part) => part.trim());
      const matches = [];
      const matchesOne = (node, part) => {
        if (part.startsWith('[') && part.endsWith(']')) {
          const inner = part.slice(1, -1);
          const [rawKey, rawValue] = inner.split('=');
          const cleanValue = rawValue?.replace(/^["']|["']$/g, '');
          if (rawKey.startsWith('data-')) {
            const prop = rawKey.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            return cleanValue === undefined ? prop in node.dataset : node.dataset[prop] === cleanValue;
          }
          return cleanValue === undefined ? attributes.has(rawKey) : node.getAttribute(rawKey) === cleanValue;
        }
        if (part === 'input[type="email"]') return node.tagName === 'INPUT' && node.type === 'email';
        return node.tagName === part.toUpperCase();
      };
      const visit = (node) => {
        for (const child of node.children) {
          if (selectors.some((part) => matchesOne(child, part))) matches.push(child);
          visit(child);
        }
      };
      visit(this);
      return matches;
    },
  };
  return element;
}

function createWizardRoot() {
  const root = createFakeElement('main');
  const stage = createFakeElement('div');
  stage.dataset.wizardStage = '';
  const progress = createFakeElement('div');
  progress.dataset.wizardProgress = '';
  const progressFill = createFakeElement('span');
  progressFill.dataset.wizardProgressFill = '';
  progress.append(progressFill);
  const signInHeader = createFakeElement('a');
  signInHeader.dataset.wizardSignin = '';
  const announcer = createFakeElement('div');
  announcer.dataset.wizardAnnouncer = '';
  const promptSlot = createFakeElement('aside');
  promptSlot.dataset.wizardPrompt = '';
  promptSlot.hidden = true;
  root.append(signInHeader, promptSlot, progress, stage, announcer);
  return { root, stage, progress, progressFill, signInHeader, announcer, promptSlot };
}

function installFakeDom() {
  const previousDocument = globalThis.document;
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => createFakeElement(tag),
    createElementNS: (_, tag) => createFakeElement(tag),
  };
  return () => {
    globalThis.document = previousDocument;
  };
}

async function flushMicrotasks() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('initInstallWizard steps through choose -> os -> useCase -> email and submits early access', async () => {
  const restore = installFakeDom();
  const posted = [];
  const fetcher = async (url, init) => {
    if (url === './desktop-release.json') return { ok: true, json: async () => manifest };
    if (url === './release.json') return { ok: true, json: async () => ({ installCommand: 'npm install @codepawlhq/crucible' }) };
    if (url.endsWith('/api/session')) return { ok: true, json: async () => ({ signedIn: false }) };
    if (url.endsWith('/api/early-access/config')) return { ok: true, json: async () => ({ turnstileSiteKey: null }) };
    if (url.endsWith('/api/early-access')) {
      posted.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const { root, stage } = createWizardRoot();
    const wizard = initInstallWizard(root, {
      fetch: fetcher,
      navigator: { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
      location: { href: 'https://crucible.codepawl.com/install?ref=x-launch', origin: 'https://crucible.codepawl.com', search: '?ref=x-launch', hash: '' },
    });
    await flushMicrotasks();

    assert.equal(wizard.getStep(), 'choose');
    stage.querySelector('[data-choose="desktop"]').dispatch('click');
    assert.equal(wizard.getStep(), 'os');

    stage.querySelector('[data-next="useCase"]').dispatch('click');
    assert.equal(wizard.getStep(), 'useCase');

    // Empty submit stays on useCase and marks aria-invalid
    stage.querySelector('form').dispatch('submit');
    assert.equal(wizard.getStep(), 'useCase');
    const textarea = stage.querySelector('textarea');
    assert.equal(textarea.getAttribute('aria-invalid'), 'true');

    textarea.value = 'Architectural lighting previews';
    stage.querySelector('form').dispatch('submit');
    assert.equal(wizard.getStep(), 'email');

    // Invalid email stays on email step
    const emailInput = stage.querySelector('input[type="email"]');
    emailInput.value = 'not-an-email';
    stage.querySelector('form').dispatch('submit');
    assert.equal(wizard.getStep(), 'email');
    assert.equal(emailInput.getAttribute('aria-invalid'), 'true');

    // Valid email posts to accounts and advances to pending
    emailInput.value = 'builder@example.com';
    stage.querySelector('form').dispatch('submit');
    await flushMicrotasks();

    assert.equal(wizard.getStep(), 'pending');
    assert.deepEqual(posted, [
      {
        email: 'builder@example.com',
        useCase: 'Architectural lighting previews',
        platform: 'windows',
        ref: 'x-launch',
      },
    ]);
  } finally {
    restore();
  }
});

test('initInstallWizard routes approved accounts straight to downloads and supports MCP mode', async () => {
  const restore = installFakeDom();
  const fetcher = async (url) => {
    if (url === './desktop-release.json') return { ok: true, json: async () => manifest };
    if (url === './release.json') return { ok: true, json: async () => ({ installCommand: 'npm install @codepawlhq/crucible' }) };
    if (url.endsWith('/api/session')) {
      return { ok: true, json: async () => ({ signedIn: true, user: { email: 'a***@example.com', earlyAccess: 'approved' } }) };
    }
    if (url.endsWith('/api/early-access/config')) return { ok: true, json: async () => ({ turnstileSiteKey: null }) };
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const { root, stage, signInHeader } = createWizardRoot();
    const wizard = initInstallWizard(root, {
      fetch: fetcher,
      navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' },
      location: { href: 'https://crucible.codepawl.com/install', origin: 'https://crucible.codepawl.com', search: '', hash: '' },
    });
    await flushMicrotasks();

    assert.equal(wizard.getStep(), 'downloads');
    assert.equal(signInHeader.hidden, true);
    const links = stage.querySelectorAll('a').map((anchor) => anchor.href);
    assert.ok(links.some((href) => href.includes('/download/crucible-studio/0.2.1/crucible-studio-0.2.1-mac-arm64.dmg')));

    const allDivs = stage.querySelectorAll('div');
    const controls = allDivs.find((node) => node.classList.contains('desktop-download-controls'));
    const pickerToggle = stage.querySelector('[data-picker-toggle="downloads"]');
    const pickerPanel = allDivs.find((node) => node.id === 'desktop-picker-panel');
    assert.ok(controls && pickerToggle && pickerPanel);
    assert.equal(controls.querySelectorAll('div').some((node) => node.id === 'desktop-picker-panel'), false);
    assert.equal(pickerToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(pickerPanel.hidden, true);
    assert.equal(controls.querySelector('a').textContent, 'Download for macOS');
    assert.equal(controls.querySelector('a').querySelector('svg'), null);
    assert.ok(pickerToggle.querySelector('svg'));
    assert.equal(pickerPanel.querySelectorAll('a').every((item) => item.querySelectorAll('svg').length === 2), true);

    pickerToggle.dispatch('click');
    assert.equal(pickerToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(pickerPanel.hidden, false);

    pickerPanel.dispatch('keydown', { key: 'Escape' });
    assert.equal(pickerToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(pickerPanel.hidden, true);

    wizard.goTo('mcp', 'forward');
    assert.equal(wizard.getStep(), 'mcp');
    const pnpmButton = stage.querySelector('[data-package-manager="pnpm"]');
    pnpmButton.dispatch('click');
    assert.equal(pnpmButton.getAttribute('aria-pressed'), 'true');
    assert.ok(stage.querySelector('code').textContent.startsWith('pnpm add'));
  } finally {
    restore();
  }
});

test('install wizard renders the ?prompt= handoff banner and copies the queued 3D prompt', async () => {
  assert.equal(promptFromSearch(''), undefined);
  assert.equal(promptFromSearch('?prompt=%20%20'), undefined);
  assert.equal(
    promptFromSearch('?mode=desktop&prompt=Build%20a%20sunlit%20%20forest%20cabin'),
    'Build a sunlit forest cabin',
  );
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/', search: '?mode=desktop&prompt=Exploded%20microscope', hash: '' }),
    '/install?mode=desktop&prompt=Exploded+microscope',
  );

  const restore = installFakeDom();
  const copied = [];
  const previousNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
  });

  try {
    const { root, promptSlot, announcer } = createWizardRoot();
    const fetcher = async (url) => {
      if (url === './desktop-release.json') return { ok: true, json: async () => manifest };
      if (url === './release.json') return { ok: true, json: async () => ({ installCommand: 'npm install @codepawlhq/crucible' }) };
      if (url.endsWith('/api/session')) return { ok: true, json: async () => ({ signedIn: false }) };
      if (url.endsWith('/api/early-access/config')) return { ok: true, json: async () => ({ turnstileSiteKey: null }) };
      throw new Error(`Unexpected fetch: ${url}`);
    };
    initInstallWizard(root, {
      fetch: fetcher,
      navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' },
      location: {
        href: 'https://crucible.codepawl.com/install?mode=mcp&prompt=Build%20a%20sunlit%20forest%20cabin',
        origin: 'https://crucible.codepawl.com',
        search: '?mode=mcp&prompt=Build%20a%20sunlit%20forest%20cabin',
        hash: '',
      },
    });
    await flushMicrotasks();

    assert.equal(promptSlot.hidden, false);
    const promptCopyButton = promptSlot.querySelector('[data-copy-prompt]');
    assert.ok(promptCopyButton, 'queued prompt banner mounts a Copy prompt button');
    promptCopyButton.dispatch('click');
    await flushMicrotasks();

    assert.deepEqual(copied, ['Build a sunlit forest cabin']);
    assert.equal(promptCopyButton.classList.contains('copied'), true);
    assert.equal(announcer.textContent, 'Copied prompt to clipboard.');
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
    restore();
  }
});
