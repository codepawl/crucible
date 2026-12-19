import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MCP_GUIDE_PATH, STUDIO_URL } from '../src/studio-links.js';
import { ACCOUNT_SIGN_IN, ACCOUNT_WIDGET, applyChrome, CHROME_PAGES, FOOTERLESS_PAGES, renderFooter, renderHeader, THEME_COLOR_META } from '../scripts/site-chrome.mjs';

function readPage(pageName) {
  return readFileSync(new URL(`../site/${pageName}.html`, import.meta.url), 'utf8');
}

function region(source, part) {
  const match = source.match(new RegExp(`<!-- site-chrome:${part} -->\\n([\\s\\S]*?)\\n<!-- /site-chrome:${part} -->`));
  assert.ok(match, `the ${part} markers are missing`);
  return match[1];
}

test('every site page carries the shared top bar and footer, written by scripts/site-chrome.mjs', () => {
  for (const pageName of CHROME_PAGES) {
    const source = readPage(pageName);
    assert.equal(applyChrome(source, pageName), source, `site/${pageName}.html differs from the shared chrome: run node scripts/site-chrome.mjs`);
    if (FOOTERLESS_PAGES.has(pageName)) continue;
    assert.equal(region(source, 'footer'), renderFooter(), `${pageName} footer`);
  }
});

test('the top bar has the same links in the same order on every page', () => {
  const linkLists = CHROME_PAGES.map((pageName) => [...region(readPage(pageName), 'header').matchAll(/href="([^"]+)"/g)].map((match) => match[1]));
  for (const links of linkLists) assert.deepEqual(links, linkLists[0]);
  const header = renderHeader('index');
  assert.ok(header.includes(`<a class="button" href="${STUDIO_URL}">Open Studio</a>`), 'the top bar button should open Crucible Studio directly');
  assert.equal(linkLists[0].at(-2), ACCOUNT_SIGN_IN, 'the CodePawl account button sits just before Open Studio, as on codepawl.com');
  assert.equal(linkLists[0].at(-1), STUDIO_URL, 'Open Studio should be the last top bar link');
  assert.ok(header.includes('<div class="site-account" data-codepawl-account>'), 'the top bar carries the account slot');
  assert.ok(header.includes(`<script type="module" src="${ACCOUNT_WIDGET}"></script>`), 'the top bar loads the account widget');
  assert.ok(!linkLists[0].some((href) => href.startsWith('/install')), 'the top bar must not link to the retired /install page');
});

test('the footer lists every public page, since the phone top bar keeps only Docs, GitHub and Open Studio', () => {
  const footer = renderFooter();
  for (const href of ['/docs', '/recipes', '/showcase', '/changelog']) {
    assert.ok(footer.includes(`<a href="${href}">`), `${href} is missing from the footer`);
  }
  assert.ok(footer.includes(`<a href="${MCP_GUIDE_PATH}">MCP setup</a>`), 'the MCP setup guide is missing from the footer');
  assert.ok(!footer.includes('href="/marketplace"'), 'the marketplace is unlisted until it has listings');
  assert.ok(!footer.includes('>Install</a>'), 'the footer must not keep the retired Install link');
  assert.ok(!footer.includes('/pricing'), 'Studio plans live on the Studio site, so the engine footer has no Pricing link');
  assert.ok(footer.includes('<a href="https://codepawl.com/licensing">Licensing</a>'), 'CodePawl licensing link is missing from the footer');
});

test('full-screen viewer pages carry the top bar and no footer', () => {
  assert.deepEqual([...FOOTERLESS_PAGES].sort(), ['assets', 'film', 'motion', 'nature', 'object', 'view2d']);
  for (const pageName of FOOTERLESS_PAGES) assert.ok(!readPage(pageName).includes('site-chrome:footer'), `${pageName} must not carry a footer`);
  const pageWithFooter = ['<!-- site-chrome:header -->', '<!-- /site-chrome:header -->', '<!-- site-chrome:footer -->', '<!-- /site-chrome:footer -->'].join('\n');
  assert.throws(() => applyChrome(pageWithFooter, 'film'), /carries no footer/);
});

test('every viewer page loads the shared chrome and viewer styles, wears the viewer class and keeps no top bar of its own', () => {
  const viewerScripts = { film: 'film-player', motion: 'motion-player', nature: 'nature-viewer', object: 'main', view2d: 'view2d', assets: 'asset-viewer' };
  const oldHeaders = ['class="navigation"', 'class="film-header', 'class="world-header"', 'class="motion-header', 'class="studio-nav"', 'class="site-footer"'];
  for (const [pageName, scriptName] of Object.entries(viewerScripts)) {
    const html = readPage(pageName);
    assert.match(html, /<body class="themed viewer/, `${pageName} body needs the themed and viewer classes`);
    for (const oldHeader of oldHeaders) assert.ok(!html.includes(oldHeader), `${pageName} still carries ${oldHeader}`);
    const script = readFileSync(new URL(`../src/${scriptName}.js`, import.meta.url), 'utf8');
    assert.ok(script.includes("import './site-chrome.js';"), `src/${scriptName}.js must load the shared chrome`);
  }
  for (const stylesheet of ['film-style', 'motion-style', 'nature-style', 'style', 'view2d']) {
    const css = readFileSync(new URL(`../src/${stylesheet}.css`, import.meta.url), 'utf8');
    assert.ok(css.startsWith("@import './viewer-chrome.css';"), `${stylesheet}.css must start with the shared viewer styles`);
  }
});

test('no page head still carries the unused color script', () => {
  for (const pageName of CHROME_PAGES) assert.ok(!readPage(pageName).includes('crucible-color'), pageName);
});

test('each page marks its own place in the top bar with aria-current', () => {
  const expected = { index: null, film: null, motion: null, modeling: null, nature: null, object: null, view2d: null, assets: null, docs: '/docs', changelog: '/changelog', recipes: null, 'recipe-dolly-zoom': null, marketplace: null, showcase: '/showcase' };
  for (const [pageName, href] of Object.entries(expected)) {
    const marked = [...renderHeader(pageName).matchAll(/<a[^>]*href="([^"]+)" aria-current="page"/g)].map((match) => match[1]);
    // The bar link and its copy in the phone menu.
    assert.deepEqual(marked, href ? [href, href] : [], pageName);
  }
});

test('the phone menu holds every page link the top bar hides on a narrow screen', () => {
  const header = renderHeader('index');
  const menu = header.match(/<details class="nav-menu" data-nav-menu>[\s\S]*?<\/details>/)?.[0];
  assert.ok(menu, 'the top bar needs the phone menu, or Showcase, Changelog and GitHub are out of reach below 820 px');
  const links = [...menu.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => match[2]);
  assert.deepEqual(links, ['Docs', 'Showcase', 'Changelog', 'GitHub']);
  assert.match(menu, /<span class="nav-menu-label">Menu<\/span>/, 'the menu button needs a text name for screen readers');
});

const SITE_NAV_ENTRIES = [
  { href: '/docs', label: 'Docs' },
  { href: '/showcase', label: 'Showcase' },
  { href: '/changelog', label: 'Changelog' },
];

// The phone menu repeats the bar links; its own test checks them, so the bar's entries are read without it.
const PHONE_MENU = /<details class="nav-menu"[\s\S]*?<\/details>/;

function navEntries(source) {
  const navMatch = source.match(/<nav class="nav-links" aria-label="Site">([\s\S]*?)<\/nav>/);
  assert.ok(navMatch, 'the Site nav is missing');
  const anchors = [...navMatch[1].replace(PHONE_MENU, '').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  return anchors.map((anchor) => ({ href: anchor[1], label: textOutsideTags(anchor[2]) }));
}

// The label is compared with a fixed word and never written back into a page, so this only drops the icon markup around it.
function textOutsideTags(markup) {
  const pieces = markup.split(/<[^>]*>/);
  return pieces.join('').trim();
}

test('every site page shows Docs, Showcase and Changelog in that order, and Studio only as the Open Studio button', () => {
  for (const pageName of CHROME_PAGES) {
    const entries = navEntries(readPage(pageName));
    const publicEntries = entries.filter((entry) => entry.href.startsWith('/'));
    assert.deepEqual(publicEntries, SITE_NAV_ENTRIES, `site/${pageName}.html nav entries or their order differ from the shared nav`);
    for (const entry of entries) {
      assert.ok(!/^\/?studio\.html/i.test(entry.href), `site/${pageName}.html links a local studio.html`);
    }
    const studioEntries = entries.filter((entry) => new URL(entry.href, 'https://crucible.codepawl.com').hostname === 'studio.codepawl.com');
    assert.deepEqual(studioEntries, [{ href: STUDIO_URL, label: 'Open Studio' }], `site/${pageName}.html should link Studio once, from the Open Studio button`);
  }
  const footer = renderFooter();
  for (const [, href] of footer.matchAll(/href="([^"]+)"/g)) {
    assert.notEqual(new URL(href, 'https://crucible.codepawl.com').hostname, 'studio.codepawl.com', 'footer must not split Crucible onto separate studio host');
  }
  assert.ok(footer.includes('href="https://github.com/codepawl/crucible/discussions"'), 'footer links GitHub Discussions');
});

test('every real site page is covered by the shared chrome; only redirects and the render canvas are left out', () => {
  const standalonePages = new Set(['downloads', 'getting-started', 'modeling', 'file']);
  const fileNames = readdirSync(new URL('../site/', import.meta.url)).filter((fileName) => fileName.endsWith('.html'));
  for (const fileName of fileNames) {
    const pageName = fileName.replace(/\.html$/, '');
    if (standalonePages.has(pageName)) continue;
    assert.ok(CHROME_PAGES.includes(pageName), `site/${fileName} is not in CHROME_PAGES in scripts/site-chrome.mjs, so its nav can drift`);
  }
});

test('every site page head carries the same theme-color and font preload tags and the modeling redirect uses relative links', () => {
  for (const pageName of CHROME_PAGES) {
    const html = readPage(pageName);
    assert.ok(html.includes(THEME_COLOR_META), `site/${pageName}.html needs THEME_COLOR_META from scripts/site-chrome.mjs`);
    assert.ok(html.includes('rel="preload" href="/fonts/plus-jakarta-sans-latin-3.woff2"'), `site/${pageName}.html needs font preloads`);
  }
  assert.ok(!/(href|url)="?\/docs(?:\.html)?/.test(readPage('modeling')), 'site/modeling.html must link ./docs, not an absolute path');
});

test('every page wears the shared theme class and loads the shared styles', () => {
  for (const pageName of CHROME_PAGES) {
    assert.match(readPage(pageName), /<body class="[^"]*\bthemed\b/, `${pageName} body needs the themed class`);
  }
  const scripts = ['landing', 'documentation', 'changelog', 'recipes', 'marketplace', 'showcase'];
  for (const name of scripts) {
    const source = readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
    assert.match(source, /site-chrome\.(css|js)'/, `src/${name}.js must load the shared chrome`);
  }
});

test('shared chrome uses the brand kit font stack and lowercase semibold wordmark with no Pixelify Sans', () => {
  const chromeStyles = readFileSync(new URL('../src/site-chrome.css', import.meta.url), 'utf8');
  assert.match(chromeStyles, /--display:\s*'Inter'/);
  assert.match(chromeStyles, /--wordmark:\s*'Plus Jakarta Sans'/);
  assert.match(chromeStyles, /--body:\s*'Inter'/);
  assert.match(chromeStyles, /--mono:\s*'JetBrains Mono'/);
  assert.match(chromeStyles, /--round:\s*8px/);
  assert.match(chromeStyles, /\.themed\s+\.brand\s*\{[^}]*font:\s*600\s+22px\/1\s+var\(--wordmark\)[^}]*letter-spacing:\s*-0\.035em[^}]*text-transform:\s*lowercase/);
  assert.doesNotMatch(chromeStyles, /pixelify|pixel-icon/i);

  const header = renderHeader('index');
  assert.doesNotMatch(header.replace(PHONE_MENU, ''), /<svg\b/, 'topbar nav links and Install CTA carry no decorative icons');
  const menuIcons = [...(header.match(PHONE_MENU)?.[0] ?? '').matchAll(/<svg\b/g)];
  assert.equal(menuIcons.length, 1, 'the phone menu carries one icon, on its button');

  const footer = renderFooter();
  for (const columnTitle of ['Crucible', 'CodePawl', 'Developers', 'Legal']) {
    assert.ok(footer.includes(`<span class="footer-title">${columnTitle}</span>`), `footer column ${columnTitle} missing`);
  }
  const footerGrid = footer.match(/<div class="footer-grid">[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.doesNotMatch(footerGrid, /<svg\b/, 'footer column links stay clean text without decorative icons');
  assert.match(footer, /<nav class="footer-social" aria-label="Social">/, 'footer includes the monochrome social icon strip');
});
