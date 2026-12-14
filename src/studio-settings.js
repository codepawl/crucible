// The Settings dialog: a short list of sections down the left, the chosen section's rows beside it. Each section has an
// icon at its title, so a person finds a place by its picture. The Account section exists only when the host page
// offers an account (studio-account.js).
import { KEYMAP_PRESETS } from './studio-keymap.js';
import { STUDIO_PREFERENCE_CHOICES, STUDIO_SNAP_STEP_RANGES } from './studio-preferences.js';
import { createSnapStepField } from './studio-step-field.js';
import { createAccountSection, STUDIO_SETTINGS_ACTION_ICONS } from './studio-account.js';
import { createAgentSetupPanel } from './studio-agent-setup.js';
import { leadWithActionIcon } from './studio-icons.js';
import { createKeyboardSection } from './studio-keyboard-settings.js';
import { watchScrollFades } from './studio-help.js';
import { STUDIO_LENGTH_UNIT_LABELS } from './studio-units.js';

// Rows a host has to offer: the interface size zooms the page, which only the desktop app can do.
const HOST_ROWS = Object.freeze({ interfaceScale: shell => typeof shell?.setInterfaceZoom === 'function' });
const capitalised = value => value[0].toUpperCase() + value.slice(1);
const WORKSPACE_LABELS = Object.freeze({ build: 'Layout', look: 'Shading', animate: 'Animation', export: 'Rendering' });
const MOTION_LABELS = Object.freeze({ system: 'Follow system', reduced: 'Reduced' });
const ZOOM_LABELS = Object.freeze({ normal: 'Normal', inverted: 'Inverted' });
const TRACKPAD_LABELS = Object.freeze({ auto: 'Auto-detect', trackpad: 'Trackpad (two-finger orbit)', mouse: 'Mouse wheel (scroll to zoom)' });

// A row is [preference, label, how a choice reads]; a preference without choices is a switch.
export const STUDIO_SETTING_SECTIONS = Object.freeze([
  {
    id: 'interface',
    title: 'Interface',
    icon: 'panels',
    rows: [
      ['theme', 'Theme', capitalised],
      ['interfaceScale', 'Interface size', value => `${value}%`],
      ['startWorkspace', 'Open in', value => WORKSPACE_LABELS[value] ?? capitalised(value)],
      ['panelsFloating', 'Floating panels'],
      ['motion', 'Motion', value => MOTION_LABELS[value]],
      ['chatTextSize', 'Chat text', capitalised],
    ],
  },
  {
    id: 'viewport',
    title: 'Viewport',
    icon: 'camera',
    rows: [
      ['performance', 'Performance', capitalised],
      ['gridVisible', 'Grid'],
      ['frameGuideVisible', 'Output frame'],
      ['readoutVisible', 'Camera and size readout'],
      ['viewWidgetVisible', 'Axis widget'],
      ['agentCursorVisible', 'Agent cursor'],
      ['agentThoughtBubble', 'Agent thoughts', capitalised],
      ['gizmoSize', 'Handle size', capitalised],
      ['zoomDirection', 'Zoom direction', value => ZOOM_LABELS[value]],
      ['trackpadNavigation', 'Trackpad navigation', value => TRACKPAD_LABELS[value]],
    ],
  },
  {
    id: 'editing',
    title: 'Editing',
    icon: 'translate',
    rows: [
      ['moveSnapStep', 'Move snap step'],
      ['rotateSnapDegrees', 'Rotate snap angle'],
      ['lengthUnit', 'Units', value => STUDIO_LENGTH_UNIT_LABELS[value]],
    ],
  },
  {
    id: 'keys',
    title: 'Keyboard',
    icon: 'keyboard',
    rows: [
      ['keymap', 'Preset', value => KEYMAP_PRESETS[value].label],
      ['numberPad', 'Number pad'],
    ],
  },
]);

/**
 * Builds the dialog. `onChange(name, value)` writes one preference, `onReset()` returns every preference to its default,
 * `onRunSetup()` and `onOpenShortcuts()` open the dialogs of those names. `keyboard` reads and writes the key changes of the
 * active preset (`getKeymap`, `getPresetId`, `getOverrides`, `onOverridesChange`). Returns the dialog, a map of preference to its
 * control, `refreshKeyboard()`, `open()` and `dispose()`.
 */
export function createStudioSettings({ documentReference, createElement, createIcon, shell, copyAgentPrompt, onChange, onReset, onRunSetup, onOpenShortcuts, keyboard }) {
  const controls = new Map();
  const describers = new Map();
  const account = createAccountSection({ documentReference, createElement, createIcon, shell });

  // The values last shown, so the step fields can redraw in the length unit in force.
  const shownPreferences = {};
  const stepFields = new Map();
  const agentSetup = createAgentSetupPanel({
    documentReference,
    createElement,
    createIcon,
    readPreferences: () => shownPreferences,
    changePreferences: changes => {
      for (const [name, value] of Object.entries(changes)) onChange(name, value);
    },
    copyAgentPrompt,
    builtInAgent: shell?.builtInAgent,
    account: shell?.account,
    agentHarnesses: shell?.agentHarnesses,
    mode: 'settings',
    showAccountStatus: true,
    showCustomization: true,
    lazy: true,
    listenAccountChanged: false,
  });
  for (const [name, control] of agentSetup.controls) {
    if (!controls.has(name)) controls.set(name, control);
  }

  function createStepRow(name, label) {
    const field = createSnapStepField({
      documentReference,
      name,
      label,
      read: () => shownPreferences[name],
      readUnit: () => shownPreferences.lengthUnit ?? 'm',
      commit: value => onChange(name, value),
    });
    field.element.className = 'crucible-studio-setting crucible-studio-step-field';
    field.input.dataset.setting = name;
    stepFields.set(name, field);
    return field.element;
  }

  function createRow([name, label, describeChoice]) {
    if (STUDIO_SNAP_STEP_RANGES[name]) return createStepRow(name, label);
    const choices = STUDIO_PREFERENCE_CHOICES[name];
    const control = choices
      ? createElement(documentReference, 'select', {}, ...choices.map(choice => createElement(documentReference, 'option', { value: String(choice), textContent: describeChoice(choice) })))
      : createElement(documentReference, 'input', { type: 'checkbox' });
    control.dataset.setting = name;
    control.addEventListener('change', () => {
      onChange(name, choices ? choices.find(choice => String(choice) === control.value) : control.checked);
    });
    controls.set(name, control);
    if (choices) describers.set(name, describeChoice);
    const offered = HOST_ROWS[name]?.(shell) ?? true;
    return createElement(documentReference, 'label', { className: 'crucible-studio-setting', hidden: !offered }, createElement(documentReference, 'span', { textContent: label }), control);
  }

  function createKeyboardBody(section) {
    const showSheetButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Show', attributes: { 'aria-label': 'Show keyboard shortcuts' } });
    leadWithActionIcon(showSheetButton, createIcon(documentReference, 'keyboard'), 'keyboard');
    showSheetButton.addEventListener('click', onOpenShortcuts);
    keyboardSection = createKeyboardSection({
      documentReference,
      createElement,
      createIcon,
      ...keyboard,
      presetRow: createRow(section.rows[0]),
      numberPadRow: createRow(section.rows[1]),
      showSheetButton,
    });
    return [keyboardSection.element];
  }

  let keyboardSection = null;
  const sections = STUDIO_SETTING_SECTIONS.map(section => ({
    ...section,
    body: section.id === 'keys' ? createKeyboardBody(section) : section.rows.map(createRow),
  }));
  sections.push({ id: 'ai-agents', title: 'AI Agents', icon: 'agent', body: [agentSetup.element] });
  if (account) {
    sections.push({ id: 'account', title: 'Account', icon: 'account', body: [account.element] });
  }

  // Every section scrolls its rows with the shared cue (thin thumb, fades); the Keyboard list carries its own, under its fixed head.
  const fadeSyncs = [];
  function createScrollingRows(section) {
    const scrolls = section.id !== 'keys';
    const rows = createElement(documentReference, 'div', { className: scrolls ? 'crucible-studio-settings-rows crucible-studio-fade-scroll' : 'crucible-studio-settings-rows' }, ...section.body);
    if (scrolls) fadeSyncs.push(watchScrollFades(rows));
    return rows;
  }

  const navButtons = new Map();
  const panes = new Map();
  for (const section of sections) {
    const button = createElement(
      documentReference,
      'button',
      { type: 'button', className: 'crucible-studio-settings-section', dataset: { section: section.id } },
      createIcon(documentReference, section.icon),
      createElement(documentReference, 'span', { textContent: section.title }),
    );
    button.setAttribute('aria-label', section.title);
    button.addEventListener('click', () => showSection(section.id));
    navButtons.set(section.id, button);
    panes.set(section.id, createElement(
      documentReference,
      'section',
      { className: 'crucible-studio-settings-pane', dataset: { section: section.id }, attributes: { 'aria-labelledby': `crucible-studio-settings-${section.id}-title` } },
      createElement(documentReference, 'h3', { id: `crucible-studio-settings-${section.id}-title` }, createIcon(documentReference, section.icon), createElement(documentReference, 'span', { textContent: section.title })),
      createScrollingRows(section),
    ));
  }

  function showSection(sectionId) {
    for (const [id, pane] of panes) {
      const current = id === sectionId;
      pane.dataset.current = String(current);
      navButtons.get(id).dataset.current = String(current);
      navButtons.get(id).setAttribute('aria-current', current ? 'true' : 'false');
    }
    if (sectionId === 'ai-agents') {
      agentSetup.refresh();
    }
    syncFades();
  }
  // A closed dialog has no size, so the fades are read again once it is open and whenever another section shows.
  function syncFades() {
    for (const sync of fadeSyncs) sync();
    keyboardSection?.syncFades();
  }
  showSection(sections[0].id);

  const settingsHeading = createElement(documentReference, 'h2', { id: 'crucible-studio-settings-title', textContent: 'Settings' });
  settingsHeading.prepend(createIcon(documentReference, 'settings'));
  const resetButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Reset settings' });
  leadWithActionIcon(resetButton, createIcon(documentReference, STUDIO_SETTINGS_ACTION_ICONS.reset), STUDIO_SETTINGS_ACTION_ICONS.reset);
  resetButton.addEventListener('click', onReset);
  const setupButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-settings-quiet', textContent: 'Run setup again' });
  leadWithActionIcon(setupButton, createIcon(documentReference, STUDIO_SETTINGS_ACTION_ICONS.runSetup), STUDIO_SETTINGS_ACTION_ICONS.runSetup);
  setupButton.addEventListener('click', onRunSetup);
  const dialog = createElement(
    documentReference,
    'dialog',
    { className: 'crucible-studio-settings-dialog', tabIndex: -1, attributes: { 'aria-labelledby': 'crucible-studio-settings-title', closedby: 'any' } },
    settingsHeading,
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-settings-body' },
      createElement(documentReference, 'nav', { className: 'crucible-studio-settings-nav', attributes: { 'aria-label': 'Settings sections' } }, ...navButtons.values()),
      createElement(documentReference, 'div', { className: 'crucible-studio-settings' }, ...panes.values()),
    ),
    createElement(
      documentReference,
      'form',
      { method: 'dialog', className: 'crucible-studio-dialog-actions' },
      setupButton,
      resetButton,
      createElement(documentReference, 'button', { type: 'submit', value: 'close', className: 'crucible-studio-dialog-primary', textContent: 'Done' }),
    ),
  );
  dialog.addEventListener('close', () => {
    account?.discardPending();
    dialog.returnValue = '';
  });

  return {
    dialog,
    controls,
    // A choice list also takes a typed value (a snap step): it gets an option of its own so the list shows it.
    showChoice(name, value) {
      const control = controls.get(name);
      if (![...control.children].some(option => option.value === String(value))) {
        control.append(createElement(documentReference, 'option', { value: String(value), textContent: describers.get(name)(value) }));
      }
      control.value = String(value);
    },
    /** Shows every preference in its control: a choice, a switch or a step field. */
    showPreferences(preferences) {
      Object.assign(shownPreferences, preferences);
      for (const [name, control] of controls) {
        if (STUDIO_PREFERENCE_CHOICES[name]) this.showChoice(name, preferences[name]);
        else control.checked = preferences[name];
      }
      for (const [name, field] of stepFields) {
        if (documentReference.activeElement !== field.input) field.show();
      }
      agentSetup.syncPreferences();
    },
    account,
    agentSetup,
    showSection,
    refreshKeyboard: () => keyboardSection.refresh(),
    // Every opening looks the same: the first section, with focus on the dialog itself, so no control carries a focus ring and the
    // first Tab lands on the first section in the list (the way the setup dialog opens).
    open() {
      account?.refresh({ showLoading: true });
      keyboardSection.stopRecording();
      showSection(sections[0].id);
      dialog.showModal();
      dialog.focus();
      syncFades();
    },
    dispose() {
      account?.dispose();
      agentSetup.dispose();
    },
  };
}
