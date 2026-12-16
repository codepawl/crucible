// The top bar and the footer every site page shares. A page carries this markup between site-chrome markers; run
// `node scripts/site-chrome.mjs` to rewrite them and `--check` to fail when a page differs (tests/site-chrome.test.js does).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CHROME_PAGES = ['index', 'install', 'docs', 'changelog', 'recipes', 'recipe-dolly-zoom', 'recipe-hdri-lighting', 'recipe-view-transform', 'recipe-cumulus-towers', 'marketplace', 'showcase', 'film', 'motion', 'nature', 'object', 'view2d', 'assets'];

// Full-screen viewer pages have no scroll area to end in, so they carry the top bar and no footer. Modeling scrolls and keeps its footer.
export const FOOTERLESS_PAGES = new Set(['film', 'motion', 'nature', 'object', 'view2d', 'assets']);

// The nav link a page marks as current. The home page marks none; a recipe page marks Recipes.
const CURRENT_LINK = {
  install: '/install',
  docs: '/docs',
  changelog: '/changelog',
  recipes: '/recipes',
  'recipe-dolly-zoom': '/recipes',
  'recipe-hdri-lighting': '/recipes',
  'recipe-view-transform': '/recipes',
  'recipe-cumulus-towers': '/recipes',
  marketplace: '/marketplace',
  showcase: '/showcase',
};

// The browser bar colours, the light and dark site background from src/site-tokens.css, written the same in every page head.
export const THEME_COLOR_META = '<meta name="theme-color" content="#f8f7f1" media="(prefers-color-scheme: light)" /><meta name="theme-color" content="#17161a" media="(prefers-color-scheme: dark)" />';
export const FONT_PRELOAD_META = '<link rel="preload" href="/fonts/plus-jakarta-sans-latin-3.woff2" as="font" type="font/woff2" crossorigin /><link rel="preload" href="/fonts/inter-latin-6.woff2" as="font" type="font/woff2" crossorigin />';
export const ANALYTICS_SCRIPT_TAG = '<script defer src="/analytics.js" data-cf-site="d25c310f7f5c46049586a2ddc0e57b03"></script>';

// Canonical 20x20 optical indicator paths (fill="currentColor", ~1.3px stroke weight).
const ICON_PATHS = {
  docs: '<path d="M5 3.2A2.2 2.2 0 0 0 2.8 5.4v9.8a2 2 0 0 0 2 2H16.6a.6.6 0 1 0 0-1.2H4.8a.8.8 0 1 1 0-1.6h11.8a.6.6 0 0 0 .6-.6V3.8a.6.6 0 0 0-.6-.6H5Zm0 1.2h11v8.8H4.8c-.3 0-.58.07-.8.2V5.4a1 1 0 0 1 1-1Z"/>',
  recipes: '<path d="M10 2.6a.6.6 0 0 1 .27.06l7 3.5a.6.6 0 0 1 0 1.08l-7 3.5a.6.6 0 0 1-.54 0l-7-3.5a.6.6 0 0 1 0-1.08l7-3.5a.6.6 0 0 1 .27-.06Zm0 1.27L4.34 6.7 10 9.53l5.66-2.83L10 3.87Zm-7.27 6.3a.6.6 0 0 1 .8-.27L10 13.13l6.47-3.23a.6.6 0 1 1 .54 1.08l-6.74 3.36a.6.6 0 0 1-.54 0l-6.74-3.36a.6.6 0 0 1-.26-.81Zm0 3.3a.6.6 0 0 1 .8-.27L10 16.43l6.47-3.23a.6.6 0 1 1 .54 1.08l-6.74 3.36a.6.6 0 0 1-.54 0l-6.74-3.36a.6.6 0 0 1-.26-.81Z"/>',
  showcase: '<path d="M3.8 3.6A1.8 1.8 0 0 0 2 5.4v9.2a1.8 1.8 0 0 0 1.8 1.8h12.4a1.8 1.8 0 0 0 1.8-1.8V5.4a1.8 1.8 0 0 0-1.8-1.8H3.8Zm0 1.2h12.4a.6.6 0 0 1 .6.6v6.95l-3.08-3.07a.6.6 0 0 0-.84 0l-2.38 2.37-2.68-2.67a.6.6 0 0 0-.84 0L3.2 12.75V5.4a.6.6 0 0 1 .6-.6Zm-.6 9.65 4.2-4.2 2.68 2.68a.6.6 0 0 0 .84 0l2.38-2.38 3.5 3.5v.55a.6.6 0 0 1-.6.6H3.8a.6.6 0 0 1-.6-.6v-.15ZM13.6 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>',
  marketplace: '<path d="M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z"/>',
  changelog: '<path d="M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 2.2c.33 0 .6.27.6.6v3.35l2.35 1.4a.6.6 0 1 1-.62 1.03l-2.64-1.58a.6.6 0 0 1-.29-.52V6.5c0-.33.27-.6.6-.6Z"/>',
  download: '<path d="M10 3a.6.6 0 0 1 .6.6v8.15l2.78-2.77a.6.6 0 1 1 .84.84l-3.8 3.8a.6.6 0 0 1-.84 0l-3.8-3.8a.6.6 0 0 1 .84-.84l2.78 2.77V3.6A.6.6 0 0 1 10 3ZM4.2 15.6a.6.6 0 0 1 .6-.6h10.4a.6.6 0 1 1 0 1.2H4.8a.6.6 0 0 1-.6-.6Z"/>',
  github: '<path d="M10 2.3a7.7 7.7 0 0 0-2.44 15.01c.38.07.52-.17.52-.37v-1.3c-2.14.47-2.59-1.03-2.59-1.03-.35-.89-.85-1.12-.85-1.12-.7-.48.05-.47.05-.47.77.05 1.18.8 1.18.8.69 1.18 1.8.84 2.24.64.07-.5.27-.84.49-1.03-1.71-.2-3.5-.86-3.5-3.8 0-.84.3-1.53.79-2.07-.08-.2-.34-.98.08-2.04 0 0 .65-.21 2.12.79a7.3 7.3 0 0 1 3.86 0c1.47-1 2.12-.79 2.12-.79.42 1.06.16 1.84.08 2.04.5.54.79 1.23.79 2.07 0 2.95-1.8 3.6-3.51 3.79.28.24.52.71.52 1.43v2.12c0 .2.14.44.53.37A7.7 7.7 0 0 0 10 2.3Z"/>',
  discussions: '<path d="M4.2 3.5A1.7 1.7 0 0 0 2.5 5.2v11.3a.6.6 0 0 0 1.02.42l2.63-2.62h9.65a1.7 1.7 0 0 0 1.7-1.7V5.2a1.7 1.7 0 0 0-1.7-1.7H4.2Zm0 1.2h11.6a.5.5 0 0 1 .5.5v7.4a.5.5 0 0 1-.5.5H5.9a.6.6 0 0 0-.42.18L3.7 15.05V5.2a.5.5 0 0 1 .5-.5Z"/>',
  npm: '<path d="M3.5 4.8A1.5 1.5 0 0 0 2 6.3v7.4a1.5 1.5 0 0 0 1.5 1.5h13a1.5 1.5 0 0 0 1.5-1.5V6.3a1.5 1.5 0 0 0-1.5-1.5h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v7.4a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3V6.3a.3.3 0 0 1 .3-.3Zm2.7 1.8a.6.6 0 0 0-.6.6v3.6a.6.6 0 1 0 1.2 0V9h2.6v3a.6.6 0 1 0 1.2 0V9h2.6v3a.6.6 0 1 0 1.2 0V8.4a.6.6 0 0 0-.6-.6H6.2Z"/>',
};

function icon(name) {
  return `<svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

const NAV_LINKS = [
  { name: 'docs', href: '/docs', label: 'Docs', wide: false },
  { name: 'recipes', href: '/recipes', label: 'Recipes', wide: true },
  { name: 'showcase', href: '/showcase', label: 'Showcase', wide: true },
  { name: 'marketplace', href: '/marketplace', label: 'Marketplace', wide: true },
  { name: 'changelog', href: '/changelog', label: 'Changelog', wide: true },
];

// The footer lists every page, because the phone top bar keeps only Docs, GitHub and Install.
const FOOTER_PAGE_LINKS = [
  { href: '/docs', label: 'Docs' },
  { href: '/recipes', label: 'Recipes' },
  { href: '/showcase', label: 'Showcase' },
  { href: '/marketplace', label: 'Marketplace' },
  { href: '/changelog', label: 'Changelog' },
];

const BRAND = '<a class="brand" href="/" aria-label="Crucible home"><picture><source media="(prefers-color-scheme: dark)" srcset="/brand/crucible-mark-64-dark.webp"><img src="/brand/crucible-mark-64.webp" alt="" width="28" height="28" decoding="async"></picture>Crucible</a>';

export function renderHeader(pageName) {
  const current = CURRENT_LINK[pageName];
  const installHref = '/install';
  const installCurrent = installHref === current ? ' aria-current="page"' : '';
  const links = NAV_LINKS.map((link) => {
    const classAttribute = link.wide ? ' class="wide"' : '';
    const currentAttribute = link.href === current ? ' aria-current="page"' : '';
    return `    <a${classAttribute} href="${link.href}"${currentAttribute}>${icon(link.name)}${link.label}</a>`;
  });
  return [
    '<header class="nav">',
    `  ${BRAND}`,
    '  <span class="version" data-release-version>Loading release</span>',
    '  <nav class="nav-links" aria-label="Site">',
    ...links,
    `    <a href="https://github.com/codepawl/crucible" aria-label="GitHub">${icon('github')}<span class="wide">GitHub</span></a>`,
    `    <a class="button" href="${installHref}"${installCurrent}>${icon('download')}Install</a>`,
    '  </nav>',
    '</header>',
  ].join('\n');
}

export function renderFooter() {
  return [
    '<footer class="footer">',
    '  <div class="inner">',
    `    <p>${BRAND}</p>`,
    '    <p>by <a href="https://codepawl.com">CodePawl</a>, formerly 67js</p>',
    '    <nav aria-label="Site pages">',
    ...FOOTER_PAGE_LINKS.map((link) => `      <a href="${link.href}">${link.label}</a>`),
    '    </nav>',
    '    <nav aria-label="Project links">',
    `      <a href="https://github.com/codepawl/crucible">${icon('github')}GitHub</a>`,
    `      <a href="https://github.com/codepawl/crucible/discussions">${icon('discussions')}Discussions</a>`,
    `      <a href="https://www.npmjs.com/package/@codepawlhq/crucible">${icon('npm')}npm</a>`,
    '      <a data-release-commit href="https://github.com/codepawl/crucible">Release commit</a>',
    '      <a href="/license.txt">MIT license</a>',
      '      <a href="/logo.svg" download>Logo SVG</a>',
      '      <a href="https://github.com/sponsors/codepawl">Sponsor</a>',
      '    </nav>',
      '    <nav aria-label="Social links">',
      '      <a href="https://x.com/anxuanng">X (@anxuanng)</a>',
      '      <a href="https://x.com/codepawl">X (@codepawl)</a>',
      '      <a href="https://www.threads.com/@codepawl">Threads</a>',
      '      <a href="https://www.youtube.com/@codepawlhq">YouTube</a>',
      '      <a href="https://huggingface.co/codepawl">Hugging Face</a>',
      '      <a href="https://www.linkedin.com/company/codepawl/">LinkedIn</a>',
      '    </nav>',
      '  </div>',
      '</footer>',
  ].join('\n');
}

const REGIONS = {
  header: { pattern: /<!-- site-chrome:header -->[\s\S]*?<!-- \/site-chrome:header -->/, render: renderHeader },
  footer: { pattern: /<!-- site-chrome:footer -->[\s\S]*?<!-- \/site-chrome:footer -->/, render: renderFooter },
};

// Returns the page source with its marked header and footer regions, font preloads and analytics script rewritten.
export function applyChrome(source, pageName) {
  let result = source;
  if (result.includes(THEME_COLOR_META) && !result.includes(FONT_PRELOAD_META)) {
    result = result.replace(THEME_COLOR_META, `${THEME_COLOR_META}\n    ${FONT_PRELOAD_META}`);
  }
  result = result.replace(/\n?[ \t]*<script defer src="\/analytics\.js"[^>]*><\/script>/g, '');
  if (result.includes('</head>')) {
    result = result.replace('</head>', `  ${ANALYTICS_SCRIPT_TAG}\n  </head>`);
  }
  for (const [part, { pattern, render }] of Object.entries(REGIONS)) {
    if (part === 'footer' && FOOTERLESS_PAGES.has(pageName)) {
      if (pattern.test(result)) throw new Error(`${pageName}.html is a full-screen viewer and carries no footer. Remove its site-chrome:footer markers.`);
      continue;
    }
    if (!pattern.test(result)) {
      throw new Error(`${pageName}.html has no site-chrome:${part} markers. Wrap its ${part} in <!-- site-chrome:${part} --> and <!-- /site-chrome:${part} -->.`);
    }
    result = result.replace(pattern, () => `<!-- site-chrome:${part} -->\n${render(pageName)}\n<!-- /site-chrome:${part} -->`);
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  let stale = 0;
  for (const pageName of CHROME_PAGES) {
    const file = new URL(`../site/${pageName}.html`, import.meta.url);
    const before = readFileSync(file, 'utf8');
    const after = applyChrome(before, pageName);
    if (before === after) continue;
    stale += 1;
    if (checkOnly) console.error(`site/${pageName}.html differs from the shared top bar or footer. Run: node scripts/site-chrome.mjs`);
    else writeFileSync(file, after);
  }
  if (checkOnly && stale) process.exit(1);
  console.log(checkOnly ? 'site chrome clean' : `site chrome written to ${stale} page(s)`);
}
