// The top bar and the footer every site page shares. A page carries this markup between site-chrome markers; run
// `node scripts/site-chrome.mjs` to rewrite them and `--check` to fail when a page differs (tests/site-chrome.test.js does).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CHROME_PAGES = ['index', 'install', 'pricing', 'docs', 'changelog', 'recipes', 'recipe-dolly-zoom', 'recipe-hdri-lighting', 'recipe-view-transform', 'recipe-cumulus-towers', 'marketplace', 'showcase', 'film', 'motion', 'nature', 'object', 'view2d', 'assets'];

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
  pricing: '/pricing',
  showcase: '/showcase',
};

// The browser bar colours, the light and dark site background from src/site-tokens.css, written the same in every page head.
export const THEME_COLOR_META = '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" /><meta name="theme-color" content="#111114" media="(prefers-color-scheme: dark)" />';
export const FONT_PRELOAD_META = '<link rel="preload" href="/fonts/plus-jakarta-sans-latin-3.woff2" as="font" type="font/woff2" crossorigin /><link rel="preload" href="/fonts/inter-latin-6.woff2" as="font" type="font/woff2" crossorigin />';
export const ANALYTICS_SCRIPT_TAG = '<script defer src="/analytics.js" data-cf-site="d25c310f7f5c46049586a2ddc0e57b03"></script>';

const THEME_COLOR_PAIR_PATTERN = /<meta name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"[^>]*>\s*<meta name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"[^>]*>/;

const NAV_LINKS = [
  { href: '/docs', label: 'Docs', wide: false },
  { href: '/recipes', label: 'Recipes', wide: true },
  { href: '/showcase', label: 'Showcase', wide: true },
  { href: '/marketplace', label: 'Marketplace', wide: true },
  { href: '/pricing', label: 'Pricing', wide: true },
  { href: '/changelog', label: 'Changelog', wide: true },
];

const FOOTER_COLUMNS = [
  {
    title: 'Crucible',
    links: [
      { href: '/docs', label: 'Docs' },
      { href: '/recipes', label: 'Recipes' },
      { href: '/showcase', label: 'Showcase' },
      { href: '/marketplace', label: 'Marketplace' },
      { href: '/pricing', label: 'Pricing' },
      { href: '/changelog', label: 'Changelog' },
      { href: '/install', label: 'Install' },
    ],
  },
  {
    title: 'CodePawl',
    links: [
      { href: 'https://codepawl.com/', label: 'Overview' },
      { href: 'https://codepawl.com/open-source', label: 'Open source' },
      { href: 'https://codepawl.com/licensing', label: 'Licensing' },
      { href: 'https://codepawl.com/updates', label: 'Updates' },
      { href: 'https://codepawl.com/privacy', label: 'Privacy' },
      { href: 'https://codepawl.com/terms', label: 'Terms' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { href: 'https://github.com/codepawl/crucible', label: 'GitHub' },
      { href: 'https://github.com/codepawl/crucible/discussions', label: 'Discussions' },
      { href: 'https://www.npmjs.com/package/@codepawlhq/crucible', label: 'npm' },
      { href: 'https://github.com/codepawl/crucible', label: 'Release commit', attrs: ' data-release-commit' },
      { href: '/license.txt', label: 'MIT license' },
      { href: '/logo.svg', label: 'Logo SVG', attrs: ' download' },
      { href: 'https://github.com/sponsors/codepawl', label: 'Sponsor' },
    ],
  },
  {
    title: 'Community',
    links: [
      { href: 'https://x.com/anxuanng', label: 'X (@anxuanng)' },
      { href: 'https://x.com/codepawl', label: 'X (@codepawl)' },
      { href: 'https://www.threads.com/@codepawl', label: 'Threads' },
      { href: 'https://www.youtube.com/@codepawlhq', label: 'YouTube' },
      { href: 'https://huggingface.co/codepawl', label: 'Hugging Face' },
      { href: 'https://www.linkedin.com/company/codepawl/', label: 'LinkedIn' },
    ],
  },
];

const BRAND = '<a class="brand" href="/" aria-label="Crucible home"><picture><source media="(prefers-color-scheme: dark)" srcset="/brand/crucible-mark-64-dark.webp"><img src="/brand/crucible-mark-64.webp" alt="" width="28" height="28" decoding="async"></picture>Crucible</a>';

export function renderHeader(pageName) {
  const current = CURRENT_LINK[pageName];
  const installHref = '/install';
  const installCurrent = installHref === current ? ' aria-current="page"' : '';
  const links = NAV_LINKS.map((link) => {
    const classAttribute = link.wide ? ' class="wide"' : '';
    const currentAttribute = link.href === current ? ' aria-current="page"' : '';
    return `    <a${classAttribute} href="${link.href}"${currentAttribute}>${link.label}</a>`;
  });
  return [
    '<header class="nav">',
    `  ${BRAND}`,
    '  <span class="version" data-release-version>Loading release</span>',
    '  <nav class="nav-links" aria-label="Site">',
    ...links,
    '    <a href="https://github.com/codepawl/crucible">GitHub</a>',
    `    <a class="button" href="${installHref}"${installCurrent}>Install</a>`,
    '  </nav>',
    '</header>',
  ].join('\n');
}

export function renderFooter() {
  const columns = FOOTER_COLUMNS.flatMap((column) => [
    `      <nav class="footer-col" aria-label="${column.title}">`,
    `        <span class="footer-title">${column.title}</span>`,
    ...column.links.map((link) => `        <a${link.attrs ?? ''} href="${link.href}">${link.label}</a>`),
    '      </nav>',
  ]);
  return [
    '<footer class="footer">',
    '  <div class="inner">',
    '    <div class="footer-grid">',
    ...columns,
    '    </div>',
    '    <div class="footer-colophon">',
    `      <p>${BRAND}</p>`,
    '      <p class="footer-note">by <a href="https://codepawl.com">CodePawl</a>, formerly 67js</p>',
    '    </div>',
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
  if (THEME_COLOR_PAIR_PATTERN.test(result)) {
    result = result.replace(THEME_COLOR_PAIR_PATTERN, THEME_COLOR_META);
  }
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
