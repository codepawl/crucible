// The top bar and the footer every site page shares. A page carries this markup between site-chrome markers; run
// `node scripts/site-chrome.mjs` to rewrite them and `--check` to fail when a page differs (tests/site-chrome.test.js does).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MCP_GUIDE_PATH, STUDIO_URL } from '../src/studio-links.js';

export const CHROME_PAGES = ['index', 'docs', 'changelog', 'recipes', 'recipe-dolly-zoom', 'recipe-hdri-lighting', 'recipe-view-transform', 'recipe-cumulus-towers', 'marketplace', 'showcase', 'film', 'motion', 'nature', 'object', 'view2d', 'assets'];

// Full-screen viewer pages have no scroll area to end in, so they carry the top bar and no footer. Modeling scrolls and keeps its footer.
export const FOOTERLESS_PAGES = new Set(['film', 'motion', 'nature', 'object', 'view2d', 'assets']);

// The nav link a page marks as current. Pages with no nav link (home, recipes, marketplace) mark none.
const CURRENT_LINK = {
  docs: '/docs',
  changelog: '/changelog',
  showcase: '/showcase',
};

// The browser bar colours, the light and dark site background from src/site-tokens.css, written the same in every page head.
export const THEME_COLOR_META = '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" /><meta name="theme-color" content="#111114" media="(prefers-color-scheme: dark)" />';
export const FONT_PRELOAD_META = '<link rel="preload" href="/fonts/plus-jakarta-sans-latin-3.woff2" as="font" type="font/woff2" crossorigin /><link rel="preload" href="/fonts/inter-latin-6.woff2" as="font" type="font/woff2" crossorigin />';
export const ANALYTICS_SCRIPT_TAG = '<script defer src="/analytics.js" data-cf-site="d25c310f7f5c46049586a2ddc0e57b03"></script>';

const THEME_COLOR_PAIR_PATTERN = /<meta name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"[^>]*>\s*<meta name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"[^>]*>/;

const NAV_LINKS = [
  { href: '/docs', label: 'Docs', wide: false },
  { href: '/showcase', label: 'Showcase', wide: true },
  { href: '/changelog', label: 'Changelog', wide: true },
];

const FOOTER_COLUMNS = [
  {
    title: 'Crucible',
    links: [
      { href: '/docs', label: 'Docs' },
      { href: '/recipes', label: 'Recipes' },
      { href: '/showcase', label: 'Showcase' },
      { href: '/changelog', label: 'Changelog' },
    ],
  },
  {
    title: 'CodePawl',
    links: [
      { href: 'https://codepawl.com/', label: 'Overview' },
      { href: 'https://codepawl.com/open-source', label: 'Open source' },
      { href: 'https://codepawl.com/licensing', label: 'Licensing' },
      { href: 'https://codepawl.com/updates', label: 'Updates' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { href: 'https://github.com/codepawl/crucible', label: 'GitHub' },
      { href: MCP_GUIDE_PATH, label: 'MCP setup' },
      { href: 'https://github.com/codepawl/crucible/discussions', label: 'Discussions' },
      { href: 'https://www.npmjs.com/package/@codepawlhq/crucible', label: 'npm' },
      { href: 'https://github.com/codepawl/crucible', label: 'Release commit', attrs: ' data-release-commit' },
      { href: 'https://github.com/sponsors/codepawl', label: 'Sponsor' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { href: '/license.txt', label: 'MIT license' },
      { href: '/logo.svg', label: 'Logo SVG', attrs: ' download' },
      { href: 'https://codepawl.com/privacy', label: 'Privacy' },
      { href: 'https://codepawl.com/terms', label: 'Terms' },
      { href: 'https://codepawl.com/security', label: 'Security' },
    ],
  },
];

const SOCIAL_LINKS = [
  { href: 'https://x.com/codepawl', label: 'X (@codepawl)', path: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z' },
  { href: 'https://www.threads.com/@codepawl', label: 'Threads', path: 'M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z' },
  { href: 'https://www.youtube.com/@codepawlhq', label: 'YouTube', path: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z' },
  { href: 'https://github.com/codepawl/crucible', label: 'GitHub', path: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12' },
  { href: 'https://www.linkedin.com/company/codepawl/', label: 'LinkedIn', path: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z' },
];

const BRAND = '<a class="brand" href="/" aria-label="Crucible home"><picture><source media="(prefers-color-scheme: dark)" srcset="/brand/crucible-mark-64-dark.webp"><img src="/brand/crucible-mark-64.webp" alt="" width="20" height="20" decoding="async"></picture>Crucible</a>';

// The CodePawl account button (accounts.codepawl.com/widget.js), the same avatar, menu and Account dialog as
// codepawl.com and Crucible Studio. Until the script runs, and when it cannot, the slot holds a plain sign-in link;
// once it runs, its own Sign in link comes back to the page the person is on.
export const ACCOUNT_WIDGET = 'https://accounts.codepawl.com/widget.js';
export const ACCOUNT_SIGN_IN = 'https://accounts.codepawl.com/sign-in?return_to=https%3A%2F%2Fcrucible.codepawl.com%2F';
const ACCOUNT_SLOT = `    <div class="site-account" data-codepawl-account><a class="site-account-fallback" href="${ACCOUNT_SIGN_IN}">Sign in</a></div>`;

// Below 820 px the page links fold into this menu so the top bar keeps one row; the footer repeats them too.
function renderNavMenu(current) {
  const items = [...NAV_LINKS, { href: 'https://github.com/codepawl/crucible', label: 'GitHub' }].map((link) => {
    const currentAttribute = link.href === current ? ' aria-current="page"' : '';
    return `<a href="${link.href}"${currentAttribute}>${link.label}</a>`;
  });
  return [
    '    <details class="nav-menu" data-nav-menu>',
    '      <summary><span class="nav-menu-label">Menu</span><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 6.5h13M3.5 13.5h13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></summary>',
    `      <div class="nav-menu-panel">${items.join('')}</div>`,
    '    </details>',
  ].join('\n');
}

export function renderHeader(pageName) {
  const current = CURRENT_LINK[pageName];
  const links = NAV_LINKS.map((link) => {
    const classAttribute = link.wide ? ' class="wide"' : '';
    const currentAttribute = link.href === current ? ' aria-current="page"' : '';
    return `    <a${classAttribute} href="${link.href}"${currentAttribute}>${link.label}</a>`;
  });
  return [
    '<header class="nav">',
    `  ${BRAND}`,
    '  <nav class="nav-links" aria-label="Site">',
    ...links,
    '    <a class="github" href="https://github.com/codepawl/crucible">GitHub</a>',
    renderNavMenu(current),
    ACCOUNT_SLOT,
    `    <a class="button" href="${STUDIO_URL}">Open Studio</a>`,
    '  </nav>',
    `  <script type="module" src="${ACCOUNT_WIDGET}"></script>`,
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
  const socials = SOCIAL_LINKS.map(
    (item) => `        <a href="${item.href}" aria-label="${item.label}" title="${item.label}"><svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${item.path}"/></svg></a>`,
  );
  return [
    '<footer class="footer">',
    '  <div class="inner">',
    '    <div class="footer-grid">',
    ...columns,
    '    </div>',
    '    <div class="footer-colophon">',
    '      <nav class="footer-social" aria-label="Social">',
    ...socials,
    '      </nav>',
    '      <p class="footer-note">CodePawl © 2026, formerly 67js</p>',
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
