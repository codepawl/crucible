// The Stroke popover of the sculpt bar: dab spacing, stabilise, the two auto-mask toggles and the named brush presets. One
// button on the bar opens it, so the bar gets no taller. Text from a person (a preset name) is set with textContent only.

import { browserStorage } from './studio-movable-bar.js';
import { createPresetStore, MAX_PRESET_NAME_LENGTH } from './studio-sculpt-presets.js';
import { MAX_SPACING_PERCENT, MAX_STABILISE_PERCENT, MIN_SPACING_PERCENT } from './studio-sculpt-stroke-options.js';

const STROKE_PANEL_CSS = `
.crucible-studio-sculpt-stroke-wrap { position: static; display: inline-flex; }
.crucible-studio-sculpt-stroke-popover {
  position: absolute;
  inset-block-end: calc(100% - 170px);
  inset-inline-end: var(--studio-space-8);
  inline-size: 264px;
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-12);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  color: var(--studio-text);
  font-family: var(--studio-font);
  font-size: 12px;
  z-index: 8;
}
.crucible-studio-sculpt-stroke-popover[hidden],
.crucible-studio-sculpt-preset-menu[hidden] { display: none; }
.crucible-studio-sculpt-stroke-row {
  display: grid;
  grid-template-columns: 72px 1fr 40px;
  align-items: center;
  gap: var(--studio-space-8);
  color: var(--studio-muted);
}
.crucible-studio-sculpt-stroke-row output { text-align: end; color: var(--studio-text); }
.crucible-studio-sculpt-stroke-row input[type="range"] { inline-size: 100%; accent-color: var(--studio-accent); }
.crucible-studio-sculpt-stroke-check {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  color: var(--studio-text);
}
.crucible-studio-sculpt-stroke-presets {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--studio-space-4);
}
.crucible-studio-sculpt-preset-menu {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--studio-space-4);
}
.crucible-studio-sculpt-preset-actions { display: flex; flex-wrap: wrap; gap: var(--studio-space-4); }
.crucible-studio-sculpt-preset-note { margin: 0; color: var(--studio-muted); min-block-size: 1.2em; }
`;

function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-stroke-panel]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptStrokePanel = 'true';
  style.textContent = STROKE_PANEL_CSS;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}

function element(documentReference, tag, properties = {}, ...children) {
  const created = documentReference.createElement(tag);
  if (properties.className) created.className = properties.className;
  if (properties.textContent !== undefined) created.textContent = properties.textContent;
  Object.assign(created.dataset, properties.dataset ?? {});
  for (const [name, value] of Object.entries(properties.attributes ?? {})) created.setAttribute(name, value);
  created.append(...children);
  return created;
}

/** The Stroke button and its popover. `trigger` goes into the bar; `popover` goes into the bar's element (it floats above it). */
export function createStrokePanel({ documentReference, sculptMode, onUpdate = () => {}, storage = browserStorage(documentReference) }) {
  ensureStyles(documentReference);
  const options = sculptMode.strokeOptions;
  const store = createPresetStore({ storage, sanitize: settings => sculptMode.sanitizeBrushSettings(settings) });

  const trigger = element(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Stroke',
    dataset: { sculptStrokeToggle: 'true' },
    attributes: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': 'Stroke options and brush presets' },
  });

  const sliderRow = (label, ariaLabel, datasetKey, minimum, maximum, onInput) => {
    const input = element(documentReference, 'input', {
      dataset: { [datasetKey]: 'true' },
      attributes: { type: 'range', min: String(minimum), max: String(maximum), step: '1', 'aria-label': ariaLabel },
    });
    const readout = element(documentReference, 'output');
    input.addEventListener('input', () => {
      onInput(Number(input.value));
      sync();
      onUpdate();
    });
    const row = element(documentReference, 'label', { className: 'crucible-studio-sculpt-stroke-row' }, element(documentReference, 'span', { textContent: label }), input, readout);
    return { row, input, readout };
  };
  const spacing = sliderRow('Spacing', 'Dab spacing, percent of brush radius', 'sculptStrokeSpacing', MIN_SPACING_PERCENT, MAX_SPACING_PERCENT, value => options.setSpacing(value));
  const stabilise = sliderRow('Stabilise', 'Stabilise strength, length of the rope', 'sculptStrokeStabilise', 0, MAX_STABILISE_PERCENT, value => options.setStabilise(value));

  const checkRow = (label, ariaLabel, datasetKey, onChange) => {
    const input = element(documentReference, 'input', { dataset: { [datasetKey]: 'true' }, attributes: { type: 'checkbox', 'aria-label': ariaLabel } });
    input.addEventListener('change', () => {
      onChange(input.checked);
      onUpdate();
    });
    return { row: element(documentReference, 'label', { className: 'crucible-studio-sculpt-stroke-check' }, input, element(documentReference, 'span', { textContent: label })), input };
  };
  const connected = checkRow('Stay on connected part', 'Auto-mask: limit a stroke to the connected part under the first dab', 'sculptAutoMaskConnected', value => options.setAutoMaskConnected(value));
  const faceSet = checkRow('Stay in face set', 'Auto-mask: limit a stroke to the face set under the first dab', 'sculptAutoMaskFaceSet', value => options.setAutoMaskFaceSet(value));

  const presetSelect = element(documentReference, 'select', {
    className: 'crucible-studio-sculpt-select',
    dataset: { sculptPreset: 'true' },
    attributes: { 'aria-label': 'Brush preset' },
  });
  const menuToggle = element(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Edit',
    dataset: { sculptPresetMenuToggle: 'true' },
    attributes: { type: 'button', 'aria-expanded': 'false', 'aria-label': 'Preset menu: save, rename or delete' },
  });
  const nameInput = element(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptPresetName: 'true' },
    attributes: { type: 'text', maxlength: String(MAX_PRESET_NAME_LENGTH), 'aria-label': 'Preset name', placeholder: 'Preset name' },
  });
  const note = element(documentReference, 'p', { className: 'crucible-studio-sculpt-preset-note', attributes: { role: 'status' } });
  const actionButton = (label, datasetKey, run) => {
    const button = element(documentReference, 'button', { className: 'crucible-studio-sculpt-chip', textContent: label, dataset: { [datasetKey]: 'true' }, attributes: { type: 'button' } });
    button.addEventListener('click', () => {
      try {
        note.textContent = run() ?? '';
      } catch (error) {
        note.textContent = error.message;
      }
      refreshPresets();
    });
    return button;
  };
  const currentPresetName = () => presetSelect.value;
  const saveButton = actionButton('Save', 'sculptPresetSave', () => {
    const saved = store.save(nameInput.value, sculptMode.brushSettings());
    presetSelect.value = saved;
    return `Saved "${saved}".`;
  });
  const renameButton = actionButton('Rename', 'sculptPresetRename', () => {
    const renamed = store.rename(currentPresetName(), nameInput.value);
    presetSelect.value = renamed;
    return `Renamed to "${renamed}".`;
  });
  const deleteButton = actionButton('Delete', 'sculptPresetDelete', () => {
    const name = currentPresetName();
    store.remove(name);
    presetSelect.value = '';
    return `Deleted "${name}".`;
  });
  const menu = element(
    documentReference,
    'div',
    { className: 'crucible-studio-sculpt-preset-menu', dataset: { sculptPresetMenu: 'true' } },
    nameInput,
    element(documentReference, 'div', { className: 'crucible-studio-sculpt-preset-actions' }, saveButton, renameButton, deleteButton),
    note,
  );
  menu.hidden = true;

  function refreshPresets() {
    const selected = presetSelect.value;
    presetSelect.replaceChildren(
      element(documentReference, 'option', { textContent: 'Presets', attributes: { value: '' } }),
      ...store.list().map(preset => element(documentReference, 'option', {
        textContent: preset.builtIn ? `${preset.name} (built in)` : preset.name,
        attributes: { value: preset.name },
      })),
    );
    presetSelect.value = store.get(selected) ? selected : '';
    const chosen = store.get(presetSelect.value);
    renameButton.disabled = !chosen || chosen.builtIn;
    deleteButton.disabled = !chosen || chosen.builtIn;
  }
  presetSelect.addEventListener('change', () => {
    const chosen = store.get(presetSelect.value);
    if (chosen) {
      sculptMode.applyBrushSettings(chosen.settings);
      nameInput.value = chosen.builtIn ? '' : chosen.name;
    }
    refreshPresets();
    sync();
    onUpdate();
  });
  menuToggle.addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    menuToggle.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
  });

  const popover = element(
    documentReference,
    'div',
    { className: 'crucible-studio-sculpt-stroke-popover', dataset: { sculptStrokePopover: 'true' }, attributes: { role: 'dialog', 'aria-label': 'Stroke options' } },
    spacing.row,
    stabilise.row,
    connected.row,
    faceSet.row,
    element(documentReference, 'div', { className: 'crucible-studio-sculpt-stroke-presets' }, presetSelect, menuToggle),
    menu,
  );
  popover.hidden = true;

  const closeOnEscape = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  };
  const closeOnOutsidePress = event => {
    if (popover.contains(event.target) || trigger.contains(event.target)) return;
    close();
  };

  function open() {
    if (!popover.hidden) return;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-pressed', 'true');
    documentReference.addEventListener('keydown', closeOnEscape, true);
    documentReference.addEventListener('pointerdown', closeOnOutsidePress, true);
    sync();
  }

  function close() {
    if (popover.hidden) return;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-pressed', 'false');
    documentReference.removeEventListener('keydown', closeOnEscape, true);
    documentReference.removeEventListener('pointerdown', closeOnOutsidePress, true);
  }

  trigger.addEventListener('click', () => (popover.hidden ? open() : close()));

  function sync() {
    if (!sculptMode.active) close();
    spacing.input.value = String(options.spacingPercent);
    spacing.readout.textContent = `${options.spacingPercent}%`;
    stabilise.input.value = String(options.stabilisePercent);
    stabilise.readout.textContent = `${options.stabilisePercent}%`;
    connected.input.checked = options.autoMaskConnected;
    faceSet.input.checked = options.autoMaskFaceSet;
  }

  refreshPresets();
  sync();
  return Object.freeze({ trigger, popover, sync, close, store });
}
