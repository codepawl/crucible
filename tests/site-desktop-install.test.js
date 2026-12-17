import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  STUDIO_URL,
  USE_CASE_LIMIT,
  initInstallWizard,
  legacyInstallRedirectUrl,
  modeFromLocation,
  promptFromSearch,
  refFromSearch,
  studioLaunchUrl,
} from '../src/site-desktop-install.js';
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
    legacyInstallRedirectUrl({ pathname: '/', search: '?mode=studio&prompt=hello&ref=site', hash: '' }),
    '/install?mode=studio&ref=site&prompt=hello',
  );
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/index.html', search: '', hash: '#mcp' }),
    '/install?mode=mcp',
  );
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/', search: '?mode=desktop', hash: '' }),
    '/install?mode=studio',
  );
  assert.equal(
    legacyInstallRedirectUrl({ pathname: '/install', search: '?mode=mcp', hash: '' }),
    null,
  );
});

test('site/install.html, site/index.html, site/pricing.html, and site/downloads.html share chrome and drop desktop installer / waitlist copy', () => {
  const installHtml = readFileSync(new URL('../site/install.html', import.meta.url), 'utf8');
  const homeHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  const pricingHtml = readFileSync(new URL('../site/pricing.html', import.meta.url), 'utf8');
  const downloadsHtml = readFileSync(new URL('../site/downloads.html', import.meta.url), 'utf8');

  for (const [label, html] of [
    ['install.html', installHtml],
    ['index.html', homeHtml],
    ['pricing.html', pricingHtml],
  ]) {
    assert.ok(html.includes(THEME_COLOR_META), `${label} should include theme-color meta`);
    assert.ok(html.includes(FONT_PRELOAD_META), `${label} should preload Inter font`);
    assert.ok(html.includes(ANALYTICS_SCRIPT_TAG), `${label} should load /analytics.js`);
    assert.ok(!/early access/i.test(html), `${label} must not mention early access waitlist`);
    assert.ok(!/desktop app/i.test(html), `${label} must not advertise a desktop app`);
    assert.ok(!/no desktop|no download|no waitlist/i.test(html), `${label} must not include defensive negative copy`);
  }

  assert.ok(installHtml.includes('data-wizard-stage'));
  assert.ok(installHtml.includes('src="/src/site-install.js"'));
  assert.ok(homeHtml.includes('href="/install?mode=studio"'));
  assert.ok(!homeHtml.includes('https://studio.codepawl.com/'));
  assert.ok(pricingHtml.includes('href="/install?mode=studio"'));
  assert.ok(downloadsHtml.includes('url=/install"'));
  assert.ok(!downloadsHtml.includes('/install#desktop'));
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
        if (part.startsWith('.')) return node.classList.contains(part.slice(1));
        if (part.startsWith('[') && part.endsWith(']')) {
          const inner = part.slice(1, -1);
          const [rawKey, rawValue] = inner.split('=');
          const cleanValue = rawValue?.replace(/^["']|["']$/g, '');
          if (rawKey.startsWith('data-')) {
            const prop = rawKey.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            return cleanValue === undefined ? prop in node.dataset : node.dataset[prop] === cleanValue;
          }
          return cleanValue === undefined ? node.getAttribute(rawKey) !== null : node.getAttribute(rawKey) === cleanValue;
        }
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

test('initInstallWizard renders choose step with Studio link, prompt banner, and hides retired chrome', async () => {
  const restore = installFakeDom();
  const previousNavigator = globalThis.navigator;
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text) => copied.push(text) } },
  });

  const fetcher = async (url) => {
    if (url === './release.json') return { ok: true, json: async () => ({ installCommand: 'npm install @codepawlhq/crucible' }) };
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const { root, stage, progress, signInHeader, promptSlot, announcer } = createWizardRoot();
    const wizard = initInstallWizard(root, {
      fetch: fetcher,
      location: {
        href: 'https://crucible.codepawl.com/install?mode=studio&prompt=Glowing+lighthouse&ref=landing',
        origin: 'https://crucible.codepawl.com',
        search: '?mode=studio&prompt=Glowing+lighthouse&ref=landing',
        hash: '',
      },
    });
    await flushMicrotasks();

    assert.equal(wizard.getStep(), 'choose');
    assert.equal(signInHeader.hidden, true);
    assert.equal(progress.hidden, true);
    assert.equal(promptSlot.hidden, false);

    const studioLink = stage.querySelector('[data-choose="studio"]');
    assert.equal(studioLink.href, `${STUDIO_URL}/?prompt=Glowing+lighthouse&ref=landing`);

    promptSlot.querySelector('[data-copy-prompt]').dispatch('click');
    await flushMicrotasks();
    assert.deepEqual(copied, ['Glowing lighthouse']);
    assert.equal(announcer.textContent, 'Copied prompt to clipboard.');
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
    restore();
  }
});

test('initInstallWizard opens MCP & npm setup, switches package managers, copies commands, and goes back', async () => {
  const restore = installFakeDom();
  const previousNavigator = globalThis.navigator;
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text) => copied.push(text) } },
  });

  const fetcher = async (url) => {
    if (url === './release.json') return { ok: true, json: async () => ({ installCommand: 'npm install @codepawlhq/crucible@0.2.0' }) };
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const { root, stage, announcer } = createWizardRoot();
    const wizard = initInstallWizard(root, {
      fetch: fetcher,
      location: { href: 'https://crucible.codepawl.com/install?mode=mcp', origin: 'https://crucible.codepawl.com', search: '?mode=mcp', hash: '' },
    });
    await flushMicrotasks();

    assert.equal(wizard.getStep(), 'mcp');
    assert.equal(stage.querySelector('code').textContent, 'npm install @codepawlhq/crucible@0.2.0');

    stage.querySelector('[data-package-manager="bun"]').dispatch('click');
    assert.equal(stage.querySelector('code').textContent, 'bun add @codepawlhq/crucible@0.2.0');
    assert.equal(stage.querySelector('[data-package-manager="bun"]').getAttribute('aria-pressed'), 'true');
    assert.equal(stage.querySelector('[data-package-manager="npm"]').getAttribute('aria-pressed'), 'false');

    const copyButtons = stage.querySelectorAll('.wizard-copy');
    assert.equal(copyButtons.length, 3);
    copyButtons[0].dispatch('click');
    await flushMicrotasks();
    assert.equal(copied[0], 'bun add @codepawlhq/crucible@0.2.0');
    assert.equal(announcer.textContent, 'Copied to clipboard.');

    stage.querySelector('.wizard-back').dispatch('click');
    assert.equal(wizard.getStep(), 'choose');

    stage.querySelector('[data-choose="mcp"]').dispatch('click');
    assert.equal(wizard.getStep(), 'mcp');
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
    restore();
  }
});
