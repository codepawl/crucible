// The thought bubble beside the agent cursor: what the agent is thinking, in one short line (partial), a few lines
// (verbose) or not at all (off). The text is model output, so it only ever becomes text content, with its length bounded
// and its control characters removed. The bubble is a child of the cursor, so it travels with it on the same glide.
import { registerStudioStyle } from './studio-registry.js';

export const THOUGHT_BUBBLE_MODES = Object.freeze(['partial', 'verbose', 'off']);
export const DEFAULT_THOUGHT_BUBBLE_MODE = 'partial';
export const THOUGHT_STATES = Object.freeze(['thinking', 'working', 'done', 'idle']);
export const PARTIAL_CHARACTERS = 32;
export const VERBOSE_CHARACTERS = 160;
// A model can stream far more than a bubble shows, so only the newest words are ever looked at.
export const MAXIMUM_THOUGHT_SOURCE_CHARACTERS = 4000;
export const THOUGHT_LINGER_MILLISECONDS = 4000;
// A stream of single words changes the bubble at most this often, so the line reads instead of flickering.
export const THOUGHT_UPDATE_MILLISECONDS = 120;
const FADE_OUT_MILLISECONDS = 160;
const VIEWPORT_MARGIN_PIXELS = 8;
// The clear space between the cursor tip and the bubble, as the studio-space-4 step of the styles below.
const BUBBLE_GAP_PIXELS = 4;
// The room each mode can take, with its widest and tallest case, used to choose the side before the text is measured.
const BUBBLE_SIZE = Object.freeze({ partial: { width: 240, height: 32 }, verbose: { width: 280, height: 76 } });
const ART_SIZE_PIXELS = 28;
const NAME_TAG_DROP_PIXELS = 52;
// The name tag starts 19 px right of the pointer origin.
const NAME_TAG_OFFSET_PIXELS = 19;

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

/** What a bubble in `mode` shows for `text`: the last sentence or clause cut to a line (partial), the newest words (verbose), or nothing. */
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

/**
 * Chooses the side of the cursor tip `point` ([x, y] in viewport pixels) that keeps a bubble in `mode` inside the
 * viewport. The bubble sits above and beside the tip; it goes left near the right edge and below near the top.
 */
export function chooseBubblePlacement(point, viewportWidth, viewportHeight, mode) {
  const size = BUBBLE_SIZE[mode] ?? BUBBLE_SIZE.partial;
  const [x, y] = point;
  const roomRight = viewportWidth - (x + ART_SIZE_PIXELS + BUBBLE_GAP_PIXELS) - VIEWPORT_MARGIN_PIXELS;
  const roomLeft = x - BUBBLE_GAP_PIXELS - VIEWPORT_MARGIN_PIXELS;
  const horizontal = roomRight >= size.width || roomRight >= roomLeft ? 'right' : 'left';
  const room = horizontal === 'right' ? roomRight : roomLeft;
  const roomAbove = y - BUBBLE_GAP_PIXELS - size.height - VIEWPORT_MARGIN_PIXELS;
  const roomBelow = viewportHeight - (y + NAME_TAG_DROP_PIXELS) - size.height - VIEWPORT_MARGIN_PIXELS;
  const vertical = roomAbove >= 0 || roomAbove >= roomBelow ? 'above' : 'below';
  return { horizontal, vertical, maximumWidth: Math.max(0, Math.min(size.width, Math.floor(room))) };
}

/**
 * Chooses the side of the cursor the agent name tag sits on so the tag stays inside the viewport: right of the tip, or left
 * of it near the right edge. `maximumWidth` is the room on that side, so a very long name is cut instead of leaving.
 */
export function chooseNameTagPlacement(x, viewportWidth, hasMascot) {
  const roomRight = viewportWidth - (hasMascot ? x : x + NAME_TAG_OFFSET_PIXELS) - VIEWPORT_MARGIN_PIXELS;
  const roomLeft = (hasMascot ? x + ART_SIZE_PIXELS : x) - VIEWPORT_MARGIN_PIXELS;
  const side = roomRight >= roomLeft ? 'right' : 'left';
  return { side, maximumWidth: Math.max(0, Math.floor(side === 'right' ? roomRight : roomLeft)) };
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
 * Creates the bubble. `readMode()` gives the setting, `isReducedMotion()` the motion preference, `onDismissed()` is called
 * when the bubble has faded or been hidden by its state. Returns the element to mount and the calls that drive it.
 */
export function createThoughtBubble(documentReference, { readMode, isReducedMotion = () => false, onDismissed = () => {} }) {
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-agent-thought';
  element.hidden = true;
  element.setAttribute('aria-hidden', 'true');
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
  let lastPlacement = '';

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
    element.hidden = true;
    delete element.dataset.shown;
    shownText = null;
    shownState = null;
  }

  function dismiss() {
    const wasLive = live;
    live = false;
    clearTimeout(updateTimer);
    clearTimeout(lingerTimer);
    updateTimer = null;
    lingerTimer = null;
    if (element.hidden) {
      conceal();
    } else if (isReducedMotion()) {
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
    if (element.hidden || element.dataset.shown !== 'true') {
      element.hidden = false;
      element.dataset.shown = 'true';
    }
    element.dataset.mode = mode;
    element.dataset.state = latest.state;
    element.dataset.empty = String(line === '');
    if (line !== shownText) {
      lineElement.textContent = line;
      shownText = line;
    }
    mark.hidden = !showsMark;
    shownState = latest.state;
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
    /** Takes the newest thought. Returns true when the bubble is, or is about to be, showing something. */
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
    /** Puts the bubble on the side of the cursor tip that fits: call it whenever the tip or the viewport size changes. */
    place(point, viewportWidth, viewportHeight) {
      const mode = readMode();
      const { horizontal, vertical, maximumWidth } = chooseBubblePlacement(point, viewportWidth, viewportHeight, mode);
      const key = `${horizontal}${vertical}${maximumWidth}${mode}`;
      if (key === lastPlacement) {
        return;
      }
      lastPlacement = key;
      element.dataset.side = horizontal;
      element.dataset.vertical = vertical;
      element.style.setProperty('--studio-agent-thought-room', `${maximumWidth}px`);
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
.crucible-studio-agent-cursor {
  --studio-agent-art-size: 20px;
  --studio-agent-thought-gap: var(--studio-space-4);
  --studio-agent-tag-gap: var(--studio-space-4);
  --studio-agent-tag-bottom: 34px;
}
.crucible-studio-agent-cursor[data-mascot] {
  --studio-agent-art-size: 28px;
  --studio-agent-thought-gap: calc(var(--studio-space-4) + var(--studio-space-4) / 2);
  --studio-agent-tag-bottom: calc(var(--studio-agent-art-size) + var(--studio-agent-tag-gap) + 19px);
}
.crucible-studio-agent-art { display: flex; flex: none; }
.crucible-studio-agent-cursor .crucible-studio-agent-art svg,
.crucible-studio-agent-cursor .crucible-studio-agent-art img {
  inline-size: var(--studio-agent-art-size); block-size: var(--studio-agent-art-size);
}
.crucible-studio-agent-cursor[data-mascot] .crucible-studio-agent-art svg {
  fill: none; stroke: none; filter: none;
}
.crucible-studio-agent-cursor .crucible-studio-agent-name {
  position: absolute;
  margin: 0;
  inset-block-start: 15px;
  inset-inline-start: calc(14.7px + var(--studio-agent-tag-gap));
  max-inline-size: var(--studio-agent-name-room, none);
  overflow: hidden;
  text-overflow: ellipsis;
}
.crucible-studio-agent-cursor[data-name-side="left"] .crucible-studio-agent-name {
  inset-inline-start: auto;
  inset-inline-end: calc(100% - 3.7px + var(--studio-agent-tag-gap));
  border-radius: 8px 3px 8px 8px;
}
.crucible-studio-agent-cursor[data-mascot] .crucible-studio-agent-name {
  inset-block-start: calc(var(--studio-agent-art-size) + var(--studio-agent-tag-gap));
  inset-inline-start: 0;
}
.crucible-studio-agent-cursor[data-mascot][data-name-side="left"] .crucible-studio-agent-name {
  inset-inline-start: auto;
  inset-inline-end: 0;
}
.crucible-studio-agent-thought {
  position: absolute;
  z-index: 1;
  inline-size: max-content;
  max-inline-size: var(--studio-agent-thought-room, 240px);
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-agent-color, var(--studio-accent));
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font: 500 11.5px/1.4 var(--studio-font);
  pointer-events: none;
  transform-origin: var(--studio-agent-thought-origin, 0 100%);
}
.crucible-studio-agent-thought[hidden] { display: none; }
.crucible-studio-agent-thought[data-side="right"] { inset-inline-start: calc(var(--studio-agent-art-size) + var(--studio-agent-thought-gap)); --studio-agent-thought-origin: 0 100%; }
.crucible-studio-agent-thought[data-side="left"] { inset-inline-end: calc(100% + var(--studio-agent-thought-gap)); --studio-agent-thought-origin: 100% 100%; }
.crucible-studio-agent-thought[data-vertical="above"] { inset-block-end: calc(100% + var(--studio-agent-thought-gap)); }
.crucible-studio-agent-thought[data-vertical="below"] { inset-block-start: calc(var(--studio-agent-tag-bottom) + var(--studio-agent-thought-gap)); }
.crucible-studio-agent-thought[data-side="right"][data-vertical="above"] { border-end-start-radius: var(--studio-space-4); }
.crucible-studio-agent-thought[data-side="left"][data-vertical="above"] { border-end-end-radius: var(--studio-space-4); }
.crucible-studio-agent-thought[data-side="right"][data-vertical="below"] { border-start-start-radius: var(--studio-space-4); --studio-agent-thought-origin: 0 0; }
.crucible-studio-agent-thought[data-side="left"][data-vertical="below"] { border-start-end-radius: var(--studio-space-4); --studio-agent-thought-origin: 100% 0; }
.crucible-studio-agent-thought-line { display: block; overflow: hidden; }
.crucible-studio-agent-thought[data-mode="partial"] .crucible-studio-agent-thought-line { white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio-agent-thought[data-mode="verbose"] .crucible-studio-agent-thought-line {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; white-space: normal; overflow-wrap: anywhere;
}
.crucible-studio-agent-thought[data-empty="true"] .crucible-studio-agent-thought-line { display: none; }
.crucible-studio-agent-thinking { display: inline-flex; gap: var(--studio-space-4); align-items: center; block-size: 16px; }
.crucible-studio-agent-thinking[hidden] { display: none; }
.crucible-studio-agent-thinking > span { inline-size: 4px; block-size: 4px; border-radius: 50%; background: currentColor; opacity: 0.55; }
.crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-thought-in var(--studio-motion-base) var(--studio-ease-out); }
.crucible-studio-agent-thought[data-shown="false"] { opacity: 0; transition: opacity var(--studio-motion-fade) var(--studio-ease-out); }
@keyframes crucible-studio-agent-thought-in {
  from { opacity: 0; transform: translateY(4px) scale(0.96); }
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
  .crucible-studio-agent-thought[data-shown="true"] { animation: none; }
}
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="true"] { animation: none; }
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thinking > span { animation: none; }
`);
