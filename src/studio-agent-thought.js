// What the agent is thinking, shown inside the label that hangs from its cursor: one surface that reads "[mascot] Name" and
// grows to hold one short line (partial) or a few lines (verbose) of the thought. The text is model output, so it only ever
// becomes text content, with its length bounded and its control characters removed.
import { registerStudioStyle } from './studio-registry.js';

export const THOUGHT_BUBBLE_MODES = Object.freeze(['partial', 'verbose', 'off']);
export const DEFAULT_THOUGHT_BUBBLE_MODE = 'partial';
export const THOUGHT_STATES = Object.freeze(['thinking', 'working', 'done', 'idle']);
export const PARTIAL_CHARACTERS = 32;
export const VERBOSE_CHARACTERS = 160;
// A model can stream far more than the label shows, so only the newest words are ever looked at.
export const MAXIMUM_THOUGHT_SOURCE_CHARACTERS = 4000;
export const THOUGHT_LINGER_MILLISECONDS = 4000;
// A stream of single words changes the line at most this often, so it reads instead of flickering.
export const THOUGHT_UPDATE_MILLISECONDS = 120;
const FADE_OUT_MILLISECONDS = 160;
const VIEWPORT_MARGIN_PIXELS = 8;
// The label hangs from the pointer: its left edge 18.7 px right of the tip (4 px clear of the arrow head), its top 15 px below.
export const LABEL_OFFSET_PIXELS = Object.freeze({ right: 18.7, left: 0.3, below: 15, above: 4 });
// The label's width in each mode is fixed, so the line does not jump while text streams. Heights are measured from the render: the name row and the line count times 17 px, plus 4 px above and below.
export const LABEL_SIZES = Object.freeze({ partial: { width: 232, height: 42 }, verbose: { width: 264, height: 76 } });
const NAME_ONLY_HEIGHT_PIXELS = 25;
const NAME_CHARACTER_PIXELS = 7;
const MARK_PIXELS = 22;
const LABEL_PADDING_PIXELS = 20;
const MAXIMUM_NAME_ONLY_WIDTH_PIXELS = 280;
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

function cutToTail(text, maximum) {
  if (text.length <= maximum) {
    return text;
  }
  const start = text.length - (maximum - 1);
  let tail = text.slice(start).replace(/^[\udc00-\udfff]/, '');
  const cutMidWord = text[start - 1] !== ' ';
  const firstSpace = tail.indexOf(' ');
  if (cutMidWord && firstSpace > 0) {
    tail = tail.slice(firstSpace + 1);
  }
  return `…${tail}`;
}

function lastClauseOf(text, maximum) {
  const sentences = text.split(/(?<=[.!?…])\s+/);
  const sentence = sentences[sentences.length - 1];
  if (sentence.length <= maximum) {
    return sentence;
  }
  const clauses = sentence.split(/(?<=[,;:])\s+/);
  const clause = clauses[clauses.length - 1];
  // A clause that has only just begun to stream is too short to read, so the whole sentence's tail shows instead.
  return clause.length >= 10 && clause.length <= maximum ? clause : sentence;
}

/** What a label in `mode` shows for `text`: the last sentence or clause cut to a line (partial), the newest words (verbose), or nothing. */
export function summarizeThought(text, mode) {
  const clean = cleanThoughtText(text);
  if (clean === '' || mode === 'off') {
    return '';
  }
  if (mode === 'verbose') {
    return cutToTail(clean, VERBOSE_CHARACTERS);
  }
  return cutToTail(lastClauseOf(clean, PARTIAL_CHARACTERS), PARTIAL_CHARACTERS);
}

/** The room a label needs: the thought's fixed size in `mode`, or the width of "[mascot] Name" with no thought. */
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
  return { horizontal, vertical, maximumWidth: Math.max(0, Math.min(width, Math.floor(room))) };
}

function createMark(documentReference) {
  const mark = documentReference.createElement('span');
  mark.className = 'crucible-studio-agent-thinking';
  for (let index = 0; index < 3; index += 1) {
    mark.append(documentReference.createElement('span'));
  }
  return mark;
}

/**
 * Creates the thought body that sits under the name in the label: a line of text, or the thinking mark while there are no
 * words yet. `readMode()` gives the setting, `isReducedMotion()` the motion preference, `onDismissed()` is called when the
 * thought has faded or its state ended it, and `onChange()` when the body appears or goes, because the label then resizes.
 */
export function createThoughtBody(documentReference, { readMode, isReducedMotion = () => false, onDismissed = () => {}, onChange = () => {} }) {
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-agent-thought';
  element.hidden = true;
  const lineElement = documentReference.createElement('span');
  lineElement.className = 'crucible-studio-agent-thought-line';
  const mark = createMark(documentReference);
  element.append(lineElement, mark);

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
      conceal();
    },
    dispose() {
      clearTimers();
    },
  };
}

registerStudioStyle(`
.crucible-studio-agent-cursor { --studio-agent-gap: var(--studio-space-4); }
.crucible-studio-agent-label {
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  inline-size: max-content;
  max-inline-size: var(--studio-agent-label-room, 280px);
  padding: var(--studio-space-4) var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font: 500 11.5px/17px var(--studio-font);
  pointer-events: none;
  interpolate-size: allow-keywords;
  transition: inline-size var(--studio-motion-base) var(--studio-ease-out);
}
.crucible-studio-agent-label[data-thought="partial"] { inline-size: 232px; }
.crucible-studio-agent-label[data-thought="verbose"] { inline-size: 264px; }
.crucible-studio-agent-cursor[data-label-side="right"] .crucible-studio-agent-label { inset-inline-start: calc(14.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-side="left"] .crucible-studio-agent-label { inset-inline-end: calc(100% - 3.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="below"] .crucible-studio-agent-label { inset-block-start: 15px; }
.crucible-studio-agent-cursor[data-label-vertical="above"] .crucible-studio-agent-label { inset-block-end: calc(100% + var(--studio-agent-gap)); }
.crucible-studio-agent-head { display: flex; align-items: center; gap: var(--studio-space-4); block-size: 17px; }
.crucible-studio-agent-mark { display: flex; flex: none; inline-size: 16px; block-size: 16px; }
.crucible-studio-agent-mark[hidden] { display: none; }
.crucible-studio-agent-cursor .crucible-studio-agent-mark svg,
.crucible-studio-agent-cursor .crucible-studio-agent-mark img {
  inline-size: 16px; block-size: 16px; fill: none; stroke: none; filter: none;
}
.crucible-studio-agent-name {
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border-radius: 0;
  background: none;
  box-shadow: none;
  color: var(--studio-text);
  font: 600 11.5px/17px var(--studio-font);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-agent-thought { display: block; }
.crucible-studio-agent-thought[hidden] { display: none; }
.crucible-studio-agent-thought-line { display: block; overflow: hidden; }
.crucible-studio-agent-thought[data-mode="partial"] .crucible-studio-agent-thought-line { white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio-agent-thought[data-mode="verbose"] .crucible-studio-agent-thought-line {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; white-space: normal; overflow-wrap: anywhere;
}
.crucible-studio-agent-thought[data-empty="true"] .crucible-studio-agent-thought-line { display: none; }
.crucible-studio-agent-thinking { display: flex; gap: var(--studio-space-4); align-items: center; block-size: 17px; }
.crucible-studio-agent-thinking[hidden] { display: none; }
.crucible-studio-agent-thinking > span { inline-size: 4px; block-size: 4px; border-radius: 50%; background: currentColor; opacity: 0.55; }
.crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-thought-in var(--studio-motion-base) var(--studio-ease-out); }
.crucible-studio-agent-thought[data-shown="false"] { opacity: 0; transition: opacity var(--studio-motion-fade) var(--studio-ease-out); }
@keyframes crucible-studio-agent-thought-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
@keyframes crucible-studio-agent-thinking-pulse {
  0%, 80%, 100% { opacity: 0.35; transform: translateY(0); }
  40% { opacity: 1; transform: translateY(-2px); }
}
@media (prefers-reduced-motion: no-preference) {
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-thinking > span {
    animation: crucible-studio-agent-thinking-pulse 1.1s var(--studio-ease-out) infinite;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-state="working"] .crucible-studio-agent-thinking > span { animation-duration: 0.7s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(2) { animation-delay: 0.14s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(3) { animation-delay: 0.28s; }
}
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-agent-label { transition: none; }
  .crucible-studio-agent-thought[data-shown="true"] { animation: none; }
}
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-label { transition: none; }
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="true"] { animation: none; }
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thinking > span { animation: none; }
`);
