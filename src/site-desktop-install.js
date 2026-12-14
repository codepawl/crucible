// Unified Desktop app / MCP install switcher and early-access download flow for crucible.codepawl.com.
export const ACCOUNTS_ORIGIN = 'https://accounts.codepawl.com';
export const USE_CASE_LIMIT = 1000;

const EARLY_ACCESS_STATUSES = ['approved', 'pending', 'rejected', 'none'];
const INSTALL_MODES = ['desktop', 'mcp'];
const PLATFORM_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
const PLATFORM_LABELS = { macos: 'macOS', windows: 'Windows', linux: 'Linux', other: 'Other' };
const FILE_NAME_PATTERN = /^crucible-studio-[0-9A-Za-z._-]{1,80}$/;
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

const DEFAULT_DESKTOP_RELEASE = {
  version: '0.2.0',
  downloads: [
    {
      platform: 'windows',
      architecture: 'x64',
      format: 'exe',
      file: 'crucible-studio-0.2.0-win-x64.exe',
      sha256: 'e9949ca1b40c28f194c10b052e9b2ee7df29ac5d6ec4bd36aa917aec7ef9c1dd',
      bytes: 210766528,
    },
    {
      platform: 'macos',
      architecture: 'arm64',
      format: 'dmg',
      file: 'crucible-studio-0.2.0-mac-arm64.dmg',
      sha256: '39ac21e045220d73e33e50a7fe21e81007cc8752f8a92e05d8a26e6c31031229',
      bytes: 217626444,
    },
    {
      platform: 'macos',
      architecture: 'x64',
      format: 'dmg',
      file: 'crucible-studio-0.2.0-mac-x64.dmg',
      sha256: '42e3a66c22ba6a1e57f9734e7c7791bd6cbc2e0bdbbb6ad3a146f59e84aa4b7a',
      bytes: 224914233,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'AppImage',
      file: 'crucible-studio-0.2.0-linux-x86_64.AppImage',
      sha256: '2d7af254f9e6a3f7269a967b9f61a32f0736863d7cba2acf81a3a98261c53096',
      bytes: 223987402,
    },
    {
      platform: 'linux',
      architecture: 'x64',
      format: 'deb',
      file: 'crucible-studio-0.2.0-linux-amd64.deb',
      sha256: '706ed9f047a90666d8468074044068f4462bc35eab03995a8254b96cb40e371d',
      bytes: 191427628,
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
  return 'desktop';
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
  const landing = new URL(page.pathname, page.origin);
  landing.searchParams.set('mode', 'desktop');
  if (refTag) landing.searchParams.set('ref', refTag);
  landing.hash = 'install';
  return landing.href;
}

export function desktopDownloadHref(download, pageUrl, refTag, accountsOrigin = ACCOUNTS_ORIGIN) {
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
    if (!response.ok) return { status: 'none' };
    const body = await response.json();
    const status = body?.signedIn === true ? parseEarlyAccessStatus(body?.user?.earlyAccess) : undefined;
    if (!status) return { status: 'none' };
    const email = typeof body?.user?.email === 'string' && body.user.email ? body.user.email : undefined;
    return email ? { status, maskedEmail: email } : { status };
  } catch {
    return { status: 'none' };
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

function buildDownloadsView(release, pageUrl, refTag, browser, accountsOrigin) {
  const wrapper = createElement('div', 'desktop-downloads');
  const controls = createElement('div', 'desktop-download-controls');
  const recommended = recommendedDesktopDownload(release.downloads, browser);

  if (recommended) {
    const primary = createElement('a', 'button', `Download for ${PLATFORM_NAMES[recommended.platform]}`);
    primary.href = desktopDownloadHref(recommended, pageUrl, refTag, accountsOrigin);
    controls.append(primary);
  }

  const picker = createElement('details', 'desktop-picker');
  const summary = createElement('summary', recommended ? 'button quiet' : 'button', recommended ? 'Other downloads' : 'Choose a download');
  picker.append(summary);
  const optionsList = createElement('div', 'desktop-picker-list');
  for (const download of release.downloads) {
    const link = createElement('a', 'desktop-picker-item');
    link.href = desktopDownloadHref(download, pageUrl, refTag, accountsOrigin);
    link.append(createElement('span', null, desktopDownloadLabel(download)));
    link.append(createElement('span', 'desktop-file-size', formatBytesMb(download.bytes)));
    optionsList.append(link);
  }
  picker.append(optionsList);
  picker.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && picker.open) {
      picker.open = false;
      summary.focus();
    }
  });
  controls.append(picker);
  wrapper.append(controls);

  const metaText = recommended ? `Version ${release.version}, ${formatBytesMb(recommended.bytes)}` : `Version ${release.version}`;
  wrapper.append(createElement('p', 'desktop-meta', metaText));

  const checksums = createElement('details', 'desktop-checksums');
  checksums.append(createElement('summary', null, 'SHA-256 checksums'));
  const list = createElement('dl', 'desktop-checksum-list');
  for (const download of release.downloads) {
    const row = createElement('div', 'desktop-checksum-row');
    row.append(createElement('dt', null, desktopDownloadLabel(download)));
    const dd = createElement('dd');
    dd.append(createElement('code', null, download.sha256));
    row.append(dd);
    list.append(row);
  }
  checksums.append(list);
  wrapper.append(checksums);
  return wrapper;
}

function buildNoticeView(title, detail) {
  const box = createElement('div', 'desktop-notice');
  box.append(createElement('p', 'desktop-notice-title', title));
  box.append(createElement('p', 'desktop-notice-text', detail));
  return box;
}

function buildRequestForm({ maskedEmail, pageUrl, refTag, browser, accountsOrigin, turnstileKey, fetcher, onReceived }) {
  const form = createElement('form', 'desktop-gate-form');
  form.append(
    createElement(
      'p',
      'desktop-gate-intro',
      'Crucible desktop is in early access. We start with a small group who use the app and file issues, then open it wider.',
    ),
  );

  const row = createElement('div', 'desktop-gate-row');
  if (maskedEmail) {
    const emailField = createElement('div', 'desktop-field');
    emailField.append(createElement('span', 'desktop-label', 'Email'));
    emailField.append(createElement('span', 'desktop-signed-in', maskedEmail));
    row.append(emailField);
  } else {
    const emailField = createElement('label', 'desktop-field');
    emailField.append(createElement('span', 'desktop-label', 'Email'));
    const input = createElement('input');
    input.name = 'email';
    input.type = 'email';
    input.autocomplete = 'email';
    input.maxLength = 254;
    input.required = true;
    input.placeholder = 'you@example.com';
    emailField.append(input);
    row.append(emailField);
  }

  const osField = createElement('label', 'desktop-field desktop-field-os');
  osField.append(createElement('span', 'desktop-label', 'Operating system'));
  const select = createElement('select');
  select.name = 'platform';
  const defaultOs = detectDesktopPlatform(browser) ?? 'other';
  for (const [value, label] of Object.entries(PLATFORM_LABELS)) {
    const option = createElement('option', null, label);
    option.value = value;
    if (value === defaultOs) option.selected = true;
    select.append(option);
  }
  osField.append(select);
  row.append(osField);
  form.append(row);

  const useCaseField = createElement('label', 'desktop-field');
  useCaseField.append(createElement('span', 'desktop-label', 'What do you make in 3D?'));
  const textarea = createElement('textarea');
  textarea.name = 'useCase';
  textarea.rows = 3;
  textarea.maxLength = USE_CASE_LIMIT;
  textarea.required = true;
  textarea.placeholder = 'Product renders for a furniture shop';
  useCaseField.append(textarea);
  form.append(useCaseField);

  const turnstileSlot = createElement('div', 'desktop-turnstile');
  turnstileSlot.hidden = true;
  form.append(turnstileSlot);

  let turnstileToken = null;
  let turnstileWidgetId = null;
  let engaged = false;

  const activateTurnstile = () => {
    if (engaged || !turnstileKey) return;
    engaged = true;
    turnstileSlot.hidden = false;
    loadTurnstileApi()
      .then((api) => {
        turnstileWidgetId = api.render(turnstileSlot, {
          sitekey: turnstileKey,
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
  };
  form.addEventListener('focusin', activateTurnstile);

  const actions = createElement('div', 'desktop-gate-actions');
  const submitButton = createElement('button', 'button', 'Request access');
  submitButton.type = 'submit';
  actions.append(submitButton);

  const signInWrap = createElement('span', 'desktop-sign-in', 'Already applied? ');
  const signInLink = createElement('a', null, 'Sign in');
  signInLink.href = desktopSignInUrl(pageUrl, refTag, accountsOrigin);
  signInWrap.append(signInLink);
  actions.append(signInWrap);
  form.append(actions);

  const problem = createElement('p', 'desktop-problem');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  form.append(problem);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submitButton.disabled = true;
    submitButton.textContent = 'Sending request';
    problem.hidden = true;
    const data = new FormData(form);
    const payload = {
      ...(maskedEmail ? {} : { email: String(data.get('email') ?? '').trim() }),
      useCase: String(data.get('useCase') ?? '').trim(),
      platform: String(data.get('platform') ?? 'other'),
      ...(turnstileToken ? { turnstileToken } : {}),
      ...(refTag ? { ref: refTag } : {}),
    };
    const result = await submitEarlyAccessRequest(payload, fetcher, accountsOrigin);
    submitButton.disabled = false;
    submitButton.textContent = 'Request access';
    if (result.kind === 'received') {
      onReceived();
      return;
    }
    if (turnstileWidgetId !== null && window.turnstile) {
      turnstileToken = null;
      window.turnstile.reset(turnstileWidgetId);
    }
    problem.textContent = problemMessageFor(result);
    problem.hidden = false;
  });

  return form;
}

export function initInstallSwitcher(root = document, options = {}) {
  const tablist = root.querySelector('[data-install-tablist]');
  const tabs = [...root.querySelectorAll('[data-install-tab]')];
  const panels = [...root.querySelectorAll('[data-install-panel]')];
  const gateHost = root.querySelector('[data-desktop-gate]');
  if (!tablist || tabs.length === 0 || panels.length === 0) return null;

  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const browser = options.navigator ?? globalThis.navigator;
  const pageLocation = options.location ?? globalThis.location;
  const accountsOrigin = options.accountsOrigin ?? ACCOUNTS_ORIGIN;
  const refTag = refFromSearch(pageLocation?.search ?? '');
  let activeMode = modeFromLocation(pageLocation?.search ?? '', pageLocation?.hash ?? '');

  function selectMode(mode, { focusTab = false } = {}) {
    if (!INSTALL_MODES.includes(mode)) return;
    activeMode = mode;
    for (const tab of tabs) {
      const selected = tab.dataset.installTab === mode;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.toggleAttribute('focusgroupstart', selected);
      if (selected && focusTab) tab.focus();
    }
    for (const panel of panels) {
      const visible = panel.dataset.installPanel === mode;
      if (visible) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', 'until-found');
      }
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectMode(tab.dataset.installTab));
  }

  tablist.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(document.activeElement);
    if (index === -1) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === -1) return;
    event.preventDefault();
    selectMode(tabs[next].dataset.installTab, { focusTab: true });
  });

  // Keep Find-in-page matches inside a hidden tab synchronized with the selected tab button.
  for (const panel of panels) {
    panel.addEventListener('beforematch', () => selectMode(panel.dataset.installPanel));
  }

  for (const trigger of root.querySelectorAll('[data-select-install]')) {
    trigger.addEventListener('click', () => {
      const targetMode = trigger.dataset.selectInstall;
      if (INSTALL_MODES.includes(targetMode)) selectMode(targetMode);
    });
  }

  selectMode(activeMode);

  if (gateHost && fetcher && pageLocation) {
    const state = {
      release: parseDesktopRelease(DEFAULT_DESKTOP_RELEASE),
      status: statusHintFromSearch(pageLocation.search) ?? 'loading',
      maskedEmail: undefined,
      turnstileKey: null,
    };

    const renderGate = () => {
      clearElement(gateHost);
      gateHost.dataset.status = state.status;
      gateHost.setAttribute('aria-busy', String(state.status === 'loading'));
      if (state.status === 'loading') {
        gateHost.append(createElement('p', 'desktop-loading', 'Checking your access'));
        return;
      }
      if (state.status === 'approved' && state.release) {
        gateHost.append(buildDownloadsView(state.release, pageLocation.href, refTag, browser, accountsOrigin));
        return;
      }
      if (state.status === 'pending') {
        gateHost.append(buildNoticeView('Request received', 'We will email you when you are in.'));
        return;
      }
      if (state.status === 'rejected') {
        gateHost.append(
          buildNoticeView('Not in this round', 'Crucible desktop opens to more people after the first group. Check back here then.'),
        );
        return;
      }
      gateHost.append(
        buildRequestForm({
          maskedEmail: state.maskedEmail,
          pageUrl: pageLocation.href,
          refTag,
          browser,
          accountsOrigin,
          turnstileKey: state.turnstileKey,
          fetcher,
          onReceived: () => {
            state.status = 'pending';
            renderGate();
          },
        }),
      );
    };

    const canQueryAccounts = options.accountsOrigin ? true : isTrustedCodePawlOrigin(pageLocation.origin);
    if (!canQueryAccounts && state.status === 'loading') state.status = 'none';
    renderGate();

    Promise.all([
      fetcher('./desktop-release.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => parseDesktopRelease(data))
        .catch(() => null),
      canQueryAccounts ? fetchEarlyAccessSession(fetcher, accountsOrigin) : Promise.resolve({ status: state.status }),
      canQueryAccounts ? fetchTurnstileKey(fetcher, accountsOrigin) : Promise.resolve(null),
    ]).then(([manifest, session, turnstileKey]) => {
      if (manifest) state.release = manifest;
      state.status = session.status;
      state.maskedEmail = session.maskedEmail;
      state.turnstileKey = turnstileKey;
      renderGate();
    });
  }

  return { selectMode, getMode: () => activeMode };
}
