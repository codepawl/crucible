// A floating bar over the viewport that a person can move: a grip of dots at its edge, dragged or nudged with the arrow
// keys, double-clicked to put the bar back. The bar keeps its place in the layout; only a `translate` offset is added on
// top of it, so every layout rule (docked, floating, compact) still decides where "home" is.

const STORAGE_PREFIX = 'crucible.studio.bar.';
// Two rows of three dots, the common handle shape that reads as "hold here to drag".
const GRIP_DOT_COUNT = 6;
const NUDGE_PIXELS = 8;
const BIG_NUDGE_PIXELS = 32;
const ARROW_DELTAS = Object.freeze({
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
});

const reclampers = new WeakMap();

/** Keeps every bar that floats inside `bounds` within it again: called when `bounds` changes size. */
export function reclampBars(bounds) {
  for (const reclamp of reclampers.get(bounds) ?? []) reclamp();
}

/** The browser's local store, or null where the page may not use it. */
export function browserStorage(documentReference) {
  try {
    return documentReference.defaultView?.localStorage ?? null;
  } catch {
    return null;
  }
}

function readStoredOffset(storage, storageKey) {
  try {
    const parsed = JSON.parse(storage?.getItem(storageKey) ?? 'null');
    if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) return { x: parsed.x, y: parsed.y };
  } catch {
    // A blocked or damaged store means the bar starts at home.
  }
  return { x: 0, y: 0 };
}

function writeStoredOffset(storage, storageKey, offset) {
  try {
    if (offset.x === 0 && offset.y === 0) storage?.removeItem(storageKey);
    else storage?.setItem(storageKey, JSON.stringify(offset));
  } catch {
    // The position is only remembered when the browser lets the page keep it.
  }
}

/**
 * Makes `bar` movable inside `bounds` and puts the grip in it as its first child. `key` names the remembered position,
 * `label` names the bar for the grip's accessible name, `axis` is 'column' for a bar that runs vertically.
 */
export function makeBarMovable({ bar, bounds, key, label, documentReference, storage = null, axis = 'row', onReclamp = null }) {
  const storageKey = `${STORAGE_PREFIX}${key}`;
  let offset = readStoredOffset(storage, storageKey);
  let drag = null;

  const grip = documentReference.createElement('div');
  grip.className = 'crucible-studio-bar-grip';
  grip.setAttribute('role', 'button');
  grip.setAttribute('tabindex', '0');
  grip.setAttribute('aria-label', `Move ${label}`);
  grip.setAttribute('title', 'Drag to move. Arrow keys nudge, double-click puts it back.');
  grip.dataset.axis = axis;
  for (let dotIndex = 0; dotIndex < GRIP_DOT_COUNT; dotIndex += 1) {
    const dot = documentReference.createElement('span');
    dot.className = 'crucible-studio-bar-grip-dot';
    grip.append(dot);
  }
  bar.prepend(grip);

  function apply() {
    if (offset.x === 0 && offset.y === 0) bar.style.translate = '';
    else bar.style.translate = `${offset.x}px ${offset.y}px`;
    bar.dataset.moved = String(offset.x !== 0 || offset.y !== 0);
  }

  // Keeps the whole bar inside the bounds. A bar that is not drawn (hidden, or in a layout that fixes it) has no size, so
  // its remembered offset waits until it is.
  function clampOffset(wanted) {
    const barBox = bar.getBoundingClientRect();
    const area = bounds.getBoundingClientRect();
    if (!barBox || !area || !(barBox.width > 0) || !(barBox.height > 0)) return wanted;
    const homeLeft = barBox.left - offset.x;
    const homeTop = barBox.top - offset.y;
    const clampAxis = (value, home, size, low, high) => Math.min(Math.max(value, low - home), Math.max(high - size - home, low - home));
    return {
      x: Math.round(clampAxis(wanted.x, homeLeft, barBox.width, area.left, area.right)),
      y: Math.round(clampAxis(wanted.y, homeTop, barBox.height, area.top, area.bottom)),
    };
  }

  function moveTo(wanted, { remember = true } = {}) {
    offset = clampOffset(wanted);
    apply();
    if (remember) writeStoredOffset(storage, storageKey, offset);
  }

  function reset() {
    offset = { x: 0, y: 0 };
    apply();
    writeStoredOffset(storage, storageKey, offset);
  }

  grip.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: { ...offset } };
    grip.setPointerCapture?.(event.pointerId);
    bar.dataset.dragging = 'true';
  });
  grip.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    moveTo({ x: drag.origin.x + event.clientX - drag.startX, y: drag.origin.y + event.clientY - drag.startY }, { remember: false });
  });
  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    delete bar.dataset.dragging;
    writeStoredOffset(storage, storageKey, offset);
  }
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);
  grip.addEventListener('dblclick', event => {
    event.preventDefault();
    reset();
  });
  grip.addEventListener('keydown', event => {
    const delta = ARROW_DELTAS[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? BIG_NUDGE_PIXELS : NUDGE_PIXELS;
    moveTo({ x: offset.x + delta[0] * step, y: offset.y + delta[1] * step });
  });
  // A key typed on the grip is the grip's own: the arrows move the bar, nothing reaches the shortcuts of the page.
  grip.addEventListener('keyup', event => event.stopPropagation());

  function reclamp() {
    moveTo(offset, { remember: false });
    onReclamp?.();
  }

  // The Studio's own size observer calls reclampBars(bounds), so a bar adds no observer of its own.
  if (!reclampers.has(bounds)) reclampers.set(bounds, new Set());
  reclampers.get(bounds).add(reclamp);

  apply();

  return {
    grip,
    get offset() {
      return { ...offset };
    },
    moveTo,
    reset,
    reclamp,
    dispose() {
      reclampers.get(bounds)?.delete(reclamp);
    },
  };
}

export const STUDIO_MOVABLE_BAR_CSS = `
.crucible-studio-bar-grip {
  flex: none;
  display: grid;
  grid-template-columns: repeat(2, 3px);
  grid-auto-rows: 3px;
  align-content: center;
  justify-content: center;
  gap: 2px;
  inline-size: 20px;
  align-self: stretch;
  /* The same corner as the buttons beside it, so its hover shape reads as one of them. */
  border-radius: 8px;
  color: var(--studio-muted);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.crucible-studio-bar-grip[data-axis="column"] {
  grid-template-columns: repeat(3, 3px);
  inline-size: auto;
  block-size: 20px;
}
/* A vertical bar spaces its groups apart; the grip belongs to the first group, 4px above it like the buttons inside one. */
.crucible-studio-toolbar > .crucible-studio-bar-grip { margin-block-end: -4px; }
.crucible-studio-bar-grip-dot {
  inline-size: 3px;
  block-size: 3px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.6;
}
.crucible-studio-bar-grip:hover,
.crucible-studio-bar-grip:focus-visible {
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
.crucible-studio-bar-grip:hover .crucible-studio-bar-grip-dot,
.crucible-studio-bar-grip:focus-visible .crucible-studio-bar-grip-dot { opacity: 1; }
.crucible-studio-bar-grip:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
[data-dragging="true"] > .crucible-studio-bar-grip { cursor: grabbing; }
`;
