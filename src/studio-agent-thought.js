// What the agent is thinking, drawn as one small translucent rounded box under the name label that hangs from its cursor,
// holding one short line (partial) or two lines (verbose) of the thought, or three dots while there are no words yet. The text is
// model output, so it only ever becomes text content, with its length bounded and its control characters removed.
import { registerStudioStyle } from './studio-registry.js';

export const THOUGHT_BUBBLE_MODES = Object.freeze(['partial', 'verbose', 'off']);
export const DEFAULT_THOUGHT_BUBBLE_MODE = 'partial';
export const THOUGHT_STATES = Object.freeze(['thinking', 'working', 'done', 'idle']);
export const PARTIAL_CHARACTERS = 32;
export const VERBOSE_CHARACTERS = 72;
// A model can stream far more than the label shows, so only the newest words are ever looked at.
export const MAXIMUM_THOUGHT_SOURCE_CHARACTERS = 4000;
export const THOUGHT_LINGER_MILLISECONDS = 4000;
// A stream of single words changes the line at most this often, so it reads instead of flickering.
export const THOUGHT_UPDATE_MILLISECONDS = 120;
const FADE_OUT_MILLISECONDS = 100;
const VIEWPORT_MARGIN_PIXELS = 8;
// The label hangs from the pointer: its left edge 18.7 px right of the tip (4 px clear of the arrow head), its top 15 px below.
export const LABEL_OFFSET_PIXELS = Object.freeze({ right: 18.7, left: 0.3, below: 15, above: 4 });
// The room the name label and its thought box need together. The box is never wider than this, so the line does not jump while
// text streams. Heights are measured from the render: the name label (20 px), the gap (3 px) and the box (the line count times
// 14 px, plus 3 px of padding above and below).
export const NAME_ONLY_HEIGHT_PIXELS = 20;
export const THOUGHT_GAP_PIXELS = 3;
export const THOUGHT_LINE_PIXELS = 14;
export const THOUGHT_PADDING_PIXELS = 6;
// The small x that dismisses the cursor sits just outside the trailing edge of the name label; the group keeps room for it.
export const DISMISS_BUTTON_PIXELS = 20;
export const LABEL_SIZES = Object.freeze({
  partial: { width: 180, height: NAME_ONLY_HEIGHT_PIXELS + THOUGHT_GAP_PIXELS + THOUGHT_LINE_PIXELS + THOUGHT_PADDING_PIXELS },
  verbose: { width: 200, height: NAME_ONLY_HEIGHT_PIXELS + THOUGHT_GAP_PIXELS + 2 * THOUGHT_LINE_PIXELS + THOUGHT_PADDING_PIXELS },
});
const NAME_CHARACTER_PIXELS = 6.5;
const MARK_PIXELS = 18;
const LABEL_PADDING_PIXELS = 12;
export const MAXIMUM_NAME_ONLY_WIDTH_PIXELS = 280;
// Studio's toasts sit along the top of the viewport; a label keeps clear of them when it can.
const TOAST_CLEARANCE_PIXELS = 56;

// C0 and C1 controls, line and paragraph separators, zero width and direction override characters, and the byte order mark.
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** Model text made safe to show: tail-bounded, controls turned to spaces, whitespace collapsed. Anything but a string is empty. */
export function cleanThoughtText(text) {
  if (typeof text !== 'string') {
    return '';
  }
  return text
    .slice(-MAXIMUM_THOUGHT_SOURCE_CHARACTERS)
    .replace(/^[\udc00-\udfff]/, '')
    .replace(UNSAFE_CHARACTERS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A cut in the middle of a word reads as a fault, so the head ends at the last whole word unless that would lose over half of it.
function wholeWordsOf(head, text) {
  const cutsInsideWord = /\S/.test(text.charAt(head.length)) && /\S$/.test(head);
  if (!cutsInsideWord) {
    return head;
  }
  const lastSpace = head.lastIndexOf(' ');
  if (lastSpace < head.length / 2) {
    return head;
  }
  return head.slice(0, lastSpace).replace(/[,;:]$/, '');
}

// The start of the sentence stays, because the bubble says what the agent is doing now; only the end is cut, with an ellipsis.
function cutToHead(text, maximum) {
  if (text.length <= maximum) {
    return text;
  }
  const head = text.slice(0, maximum - 1).replace(/[\ud800-\udbff]$/, '').trimEnd();
  return `${wholeWordsOf(head, text)}…`;
}

// The newest whole sentences that fit in `maximum`, so a long stream shows its latest sentence from its first word.
function newestSentencesOf(text, maximum) {
  const sentences = text.split(/(?<=[.!?…])\s+/);
  let start = sentences.length;
  let length = 0;
  while (start > 0) {
    const next = length + sentences[start - 1].length + (length > 0 ? 1 : 0);
    if (next > maximum) {
      break;
    }
    length = next;
    start -= 1;
  }
  return start === sentences.length ? sentences[sentences.length - 1] : sentences.slice(start).join(' ');
}

function lastClauseOf(text, maximum) {
  const sentences = text.split(/(?<=[.!?…])\s+/);
  const sentence = sentences[sentences.length - 1];
  if (sentence.length <= maximum) {
    return sentence;
  }
  const clauses = sentence.split(/(?<=[,;:])\s+/);
  const clause = clauses[clauses.length - 1];
  // A clause that has only just begun to stream is too short to read, so the whole sentence shows instead.
  return clause.length >= 10 && clause.length <= maximum ? clause : sentence;
}

/** What a label in `mode` shows for `text`: the last sentence or clause cut to a line (partial), the newest sentences (verbose), or nothing. A cut keeps the start and ends with an ellipsis. */
export function summarizeThought(text, mode) {
  const clean = cleanThoughtText(text);
  if (clean === '' || mode === 'off') {
    return '';
  }
  if (mode === 'verbose') {
    return cutToHead(newestSentencesOf(clean, VERBOSE_CHARACTERS), VERBOSE_CHARACTERS);
  }
  return cutToHead(lastClauseOf(clean, PARTIAL_CHARACTERS), PARTIAL_CHARACTERS);
}

/** The room the name label and its cloud need: the group's fixed size in `mode`, or the width of "[mascot] Name" with no thought. */
export function labelSizeFor({ mode, nameLength, hasMark }) {
  if (mode && LABEL_SIZES[mode]) {
    return LABEL_SIZES[mode];
  }
  const width = nameLength * NAME_CHARACTER_PIXELS + (hasMark ? MARK_PIXELS : 0) + LABEL_PADDING_PIXELS;
  return { width: Math.min(width, MAXIMUM_NAME_ONLY_WIDTH_PIXELS), height: NAME_ONLY_HEIGHT_PIXELS };
}

function overlapArea(first, second) {
  if (!second) {
    return 0;
  }
  const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
  return width > 0 && height > 0 ? width * height : 0;
}

const PLACEMENT_ORDER = Object.freeze([['right', 'below'], ['left', 'below'], ['right', 'above'], ['left', 'above']]);

function labelRect([x, y], horizontal, vertical, { width, height }) {
  const left = horizontal === 'right' ? x + LABEL_OFFSET_PIXELS.right : x - LABEL_OFFSET_PIXELS.left - width;
  const top = vertical === 'below' ? y + LABEL_OFFSET_PIXELS.below : y - LABEL_OFFSET_PIXELS.above - height;
  return { left, top, right: left + width, bottom: top + height };
}

/**
 * Chooses the side of the cursor tip `point` ([x, y] in viewport pixels) where the whole label goes: right or left of the
 * tip, below or above it. The label stays inside the viewport, keeps off `avoid` (the bounds of the object the cursor
 * works on, as { left, top, right, bottom }) and clear of the toast area at the top, in that order of importance.
 * `maximumWidth` is the room on the chosen side, so a very long name is cut instead of leaving the viewport.
 */
export function chooseLabelPlacement(point, viewportWidth, viewportHeight, { width, height, avoid = null }) {
  let best = null;
  for (const [horizontal, vertical] of PLACEMENT_ORDER) {
    const rect = labelRect(point, horizontal, vertical, { width, height });
    const inside = rect.left >= VIEWPORT_MARGIN_PIXELS && rect.right <= viewportWidth - VIEWPORT_MARGIN_PIXELS
      && rect.top >= VIEWPORT_MARGIN_PIXELS && rect.bottom <= viewportHeight - VIEWPORT_MARGIN_PIXELS;
    if (!inside) {
      continue;
    }
    const toastPenalty = rect.top < TOAST_CLEARANCE_PIXELS ? 1e6 : 0;
    const score = overlapArea(rect, avoid) + toastPenalty;
    if (best === null || score < best.score) {
      best = { horizontal, vertical, score };
    }
  }
  const roomRight = viewportWidth - (point[0] + LABEL_OFFSET_PIXELS.right) - VIEWPORT_MARGIN_PIXELS;
  const roomLeft = point[0] - LABEL_OFFSET_PIXELS.left - VIEWPORT_MARGIN_PIXELS;
  const horizontal = best?.horizontal ?? (roomRight >= roomLeft ? 'right' : 'left');
  const roomBelow = viewportHeight - (point[1] + LABEL_OFFSET_PIXELS.below) - height - VIEWPORT_MARGIN_PIXELS;
  const vertical = best?.vertical ?? (roomBelow >= 0 ? 'below' : 'above');
  const room = horizontal === 'right' ? roomRight : roomLeft;
  const availableWidth = Math.max(0, Math.floor(room));
  return { horizontal, vertical, maximumWidth: Math.min(width, availableWidth), availableWidth };
}

function createDots(documentReference) {
  const dots = documentReference.createElement('span');
  dots.className = 'crucible-studio-agent-thinking';
  for (let index = 0; index < 3; index += 1) {
    dots.append(documentReference.createElement('span'));
  }
  return dots;
}

/**
 * Creates the thought box that sits under the name label: a line of text, or three dots while there are no words yet, in one
 * small rounded box (the element's only child). `readMode()` gives the setting, `isReducedMotion()` the motion preference,
 * `onDismissed()` is called when the thought has faded or its state ended it, and `onChange()` when the box appears or goes,
 * because the label then resizes. `suppress()` hides the box at once (the person is editing) until `release()`.
 */
export function createThoughtBody(documentReference, { readMode, isReducedMotion = () => false, onDismissed = () => {}, onChange = () => {} }) {
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-agent-thought';
  element.hidden = true;
  const lineElement = documentReference.createElement('span');
  lineElement.className = 'crucible-studio-agent-thought-line';
  const mark = createDots(documentReference);
  const box = documentReference.createElement('div');
  box.className = 'crucible-studio-agent-thought-box';
  box.append(lineElement, mark);
  element.append(box);

  let latest = { text: '', state: 'idle' };
  let shownText = null;
  let shownState = null;
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  let updateTimer = null;
  let lingerTimer = null;
  let hideTimer = null;
  let live = false;

  function clearTimers() {
    clearTimeout(updateTimer);
    clearTimeout(lingerTimer);
    clearTimeout(hideTimer);
    updateTimer = null;
    lingerTimer = null;
    hideTimer = null;
  }

  function conceal() {
    clearTimeout(hideTimer);
    hideTimer = null;
    const wasShown = !element.hidden;
    element.hidden = true;
    delete element.dataset.shown;
    shownText = null;
    shownState = null;
    if (wasShown) {
      onChange();
    }
  }

  function dismiss() {
    const wasLive = live;
    live = false;
    clearTimeout(updateTimer);
    clearTimeout(lingerTimer);
    updateTimer = null;
    lingerTimer = null;
    if (element.hidden || isReducedMotion()) {
      conceal();
    } else {
      element.dataset.shown = 'false';
      clearTimeout(hideTimer);
      hideTimer = setTimeout(conceal, FADE_OUT_MILLISECONDS);
    }
    if (wasLive) {
      onDismissed();
    }
  }

  function startLinger() {
    clearTimeout(lingerTimer);
    lingerTimer = setTimeout(dismiss, THOUGHT_LINGER_MILLISECONDS);
  }

  function render() {
    updateTimer = null;
    lastRenderAt = Date.now();
    const mode = readMode();
    const line = summarizeThought(latest.text, mode);
    const showsMark = line === '' && (latest.state === 'thinking' || latest.state === 'working');
    if (mode === 'off' || latest.state === 'idle' || (line === '' && !showsMark)) {
      dismiss();
      return;
    }
    clearTimeout(hideTimer);
    hideTimer = null;
    const appears = element.hidden;
    element.hidden = false;
    element.dataset.shown = 'true';
    element.dataset.mode = mode;
    element.dataset.state = latest.state;
    element.dataset.empty = String(line === '');
    if (line !== shownText) {
      lineElement.textContent = line;
      // The new words fade in over the old ones with a tiny squish of the box; it never blocks the next state.
      if (shownText !== null && line !== '' && !isReducedMotion() && typeof lineElement.animate === 'function') {
        lineElement.animate([{ opacity: 0.15 }, { opacity: 1 }], { duration: 140, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        if (typeof box.animate === 'function') {
          box.animate([{ transform: 'scaleY(0.94)' }, { transform: 'none' }], { duration: 120, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
        }
      }
      shownText = line;
    }
    mark.hidden = !showsMark;
    shownState = latest.state;
    if (appears) {
      onChange();
    }
  }

  function schedule() {
    const wait = THOUGHT_UPDATE_MILLISECONDS - (Date.now() - lastRenderAt);
    if (isReducedMotion() || wait <= 0 || latest.state !== shownState) {
      clearTimeout(updateTimer);
      render();
    } else if (updateTimer === null) {
      updateTimer = setTimeout(render, wait);
    }
  }

  return {
    element,
    get live() {
      return live;
    },
    get shown() {
      return !element.hidden;
    },
    get suppressed() {
      return element.dataset.suppressed === 'true';
    },
    /** Takes the newest thought. Returns true when the body is, or is about to be, showing something. */
    setThought({ text = '', state = 'thinking' } = {}) {
      if (!THOUGHT_STATES.includes(state)) {
        throw new TypeError(`The thought state must be one of ${THOUGHT_STATES.join(', ')}, not ${JSON.stringify(state)}.`);
      }
      const cleaned = cleanThoughtText(text);
      const changed = cleaned !== latest.text || state !== latest.state;
      latest = { text: cleaned, state };
      if (readMode() === 'off' || state === 'idle') {
        dismiss();
        return false;
      }
      live = true;
      if (changed || element.hidden) {
        schedule();
        startLinger();
      }
      return live;
    },
    /** Hides the box at once so it never covers what the person is editing; the label stays. Text keeps arriving unseen. */
    suppress() {
      element.dataset.suppressed = 'true';
    },
    /** Lets the box show again, with whatever the agent thinks now. */
    release() {
      delete element.dataset.suppressed;
    },
    /** Draws the current thought again, for a changed mode. */
    refresh() {
      if (live) {
        render();
      }
    },
    hide() {
      live = false;
      clearTimers();
      latest = { text: '', state: 'idle' };
      delete element.dataset.suppressed;
      conceal();
    },
    dispose() {
      clearTimers();
    },
  };
}

// One flat box: the panel colour at 86 percent (78 for the x), so the scene shows through a little, and a hairline of the text colour so it
// still reads over an object of the same lightness. No blur, no shadow.
const BOX_FILL = 'color-mix(in srgb, var(--studio-panel) 78%, transparent)';
const THOUGHT_FILL = 'color-mix(in srgb, var(--studio-panel) 86%, transparent)';
const BOX_RING = 'color-mix(in srgb, var(--studio-text) 16%, transparent)';
const THOUGHT_TEXT = 'color-mix(in srgb, var(--studio-text) 82%, transparent)';

registerStudioStyle(`
.crucible-studio-agent-cursor { --studio-agent-gap: var(--studio-space-4); --studio-agent-label-height: 20px; --studio-agent-thought-gap: 3px; }
.crucible-studio-agent-label {
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  inline-size: max-content;
  max-inline-size: var(--studio-agent-label-room, 280px);
  padding: 2px 6px;
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font: 500 11px/16px var(--studio-font);
  pointer-events: none;
  interpolate-size: allow-keywords;
  transition: inline-size var(--studio-motion-base) var(--studio-ease-out);
}
.crucible-studio-agent-cursor[data-label-side="right"] .crucible-studio-agent-label { inset-inline-start: calc(14.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-side="left"] .crucible-studio-agent-label { inset-inline-end: calc(100% - 3.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="below"] .crucible-studio-agent-label { inset-block-start: 15px; }
.crucible-studio-agent-cursor[data-label-vertical="above"] .crucible-studio-agent-label { inset-block-end: calc(100% + var(--studio-agent-gap)); }
.crucible-studio-agent-head { display: flex; align-items: center; gap: var(--studio-space-4); block-size: 16px; }
.crucible-studio-agent-mark { display: flex; flex: none; inline-size: 14px; block-size: 14px; }
.crucible-studio-agent-mark[hidden] { display: none; }
.crucible-studio-agent-cursor .crucible-studio-agent-mark svg,
.crucible-studio-agent-cursor .crucible-studio-agent-mark img {
  inline-size: 14px; block-size: 14px; fill: none; stroke: none; filter: none;
}
.crucible-studio-agent-name {
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border-radius: 0;
  background: none;
  box-shadow: none;
  color: var(--studio-text);
  font: 600 11px/16px var(--studio-font);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio .crucible-studio-agent-dismiss {
  position: absolute;
  inset-block-start: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  inline-size: 20px;
  block-size: 20px;
  min-inline-size: 0;
  min-block-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--studio-radius-control);
  background: ${BOX_FILL};
  color: var(--studio-text);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--studio-motion-fade) var(--studio-ease-out);
}
.crucible-studio-agent-dismiss svg { inline-size: 8px; block-size: 8px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; pointer-events: none; }
.crucible-studio-agent-cursor[data-label-side="right"] .crucible-studio-agent-dismiss { inset-inline-start: calc(100% + 2px); }
.crucible-studio-agent-cursor[data-label-side="left"] .crucible-studio-agent-dismiss { inset-inline-end: calc(100% + 2px); }
/* Only the x takes the pointer, and only while the group is hovered or the x has focus; the label, the thought and the pointer let every drag and pick through. */
.crucible-studio-agent-cursor[data-hover="true"] .crucible-studio-agent-dismiss,
.crucible-studio-agent-dismiss:focus-visible { opacity: 1; pointer-events: auto; }
.crucible-studio-agent-dismiss:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: 0; }
@media (hover: hover) and (pointer: fine) {
  .crucible-studio-agent-dismiss:hover { background: var(--studio-panel); }
}
.crucible-studio-agent-thought {
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  inline-size: max-content;
  pointer-events: none;
}
.crucible-studio-agent-thought[hidden] { display: none; }
.crucible-studio-agent-thought[data-mode="partial"] { max-inline-size: min(var(--studio-agent-label-room, 180px), 180px); }
.crucible-studio-agent-thought[data-mode="verbose"] { max-inline-size: min(var(--studio-agent-label-room, 200px), 200px); }
.crucible-studio-agent-thought-box {
  box-sizing: border-box;
  padding: 3px 7px;
  border-radius: var(--studio-radius-control);
  background: ${THOUGHT_FILL};
  outline: 1px solid ${BOX_RING};
  color: ${THOUGHT_TEXT};
  font: italic 500 11px/14px var(--studio-font);
}
.crucible-studio-agent-cursor[data-label-side="right"] .crucible-studio-agent-thought { inset-inline-start: calc(14.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-side="left"] .crucible-studio-agent-thought { inset-inline-end: calc(100% - 3.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="below"] .crucible-studio-agent-thought { inset-block-start: calc(15px + var(--studio-agent-label-height) + var(--studio-agent-thought-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="above"] .crucible-studio-agent-thought { inset-block-end: calc(100% + var(--studio-agent-gap) + var(--studio-agent-label-height) + var(--studio-agent-thought-gap)); }
.crucible-studio-agent-cursor[data-label-side="right"][data-label-vertical="below"] .crucible-studio-agent-thought-box { transform-origin: 0 0; }
.crucible-studio-agent-cursor[data-label-side="right"][data-label-vertical="above"] .crucible-studio-agent-thought-box { transform-origin: 0 100%; }
.crucible-studio-agent-cursor[data-label-side="left"][data-label-vertical="below"] .crucible-studio-agent-thought-box { transform-origin: 100% 0; }
.crucible-studio-agent-cursor[data-label-side="left"][data-label-vertical="above"] .crucible-studio-agent-thought-box { transform-origin: 100% 100%; }
.crucible-studio-agent-thought-line { display: block; overflow: hidden; padding-inline-end: 2px; }
.crucible-studio-agent-thought[data-mode="partial"] .crucible-studio-agent-thought-line { white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio-agent-thought[data-mode="verbose"] .crucible-studio-agent-thought-line {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal; overflow-wrap: anywhere;
}
.crucible-studio-agent-thought[data-empty="true"] .crucible-studio-agent-thought-line { display: none; }
.crucible-studio-agent-thinking { display: flex; gap: 4px; align-items: center; justify-content: center; block-size: 14px; }
.crucible-studio-agent-thinking[hidden] { display: none; }
.crucible-studio-agent-thinking > span { inline-size: 4px; block-size: 4px; border-radius: 50%; background: currentColor; }
.crucible-studio-agent-thought[data-shown="false"] { opacity: 0; transform: translateY(4px); transition: opacity 100ms var(--studio-ease-out), transform 100ms var(--studio-ease-out); }
/* Suppressed while the person edits: out at once, the label stays. */
.crucible-studio-agent-thought[data-suppressed="true"] { opacity: 0; transition: opacity 100ms var(--studio-ease-out); }
@keyframes crucible-studio-agent-thought-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@keyframes crucible-studio-agent-thought-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes crucible-studio-agent-dot {
  0%, 60%, 100% { transform: translateY(0); }
  30% { transform: translateY(-2px); }
}
@keyframes crucible-studio-agent-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-2px); } }
@keyframes crucible-studio-agent-tilt { from { transform: rotate(-6deg); } to { transform: rotate(6deg); } }
@keyframes crucible-studio-agent-wiggle {
  0%, 50%, 100% { transform: rotate(0); }
  10%, 30% { transform: translateX(-1px) rotate(-4deg); }
  20%, 40% { transform: translateX(1px) rotate(4deg); }
}
@keyframes crucible-studio-agent-hop { 0%, 100% { transform: translateY(0); } 40% { transform: translateY(-4px); } }
.crucible-studio-agent-mark { transform-origin: 50% 100%; }
@media (prefers-reduced-motion: no-preference) {
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] {
    animation: crucible-studio-agent-thought-in 140ms var(--studio-ease-out) backwards;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-thinking > span {
    animation: crucible-studio-agent-dot 1.2s var(--studio-ease-out) infinite;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-state="working"] .crucible-studio-agent-thinking > span { animation-duration: 0.7s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(2) { animation-delay: 0.16s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(3) { animation-delay: 0.32s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-idle { animation: crucible-studio-agent-bob 3.2s ease-in-out infinite; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-thinking { animation: crucible-studio-agent-tilt 1.8s ease-in-out infinite alternate; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-working { animation: crucible-studio-agent-wiggle 1.4s ease-in-out infinite; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-done { animation: crucible-studio-agent-hop 360ms var(--studio-ease-out) 1; }
}
/* Reduced motion: the box appears and goes with a plain opacity change, and nothing loops. */
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-agent-label { transition: none; }
  .crucible-studio-agent-dismiss { transition: none; }
  .crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-thought-fade var(--studio-motion-fade) linear; }
  .crucible-studio-agent-thought[data-shown="false"] { transform: none; transition: opacity var(--studio-motion-fade) linear; }
}
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-label,
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-dismiss { transition: none; }
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-thought-fade var(--studio-motion-fade) linear; }
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="false"] { transform: none; transition: opacity var(--studio-motion-fade) linear; }
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thinking > span,
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thought,
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-mark { animation: none; }
`);
