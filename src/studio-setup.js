// The two-step first-run setup dialog:
//   Step 1: Welcome to Crucible (Crucible sign-in, compact Theme, Keys, and Number pad).
//   Step 2: AI Agents (live account & MCP status, harness auto-configure, custom config / prompt, AI workflow toggles).
import { createAgentSetupPanel, createCrucibleSignInControl } from './studio-agent-setup.js';
import { KEYMAP_PRESET_IDS, KEYMAP_PRESETS, keyLabel, resolveKeymapPreset } from './studio-keymap.js';
import { STUDIO_PREFERENCE_CHOICES } from './studio-preferences.js';
import { registerStudioStyle } from './studio-registry.js';
import { STUDIO_TOOLS } from './studio-templates.js';

const THEME_CHOICES = Object.freeze([
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]);

// Each keymap shows the logo of the program whose keys it follows and four of its real keys: the three tools and Frame.
const KEYMAP_LOGOS = Object.freeze({ crucible: 'box', blender: 'brandBlender', maya: 'brandMaya', cinema4d: 'brandCinema4d' });
const KEYMAP_SAMPLE_KEYS = Object.freeze([
  { icon: 'translate', actionId: 'tool.translate' },
  { icon: 'rotate', actionId: 'tool.rotate' },
  { icon: 'scale', actionId: 'tool.scale' },
  { icon: 'frame', actionId: 'view.frame' },
]);
const NUMPAD_VIEW_SAMPLE_KEYS = Object.freeze([
  { label: 'Front view', actionId: 'view.front' },
  { label: 'Right view', actionId: 'view.right' },
  { label: 'Top view', actionId: 'view.top' },
  { label: 'Proj. mode', actionId: 'view.projection' },
]);

// What the rail of a miniature holds, grouped as the real rail groups them: the tools, the scene edits, the switches.
const MINIATURE_RAIL_GROUPS = Object.freeze([STUDIO_TOOLS, ['add', 'undo', 'redo'], ['grid', 'panels']]);

let setupInstanceCount = 0;

registerStudioStyle(`
.crucible-studio dialog.crucible-studio-setup-dialog[open] {
  padding: var(--studio-space-16) var(--studio-space-24);
}
.crucible-studio-setup-steps,
.crucible-studio-setup-header,
.crucible-studio-setup-actions {
  flex: none;
}
.crucible-studio-setup-body {
  gap: var(--studio-space-12);
  padding-inline-end: var(--studio-space-4);
  padding-block-end: var(--studio-space-8);
  scrollbar-gutter: stable;
}
.crucible-studio-setup-body::-webkit-scrollbar { width: 8px; }
.crucible-studio-setup-body::-webkit-scrollbar-button { display: none; }
.crucible-studio-setup-body::-webkit-scrollbar-track { background: transparent; }
.crucible-studio-setup-body::-webkit-scrollbar-thumb {
  border-radius: 4px;
  background: color-mix(in srgb, var(--studio-text) 38%, transparent);
}
.crucible-studio[data-theme="light"] .crucible-studio-setup-body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--studio-text) 54%, transparent);
}
.crucible-studio-setup-steps {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio dialog button.crucible-studio-setup-step-pill {
  flex: none;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 600;
}
.crucible-studio dialog button.crucible-studio-setup-step-pill[aria-current="step"] {
  border-color: var(--studio-text);
  background: var(--studio-text);
  color: var(--studio-bg);
}
.crucible-studio-setup-step-pane {
  display: grid;
  align-content: start;
  gap: var(--studio-space-12);
}
.crucible-studio-setup-step-pane[hidden] { display: none; }
.crucible-studio-setup-welcome-signin {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--studio-space-12);
  padding: var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-surface, color-mix(in srgb, var(--studio-text) 6%, transparent));
}
.crucible-studio-setup-welcome-account {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-setup-welcome-account > .crucible-studio-icon {
  flex: none;
  inline-size: 18px;
  block-size: 18px;
}
.crucible-studio-setup-welcome-title {
  font-size: 12.5px;
  font-weight: 600;
}
`);

function capitalize(word) {
  return word[0].toUpperCase() + word.slice(1);
}

/**
 * A miniature of the real Studio chrome in one theme, made of the real Studio classes so the real stylesheet draws it.
 */
function createStudioMiniature(documentReference, createElement, createIcon, theme, half = null) {
  const railGroups = MINIATURE_RAIL_GROUPS.map(iconNames => createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-group' },
    ...iconNames.map(iconName => createElement(
      documentReference,
      'button',
      { type: 'button', dataset: { icon: iconName }, attributes: { tabindex: '-1', 'aria-pressed': iconName === 'select' ? 'true' : null } },
      createIcon(documentReference, iconName),
    )),
  ));
  const rail = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-toolbar crucible-studio-island' },
    railGroups[0],
    railGroups[1],
    createElement(documentReference, 'div', { className: 'crucible-studio-toolbar-rule' }),
    railGroups[2],
  );
  const cards = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-side' },
    createElement(documentReference, 'div', { className: 'crucible-studio-dock crucible-studio-outliner' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-dock crucible-studio-inspector' }),
  );
  const miniature = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio crucible-studio-miniature', dataset: { theme, floating: 'false' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-viewport' }),
    createElement(documentReference, 'header', { className: 'crucible-studio-menubar' }),
    rail,
    cards,
  );
  if (half) {
    miniature.dataset.half = half;
  }
  return miniature;
}

function createThemePreview(documentReference, createElement) {
  const preview = createElement(documentReference, 'span', { className: 'crucible-studio-setup-preview', attributes: { 'aria-hidden': 'true' } });
  preview.inert = true;
  return preview;
}

function fillThemePreview(documentReference, createElement, createIcon, preview, theme) {
  const miniatures = theme === 'system'
    ? [createStudioMiniature(documentReference, createElement, createIcon, 'light', 'left'), createStudioMiniature(documentReference, createElement, createIcon, 'dark', 'right')]
    : [createStudioMiniature(documentReference, createElement, createIcon, theme)];
  preview.append(...miniatures);
}

export function createStudioSetup({
  documentReference,
  createElement,
  createIcon,
  readPreferences,
  changePreferences,
  describeHardware,
  copyAgentPrompt,
  builtInAgent,
  account,
  agentHarnesses,
  onClose,
}) {
  setupInstanceCount += 1;
  const instanceId = setupInstanceCount;
  const radios = [];
  let previewsFilled = false;
  let currentStep = 'welcome';
  const themePreviews = [];

  // One radio per card, so the arrow keys, Tab and a screen reader work natively.
  function createChoiceCard({ groupName, preferenceName, value, preview, iconName, label, details = [] }) {
    const radio = createElement(documentReference, 'input', { type: 'radio', name: `crucible-studio-setup-${instanceId}-${groupName}`, value: String(value) });
    radio.dataset.setup = preferenceName;
    radio.addEventListener('change', () => {
      if (radio.checked) {
        const choices = STUDIO_PREFERENCE_CHOICES[preferenceName];
        const nextValue = choices ? choices.find(choice => String(choice) === radio.value) : radio.value === 'true';
        changePreferences({ [preferenceName]: nextValue });
      }
    });
    radios.push(radio);
    const labelRow = createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-setup-card-name' },
      ...(iconName ? [createIcon(documentReference, iconName)] : []),
      createElement(documentReference, 'span', { className: 'crucible-studio-setup-card-label', textContent: label }),
    );
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-setup-card' },
      radio,
      ...(preview ? [preview] : []),
      labelRow,
      ...details,
      createElement(documentReference, 'span', { className: 'crucible-studio-setup-check' }, createIcon(documentReference, 'check')),
    );
  }

  function createCardGroup(groupLabel, cards, className = '') {
    return createElement(
      documentReference,
      'div',
      { className: `crucible-studio-setup-cards ${className}`.trim(), attributes: { role: 'radiogroup', 'aria-label': groupLabel } },
      ...cards,
    );
  }

  const themeCards = THEME_CHOICES.map(({ value, label }) => {
    const preview = createThemePreview(documentReference, createElement);
    themePreviews.push({ preview, theme: value });
    return createChoiceCard({ groupName: 'theme', preferenceName: 'theme', value, label, preview });
  });

  function createKeycaps(presetId) {
    const presetKeymap = resolveKeymapPreset(presetId);
    return createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-setup-keycaps' },
      ...KEYMAP_SAMPLE_KEYS.map(({ icon, actionId }) => createElement(
        documentReference,
        'span',
        { className: 'crucible-studio-setup-keycap' },
        createIcon(documentReference, icon),
        createElement(documentReference, 'kbd', { textContent: keyLabel(presetKeymap, actionId) }),
      )),
    );
  }
  const keymapCards = KEYMAP_PRESET_IDS.map(presetId => createChoiceCard({
    groupName: 'keymap',
    preferenceName: 'keymap',
    value: presetId,
    label: KEYMAP_PRESETS[presetId].label,
    iconName: KEYMAP_LOGOS[presetId],
    details: [createKeycaps(presetId)],
  }));

  const numberPadTitleId = `crucible-studio-setup-${instanceId}-numpad`;
  const numberPadPreviewKeys = NUMPAD_VIEW_SAMPLE_KEYS.map(({ label, actionId }) => {
    const cap = createElement(documentReference, 'kbd');
    return {
      actionId,
      cap,
      element: createElement(
        documentReference,
        'span',
        { className: 'crucible-studio-setup-numpad-key' },
        createElement(documentReference, 'span', { className: 'crucible-studio-setup-numpad-name', textContent: label }),
        cap,
      ),
    };
  });
  const numberPadSwitch = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-switch',
      dataset: { setup: 'numberPad' },
      attributes: { role: 'switch', 'aria-checked': 'false', 'aria-labelledby': numberPadTitleId },
    },
    createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob' }),
  );
  numberPadSwitch.addEventListener('click', () => {
    const nextValue = !readPreferences().numberPad;
    changePreferences({ numberPad: nextValue });
  });
  const numberPadRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-numpad-row' },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-setup-numpad-info' },
      createElement(documentReference, 'span', { id: numberPadTitleId, className: 'crucible-studio-setup-numpad-title', textContent: 'Number pad view keys' }),
      createElement(documentReference, 'span', { className: 'crucible-studio-setup-numpad-keys' }, ...numberPadPreviewKeys.map(item => item.element)),
    ),
    numberPadSwitch,
  );

  function createSection(title, content) {
    return createElement(
      documentReference,
      'section',
      { className: 'crucible-studio-setup-section' },
      createElement(documentReference, 'h3', { textContent: title }),
      ...content,
    );
  }

  // Step 1: Welcome sign-in card + Theme + Keys + Number pad (NO AI Agents list on Step 1).
  const welcomeSignIn = createCrucibleSignInControl({
    documentReference,
    createElement,
    createIcon,
    builtInAgent,
    account,
    signInLabel: 'Sign in to Crucible',
    showSignedOutText: false,
    lazy: true,
    listenAccountChanged: false,
    onStateChange: state => agentSetup.syncSignInState(state),
  });
  const welcomeSignInCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-welcome-signin', attributes: { role: 'group', 'aria-labelledby': `crucible-studio-setup-${instanceId}-account` } },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-setup-welcome-account' },
      createIcon(documentReference, 'account'),
      createElement(documentReference, 'span', { id: `crucible-studio-setup-${instanceId}-account`, className: 'crucible-studio-setup-welcome-title', textContent: 'Crucible Account' }),
    ),
    welcomeSignIn.element,
  );

  const welcomePane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-step-pane', dataset: { stepPane: 'welcome' } },
    welcomeSignInCard,
    createSection('Theme', [createCardGroup('Theme', themeCards, 'crucible-studio-setup-cards-theme')]),
    createSection('Keys', [createCardGroup('Keys', keymapCards, 'crucible-studio-setup-cards-keys'), numberPadRow]),
  );

  // Step 2: AI Agents (live status strip, harness manager, workflow preferences).
  const agentSetup = createAgentSetupPanel({
    documentReference,
    createElement,
    createIcon,
    readPreferences,
    changePreferences,
    copyAgentPrompt,
    builtInAgent,
    account,
    agentHarnesses,
    mode: 'setup',
    showAccountStatus: true,
    showCustomization: true,
    lazy: true,
    listenAccountChanged: false,
  });
  const agentsPane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-step-pane', dataset: { stepPane: 'agents' } },
    agentSetup.element,
  );
  agentsPane.hidden = true;

  // Step indicator pills.
  const welcomePill = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-setup-step-pill',
    dataset: { step: 'welcome' },
    textContent: '1. Welcome',
  });
  const agentsPill = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-setup-step-pill',
    dataset: { step: 'agents' },
    textContent: '2. AI Agents',
  });
  const stepPills = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-steps', attributes: { role: 'navigation', 'aria-label': 'Setup steps' } },
    welcomePill,
    agentsPill,
  );

  const hardwareNote = createElement(documentReference, 'span', { className: 'crucible-studio-setup-hardware' });
  const backButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-skip', textContent: 'Back' });
  const skipStep1Button = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-skip', textContent: 'Skip setup' });
  const skipStep2Button = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-skip', textContent: 'Skip' });
  const nextButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-primary', textContent: 'Next: AI Agents' });
  const startButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-primary', textContent: 'Start modeling' });

  const headingId = `crucible-studio-setup-${instanceId}-heading`;
  const setupHeading = createElement(documentReference, 'h2', { id: headingId });
  const subtitle = createElement(documentReference, 'p', { className: 'crucible-studio-setup-subtitle' });
  const setupHeader = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-header' },
    setupHeading,
    subtitle,
  );
  const setupBody = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-body' },
    welcomePane,
    agentsPane,
  );

  const dialog = createElement(
    documentReference,
    'dialog',
    { className: 'crucible-studio-setup-dialog', tabIndex: -1, attributes: { 'aria-labelledby': headingId } },
    stepPills,
    setupHeader,
    setupBody,
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-dialog-actions crucible-studio-setup-actions' },
      hardwareNote,
      backButton,
      skipStep1Button,
      skipStep2Button,
      nextButton,
      startButton,
    ),
  );

  function showStep(step, { refreshStep = true } = {}) {
    currentStep = step === 'agents' ? 'agents' : 'welcome';
    const onWelcome = currentStep === 'welcome';
    dialog.dataset.step = currentStep;
    welcomePane.hidden = !onWelcome;
    agentsPane.hidden = onWelcome;
    welcomePill.setAttribute('aria-current', onWelcome ? 'step' : 'false');
    agentsPill.setAttribute('aria-current', onWelcome ? 'false' : 'step');
    setupHeading.textContent = onWelcome ? 'Welcome to Crucible' : 'AI Agents';
    setupHeading.prepend(createIcon(documentReference, 'agent'));
    subtitle.textContent = onWelcome
      ? 'Sign in and choose your theme and keymap. Change any of these later in Settings.'
      : 'Connect an AI agent or customize how Studio works with AI.';
    skipStep1Button.hidden = !onWelcome;
    nextButton.hidden = !onWelcome;
    backButton.hidden = onWelcome;
    skipStep2Button.hidden = onWelcome;
    startButton.hidden = onWelcome;
    if (!refreshStep) return;
    if (!onWelcome) {
      agentSetup.refresh();
    } else {
      welcomeSignIn.refresh();
    }
  }

  welcomePill.addEventListener('click', () => showStep('welcome'));
  agentsPill.addEventListener('click', () => showStep('agents'));
  nextButton.addEventListener('click', () => showStep('agents'));
  backButton.addEventListener('click', () => showStep('welcome'));
  skipStep1Button.addEventListener('click', () => dialog.close());
  skipStep2Button.addEventListener('click', () => dialog.close());
  startButton.addEventListener('click', () => dialog.close());

  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    onClose();
  });

  /** Reflects saved preferences, live resolved view keys, and the automatic graphics tier. */
  function refresh() {
    const preferences = readPreferences();
    for (const radio of radios) {
      const chosen = String(preferences[radio.dataset.setup]) === radio.value;
      radio.checked = chosen;
      radio.parentNode.dataset.selected = String(chosen);
    }
    numberPadSwitch.setAttribute('aria-checked', String(Boolean(preferences.numberPad)));
    const resolvedKeymap = resolveKeymapPreset(preferences.keymap, {}, { numberPad: Boolean(preferences.numberPad) });
    for (const { actionId, cap } of numberPadPreviewKeys) {
      cap.textContent = keyLabel(resolvedKeymap, actionId);
    }
    const { tier: detectedTier, summary } = describeHardware();
    hardwareNote.textContent = `Auto graphics: ${capitalize(detectedTier)}`;
    hardwareNote.title = summary;
    if (currentStep === 'agents') agentSetup.refresh();
    else {
      agentSetup.syncPreferences();
      welcomeSignIn.refresh();
    }
  }

  function fillPreviewsOnce() {
    if (previewsFilled) {
      return;
    }
    previewsFilled = true;
    for (const { preview, theme } of themePreviews) {
      fillThemePreview(documentReference, createElement, createIcon, preview, theme);
    }
  }

  function open() {
    fillPreviewsOnce();
    showStep('welcome', { refreshStep: false });
    refresh();
    if (!dialog.open) {
      dialog.showModal();
    }
    dialog.focus();
  }

  function dispose() {
    welcomeSignIn.dispose();
    agentSetup.dispose();
  }

  showStep('welcome', { refreshStep: false });
  return { dialog, open, refresh, showStep, dispose };
}
