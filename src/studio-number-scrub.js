import { registerStudioStyle } from './studio-registry.js';

// Every number field in Studio, wherever it was built, changes the same three ways without a click into its text: press and drag
// sideways to slide the value (Shift for fine steps), or click the arrow at either end to step it once. A plain click with no drag
// goes into the text to type. One drag is one undo step. A field already being typed in keeps the pointer for its text.

/** Pixels the pointer must travel before a press becomes a drag, and the width of the arrow zone at each end of a field. */
export const NUMBER_SCRUB = Object.freeze({ dragThreshold: 3, arrowZone: 16, fineFactor: 0.1, lengthStep: 0.01, fallbackStep: 0.01 });

const NUMBER_PATTERN = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i;

/** A field that scrubs: a number input, or a text field that holds a length with its unit. */
export function isScrubField(element) {
  if (element?.tagName !== 'INPUT' || element.disabled || element.readOnly) return false;
  return element.type === 'number' || element.dataset?.length === 'true' || element.dataset?.scrub === 'true';
}

function stepOf(input) {
  const markedStep = Number(input.dataset?.scrubStep);
  if (Number.isFinite(markedStep) && markedStep > 0) return markedStep;
  if (input.type !== 'number') return NUMBER_SCRUB.lengthStep;
  const step = Number(input.step);
  return Number.isFinite(step) && step > 0 ? step : NUMBER_SCRUB.fallbackStep;
}

function decimalsOf(step) {
  const text = String(step);
  if (text.includes('e-')) return Number(text.split('e-')[1]);
  return text.includes('.') ? text.split('.')[1].length : 0;
}

/** Splits a field's text into its number and the text around it, so a length keeps its unit: '0.25 m' is 0.25 with ' m' after. */
export function readScrubValue(text) {
  const match = NUMBER_PATTERN.exec(String(text ?? ''));
  if (!match) return { value: 0, before: '', after: '' };
  return { value: Number(match[0]), before: text.slice(0, match.index), after: text.slice(match.index + match[0].length) };
}

/** The value after moving `steps` steps from `startValue`, kept inside the input's min and max and rounded to its step. */
export function scrubbedValue(input, startValue, steps, { fine = false } = {}) {
  const step = stepOf(input) * (fine ? NUMBER_SCRUB.fineFactor : 1);
  // The fine factor is a tenth, so it adds one decimal; reading it from the product would count float noise.
  const decimals = decimalsOf(stepOf(input)) + (fine ? 1 : 0);
  let value = Number((startValue + steps * step).toFixed(decimals));
  const minimum = input.min === '' || input.min === undefined ? -Infinity : Number(input.min);
  const maximum = input.max === '' || input.max === undefined ? Infinity : Number(input.max);
  if (Number.isFinite(minimum)) value = Math.max(minimum, value);
  if (Number.isFinite(maximum)) value = Math.min(maximum, value);
  return { value, decimals };
}

function writeValue(input, parts, value, decimals) {
  input.value = `${parts.before}${value.toFixed(decimals)}${parts.after}`;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function arrowSideAt(input, clientX) {
  const box = input.getBoundingClientRect?.();
  if (!box || !(box.width > NUMBER_SCRUB.arrowZone * 3)) return null;
  if (clientX - box.left <= NUMBER_SCRUB.arrowZone) return -1;
  if (box.right - clientX <= NUMBER_SCRUB.arrowZone) return 1;
  return null;
}

/**
 * Watches every scrub field under `root`, now and later. `beginGesture` and `endGesture` wrap one drag so it is one undo step.
 * Returns the function that stops watching.
 */
export function attachNumberScrub(root, { documentReference, beginGesture = () => {}, endGesture = () => {} }) {
  let press = null;

  function onPointerDown(event) {
    const input = event.target;
    if (event.button !== 0 || event.pointerType === 'touch' || !isScrubField(input)) return;
    if (documentReference.activeElement === input) return;
    event.preventDefault();
    const parts = readScrubValue(input.value);
    press = { input, parts, startX: event.clientX, side: arrowSideAt(input, event.clientX), dragging: false };
    input.setPointerCapture?.(event.pointerId);
  }

  // A press that is ours must not also put the caret in the field, which the mouse down that follows would do.
  function onMouseDown(event) {
    if (press && event.target === press.input) event.preventDefault();
  }

  // While no button is held, the field marks which arrow the pointer is over, so that arrow can look and point like a button.
  function markArrowUnderPointer(event) {
    const input = event.target;
    if (!isScrubField(input) || documentReference.activeElement === input) return;
    const side = arrowSideAt(input, event.clientX);
    if (side === null) delete input.dataset.scrubArrow;
    else input.dataset.scrubArrow = side < 0 ? 'start' : 'end';
  }

  function clearArrowMark(event) {
    if (event.target?.dataset?.scrubArrow) delete event.target.dataset.scrubArrow;
  }

  function onPointerMove(event) {
    if (!press) {
      markArrowUnderPointer(event);
      return;
    }
    const travel = event.clientX - press.startX;
    if (!press.dragging && Math.abs(travel) < NUMBER_SCRUB.dragThreshold) return;
    if (!press.dragging) {
      press.dragging = true;
      press.input.dataset.scrubbing = 'true';
      beginGesture();
    }
    const { value, decimals } = scrubbedValue(press.input, press.parts.value, travel, { fine: event.shiftKey });
    writeValue(press.input, press.parts, value, decimals);
  }

  function onPointerUp(event) {
    if (!press) return;
    const { input, parts, side, dragging } = press;
    press = null;
    if (dragging) {
      delete input.dataset.scrubbing;
      endGesture();
      return;
    }
    if (event.type === 'pointercancel') return;
    if (side !== null) {
      const { value, decimals } = scrubbedValue(input, parts.value, side);
      writeValue(input, parts, value, decimals);
      return;
    }
    input.focus?.();
    input.select?.();
  }

  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('mousedown', onMouseDown, true);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerUp);
  root.addEventListener('pointerout', clearArrowMark);
  return () => {
    root.removeEventListener('pointerdown', onPointerDown, true);
    root.removeEventListener('mousedown', onMouseDown, true);
    root.removeEventListener('pointermove', onPointerMove);
    root.removeEventListener('pointerup', onPointerUp);
    root.removeEventListener('pointercancel', onPointerUp);
    root.removeEventListener('pointerout', clearArrowMark);
  };
}

// The arrows are drawn into the field's own background while the pointer rests on it, so no field needs extra elements: each is
// two small squares cut on the diagonal, the way the choice fields draw theirs. The arrow under the pointer is a button: it gets
// a pad behind it, full ink and the hand cursor, and a click on it steps the value once.
registerStudioStyle(`
.crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"]):not(:focus, :disabled, [readonly]) { cursor: ew-resize; }
.crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"])[data-scrub-arrow]:not(:focus, :disabled, [readonly]) { cursor: pointer; }
/* The arrows sit 5px in from each end and are 5px wide, so text that starts at the left keeps clear of the left one. */
.crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"]) {
  padding-inline-start: 16px;
  appearance: textfield;
  -moz-appearance: textfield;
  --scrub-start-ink: var(--studio-muted);
  --scrub-end-ink: var(--studio-muted);
  --scrub-start-pad: transparent;
  --scrub-end-pad: transparent;
}
/* Studio draws its own step arrows, so the browser's up and down spinner never shows. */
.crucible-studio input[type="number"]::-webkit-inner-spin-button,
.crucible-studio input[type="number"]::-webkit-outer-spin-button { appearance: none; margin: 0; }
.crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"])[data-scrub-arrow="start"] {
  --scrub-start-ink: var(--studio-text);
  --scrub-start-pad: color-mix(in srgb, var(--studio-text) 12%, transparent);
}
.crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"])[data-scrub-arrow="end"] {
  --scrub-end-ink: var(--studio-text);
  --scrub-end-pad: color-mix(in srgb, var(--studio-text) 12%, transparent);
}
@media (hover: hover) {
  .crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"]):not(:focus, :disabled, [readonly]):hover,
  .crucible-studio :is(input[type="number"], input[data-length="true"], input[data-scrub="true"])[data-scrubbing="true"] {
    background-image:
      linear-gradient(to top left, var(--scrub-start-ink) 50%, transparent 50%),
      linear-gradient(to bottom left, var(--scrub-start-ink) 50%, transparent 50%),
      linear-gradient(to top right, var(--scrub-end-ink) 50%, transparent 50%),
      linear-gradient(to bottom right, var(--scrub-end-ink) 50%, transparent 50%),
      linear-gradient(var(--scrub-start-pad), var(--scrub-start-pad)),
      linear-gradient(var(--scrub-end-pad), var(--scrub-end-pad));
    background-size: 5px 5px, 5px 5px, 5px 5px, 5px 5px, 16px 100%, 16px 100%;
    background-repeat: no-repeat;
    background-position: left 5px top calc(50% - 2.5px), left 5px top calc(50% + 2.5px), right 5px top calc(50% - 2.5px), right 5px top calc(50% + 2.5px), left top, right top;
  }
}
`);
