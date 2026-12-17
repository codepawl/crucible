// Install wizard and early-access download flow for crucible.codepawl.com/install.
export const ACCOUNTS_ORIGIN = 'https://accounts.codepawl.com';
export const USE_CASE_LIMIT = 1000;

const EARLY_ACCESS_STATUSES = ['approved', 'pending', 'rejected', 'none'];
const INSTALL_MODES = ['desktop', 'mcp'];
const PLATFORM_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
const PLATFORM_LABELS = { macos: 'macOS', windows: 'Windows', linux: 'Linux', other: 'Other' };
const PLATFORM_DESCRIPTIONS = {
  macos: 'Apple silicon or Intel',
  windows: 'Windows 10 / 11 (x64)',
  linux: 'AppImage or .deb',
  other: 'Browser or other OS',
};
const USE_CASE_STARTERS = [
  'Product renders',
  '3D explainer videos',
  'Game assets and worlds',
  'Interactive web scenes',
];
const PACKAGE_COMMANDS = { npm: 'npm install', pnpm: 'pnpm add', yarn: 'yarn add', bun: 'bun add' };
const MCP_SERVER_COMMAND = 'npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192';
const MCP_CLIENT_CONFIG = `{
  "mcpServers": {
    "crucible": {
      "command": "npx",
      "args": ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "192"]
    }
  }
}`;
const FILE_NAME_PATTERN = /^crucible-studio-[0-9A-Za-z._-]{1,80}$/;
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const SVG_NS = 'http://www.w3.org/2000/svg';

const DEFAULT_DESKTOP_RELEASE = {
  version: '0.2.1',
  downloads: [
    {
      platform: 'windows',
      architecture: 'x64',
      format: 'exe',
      file: 'crucible-studio-0.2.1-win-x64.exe',
      sha256: '0c6266d8bec4998aef28f0d75705ef42c92b6f9efb5f873a304c649baf4887be',
      bytes: 217022648,
    },
    {
      platform: 'macos',
      architecture: 'arm64',
      format: 'dmg',
      file: 'crucible-studio-0.2.1-mac-arm64.dmg',
      sha256: '5143c3f4413c8808e929976b832bbbe6331645c39033651dff8547d3b0199d85',
      bytes: 224340715,
    },
    {
      platform: 'macos',
      architecture: 'x64',
      format: 'dmg',
      file: 'crucible-studio-0.2.1-mac-x64.dmg',
      sha256: '7c1f7747c9c41e29f8e348e5d3c5267e91a5537669b71f1eb1be9f75915c2b93',
      bytes: 231645412,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'AppImage',
      file: 'crucible-studio-0.2.1-linux-x86_64.AppImage',
      sha256: '84719a8814224522fa120f2b3fbcf5c13cada0b00380cbd84b326a7e58ec47c9',
      bytes: 230574921,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'deb',
      file: 'crucible-studio-0.2.1-linux-amd64.deb',
      sha256: '84a1ad7ee3e93616449c4f4bc120b18452121fad5d2d95f671f365c078547feb',
      bytes: 197779960,
    },
  ],
};

let turnstilePromise = null;

export function parseEarlyAccessStatus(value) {
  return EARLY_ACCESS_STATUSES.includes(value) ? value : undefined;
}

export function statusHintFromSearch(search) {
  return parseEarlyAccessStatus(new URLSearchParams(search).get('early-access'));
}

export function refFromSearch(search) {
  const value = new URLSearchParams(search).get('ref')?.toLowerCase();
  return value && /^[a-z0-9-]{1,32}$/.test(value) ? value : undefined;
}

export function modeFromLocation(search, hash) {
  const params = new URLSearchParams(search);
  const queryMode = params.get('mode')?.toLowerCase();
  if (INSTALL_MODES.includes(queryMode)) return queryMode;
  const cleanHash = String(hash ?? '').replace(/^#/, '').toLowerCase();
  if (cleanHash === 'mcp') return 'mcp';
  if (cleanHash === 'desktop') return 'desktop';
  if (params.has('early-access')) return 'desktop';
  return undefined;
}

/** Redirects legacy /#install, /#desktop, /#mcp, and early-access return links on the home page to /install. */
export function legacyInstallRedirectUrl(locationLike) {
  if (!locationLike) return null;
  const pathname = locationLike.pathname ?? '/';
  if (pathname !== '/' && pathname !== '/index.html') return null;
  const cleanHash = String(locationLike.hash ?? '').replace(/^#/, '').toLowerCase();
  const params = new URLSearchParams(locationLike.search ?? '');
  const legacyHash = cleanHash === 'install' || cleanHash === 'desktop' || cleanHash === 'mcp';
  const legacyQuery = params.has('early-access') || INSTALL_MODES.includes(params.get('mode')?.toLowerCase());
  if (!legacyHash && !legacyQuery) return null;

  const nextParams = new URLSearchParams();
  if (cleanHash === 'mcp' || params.get('mode')?.toLowerCase() === 'mcp') {
    nextParams.set('mode', 'mcp');
  } else if (cleanHash === 'desktop' || params.get('mode')?.toLowerCase() === 'desktop') {
    nextParams.set('mode', 'desktop');
  }
  const statusHint = statusHintFromSearch(locationLike.search ?? '');
  if (statusHint) nextParams.set('early-access', statusHint);
  const refTag = refFromSearch(locationLike.search ?? '');
  if (refTag) nextParams.set('ref', refTag);

  const query = nextParams.toString();
  return query ? `/install?${query}` : '/install';
}

export function detectDesktopPlatform(browser) {
  const raw = `${browser?.userAgentData?.platform ?? ''} ${browser?.platform ?? ''} ${browser?.userAgent ?? ''}`.toLowerCase();
  if (/iphone|ipad|ipod|android/.test(raw)) return undefined;
  if (/mac/.test(raw)) return 'macos';
  if (/win/.test(raw)) return 'windows';
  if (/linux|x11/.test(raw)) return 'linux';
  return undefined;
}

export function parseDesktopRelease(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(value.version)) return null;
  if (!Array.isArray(value.downloads)) return null;
  const downloads = [];
  for (const entry of value.downloads) {
    if (!entry || typeof entry !== 'object') continue;
    const { platform, architecture, format, file, sha256, bytes } = entry;
    if (!Object.hasOwn(PLATFORM_NAMES, platform)) continue;
    if (architecture !== 'x64' && architecture !== 'arm64') continue;
    if (!['exe', 'dmg', 'AppImage', 'deb'].includes(format)) continue;
    if (typeof file !== 'string' || !FILE_NAME_PATTERN.test(file) || !file.startsWith(`crucible-studio-${value.version}-`)) continue;
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) continue;
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0) continue;
    downloads.push({ platform, architecture, format, version: value.version, file, sha256, bytes });
  }
  return downloads.length ? { version: value.version, downloads } : null;
}

export function recommendedDesktopDownload(downloads, browser) {
  const platform = detectDesktopPlatform(browser);
  if (platform === 'windows') return downloads.find((item) => item.platform === 'windows');
  if (platform === 'macos') return downloads.find((item) => item.platform === 'macos' && item.architecture === 'arm64');
  if (platform === 'linux') return downloads.find((item) => item.platform === 'linux' && item.format === 'AppImage');
  return undefined;
}

export function desktopDownloadLabel(download) {
  if (download.platform === 'windows') return 'Windows, x64';
  if (download.platform === 'macos') return download.architecture === 'arm64' ? 'macOS, Apple silicon' : 'macOS, Intel';
  return download.format === 'deb' ? 'Linux (.deb)' : 'Linux (AppImage)';
}

export function formatBytesMb(bytes) {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

export function landingReturnUrl(pageUrl, refTag) {
  const page = new URL(pageUrl);
  const landing = new URL('/install', page.origin);
  landing.searchParams.set('mode', 'desktop');
  if (refTag) landing.searchParams.set('ref', refTag);
  return landing.href;
}

export const STUDIO_DOWNLOAD_ORIGIN = 'https://studio.codepawl.com';

export function desktopDownloadHref(download, pageUrl, refTag, accountsOrigin = ACCOUNTS_ORIGIN, directDownload = false) {
  if (directDownload) {
    const directUrl = new URL(`/get/${download.version}/${download.file}`, STUDIO_DOWNLOAD_ORIGIN);
    if (refTag) directUrl.searchParams.set('ref', refTag);
    return directUrl.href;
  }
  const url = new URL(`/download/crucible-studio/${download.version}/${download.file}`, accountsOrigin);
  url.searchParams.set('return_to', landingReturnUrl(pageUrl, refTag));
  if (refTag) url.searchParams.set('ref', refTag);
  return url.href;
}

export function isTrustedCodePawlOrigin(origin) {
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'https:' && (parsed.hostname === 'codepawl.com' || parsed.hostname.endsWith('.codepawl.com'));
  } catch {
    return false;
  }
}

export function desktopSignInUrl(pageUrl, refTag, accountsOrigin = ACCOUNTS_ORIGIN) {
  return `${accountsOrigin}/sign-in?return_to=${encodeURIComponent(landingReturnUrl(pageUrl, refTag))}`;
}

async function fetchEarlyAccessSession(fetcher, accountsOrigin) {
  try {
    const response = await fetcher(`${accountsOrigin}/api/session`, { credentials: 'include' });
    if (!response.ok) return { status: 'none', earlyAccessOpen: false };
    const body = await response.json();
    const earlyAccessOpen = body?.earlyAccessOpen === true;
    const email = body?.signedIn === true && typeof body?.user?.email === 'string' && body.user.email ? body.user.email : undefined;
    if (earlyAccessOpen) {
      return email ? { status: 'approved', earlyAccessOpen: true, maskedEmail: email } : { status: 'approved', earlyAccessOpen: true };
    }
    const status = body?.signedIn === true ? parseEarlyAccessStatus(body?.user?.earlyAccess) : undefined;
    if (!status) return { status: 'none', earlyAccessOpen: false };
    return email ? { status, earlyAccessOpen: false, maskedEmail: email } : { status, earlyAccessOpen: false };
  } catch {
    return { status: 'none', earlyAccessOpen: false };
  }
}

async function fetchTurnstileKey(fetcher, accountsOrigin) {
  try {
    const response = await fetcher(`${accountsOrigin}/api/early-access/config`, { credentials: 'omit' });
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body?.turnstileSiteKey === 'string' && body.turnstileSiteKey ? body.turnstileSiteKey : null;
  } catch {
    return null;
  }
}

async function submitEarlyAccessRequest(payload, fetcher, accountsOrigin) {
  let response;
  try {
    response = await fetcher(`${accountsOrigin}/api/early-access`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { kind: 'failed' };
  }
  if (response.ok) return { kind: 'received' };
  if (response.status === 429) return { kind: 'rate-limited' };
  if (response.status === 400) {
    try {
      const body = await response.json();
      return { kind: 'invalid', field: typeof body?.field === 'string' ? body.field : undefined };
    } catch {
      return { kind: 'invalid' };
    }
  }
  return { kind: 'failed' };
}

function problemMessageFor(result) {
  if (result.kind === 'rate-limited') return 'Too many requests from this network. Try again in an hour.';
  if (result.kind === 'failed') return 'Could not reach CodePawl. Try again in a minute.';
  if (result.field === 'email') return 'Check the email address and send again.';
  if (result.field === 'useCase') return `Tell us what you make in 1 to ${USE_CASE_LIMIT.toLocaleString('en')} characters.`;
  if (result.field === 'turnstileToken') return 'Finish the check above the button, then send again.';
  return 'Something in the form did not go through. Check it and send again.';
}

function loadTurnstileApi() {
  if (turnstilePromise) return turnstilePromise;
  turnstilePromise = new Promise((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not start')));
    script.onerror = () => {
      turnstilePromise = null;
      reject(new Error('Turnstile could not load'));
    };
    document.head.append(script);
  });
  return turnstilePromise;
}

function clearElement(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICON_SHAPES = {
  desktop: [['rect', { x: 3, y: 4, width: 18, height: 12, rx: 2 }], ['path', { d: 'M8 20h8M12 16v4' }]],
  mcp: [
    ['rect', { x: 5, y: 5, width: 14, height: 14, rx: 2 }],
    ['rect', { x: 9, y: 9, width: 6, height: 6, rx: 1 }],
    ['path', { d: 'M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3' }],
  ],
  arrowRight: [['path', { d: 'M5 12h14m-6-6 6 6-6 6' }]],
  arrowLeft: [['path', { d: 'M19 12H5m6 6-6-6 6-6' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  download: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['path', { d: 'M7 10l5 5 5-5' }], ['path', { d: 'M12 15V3' }]],
  mail: [['rect', { x: 2, y: 4, width: 20, height: 16, rx: 2 }], ['path', { d: 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7' }]],
  clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
  docs: [['path', { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20' }]],
  copy: [
    ['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }],
    ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
  ],
  chevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
  shield: [
    ['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }],
    ['path', { d: 'm9 12 2 2 4-4' }],
  ],
  cube: [
    ['path', { d: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' }],
    ['path', { d: 'M3.27 6.96 12 12.01l8.73-5.05M12 22.08V12' }],
  ],
  package: [
    ['path', { d: 'M16.5 9.4 7.55 4.24' }],
    ['path', { d: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z' }],
    ['path', { d: 'M3.29 7 12 12l8.71-5M12 22V12' }],
  ],
  terminal: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'm7 9 3 3-3 3M13 15h4' }],
  ],
  braces: [
    ['path', { d: 'M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1' }],
  ],
  macos: [['path', { d: 'M16.5 13.2c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7s-1.6-.7-2.6-.7c-1.3 0-2.6.8-3.3 2-1.4 2.5-.4 6.1 1 8.1.7 1 1.5 2.1 2.5 2 1 0 1.4-.6 2.6-.6s1.6.6 2.6.6c1.1 0 1.8-1 2.4-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.1-.8-2.1-3.1ZM14.4 6.5c.6-.7 1-1.6.8-2.5-.8 0-1.8.5-2.3 1.2-.5.6-.9 1.5-.8 2.4.9.1 1.8-.4 2.3-1.1Z' }]],
  windows: [['path', { d: 'M3 5.5 11 4.3v7.2H3V5.5Zm9.5-1.4L21 3v8.5h-8.5V4.1ZM3 12.5h8v7.2L3 18.5v-6Zm9.5 0H21V21l-8.5-1.1v-7.4Z' }]],
  linux: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'm7 9 3 3-3 3M13 15h4' }],
  ],
  other: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18' }]],
};

function createIcon(name, className = 'icon') {
  const createNs = document.createElementNS ? (tag) => document.createElementNS(SVG_NS, tag) : (tag) => document.createElement(tag);
  const svg = createNs('svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  for (const [tag, attributes] of ICON_SHAPES[name] ?? []) {
    const shape = createNs(tag);
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, String(value));
    svg.append(shape);
  }
  return svg;
}

function trackSiteEvent(eventName, properties) {
  if (typeof window !== 'undefined' && typeof window.__codepawlTrack === 'function') {
    window.__codepawlTrack(eventName, properties);
  }
}

function buildDownloadsView(release, pageUrl, refTag, browser, accountsOrigin, directDownload = false) {
  const wrapper = createElement('div', 'desktop-downloads');
  const controls = createElement('div', 'desktop-download-controls');
  const recommended = recommendedDesktopDownload(release.downloads, browser);

  if (recommended) {
    const primary = createElement('a', 'button');
    primary.href = desktopDownloadHref(recommended, pageUrl, refTag, accountsOrigin, directDownload);
    primary.addEventListener('click', () => {
      trackSiteEvent('studio_download_clicked', {
        platform: recommended.platform,
        version: recommended.version,
        ref: refTag ?? 'none',
        direct: directDownload,
      });
    });
    primary.append(createIcon('download', 'icon'), createElement('span', null, `Download for ${PLATFORM_NAMES[recommended.platform]}`));
    controls.append(primary);
  }

  const pickerToggle = createElement('button', recommended ? 'button quiet desktop-picker-toggle' : 'button desktop-picker-toggle');
  pickerToggle.type = 'button';
  pickerToggle.dataset.pickerToggle = 'downloads';
  pickerToggle.setAttribute('aria-expanded', String(!recommended));
  pickerToggle.setAttribute('aria-controls', 'desktop-picker-panel');
  pickerToggle.append(
    createElement('span', null, recommended ? 'Other downloads' : 'Choose a download'),
    createIcon('chevronDown', 'icon desktop-chevron'),
  );
  controls.append(pickerToggle);
  wrapper.append(controls);

  const optionsList = createElement('div', 'desktop-picker-list');
  optionsList.id = 'desktop-picker-panel';
  optionsList.hidden = Boolean(recommended);
  for (const download of release.downloads) {
    const link = createElement('a', 'desktop-picker-item');
    link.href = desktopDownloadHref(download, pageUrl, refTag, accountsOrigin, directDownload);
    link.addEventListener('click', () => {
      trackSiteEvent('studio_download_clicked', {
        platform: download.platform,
        version: download.version,
        ref: refTag ?? 'none',
        direct: directDownload,
      });
    });
    const labelWrap = createElement('span', 'desktop-picker-label');
    labelWrap.append(createIcon(download.platform, 'icon desktop-platform-icon'), createElement('span', null, desktopDownloadLabel(download)));
    const metaWrap = createElement('span', 'desktop-picker-meta');
    metaWrap.append(createElement('span', 'desktop-file-size', formatBytesMb(download.bytes)), createIcon('download', 'icon desktop-item-download'));
    link.append(labelWrap, metaWrap);
    optionsList.append(link);
  }
  const setPickerOpen = (open) => {
    optionsList.hidden = !open;
    pickerToggle.setAttribute('aria-expanded', String(open));
  };
  pickerToggle.addEventListener('click', () => {
    setPickerOpen(optionsList.hidden);
  });
  const handlePickerEscape = (event) => {
    if (event.key === 'Escape' && !optionsList.hidden) {
      setPickerOpen(false);
      pickerToggle.focus();
    }
  };
  pickerToggle.addEventListener('keydown', handlePickerEscape);
  optionsList.addEventListener('keydown', handlePickerEscape);
  wrapper.append(optionsList);

  const metaText = recommended ? `Version ${release.version}, ${formatBytesMb(recommended.bytes)}` : `Version ${release.version}`;
  wrapper.append(createElement('p', 'desktop-meta', metaText));

  const checksums = createElement('details', 'desktop-checksums');
  const checksumSummary = createElement('summary', 'desktop-checksums-summary');
  checksumSummary.append(
    createIcon('shield', 'icon'),
    createElement('span', null, 'SHA-256 checksums'),
    createIcon('chevronDown', 'icon desktop-chevron'),
  );
  checksums.append(checksumSummary);
  const list = createElement('dl', 'desktop-checksum-list');
  for (const download of release.downloads) {
    const row = createElement('div', 'desktop-checksum-row');
    const dt = createElement('dt', 'desktop-checksum-label');
    dt.append(createIcon(download.platform, 'icon desktop-platform-icon'), createElement('span', null, desktopDownloadLabel(download)));
    row.append(dt);
    const dd = createElement('dd');
    dd.append(createElement('code', null, download.sha256));
    row.append(dd);
    list.append(row);
  }
  checksums.append(list);
  wrapper.append(checksums);
  return wrapper;
}

function linkFieldError(input, shown) {
  const errorId = input.dataset?.error;
  if (!errorId) return;
  const ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
  else input.removeAttribute('aria-describedby');
}

function setFieldInvalid(input, errorNode, invalid) {
  input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
  input.classList?.toggle('user-invalid-fallback', invalid);
  linkFieldError(input, invalid);
  if (errorNode) errorNode.classList?.toggle('is-visible', invalid);
}

function runDirectionalUpdate(root, direction, updateDom) {
  const reducedMotion = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startTransition = root.startViewTransition?.bind(root);
  if (!reducedMotion && direction && typeof startTransition === 'function') {
    try {
      startTransition({ update: updateDom, types: [direction] });
      return true;
    } catch {
      updateDom();
      return false;
    }
  }
  updateDom();
  return false;
}

function makeCopyButton(getText, label) {
  const button = createElement('button', 'wizard-copy');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.append(createIcon('copy', 'icon copy-mark'));
  button.append(createIcon('check', 'icon done-mark'));
  button.addEventListener('click', async () => {
    const text = getText();
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in non-secure contexts; button feedback still confirms selection.
    }
    button.classList?.add('copied');
    setTimeout(() => button.classList?.remove('copied'), 1400);
  });
  return button;
}

/** Interactive centered install and early-access wizard for site/install.html. */
export function initInstallWizard(root = document, options = {}) {
  const stage = root.querySelector('[data-wizard-stage]');
  if (!stage) return null;

  const progressTrack = root.querySelector('[data-wizard-progress]');
  const progressFill = root.querySelector('[data-wizard-progress-fill]');
  const signInHeader = root.querySelector('[data-wizard-signin]');
  const announcer = root.querySelector('[data-wizard-announcer]');

  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const browser = options.navigator ?? globalThis.navigator;
  const pageLocation = options.location ?? globalThis.location;
  const accountsOrigin = options.accountsOrigin ?? ACCOUNTS_ORIGIN;
  const refTag = refFromSearch(pageLocation?.search ?? '');
  const initialMode = modeFromLocation(pageLocation?.search ?? '', pageLocation?.hash ?? '');
  const isMac = detectDesktopPlatform(browser) === 'macos';

  const state = {
    step: initialMode === 'mcp' ? 'mcp' : initialMode === 'desktop' ? 'loading' : 'choose',
    initialAutoRoute: initialMode !== 'mcp',
    release: parseDesktopRelease(DEFAULT_DESKTOP_RELEASE),
    npmInstallCommand: 'npm i @codepawlhq/crucible',
    packageManager: 'npm',
    status: statusHintFromSearch(pageLocation?.search ?? '') ?? 'loading',
    maskedEmail: undefined,
    turnstileKey: null,
    platform: detectDesktopPlatform(browser) ?? 'macos',
    useCase: '',
    email: '',
  };

  let advanceTimer = null;

  const announce = (text) => {
    if (announcer) announcer.textContent = text;
  };

  const syncChrome = () => {
    if (signInHeader) {
      signInHeader.href = desktopSignInUrl(pageLocation.href, refTag, accountsOrigin);
      signInHeader.hidden = Boolean(state.maskedEmail) || state.status === 'approved' || state.step === 'pending';
    }
    const desktopSteps = { os: 1, useCase: 2, email: 3 };
    const stepNumber = desktopSteps[state.step] ?? 0;
    if (progressTrack && progressFill) {
      progressTrack.hidden = stepNumber === 0;
      progressFill.style.transform = `scaleX(${stepNumber / 3})`;
    }
  };

  const desktopEntryStep = () => {
    if (state.status === 'approved') return 'downloads';
    if (state.status === 'pending') return 'pending';
    if (state.status === 'rejected') return 'rejected';
    return 'os';
  };

  const goTo = (nextStep, direction = 'forward') => {
    clearTimeout(advanceTimer);
    state.initialAutoRoute = false;
    state.step = nextStep;
    const usedViewTransition = runDirectionalUpdate(root, direction, () => {
      render();
    });
    if (!usedViewTransition && direction && stage.firstChild?.classList) {
      stage.firstChild.classList.add(direction === 'backward' ? 'is-entering-backward' : 'is-entering-forward');
    }
  };

  const buildStepHead = ({ count, iconName, iconTone, title, lede }) => {
    const head = createElement('div', 'wizard-head');
    if (count) head.append(createElement('p', 'wizard-step-count', count));
    const titleRow = createElement('div', 'wizard-title-row');
    if (iconName) {
      const iconBox = createElement('span', iconTone ? `wizard-title-icon ${iconTone}` : 'wizard-title-icon');
      iconBox.append(createIcon(iconName, 'icon'));
      titleRow.append(iconBox);
    }
    titleRow.append(createElement('h1', null, title));
    head.append(titleRow);
    if (lede) head.append(createElement('p', 'wizard-lede', lede));
    return head;
  };

  const makeBackButton = (targetStep) => {
    const back = createElement('button', 'wizard-back');
    back.type = 'button';
    back.append(createIcon('arrowLeft', 'icon'));
    back.append(createElement('span', null, 'Back'));
    back.addEventListener('click', () => goTo(targetStep, 'backward'));
    return back;
  };

  const buildChooseStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'choose';

    step.append(buildStepHead({
      iconName: 'download',
      iconTone: 'is-accent',
      title: 'How do you want to use Crucible?',
      lede: 'Pick one to start. You can switch anytime.',
    }));

    const choices = createElement('div', 'wizard-choices');

    const desktopChoice = createElement('button', 'wizard-choice');
    desktopChoice.type = 'button';
    desktopChoice.dataset.choose = 'desktop';
    const desktopIcon = createElement('span', 'wizard-choice-icon');
    desktopIcon.append(createIcon('desktop', 'icon'));
    const desktopText = createElement('span', 'wizard-choice-text');
    desktopText.append(createElement('span', 'wizard-choice-title', 'Desktop app'));
    desktopText.append(createElement('span', 'wizard-choice-desc', 'Visual 3D editor for macOS, Windows, and Linux with MCP built in.'));
    desktopChoice.append(desktopIcon, desktopText, createIcon('arrowRight', 'icon wizard-choice-arrow'));
    desktopChoice.addEventListener('click', () => goTo(desktopEntryStep(), 'forward'));

    const mcpChoice = createElement('button', 'wizard-choice');
    mcpChoice.type = 'button';
    mcpChoice.dataset.choose = 'mcp';
    const mcpIcon = createElement('span', 'wizard-choice-icon');
    mcpIcon.append(createIcon('mcp', 'icon'));
    const mcpText = createElement('span', 'wizard-choice-text');
    mcpText.append(createElement('span', 'wizard-choice-title', 'MCP & npm package'));
    mcpText.append(createElement('span', 'wizard-choice-desc', 'Connect Crucible to Claude Code, Cursor, Codex, or your own app.'));
    mcpChoice.append(mcpIcon, mcpText, createIcon('arrowRight', 'icon wizard-choice-arrow'));
    mcpChoice.addEventListener('click', () => goTo('mcp', 'forward'));

    choices.append(desktopChoice, mcpChoice);
    step.append(choices);

    return step;
  };

  const buildOsStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'os';

    step.append(buildStepHead({
      count: 'Step 1 of 3',
      iconName: 'desktop',
      title: 'What operating system do you use?',
      lede: 'Crucible desktop is in early access. Pick your machine so we prepare the right build.',
    }));

    const grid = createElement('div', 'wizard-choices wizard-choices-grid');
    const buttons = [];
    for (const [value, label] of Object.entries(PLATFORM_LABELS)) {
      const button = createElement('button', 'wizard-choice');
      button.type = 'button';
      button.dataset.platform = value;
      button.setAttribute('aria-pressed', String(state.platform === value));
      const iconWrap = createElement('span', 'wizard-choice-icon');
      iconWrap.append(createIcon(value, 'icon'));
      const textWrap = createElement('span', 'wizard-choice-text');
      textWrap.append(createElement('span', 'wizard-choice-title', label));
      textWrap.append(createElement('span', 'wizard-choice-desc', PLATFORM_DESCRIPTIONS[value]));
      button.append(iconWrap, textWrap);
      button.addEventListener('click', () => {
        state.platform = value;
        for (const item of buttons) {
          item.setAttribute('aria-pressed', String(item.dataset.platform === value));
        }
        clearTimeout(advanceTimer);
        advanceTimer = setTimeout(() => goTo('useCase', 'forward'), 120);
      });
      buttons.push(button);
      grid.append(button);
    }
    step.append(grid);

    const actions = createElement('div', 'wizard-actions');
    actions.append(makeBackButton('choose'));
    const nextButton = createElement('button', 'button', 'Continue');
    nextButton.type = 'button';
    nextButton.dataset.next = 'useCase';
    nextButton.append(createIcon('arrowRight', 'icon'));
    nextButton.addEventListener('click', () => goTo('useCase', 'forward'));
    actions.append(nextButton);
    step.append(actions);

    return step;
  };

  const buildUseCaseStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'useCase';

    step.append(buildStepHead({
      count: 'Step 2 of 3',
      iconName: 'cube',
      iconTone: 'is-accent',
      title: 'What do you want to make in 3D?',
      lede: 'One sentence is plenty. It helps us pick early testers and prioritize features.',
    }));

    const form = createElement('form', 'wizard-form');
    form.noValidate = true;

    const starters = createElement('div', 'wizard-starters');
    const field = createElement('div', 'wizard-field');
    const label = createElement('label', 'wizard-label', 'Your project or workflow');
    label.setAttribute('for', 'wizard-use-case');
    const hint = createElement('span', 'wizard-hint', isMac ? 'Press Cmd+Enter or click Continue.' : 'Press Ctrl+Enter or click Continue.');
    hint.id = 'wizard-use-case-hint';

    const textarea = createElement('textarea', 'wizard-textarea');
    textarea.id = 'wizard-use-case';
    textarea.name = 'useCase';
    textarea.rows = 3;
    textarea.maxLength = USE_CASE_LIMIT;
    textarea.required = true;
    textarea.placeholder = 'Product renders for a furniture shop';
    textarea.value = state.useCase;
    textarea.setAttribute('aria-describedby', hint.id);
    textarea.setAttribute('aria-invalid', 'false');
    textarea.dataset.error = 'wizard-use-case-error';

    const errorNode = createElement('p', 'wizard-field-error', 'Tell us what you want to make before continuing.');
    errorNode.id = 'wizard-use-case-error';

    for (const starterText of USE_CASE_STARTERS) {
      const chip = createElement('button', 'wizard-starter', starterText);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        const current = textarea.value.trim();
        textarea.value = current ? `${current}, ${starterText.toLowerCase()}` : starterText;
        state.useCase = textarea.value;
        setFieldInvalid(textarea, errorNode, false);
        textarea.focus();
      });
      starters.append(chip);
    }

    textarea.addEventListener('input', () => {
      state.useCase = textarea.value;
      if (textarea.getAttribute('aria-invalid') === 'true' && textarea.value.trim().length > 0) {
        setFieldInvalid(textarea, errorNode, false);
      }
    });
    textarea.addEventListener('blur', () => {
      if (textarea.value.length > 0 && textarea.value.trim().length === 0) {
        setFieldInvalid(textarea, errorNode, true);
      }
    });
    textarea.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit'));
      }
    });

    field.append(label, hint, textarea, errorNode);
    form.append(starters, field);

    const actions = createElement('div', 'wizard-actions');
    actions.append(makeBackButton('os'));
    const nextButton = createElement('button', 'button', 'Continue');
    nextButton.type = 'submit';
    nextButton.dataset.next = 'email';
    nextButton.append(createIcon('arrowRight', 'icon'));
    actions.append(nextButton);
    form.append(actions);

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      state.useCase = textarea.value.trim();
      if (!state.useCase) {
        setFieldInvalid(textarea, errorNode, true);
        announce('Tell us what you want to make before continuing.');
        textarea.focus();
        return;
      }
      goTo('email', 'forward');
    });

    step.append(form);
    return step;
  };

  const buildEmailStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'email';

    step.append(buildStepHead({
      count: 'Step 3 of 3',
      iconName: 'mail',
      iconTone: 'is-accent',
      title: state.maskedEmail ? 'Ready to send your request?' : 'Where should we send your invite?',
      lede: state.maskedEmail
        ? 'We will email your CodePawl account when your spot opens.'
        : 'No spam. We only email you when your early access spot opens.',
    }));

    const form = createElement('form', 'wizard-form');
    form.noValidate = true;

    let emailInput = null;
    let emailError = null;
    if (state.maskedEmail) {
      const signedBox = createElement('div', 'wizard-signed-box');
      signedBox.append(createElement('span', null, state.maskedEmail));
      signedBox.append(createElement('span', 'wizard-signed-meta', PLATFORM_LABELS[state.platform] ?? 'Other'));
      form.append(signedBox);
    } else {
      const field = createElement('div', 'wizard-field');
      const label = createElement('label', 'wizard-label', 'Email address');
      label.setAttribute('for', 'wizard-email');
      const hint = createElement('span', 'wizard-hint', 'Format: you@example.com');
      hint.id = 'wizard-email-hint';

      emailInput = createElement('input', 'wizard-input');
      emailInput.id = 'wizard-email';
      emailInput.name = 'email';
      emailInput.type = 'email';
      emailInput.autocomplete = 'email';
      emailInput.maxLength = 254;
      emailInput.required = true;
      emailInput.placeholder = 'you@example.com';
      emailInput.value = state.email;
      emailInput.setAttribute('aria-describedby', hint.id);
      emailInput.setAttribute('aria-invalid', 'false');
      emailInput.dataset.error = 'wizard-email-error';

      emailError = createElement('p', 'wizard-field-error', 'Enter a valid email address like you@example.com.');
      emailError.id = 'wizard-email-error';

      emailInput.addEventListener('input', () => {
        state.email = emailInput.value;
        if (emailInput.getAttribute('aria-invalid') === 'true' && emailInput.validity?.valid) {
          setFieldInvalid(emailInput, emailError, false);
        }
      });
      emailInput.addEventListener('blur', () => {
        if (emailInput.value.trim() && emailInput.validity && !emailInput.validity.valid) {
          setFieldInvalid(emailInput, emailError, true);
        }
      });

      field.append(label, hint, emailInput, emailError);
      form.append(field);
    }

    const turnstileSlot = createElement('div', 'wizard-turnstile');
    turnstileSlot.hidden = !state.turnstileKey;
    form.append(turnstileSlot);

    let turnstileToken = null;
    let turnstileWidgetId = null;

    if (state.turnstileKey) {
      loadTurnstileApi()
        .then((api) => {
          turnstileWidgetId = api.render(turnstileSlot, {
            sitekey: state.turnstileKey,
            callback: (token) => {
              turnstileToken = token;
            },
            'expired-callback': () => {
              turnstileToken = null;
            },
            'error-callback': () => {
              turnstileToken = null;
            },
          });
        })
        .catch(() => {
          turnstileToken = null;
        });
    }

    const problem = createElement('p', 'wizard-problem');
    problem.setAttribute('role', 'alert');
    problem.hidden = true;
    form.append(problem);

    const actions = createElement('div', 'wizard-actions');
    actions.append(makeBackButton('useCase'));
    const submitButton = createElement('button', 'button');
    submitButton.type = 'submit';
    const submitLabel = createElement('span', null, 'Request access');
    submitButton.append(submitLabel, createIcon('arrowRight', 'icon'));
    actions.append(submitButton);
    form.append(actions);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      problem.hidden = true;

      if (emailInput) {
        const trimmedEmail = emailInput.value.trim();
        state.email = trimmedEmail;
        const looksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail);
        if (!trimmedEmail || !looksValid || (emailInput.validity && !emailInput.validity.valid)) {
          setFieldInvalid(emailInput, emailError, true);
          announce('Enter a valid email address like you@example.com.');
          emailInput.focus();
          return;
        }
      }

      submitButton.disabled = true;
      submitLabel.textContent = 'Sending request…';
      const payload = {
        ...(state.maskedEmail ? {} : { email: state.email }),
        useCase: state.useCase,
        platform: state.platform,
        ...(turnstileToken ? { turnstileToken } : {}),
        ...(refTag ? { ref: refTag } : {}),
      };
      const result = await submitEarlyAccessRequest(payload, fetcher, accountsOrigin);
      submitButton.disabled = false;
      submitLabel.textContent = 'Request access';

      if (result.kind === 'received') {
        state.status = 'pending';
        goTo('pending', 'forward');
        return;
      }
      if (turnstileWidgetId !== null && globalThis.window?.turnstile) {
        turnstileToken = null;
        globalThis.window.turnstile.reset(turnstileWidgetId);
      }
      problem.textContent = problemMessageFor(result);
      problem.hidden = false;
      if (result.field === 'email' && emailInput) {
        setFieldInvalid(emailInput, emailError, true);
        emailInput.focus();
      }
    });

    step.append(form);
    return step;
  };

  const buildPendingStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'pending';

    step.append(buildStepHead({
      iconName: 'check',
      iconTone: 'is-success',
      title: 'Request received',
      lede: 'We will email you when your early access spot opens. In the meantime, you can run Crucible through MCP and npm right now.',
    }));

    const actions = createElement('div', 'wizard-actions wizard-actions-start');
    const tryMcp = createElement('button', 'button');
    tryMcp.type = 'button';
    tryMcp.append(createIcon('mcp', 'icon'), createElement('span', null, 'Use MCP & npm now'));
    tryMcp.addEventListener('click', () => goTo('mcp', 'forward'));
    const home = createElement('a', 'button quiet');
    home.href = '/';
    home.append(createIcon('arrowLeft', 'icon'), createElement('span', null, 'Back to Crucible'));
    actions.append(tryMcp, home);
    step.append(actions);

    return step;
  };

  const buildRejectedStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'rejected';

    step.append(buildStepHead({
      iconName: 'clock',
      title: 'Not in this round',
      lede: 'Crucible desktop opens to more people after the first group. Check back here then, or run Crucible through MCP and npm today.',
    }));

    const actions = createElement('div', 'wizard-actions wizard-actions-start');
    const tryMcp = createElement('button', 'button');
    tryMcp.type = 'button';
    tryMcp.append(createIcon('mcp', 'icon'), createElement('span', null, 'Use MCP & npm'));
    tryMcp.addEventListener('click', () => goTo('mcp', 'forward'));
    const home = createElement('a', 'button quiet');
    home.href = '/';
    home.append(createIcon('arrowLeft', 'icon'), createElement('span', null, 'Back to Crucible'));
    actions.append(tryMcp, home);
    step.append(actions);

    return step;
  };

  const buildDownloadsStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'downloads';

    step.append(buildStepHead({
      iconName: 'download',
      iconTone: 'is-success',
      title: 'Download Crucible desktop',
      lede: 'Your early access is active. Local editing, glTF and video exports, and your own MCP agent stay free.',
    }));

    if (state.release) {
      step.append(buildDownloadsView(state.release, pageLocation.href, refTag, browser, accountsOrigin, Boolean(state.earlyAccessOpen)));
    }

    const foot = createElement('p', 'wizard-footnote', 'Need the CLI or MCP setup instead? ');
    const switchMcp = createElement('button', 'wizard-text-link');
    switchMcp.type = 'button';
    switchMcp.append(createIcon('mcp', 'icon'), createElement('span', null, 'Switch to MCP & npm'));
    switchMcp.addEventListener('click', () => goTo('mcp', 'forward'));
    foot.append(switchMcp);
    step.append(foot);

    return step;
  };

  const buildMcpStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'mcp';

    step.append(buildStepHead({
      iconName: 'mcp',
      iconTone: 'is-accent',
      title: 'Install via MCP & npm',
      lede: 'Add Crucible to your project or connect the MCP server to Claude Code, Cursor, or Codex.',
    }));

    const managers = createElement('div', 'wizard-managers');
    managers.setAttribute('role', 'group');
    managers.setAttribute('aria-label', 'Package manager');
    const commandCode = createElement('code', null, state.npmInstallCommand.replace(/^npm install|^npm i/, PACKAGE_COMMANDS[state.packageManager]));
    const managerButtons = [];
    for (const [manager, prefix] of Object.entries(PACKAGE_COMMANDS)) {
      const button = createElement('button', 'wizard-manager', manager);
      button.type = 'button';
      button.dataset.packageManager = manager;
      button.setAttribute('aria-pressed', String(state.packageManager === manager));
      button.addEventListener('click', () => {
        state.packageManager = manager;
        commandCode.textContent = state.npmInstallCommand.replace(/^npm install|^npm i/, prefix);
        for (const item of managerButtons) {
          item.setAttribute('aria-pressed', String(item.dataset.packageManager === manager));
        }
      });
      managerButtons.push(button);
      managers.append(button);
    }
    step.append(managers);

    const makeCodeLabel = (iconName, labelText) => {
      const label = createElement('span', 'wizard-code-label');
      label.append(createIcon(iconName, 'icon'), createElement('span', null, labelText));
      return label;
    };

    const packageGroup = createElement('div', 'wizard-code-group');
    packageGroup.append(makeCodeLabel('package', 'Package'));
    const packageRow = createElement('div', 'wizard-command');
    packageRow.append(commandCode, makeCopyButton(() => commandCode.textContent, 'Copy package install command'));
    packageGroup.append(packageRow);
    step.append(packageGroup);

    const mcpGroup = createElement('div', 'wizard-code-group');
    mcpGroup.append(makeCodeLabel('terminal', 'MCP server'));
    const mcpRow = createElement('div', 'wizard-command');
    const mcpCode = createElement('code', null, MCP_SERVER_COMMAND);
    mcpRow.append(mcpCode, makeCopyButton(() => MCP_SERVER_COMMAND, 'Copy MCP server command'));
    mcpGroup.append(mcpRow);
    step.append(mcpGroup);

    const configGroup = createElement('div', 'wizard-code-group');
    configGroup.append(makeCodeLabel('braces', 'MCP client config'));
    const configRow = createElement('div', 'wizard-command wizard-command-block');
    const configPre = createElement('pre', null, MCP_CLIENT_CONFIG);
    configRow.append(configPre, makeCopyButton(() => MCP_CLIENT_CONFIG, 'Copy MCP client config'));
    configGroup.append(configRow);
    step.append(configGroup);

    const actions = createElement('div', 'wizard-actions');
    actions.append(makeBackButton('choose'));
    const docsLink = createElement('a', 'button quiet');
    docsLink.href = '/docs.html';
    docsLink.append(createIcon('docs', 'icon'), createElement('span', null, 'Read docs'));
    actions.append(docsLink);
    step.append(actions);

    return step;
  };

  const render = () => {
    syncChrome();
    clearElement(stage);
    stage.dataset.status = state.status;
    stage.dataset.step = state.step;
    stage.setAttribute('aria-busy', String(state.step === 'loading'));

    if (state.step === 'loading') {
      const loading = createElement('div', 'wizard-step');
      loading.append(createElement('p', 'wizard-loading', 'Checking your access…'));
      stage.append(loading);
      return;
    }

    const builders = {
      choose: buildChooseStep,
      os: buildOsStep,
      useCase: buildUseCaseStep,
      email: buildEmailStep,
      pending: buildPendingStep,
      rejected: buildRejectedStep,
      downloads: buildDownloadsStep,
      mcp: buildMcpStep,
    };
    const nextNode = (builders[state.step] ?? buildChooseStep)();
    stage.append(nextNode);

    const focusTarget = nextNode.querySelector('textarea, input[type="email"]');
    if (focusTarget) focusTarget.focus();
  };

  const canQueryAccounts = options.accountsOrigin ? true : isTrustedCodePawlOrigin(pageLocation?.origin ?? '');
  if (!canQueryAccounts && state.status === 'loading') {
    state.status = 'none';
    if (state.step === 'loading') state.step = initialMode === 'desktop' ? 'os' : 'choose';
  } else if (state.step === 'loading' && state.status !== 'loading') {
    state.step = initialMode === 'desktop' ? desktopEntryStep() : state.status === 'approved' ? 'downloads' : 'choose';
  }
  render();

  if (fetcher && pageLocation) {
    Promise.all([
      fetcher('./desktop-release.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => parseDesktopRelease(data))
        .catch(() => null),
      fetcher('./release.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => (typeof data?.installCommand === 'string' && data.installCommand.trim() ? data.installCommand.trim() : null))
        .catch(() => null),
      canQueryAccounts ? fetchEarlyAccessSession(fetcher, accountsOrigin) : Promise.resolve({ status: state.status }),
      canQueryAccounts ? fetchTurnstileKey(fetcher, accountsOrigin) : Promise.resolve(null),
    ]).then(([manifest, installCommand, session, turnstileKey]) => {
      if (manifest) state.release = manifest;
      if (installCommand) state.npmInstallCommand = installCommand;
      state.status = session.status;
      state.earlyAccessOpen = Boolean(session.earlyAccessOpen);
      state.maskedEmail = session.maskedEmail;
      state.turnstileKey = turnstileKey;

      if (state.step === 'loading') {
        if (initialMode === 'mcp') {
          state.step = 'mcp';
        } else if (state.status === 'approved' || state.status === 'pending' || state.status === 'rejected') {
          state.step = desktopEntryStep();
        } else if (initialMode === 'desktop') {
          state.step = 'os';
        } else {
          state.step = 'choose';
        }
        render();
      } else if (state.initialAutoRoute && state.step === 'choose' && (state.status === 'approved' || state.status === 'pending' || state.status === 'rejected')) {
        state.step = desktopEntryStep();
        render();
      } else if (state.step === 'mcp') {
        render();
      } else {
        syncChrome();
      }
    });
  }

  return {
    getStep: () => state.step,
    goTo,
  };
}
