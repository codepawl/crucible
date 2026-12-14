// The transform bar: a movable bar over the viewport that holds the options of a transform, one group after another.
// A group is a function `({ documentReference, bar }) => { elements, sync, dispose? }`: `elements` go into the bar and
// `sync()` redraws them from the preferences. A new group (orientation, pivot, more snap targets) is one more function in
// the list the bar is given.
import { attachBarPopover } from './studio-bar-popover.js';
import { browserStorage, makeBarMovable } from './studio-movable-bar.js';
import { SNAP_TARGETS } from './studio-snapping.js';
import { createSnapStepField, lengthText } from './studio-step-field.js';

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
    const moveField = createSnapStepField({
      documentReference,
      name: 'moveSnapStep',
      label: 'Move step',
      read: () => preferences().moveSnapStep,
      readUnit: () => preferences().lengthUnit,
      commit: metres => setPreferences({ moveSnapStep: metres }),
    });
    const rotateField = createSnapStepField({
      documentReference,
      name: 'rotateSnapDegrees',
      label: 'Rotate step',
      read: () => preferences().rotateSnapDegrees,
      commit: degrees => setPreferences({ rotateSnapDegrees: degrees }),
    });
    panel.append(createSection(documentReference, 'Snap to', ...targets.elements), createSection(documentReference, 'Steps', moveField.element, rotateField.element));
    // Opened from the keyboard, the move step takes the keys at once; opened by the pointer it waits, so it can be dragged or stepped.
    chevron.addEventListener('click', event => {
      if (!popover.isOpen || event.detail > 0) return;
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

// The axes the move and rotate handles follow. Scale always follows the object's own, which the choice says.
export const TRANSFORM_ORIENTATION_CHOICES = Object.freeze([
  Object.freeze({ id: 'global', label: 'Global', icon: 'globe', hint: 'The world axes' }),
  Object.freeze({ id: 'local', label: 'Local', icon: 'box', hint: 'The object\'s own axes' }),
]);

/**
 * The orientation group: one button that shows the current axes by icon and name, and opens the two choices below it.
 * A pick closes the list and is kept with the other preferences (`transformOrientation`).
 */
export function createOrientationGroup({ createIconButton, createIcon, preferences, setPreferences }) {
  return ({ documentReference, bar }) => {
    const button = createIconButton(documentReference, 'globe', 'Orientation', { dataset: { transformBar: 'orientation' }, attributes: { 'aria-haspopup': 'true' } });
    const name = documentReference.createElement('span');
    name.className = 'crucible-studio-transform-readout';
    name.setAttribute('aria-hidden', 'true');
    const chevron = createIcon('expand');
    button.replaceChildren(createIcon('globe'), name, chevron);
    const panel = documentReference.createElement('div');
    panel.className = 'crucible-studio-bar-popover crucible-studio-island';
    panel.setAttribute('role', 'group');
    const popover = attachBarPopover({ documentReference, bar, button, panel, opens: 'below' });
    const choices = createChoiceList({
      documentReference,
      choices: TRANSFORM_ORIENTATION_CHOICES.map(choice => ({ id: choice.id, label: choice.label, icon: createIcon(choice.icon) })),
      onPick: id => {
        setPreferences({ transformOrientation: id });
        popover.setOpen(false);
        button.focus();
      },
    });
    const note = documentReference.createElement('p');
    note.className = 'crucible-studio-bar-popover-note';
    note.textContent = 'Scale keeps to the object\'s own axes.';
    panel.append(createSection(documentReference, 'Orientation', ...choices.elements), note);

    let shown = '';
    function sync() {
      const current = TRANSFORM_ORIENTATION_CHOICES.find(choice => choice.id === preferences().transformOrientation) ?? TRANSFORM_ORIENTATION_CHOICES[1];
      if (current.id === shown) return;
      shown = current.id;
      button.replaceChildren(createIcon(current.icon), name, chevron);
      button.dataset.icon = current.icon;
      name.textContent = current.label;
      const label = `Orientation: ${current.label}, ${current.hint.toLowerCase()}`;
      button.setAttribute('aria-label', label);
      button.title = label;
      choices.show(current.id);
    }
    return { elements: [button, panel], sync, dispose: popover.dispose };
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
@media (max-width: 1320px) {
  .crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-transform-bar {
    inset-inline: calc(var(--studio-edge) * 2 + 44px) auto;
    margin-inline: 0;
  }
}
/* Where the bar and the shading switcher no longer fit side by side the switcher drops below the bar, one gap under it, and the status pill drops below both rows (#3985). */
@media (max-width: 1120px) {
  .crucible-studio.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-shading {
    inset-block-start: calc(var(--studio-edge) + var(--studio-transform-bar-height, 42px) + var(--studio-space-8));
    inset-inline: calc(var(--studio-edge) * 2 + 44px) auto;
  }
  .crucible-studio.crucible-studio[data-floating="false"]:not([data-compact="true"]) .crucible-studio-status {
    inset-block-start: calc(var(--studio-edge) + 2 * var(--studio-transform-bar-height, 42px) + var(--studio-space-8) + var(--studio-space-12));
  }
}
.crucible-studio[data-workspace="export"] .crucible-studio-transform-bar { display: none; }
.crucible-studio-transform-bar button[aria-pressed="true"] .crucible-studio-icon { fill: currentColor; }
.crucible-studio-transform-bar button[aria-disabled="true"] { opacity: 0.45; }
/* The step and its chevron are one button, so the number itself is what opens the steps. */
.crucible-studio .crucible-studio-transform-bar button[data-transform-bar="snap-options"] {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  inline-size: auto;
  padding-inline: 4px 2px;
}
.crucible-studio-transform-bar button[data-transform-bar="snap-options"]:hover .crucible-studio-transform-readout { color: var(--studio-text); }
.crucible-studio .crucible-studio-transform-bar button[data-transform-bar="orientation"],
.crucible-studio .crucible-studio-transform-bar button[data-transform-bar="pivot"] {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  inline-size: auto;
  padding-inline: 4px 2px;
}
.crucible-studio-transform-bar button[data-transform-bar="orientation"]:hover .crucible-studio-transform-readout,
.crucible-studio-transform-bar button[data-transform-bar="pivot"]:hover .crucible-studio-transform-readout { color: var(--studio-text); }
.crucible-studio-bar-popover-note { margin: 6px 8px 2px; color: var(--studio-muted); font-size: 11.5px; }
.crucible-studio-transform-readout {
  padding-inline: 0;
  color: var(--studio-muted);
  font: 500 11.5px var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.crucible-studio-bar-section { display: flex; flex-direction: column; gap: 2px; }
.crucible-studio-bar-section + .crucible-studio-bar-section { margin-block-start: 8px; }
/* Scoped under the root so the generic button rule (centred, 12px padding, 32px tall) does not win: a choice is a list row. */
.crucible-studio .crucible-studio-bar-choice {
  display: flex;
  align-items: center;
  justify-content: flex-start;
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
.crucible-studio-bar-choice:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-bar-choice[aria-pressed="true"] { background: color-mix(in srgb, var(--studio-accent) 18%, transparent); }
`;
