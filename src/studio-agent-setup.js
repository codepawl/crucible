// Step 2 of first-run setup and the Settings -> AI Agents pane: live Crucible Account and MCP agent status,
// 1-click harness configuration, custom config / setup prompt fallback, and AI workflow preferences.
import { ACCOUNT_CHANGED_EVENT } from './studio-account.js';
import { AGENT_BRAND_ICONS, createBrandIcon } from './studio-brand-icons.js';
import { STUDIO_ACTION_ICONS, leadWithActionIcon } from './studio-icons.js';
import { registerStudioStyle } from './studio-registry.js';

export const KNOWN_AGENT_HARNESSES = Object.freeze([
  Object.freeze({ id: 'claude-code', name: 'Claude Code' }),
  Object.freeze({ id: 'cursor', name: 'Cursor' }),
  Object.freeze({ id: 'antigravity', name: 'Antigravity' }),
  Object.freeze({ id: 'codex', name: 'Codex' }),
  Object.freeze({ id: 'windsurf', name: 'Windsurf' }),
  Object.freeze({ id: 'opencode', name: 'OpenCode' }),
]);

export const AI_WORKFLOW_PREFERENCES = Object.freeze([
  Object.freeze({ name: 'aiBubbleOnSelect', label: 'Quick AI bubble on select', kind: 'toggle', icon: 'agent' }),
  Object.freeze({ name: 'aiAutoAttachSelection', label: 'Auto-attach selection to AI', kind: 'toggle', icon: 'node' }),
  Object.freeze({ name: 'agentCursorVisible', label: 'Show AI cursor in viewport', kind: 'toggle', icon: 'select' }),
  Object.freeze({ name: 'aiPanelCollapsedOnStart', label: 'Start with Agent panel collapsed', kind: 'toggle', icon: 'panels' }),
  Object.freeze({
    name: 'aiBubblePosition',
    label: 'Quick bubble placement',
    kind: 'choice',
    icon: 'handle',
    options: Object.freeze([
      Object.freeze({ value: 'selection', label: 'Near selection' }),
      Object.freeze({ value: 'corner', label: 'Corner' }),
    ]),
  }),
]);

const PRIMARY_SETUP_PREFERENCES = new Set(['aiBubbleOnSelect', 'aiAutoAttachSelection']);

registerStudioStyle(`
.crucible-studio-agent-setup {
  display: grid;
  align-content: start;
  gap: var(--studio-space-16);
  min-inline-size: 0;
}
.crucible-studio-agent-section {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-section[hidden] {
  display: none;
}
.crucible-studio-agent-section-title {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-status-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-status-details {
  display: block;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 6%, transparent));
}
.crucible-studio-agent-status-details:not([open]) > .crucible-studio-agent-status-body {
  display: none;
}
.crucible-studio-agent-status-details[open] {
  padding: var(--studio-space-8) var(--studio-space-12);
}
.crucible-studio-agent-status-details[open] > .crucible-studio-agent-status-body {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  margin-block-start: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-status-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  min-block-size: 28px;
  min-inline-size: 0;
  cursor: pointer;
  list-style: none;
}
.crucible-studio-agent-status-summary::-webkit-details-marker {
  display: none;
}
.crucible-studio-agent-status-summary-left {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-status-summary-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-ok);
}
.crucible-studio-agent-status-summary-text {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-status-brand-icons {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-agent-status-summary-right {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio-agent-status-manage {
  color: var(--studio-muted);
  font-size: 11.5px;
  font-weight: 600;
}
.crucible-studio-agent-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: var(--studio-space-8);
  min-block-size: 36px;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 6%, transparent));
}
.crucible-studio-agent-status-label {
  flex: 1 1 auto;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-status-label > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-status-label > .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-muted);
}
.crucible-studio-brand-icon {
  flex: none;
  fill: currentColor;
  stroke: none;
}
.crucible-studio-agent-status-value {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-status-value > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-status-value[data-state="connected"] > .crucible-studio-icon,
.crucible-studio-agent-sign-in[data-state="signed-in"] > .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-ok);
}
.crucible-studio-agent-status-value[data-state="disconnected"] > .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-muted);
}
.crucible-studio-agent-sign-in {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}
.crucible-studio-agent-sign-in[data-state="signed-in"] {
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-sign-in[data-state="signed-in"] > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-sign-in-status {
  color: var(--studio-muted);
  font-size: 12px;
  white-space: nowrap;
}
.crucible-studio-harness-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-setup-dialog .crucible-studio-agent-setup { gap: var(--studio-space-12); }
.crucible-studio-setup-dialog .crucible-studio-harness-list,
.crucible-studio-setup-dialog .crucible-studio-agent-more-body,
.crucible-studio-setup-dialog .crucible-studio-agent-prefs {
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-8);
}
.crucible-studio-setup-dialog .crucible-studio-setting { min-block-size: 32px; }
.crucible-studio-agent-more {
  display: block;
  min-inline-size: 0;
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-agent-more:not([open]) > .crucible-studio-agent-more-body {
  display: none;
}
.crucible-studio-agent-more[open] > .crucible-studio-agent-more-body {
  margin-block-start: var(--studio-space-8);
}
.crucible-studio-agent-more-summary {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  cursor: pointer;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
  list-style: none;
}
.crucible-studio-agent-more-summary::-webkit-details-marker {
  display: none;
}
.crucible-studio-agent-more-summary > .crucible-studio-chevron {
  inline-size: 14px;
  block-size: 14px;
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio-agent-more[open] > .crucible-studio-agent-more-summary > .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-agent-more-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-harness-fallback-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--studio-space-8);
}
.crucible-studio-setting-label {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-setting-label > .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-muted);
}
.crucible-studio-harness-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: var(--studio-space-8);
  min-block-size: 36px;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 6%, transparent));
}
.crucible-studio-harness-info {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-harness-info > .crucible-studio-icon {
  flex: none;
}
.crucible-studio-harness-name {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
}
.crucible-studio-harness-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  padding: 2px var(--studio-space-8);
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
  color: var(--studio-muted);
}
.crucible-studio-harness-badge[data-state="connected"] {
  background: color-mix(in srgb, var(--studio-ok) 18%, transparent);
  color: color-mix(in srgb, var(--studio-ok) 85%, var(--studio-text));
}
.crucible-studio-harness-badge[data-state="connected"] > .crucible-studio-icon {
  inline-size: 12px;
  block-size: 12px;
}
.crucible-studio-harness-badge[data-state="detected"] {
  background: color-mix(in srgb, var(--studio-accent) 18%, transparent);
  color: var(--studio-text);
}
.crucible-studio-harness-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: var(--studio-space-8);
}
.crucible-studio dialog .crucible-studio-agent-setup button.crucible-studio-agent-btn {
  flex: none;
  min-block-size: 28px;
  border: 1px solid var(--studio-border);
  background: var(--studio-bg);
  color: var(--studio-text);
  padding: var(--studio-space-4) var(--studio-space-12);
  font-size: 12px;
}
.crucible-studio dialog .crucible-studio-agent-setup button.crucible-studio-agent-icon-btn {
  flex: none;
  inline-size: 28px;
  block-size: 28px;
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 0;
  border: 1px solid var(--studio-border);
  background: var(--studio-bg);
  color: var(--studio-text);
}
.crucible-studio dialog .crucible-studio-agent-setup button.crucible-studio-agent-icon-btn > .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
}
.crucible-studio-agent-note {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12px;
}
.crucible-studio-agent-error[hidden],
.crucible-studio-agent-error:empty {
  display: none;
}
.crucible-studio-agent-error {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8) var(--studio-space-12);
  border: 1px solid color-mix(in srgb, var(--studio-warning) 55%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-warning) 10%, transparent);
  color: var(--studio-text);
  font-size: 12px;
}
.crucible-studio-agent-error .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-warning);
}
.crucible-studio-agent-prefs {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
`);

export async function readSignInState(builtInAgent, account) {
  if (account) {
    if (typeof account.isSignedIn === 'function') {
      const signedIn = Boolean(await account.isSignedIn());
      if (!signedIn) return { signedIn: false };
      const info = typeof account.get === 'function' ? await account.get() : null;
      return { signedIn: true, name: info?.name, email: info?.email };
    }
    if (typeof account.get === 'function') {
      const answer = await account.get();
      return { signedIn: Boolean(answer?.signedIn), name: answer?.name, email: answer?.email };
    }
  }
  if (builtInAgent && typeof builtInAgent.isSignedIn === 'function') {
    return { signedIn: Boolean(await builtInAgent.isSignedIn()) };
  }
  return { signedIn: false };
}

export function normalizeHarnessList(report) {
  const entries = Array.isArray(report) ? report : (report?.harnesses ?? report?.items ?? []);
  return entries
    .filter(entry => entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim() !== '')
    .map(entry => ({
      id: entry.id.trim(),
      name: typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : entry.id.trim(),
      detected: Boolean(entry.detected ?? entry.installed ?? entry.connected ?? entry.configured),
      connected: Boolean(entry.connected ?? entry.configured),
      configPath: typeof entry.configPath === 'string' ? entry.configPath : null,
    }));
}

export function harnessStatusBadgeText(harness) {
  if (harness.connected) return 'Connected';
  if (harness.detected) return 'Detected';
  return 'Not installed';
}

export function createCrucibleSignInControl({
  documentReference,
  createElement,
  createIcon,
  builtInAgent,
  account,
  signInLabel = 'Sign in to Crucible',
  showSignedOutText = false,
  lazy = false,
  listenAccountChanged = true,
  onStateChange = () => {},
}) {
  const control = createElement(documentReference, 'span', {
    className: 'crucible-studio-agent-sign-in',
    attributes: { 'aria-live': 'polite' },
  });
  const signInHandler = typeof builtInAgent?.signIn === 'function'
    ? () => builtInAgent.signIn()
    : typeof account?.signIn === 'function'
      ? () => account.signIn()
      : null;
  const signInButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-agent-btn',
    textContent: signInLabel,
  });
  leadWithActionIcon(signInButton, createIcon(documentReference, STUDIO_ACTION_ICONS.signIn), STUDIO_ACTION_ICONS.signIn);

  let latestTicket = 0;
  let lastState = { signedIn: false };

  function showSignedOut(waiting) {
    control.dataset.state = waiting ? 'waiting' : 'signed-out';
    signInButton.disabled = waiting;
    const buttonText = waiting ? 'Finish in your browser' : signInLabel;
    signInButton.replaceChildren(
      createIcon(documentReference, STUDIO_ACTION_ICONS.signIn),
      createElement(documentReference, 'span', { textContent: buttonText }),
    );
    const parts = [];
    if (showSignedOutText && !waiting) {
      parts.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-sign-in-status', textContent: 'Not signed in' }));
    }
    if (signInHandler) {
      parts.push(signInButton);
    } else if (!showSignedOutText) {
      parts.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-sign-in-status', textContent: 'Not signed in' }));
    }
    control.replaceChildren(...parts);
  }

  function showSignedIn(who) {
    control.dataset.state = 'signed-in';
    const identity = who?.name || who?.email;
    control.replaceChildren(
      createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn),
      createElement(documentReference, 'span', { textContent: identity ? `Signed in as ${identity}` : 'Signed in' }),
    );
  }

  function applyState(state) {
    lastState = state;
    if (state?.signedIn) showSignedIn(state);
    else showSignedOut(false);
  }

  async function refresh() {
    const ticket = ++latestTicket;
    try {
      const state = await readSignInState(builtInAgent, account);
      if (ticket !== latestTicket) return state;
      if (!state.signedIn && lastState.signedIn && !account && builtInAgent) {
        return lastState;
      }
      applyState(state);
      onStateChange(state);
      return state;
    } catch {
      if (ticket !== latestTicket) return { signedIn: false };
      applyState({ signedIn: false });
      onStateChange({ signedIn: false });
      return { signedIn: false };
    }
  }

  signInButton.addEventListener('click', async () => {
    if (!signInHandler) return;
    showSignedOut(true);
    try {
      const answer = await signInHandler();
      if (answer && answer.signedIn === false) {
        applyState({ signedIn: false });
        onStateChange({ signedIn: false });
        return;
      }
      const state = await readSignInState(builtInAgent, account).catch(() => null);
      if (state?.signedIn) {
        applyState(state);
        onStateChange(state);
      } else if (answer?.signedIn) {
        const fallback = { signedIn: true, name: answer.name, email: answer.email };
        applyState(fallback);
        onStateChange(fallback);
      } else {
        applyState({ signedIn: false });
        onStateChange({ signedIn: false });
      }
    } catch {
      applyState({ signedIn: false });
    }
  });

  showSignedOut(false);
  const onAccountChanged = () => { refresh(); };
  if (listenAccountChanged) {
    documentReference.addEventListener?.(ACCOUNT_CHANGED_EVENT, onAccountChanged);
  }
  if (!lazy) refresh();

  return {
    element: control,
    refresh,
    setState: applyState,
    dispose: () => {
      if (listenAccountChanged) {
        documentReference.removeEventListener?.(ACCOUNT_CHANGED_EVENT, onAccountChanged);
      }
    },
  };
}

function createActionButton(documentReference, createElement, createIcon, label, iconName, className = 'crucible-studio-agent-btn') {
  const button = createElement(documentReference, 'button', { type: 'button', className, textContent: label });
  leadWithActionIcon(button, createIcon(documentReference, iconName), iconName);
  return button;
}

/**
 * Builds the AI Agents configuration panel reused by Setup Step 2 and Settings -> AI Agents.
 */
export function createAgentSetupPanel({
  documentReference,
  createElement,
  createIcon,
  readPreferences,
  changePreferences,
  copyAgentPrompt,
  builtInAgent,
  account,
  agentHarnesses,
  mode = 'settings',
  showAccountStatus = true,
  showCustomization = true,
  lazy = false,
  listenAccountChanged = true,
}) {
  const errorBox = createElement(documentReference, 'div', { className: 'crucible-studio-agent-error', attributes: { role: 'alert' } });
  errorBox.hidden = true;

  function showError(message) {
    if (!message) {
      errorBox.hidden = true;
      errorBox.replaceChildren();
      return;
    }
    errorBox.hidden = false;
    errorBox.replaceChildren(
      createIcon(documentReference, 'warning'),
      createElement(documentReference, 'span', { textContent: String(message) }),
    );
  }

  // 1. Live Status Bar (unified single-column rows + auto-minimizing details summary when signed in or connected)
  let lastSignInState = { signedIn: false };
  let lastConnectedHarnesses = [];
  let wasMinimized = false;

  const signInControl = showAccountStatus
    ? createCrucibleSignInControl({
      documentReference,
      createElement,
      createIcon,
      builtInAgent,
      account,
      signInLabel: 'Sign in',
      showSignedOutText: true,
      lazy,
      listenAccountChanged,
      onStateChange: state => {
        lastSignInState = state ?? { signedIn: false };
        updateConnectionView();
      },
    })
    : null;
  const accountStatusRow = signInControl
    ? createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-agent-status-row', dataset: { status: 'account' } },
      createElement(
        documentReference,
        'span',
        { className: 'crucible-studio-agent-status-label' },
        createIcon(documentReference, 'account'),
        createElement(documentReference, 'span', { textContent: 'Crucible Account' }),
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-harness-actions' }, signInControl.element),
    )
    : null;

  const mcpStatusValue = createElement(documentReference, 'span', {
    className: 'crucible-studio-agent-status-value',
    dataset: { state: 'disconnected' },
  });
  const refreshButton = createActionButton(documentReference, createElement, createIcon, 'Refresh', STUDIO_ACTION_ICONS.reload);
  refreshButton.dataset.action = 'refresh-harnesses';
  const mcpStatusRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-status-row', dataset: { status: 'mcp' } },
    createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-agent-status-label' },
      createBrandIcon(documentReference, 'mcp', { size: 15 }),
      createElement(documentReference, 'span', { textContent: 'Your own agent (MCP)' }),
    ),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-harness-actions' },
      mcpStatusValue,
      refreshButton,
    ),
  );
  const statusList = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-status-list' },
    ...(accountStatusRow ? [accountStatusRow] : []),
    mcpStatusRow,
  );

  const summaryCheckIcon = createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn);
  summaryCheckIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-agent-status-summary-icon');
  const summaryTextSpan = createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-summary-text' });
  const summaryBrandIcons = createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-brand-icons' });
  const compactRefreshButton = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-agent-icon-btn',
      title: 'Refresh',
      dataset: { action: 'refresh-harnesses-compact' },
      attributes: { 'aria-label': 'Refresh connection status' },
    },
    createIcon(documentReference, STUDIO_ACTION_ICONS.reload),
  );
  const statusSummary = createElement(
    documentReference,
    'summary',
    { className: 'crucible-studio-agent-status-summary' },
    createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-agent-status-summary-left' },
      summaryCheckIcon,
      summaryTextSpan,
      summaryBrandIcons,
    ),
    createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-agent-status-summary-right' },
      createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-manage', textContent: 'Manage' }),
      compactRefreshButton,
    ),
  );
  const statusDetailsBody = createElement(documentReference, 'div', { className: 'crucible-studio-agent-status-body' });
  const statusDetails = createElement(
    documentReference,
    'details',
    { className: 'crucible-studio-agent-status-details' },
    statusSummary,
    statusDetailsBody,
  );
  const connectionContainer = createElement(documentReference, 'div', { className: 'crucible-studio-agent-status-list' }, statusList);

  // 2. Own Agent Harness Manager
  function createDetailsDisclosure(summaryText, groupName) {
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const summary = createElement(
      documentReference,
      'summary',
      { className: 'crucible-studio-agent-more-summary' },
      chevron,
      createElement(documentReference, 'span', { textContent: summaryText }),
    );
    const body = createElement(documentReference, 'div', { className: 'crucible-studio-agent-more-body' });
    const details = createElement(
      documentReference,
      'details',
      { className: 'crucible-studio-agent-more', dataset: { agentMore: groupName } },
      summary,
      body,
    );
    return { details, body };
  }

  const harnessList = createElement(documentReference, 'div', { className: 'crucible-studio-harness-list' });
  const copyPromptButtons = [];

  function showCopied(copied) {
    const iconName = copied ? STUDIO_ACTION_ICONS.copied : STUDIO_ACTION_ICONS.copyPrompt;
    for (const button of copyPromptButtons) {
      button.dataset.actionIcon = iconName;
      button.replaceChildren(
        createIcon(documentReference, iconName),
        createElement(documentReference, 'span', { textContent: copied ? 'Copied' : 'Copy setup prompt' }),
      );
    }
  }

  async function handleCopyPrompt() {
    let copied = false;
    if (typeof agentHarnesses?.getSetupPrompt === 'function') {
      try {
        const promptText = await agentHarnesses.getSetupPrompt();
        if (typeof promptText === 'string' && promptText.trim() !== '') {
          await navigator.clipboard.writeText(promptText);
          copied = true;
        }
      } catch {
        copied = false;
      }
    }
    if (!copied && typeof copyAgentPrompt === 'function') {
      copied = await copyAgentPrompt({ announceResult: false });
    }
    showCopied(copied);
  }

  function createCopyPromptButton(actionName) {
    const button = createActionButton(documentReference, createElement, createIcon, 'Copy setup prompt', STUDIO_ACTION_ICONS.copyPrompt);
    button.dataset.action = actionName;
    button.addEventListener('click', handleCopyPrompt);
    copyPromptButtons.push(button);
    return button;
  }

  const copyPromptButton = createCopyPromptButton('copy-prompt');
  const directCopyPromptButton = createCopyPromptButton('copy-prompt-direct');
  const fallbackActionsRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-harness-fallback-actions' },
    directCopyPromptButton,
  );
  const moreHarnessesDisclosure = createDetailsDisclosure('Other harnesses & manual setup', 'harnesses');

  const pickConfigButton = typeof agentHarnesses?.pickAndConfigure === 'function'
    ? createActionButton(documentReference, createElement, createIcon, 'Add config file…', STUDIO_ACTION_ICONS.loadFile)
    : null;
  if (pickConfigButton) {
    pickConfigButton.dataset.action = 'pick-config';
    pickConfigButton.addEventListener('click', async () => {
      showError(null);
      pickConfigButton.disabled = true;
      try {
        const result = await agentHarnesses.pickAndConfigure();
        if (result && result.ok === false && result.error) showError(result.error);
      } catch (error) {
        showError(error?.message || 'Could not update the config file.');
      } finally {
        pickConfigButton.disabled = false;
        await refreshHarnesses();
      }
    });
  }

  const otherHarnessRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-harness-row', dataset: { harness: 'other' } },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-harness-info' },
      createBrandIcon(documentReference, 'mcp', { size: 16 }),
      createElement(documentReference, 'span', { className: 'crucible-studio-harness-name', textContent: 'Other harness' }),
    ),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-harness-actions' },
      ...(pickConfigButton ? [pickConfigButton] : []),
      copyPromptButton,
    ),
  );

  function renderMcpStatus(harnesses) {
    lastConnectedHarnesses = harnesses.filter(item => item.connected);
    const connectedNames = lastConnectedHarnesses.map(item => item.name);
    if (connectedNames.length > 0) {
      mcpStatusValue.dataset.state = 'connected';
      mcpStatusValue.replaceChildren(
        createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn),
        createElement(documentReference, 'span', { textContent: `Connected (${connectedNames.join(', ')})` }),
      );
    } else {
      mcpStatusValue.dataset.state = 'disconnected';
      mcpStatusValue.replaceChildren(
        createBrandIcon(documentReference, 'mcp', { size: 15 }),
        createElement(documentReference, 'span', { textContent: 'Not connected' }),
      );
    }
    updateConnectionView();
  }

  function buildHarnessRow(harness) {
    const state = harness.connected ? 'connected' : harness.detected ? 'detected' : 'not-installed';
    const badge = createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-harness-badge', dataset: { state } },
      ...(harness.connected ? [createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn)] : []),
      createElement(documentReference, 'span', { textContent: harnessStatusBadgeText(harness) }),
    );
    const actions = [badge];
    if (!harness.connected && typeof agentHarnesses?.autoConfigure === 'function') {
      const addButton = createActionButton(documentReference, createElement, createIcon, 'Auto-add', 'add');
      addButton.dataset.action = 'auto-add';
      addButton.dataset.harnessId = harness.id;
      addButton.addEventListener('click', async () => {
        showError(null);
        addButton.disabled = true;
        try {
          const result = await agentHarnesses.autoConfigure(harness.id);
          if (result && result.ok === false && result.error) showError(result.error);
        } catch (error) {
          showError(error?.message || `Could not configure ${harness.name}.`);
        } finally {
          addButton.disabled = false;
          await refreshHarnesses();
        }
      });
      actions.push(addButton);
    }
    const brandIcon = AGENT_BRAND_ICONS[harness.id]
      ? createBrandIcon(documentReference, harness.id, { size: 16 })
      : createIcon(documentReference, 'agent');
    return createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-harness-row', dataset: { harness: harness.id, state } },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-harness-info' },
        brandIcon,
        createElement(documentReference, 'span', { className: 'crucible-studio-harness-name', textContent: harness.name }),
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-harness-actions' }, ...actions),
    );
  }

  let detectTicket = 0;
  async function refreshHarnesses() {
    const ticket = ++detectTicket;
    if (typeof agentHarnesses?.detect !== 'function') {
      renderMcpStatus([]);
      const browserNote = createElement(documentReference, 'p', {
        className: 'crucible-studio-agent-note',
        textContent: 'Desktop app auto-detect is available in Crucible Studio desktop. Copy the setup prompt below for any MCP client.',
      });
      harnessList.replaceChildren(browserNote, otherHarnessRow);
      return;
    }
    try {
      const reported = await agentHarnesses.detect();
      if (ticket !== detectTicket) return;
      const harnesses = normalizeHarnessList(reported);
      const displayHarnesses = harnesses.length > 0
        ? harnesses
        : KNOWN_AGENT_HARNESSES.map(item => ({ ...item, detected: false, connected: false, configPath: null }));
      renderMcpStatus(displayHarnesses);
      const activeHarnesses = displayHarnesses.filter(item => item.detected || item.connected);
      const hasInstalled = activeHarnesses.length > 0;
      let topHarnesses = activeHarnesses;
      if (!hasInstalled) {
        const preferred = ['claude-code', 'cursor']
          .map(id => displayHarnesses.find(item => item.id === id))
          .filter(Boolean);
        topHarnesses = preferred.length > 0 ? preferred : displayHarnesses.slice(0, 2);
      }
      const topIds = new Set(topHarnesses.map(item => item.id));
      const moreHarnesses = displayHarnesses.filter(item => !topIds.has(item.id));
      moreHarnessesDisclosure.body.replaceChildren(...moreHarnesses.map(buildHarnessRow), otherHarnessRow);
      harnessList.replaceChildren(
        ...topHarnesses.map(buildHarnessRow),
        ...(!hasInstalled ? [fallbackActionsRow] : []),
        moreHarnessesDisclosure.details,
      );
    } catch (error) {
      if (ticket !== detectTicket) return;
      renderMcpStatus([]);
      showError(error?.message || 'Could not detect AI agent harnesses.');
      harnessList.replaceChildren(otherHarnessRow);
    }
  }

  refreshButton.addEventListener('click', () => {
    showError(null);
    refresh();
  });
  compactRefreshButton.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    showError(null);
    refresh();
  });

  // 3. AI Workflow Customization toggles
  const preferenceControls = new Map();
  const buildPreferenceRow = pref => {
    let control;
    if (pref.kind === 'choice') {
      control = createElement(
        documentReference,
        'select',
        {},
        ...pref.options.map(option => createElement(documentReference, 'option', { value: option.value, textContent: option.label })),
      );
      control.addEventListener('change', () => changePreferences({ [pref.name]: control.value }));
    } else {
      control = createElement(documentReference, 'input', { type: 'checkbox' });
      control.addEventListener('change', () => changePreferences({ [pref.name]: control.checked }));
    }
    control.dataset.setting = pref.name;
    preferenceControls.set(pref.name, control);
    const labelSpan = createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-setting-label' },
      createIcon(documentReference, pref.icon),
      createElement(documentReference, 'span', { textContent: pref.label }),
    );
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-setting' },
      labelSpan,
      control,
    );
  };

  let customizationElements = [];
  if (showCustomization) {
    if (mode === 'setup') {
      const primaryRows = [];
      const secondaryRows = [];
      for (const pref of AI_WORKFLOW_PREFERENCES) {
        const row = buildPreferenceRow(pref);
        if (PRIMARY_SETUP_PREFERENCES.has(pref.name)) primaryRows.push(row);
        else secondaryRows.push(row);
      }
      const morePrefsDisclosure = createDetailsDisclosure('More AI options', 'prefs');
      morePrefsDisclosure.body.replaceChildren(...secondaryRows);
      customizationElements = [...primaryRows, morePrefsDisclosure.details];
    } else {
      customizationElements = AI_WORKFLOW_PREFERENCES.map(buildPreferenceRow);
    }
  }

  function syncPreferences() {
    if (!showCustomization || typeof readPreferences !== 'function') return;
    const preferences = readPreferences();
    for (const pref of AI_WORKFLOW_PREFERENCES) {
      const control = preferenceControls.get(pref.name);
      if (!control) continue;
      if (pref.kind === 'choice') control.value = String(preferences[pref.name] ?? pref.options[0].value);
      else control.checked = Boolean(preferences[pref.name]);
    }
  }

  function createAgentSection(title, content) {
    return createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-agent-section' },
      createElement(documentReference, 'h4', { className: 'crucible-studio-agent-section-title', textContent: title }),
      ...content,
    );
  }

  const connectionSection = createAgentSection('Connection status', [connectionContainer]);
  const harnessSection = createAgentSection('Connect an AI agent', [harnessList]);

  function updateConnectionView() {
    const signedIn = Boolean(lastSignInState?.signedIn);
    const connected = lastConnectedHarnesses.length > 0;
    const shouldMinimize = signedIn || connected;
    if (shouldMinimize) {
      const connectedNames = lastConnectedHarnesses.map(item => item.name);
      const identity = lastSignInState?.name || lastSignInState?.email;
      let summaryText;
      if (connectedNames.length > 0 && signedIn) {
        summaryText = `Connected: Crucible, ${connectedNames.join(', ')}`;
      } else if (connectedNames.length > 0) {
        summaryText = `Connected: ${connectedNames.join(', ')}`;
      } else {
        summaryText = identity ? `Ready: Signed in as ${identity}` : 'Ready: Signed in';
      }
      summaryTextSpan.textContent = summaryText;
      const icons = lastConnectedHarnesses.map(harness => (
        AGENT_BRAND_ICONS[harness.id]
          ? createBrandIcon(documentReference, harness.id, { size: 14 })
          : createIcon(documentReference, 'agent')
      ));
      summaryBrandIcons.replaceChildren(...icons);
      summaryBrandIcons.hidden = icons.length === 0;
      if (!wasMinimized) {
        statusDetails.open = false;
      }
      statusDetailsBody.replaceChildren(statusList, harnessList);
      connectionContainer.replaceChildren(statusDetails);
      harnessSection.hidden = true;
      wasMinimized = true;
      return;
    }
    wasMinimized = false;
    connectionContainer.replaceChildren(statusList);
    harnessSection.replaceChildren(
      createElement(documentReference, 'h4', { className: 'crucible-studio-agent-section-title', textContent: 'Connect an AI agent' }),
      harnessList,
    );
    harnessSection.hidden = false;
  }

  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-setup' },
    connectionSection,
    errorBox,
    harnessSection,
    ...(showCustomization
      ? [createAgentSection('AI workflow', [createElement(documentReference, 'div', { className: 'crucible-studio-agent-prefs' }, ...customizationElements)])]
      : []),
  );

  async function refresh() {
    syncPreferences();
    showCopied(false);
    await Promise.all([
      signInControl ? signInControl.refresh() : Promise.resolve(),
      refreshHarnesses(),
    ]);
  }

  renderMcpStatus([]);
  harnessList.replaceChildren(otherHarnessRow);
  if (!lazy) refresh();

  return {
    element,
    controls: preferenceControls,
    refresh,
    syncPreferences,
    syncSignInState: state => {
      lastSignInState = state ?? { signedIn: false };
      signInControl?.setState(state);
      updateConnectionView();
    },
    dispose: () => signInControl?.dispose(),
  };
}
