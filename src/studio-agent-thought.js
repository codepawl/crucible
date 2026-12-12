// What the agent is thinking, drawn as a thought cloud beside the name label that hangs from its cursor: a soft shape with
// three graduated puffs trailing from the mascot, holding one short line (partial) or a few lines (verbose) of the thought. The text is model output, so it only ever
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
const SHAPE_RETRIES = 8;
const SHAPE_RETRY_MILLISECONDS = 50;
const VIEWPORT_MARGIN_PIXELS = 8;
// The label hangs from the pointer: its left edge 18.7 px right of the tip (4 px clear of the arrow head), its top 15 px below.
export const LABEL_OFFSET_PIXELS = Object.freeze({ right: 18.7, left: 0.3, below: 15, above: 4 });
// The room the name label and its cloud need together. The cloud is never wider than this, so the line does not jump while
// text streams. Heights are measured from the render: the name label (25 px), the gap that holds the three puffs (28 px) and
// the cloud (the line count times 17 px, plus the room its round lobes need above and below the text).
export const NAME_ONLY_HEIGHT_PIXELS = 25;
export const CLOUD_GAP_PIXELS = 28;
export const CLOUD_LINE_PIXELS = 17;
export const CLOUD_PADDING_PIXELS = 18;
export const CLOUD_VERBOSE_PADDING_PIXELS = 22;
export const LABEL_SIZES = Object.freeze({
  partial: { width: 232, height: NAME_ONLY_HEIGHT_PIXELS + CLOUD_GAP_PIXELS + CLOUD_LINE_PIXELS + CLOUD_PADDING_PIXELS },
  verbose: { width: 264, height: NAME_ONLY_HEIGHT_PIXELS + CLOUD_GAP_PIXELS + 3 * CLOUD_LINE_PIXELS + CLOUD_VERBOSE_PADDING_PIXELS },
});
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

// Lobe radius follows the cloud height: about a third of it. Neighbouring lobes overlap by about a quarter of their width.
export const CLOUD_LOBE_PIXELS = Object.freeze({ partial: 12, verbose: 18 });
const LOBE_PITCH_RATIO = 1.5;

/**
 * The circles that make a thought cloud of `width` by `height` pixels: round lobes of one radius along the top and bottom
 * edges, down the sides and in the corners, spaced evenly so the first and last sit in the corners, plus the rectangle
 * between them. The outline is the union of the circles, so it reads as one scalloped cloud at any text size.
 */
export function cloudShape(width, height, radius) {
  const lobes = [];
  const edge = radius + 1;
  const spanX = width - 2 * edge;
  const spanY = height - 2 * edge;
  if (!(spanX >= 0 && spanY >= 0 && radius > 0)) {
    return { lobes, core: null };
  }
  const columns = Math.max(1, Math.round(spanX / (radius * LOBE_PITCH_RATIO)));
  for (let index = 0; index <= columns; index += 1) {
    const x = edge + (spanX * index) / columns;
    lobes.push([x, edge], [x, height - edge]);
  }
  const rows = Math.round(spanY / (radius * LOBE_PITCH_RATIO));
  for (let index = 1; index < rows; index += 1) {
    const y = edge + (spanY * index) / rows;
    lobes.push([edge, y], [width - edge, y]);
  }
  return { lobes, core: { x: edge, y: edge, width: spanX, height: spanY } };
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
  return { horizontal, vertical, maximumWidth: Math.max(0, Math.min(width, Math.floor(room))) };
}

function createPuff(documentReference, size) {
  const puff = documentReference.createElement('span');
  puff.className = `crucible-studio-agent-puff crucible-studio-agent-puff-${size}`;
  return puff;
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function createCloudShape(documentReference) {
  if (typeof documentReference.createElementNS !== 'function') {
    return null;
  }
  const svg = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('class', 'crucible-studio-agent-cloud-shape');
  svg.setAttribute('aria-hidden', 'true');
  const ring = documentReference.createElementNS(SVG_NAMESPACE, 'g');
  ring.setAttribute('class', 'crucible-studio-agent-cloud-ring');
  const fill = documentReference.createElementNS(SVG_NAMESPACE, 'g');
  fill.setAttribute('class', 'crucible-studio-agent-cloud-fill');
  svg.append(ring, fill);
  return { svg, ring, fill };
}

function drawCloudShape(shape, width, height, radius) {
  const { lobes, core } = cloudShape(width, height, radius);
  const documentReference = shape.svg.ownerDocument;
  shape.ring.replaceChildren();
  shape.fill.replaceChildren();
  shape.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  for (const [x, y] of lobes) {
    for (const [group, size] of [[shape.ring, radius + 1], [shape.fill, radius]]) {
      const circle = documentReference.createElementNS(SVG_NAMESPACE, 'circle');
      circle.setAttribute('cx', x.toFixed(2));
      circle.setAttribute('cy', y.toFixed(2));
      circle.setAttribute('r', String(size));
      group.append(circle);
    }
  }
  if (core) {
    const rectangle = documentReference.createElementNS(SVG_NAMESPACE, 'rect');
    for (const [name, value] of [['x', core.x], ['y', core.y], ['width', core.width], ['height', core.height]]) {
      rectangle.setAttribute(name, value.toFixed(2));
    }
    shape.fill.append(rectangle);
  }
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
 * Creates the thought cloud that floats beside the name label: a line of text, or the thinking mark while there are no
 * words yet, inside a cloud body, and three puffs that trail from the mascot (the last three children). `readMode()` gives the setting, `isReducedMotion()` the motion preference, `onDismissed()` is called when the
 * thought has faded or its state ended it, and `onChange()` when the body appears or goes, because the label then resizes.
 */
export function createThoughtBody(documentReference, { readMode, isReducedMotion = () => false, onDismissed = () => {}, onChange = () => {} }) {
  const element = documentReference.createElement('div');
  element.className = 'crucible-studio-agent-thought';
  element.hidden = true;
  const lineElement = documentReference.createElement('span');
  lineElement.className = 'crucible-studio-agent-thought-line';
  const mark = createMark(documentReference);
  // The cloud body carries the fill, the lobes and the entry animation; the puffs sit beside it so they can pop in before it.
  const cloud = documentReference.createElement('div');
  cloud.className = 'crucible-studio-agent-cloud';
  const shape = createCloudShape(documentReference);
  cloud.append(lineElement, mark, ...(shape ? [shape.svg] : []));
  element.append(cloud, createPuff(documentReference, 'small'), createPuff(documentReference, 'medium'), createPuff(documentReference, 'large'));

  let latest = { text: '', state: 'idle' };
  let shownText = null;
  let shownState = null;
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  let updateTimer = null;
  let lingerTimer = null;
  let hideTimer = null;
  let live = false;
  let shapeTimer = null;
  // The shape follows the measured box, so it is drawn when the text, the mode or the size changes and never per frame.
  function redrawShape(attempt = 0) {
    clearTimeout(shapeTimer);
    shapeTimer = null;
    const width = cloud.offsetWidth;
    const height = cloud.offsetHeight;
    if (!shape || !(width > 0 && height > 0)) {
      // The cursor may still be hidden or not laid out: try again a few times, then leave the box plain.
      if (shape && !element.hidden && attempt < SHAPE_RETRIES) {
        shapeTimer = setTimeout(() => redrawShape(attempt + 1), SHAPE_RETRY_MILLISECONDS);
      }
      return;
    }
    const radius = element.dataset.mode === 'verbose' && element.dataset.empty !== 'true' ? CLOUD_LOBE_PIXELS.verbose : CLOUD_LOBE_PIXELS.partial;
    drawCloudShape(shape, width, height, radius);
  }

  function clearTimers() {
    clearTimeout(shapeTimer);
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
      // The new words fade in over the old ones; a running cloud only changes its text, never its layout per frame.
      if (shownText !== null && line !== '' && !isReducedMotion() && typeof lineElement.animate === 'function') {
        lineElement.animate([{ opacity: 0.15 }, { opacity: 1 }], { duration: 140, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        // A tiny squish of the whole cloud as the words change; it never blocks the next state.
        if (typeof cloud.animate === 'function') {
          cloud.animate([{ transform: 'scaleY(0.94)' }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
        }
      }
      shownText = line;
    }
    // Only a cloud that is thinking drifts, and never under reduced motion.
    element.className = latest.state === 'thinking' && !isReducedMotion() ? 'crucible-studio-agent-thought is-drifting' : 'crucible-studio-agent-thought';
    mark.hidden = !showsMark;
    redrawShape();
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
    /** Lays the lobes out again for the box the cloud has now, after something outside it changed its width. */
    reshape() {
      if (!element.hidden) {
        redrawShape();
      }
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
      clearTimeout(shapeTimer);
    },
  };
}

const CLOUD_FILL = 'var(--studio-panel)';
const CLOUD_RING = 'color-mix(in srgb, var(--studio-text) 26%, var(--studio-panel))';

const CLOUD_BODY_CSS = `.crucible-studio-agent-thought { --studio-cloud-pad-y: 9px; }
.crucible-studio-agent-thought[data-mode="verbose"]:not([data-empty="true"]) { --studio-cloud-pad-y: 11px; }
.crucible-studio-agent-cloud { position: relative; isolation: isolate; box-sizing: border-box; padding: var(--studio-cloud-pad-y) 14px; }
.crucible-studio-agent-cloud > .crucible-studio-agent-cloud-shape { position: absolute; inset: 0; z-index: -1; inline-size: 100%; block-size: 100%; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.crucible-studio-agent-cloud-ring { fill: ${CLOUD_RING}; }
.crucible-studio-agent-cloud-fill { fill: ${CLOUD_FILL}; }
.crucible-studio-agent-thought[data-mode="verbose"] { max-inline-size: min(var(--studio-agent-label-room, 264px), 264px); }
.crucible-studio-agent-thought[hidden] { display: none; }
/* The puffs: three graduated circles from the mascot to the nearest lobe, each with the same ring as the cloud. */
.crucible-studio-agent-puff { position: absolute; border-radius: 50%; background: ${CLOUD_FILL}; box-shadow: 0 0 0 1px ${CLOUD_RING}; }
.crucible-studio-agent-puff-small { inline-size: 5px; block-size: 5px; }
.crucible-studio-agent-puff-medium { inline-size: 8px; block-size: 8px; }
.crucible-studio-agent-puff-large { inline-size: 11px; block-size: 11px; }`;

const PUFF_OFFSETS = Object.freeze({ small: [9, -26], medium: [8.5, -19], large: [7.5, -10] });
function puffCss() {
  const rules = [];
  for (const [side, edge] of [['right', 'start'], ['left', 'end']]) {
    for (const size of Object.keys(PUFF_OFFSETS)) {
      rules.push(`.crucible-studio-agent-cursor[data-label-side="${side}"] .crucible-studio-agent-puff-${size} { inset-inline-${edge}: ${PUFF_OFFSETS[size][0]}px; }`);
    }
  }
  for (const [vertical, edge] of [['below', 'start'], ['above', 'end']]) {
    for (const size of Object.keys(PUFF_OFFSETS)) {
      rules.push(`.crucible-studio-agent-cursor[data-label-vertical="${vertical}"] .crucible-studio-agent-puff-${size} { inset-block-${edge}: ${PUFF_OFFSETS[size][1]}px; }`);
    }
  }
  // The cloud grows from the corner nearest the mascot, where the last puff meets it.
  const origins = { 'right/below': '13px 0', 'right/above': '13px 100%', 'left/below': 'calc(100% - 13px) 0', 'left/above': 'calc(100% - 13px) 100%' };
  for (const [key, origin] of Object.entries(origins)) {
    const [side, vertical] = key.split('/');
    rules.push(`.crucible-studio-agent-cursor[data-label-side="${side}"][data-label-vertical="${vertical}"] :is(.crucible-studio-agent-thought, .crucible-studio-agent-cloud) { transform-origin: ${origin}; }`);
  }
  return rules.join('\n');
}
const PUFF_CSS = puffCss();

registerStudioStyle(`
.crucible-studio-agent-cursor { --studio-agent-gap: var(--studio-space-4); --studio-agent-label-height: 25px; --studio-agent-cloud-gap: 28px; }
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
.crucible-studio-agent-thought {
  position: absolute;
  z-index: 1;
  isolation: isolate;
  box-sizing: border-box;
  inline-size: max-content;
  max-inline-size: min(var(--studio-agent-label-room, 232px), 232px);
  color: var(--studio-text);
  font: 500 11.5px/17px var(--studio-font);
  pointer-events: none;
}
${CLOUD_BODY_CSS}
.crucible-studio-agent-cursor[data-label-side="right"] .crucible-studio-agent-thought { inset-inline-start: calc(14.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-side="left"] .crucible-studio-agent-thought { inset-inline-end: calc(100% - 3.7px + var(--studio-agent-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="below"] .crucible-studio-agent-thought { inset-block-start: calc(15px + var(--studio-agent-label-height) + var(--studio-agent-cloud-gap)); }
.crucible-studio-agent-cursor[data-label-vertical="above"] .crucible-studio-agent-thought { inset-block-end: calc(100% + var(--studio-agent-gap) + var(--studio-agent-label-height) + var(--studio-agent-cloud-gap)); }
${PUFF_CSS}
.crucible-studio-agent-thought-line { display: block; overflow: hidden; }
.crucible-studio-agent-thought[data-mode="partial"] .crucible-studio-agent-thought-line { white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio-agent-thought[data-mode="verbose"] .crucible-studio-agent-thought-line {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; white-space: normal; overflow-wrap: anywhere;
}
.crucible-studio-agent-thought[data-empty="true"] .crucible-studio-agent-thought-line { display: none; }
.crucible-studio-agent-thinking { display: flex; gap: var(--studio-space-4); align-items: center; justify-content: center; block-size: 17px; }
.crucible-studio-agent-thinking[hidden] { display: none; }
.crucible-studio-agent-thinking > span { inline-size: 5px; block-size: 5px; border-radius: 50%; background: currentColor; opacity: 0.7; }
.crucible-studio-agent-thought[data-shown="false"] { opacity: 0; transform: scale(0.94); transition: opacity var(--studio-motion-fade) var(--studio-ease-out), transform var(--studio-motion-fade) var(--studio-ease-out); }
@keyframes crucible-studio-agent-cloud-in {
  from { opacity: 0; transform: scale(0.6); }
  70% { opacity: 1; transform: scale(1.05); }
  to { opacity: 1; transform: none; }
}
@keyframes crucible-studio-agent-cloud-breathe {
  from { scale: 1; }
  to { scale: 1.03; }
}
@keyframes crucible-studio-agent-cloud-pop {
  0%, 100% { scale: 1; }
  40% { scale: 1.07; }
}
@keyframes crucible-studio-agent-cloud-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes crucible-studio-agent-puff-in {
  from { opacity: 0; transform: scale(0.3); }
  60% { opacity: 1; transform: scale(1.2); }
  to { opacity: 1; transform: none; }
}
@keyframes crucible-studio-agent-cloud-drift {
  from { translate: 0 0; }
  to { translate: 0 -1px; }
}
@keyframes crucible-studio-agent-thinking-breathe {
  0%, 80%, 100% { opacity: 0.7; transform: translateY(0) scale(0.9); }
  40% { opacity: 1; transform: translateY(-2px) scale(1.15); }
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
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-cloud {
    animation: crucible-studio-agent-cloud-in 220ms var(--studio-ease-out) 100ms backwards;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought.is-drifting[data-shown="true"] .crucible-studio-agent-cloud {
    animation: crucible-studio-agent-cloud-in 220ms var(--studio-ease-out) 100ms backwards, crucible-studio-agent-cloud-breathe 1.6s ease-in-out 320ms infinite alternate;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-state="done"][data-shown="true"] .crucible-studio-agent-cloud {
    animation: crucible-studio-agent-cloud-in 220ms var(--studio-ease-out) 100ms backwards, crucible-studio-agent-cloud-pop 240ms var(--studio-ease-out);
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought.is-drifting[data-shown="true"] {
    animation: crucible-studio-agent-cloud-drift 2.4s ease-in-out 0.5s infinite alternate;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-puff-small {
    animation: crucible-studio-agent-puff-in 140ms var(--studio-ease-out) backwards;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-puff-medium {
    animation: crucible-studio-agent-puff-in 140ms var(--studio-ease-out) 50ms backwards;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-puff-large {
    animation: crucible-studio-agent-puff-in 140ms var(--studio-ease-out) 100ms backwards;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-shown="true"] .crucible-studio-agent-thinking > span {
    animation: crucible-studio-agent-thinking-breathe 1.2s var(--studio-ease-out) infinite;
  }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thought[data-state="working"] .crucible-studio-agent-thinking > span { animation-duration: 0.7s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(2) { animation-delay: 0.16s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-thinking > span:nth-child(3) { animation-delay: 0.32s; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-idle { animation: crucible-studio-agent-bob 3.2s ease-in-out infinite; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-thinking { animation: crucible-studio-agent-tilt 1.8s ease-in-out infinite alternate; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-working { animation: crucible-studio-agent-wiggle 1.4s ease-in-out infinite; }
  .crucible-studio:not([data-motion="reduced"]) .crucible-studio-agent-mark.is-done { animation: crucible-studio-agent-hop 360ms var(--studio-ease-out) 1; }
}
/* Reduced motion: the cloud appears and goes with a plain opacity change, and nothing loops. */
@media (prefers-reduced-motion: reduce) {
  .crucible-studio-agent-label { transition: none; }
  .crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-cloud-fade var(--studio-motion-fade) linear; }
  .crucible-studio-agent-thought[data-shown="false"] { transform: none; transition: opacity var(--studio-motion-fade) linear; }
}
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-label { transition: none; }
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="true"] { animation: crucible-studio-agent-cloud-fade var(--studio-motion-fade) linear; }
.crucible-studio[data-motion="reduced"] .crucible-studio-agent-thought[data-shown="false"] { transform: none; transition: opacity var(--studio-motion-fade) linear; }
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thinking > span,
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-thought,
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-cloud,
.crucible-studio-agent-cursor[hidden] .crucible-studio-agent-mark { animation: none; }
`);
