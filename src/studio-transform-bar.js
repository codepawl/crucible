// The transform bar: a movable bar over the viewport that holds the options of a transform, one group after another.
// A group is a function `({ documentReference, bar }) => { elements, sync, dispose? }`: `elements` go into the bar and
// `sync()` redraws them from the preferences. A new group (orientation, pivot, more snap targets) is one more function in
// the list the bar is given.
import { attachBarPopover } from './studio-bar-popover.js';
import { browserStorage, makeBarMovable } from './studio-movable-bar.js';
import { SNAP_TARGETS } from './studio-snapping.js';
import { STUDIO_PREFERENCE_CHOICES, STUDIO_SNAP_STEP_RANGES } from './studio-preferences.js';
import { formatLengthInputValue, parseLengthInput, resolveLengthUnit } from './studio-units.js';

const LENGTH_DECIMALS = 4;

function lengthText(metres, unit) {
  return `${formatLengthInputValue(metres, unit, LENGTH_DECIMALS)} ${resolveLengthUnit(unit)}`;
}

function degreesText(degrees) {
  return `${Math.round(degrees * 100) / 100}°`;
}

function parseDegrees(raw) {
  const value = Number.parseFloat(String(raw).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/**
 * One step setting: a labelled field the person types a value into, and the presets under it. `parse(text)` gives the
 * preference value or null, `format(value)` its text, `commit(value)` stores it.
 */
function createStepField({ documentReference, label, name, presets, range, parse, format, commit, preferenceOf }) {
  const field = documentReference.createElement('div');
  field.className = 'crucible-studio-step-field';
  const caption = documentReference.createElement('span');
  caption.className = 'crucible-studio-step-caption';
  caption.textContent = label;
  const input = documentReference.createElement('input');
  input.type = 'text';
  input.setAttribute('inputmode', 'decimal');
  input.setAttribute('autocomplete', 'off');
  input.dataset.snapStep = name;
  input.setAttribute('aria-label', label);
  const problem = documentReference.createElement('p');
  problem.className = 'crucible-studio-step-problem';
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  const presetRow = documentReference.createElement('div');
  presetRow.className = 'crucible-studio-step-presets';
  presetRow.setAttribute('role', 'group');
  presetRow.setAttribute('aria-label', `${label} presets`);
  const presetButtons = presets.map(value => {
    const button = documentReference.createElement('button');
    button.type = 'button';
    button.dataset.snapPreset = String(value);
    button.addEventListener('click', () => commit(value));
    presetRow.append(button);
    return { value, button };
  });
  function show() {
    const current = preferenceOf();
    input.value = format(current);
    for (const { value, button } of presetButtons) {
      button.textContent = format(value);
      button.setAttribute('aria-pressed', String(value === current));
    }
  }
  function apply() {
    const typed = parse(input.value);
    const accepted = typed !== null && typed >= range.least && typed <= range.most;
    if (accepted) commit(typed);
    // A refused value leaves the preference as it was; the field shows what was kept and says what it takes.
    problem.hidden = accepted;
    problem.textContent = accepted ? '' : `${label} takes a number from ${format(range.least)} to ${format(range.most)}.`;
    input.setAttribute('aria-invalid', String(!accepted));
    show();
  }
  input.addEventListener('change', apply);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') apply();
  });
  field.append(caption, input, problem, presetRow);
  return { element: field, show, input };
}

function createSection(documentReference, label, ...children) {
  const section = documentReference.createElement('div');
  section.className = 'crucible-studio-bar-section';
  section.setAttribute('role', 'group');
  section.setAttribute('aria-label', label);
  const caption = documentReference.createElement('p');
  caption.className = 'crucible-studio-bar-popover-title';
  caption.textContent = label;
  section.append(caption, ...children);
  return section;
}

/** A column of options with one highlighted, each with its icon. `show(id)` highlights the chosen one. */
function createChoiceList({ documentReference, choices, onPick }) {
  const buttons = choices.map(choice => {
    const button = documentReference.createElement('button');
    button.type = 'button';
    button.className = 'crucible-studio-bar-choice';
    button.dataset.choice = choice.id;
    const text = documentReference.createElement('span');
    text.textContent = choice.label;
    button.append(choice.icon, text);
    button.addEventListener('click', () => onPick(choice.id));
    return { id: choice.id, button };
  });
  return {
    elements: buttons.map(item => item.button),
    show(currentId) {
      for (const { id, button } of buttons) button.setAttribute('aria-pressed', String(id === currentId));
    },
  };
}

/**
 * The snapping group: the magnet (on is the filled icon) and one button that shows the move step with a chevron. A press
 * on the step opens what to snap to and the move and rotate steps, with the move step ready to type over. It reads and writes the same preferences as Settings through `preferences()` and `setPreferences()`.
 */
export function createSnapGroup({ createIconButton, createIcon, preferences, setPreferences, toggleSnapping, keyLabel }) {
  return ({ documentReference, bar }) => {
    const magnet = createIconButton(documentReference, 'snap', 'Snapping', { attributes: { 'aria-pressed': 'false' }, dataset: { transformBar: 'snap' } });
    magnet.addEventListener('click', () => toggleSnapping());
    const readout = documentReference.createElement('span');
    readout.className = 'crucible-studio-transform-readout';
    readout.setAttribute('aria-hidden', 'true');
    const chevron = createIconButton(documentReference, 'expand', 'Snapping options', { dataset: { transformBar: 'snap-options' }, attributes: { 'aria-haspopup': 'true' } });
    chevron.prepend(readout);
    const panel = documentReference.createElement('div');
    panel.className = 'crucible-studio-bar-popover crucible-studio-island';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Snapping options');
    const popover = attachBarPopover({ documentReference, bar, button: chevron, panel, opens: 'below' });

    const targets = createChoiceList({
      documentReference,
      choices: SNAP_TARGETS.map(target => ({ id: target.id, label: target.label, icon: createIcon(target.icon) })),
      onPick: id => setPreferences({ snapTarget: id, snapEnabled: true }),
    });
    const moveField = createStepField({
      documentReference,
      label: 'Move step',
      name: 'move',
      presets: STUDIO_PREFERENCE_CHOICES.moveSnapStep,
      range: STUDIO_SNAP_STEP_RANGES.moveSnapStep,
      parse: text => parseLengthInput(text, preferences().lengthUnit),
      format: metres => lengthText(metres, preferences().lengthUnit),
      commit: metres => setPreferences({ moveSnapStep: metres }),
      preferenceOf: () => preferences().moveSnapStep,
    });
    const rotateField = createStepField({
      documentReference,
      label: 'Rotate step',
      name: 'rotate',
      presets: STUDIO_PREFERENCE_CHOICES.rotateSnapDegrees,
      range: STUDIO_SNAP_STEP_RANGES.rotateSnapDegrees,
      parse: parseDegrees,
      format: degreesText,
      commit: degrees => setPreferences({ rotateSnapDegrees: degrees }),
      preferenceOf: () => preferences().rotateSnapDegrees,
    });
    panel.append(createSection(documentReference, 'Snap to', ...targets.elements), createSection(documentReference, 'Steps', moveField.element, rotateField.element));
    // Runs after the popover's own click, so the panel is already open: the move step takes the keys at once.
    chevron.addEventListener('click', () => {
      if (!popover.isOpen) return;
      moveField.input.focus();
      moveField.input.select?.();
    });

    let shown = '';
    function sync() {
      const current = preferences();
      const key = JSON.stringify([current.snapEnabled, current.snapTarget, current.moveSnapStep, current.rotateSnapDegrees, current.lengthUnit, keyLabel('snap.toggle')]);
      if (key === shown && documentReference.activeElement?.dataset?.snapStep === undefined) return;
      shown = key;
      const label = `Snapping (${keyLabel('snap.toggle')})`;
      magnet.setAttribute('aria-pressed', String(current.snapEnabled));
      magnet.setAttribute('aria-label', label);
      magnet.title = label;
      readout.textContent = lengthText(current.moveSnapStep, current.lengthUnit);
      chevron.title = `Move step ${readout.textContent}`;
      chevron.setAttribute('aria-label', `Snapping options, move step ${readout.textContent}`);
      targets.show(current.snapTarget);
      // A field the person is typing in keeps its text until they are done.
      if (documentReference.activeElement !== moveField.input) moveField.show();
      if (documentReference.activeElement !== rotateField.input) rotateField.show();
    }
    return { elements: [magnet, chevron, panel], sync, dispose: popover.dispose };
  };
}

/**
 * The proportional editing group: the toggle and a chevron for the falloff and size popover Studio already builds with
 * the mesh editor. Both work in edit mode only, so out of it they are dimmed. `onOpenOptions(chevron)` names the button
 * that popover should open beside.
 */
export function createProportionalGroup({ createIconButton, isAvailable, isEnabled, toggle, keyLabel, popoverId, onOpenOptions }) {
  return ({ documentReference }) => {
    const toggleButton = createIconButton(documentReference, 'proportional', 'Proportional editing', { attributes: { 'aria-pressed': 'false' }, dataset: { transformBar: 'proportional' } });
    toggleButton.addEventListener('click', () => toggle());
    const chevron = createIconButton(documentReference, 'falloffSize', 'Falloff and size of proportional editing', { attributes: { popovertarget: popoverId }, dataset: { transformBar: 'proportional-options' } });
    chevron.addEventListener('click', () => onOpenOptions(chevron), true);
    let shown = '';
    function sync() {
      const available = isAvailable();
      const key = `${available}|${available && isEnabled()}|${keyLabel('mesh.proportional')}`;
      if (key === shown) return;
      shown = key;
      const label = `Proportional editing (${keyLabel('mesh.proportional')})${available ? '' : ', in edit mode'}`;
      toggleButton.setAttribute('aria-pressed', String(available && isEnabled()));
      toggleButton.setAttribute('aria-label', label);
      toggleButton.title = label;
      chevron.title = 'Falloff and size';
      for (const button of [toggleButton, chevron]) button.setAttribute('aria-disabled', String(!available));
    }
    return { elements: [toggleButton, chevron], sync };
  };
}

/** The bar itself: `groups` are built in order, and the whole bar can be dragged by its grip. */
export function createTransformBar({ documentReference, createElement, viewportElement, groups }) {
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-transform-bar crucible-studio-island', attributes: { role: 'toolbar', 'aria-label': 'Transform options' } });
  const built = groups.map(group => group({ documentReference, bar: element }));
  for (const group of built) element.append(...group.elements);
  const movable = makeBarMovable({ bar: element, bounds: viewportElement, key: 'transform', label: 'the transform bar', documentReference, storage: browserStorage(documentReference) });
  function sync() {
    for (const group of built) group.sync();
  }
  sync();
  return {
    element,
    sync,
    dispose() {
      movable.dispose();
      for (const group of built) group.dispose?.();
    },
  };
}

export const STUDIO_TRANSFORM_BAR_CSS = `
.crucible-studio-transform-bar {
  position: absolute;
  inset-block-start: var(--studio-top);
  inset-inline: 0;
  margin-inline: auto;
  inline-size: fit-content;
  gap: 2px;
}
.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-transform-bar { inset-block-start: var(--studio-edge); }
.crucible-studio[data-workspace="export"] .crucible-studio-transform-bar { display: none; }
.crucible-studio-transform-bar button[aria-pressed="true"] .crucible-studio-icon { fill: currentColor; }
.crucible-studio-transform-bar button[aria-disabled="true"] { opacity: 0.45; }
/* The step and its chevron are one button, so the number itself is what opens the steps. */
.crucible-studio .crucible-studio-transform-bar button[data-transform-bar="snap-options"] {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  inline-size: auto;
  padding-inline: 6px 2px;
}
.crucible-studio-transform-bar button[data-transform-bar="snap-options"]:hover .crucible-studio-transform-readout { color: var(--studio-text); }
.crucible-studio-transform-readout {
  padding-inline: 0;
  color: var(--studio-muted);
  font: 500 11.5px var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.crucible-studio-bar-section { display: flex; flex-direction: column; gap: 2px; }
.crucible-studio-bar-section + .crucible-studio-bar-section { margin-block-start: 8px; }
.crucible-studio-bar-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-block-size: 30px;
  padding-inline: 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--studio-text);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.crucible-studio-bar-choice { white-space: nowrap; }
.crucible-studio-bar-choice .crucible-studio-icon { flex: none; inline-size: 16px; block-size: 16px; fill: none; }
.crucible-studio-step-caption { white-space: nowrap; }
.crucible-studio-bar-choice:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-bar-choice[aria-pressed="true"] { background: color-mix(in srgb, var(--studio-accent) 18%, transparent); }
.crucible-studio-step-field { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 4px 8px; padding-inline: 4px; }
.crucible-studio-step-field + .crucible-studio-step-field { margin-block-start: 8px; }
.crucible-studio-step-field input {
  inline-size: 84px;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-bg);
  color: var(--studio-text);
  font: 500 12px var(--studio-font-mono);
  text-align: end;
}
.crucible-studio-step-problem { grid-column: 1 / -1; margin: 0; color: var(--studio-warning); font-size: 11.5px; line-height: 1.3; }
.crucible-studio-step-problem[hidden] { display: none; }
.crucible-studio-step-presets { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px; }
.crucible-studio-step-presets button {
  padding: 2px 6px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: transparent;
  color: var(--studio-muted);
  font: 500 11px var(--studio-font-mono);
  cursor: pointer;
}
.crucible-studio-step-presets button[aria-pressed="true"] { color: var(--studio-text); background: color-mix(in srgb, var(--studio-accent) 18%, transparent); border-color: var(--studio-accent); }
`;
