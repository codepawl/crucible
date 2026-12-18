// Setup page for crucible.codepawl.com/install (MCP server and npm package). Studio links leave for studio.codepawl.com.
export const STUDIO_URL = 'https://studio.codepawl.com';
export const USE_CASE_LIMIT = 1000;

const INSTALL_MODES = ['studio', 'mcp', 'desktop'];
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
const SVG_NS = 'http://www.w3.org/2000/svg';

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

export function studioLaunchUrl(prompt, refTag) {
  const url = new URL('/', STUDIO_URL);
  if (prompt) url.searchParams.set('prompt', prompt);
  if (refTag) url.searchParams.set('ref', refTag);
  return url.href;
}

export function modeFromLocation(search, hash) {
  const params = new URLSearchParams(search);
  const queryMode = params.get('mode')?.toLowerCase();
  if (queryMode === 'mcp') return 'mcp';
  if (queryMode === 'studio' || queryMode === 'desktop') return 'studio';
  const cleanHash = String(hash ?? '').replace(/^#/, '').toLowerCase();
  if (cleanHash === 'mcp') return 'mcp';
  if (cleanHash === 'studio' || cleanHash === 'desktop') return 'studio';
  return undefined;
}

/** Redirects legacy /#install, /#studio, /#desktop, and /#mcp links on the home page to /install. */
export function legacyInstallRedirectUrl(locationLike) {
  if (!locationLike) return null;
  const pathname = locationLike.pathname ?? '/';
  if (pathname !== '/' && pathname !== '/index.html') return null;
  const cleanHash = String(locationLike.hash ?? '').replace(/^#/, '').toLowerCase();
  const params = new URLSearchParams(locationLike.search ?? '');
  const legacyHash = cleanHash === 'install' || cleanHash === 'studio' || cleanHash === 'desktop' || cleanHash === 'mcp';
  const legacyQuery = INSTALL_MODES.includes(params.get('mode')?.toLowerCase()) || params.has('early-access');
  if (!legacyHash && !legacyQuery) return null;

  const nextParams = new URLSearchParams();
  const mode = modeFromLocation(locationLike.search ?? '', locationLike.hash ?? '');
  if (mode) nextParams.set('mode', mode);
  const refTag = refFromSearch(locationLike.search ?? '');
  if (refTag) nextParams.set('ref', refTag);
  const queuedPrompt = promptFromSearch(locationLike.search ?? '');
  if (queuedPrompt) nextParams.set('prompt', queuedPrompt);

  const query = nextParams.toString();
  return query ? `/install?${query}` : '/install';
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
  check: { viewBox: '0 0 20 20', d: 'M16.18 5.28a.6.6 0 0 1 .04.85l-7.5 8.25a.6.6 0 0 1-.87.02L3.78 10.4a.6.6 0 1 1 .84-.86l3.63 3.57 7.08-7.79a.6.6 0 0 1 .85-.04Z' },
  copy: { viewBox: '0 0 20 20', d: 'M7.5 3.5A1.5 1.5 0 0 1 9 2h6.5A1.5 1.5 0 0 1 17 3.5V12a1.5 1.5 0 0 1-1.5 1.5H14v-1.2h1.5a.3.3 0 0 0 .3-.3V3.5a.3.3 0 0 0-.3-.3H9a.3.3 0 0 0-.3.3V5H7.5V3.5ZM4.5 6.5A1.5 1.5 0 0 0 3 8v8.5A1.5 1.5 0 0 0 4.5 18H11a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 11 6.5H4.5Zm0 1.2H11a.3.3 0 0 1 .3.3v8.5a.3.3 0 0 1-.3.3H4.5a.3.3 0 0 1-.3-.3V8a.3.3 0 0 1 .3-.3Z' },
  package: { viewBox: '0 0 20 20', d: 'M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z' },
  terminal: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z' },
  braces: { viewBox: '0 0 20 20', d: 'M6.8 3.2A1.8 1.8 0 0 0 5 5v3.1a1.2 1.2 0 0 1-.85 1.15.6.6 0 0 0 0 1.15A1.2 1.2 0 0 1 5 11.55V15a1.8 1.8 0 0 0 1.8 1.8h.7a.6.6 0 1 0 0-1.2h-.7a.6.6 0 0 1-.6-.6v-3.45a2.4 2.4 0 0 0-.82-1.8 2.4 2.4 0 0 0 .82-1.8V5a.6.6 0 0 1 .6-.6h.7a.6.6 0 1 0 0-1.2h-.7Zm6.4 0h-.7a.6.6 0 1 0 0 1.2h.7a.6.6 0 0 1 .6.6v2.95a2.4 2.4 0 0 0 .82 1.8 2.4 2.4 0 0 0-.82 1.8V15a.6.6 0 0 1-.6.6h-.7a.6.6 0 1 0 0 1.2h.7A1.8 1.8 0 0 0 15 15v-3.45a1.2 1.2 0 0 1 .85-1.15.6.6 0 0 0 0-1.15A1.2 1.2 0 0 1 15 8.1V5a1.8 1.8 0 0 0-1.8-1.8Z' },
};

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
    svg.append(shape);
  }
  return svg;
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

/** Where /install sends a visitor who came for Studio: a studio mode link, or a prompt queued without the MCP mode. */
export function studioRedirectFromLocation(locationLike) {
  const search = locationLike?.search ?? '';
  const mode = modeFromLocation(search, locationLike?.hash ?? '');
  const queuedPrompt = promptFromSearch(search);
  if (mode === 'mcp') return null;
  if (mode !== 'studio' && !queuedPrompt) return null;
  return studioLaunchUrl(queuedPrompt, refFromSearch(search));
}

/** The /install page: the MCP server and npm package setup. Studio links go straight to studio.codepawl.com. */
export function initInstallWizard(root = document, options = {}) {
  const stage = root.querySelector('[data-wizard-stage]');
  if (!stage) return null;

  const pageLocation = options.location ?? globalThis.location;
  const studioUrl = studioRedirectFromLocation(pageLocation);
  if (studioUrl) {
    const navigate = options.navigate ?? ((url) => pageLocation.replace(url));
    navigate(studioUrl);
    return { getStep: () => 'studio', redirectedTo: studioUrl };
  }

  const progressTrack = root.querySelector('[data-wizard-progress]');
  const signInHeader = root.querySelector('[data-wizard-signin]');
  const announcer = root.querySelector('[data-wizard-announcer]');
  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);

  if (signInHeader) signInHeader.hidden = true;
  if (progressTrack) progressTrack.hidden = true;

  const state = {
    npmInstallCommand: 'npm i @codepawlhq/crucible',
    packageManager: 'npm',
  };

  const announce = (text) => {
    if (announcer) announcer.textContent = text;
  };

  const buildStepHead = ({ title, lede }) => {
    const head = createElement('div', 'wizard-head');
    head.append(createElement('h1', null, title));
    if (lede) head.append(createElement('p', 'wizard-lede', lede));
    return head;
  };

  const buildMcpStep = () => {
    const step = createElement('section', 'wizard-step');
    step.dataset.step = 'mcp';

    step.append(buildStepHead({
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
    const docsLink = createElement('a', 'button quiet', 'Read docs');
    docsLink.href = '/docs';
    actions.append(docsLink);
    step.append(actions);

    return step;
  };

  const render = () => {
    clearElement(stage);
    stage.dataset.step = 'mcp';
    stage.setAttribute('aria-busy', 'false');
    stage.append(buildMcpStep());
  };

  render();

  if (fetcher && pageLocation) {
    fetcher('./release.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (typeof data?.installCommand === 'string' && data.installCommand.trim()) {
          state.npmInstallCommand = data.installCommand.trim();
          render();
        }
      })
      .catch(() => {});
  }

  return { getStep: () => 'mcp' };
}
