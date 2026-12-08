// Keeps every Studio slider's filled part in step with its value. The styles draw the fill from one CSS property,
// --studio-range-progress (0 to 1), because a styled range input cannot paint the part before its thumb by itself.

const TRACKED = Symbol('crucible-studio-range-tracked');

/** Where the value sits between min and max, from 0 to 1. */
export function rangeProgress(input) {
  const minimum = Number(input.min === '' || input.min === undefined ? 0 : input.min);
  const maximum = Number(input.max === '' || input.max === undefined ? 100 : input.max);
  const value = Number(input.value);
  const span = maximum - minimum;
  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) return 0;
  return Math.min(1, Math.max(0, (value - minimum) / span));
}

/** Writes the slider's progress onto its style so the fill matches the thumb. */
export function syncRangeFill(input) {
  const progress = rangeProgress(input);
  input.style?.setProperty?.('--studio-range-progress', String(Math.round(progress * 10000) / 10000));
}

function findValueDescriptor(input) {
  for (let prototype = Object.getPrototypeOf(input); prototype; prototype = Object.getPrototypeOf(prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    if (descriptor) return descriptor;
  }
  return null;
}

// Code sets slider values directly (a panel refresh, an undo), and that fires no input event, so the value setter
// of each slider also refreshes its fill.
function followProgrammaticValues(input) {
  const descriptor = findValueDescriptor(input);
  if (!descriptor?.get || !descriptor?.set) return;
  Object.defineProperty(input, 'value', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get() {
      return descriptor.get.call(this);
    },
    set(nextValue) {
      descriptor.set.call(this, nextValue);
      syncRangeFill(this);
    },
  });
}

function isRangeInput(node) {
  return node?.tagName === 'INPUT' && String(node.type).toLowerCase() === 'range';
}

/** Starts tracking one slider: its fill now follows typed, dragged and programmatic values. */
export function trackRangeSlider(input) {
  if (!isRangeInput(input) || input[TRACKED]) return;
  input[TRACKED] = true;
  followProgrammaticValues(input);
  syncRangeFill(input);
}

function trackWithin(node) {
  if (isRangeInput(node)) trackRangeSlider(node);
  node?.querySelectorAll?.('input[type="range"]').forEach(trackRangeSlider);
}

/**
 * Tracks every slider under root, now and as panels add new ones, and refreshes a fill on each input event
 * and on min or max changes. Returns a function that stops watching.
 */
export function attachRangeSliders(root) {
  trackWithin(root);
  const onInput = event => {
    if (isRangeInput(event.target)) syncRangeFill(event.target);
  };
  root.addEventListener('input', onInput);
  let observer = null;
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          if (isRangeInput(record.target)) syncRangeFill(record.target);
          continue;
        }
        record.addedNodes.forEach(trackWithin);
      }
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['min', 'max', 'value'] });
  }
  return () => {
    root.removeEventListener('input', onInput);
    observer?.disconnect();
  };
}
