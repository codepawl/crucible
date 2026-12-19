import './site-chrome.js';
import './site.css';
import './documentation.css';
import guide from '../docs/guide.md?raw';
import { highlightCode } from './code-highlight.js';
import { createLiveExample } from './docs-live.js';
import { createApiReference } from './docs-api.js';
import { createBuiltinAddonsBrowser } from './docs-addons.js';
import { topicAliases, topicSlug, guideTopics, orderTopics } from './documentation-topics.js';
import { figureMatch } from './documentation-figure.js';
import { markdownTableMarkup } from './documentation-table.js';
import { escapeHtml, inline } from './documentation-inline.js';
import { parseDocumentationHash } from './documentation-hash.js';
import learnIndex from 'virtual:doc-learn-index';

const learnLoaders = import.meta.glob('../docs/learn/*.md', { query: '?raw', import: 'default' });

const article = document.querySelector('#doc-article');
const topicNavigation = document.querySelector('#doc-toc');
const pageOutline = document.querySelector('#doc-outline');
const search = document.querySelector('#doc-search');
const results = document.querySelector('#doc-results');
const topicMenu = document.querySelector('#doc-topic-menu');
const copyPage = document.querySelector('#copy-doc-page');
const copyStatus = document.querySelector('#doc-copy-status');
const desktopTopics = matchMedia('(min-width: 1051px)');
topicMenu.open = desktopTopics.matches;
desktopTopics.addEventListener('change', () => { topicMenu.open = desktopTopics.matches; });

const iconPaths = {
  start: '<path d="M10 2.5a.6.6 0 0 1 .57.42l1.45 4.46 4.46 1.45a.6.6 0 0 1 0 1.14l-4.46 1.45-1.45 4.46a.6.6 0 0 1-1.14 0l-1.45-4.46-4.46-1.45a.6.6 0 0 1 0-1.14l4.46-1.45 1.45-4.46A.6.6 0 0 1 10 2.5Zm0 2.53-.92 2.83a.6.6 0 0 1-.39.39L5.86 9.17l2.83.92c.18.06.33.21.39.39l.92 2.83.92-2.83a.6.6 0 0 1 .39-.39l2.83-.92-2.83-.92a.6.6 0 0 1-.39-.39L10 5.03Z"/>',
  cube: '<path d="M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z"/>',
  world: '<path d="M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6ZM3.9 9.4h12.2v1.2H3.9V9.4Z"/>',
  motion: '<path d="M3 6a.6.6 0 0 1 .6-.6h4.5a2.2 2.2 0 0 1 4.1 0h4.2a.6.6 0 1 1 0 1.2h-4.2a2.2 2.2 0 0 1-4.1 0H3.6A.6.6 0 0 1 3 6Zm7.15-1a1 1 0 1 0 0 2 1 1 0 0 0 0-2ZM3 14a.6.6 0 0 1 .6-.6h2.2a2.2 2.2 0 0 1 4.1 0h6.5a.6.6 0 1 1 0 1.2H9.9a2.2 2.2 0 0 1-4.1 0H3.6a.6.6 0 0 1-.6-.6Zm4.85-1a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>',
  image: '<path d="M3.8 3.6A1.8 1.8 0 0 0 2 5.4v9.2a1.8 1.8 0 0 0 1.8 1.8h12.4a1.8 1.8 0 0 0 1.8-1.8V5.4a1.8 1.8 0 0 0-1.8-1.8H3.8Zm0 1.2h12.4a.6.6 0 0 1 .6.6v6.95l-3.08-3.07a.6.6 0 0 0-.84 0l-2.38 2.37-2.68-2.67a.6.6 0 0 0-.84 0L3.2 12.75V5.4a.6.6 0 0 1 .6-.6Zm-.6 9.65 4.2-4.2 2.68 2.68a.6.6 0 0 0 .84 0l2.38-2.38 3.5 3.5v.55a.6.6 0 0 1-.6.6H3.8a.6.6 0 0 1-.6-.6v-.15ZM13.6 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>',
  book: '<path d="M5 3.2A2.2 2.2 0 0 0 2.8 5.4v9.8a2 2 0 0 0 2 2H16.6a.6.6 0 1 0 0-1.2H4.8a.8.8 0 1 1 0-1.6h11.8a.6.6 0 0 0 .6-.6V3.8a.6.6 0 0 0-.6-.6H5Zm0 1.2h11v8.8H4.8c-.3 0-.58.07-.8.2V5.4a1 1 0 0 1 1-1Z"/>',
  copy: '<path d="M7.5 3.5A1.5 1.5 0 0 1 9 2h6.5A1.5 1.5 0 0 1 17 3.5V12a1.5 1.5 0 0 1-1.5 1.5H14v-1.2h1.5a.3.3 0 0 0 .3-.3V3.5a.3.3 0 0 0-.3-.3H9a.3.3 0 0 0-.3.3V5H7.5V3.5ZM4.5 6.5A1.5 1.5 0 0 0 3 8v8.5A1.5 1.5 0 0 0 4.5 18H11a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 11 6.5H4.5Zm0 1.2H11a.3.3 0 0 1 .3.3v8.5a.3.3 0 0 1-.3.3H4.5a.3.3 0 0 1-.3-.3V8a.3.3 0 0 1 .3-.3Z"/>',
  arrow: '<path d="M11.15 4.65a.5.5 0 0 1 .7 0l5 5a.5.5 0 0 1 0 .7l-5 5a.5.5 0 0 1-.7-.7L15.29 10.5H3.5a.5.5 0 0 1 0-1h11.79l-4.14-4.15a.5.5 0 0 1 0-.7Z"/>',
  chevron: '<path d="M14.13 7.16a.6.6 0 0 1 .85-.04c.24.22.26.6.04.85l-4.58 5.04a.6.6 0 0 1-.88 0L4.98 7.97a.6.6 0 1 1 .88-.81L10 11.71l4.13-4.55Z"/>',
  tip: '<path d="M10 2.5a.6.6 0 0 1 .57.42l1.45 4.46 4.46 1.45a.6.6 0 0 1 0 1.14l-4.46 1.45-1.45 4.46a.6.6 0 0 1-1.14 0l-1.45-4.46-4.46-1.45a.6.6 0 0 1 0-1.14l4.46-1.45 1.45-4.46A.6.6 0 0 1 10 2.5Z"/>',
  note: '<path d="M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 5.1c.33 0 .6.27.6.6v4.1a.6.6 0 1 1-1.2 0V9.4c0-.33.27-.6.6-.6Zm0-2.4a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z"/>',
  warning: '<path d="M10 2.4c.1 0 .2.02.3.06l6 2.5a.6.6 0 0 1 .37.55v4.3c0 3.7-2.48 6.46-6.44 7.76a.6.6 0 0 1-.46 0C5.81 16.27 3.33 13.5 3.33 9.81v-4.3a.6.6 0 0 1 .37-.55l6-2.5c.1-.04.2-.06.3-.06Zm0 1.26L4.53 5.94v3.87c0 3.06 2 5.38 5.47 6.57 3.47-1.19 5.47-3.51 5.47-6.57V5.94L10 3.66Z"/>',
  check: '<path d="M16.18 5.28a.6.6 0 0 1 .04.85l-7.5 8.25a.6.6 0 0 1-.87.02L3.78 10.4a.6.6 0 1 1 .84-.86l3.63 3.57 7.08-7.79a.6.6 0 0 1 .85-.04Z"/>',
  terminal: '<path d="M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z"/>',
};

const DOC_DOODLES = {
  openDocs: '<svg class="doodle-svg doc-section-doodle" width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="doodle-wash" stroke="none" d="M14 22c7-8 23-9 34-3 9 5 11 18 3 26-9 8-25 8-34 0-6-5-7-17-3-23Z"/><path d="M13 21.5c6.5-2.2 13-1.8 19 1.6 6-3.4 12.5-3.8 19-1.6.5 8.8.4 17.6-.4 26-6.2-2.2-12.5-1.8-18.6 1.5-6.1-3.3-12.4-3.7-18.6-1.5-.8-8.4-.9-17.2-.4-26Z"/><path d="M32 23.1c-.1 8.4-.1 17 0 25.8"/><path d="M18.5 30.2c3.2-.5 6.4-.3 9.2.6M36.5 30.8c2.8-.9 6-1.1 9.2-.6"/></svg>',
  liveAgent: '<svg class="doodle-svg doc-section-doodle" width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="doodle-wash" stroke="none" d="M19 17c10-6 24-3 29 7 5 10 1 23-10 27-11 4-22-2-25-12-3-9 0-17 6-22Z"/><path d="M16 18.5c7.8 2.8 16.2 6.4 23.6 10.6-4.2 1.8-7.4 3.4-9.6 4.7-1.2 2.9-2.8 6.4-4.7 10.5-3.4-8.4-6.4-16.8-9.3-25.8Z"/><path d="M34 39c4.5 2.4 9.2 4.2 14.5 4.8"/><path d="M44.5 18.5c1.8-1.8 3.6-3.3 5.5-4.5M47.5 25c2.2-.3 4.3-.4 6.5-.2"/></svg>',
  viewport3d: '<svg class="doodle-svg doc-section-doodle" width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="doodle-wash" stroke="none" d="M18 21c9-8 24-7 30 3 6 10 2 24-9 28-11 4-23-2-26-12-3-8 0-14 5-19Z"/><path d="M32.2 13.5 49 22.4c.4 8.2.2 15.4-.6 21.2L31.6 52 15.4 43.2c-.5-6.6-.4-13.9.4-20.8l16.4-8.9Z"/><path d="M15.8 22.8c5.5 3.1 11 5.9 16.4 8.4 5.6-2.8 11.2-5.7 16.6-8.6"/><path d="M32.2 31.2c-.2 7-.4 14-.5 20.6"/></svg>',
};

function doodleForTopic(topicId) {
  if (topicId === 'introduction' || topicId === 'install') return DOC_DOODLES.openDocs;
  if (topicId.includes('agent') || topicId.includes('mcp')) return DOC_DOODLES.liveAgent;
  if (topicId === 'first-scene' || topicId === 'parts-and-geometry') return DOC_DOODLES.viewport3d;
  return '';
}

function icon(name) {
  return `<svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">${iconPaths[name]}</svg>`;
}

const loaderById = new Map(Object.entries(learnLoaders).map(([filePath, load]) => [filePath.match(/([\w-]+)\.md$/)[1], load]));
const learnStubs = learnIndex.map(({ id, title }) => ({
  id,
  title,
  raw: null,
  load: loaderById.get(id),
  loading: null,
}));
const { groups, topics } = orderTopics([...guideTopics(guide), ...learnStubs].filter(topic => !(topic.id in topicAliases)));
let currentTopic;
let exampleStarter;
let allTopicsPromise = null;
let openSequence = 0;

async function ensureTopicLoaded(topic) {
  if (topic.raw !== null) return topic.raw;
  if (!topic.loading) {
    topic.loading = topic.load().then(text => {
      topic.raw = text.replace(/\r\n/g, '\n');
      return topic.raw;
    });
  }
  return topic.loading;
}

function ensureAllTopicsLoaded() {
  if (!allTopicsPromise) {
    allTopicsPromise = Promise.all(topics.map(ensureTopicLoaded));
  }
  return allTopicsPromise;
}

async function copyText(button, text, code) {
  try {
    await navigator.clipboard.writeText(text);
    button.innerHTML = `${icon('check')}${code ? 'Copied' : 'Page copied'}`;
    copyStatus.textContent = `✓ ${code ? 'Code' : 'Page Markdown'} copied to clipboard.`;
  } catch {
    if (code) {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copyStatus.textContent = '⚠ Clipboard unavailable. Copy the selected code.';
    } else {
      const source = document.createElement('textarea');
      source.className = 'doc-copy-fallback';
      source.readOnly = true;
      source.setAttribute('aria-label', 'Page Markdown. Select and copy this text.');
      source.value = text;
      document.querySelector('.doc-copy-fallback')?.remove();
      copyStatus.after(source);
      source.focus();
      source.select();
      copyStatus.textContent = '⚠ Clipboard unavailable. Copy the selected Markdown below.';
    }
  }
  setTimeout(() => {
    button.innerHTML = `${icon('copy')}${code ? 'Copy code' : 'Copy page'}`;
  }, 2000);
}

const languages = { js: 'javascript', javascript: 'javascript', json: 'json', html: 'xml', xml: 'xml', sh: 'bash', bash: 'bash' };
const languageLabels = { javascript: 'JavaScript', json: 'JSON', xml: 'HTML', bash: 'Shell' };

function fenceInfo(block) {
  const [language = '', ...flags] = block.match(/^```([^\n]*)/)[1].trim().split(/\s+/);
  const options = {};
  for (const flag of flags) {
    const [key, value = true] = flag.split('=');
    options[key] = value;
  }
  return { language, options, source: block.replace(/^```[^\n]*\n/, '').replace(/```\s*$/, '').trimEnd() };
}

// Commands and program output wrap instead of hiding their end past the right edge; the copy button still copies one line.
const WRAPPED_CODE_LANGUAGES = new Set(['sh', 'shell', 'bash', 'zsh', 'console', 'powershell', 'ps1', 'text']);

// A flag such as --backend stays on one line in a wrapped command, so it never splits after its dashes. A long path may
// still break. Selected text keeps the real characters; only the line breaking changes.
function keepWordsWhole(code) {
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  for (const textNode of textNodes) {
    if (!textNode.data.includes('-')) continue;
    const pieces = textNode.data.split(/(\s+)/);
    const fragment = document.createDocumentFragment();
    for (const piece of pieces) {
      if (/^-+\w\S*$/.test(piece)) {
        const word = document.createElement('span');
        word.className = 'code-word';
        word.textContent = piece;
        fragment.append(word);
      } else if (piece) {
        fragment.append(piece);
      }
    }
    textNode.replaceWith(fragment);
  }
}

function codeBlock({ language: sourceLanguage, options, source }, title) {
  const language = languages[sourceLanguage];
  const label = options.file ?? (sourceLanguage === 'text' ? 'Output' : languageLabels[language] ?? (sourceLanguage || 'Plain text'));
  const container = document.createElement('div');
  container.className = sourceLanguage === 'text' ? 'code-block code-output' : 'code-block';
  if (WRAPPED_CODE_LANGUAGES.has(sourceLanguage)) container.classList.add('code-soft-wrap');
  const header = document.createElement('div');
  header.className = 'code-header';
  const languageLabel = document.createElement('span');
  languageLabel.className = 'code-language';
  languageLabel.innerHTML = sourceLanguage === 'text' ? `${icon('terminal')}${escapeHtml(label)}` : escapeHtml(label);
  header.append(languageLabel);
  const pre = document.createElement('pre');
  const code = document.createElement('code');
  code.className = language ? `hljs language-${language}` : 'hljs';
  code.innerHTML = language ? highlightCode(source, language) : escapeHtml(source);
  if (sourceLanguage !== 'text') {
    const button = document.createElement('button');
    button.className = 'copy-code';
    button.innerHTML = `${icon('copy')}Copy code`;
    button.setAttribute('aria-label', `Copy ${label} code from ${title}`);
    button.addEventListener('click', () => copyText(button, source, code));
    header.append(button);
  }
  if (container.classList.contains('code-soft-wrap')) {
    keepWordsWhole(code);
    // site-code.js re-highlights any pre code it has not marked, which would drop the word spans.
    code.dataset.highlightedText = code.textContent;
  }
  pre.append(code);
  container.append(header, pre);
  return container;
}

// `npm install x` becomes one tab per package manager, the same choice the homepage offers.
const packageManagers = [
  { name: 'npm', command: command => command },
  { name: 'pnpm', command: command => command.replace(/^npm install/, 'pnpm add').replace(/^npm create/, 'pnpm create').replace(/^npm run /, 'pnpm ') },
  { name: 'yarn', command: command => command.replace(/^npm install/, 'yarn add').replace(/^npm create/, 'yarn create').replace(/ -- /, ' ').replace(/^npm run /, 'yarn ') },
  { name: 'bun', command: command => command.replace(/^npm install/, 'bun add').replace(/^npm create/, 'bun create').replace(/ -- /, ' ').replace(/^npm run /, 'bun run ') },
];
let chosenPackageManager = 'npm';
try { chosenPackageManager = localStorage.getItem('docs-package-manager') ?? 'npm'; } catch { /* Storage can be blocked. */ }

function installBlock(info, title) {
  const container = document.createElement('div');
  container.className = 'install-block';
  const tabs = document.createElement('div');
  tabs.className = 'install-tabs';
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Package manager');
  const holder = document.createElement('div');
  function show(name) {
    const manager = packageManagers.find(entry => entry.name === name) ?? packageManagers[0];
    const source = info.source.split('\n').map(line => manager.command(line)).join('\n');
    holder.replaceChildren(codeBlock({ language: 'sh', options: {}, source }, title));
    for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.dataset.manager === manager.name));
  }
  for (const manager of packageManagers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.manager = manager.name;
    button.innerHTML = `<span class="package-logo package-logo-${manager.name}" aria-hidden="true"></span>${manager.name}`;
    button.addEventListener('click', () => {
      chosenPackageManager = manager.name;
      try { localStorage.setItem('docs-package-manager', manager.name); } catch { /* Storage can be blocked. */ }
      for (const block of document.querySelectorAll('.install-block')) block.showManager(manager.name);
    });
    tabs.append(button);
  }
  container.showManager = show;
  container.append(tabs, holder);
  show(chosenPackageManager);
  return container;
}

// A card list: one card per line, `Title | link | description | optional picture`.
function cardList(info) {
  const list = document.createElement('div');
  list.className = 'doc-cards';
  for (const line of info.source.split('\n').filter(Boolean)) {
    const [title, href, description = '', picture] = line.split('|').map(part => part.trim());
    const card = document.createElement('a');
    card.className = picture ? 'doc-card has-picture' : 'doc-card';
    card.href = href;
    card.innerHTML = `${picture ? `<img src="${escapeHtml(picture)}" width="960" height="540" alt="" loading="lazy" decoding="async">` : ''}<strong>${inline(title)} ${icon('arrow')}</strong><span>${inline(description)}</span>`;
    list.append(card);
  }
  return list;
}

function webglCheck() {
  const probe = document.createElement('canvas').getContext('webgl2');
  probe?.getExtension('WEBGL_lose_context')?.loseContext();
  const element = document.createElement('p');
  element.className = probe ? 'doc-check doc-check-ok' : 'doc-check doc-check-failed';
  element.setAttribute('role', 'status');
  element.innerHTML = probe
    ? `${icon('check')}<span>This browser supports WebGL2.</span>`
    : `${icon('warning')}<span>This browser has no WebGL2. Turn on hardware acceleration in its settings, or use a current Chrome, Edge, Firefox or Safari.</span>`;
  return element;
}

function renderFence(block, section) {
  const info = fenceInfo(block);
  if (info.options.live) {
    section.append(createLiveExample({ source: info.source, title: currentTopic.title, poster: info.options.poster, file: info.options.file }));
  } else if (info.options.install) {
    section.append(installBlock(info, currentTopic.title));
  } else if (info.language === 'cards') {
    section.append(cardList(info));
  } else if (info.language === 'api') {
    section.append(createApiReference());
  } else if (info.language === 'addons') {
    section.append(createBuiltinAddonsBrowser());
  } else if (info.language === 'check') {
    section.append(webglCheck());
  } else {
    section.append(codeBlock(info, currentTopic.title));
  }
}

function figure(paragraph) {
  const match = figureMatch(paragraph);
  if (!match) return null;
  const [, alt, source, caption] = match;
  const element = document.createElement('figure');
  element.className = 'doc-figure';
  if (/\.(webm|mp4)$/.test(source)) {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.innerHTML = `<video src="${source}" ${still ? 'controls' : 'autoplay loop'} muted playsinline preload="metadata" aria-label="${escapeHtml(alt)}"></video>`;
  } else {
    element.innerHTML = `<img src="${source}" width="960" height="540" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`;
  }
  if (caption) element.insertAdjacentHTML('beforeend', `<figcaption>${inline(caption)}</figcaption>`);
  return element;
}

// `> **Tip:** text` becomes a callout that leads with its own icon.
function callout(paragraph) {
  const text = paragraph.split('\n').map(line => line.replace(/^>\s?/, '')).join(' ');
  const kind = text.match(/^\*\*(Tip|Note|Warning):\*\*/)?.[1]?.toLowerCase() ?? 'note';
  const element = document.createElement('aside');
  element.className = `doc-callout doc-callout-${kind}`;
  element.innerHTML = `${icon(kind)}<p>${inline(text)}</p>`;
  return element;
}

function list(paragraph, ordered) {
  const element = document.createElement(ordered ? 'ol' : 'ul');
  const items = paragraph.split(/\n(?=\d+\.\s|[-*]\s)/);
  for (const line of items) {
    const item = document.createElement('li');
    item.innerHTML = inline(line.replace(/^(\d+\.|[-*])\s/, '').replace(/\n\s*/g, ' '));
    element.append(item);
  }
  return element;
}

function heading(paragraph) {
  const [, hashes, text] = paragraph.match(/^(#{2,4})\s+(.+)$/);
  const level = hashes.length;
  const element = document.createElement(`h${level}`);
  const step = level === 2 && text.match(/^(\d+)\.\s+(.+)$/);
  element.id = topicSlug(step ? step[2] : text);
  if (step) {
    element.className = 'doc-step';
    element.innerHTML = `<span class="doc-step-number" aria-hidden="true">${step[1]}</span><span>${inline(step[2])}</span>`;
    element.dataset.outline = step[2];
  } else {
    element.innerHTML = inline(text);
    element.dataset.outline = text;
  }
  return element;
}

function markdownTable(paragraph) {
  const { html, wide } = markdownTableMarkup(paragraph, inline, escapeHtml);
  const table = document.createElement('table');
  table.innerHTML = html;
  const scroll = document.createElement('div');
  scroll.className = wide ? 'table-scroll table-wide' : 'table-scroll';
  scroll.append(table);
  return scroll;
}

function renderParagraph(paragraph, section) {
  if (/^#{2,4}\s/.test(paragraph) && !paragraph.includes('\n')) {
    section.append(heading(paragraph));
  } else if (paragraph.startsWith('|')) {
    section.append(markdownTable(paragraph));
  } else if (figureMatch(paragraph)) {
    section.append(figure(paragraph));
  } else if (paragraph.startsWith('>')) {
    section.append(callout(paragraph));
  } else if (/^\d+\.\s/.test(paragraph)) {
    section.append(list(paragraph, true));
  } else if (/^[-*]\s/.test(paragraph)) {
    section.append(list(paragraph, false));
  } else {
    const element = document.createElement('p');
    element.innerHTML = inline(paragraph.replace(/\n/g, ' '));
    section.append(element);
  }
}

function renderNavigation() {
  const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matching = topics.filter(topic => words.every(word => (topic.raw?.toLowerCase().includes(word) ?? false) || topic.title.toLowerCase().includes(word)));
  topicNavigation.replaceChildren();
  for (const group of groups) {
    const members = matching.filter(topic => group.ids.includes(topic.id));
    if (!members.length) continue;
    const region = document.createElement('div');
    region.className = 'doc-topic-group';
    const groupHeading = document.createElement('h2');
    groupHeading.innerHTML = `${icon(group.icon)}${escapeHtml(group.title)}`;
    region.append(groupHeading);
    for (const topic of members) {
      const link = document.createElement('a');
      link.href = `#${topic.id}`;
      link.textContent = topic.title;
      if (topic === currentTopic) link.setAttribute('aria-current', 'page');
      link.addEventListener('click', () => {
        if (!desktopTopics.matches) topicMenu.open = false;
        if (location.hash === link.hash) article.focus();
      });
      region.append(link);
    }
    topicNavigation.append(region);
  }
  results.textContent = words.length ? matching.length ? `${matching.length} ${matching.length === 1 ? 'topic' : 'topics'} found` : '⌕ No matching topics. Try camera, memory, or agents.' : '';
}

// A hyphenated word such as <crucible-scene> stays whole, so a narrow screen never breaks the title inside it.
function appendTitleWords(heading, text) {
  for (const [index, word] of text.split(' ').entries()) {
    if (index > 0) heading.append(' ');
    if (!word.includes('-')) {
      heading.append(word);
      continue;
    }
    const unbroken = document.createElement('span');
    unbroken.className = 'title-unbroken';
    unbroken.textContent = word;
    heading.append(unbroken);
  }
}

// Scrolls only the sidebar, never the page, so a topic low in the list still shows which page is open.
function revealCurrentTopicLink() {
  const link = topicNavigation.querySelector('[aria-current="page"]');
  const sidebar = link?.closest('.docs-sidebar');
  if (!sidebar || sidebar.scrollHeight <= sidebar.clientHeight) return;
  const linkBox = link.getBoundingClientRect();
  const sidebarBox = sidebar.getBoundingClientRect();
  const margin = sidebarBox.height / 3;
  if (linkBox.top >= sidebarBox.top + 8 && linkBox.bottom <= sidebarBox.bottom - 8) return;
  sidebar.scrollTop += linkBox.top - sidebarBox.top - margin;
}

function renderOutline(section) {
  const headings = [...section.querySelectorAll('h2[id]')];
  pageOutline.replaceChildren();
  pageOutline.hidden = headings.length < 2;
  if (pageOutline.hidden) return;
  const title = document.createElement('h2');
  title.textContent = 'On this page';
  pageOutline.append(title);
  for (const element of headings) {
    const link = document.createElement('a');
    link.href = `#${currentTopic.id}/${element.id}`;
    link.textContent = element.dataset.outline.replace(/`/g, '');
    if (element.classList.contains('doc-step')) link.prepend(`${element.querySelector('.doc-step-number').textContent}. `);
    pageOutline.append(link);
  }
}

function parseHash() {
  const { topic: requestedTopic, section: requestedSection } = parseDocumentationHash(location.hash);
  return { hashTopic: requestedTopic, requestedTopic: topicAliases[requestedTopic] ?? requestedTopic, requestedSection };
}

function stopExamples() {
  exampleStarter?.disconnect();
  for (const example of article.querySelectorAll('.live-example')) example.liveExample.dispose();
}

async function openTopic(focus = false) {
  const { hashTopic, requestedTopic, requestedSection } = parseHash();
  const sameTopic = currentTopic && currentTopic.id === requestedTopic;
  if (sameTopic && requestedSection) {
    document.getElementById(requestedSection)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return;
  }
  const sequence = ++openSequence;
  const targetTopic = topics.find(topic => topic.id === requestedTopic) ?? topics.find(topic => topic.id === 'introduction');
  await ensureTopicLoaded(targetTopic);
  if (sequence !== openSequence) return;
  stopExamples();
  currentTopic = targetTopic;
  // Compare the raw hash, so an alias such as #getting-started is rewritten to the topic it names.
  if (hashTopic !== currentTopic.id) history.replaceState(null, '', `#${currentTopic.id}`);
  const section = document.createElement('section');
  section.id = currentTopic.id;
  const title = document.createElement('h1');
  appendTitleWords(title, currentTopic.title);
  section.append(title);
  const content = currentTopic.raw.replace(/^#{1,2} [^\n]*\n/, '').trim().replace(/\r\n/g, '\n');
  for (const block of content.split(/(```[^\n]*\n[\s\S]*?```)/g)) {
    if (block.startsWith('```')) renderFence(block, section);
    else for (const paragraph of block.trim().split(/\n\s*\n/)) if (paragraph.trim()) renderParagraph(paragraph.trim(), section);
  }
  const topicDoodle = doodleForTopic(currentTopic.id);
  if (topicDoodle) {
    const doodleHost = document.createElement('div');
    doodleHost.innerHTML = topicDoodle;
    section.prepend(doodleHost.firstElementChild);
  }
  article.replaceChildren(section);
  const index = topics.indexOf(currentTopic);
  const pagination = document.createElement('nav');
  pagination.className = 'doc-pagination';
  pagination.setAttribute('aria-label', 'Adjacent topics');
  for (const [topic, direction] of [[topics[index - 1], 'Previous'], [topics[index + 1], 'Next']]) {
    if (!topic) continue;
    const link = document.createElement('a');
    link.href = `#${topic.id}`;
    link.className = `doc-pagination-${direction.toLowerCase()}`;
    link.innerHTML = `<span>${direction}</span><strong>${escapeHtml(topic.title)} ${direction === 'Next' ? icon('arrow') : ''}</strong>`;
    pagination.append(link);
  }
  article.append(pagination);
  document.querySelector('#doc-topic-name').textContent = currentTopic.title;
  document.title = `${currentTopic.title} - Crucible documentation`;
  copyStatus.textContent = '';
  document.querySelector('.doc-copy-fallback')?.remove();
  copyPage.innerHTML = `${icon('copy')}Copy page`;
  renderNavigation();
  revealCurrentTopicLink();
  renderOutline(section);
  section.addEventListener('api-ready', () => {
    renderOutline(section);
    if (requestedSection) document.getElementById(requestedSection)?.scrollIntoView();
  }, { once: true });
  if (requestedSection) {
    if (document.hidden) document.getElementById(requestedSection)?.scrollIntoView();
    else requestAnimationFrame(() => document.getElementById(requestedSection)?.scrollIntoView());
  } else if (focus) {
    article.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
    for (const animation of article.getAnimations()) animation.cancel();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      article.animate([{ opacity:0.6, transform:'translateY(6px)' }, { opacity:1, transform:'translateY(0)' }], { duration:170, easing:'cubic-bezier(.2,0,0,1)' });
    }
  }
}

copyPage.innerHTML = `${icon('copy')}Copy page`;
document.querySelector('#doc-topic-menu summary > :last-child').innerHTML = icon('chevron');
copyPage.addEventListener('click', () => currentTopic?.raw && copyText(copyPage, currentTopic.raw));
search.addEventListener('input', () => {
  if (search.value.trim()) {
    topicMenu.open = true;
    ensureAllTopicsLoaded().then(() => renderNavigation());
  }
  renderNavigation();
});
window.addEventListener('hashchange', () => { void openTopic(true); });
const openedWithoutAnchor = !location.hash;
void openTopic();
// openTopic writes #introduction into the address, and the browser then scrolls to that section when the page finishes loading, past the
// sidebar on a phone. A visit with no anchor starts at the top.
if (openedWithoutAnchor) addEventListener('load', () => scrollTo({ top: 0 }), { once: true });
