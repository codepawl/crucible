// Radial symmetry of Studio sculpt mode: the state (off, or an axis and a count) and the "Radial" control of the sculpt bar.
// A stroke drawn with it on is repeated `count` times around the axis, in the live preview and in the stored `sculpt` edit
// (the library does the repeating: `radial` of `sculptMesh`, src/sculpt-radial.js).

import { MAX_RADIAL_COUNT, RADIAL_AXES } from './sculpt-radial.js';

export const MIN_RADIAL_COUNT = 2;
export const DEFAULT_RADIAL_COUNT = 8;
export const RADIAL_OFF = 'off';
export const DYNTOPO_SKIPPED_NOTICE = 'Dynamic detail is off while Radial is on.';

/** A count as a whole number from 2 to 64; throws for anything that is not a finite number. */
export function clampRadialCount(value) {
  if (!Number.isFinite(value)) throw new TypeError(`Radial count must be a whole number from ${MIN_RADIAL_COUNT} to ${MAX_RADIAL_COUNT}.`);
  return Math.min(MAX_RADIAL_COUNT, Math.max(MIN_RADIAL_COUNT, Math.round(value)));
}

export function createRadialState() {
  let axis = RADIAL_OFF;
  let count = DEFAULT_RADIAL_COUNT;
  let dyntopoNoticeGiven = false;
  return {
    get axis() { return axis; },
    get count() { return count; },
    setAxis(value) {
      if (value !== RADIAL_OFF && !RADIAL_AXES.includes(value)) {
        throw new RangeError(`Radial axis must be off, x, y, or z, not "${String(value)}".`);
      }
      axis = value;
      dyntopoNoticeGiven = false;
      return axis;
    },
    setCount(value) {
      count = clampRadialCount(value);
      return count;
    },
    /** The `radial` option for `sculptMesh` and the stored edit, or undefined while off. */
    get radial() {
      return axis === RADIAL_OFF ? undefined : { axis, count };
    },
    /** The text to announce once per radial setting when dynamic detail is on but skipped, else null. */
    dyntopoNotice(dyntopoEnabled) {
      if (!dyntopoEnabled || axis === RADIAL_OFF || dyntopoNoticeGiven) return null;
      dyntopoNoticeGiven = true;
      return DYNTOPO_SKIPPED_NOTICE;
    },
    /** What a brush preset stores. */
    settings() {
      return { radialAxis: axis, radialCount: count };
    },
    /** Applies preset settings; a preset saved before radial existed turns it off. */
    apply(settings) {
      axis = RADIAL_AXES.includes(settings?.radialAxis) ? settings.radialAxis : RADIAL_OFF;
      count = Number.isFinite(settings?.radialCount) ? clampRadialCount(settings.radialCount) : DEFAULT_RADIAL_COUNT;
    },
  };
}

/** Stored preset fields as valid ones. */
export function sanitizeRadialSettings(settings) {
  return {
    radialAxis: RADIAL_AXES.includes(settings?.radialAxis) ? settings.radialAxis : RADIAL_OFF,
    radialCount: Number.isFinite(settings?.radialCount) ? clampRadialCount(settings.radialCount) : DEFAULT_RADIAL_COUNT,
  };
}

// The bar's inputs have no width of their own and would stretch to the row, so this control sets a compact one.
const RADIAL_CSS = `
.crucible-studio-sculpt-radial { flex-wrap: nowrap; }
.crucible-studio-sculpt-radial select { inline-size: auto; }
.crucible-studio-sculpt-radial input[type="number"] { inline-size: 52px; text-align: center; }
.crucible-studio-sculpt-radial [data-sculpt-radial-stepper] { flex-wrap: nowrap; }
.crucible-studio-sculpt-radial [data-sculpt-radial-stepper][hidden] { display: none; }
`;

function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-radial]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptRadial = 'true';
  style.textContent = RADIAL_CSS;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}

function create(documentReference, tag, properties = {}, ...children) {
  const created = documentReference.createElement(tag);
  if (properties.className) created.className = properties.className;
  if (properties.textContent !== undefined) created.textContent = properties.textContent;
  Object.assign(created.dataset, properties.dataset ?? {});
  for (const [name, value] of Object.entries(properties.attributes ?? {})) created.setAttribute(name, value);
  created.append(...children);
  return created;
}

/** The axis select and the count stepper. The count stepper is shown only while an axis is chosen. */
export function createRadialControl({ documentReference, radialState, onUpdate = () => {} }) {
  ensureStyles(documentReference);
  const axisSelect = create(documentReference, 'select', {
    className: 'crucible-studio-sculpt-select',
    dataset: { sculptRadialAxis: 'true' },
    attributes: { 'aria-label': 'Radial symmetry axis' },
  });
  for (const value of [RADIAL_OFF, ...RADIAL_AXES]) {
    axisSelect.append(create(documentReference, 'option', { textContent: value === RADIAL_OFF ? 'Off' : value.toUpperCase(), attributes: { value } }));
  }
  const countInput = create(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptRadialCount: 'true' },
    attributes: { type: 'number', min: String(MIN_RADIAL_COUNT), max: String(MAX_RADIAL_COUNT), step: '1', 'aria-label': 'Radial repeat count' },
  });
  const stepButton = (label, ariaLabel, direction) => {
    const button = create(documentReference, 'button', {
      className: 'crucible-studio-sculpt-chip',
      textContent: label,
      dataset: { sculptRadialStep: String(direction) },
      attributes: { type: 'button', 'aria-label': ariaLabel },
    });
    button.addEventListener('click', () => {
      radialState.setCount(radialState.count + direction);
      sync();
      onUpdate();
    });
    return button;
  };
  const stepper = create(documentReference, 'span', { className: 'crucible-studio-sculpt-group', dataset: { sculptRadialStepper: 'true' } },
    stepButton('-', 'Fewer radial repeats', -1), countInput, stepButton('+', 'More radial repeats', 1));

  axisSelect.addEventListener('change', () => {
    radialState.setAxis(axisSelect.value);
    sync();
    onUpdate();
  });
  countInput.addEventListener('change', () => {
    const parsed = Number(countInput.value);
    if (countInput.value !== '' && Number.isFinite(parsed)) radialState.setCount(parsed);
    sync();
    onUpdate();
  });

  const element = create(documentReference, 'div', { className: 'crucible-studio-sculpt-group crucible-studio-sculpt-radial', dataset: { sculptRadial: 'true' } },
    create(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'Radial' }), axisSelect, stepper);

  function sync() {
    axisSelect.value = radialState.axis;
    countInput.value = String(radialState.count);
    stepper.hidden = radialState.axis === RADIAL_OFF;
  }
  sync();
  return Object.freeze({ element, sync, axisSelect, stepper });
}
