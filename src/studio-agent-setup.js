// Step 2 of first-run setup and the Settings -> AI Agents pane: live Crucible Account and MCP agent status,
// 1-click harness configuration, custom config / setup prompt fallback, and AI workflow preferences.
import { ACCOUNT_CHANGED_EVENT } from './studio-account.js';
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
  Object.freeze({ name: 'aiBubbleOnSelect', label: 'Quick AI bubble on select', kind: 'toggle' }),
  Object.freeze({ name: 'aiAutoAttachSelection', label: 'Auto-attach selection to AI', kind: 'toggle' }),
  Object.freeze({ name: 'agentCursorVisible', label: 'Show AI cursor in viewport', kind: 'toggle' }),
  Object.freeze({ name: 'aiPanelCollapsedOnStart', label: 'Start with Agent panel collapsed', kind: 'toggle' }),
  Object.freeze({
    name: 'aiBubblePosition',
    label: 'Quick bubble placement',
    kind: 'choice',
    options: Object.freeze([
      Object.freeze({ value: 'selection', label: 'Near selection' }),
      Object.freeze({ value: 'corner', label: 'Corner' }),
    ]),
  }),
]);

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
.crucible-studio-agent-section-title {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-status-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  align-items: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-status-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  padding: var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 6%, transparent));
}
.crucible-studio-agent-status-info {
  flex: 1 1 0;
  display: grid;
  align-content: start;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}
.crucible-studio-agent-status-label {
  color: var(--studio-muted);
  font-size: 11.5px;
  white-space: nowrap;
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
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-setup-dialog .crucible-studio-agent-setup { gap: var(--studio-space-12); }
.crucible-studio-setup-dialog .crucible-studio-agent-status-card {
  padding: var(--studio-space-8) var(--studio-space-12);
}
.crucible-studio-setup-dialog .crucible-studio-harness-list {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.crucible-studio-setup-dialog .crucible-studio-harness-row {
  padding: var(--studio-space-4) var(--studio-space-8);
}
.crucible-studio-setup-dialog .crucible-studio-agent-prefs {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--studio-space-8);
}
@media (max-width: 520px) {
  .crucible-studio-setup-dialog .crucible-studio-harness-list,
  .crucible-studio-setup-dialog .crucible-studio-agent-prefs { grid-template-columns: minmax(0, 1fr); }
}
.crucible-studio-setup-dialog .crucible-studio-harness-row[data-harness="other"],
.crucible-studio-setup-dialog .crucible-studio-agent-note,
.crucible-studio-setup-dialog .crucible-studio-agent-prefs > :last-child {
  grid-column: 1 / -1;
}
.crucible-studio-setup-dialog .crucible-studio-setting { min-block-size: 28px; }
.crucible-studio-harness-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  padding: var(--studio-space-8) var(--studio-space-12);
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
.crucible-studio-harness-name {
  font-size: 12.5px;
  font-weight: 600;
}
.crucible-studio-harness-badge {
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
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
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

  // 1. Live Status Strip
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
    })
    : null;
  const accountStatusCard = signInControl
    ? createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-agent-status-card', dataset: { status: 'account' } },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-agent-status-info' },
        createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-label', textContent: 'Crucible Account' }),
        signInControl.element,
      ),
    )
    : null;

  const mcpStatusValue = createElement(documentReference, 'span', {
    className: 'crucible-studio-agent-status-value',
    dataset: { state: 'disconnected' },
  });
  const refreshButton = createActionButton(documentReference, createElement, createIcon, 'Refresh', STUDIO_ACTION_ICONS.reload);
  refreshButton.dataset.action = 'refresh-harnesses';
  const mcpStatusCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-status-card', dataset: { status: 'mcp' } },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-agent-status-info' },
      createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-label', textContent: 'Your own agent (MCP)' }),
      mcpStatusValue,
    ),
    refreshButton,
  );
  const statusStrip = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-status-strip' },
    ...(accountStatusCard ? [accountStatusCard] : []),
    mcpStatusCard,
  );

  // 2. Own Agent Harness Manager
  const harnessList = createElement(documentReference, 'div', { className: 'crucible-studio-harness-list' });
  const copyPromptButton = createActionButton(documentReference, createElement, createIcon, 'Copy setup prompt', STUDIO_ACTION_ICONS.copyPrompt);
  copyPromptButton.dataset.action = 'copy-prompt';

  function showCopied(copied) {
    const iconName = copied ? STUDIO_ACTION_ICONS.copied : STUDIO_ACTION_ICONS.copyPrompt;
    copyPromptButton.dataset.actionIcon = iconName;
    copyPromptButton.replaceChildren(
      createIcon(documentReference, iconName),
      createElement(documentReference, 'span', { textContent: copied ? 'Copied' : 'Copy setup prompt' }),
    );
  }

  copyPromptButton.addEventListener('click', async () => {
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
  });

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
    const connectedNames = harnesses.filter(item => item.connected).map(item => item.name);
    if (connectedNames.length > 0) {
      mcpStatusValue.dataset.state = 'connected';
      mcpStatusValue.replaceChildren(
        createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn),
        createElement(documentReference, 'span', { textContent: `Connected (${connectedNames.join(', ')})` }),
      );
      return;
    }
    mcpStatusValue.dataset.state = 'disconnected';
    mcpStatusValue.replaceChildren(
      createIcon(documentReference, 'code'),
      createElement(documentReference, 'span', { textContent: 'Not connected' }),
    );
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
    const actions = [];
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
    return createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-harness-row', dataset: { harness: harness.id, state } },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-harness-info' },
        createElement(documentReference, 'span', { className: 'crucible-studio-harness-name', textContent: harness.name }),
        badge,
      ),
      ...(actions.length > 0 ? [createElement(documentReference, 'div', { className: 'crucible-studio-harness-actions' }, ...actions)] : []),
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
      harnessList.replaceChildren(...displayHarnesses.map(buildHarnessRow), otherHarnessRow);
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

  // 3. AI Workflow Customization toggles
  const preferenceControls = new Map();
  const customizationRows = showCustomization
    ? AI_WORKFLOW_PREFERENCES.map(pref => {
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
      return createElement(
        documentReference,
        'label',
        { className: 'crucible-studio-setting' },
        createElement(documentReference, 'span', { textContent: pref.label }),
        control,
      );
    })
    : [];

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

  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-setup' },
    createAgentSection('Connection status', [statusStrip]),
    errorBox,
    createAgentSection('Connect an AI agent', [harnessList]),
    ...(showCustomization
      ? [createAgentSection('AI workflow', [createElement(documentReference, 'div', { className: 'crucible-studio-agent-prefs' }, ...customizationRows)])]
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
    syncSignInState: state => signInControl?.setState(state),
    dispose: () => signInControl?.dispose(),
  };
}
