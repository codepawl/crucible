// The Plan backdrop section of Look > World: choose a picture of a floor plan, say how wide it is, and trace over it.
import { createPlanBackdrop, decodePlanImageFile, PLAN_BACKDROP_MAXIMUM_WIDTH, PLAN_BACKDROP_MINIMUM_WIDTH } from './studio-plan-backdrop.js';
import { createPropertyLine, createSwitchLine } from './studio-property-panel.js';
import { registerStudioStyle } from './studio-registry.js';
import { createCollapsibleSection } from './studio-world-extras-ui.js';

const WIDTH_DECIMALS = 2;

// Buttons share the width of the value rows: one full row, then two equal halves, with the 4 px gap of every row.
registerStudioStyle(`
.crucible-studio-plan-backdrop-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-4);
}
.crucible-studio-plan-backdrop-actions > button {
  min-width: 0;
}
.crucible-studio-plan-backdrop-pair {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
`);

/**
 * Mounts the section into `container` and returns the backdrop with `sync`. `requestFrame` redraws the viewport. A picked
 * file is read in the page, never fetched, so the backdrop stays on this machine and out of the scene.
 */
export function mountPlanBackdropPanel({ documentReference, createElement, createIcon, container, requestFrame, announce, announceError, decodeImage = decodePlanImageFile }) {
  const backdrop = createPlanBackdrop({ decodeImage, onChange: () => { sync(); requestFrame?.(); } });
  const section = createCollapsibleSection({ documentReference, createElement, createIcon, id: 'plan-backdrop', title: 'Plan backdrop', iconName: 'grid' });

  // Kept out of the page: a browser opens its picker for a detached input, and a second file input in the panel would hide the one Open uses.
  const fileInput = createElement(documentReference, 'input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, dataset: { planBackdropFile: 'true' } });
  const chooseButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-inline-button', textContent: 'Choose image', dataset: { planBackdropChoose: 'true' } });
  const nameInput = createElement(documentReference, 'input', { type: 'text', className: 'crucible-studio-input', readOnly: true, attributes: { 'aria-label': 'Plan backdrop image file' }, dataset: { planBackdropName: 'true' } });
  const widthInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: String(PLAN_BACKDROP_MINIMUM_WIDTH),
    max: String(PLAN_BACKDROP_MAXIMUM_WIDTH),
    step: '0.1',
    attributes: { 'aria-label': 'Plan backdrop width in metres' },
    dataset: { planBackdropWidth: 'true' },
  });
  const opacityInput = createElement(documentReference, 'input', { type: 'number', className: 'crucible-studio-input', min: '0', max: '1', step: '0.05', attributes: { 'aria-label': 'Plan backdrop opacity' }, dataset: { planBackdropOpacity: 'true' } });
  const shownSwitch = createSwitchLine(documentReference, createElement, 'Show');
  shownSwitch.button.setAttribute('aria-label', 'Show plan backdrop');
  const rotateButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-inline-button', textContent: 'Rotate 90', dataset: { planBackdropRotate: 'true' } });
  const removeButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-inline-button', textContent: 'Remove', dataset: { planBackdropRemove: 'true' } });
  const note = createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'Lies flat on the ground for tracing. It is only for this window: it is not saved, exported or rendered.' });

  section.body.append(
    createPropertyLine(documentReference, createElement, 'Image', nameInput),
    createPropertyLine(documentReference, createElement, 'Width (m)', widthInput),
    createPropertyLine(documentReference, createElement, 'Opacity', opacityInput),
    shownSwitch.line,
    createElement(documentReference, 'div', { className: 'crucible-studio-plan-backdrop-actions' }, chooseButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-plan-backdrop-actions crucible-studio-plan-backdrop-pair' }, rotateButton, removeButton),
    note,
  );
  container?.append(section.group);

  function sync() {
    const hasImage = backdrop.hasImage;
    nameInput.value = hasImage ? backdrop.name || 'Picture' : 'No image';
    widthInput.value = backdrop.widthMetres.toFixed(WIDTH_DECIMALS);
    opacityInput.value = backdrop.opacity.toFixed(2);
    shownSwitch.button.setAttribute('aria-checked', backdrop.shown ? 'true' : 'false');
    for (const control of [widthInput, opacityInput, shownSwitch.button, rotateButton, removeButton]) {
      control.disabled = !hasImage;
    }
  }

  async function pick(file) {
    try {
      await backdrop.setFile(file);
      announce?.(`Plan backdrop set: ${backdrop.widthMetres} m wide`, undefined, 'success', { quiet: true });
    } catch (error) {
      announceError?.(error?.message || 'Could not read this plan image.');
    }
  }

  chooseButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void pick(file);
  });
  widthInput.addEventListener('change', () => {
    try {
      backdrop.setWidth(widthInput.value);
    } catch (error) {
      announceError?.(error.message);
      sync();
    }
  });
  opacityInput.addEventListener('change', () => backdrop.setOpacity(opacityInput.value));
  shownSwitch.button.addEventListener('click', () => backdrop.setShown(!backdrop.shown));
  rotateButton.addEventListener('click', () => backdrop.rotate());
  removeButton.addEventListener('click', () => backdrop.clear());
  sync();
  return Object.freeze({ backdrop, section, sync, pick });
}
