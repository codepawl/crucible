// The Animate timeline as a dock along the bottom of the window: transport and settings on top, a ruler that scrubs
// time from anywhere on it, and one lane per keyed channel on the same time scale. The viewport shrinks to make room.
import './studio-timeline-dock-styles.js';
import { keyMarkerOffset, keyTimeFromPointer, snapTimeToFrame } from './studio-timeline-keys.js';

const HEIGHT_STORAGE_KEY = 'crucible.studio.timelineDockHeight';
const DEFAULT_HEIGHT = 260;
const MIN_HEIGHT = 160;
const MAX_WINDOW_FRACTION = 0.6;
const KEYBOARD_HEIGHT_STEP = 24;
/** Width in pixels of the name column: lanes and the ruler start right of it. */
export const DOCK_NAME_WIDTH = 220;
/** Never fewer seconds than this are visible when zoomed in. */
export const MIN_VISIBLE_SECONDS = 0.25;
const FALLBACK_VIEW_WIDTH = 640;
const TICK_STEPS = Object.freeze([0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300, 600]);
const MIN_LABEL_SPACING = 72;
const MIN_MINOR_SPACING = 8;
const MAX_TICKS = 600;
const ZOOM_WHEEL_RATE = 0.0015;

/** The dock height kept between the smallest allowed and 60 percent of the window. */
export function clampDockHeight(candidate, windowHeight) {
  const maximum = Math.max(MIN_HEIGHT, Math.round(windowHeight * MAX_WINDOW_FRACTION));
  const requested = Number.isFinite(candidate) ? candidate : DEFAULT_HEIGHT;
  return Math.round(Math.min(maximum, Math.max(MIN_HEIGHT, requested)));
}

/** The zoom factor kept between "whole duration visible" and "a quarter second visible". */
export function clampDockZoom(zoom, duration) {
  const maximum = Math.max(1, duration / MIN_VISIBLE_SECONDS);
  return Math.min(maximum, Math.max(1, Number.isFinite(zoom) ? zoom : 1));
}

/** The time under a pointer, for a ruler of `canvasWidth` pixels that starts `nameWidth` right of the scroller and is scrolled by `scrollLeft`. */
export function dockTimeFromPointer({ clientX, scrollerLeft, scrollLeft, nameWidth = DOCK_NAME_WIDTH, canvasWidth, duration }) {
  const canvasLeft = scrollerLeft + nameWidth - scrollLeft;
  return keyTimeFromPointer({ clientX, left: canvasLeft, width: canvasWidth, duration });
}

/** The scroll offset that keeps the time under `pointerOffset` (pixels from the canvas start of the view) still after zooming. */
export function scrollLeftAfterZoom({ time, duration, pointerOffset, canvasWidth }) {
  const centre = keyMarkerOffsetPixels(time, duration, canvasWidth);
  return Math.max(0, centre - pointerOffset);
}

/** The pixel x of a time inside a canvas: the same mapping as keyMarkerOffset, so a key lies under its tick. */
export function keyMarkerOffsetPixels(time, duration, canvasWidth, thumbWidth = 14) {
  const fraction = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  return thumbWidth / 2 + (canvasWidth - thumbWidth) * fraction;
}

/** The previous or next key time around `time` (direction -1 or 1) from a list of key times, or null at the ends. */
export function neighbourKeyTime(times, time, direction, tolerance = 0.005) {
  const sorted = [...new Set(times)].sort((first, second) => first - second);
  if (direction < 0) {
    return [...sorted].reverse().find(candidate => candidate < time - tolerance) ?? null;
  }
  return sorted.find(candidate => candidate > time + tolerance) ?? null;
}

/** The ruler ticks for the visible scale: major ticks with labels, minor ticks and, when frames are wide enough, frame ticks. */
export function planRulerTicks({ duration, canvasWidth, fps }) {
  const pixelsPerSecond = duration > 0 ? (canvasWidth - 14) / duration : 0;
  let majorStep = TICK_STEPS.find(step => step * pixelsPerSecond >= MIN_LABEL_SPACING) ?? TICK_STEPS.at(-1);
  while (duration / majorStep > MAX_TICKS / 5) {
    majorStep *= 2;
  }
  const frameStep = 1 / fps;
  const minorStep = frameStep * pixelsPerSecond >= MIN_MINOR_SPACING && frameStep < majorStep
    ? frameStep
    : majorStep / 5;
  const ticks = [];
  const minorCount = Math.min(MAX_TICKS * 5, Math.floor(duration / minorStep + 1e-9));
  for (let index = 0; index <= minorCount; index += 1) {
    const time = Math.round(index * minorStep * 1e6) / 1e6;
    const onMajor = Math.abs(time / majorStep - Math.round(time / majorStep)) < 1e-6;
    if (onMajor || minorStep * pixelsPerSecond >= MIN_MINOR_SPACING) {
      ticks.push({ time, major: onMajor, label: onMajor ? formatTickLabel(time, majorStep) : '' });
    }
  }
  return ticks;
}

function formatTickLabel(time, step) {
  if (step >= 1) {
    return `${Math.round(time)} s`;
  }
  const decimals = String(step).split('.')[1]?.length ?? 1;
  return `${time.toFixed(Math.min(3, decimals))} s`;
}

function readStoredHeight(storage) {
  try {
    const parsed = Number(storage?.getItem?.(HEIGHT_STORAGE_KEY));
    return Number.isFinite(parsed) && parsed >= MIN_HEIGHT ? parsed : DEFAULT_HEIGHT;
  } catch {
    return DEFAULT_HEIGHT;
  }
}

function writeStoredHeight(storage, height) {
  try {
    storage?.setItem?.(HEIGHT_STORAGE_KEY, String(height));
  } catch {
    // Height persistence is best-effort only.
  }
}

/**
 * Builds the dock around the pieces Studio owns (the transport buttons) and the timeline panel (settings, rows, editor).
 * `sync(duration)` redraws everything from the controller; `dispose()` removes every listener it added.
 */
export function createTimelineDock({
  documentReference,
  windowReference = documentReference.defaultView ?? globalThis,
  createElement,
  createIcon,
  createIconButton,
  controller,
  announce,
  root,
  storage,
  panel,
  playButton,
  keyframeButton,
  autoKeyButton,
  trackElement,
  quickBookmarksRow,
}) {
  let duration = 4;
  let zoom = 1;
  let height = readStoredHeight(storage);
  let shownRulerSignature = '';
  let scrubbing = false;
  let heightDrag = null;
  const disposers = [];

  function listen(target, type, handler, options) {
    if (typeof target?.addEventListener !== 'function') {
      return;
    }
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  }

  function currentFps() {
    const fps = Number(controller.exportRecipe().output?.fps);
    return Number.isFinite(fps) && fps > 0 ? fps : 24;
  }

  function windowHeight() {
    return windowReference.innerHeight || root.getBoundingClientRect?.().height || 900;
  }

  function applyHeight() {
    height = clampDockHeight(height, windowHeight());
    root.style?.setProperty?.('--studio-timeline-dock-height', `${height}px`);
  }

  // Transport
  const jumpStartButton = createIconButton('skipStart', 'Jump to start (Home)');
  const previousKeyButton = createIconButton('prevKey', 'Previous key');
  const nextKeyButton = createIconButton('nextKey', 'Next key');
  const jumpEndButton = createIconButton('skipEnd', 'Jump to end (End)');
  const transport = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-scrub', attributes: { role: 'group', 'aria-label': 'Transport' } },
    jumpStartButton,
    previousKeyButton,
    playButton,
    nextKeyButton,
    jumpEndButton,
    panel.loopButton,
  );

  const frameOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-frame', textContent: 'Frame 0' });
  const timeOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-seconds', textContent: '0.00 s of 4.00 s' });
  const readout = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-readout', attributes: { role: 'group', 'aria-label': 'Playhead' } }, frameOutput, timeOutput);

  keyframeButton.className = `${keyframeButton.className ?? ''} crucible-studio-timeline-addkey`.trim();
  keyframeButton.append(createElement(documentReference, 'span', { textContent: 'Add key' }));
  const keyGroup = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-keygroup' }, keyframeButton, autoKeyButton);

  // Narrow docks fold Duration, FPS, Interp, the filter and Key channel into this popover instead of wrapping.
  const settingsToggle = createElement(
    documentReference,
    'button',
    { type: 'button', className: 'crucible-studio-timeline-settings-toggle', attributes: { 'aria-expanded': 'false', 'aria-label': 'Timeline settings' } },
    createIcon(documentReference, 'settings'),
    createElement(documentReference, 'span', { textContent: 'Settings' }),
  );
  const header = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-timeline-header' },
    transport,
    readout,
    keyGroup,
    settingsToggle,
    panel.drawerToggleButton,
    panel.controlsElement,
  );

  // The old scrub slider and its key markers stay in the document, out of sight: the ruler and the lanes replace them.
  const legacyScrub = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-legacy' }, trackElement);

  // Ruler
  const fitButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-fit',
    textContent: 'Fit',
    attributes: { 'aria-label': 'Fit the whole duration in view' },
  });
  const zoomOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-zoom', textContent: '1x' });
  const rulerCorner = createElement(documentReference, 'div', { className: 'crucible-studio-ruler-corner' }, zoomOutput, fitButton);
  const rulerCanvas = createElement(documentReference, 'div', {
    className: 'crucible-studio-ruler',
    attributes: { role: 'slider', 'aria-label': 'Playhead time', 'aria-orientation': 'horizontal', tabindex: '0' },
  });
  const rulerRow = createElement(documentReference, 'div', { className: 'crucible-studio-ruler-row' }, rulerCorner, rulerCanvas);

  const emptyNote = createElement(documentReference, 'p', {
    className: 'crucible-studio-timeline-empty',
    textContent: 'Select a part, move the playhead, then press I to add a key.',
  });
  const playheadCap = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-playhead-cap',
    attributes: { 'aria-label': 'Drag the playhead', tabindex: '-1' },
  });
  const playhead = createElement(documentReference, 'div', { className: 'crucible-studio-playhead', attributes: { 'aria-hidden': 'true' } }, playheadCap);
  const content = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-content' }, rulerRow, panel.rowsElement, emptyNote, playhead);
  const scroller = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-scroll crucible-studio-scroll' }, content);

  const grip = createElement(documentReference, 'div', {
    className: 'crucible-studio-timeline-grip',
    tabIndex: 0,
    attributes: { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize timeline' },
  });

  const element = createElement(
    documentReference,
    'footer',
    { className: 'crucible-studio-timeline-dock', attributes: { 'aria-label': 'Timeline' } },
    grip,
    header,
    panel.drawerElement,
    panel.editorElement,
    scroller,
    legacyScrub,
    quickBookmarksRow,
  );

  function viewWidth() {
    const measured = scroller.clientWidth - DOCK_NAME_WIDTH;
    return measured > 0 ? measured : FALLBACK_VIEW_WIDTH;
  }

  function canvasWidth() {
    return Math.round(viewWidth() * zoom);
  }

  function drawRuler() {
    const width = canvasWidth();
    const fps = currentFps();
    const signature = [width, duration, fps].join('|');
    if (signature === shownRulerSignature) {
      return;
    }
    shownRulerSignature = signature;
    content.style.setProperty('--studio-timeline-canvas-width', `${width}px`);
    const ticks = planRulerTicks({ duration, canvasWidth: width, fps }).map(tick => {
      const mark = createElement(documentReference, 'span', {
        className: `crucible-studio-tick${tick.major ? ' crucible-studio-tick-major' : ''}`,
        dataset: { time: String(tick.time) },
      });
      mark.style.insetInlineStart = keyMarkerOffset(tick.time, duration);
      if (tick.label) {
        mark.append(createElement(documentReference, 'span', { className: 'crucible-studio-tick-label', textContent: tick.label }));
      }
      return mark;
    });
    rulerCanvas.replaceChildren(...ticks);
    zoomOutput.textContent = `${Math.round(zoom * 10) / 10}x`;
    fitButton.disabled = zoom === 1;
  }

  function placePlayhead() {
    const time = controller.motionTime;
    playhead.style.insetInlineStart = `${DOCK_NAME_WIDTH + keyMarkerOffsetPixels(time, duration, canvasWidth())}px`;
    const fps = currentFps();
    frameOutput.textContent = `Frame ${Math.round(time * fps)}`;
    timeOutput.textContent = `${time.toFixed(2)} s of ${duration.toFixed(2)} s`;
    rulerCanvas.setAttribute('aria-valuemin', '0');
    rulerCanvas.setAttribute('aria-valuemax', String(duration));
    rulerCanvas.setAttribute('aria-valuenow', time.toFixed(2));
    rulerCanvas.setAttribute('aria-valuetext', `${time.toFixed(2)} seconds`);
  }

  // Time actions
  function moveTimeTo(seconds) {
    try {
      controller.setMotionTime(Math.min(duration, Math.max(0, seconds)));
    } catch (error) {
      announce(error);
    }
  }

  function keyTimes() {
    return controller.allPropertyKeys().flatMap(entry => entry.keys.map(key => key.time));
  }

  function stepFrame(direction) {
    const fps = currentFps();
    const index = Math.round(controller.motionTime * fps) + direction;
    moveTimeTo(Math.round((index / fps) * 1e6) / 1e6);
  }

  function jumpToKey(direction) {
    const target = neighbourKeyTime(keyTimes(), controller.motionTime, direction);
    if (target === null) {
      announce(direction < 0 ? 'No key before the playhead' : 'No key after the playhead');
      return;
    }
    moveTimeTo(target);
  }

  function scrubFromPointer(event) {
    const bounds = scroller.getBoundingClientRect();
    const time = dockTimeFromPointer({
      clientX: event.clientX,
      scrollerLeft: bounds.left,
      scrollLeft: scroller.scrollLeft || 0,
      canvasWidth: canvasWidth(),
      duration,
    });
    moveTimeTo(snapTimeToFrame(time, duration, currentFps()));
  }

  function beginScrub(event) {
    if ((event.button ?? 0) !== 0) {
      return;
    }
    event.preventDefault?.();
    scrubbing = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    scrubFromPointer(event);
  }

  function moveScrub(event) {
    if (scrubbing) {
      scrubFromPointer(event);
    }
  }

  function endScrub() {
    scrubbing = false;
  }

  for (const surface of [rulerCanvas, playheadCap]) {
    listen(surface, 'pointerdown', beginScrub);
    listen(surface, 'pointermove', moveScrub);
    listen(surface, 'pointerup', endScrub);
    listen(surface, 'pointercancel', endScrub);
    listen(surface, 'lostpointercapture', endScrub);
  }

  function setSettingsOpen(open) {
    element.dataset.settingsOpen = open ? 'true' : 'false';
    settingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  listen(settingsToggle, 'click', () => setSettingsOpen(element.dataset.settingsOpen !== 'true'));
  listen(element, 'keydown', event => {
    if (event.key === 'Escape' && element.dataset.settingsOpen === 'true') {
      setSettingsOpen(false);
      settingsToggle.focus?.();
    }
  });

  // Home and End belong to the timeline only while the pointer is over the dock or focus is inside it; elsewhere Home frames the view.
  let pointerOver = false;
  listen(element, 'pointerenter', () => { pointerOver = true; });
  listen(element, 'pointerleave', () => { pointerOver = false; });
  function typingInField(target) {
    return /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '') || target?.isContentEditable === true;
  }
  listen(root, 'keydown', event => {
    if ((event.key !== 'Home' && event.key !== 'End') || root.dataset.workspace !== 'animate' || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const focusInside = Boolean(element.contains?.(documentReference.activeElement));
    if ((!pointerOver && !focusInside) || typingInField(event.target)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    moveTimeTo(event.key === 'Home' ? 0 : duration);
  }, true);

  listen(jumpStartButton, 'click', () => moveTimeTo(0));
  listen(jumpEndButton, 'click', () => moveTimeTo(duration));
  listen(previousKeyButton, 'click', () => jumpToKey(-1));
  listen(nextKeyButton, 'click', () => jumpToKey(1));

  // Zoom and pan
  function setZoom(nextZoom, pointerOffset = viewWidth() / 2) {
    const clamped = clampDockZoom(nextZoom, duration);
    if (clamped === zoom) {
      return;
    }
    const anchorTime = keyTimeFromPointer({ clientX: pointerOffset + (scroller.scrollLeft || 0), left: 0, width: canvasWidth(), duration });
    zoom = clamped;
    drawRuler();
    placePlayhead();
    scroller.scrollLeft = scrollLeftAfterZoom({ time: anchorTime, duration, pointerOffset, canvasWidth: canvasWidth() });
  }

  function fit() {
    zoom = 1;
    shownRulerSignature = '';
    drawRuler();
    placePlayhead();
    scroller.scrollLeft = 0;
  }

  listen(fitButton, 'click', fit);
  listen(scroller, 'wheel', event => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const bounds = scroller.getBoundingClientRect();
      const pointerOffset = Math.max(0, event.clientX - bounds.left - DOCK_NAME_WIDTH);
      setZoom(zoom * Math.exp(-event.deltaY * ZOOM_WHEEL_RATE), pointerOffset);
    } else if (event.shiftKey) {
      event.preventDefault();
      scroller.scrollLeft += event.deltaY || event.deltaX;
    }
  }, { passive: false });

  // Height grip
  listen(grip, 'pointerdown', event => {
    if ((event.button ?? 0) !== 0) {
      return;
    }
    event.preventDefault();
    heightDrag = { y: event.clientY, height };
    grip.setPointerCapture?.(event.pointerId);
  });
  listen(grip, 'pointermove', event => {
    if (heightDrag) {
      height = heightDrag.height + (heightDrag.y - event.clientY);
      applyHeight();
    }
  });
  const finishHeightDrag = () => {
    if (heightDrag) {
      heightDrag = null;
      writeStoredHeight(storage, height);
    }
  };
  listen(grip, 'pointerup', finishHeightDrag);
  listen(grip, 'pointercancel', finishHeightDrag);
  listen(grip, 'keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    height += event.key === 'ArrowUp' ? KEYBOARD_HEIGHT_STEP : -KEYBOARD_HEIGHT_STEP;
    applyHeight();
    writeStoredHeight(storage, height);
  });

  listen(windowReference, 'resize', () => {
    applyHeight();
    shownRulerSignature = '';
    drawRuler();
    placePlayhead();
  });

  applyHeight();

  return {
    element,
    scroller,
    rulerCanvas,
    playhead,
    stepFrame,
    handleStepKey(event, direction) {
      if (root.dataset.workspace !== 'animate' || typingInField(event.target)) {
        return;
      }
      event.preventDefault?.();
      stepFrame(direction);
    },
    jumpToStart: () => moveTimeTo(0),
    jumpToEnd: () => moveTimeTo(duration),
    jumpToKey,
    getHeight: () => height,
    getZoom: () => zoom,
    setZoom,
    fit,
    sync(nextDuration) {
      duration = nextDuration;
      zoom = clampDockZoom(zoom, duration);
      panel.sync(nextDuration);
      emptyNote.hidden = !panel.rowsElement.hidden;
      drawRuler();
      placePlayhead();
    },
    dispose() {
      disposers.splice(0).forEach(dispose => dispose());
    },
  };
}
