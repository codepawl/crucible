// Step 2 of first-run setup and the Settings -> AI Agents pane: Crucible Account sign-in,
// self-setup Copy MCP instructions for external clients, and AI workflow preferences.
import { ACCOUNT_CHANGED_EVENT } from './studio-account.js';
import { createBrandIcon } from './studio-brand-icons.js';
import { STUDIO_ACTION_ICONS, leadWithActionIcon } from './studio-icons.js';
import { registerStudioStyle } from './studio-registry.js';

export const AI_WORKFLOW_PREFERENCES = Object.freeze([
  Object.freeze({ name: 'aiAutoAttachSelection', label: 'Auto-attach selection to AI', kind: 'toggle', icon: 'node' }),
  Object.freeze({ name: 'agentCursorVisible', label: 'Show AI cursor in viewport', kind: 'toggle', icon: 'select' }),
  Object.freeze({ name: 'aiPanelCollapsedOnStart', label: 'Start with Agent panel collapsed', kind: 'toggle', icon: 'panels' }),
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
.crucible-studio-agent-section[hidden] {
  display: none;
}
.crucible-studio-agent-section-title {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio-agent-rows {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: var(--studio-space-12);
  min-block-size: 32px;
  min-inline-size: 0;
  padding: var(--studio-space-4) 0;
  border: 0;
  background: transparent;
}
.crucible-studio-agent-row-label {
  flex: 1 1 auto;
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  font-size: 12.5px;
  font-weight: 500;
}
.crucible-studio-agent-row-label > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-row-label > .crucible-studio-icon {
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
.crucible-studio-agent-row-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-sign-in {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-agent-sign-in[data-state="signed-in"] {
  font-size: 12px;
  font-weight: 500;
}
.crucible-studio-agent-sign-in[data-state="signed-in"] > .crucible-studio-icon {
  flex: none;
  inline-size: 15px;
  block-size: 15px;
  color: var(--studio-ok);
}
.crucible-studio-agent-sign-in[data-state="signed-in"] > span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-sign-in-note {
  color: var(--studio-muted);
  font-size: 12px;
  white-space: nowrap;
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
.crucible-studio-setup-dialog .crucible-studio-agent-setup {
  gap: var(--studio-space-12);
}
.crucible-studio-setup-dialog .crucible-studio-agent-prefs {
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-8);
}
.crucible-studio-setup-dialog .crucible-studio-setting {
  min-block-size: 32px;
}
.crucible-studio dialog .crucible-studio-agent-setup button.crucible-studio-agent-btn {
  flex: none;
  min-block-size: 28px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
  color: var(--studio-text);
  padding: var(--studio-space-4) var(--studio-space-12);
  font-size: 12px;
  font-weight: 500;
}
.crucible-studio dialog .crucible-studio-agent-setup button.crucible-studio-agent-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--studio-text) 12%, transparent);
}
.crucible-studio-agent-error[hidden],
.crucible-studio-agent-error:empty {
  display: none;
}
.crucible-studio-agent-error {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  padding: var(--studio-space-4) 0;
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
      parts.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-sign-in-note', textContent: 'Not signed in' }));
    }
    if (signInHandler) {
      parts.push(signInButton);
    } else if (!showSignedOutText) {
      parts.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-sign-in-note', textContent: 'Not signed in' }));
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

function createActionButton(documentReference, createElement, createIcon, label, iconName) {
  const button = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-agent-btn', textContent: label });
  leadWithActionIcon(button, createIcon(documentReference, iconName), iconName);
  return button;
}

/**
 * Builds the flat borderless AI Agents configuration panel shared by Setup Step 2 and Settings -> AI Agents.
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

  const accountRow = signInControl
    ? createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-agent-row', dataset: { status: 'account' } },
      createElement(
        documentReference,
        'span',
        { className: 'crucible-studio-agent-row-label' },
        createIcon(documentReference, 'account'),
        createElement(documentReference, 'span', { textContent: 'Crucible Account' }),
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-agent-row-actions' }, signInControl.element),
    )
    : null;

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
    showError(null);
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
      try {
        copied = await copyAgentPrompt({ announceResult: false });
      } catch {
        copied = false;
      }
    }
    if (!copied) showError('Could not copy MCP setup instructions to clipboard.');
    showCopied(copied);
  });

  const mcpRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-row', dataset: { status: 'mcp' } },
    createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-agent-row-label' },
      createBrandIcon(documentReference, 'mcp', { size: 15 }),
      createElement(documentReference, 'span', { textContent: 'Your own agent (MCP)' }),
    ),
    createElement(documentReference, 'div', { className: 'crucible-studio-agent-row-actions' }, copyPromptButton),
  );

  const preferenceControls = new Map();
  const buildPreferenceRow = pref => {
    const control = createElement(documentReference, 'input', { type: 'checkbox' });
    control.addEventListener('change', () => changePreferences({ [pref.name]: control.checked }));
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

  const customizationElements = showCustomization ? AI_WORKFLOW_PREFERENCES.map(buildPreferenceRow) : [];

  function syncPreferences() {
    if (!showCustomization || typeof readPreferences !== 'function') return;
    const preferences = readPreferences();
    for (const pref of AI_WORKFLOW_PREFERENCES) {
      const control = preferenceControls.get(pref.name);
      if (control) control.checked = Boolean(preferences[pref.name]);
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

  const connectionRows = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-rows' },
    ...(accountRow ? [accountRow] : []),
    mcpRow,
  );

  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-agent-setup' },
    createAgentSection('Crucible Agent', [connectionRows]),
    errorBox,
    ...(showCustomization
      ? [createAgentSection('AI workflow', [createElement(documentReference, 'div', { className: 'crucible-studio-agent-prefs' }, ...customizationElements)])]
      : []),
  );

  async function refresh() {
    syncPreferences();
    showCopied(false);
    showError(null);
    if (signInControl) await signInControl.refresh();
  }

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
