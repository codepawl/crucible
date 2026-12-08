// The first-run setup dialog: one compact page of the essentials (theme, keymap and number pad views, and connecting an AI
// agent) that updates the live Studio behind it. Graphics quality starts at Automatic; everything else lives in Settings.
import { STUDIO_ACTION_ICONS } from './studio-icons.js';
import { KEYMAP_PRESET_IDS, KEYMAP_PRESETS, keyLabel, resolveKeymapPreset } from './studio-keymap.js';
import { STUDIO_PREFERENCE_CHOICES } from './studio-preferences.js';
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

function capitalize(word) {
  return word[0].toUpperCase() + word.slice(1);
}

/**
 * A miniature of the real Studio chrome in one theme, made of the real Studio classes so the real stylesheet draws it:
 * the top bar, the tool rail with its icons, the viewport as a plain block and the two panel cards as empty surfaces.
 * It is a Studio root of its own with data-theme set, so the theme's tokens resolve again on that element and its
 * --studio-* colours follow the theme it shows, whatever theme the Studio around the dialog is in.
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

// The cards are built empty and filled with their miniatures the first time the dialog opens, once, so Studio's start
// costs nothing for a dialog that may never be shown. The miniatures are inert and hidden from assistive technology.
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

/**
 * The AI agent section holds one or two compact cards: the host's built-in AI (only when the desktop host offers it)
 * and your own MCP-connected agent with a one-click prompt copy button. Nothing blocks entering the viewport.
 */
function createAgentCard(documentReference, createElement, createIcon, { titleId, iconName, title, control = null, action = null }) {
  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-agent-card', attributes: { role: 'group', 'aria-labelledby': titleId } },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-setup-agent-head' },
      createIcon(documentReference, iconName),
      createElement(documentReference, 'span', { id: titleId, className: 'crucible-studio-setup-agent-title', textContent: title }),
    ),
    ...(control ? [control] : []),
    ...(action ? [action] : []),
  );
}

async function readSignInState(builtInAgent, account) {
  if (account) {
    const answer = await account.get();
    return { signedIn: Boolean(answer?.signedIn), name: answer?.name, email: answer?.email };
  }
  return { signedIn: Boolean(await builtInAgent.isSignedIn()) };
}

function createSignInControl(documentReference, createElement, createIcon, builtInAgent, account) {
  const control = createElement(documentReference, 'span', { className: 'crucible-studio-setup-sign-in', attributes: { 'aria-live': 'polite' } });
  const signInButton = createElement(documentReference, 'button', { type: 'button' });
  function showSignedOut(waiting) {
    control.dataset.state = waiting ? 'waiting' : 'signed-out';
    signInButton.disabled = waiting;
    signInButton.replaceChildren(
      createIcon(documentReference, STUDIO_ACTION_ICONS.signIn),
      createElement(documentReference, 'span', { textContent: waiting ? 'Finish in your browser' : 'Sign in' }),
    );
    control.replaceChildren(signInButton);
  }
  function showSignedIn(who) {
    control.dataset.state = 'signed-in';
    const identity = who?.name || who?.email;
    control.replaceChildren(
      createIcon(documentReference, STUDIO_ACTION_ICONS.signedIn),
      createElement(documentReference, 'span', { textContent: identity ? `Signed in as ${identity}` : 'Signed in' }),
    );
  }
  showSignedOut(false);
  readSignInState(builtInAgent, account).then(state => { if (state.signedIn) showSignedIn(state); }).catch(() => {});
  signInButton.addEventListener('click', async () => {
    showSignedOut(true);
    try {
      const answer = await builtInAgent.signIn();
      if (!answer?.signedIn) {
        showSignedOut(false);
        return;
      }
      const state = await readSignInState(builtInAgent, account).catch(() => null);
      showSignedIn(state?.signedIn ? state : null);
    } catch {
      showSignedOut(false);
    }
  });
  return control;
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
  onClose,
}) {
  setupInstanceCount += 1;
  const instanceId = setupInstanceCount;
  const radios = [];
  let previewsFilled = false;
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

  // Compact keymap cards: each key cap is read from the resolved keymap.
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

  // Number pad view keys inline toggle + live view key caps.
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

  // One-click prompt copy for any local MCP client.
  const copyPromptButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-action' });
  function showCopied(copied) {
    copyPromptButton.replaceChildren(
      createIcon(documentReference, copied ? STUDIO_ACTION_ICONS.copied : STUDIO_ACTION_ICONS.copyPrompt),
      createElement(documentReference, 'span', { textContent: copied ? 'Copied' : 'Copy prompt' }),
    );
  }
  showCopied(false);
  copyPromptButton.addEventListener('click', async () => {
    showCopied(await copyAgentPrompt({ announceResult: false }));
  });
  const builtInCard = builtInAgent
    ? createAgentCard(documentReference, createElement, createIcon, {
      titleId: `crucible-studio-setup-${instanceId}-built-in`,
      iconName: 'chat',
      title: 'Built-in AI',
      control: createSignInControl(documentReference, createElement, createIcon, builtInAgent, account),
    })
    : null;
  const ownAgentCard = createAgentCard(documentReference, createElement, createIcon, {
    titleId: `crucible-studio-setup-${instanceId}-own-agent`,
    iconName: 'code',
    title: 'Your own agent',
    action: copyPromptButton,
  });

  function createSection(title, content) {
    return createElement(
      documentReference,
      'section',
      { className: 'crucible-studio-setup-section' },
      createElement(documentReference, 'h3', { textContent: title }),
      ...content,
    );
  }

  const hardwareNote = createElement(documentReference, 'span', { className: 'crucible-studio-setup-hardware' });
  const skipButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-skip', textContent: 'Skip' });
  const doneButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-setup-primary', textContent: 'Done' });

  const setupHeading = createElement(documentReference, 'h2', { id: `crucible-studio-setup-${instanceId}-heading`, textContent: 'Set up Studio' });
  setupHeading.prepend(createIcon(documentReference, 'agent'));
  const setupHeader = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-header' },
    setupHeading,
    createElement(documentReference, 'p', { className: 'crucible-studio-setup-subtitle', textContent: 'Change any of these later in Settings.' }),
  );
  const setupBody = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-setup-body' },
    createSection('Theme', [createCardGroup('Theme', themeCards, 'crucible-studio-setup-cards-theme')]),
    createSection('Keys', [createCardGroup('Keys', keymapCards, 'crucible-studio-setup-cards-keys'), numberPadRow]),
    createSection('AI agent', [createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-setup-agent', dataset: { count: builtInCard ? '2' : '1' } },
      ...(builtInCard ? [builtInCard] : []),
      ownAgentCard,
    )]),
  );

  const dialog = createElement(
    documentReference,
    'dialog',
    { className: 'crucible-studio-setup-dialog', tabIndex: -1, attributes: { 'aria-labelledby': `crucible-studio-setup-${instanceId}-heading` } },
    setupHeader,
    setupBody,
    createElement(documentReference, 'div', { className: 'crucible-studio-dialog-actions crucible-studio-setup-actions' }, hardwareNote, skipButton, doneButton),
  );
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    onClose();
  });

  skipButton.addEventListener('click', () => dialog.close());
  doneButton.addEventListener('click', () => dialog.close());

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
    showCopied(false);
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
    refresh();
    if (!dialog.open) {
      dialog.showModal();
    }
    dialog.focus();
  }

  return { dialog, open, refresh };
}
