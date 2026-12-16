import './site-chrome.js';
import './site.css';
import './marketplace.css';
import { ADDON_CATALOG } from './addon-catalog.js';
import { addonPackages, npmManifestPath } from './marketplace-npm.js';
import { copyTextWithFeedback, createCopyIcon } from './site-code.js';

const NPM_SEARCH_URL = 'https://registry.npmjs.org/-/v1/search?text=keywords:crucible-addon&size=50';
const NPM_MANIFEST_URL = 'https://registry.npmjs.org/';
const MAXIMUM_RANGE_LOOKUPS = 20;
const CONCURRENT_RANGE_LOOKUPS = 5;
const ADDONS_DOC_URL = 'https://github.com/codepawl/crucible/blob/main/docs/addons.md';
const KIND_LABELS = {
  assets: ['model', 'models'],
  images: ['image', 'images'],
  looks: ['look', 'looks'],
  environments: ['HDRI', 'HDRIs'],
  materials: ['material', 'materials'],
  recipes: ['recipe', 'recipes'],
};
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const STATE_ICONS = {
  loading: 'M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 2.2c.33 0 .6.27.6.6v3.35l2.35 1.4a.6.6 0 1 1-.62 1.03l-2.64-1.58a.6.6 0 0 1-.29-.52V6.5c0-.33.27-.6.6-.6Z',
  empty: 'M8.8 3a5.8 5.8 0 0 1 4.54 9.4l3.48 3.48a.6.6 0 1 1-.85.85l-3.48-3.48A5.8 5.8 0 1 1 8.8 3Zm0 1.2a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2Z',
  error: 'M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 5.1c.33 0 .6.27.6.6v4.1a.6.6 0 1 1-1.2 0V9.4c0-.33.27-.6.6-.6Zm0-2.4a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z',
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(path, className = 'icon market-icon') {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(SVG_NAMESPACE, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function futurePackSlot() {
  const slot = element('article', 'pack-slot-future');
  const title = element('strong', '', 'Publish a community pack');
  const note = element('p', '', 'Bundle models, HDRIs, looks or recipes into a verified zip for Crucible MCP.');
  const guideLink = link('Read pack format guide', 'https://github.com/codepawl/crucible/blob/main/docs/packs.md');
  slot.append(title, note, guideLink);
  return slot;
}

function link(text, href, className) {
  const anchor = element('a', className, text);
  anchor.href = href;
  return anchor;
}

function setJumpCount(id, count) {
  const badge = document.querySelector(`#${id}`);
  if (badge) badge.textContent = String(count);
}

function showState(container, state, message, ...links) {
  const notice = element('p', `market-state market-state-${state}`);
  notice.setAttribute('role', state === 'error' ? 'alert' : 'status');
  notice.append(icon(STATE_ICONS[state]), element('span', '', message), ...links);
  container.replaceChildren(notice);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countLabel(kind, count) {
  const [singular, plural] = KIND_LABELS[kind] ?? [kind, kind];
  return `${count} ${count === 1 ? singular : plural}`;
}

function checksumCopyButton(sha256) {
  const button = element('button', 'market-checksum-button');
  button.type = 'button';
  button.dataset.copyBound = '1';
  button.title = `Copy full SHA-256: ${sha256}`;
  button.setAttribute('aria-label', `Copy SHA-256 checksum starting with ${sha256.slice(0, 8)}`);
  button.append(createCopyIcon(), element('span', '', 'SHA-256'), element('code', '', `${sha256.slice(0, 8)}...`));
  button.addEventListener('click', () => void copyTextWithFeedback(button, sha256, 'SHA-256 copied'));
  return button;
}

function packCard(pack) {
  const card = element('article', 'market-card pack-card');
  if (pack.preview) {
    const preview = element('img', 'pack-preview');
    preview.src = pack.preview;
    preview.alt = `Preview of ${pack.name}`;
    preview.loading = 'lazy';
    card.append(preview);
  } else {
    const placeholder = element('div', 'pack-preview pack-preview-empty');
    placeholder.append(icon('M3 7 12 2l9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5M12 12v10'));
    card.append(placeholder);
  }
  const body = element('div', 'pack-body');
  const title = element('h3', '', pack.name);
  title.append(element('span', 'market-version', pack.version));
  const facts = element('ul', 'market-facts');
  const factTexts = [
    ...Object.entries(pack.items).map(([kind, count]) => countLabel(kind, count)),
    pack.license,
    `Crucible ${pack.engines}`,
    formatBytes(pack.bytes),
    `by ${pack.author}`,
  ];
  for (const text of factTexts) facts.append(element('li', '', text));
  const download = link('Download', pack.zip, 'market-button');
  download.setAttribute('download', '');
  download.prepend(icon('M10 3a.6.6 0 0 1 .6.6v8.15l2.78-2.77a.6.6 0 1 1 .84.84l-3.8 3.8a.6.6 0 0 1-.84 0l-3.8-3.8a.6.6 0 0 1 .84-.84l2.78 2.77V3.6A.6.6 0 0 1 10 3ZM4.2 15.6a.6.6 0 0 1 .6-.6h10.4a.6.6 0 1 1 0 1.2H4.8a.6.6 0 0 1-.6-.6Z', 'icon market-icon market-button-icon'));
  const actions = element('div', 'pack-actions');
  actions.append(download, checksumCopyButton(pack.sha256));
  body.append(title, element('p', 'market-description', pack.description), facts, actions);
  card.append(body);
  return card;
}

async function loadPacks(container) {
  showState(container, 'loading', 'Loading packs');
  try {
    const response = await fetch('/packs/index.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { packs } = await response.json();
    if (!Array.isArray(packs) || packs.length === 0) {
      setJumpCount('count-packs', 0);
      showState(container, 'empty', 'No packs are published yet.', link('How to make one', 'https://github.com/codepawl/crucible/blob/main/docs/packs.md'));
      return;
    }
    setJumpCount('count-packs', packs.length);
    container.replaceChildren(...packs.map(packCard), futurePackSlot());
  } catch {
    showState(container, 'error', 'The pack list did not load. Reload the page to try again.');
  }
}

function npmUrl(name) {
  return `https://www.npmjs.com/package/${name}`;
}

function npmLink(name) {
  const npm = link('npm', npmUrl(name), 'market-npm-link');
  const logo = element('span', 'package-logo package-logo-npm');
  logo.setAttribute('aria-hidden', 'true');
  npm.prepend(logo);
  npm.setAttribute('aria-label', `${name} on npm`);
  return npm;
}

function npmCardTitle(entry) {
  const title = element('h3', 'market-card-title');
  const name = element('span', 'market-card-name');
  name.append(link(entry.name, npmUrl(entry.name)), element('span', 'market-version', entry.version));
  title.append(name, npmLink(entry.name));
  return title;
}

function addonCard(addon) {
  const card = element('article', 'market-card addon-card');
  card.dataset.addon = addon.name;
  const title = npmCardTitle(addon);
  const body = element('div', 'addon-body');
  body.append(title);
  if (addon.description) body.append(element('p', 'market-description', addon.description));
  const facts = element('ul', 'market-facts');
  facts.append(element('li', '', addon.range ? `Crucible ${addon.range}` : 'Range not stated'));
  body.append(facts);
  card.append(body);
  return card;
}

async function fetchLatestRange(name) {
  const path = npmManifestPath(name);
  if (!path) return null;
  try {
    const response = await fetch(`${NPM_MANIFEST_URL}${path}`);
    if (!response.ok) return null;
    const manifest = await response.json();
    return typeof manifest['crucible']?.range === 'string' ? manifest['crucible'].range : null;
  } catch {
    return null;
  }
}

async function fillRanges(addons, container) {
  const queue = addons.slice(0, MAXIMUM_RANGE_LOOKUPS);
  const workers = Array.from({ length: Math.min(CONCURRENT_RANGE_LOOKUPS, queue.length) }, async () => {
    while (queue.length > 0) {
      const addon = queue.shift();
      addon.range = await fetchLatestRange(addon.name);
      const card = container.querySelector(`[data-addon="${CSS.escape(addon.name)}"]`);
      if (card) card.replaceWith(addonCard(addon));
    }
  });
  await Promise.all(workers);
}

async function loadAddons(container) {
  showState(container, 'loading', 'Searching npm for addons');
  try {
    const response = await fetch(NPM_SEARCH_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { objects } = await response.json();
    const addons = addonPackages(objects);
    setJumpCount('count-community', addons.length);
    if (addons.length === 0) {
      showState(container, 'empty', 'No third-party addons on npm yet.', link('Write an addon', ADDONS_DOC_URL));
      return;
    }
    container.replaceChildren(...addons.map(addonCard));
    await fillRanges(addons, container);
  } catch {
    showState(container, 'error', 'npm did not answer, so the addon list is missing. Search npm for crucible-addon instead.', link('Open the npm search', 'https://www.npmjs.com/search?q=keywords%3Acrucible-addon'));
  }
}

setJumpCount('count-builtin-link', ADDON_CATALOG.length);
loadPacks(document.querySelector('#pack-list'));
loadAddons(document.querySelector('#addon-list'));
