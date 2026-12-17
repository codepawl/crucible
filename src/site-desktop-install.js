// Setup flow for crucible.codepawl.com/install (Crucible Studio on the web, MCP server, and npm package).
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
  mcp: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z' },
  arrowRight: { viewBox: '0 0 20 20', d: 'M11.15 4.65a.5.5 0 0 1 .7 0l5 5a.5.5 0 0 1 0 .7l-5 5a.5.5 0 0 1-.7-.7L15.29 10.5H3.5a.5.5 0 0 1 0-1h11.79l-4.14-4.15a.5.5 0 0 1 0-.7Z' },
  arrowLeft: { viewBox: '0 0 20 20', d: 'M8.85 4.65a.5.5 0 0 0-.7 0l-5 5a.5.5 0 0 0 0 .7l5 5a.5.5 0 0 0 .7-.7L4.71 10.5H16.5a.5.5 0 0 0 0-1H4.71l4.14-4.15a.5.5 0 0 0 0-.7Z' },
  check: { viewBox: '0 0 20 20', d: 'M16.18 5.28a.6.6 0 0 1 .04.85l-7.5 8.25a.6.6 0 0 1-.87.02L3.78 10.4a.6.6 0 1 1 .84-.86l3.63 3.57 7.08-7.79a.6.6 0 0 1 .85-.04Z' },
  copy: { viewBox: '0 0 20 20', d: 'M7.5 3.5A1.5 1.5 0 0 1 9 2h6.5A1.5 1.5 0 0 1 17 3.5V12a1.5 1.5 0 0 1-1.5 1.5H14v-1.2h1.5a.3.3 0 0 0 .3-.3V3.5a.3.3 0 0 0-.3-.3H9a.3.3 0 0 0-.3.3V5H7.5V3.5ZM4.5 6.5A1.5 1.5 0 0 0 3 8v8.5A1.5 1.5 0 0 0 4.5 18H11a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 11 6.5H4.5Zm0 1.2H11a.3.3 0 0 1 .3.3v8.5a.3.3 0 0 1-.3.3H4.5a.3.3 0 0 1-.3-.3V8a.3.3 0 0 1 .3-.3Z' },
  package: { viewBox: '0 0 20 20', d: 'M10 2.3a.6.6 0 0 1 .29.07l6.6 3.7a.6.6 0 0 1 .31.53v6.8a.6.6 0 0 1-.31.53l-6.6 3.7a.6.6 0 0 1-.58 0l-6.6-3.7a.6.6 0 0 1-.31-.53V6.6a.6.6 0 0 1 .31-.53l6.6-3.7a.6.6 0 0 1 .29-.07Zm0 1.29L4.63 6.6 10 9.61l5.37-3.01L10 3.59ZM4 7.62v5.43l5.4 3.03v-5.43L4 7.62Zm12 0-5.4 3.03v5.43l5.4-3.03V7.62Z' },
  terminal: { viewBox: '0 0 20 20', d: 'M3.5 4A1.5 1.5 0 0 0 2 5.5v9A1.5 1.5 0 0 0 3.5 16h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16.5 4h-13Zm0 1.2h13a.3.3 0 0 1 .3.3v9a.3.3 0 0 1-.3.3h-13a.3.3 0 0 1-.3-.3v-9a.3.3 0 0 1 .3-.3Zm2.33 2.38a.6.6 0 0 1 .85 0l2.2 2.2a.6.6 0 0 1 0 .84l-2.2 2.2a.6.6 0 1 1-.85-.84L7.6 10.2 5.83 8.42a.6.6 0 0 1 0-.84ZM10.4 12.2a.6.6 0 0 1 .6-.6h3a.6.6 0 1 1 0 1.2h-3a.6.6 0 0 1-.6-.6Z' },
  braces: { viewBox: '0 0 20 20', d: 'M6.8 3.2A1.8 1.8 0 0 0 5 5v3.1a1.2 1.2 0 0 1-.85 1.15.6.6 0 0 0 0 1.15A1.2 1.2 0 0 1 5 11.55V15a1.8 1.8 0 0 0 1.8 1.8h.7a.6.6 0 1 0 0-1.2h-.7a.6.6 0 0 1-.6-.6v-3.45a2.4 2.4 0 0 0-.82-1.8 2.4 2.4 0 0 0 .82-1.8V5a.6.6 0 0 1 .6-.6h.7a.6.6 0 1 0 0-1.2h-.7Zm6.4 0h-.7a.6.6 0 1 0 0 1.2h.7a.6.6 0 0 1 .6.6v2.95a2.4 2.4 0 0 0 .82 1.8 2.4 2.4 0 0 0-.82 1.8V15a.6.6 0 0 1-.6.6h-.7a.6.6 0 1 0 0 1.2h.7A1.8 1.8 0 0 0 15 15v-3.45a1.2 1.2 0 0 1 .85-1.15.6.6 0 0 0 0-1.15A1.2 1.2 0 0 1 15 8.1V5a1.8 1.8 0 0 0-1.8-1.8Z' },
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

/** Interactive setup page for Crucible Studio (web) and MCP / npm setup. */
export function initInstallWizard(root = document, options = {}) {
  const stage = root.querySelector('[data-wizard-stage]');
  if (!stage) return null;

  const progressTrack = root.querySelector('[data-wizard-progress]');
  const signInHeader = root.querySelector('[data-wizard-signin]');
  const announcer = root.querySelector('[data-wizard-announcer]');
  const promptBanner = root.querySelector('[data-wizard-prompt]');

  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const pageLocation = options.location ?? globalThis.location;
  const refTag = refFromSearch(pageLocation?.search ?? '');
  const queuedPrompt = promptFromSearch(pageLocation?.search ?? '');
  const initialMode = modeFromLocation(pageLocation?.search ?? '', pageLocation?.hash ?? '');

  if (signInHeader) signInHeader.hidden = true;
  if (progressTrack) progressTrack.hidden = true;

  const state = {
    step: initialMode === 'mcp' ? 'mcp' : 'choose',
    npmInstallCommand: 'npm i @codepawlhq/crucible',
    packageManager: 'npm',
    queuedPrompt,
  };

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

  const buildStepHead = ({ title, lede }) => {
    const head = createElement('div', 'wizard-head');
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
      title: 'How do you want to use Crucible?',
      lede: 'Open Crucible Studio in the browser or install the engine for your AI agent.',
    }));

    const choices = createElement('div', 'wizard-choices install-paths');

    const studioChoice = createElement('a', 'wizard-choice');
    studioChoice.href = studioLaunchUrl(state.queuedPrompt, refTag);
    studioChoice.dataset.choose = 'studio';
    const studioText = createElement('span', 'wizard-choice-text');
    studioText.append(createElement('span', 'wizard-choice-title', 'Crucible Studio'));
    studioText.append(createElement('span', 'wizard-choice-desc', 'Browser 3D and 2D video studio with built-in AI director and open MCP.'));
    const studioFooter = createElement('span', 'wizard-choice-footer');
    studioFooter.append(createElement('span', null, 'Open Crucible Studio'), createIcon('arrowRight', 'icon wizard-choice-arrow'));
    studioChoice.append(createDoodle('desktopWindow'), studioText, studioFooter);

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

    choices.append(studioChoice, mcpChoice);
    step.append(choices);

    return step;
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
    actions.append(makeBackButton('choose'));
    const docsLink = createElement('a', 'button quiet', 'Read docs');
    docsLink.href = '/docs';
    actions.append(docsLink);
    step.append(actions);

    return step;
  };

  const render = () => {
    clearElement(stage);
    stage.dataset.step = state.step;
    stage.setAttribute('aria-busy', 'false');
    stage.append(state.step === 'mcp' ? buildMcpStep() : buildChooseStep());
  };

  const goTo = (nextStep, direction = 'forward') => {
    state.step = nextStep === 'mcp' ? 'mcp' : 'choose';
    render();
    const reducedMotion = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reducedMotion && direction && stage.firstChild?.classList) {
      stage.firstChild.classList.add(direction === 'backward' ? 'is-entering-backward' : 'is-entering-forward');
    }
  };

  render();

  if (fetcher && pageLocation) {
    fetcher('./release.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (typeof data?.installCommand === 'string' && data.installCommand.trim()) {
          state.npmInstallCommand = data.installCommand.trim();
          if (state.step === 'mcp') render();
        }
      })
      .catch(() => {});
  }

  return {
    getStep: () => state.step,
    goTo,
  };
}
