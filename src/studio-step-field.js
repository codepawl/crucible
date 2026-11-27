// The snap step fields: the move step (a length in the person's unit) and the rotate step (degrees). The snapping popover
// of the transform bar and the Settings dialog both build them here, so they look and behave the same in both places: a
// field like every other number field in Studio, typed into, dragged sideways or stepped by its end arrows
// (studio-number-scrub.js), with a line under it that says what a refused value should be.
import { registerStudioStyle } from './studio-registry.js';
import { STUDIO_SNAP_STEP_RANGES } from './studio-preferences.js';
import { formatLengthInputValue, parseLengthInput, resolveLengthUnit } from './studio-units.js';

const LENGTH_DECIMALS = 4;

/** A length in metres as the field shows it in `unit`, with the unit after it. */
export function lengthText(metres, unit) {
  return `${formatLengthInputValue(metres, unit, LENGTH_DECIMALS)} ${resolveLengthUnit(unit)}`;
}

/** An angle in degrees as the field shows it. */
export function degreesText(degrees) {
  return `${Math.round(degrees * 100) / 100}°`;
}

/** The degrees typed into a field, or null. */
export function parseDegrees(raw) {
  const value = Number.parseFloat(String(raw).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/**
 * One step field. `name` is the preference ('moveSnapStep' or 'rotateSnapDegrees'), `label` its visible name,
 * `read()` the stored value, `readUnit()` the length unit and `commit(value)` stores a new one.
 * Returns `{ element, input, show }`; `show()` redraws the field from `read()`.
 */
export function createSnapStepField({ documentReference, name, label, read, readUnit = () => 'm', commit }) {
  const range = STUDIO_SNAP_STEP_RANGES[name];
  if (!range) throw new Error(`createSnapStepField: "${name}" is not a snap step; pass moveSnapStep or rotateSnapDegrees.`);
  const isLength = name === 'moveSnapStep';
  const format = value => (isLength ? lengthText(value, readUnit()) : degreesText(value));
  const parse = text => (isLength ? parseLengthInput(text, readUnit()) : parseDegrees(text));

  const field = documentReference.createElement('div');
  field.className = 'crucible-studio-step-field';
  const caption = documentReference.createElement('span');
  caption.className = 'crucible-studio-step-caption';
  caption.textContent = label;
  const input = documentReference.createElement('input');
  input.type = 'text';
  input.setAttribute('inputmode', 'decimal');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('aria-label', label);
  input.dataset.snapStep = isLength ? 'move' : 'rotate';
  if (isLength) {
    // A length scrubs in steps of its shown unit, the way the other length fields do.
    input.dataset.length = 'true';
  } else {
    input.dataset.scrub = 'true';
    input.dataset.scrubStep = '1';
    input.min = String(range.least);
    input.max = String(range.most);
  }
  const problem = documentReference.createElement('p');
  problem.className = 'crucible-studio-step-problem';
  problem.setAttribute('role', 'alert');
  problem.hidden = true;

  function show() {
    input.value = format(read());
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
  field.append(caption, input, problem);
  show();
  return { element: field, input, show };
}

// The field matches the property fields: 28px tall, soft fill, no frame, its number ending before the arrow zone.
registerStudioStyle(`
.crucible-studio-step-field { display: grid; grid-template-columns: minmax(0, 1fr) 96px; align-items: center; gap: 4px 8px; }
.crucible-studio-step-field + .crucible-studio-step-field { margin-block-start: 4px; }
.crucible-studio-step-caption { white-space: nowrap; }
.crucible-studio-bar-popover .crucible-studio-step-caption { padding-inline-start: 4px; }
/* In Settings the field is a row like the others, its value as wide as their choices. */
.crucible-studio-setting.crucible-studio-step-field { display: grid; grid-template-columns: minmax(0, 1fr) 132px; justify-content: stretch; }
.crucible-studio .crucible-studio-step-field input {
  inline-size: 100%;
  block-size: 28px;
  min-block-size: 28px;
  box-sizing: border-box;
  padding-block: 4px;
  /* Ends where a choice field's text ends, clear of its arrow, so steps and choices share one edge. */
  padding-inline-end: 24px;
  border: 1px solid transparent;
  border-radius: 8px;
  background-color: color-mix(in srgb, var(--studio-text) 7%, transparent);
  color: var(--studio-text);
  font: 500 12px var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
  text-align: end;
}
.crucible-studio .crucible-studio-step-field input:focus-visible { outline-width: 1px; outline-offset: -1px; }
.crucible-studio-step-problem { grid-column: 1 / -1; margin: 0; color: var(--studio-warning); font-size: 11.5px; line-height: 1.3; white-space: normal; }
.crucible-studio-step-problem[hidden] { display: none; }
`);
