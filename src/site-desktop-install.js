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
  version: '0.2.2',
  downloads: [
    {
      platform: 'windows',
      architecture: 'x64',
      format: 'exe',
      file: 'crucible-studio-0.2.2-win-x64.exe',
      sha256: '2f6443ac1de745dc2943b3c6c6c5a3b3347682a9c403ef8c15d18af65c03a8bd',
      bytes: 238198104,
    },
    {
      platform: 'macos',
      architecture: 'arm64',
      format: 'dmg',
      file: 'crucible-studio-0.2.2-mac-arm64.dmg',
      sha256: '841f3c54a92e537bdef7b288aa485293e443370f8ce92c04c53e7342b9098898',
      bytes: 253222267,
    },
    {
      platform: 'macos',
      architecture: 'x64',
      format: 'dmg',
      file: 'crucible-studio-0.2.2-mac-x64.dmg',
      sha256: 'cea16c36f157d00898002ac77b75f24c5de43ad8a28acba7392a0187da4e7e8d',
      bytes: 260533580,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'AppImage',
      file: 'crucible-studio-0.2.2-linux-x86_64.AppImage',
      sha256: 'e0659cdc4a7fdd65d8bd98fb9a4ce409a0c7ec06b303c4b03309923793330ca3',
      bytes: 247152139,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'deb',
      file: 'crucible-studio-0.2.2-linux-amd64.deb',
      sha256: 'a12271d68fd9b80e6bcbeb13030e9a7697edc96fa36432ff3ec7f36cfc89ad63',
      bytes: 206633172,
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

export function promptFromSearch(search) {
  const raw = new URLSearchParams(search).get('prompt');
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, USE_CASE_LIMIT);
  return cleaned || undefined;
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
  const queuedPrompt = promptFromSearch(locationLike.search ?? '');
  if (queuedPrompt) nextParams.set('prompt', queuedPrompt);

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

const ICON_SPECS = {
  desktop: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v7A1.5 1.5 0 0 0 3.5 14h5.9v1.8H6.8a.6.6 0 1 0 0 1.2h6.4a.6.6 0 1 0 0-1.2h-2.6V14h5.9a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v7a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-7a.3.3 0 0 1 .3-.3Z' },
  mcp: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z' },
  arrowRight: { viewBox: '0 0 20 20', d: 'M11.15 4.65a.5.5 0 0 1 .7 0l5 5a.5.5 0 0 1 0 .7l-5 5a.5.5 0 0 1-.7-.7L15.29 10.5H3.5a.5.5 0 0 1 0-1h11.79l-4.14-4.15a.5.5 0 0 1 0-.7Z' },
  arrowLeft: { viewBox: '0 0 20 20', d: 'M8.85 4.65a.5.5 0 0 0-.7 0l-5 5a.5.5 0 0 0 0 .7l5 5a.5.5 0 0 0 .7-.7L4.71 10.5H16.5a.5.5 0 0 0 0-1H4.71l4.14-4.15a.5.5 0 0 0 0-.7Z' },
  check: { viewBox: '0 0 20 20', d: 'M16.18 5.28a.6.6 0 0 1 .04.85l-7.5 8.25a.6.6 0 0 1-.87.02L3.78 10.4a.6.6 0 1 1 .84-.86l3.63 3.57 7.08-7.79a.6.6 0 0 1 .85-.04Z' },
  download: { viewBox: '0 0 20 20', d: 'M10 3a.6.6 0 0 1 .6.6v8.15l2.78-2.77a.6.6 0 1 1 .84.84l-3.8 3.8a.6.6 0 0 1-.84 0l-3.8-3.8a.6.6 0 0 1 .84-.84l2.78 2.77V3.6A.6.6 0 0 1 10 3ZM4.2 15.6a.6.6 0 0 1 .6-.6h10.4a.6.6 0 1 1 0 1.2H4.8a.6.6 0 0 1-.6-.6Z' },
  mail: { viewBox: '0 0 20 20', d: 'M3.5 4.5A1.5 1.5 0 0 0 2 6v8a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 18 14V6a1.5 1.5 0 0 0-1.5-1.5h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v.43l-6.5 4.06a.56.56 0 0 1-.6 0L3.2 6.43V6a.3.3 0 0 1 .3-.3Zm-.3 2.15 5.86 3.66a1.76 1.76 0 0 0 1.88 0L16.8 7.85V14a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3V7.85Z' },
  clock: { viewBox: '0 0 20 20', d: 'M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 2.2c.33 0 .6.27.6.6v3.35l2.35 1.4a.6.6 0 1 1-.62 1.03l-2.64-1.58a.6.6 0 0 1-.29-.52V6.5c0-.33.27-.6.6-.6Z' },
  docs: { viewBox: '0 0 20 20', d: 'M5 3.2A2.2 2.2 0 0 0 2.8 5.4v9.8a2 2 0 0 0 2 2H16.6a.6.6 0 1 0 0-1.2H4.8a.8.8 0 1 1 0-1.6h11.8a.6.6 0 0 0 .6-.6V3.8a.6.6 0 0 0-.6-.6H5Zm0 1.2h11v8.8H4.8c-.3 0-.58.07-.8.2V5.4a1 1 0 0 1 1-1Z' },
  copy: { viewBox: '0 0 20 20', d: 'M7.5 3.5A1.5 1.5 0 0 1 9 2h6.5A1.5 1.5 0 0 1 17 3.5V12a1.5 1.5 0 0 1-1.5 1.5H14v-1.2h1.5a.3.3 0 0 0 .3-.3V3.5a.3.3 0 0 0-.3-.3H9a.3.3 0 0 0-.3.3V5H7.5V3.5ZM4.5 6.5A1.5 1.5 0 0 0 3 8v8.5A1.5 1.5 0 0 0 4.5 18H11a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 11 6.5H4.5Zm0 1.2H11a.3.3 0 0 1 .3.3v8.5a.3.3 0 0 1-.3.3H4.5a.3.3 0 0 1-.3-.3V8a.3.3 0 0 1 .3-.3Z' },
  chevronDown: { viewBox: '0 0 20 20', d: 'M14.13 7.16a.6.6 0 0 1 .85-.04c.24.22.26.6.04.85l-4.58 5.04a.6.6 0 0 1-.88 0L4.98 7.97a.6.6 0 1 1 .88-.81L10 11.71l4.13-4.55Z' },
  shield: { viewBox: '0 0 20 20', d: 'M10 2.4c.1 0 .2.02.3.06l6 2.5a.6.6 0 0 1 .37.55v4.3c0 3.7-2.48 6.46-6.44 7.76a.6.6 0 0 1-.46 0C5.81 16.27 3.33 13.5 3.33 9.81v-4.3a.6.6 0 0 1 .37-.55l6-2.5c.1-.04.2-.06.3-.06Zm0 1.26L4.53 5.94v3.87c0 3.06 2 5.38 5.47 6.57 3.47-1.19 5.47-3.51 5.47-6.57V5.94L10 3.66Z' },
  cube: { viewBox: '0 0 20 20', d: 'M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z' },
  package: { viewBox: '0 0 20 20', d: 'M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z' },
  terminal: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z' },
  braces: { viewBox: '0 0 20 20', d: 'M6.8 3.2A1.8 1.8 0 0 0 5 5v3.1a1.2 1.2 0 0 1-.85 1.15.6.6 0 0 0 0 1.15A1.2 1.2 0 0 1 5 11.55V15a1.8 1.8 0 0 0 1.8 1.8h.7a.6.6 0 1 0 0-1.2h-.7a.6.6 0 0 1-.6-.6v-3.45a2.4 2.4 0 0 0-.82-1.8 2.4 2.4 0 0 0 .82-1.8V5a.6.6 0 0 1 .6-.6h.7a.6.6 0 1 0 0-1.2h-.7Zm6.4 0h-.7a.6.6 0 1 0 0 1.2h.7a.6.6 0 0 1 .6.6v2.95a2.4 2.4 0 0 0 .82 1.8 2.4 2.4 0 0 0-.82 1.8V15a.6.6 0 0 1-.6.6h-.7a.6.6 0 1 0 0 1.2h.7A1.8 1.8 0 0 0 15 15v-3.45a1.2 1.2 0 0 1 .85-1.15.6.6 0 0 0 0-1.15A1.2 1.2 0 0 1 15 8.1V5a1.8 1.8 0 0 0-1.8-1.8Z' },
  macos: { viewBox: '0 0 24 24', fill: true, d: 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701' },
  windows: { viewBox: '0 0 24 24', fill: true, d: 'M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801' },
  linux: { viewBox: '0 0 24 24', fill: true, d: 'M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 0 0-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 0 0-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 0 1-.004-.021l-.004-.024a1.807 1.807 0 0 1-.15.706.953.953 0 0 1-.213.335.71.71 0 0 0-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 0 0-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 0 0-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 0 0-.205.334 1.18 1.18 0 0 0-.09.468v.004c-.002.137.023.275.084.398.052.104.14.172.226.224-.093.04-.18.086-.26.146a.937.937 0 0 1-.296-.359 1.65 1.65 0 0 1-.158-.714c.008-.265.06-.466.166-.725.107-.2.248-.398.438-.533.188-.136.37-.198.584-.198zm-2.482.246c.17 0 .328.06.482.187.152.126.265.308.352.495.084.24.127.427.133.672a1.52 1.52 0 0 1-.12.656.835.835 0 0 1-.178.288.625.625 0 0 0-.07-.039c-.083-.04-.159-.06-.227-.124a1.05 1.05 0 0 0-.177-.062c.04-.055.117-.123.146-.184a.82.82 0 0 0 .07-.374v-.017a1.13 1.13 0 0 0-.05-.372c-.036-.124-.08-.185-.146-.31-.068-.06-.134-.122-.215-.122h-.012c-.075 0-.142.028-.21.123a.744.744 0 0 0-.165.31 1.1 1.1 0 0 0-.072.435v.003c-.002.127.018.255.067.37.042.096.113.16.182.208-.075.037-.145.08-.209.136a.87.87 0 0 1-.238-.334 1.53 1.53 0 0 1-.127-.663c.006-.246.048-.433.133-.673.086-.186.199-.37.352-.496.152-.126.298-.186.47-.186zm1.298 1.572c.536 0 1.072.149 1.464.447.392.297.64.742.64 1.188 0 .222-.09.444-.232.633a1.4 1.4 0 0 1-.571.434c-.414.178-.86.267-1.301.267s-.887-.089-1.301-.267a1.4 1.4 0 0 1-.57-.434 1.05 1.05 0 0 1-.233-.633c0-.446.248-.891.64-1.188.392-.298.928-.447 1.464-.447z' },
  other: { viewBox: '0 0 20 20', d: 'M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6ZM4.3 9.4h11.4v1.2H4.3V9.4Z' },
};

const DOODLE_PATHS = {
  desktopWindow: {
    wash: 'M12 22c6-9 24-11 36-5 9 4 12 16 4 25-8 9-25 9-35 2-7-5-9-15-5-22Z',
    strokes: [
      'M11 20.5c13.5-2.2 28.5-2.1 42 .2.8 8.4.7 17.5-.4 25.8-13.5 1.8-28 1.7-41.2-.2-.9-8.5-.9-17.2-.4-25.8Z',
      'M11.6 27.6c13.8-1.1 27.4-1.1 40.8 0',
      'M16.5 23.8h.2M21.5 23.6h.2M26.5 23.6h.2',
      'M24.5 34.5 31.8 31l7.4 3.5c.3 3.4.2 6.5-.3 9.2l-7.1 3.6-7.2-3.6c-.4-2.8-.4-6-.1-9.2Z',
    ],
  },
  openDocs: {
    wash: 'M14 22c7-8 23-9 34-3 9 5 11 18 3 26-9 8-25 8-34 0-6-5-7-17-3-23Z',
    strokes: [
      'M13 21.5c6.5-2.2 13-1.8 19 1.6 6-3.4 12.5-3.8 19-1.6.5 8.8.4 17.6-.4 26-6.2-2.2-12.5-1.8-18.6 1.5-6.1-3.3-12.4-3.7-18.6-1.5-.8-8.4-.9-17.2-.4-26Z',
      'M32 23.1c-.1 8.4-.1 17 0 25.8',
      'M18.5 30.2c3.2-.5 6.4-.3 9.2.6M36.5 30.8c2.8-.9 6-1.1 9.2-.6',
    ],
  },
};

function createDoodle(name) {
  const spec = DOODLE_PATHS[name];
  const createNs = document.createElementNS ? (tag) => document.createElementNS(SVG_NS, tag) : (tag) => document.createElement(tag);
  const svg = createNs('svg');
  svg.setAttribute('class', 'doodle-svg');
  svg.setAttribute('width', '64');
  svg.setAttribute('height', '64');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (!spec) return svg;
  const wash = createNs('path');
  wash.setAttribute('class', 'doodle-wash');
  wash.setAttribute('stroke', 'none');
  wash.setAttribute('d', spec.wash);
  svg.append(wash);
  for (const pathData of spec.strokes) {
    const strokePath = createNs('path');
    strokePath.setAttribute('d', pathData);
    svg.append(strokePath);
  }
  return svg;
}

function createIcon(name, className = 'icon') {
  const createNs = document.createElementNS ? (tag) => document.createElementNS(SVG_NS, tag) : (tag) => document.createElement(tag);
  const spec = ICON_SPECS[name];
  const svg = createNs('svg');
  svg.setAttribute('viewBox', spec?.viewBox ?? '0 0 20 20');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  if (spec) {
    const shape = createNs('path');
    shape.setAttribute('d', spec.d);
    if (spec.fill) {
      shape.setAttribute('fill', 'currentColor');
      shape.setAttribute('stroke', 'none');
    }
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
    const primary = createElement('a', 'button', `Download for ${PLATFORM_NAMES[recommended.platform]}`);
    primary.href = desktopDownloadHref(recommended, pageUrl, refTag, accountsOrigin, directDownload);
    primary.addEventListener('click', () => {
      trackSiteEvent('studio_download_clicked', {
        platform: recommended.platform,
        version: recommended.version,
        ref: refTag ?? 'none',
        direct: directDownload,
      });
    });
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

function makeCopyButton(getText, label, onCopied) {
  const button = createElement('button', 'wizard-copy');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.append(createIcon('copy', 'icon copy-mark'));
  button.append(createIcon('check', 'icon done-mark'));
  let resetTimer = null;
  button.addEventListener('click', async () => {
    const text = getText();
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
    } catch {
      // Clipboard may be unavailable in non-secure contexts; button feedback still confirms selection.
    }
    button.classList?.add('copied');
    button.setAttribute('aria-label', 'Copied');
    onCopied?.('Copied to clipboard.');
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      button.classList?.remove('copied');
      button.setAttribute('aria-label', label);
      resetTimer = null;
    }, 1400);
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
  const promptBanner = root.querySelector('[data-wizard-prompt]');

  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const browser = options.navigator ?? globalThis.navigator;
  const pageLocation = options.location ?? globalThis.location;
  const accountsOrigin = options.accountsOrigin ?? ACCOUNTS_ORIGIN;
  const refTag = refFromSearch(pageLocation?.search ?? '');
  const queuedPrompt = promptFromSearch(pageLocation?.search ?? '');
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
    useCase: queuedPrompt ?? '',
    email: '',
    queuedPrompt,
  };

  let advanceTimer = null;

  const announce = (text) => {
    if (announcer) announcer.textContent = text;
  };

  const renderPromptBanner = () => {
    let slot = promptBanner;
    if (!state.queuedPrompt) {
      if (slot) slot.hidden = true;
      return;
    }
    if (!slot) {
      slot = createElement('aside', 'install-prompt-banner');
      slot.dataset.wizardPrompt = '';
      slot.setAttribute('aria-label', 'Queued 3D prompt');
      root.append(slot);
    }
    clearElement(slot);
    slot.hidden = false;
    const body = createElement('div', 'install-prompt-body');
    body.append(
      createElement('p', 'install-prompt-label', 'Queued 3D prompt'),
      createElement('p', 'install-prompt-text', state.queuedPrompt),
    );
    const copyButton = createElement('button', 'install-prompt-copy');
    copyButton.type = 'button';
    copyButton.dataset.copyPrompt = '';
    const copyLabel = createElement('span', null, 'Copy prompt');
    copyButton.append(createIcon('copy', 'icon copy-mark'), createIcon('check', 'icon done-mark'), copyLabel);
    let resetTimer = null;
    copyButton.addEventListener('click', async () => {
      try {
        await globalThis.navigator?.clipboard?.writeText(state.queuedPrompt);
      } catch {
        // Clipboard may be unavailable in non-secure contexts; button feedback still confirms selection.
      }
      copyButton.classList?.add('copied');
      copyLabel.textContent = 'Copied';
      announce('Copied prompt to clipboard.');
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        copyButton.classList?.remove('copied');
        copyLabel.textContent = 'Copy prompt';
        resetTimer = null;
      }, 1400);
    });
    slot.append(body, copyButton);
  };
  renderPromptBanner();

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
    render();
    const reducedMotion = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reducedMotion && direction && stage.firstChild?.classList) {
      stage.firstChild.classList.add(direction === 'backward' ? 'is-entering-backward' : 'is-entering-forward');
    }
  };

  const buildStepHead = ({ count, title, lede }) => {
    const head = createElement('div', 'wizard-head');
    if (count) head.append(createElement('p', 'wizard-step-count', count));
    head.append(createElement('h1', null, title));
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

    const choices = createElement('div', 'wizard-choices install-paths');

    const desktopChoice = createElement('button', 'wizard-choice');
    desktopChoice.type = 'button';
    desktopChoice.dataset.choose = 'desktop';
    const desktopText = createElement('span', 'wizard-choice-text');
    desktopText.append(createElement('span', 'wizard-choice-title', 'Desktop app'));
    desktopText.append(createElement('span', 'wizard-choice-desc', 'Visual 3D editor for macOS, Windows, and Linux with MCP built in.'));
    const desktopFooter = createElement('span', 'wizard-choice-footer');
    desktopFooter.append(createElement('span', null, 'Continue'), createIcon('arrowRight', 'icon wizard-choice-arrow'));
    desktopChoice.append(createDoodle('desktopWindow'), desktopText, desktopFooter);
    desktopChoice.addEventListener('click', () => goTo(desktopEntryStep(), 'forward'));

    const mcpChoice = createElement('button', 'wizard-choice');
    mcpChoice.type = 'button';
    mcpChoice.dataset.choose = 'mcp';
    const mcpText = createElement('span', 'wizard-choice-text');
    mcpText.append(createElement('span', 'wizard-choice-title', 'MCP & npm package'));
    mcpText.append(createElement('span', 'wizard-choice-desc', 'Connect Crucible to Claude Code, Cursor, Codex, or your own app.'));
    const mcpFooter = createElement('span', 'wizard-choice-footer');
    mcpFooter.append(createElement('span', null, 'Open setup'), createIcon('arrowRight', 'icon wizard-choice-arrow'));
    mcpChoice.append(createDoodle('openDocs'), mcpText, mcpFooter);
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
    submitButton.append(submitLabel);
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
    const tryMcp = createElement('button', 'button', 'Use MCP & npm now');
    tryMcp.type = 'button';
    tryMcp.addEventListener('click', () => goTo('mcp', 'forward'));
    const home = createElement('a', 'button quiet', 'Back to Crucible');
    home.href = '/';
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
    const tryMcp = createElement('button', 'button', 'Use MCP & npm');
    tryMcp.type = 'button';
    tryMcp.addEventListener('click', () => goTo('mcp', 'forward'));
    const home = createElement('a', 'button quiet', 'Back to Crucible');
    home.href = '/';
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
    const switchMcp = createElement('button', 'wizard-text-link', 'Switch to MCP & npm');
    switchMcp.type = 'button';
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
      const button = createElement('button', 'wizard-manager');
      button.type = 'button';
      button.dataset.packageManager = manager;
      button.setAttribute('aria-pressed', String(state.packageManager === manager));
      const logo = createElement('span', `package-logo package-logo-${manager}`);
      logo.setAttribute('aria-hidden', 'true');
      button.append(logo, createElement('span', null, manager));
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
    packageRow.append(commandCode, makeCopyButton(() => commandCode.textContent, 'Copy package install command', announce));
    packageGroup.append(packageRow);
    step.append(packageGroup);

    const mcpGroup = createElement('div', 'wizard-code-group');
    mcpGroup.append(makeCodeLabel('terminal', 'MCP server'));
    const mcpRow = createElement('div', 'wizard-command');
    const mcpCode = createElement('code', null, MCP_SERVER_COMMAND);
    mcpRow.append(mcpCode, makeCopyButton(() => MCP_SERVER_COMMAND, 'Copy MCP server command', announce));
    mcpGroup.append(mcpRow);
    step.append(mcpGroup);

    const configGroup = createElement('div', 'wizard-code-group');
    configGroup.append(makeCodeLabel('braces', 'MCP client config'));
    const configRow = createElement('div', 'wizard-command wizard-command-block');
    const configPre = createElement('pre', null);
    configPre.dataset.highlightLines = '4-5';
    const activeLines = new Set([4, 5]);
    MCP_CLIENT_CONFIG.split('\n').forEach((line, index) => {
      const lineNode = createElement('span', activeLines.has(index + 1) ? 'code-line is-active-line' : 'code-line', line);
      configPre.append(lineNode);
    });
    configRow.append(configPre, makeCopyButton(() => MCP_CLIENT_CONFIG, 'Copy MCP client config', announce));
    configGroup.append(configRow);
    step.append(configGroup);

    const actions = createElement('div', 'wizard-actions');
    actions.append(makeBackButton('choose'));
    const docsLink = createElement('a', 'button quiet', 'Read docs');
    docsLink.href = '/docs';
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
