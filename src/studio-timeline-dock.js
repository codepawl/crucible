// The Animate timeline as a dock along the bottom of the window: transport and settings on top, a ruler that scrubs
// time from anywhere on it, and one lane per keyed channel on the same time scale. The viewport shrinks to make room.
import './studio-timeline-dock-styles.js';
import { createTimelineGraph } from './studio-timeline-graph.js';
import { SCRUB_THUMB_WIDTH, keyMarkerOffset, keyTimeFromPointer, snapTimeToFrame } from './studio-timeline-keys.js';

const HEIGHT_STORAGE_KEY = 'crucible.studio.timelineDockHeight';
const DEFAULT_HEIGHT = 260;
const GRAPH_MIN_DOCK_HEIGHT = 320;
/** The smallest dock: the transport row, the key editor, the ruler and two whole lane rows, each 8 px inside the dock. */
const MIN_HEIGHT = 184;
/** In a short window the rail scrolls instead of taking the dock below its smallest size. */
const MIN_RAIL_BOUND_HEIGHT = MIN_HEIGHT;
const LANE_ROW_HEIGHT = 28;
const MIN_LANE_ROWS = 2;
/** The viewport keeps at least this height, so an open drawer never squeezes the scene and its tool rail away. */
const MIN_VIEWPORT_FLOOR = 360;
/** Where a short window forces it, the open drawer may take the viewport down to this, never lower. */
const MIN_VIEWPORT_HARD = 160;
/** One card header plus one row of the drawer, with its margin, on the 4 px scale. */
const MIN_DRAWER_HEIGHT = 96;
const MAX_WINDOW_FRACTION = 0.6;
const KEYBOARD_HEIGHT_STEP = 28;
const MIN_VIEWPORT_HEIGHT = 320;
const VIEWPORT_MARGIN = 28;
const DEFAULT_GUTTER = 8;
const EDGE_MARKER_WIDTH = 24;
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
export const EMPTY_PROMPT_NO_PART = 'Select an object, drag the ruler to a time, then press Add key';
export const EMPTY_PROMPT_NO_KEYS = 'Drag the ruler to a time, then press Add key';

/** The dock height kept between the smallest allowed and 60 percent of the window, and never so tall that less than `viewportReserve` pixels (the tool rail plus what lies above the viewport) are left for the viewport. */
export function clampDockHeight(candidate, windowHeight, viewportReserve = 0) {
  const maximum = Math.max(MIN_RAIL_BOUND_HEIGHT, Math.min(Math.round(windowHeight * MAX_WINDOW_FRACTION), Math.round(windowHeight - viewportReserve)));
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
export function keyMarkerOffsetPixels(time, duration, canvasWidth, thumbWidth = SCRUB_THUMB_WIDTH) {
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
  const pixelsPerSecond = duration > 0 ? (canvasWidth - SCRUB_THUMB_WIDTH) / duration : 0;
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
      ticks.push({ time, major: onMajor, label: onMajor ? formatTickLabel(time, majorStep) : '', last: onMajor && time >= duration - 1e-6 });
    }
  }
  return ticks;
}

/** True when two label boxes overlap or sit closer than the gap; the end label always stays and the label that collides with it goes. */
export function labelBoxesCollide(first, second, gap = 6) {
  return first.right + gap > second.left && first.left < second.right + gap;
}

/** Decimals a label needs so every multiple of `step` prints exactly: 1 s steps none, 0.5 s one, 0.25 s two. */
export function tickLabelDecimals(step) {
  for (let decimals = 0; decimals < 3; decimals += 1) {
    const scaled = step * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) {
      return decimals;
    }
  }
  return 3;
}

function formatTickLabel(time, step) {
  return `${time.toFixed(tickLabelDecimals(step))} s`;
}

function readStoredHeight(storage) {
  try {
    const parsed = Number(storage?.getItem?.(HEIGHT_STORAGE_KEY));
    return Number.isFinite(parsed) && parsed >= MIN_HEIGHT ? parsed : DEFAULT_HEIGHT;
  } catch {
    return DEFAULT_HEIGHT;
  }
}

/**
 * The dock height for a lane-area request of `requested` px: the fixed parts plus whole 28 px lane rows, plus the drawer's room.
 * The viewport keeps `MIN_VIEWPORT_FLOOR`; the drawer keeps at least `MIN_DRAWER_HEIGHT` (so the toggle never looks dead) and may take the
 * viewport below its floor only that far, never below `MIN_VIEWPORT_HARD`, so the dock never leaves the screen. A bar height of 0 means no docked layout.
 */
export function planDockHeight({ requested, windowHeight, barHeight, gutter, fixedWithoutDrawer, drawerWanted }) {
  const viewportSpace = barHeight > 0 ? windowHeight - barHeight - gutter * 3 : Number.POSITIVE_INFINITY;
  const largest = viewportSpace - MIN_VIEWPORT_FLOOR;
  const hardLargest = viewportSpace - MIN_VIEWPORT_HARD;
  const smallest = fixedWithoutDrawer + MIN_LANE_ROWS * LANE_ROW_HEIGHT;
  const wantedRoom = Math.min(drawerWanted, Math.max(largest - smallest, MIN_DRAWER_HEIGHT));
  const drawerRoom = drawerWanted > 0 ? Math.max(0, Math.min(wantedRoom, hardLargest - smallest)) : 0;
  const fixedHeight = fixedWithoutDrawer + drawerRoom;
  const target = Math.min(requested + drawerRoom, Math.max(largest, smallest + drawerRoom));
  const rows = Math.max(MIN_LANE_ROWS, Math.floor((target - fixedHeight) / LANE_ROW_HEIGHT));
  return { drawerRoom, height: fixedHeight + rows * LANE_ROW_HEIGHT };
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
  let shownHeight = height;
  // The part of the shown height that is the open drawer: the stored height and every drag or key step work on the lane area without it.
  let shownDrawerRoom = 0;
  let shownRulerSignature = '';
  let scrubbing = false;
  let heightDrag = null;
  let heightMeasured = false;
  const disposers = [];

  function listen(target, type, handler, options) {
    if (typeof target?.addEventListener !== 'function') {
      return;
    }
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  }

  // The panel refreshes its FPS field from the scene when it syncs, so the dock reads that instead of exporting the recipe on every frame.
  function currentFps() {
    const fps = Number(panel.fpsInput.value);
    return Number.isFinite(fps) && fps > 0 ? fps : 24;
  }

  function windowHeight() {
    return windowReference.innerHeight || root.getBoundingClientRect?.().height || 900;
  }

  // The rail is measured whole: its own max height is lifted for the reading, because under it the buttons shrink and hide the real size.
  let railHeight = 0;
  function measureRail() {
    const toolbar = root.querySelector?.('.crucible-studio-toolbar');
    if (!toolbar?.style) {
      return;
    }
    const previous = toolbar.style.maxBlockSize;
    toolbar.style.maxBlockSize = 'none';
    railHeight = toolbar.offsetHeight || toolbar.scrollHeight || 0;
    toolbar.style.maxBlockSize = previous;
  }

  // The viewport ends where the dock starts, so it keeps room for the whole rail: its top offset, its full height and a margin.
  function viewportReserve() {
    const railTop = root.querySelector?.('.crucible-studio-toolbar')?.getBoundingClientRect?.().top ?? 0;
    const gutter = Number.parseFloat(windowReference.getComputedStyle?.(root)?.getPropertyValue?.('--studio-dock-gutter')) || DEFAULT_GUTTER;
    return railTop + (railHeight || MIN_VIEWPORT_HEIGHT) + VIEWPORT_MARGIN + gutter * 2;
  }

  // The lane area shows whole rows only: the dock is its fixed parts plus a whole number of rows. An open drawer adds its own height,
  // but the viewport keeps its floor, so a drawer that does not fit scrolls inside its own box.
  function snapToWholeRows(requested) {
    if (!(element.offsetHeight > 0)) {
      return requested;
    }
    const styleOf = child => windowReference.getComputedStyle?.(child);
    const marginsOf = child => (Number.parseFloat(styleOf(child)?.marginTop) || 0) + (Number.parseFloat(styleOf(child)?.marginBottom) || 0);
    const drawer = panel.drawerElement;
    const drawerOpen = !drawer.hidden;
    drawer.style.maxBlockSize = '';
    const drawerWanted = drawerOpen ? drawer.getBoundingClientRect().height + marginsOf(drawer) : 0;
    const borders = element.offsetHeight - element.clientHeight;
    const others = [...element.children].filter(child => child !== scroller && child !== drawer && !child.hidden && styleOf(child)?.position !== 'absolute');
    const othersHeight = others.reduce((sum, child) => sum + child.getBoundingClientRect().height + marginsOf(child), 0);
    const rootStyle = styleOf(root);
    const plan = planDockHeight({
      requested,
      windowHeight: windowHeight(),
      barHeight: Number.parseFloat(rootStyle?.getPropertyValue?.('--studio-dock-bar')) || 0,
      gutter: Number.parseFloat(rootStyle?.getPropertyValue?.('--studio-dock-gutter')) || DEFAULT_GUTTER,
      fixedWithoutDrawer: borders + othersHeight + marginsOf(scroller) + rulerRow.getBoundingClientRect().height,
      drawerWanted,
    });
    shownDrawerRoom = drawerOpen ? plan.drawerRoom : 0;
    if (drawerOpen && plan.drawerRoom < drawerWanted) {
      drawer.style.maxBlockSize = `${Math.max(0, plan.drawerRoom - marginsOf(drawer))}px`;
    }
    return plan.height;
  }

  function applyHeight() {
    if (graph.isActive()) {
      const requested = Math.max(height, GRAPH_MIN_DOCK_HEIGHT);
      const clamped = clampDockHeight(requested, windowHeight(), 0);
      shownHeight = Math.min(clamped, Math.max(MIN_HEIGHT, Math.round(windowHeight() * 0.46)));
      root.style?.setProperty?.('--studio-timeline-dock-height', `${shownHeight}px`);
      return;
    }
    shownHeight = snapToWholeRows(clampDockHeight(height, windowHeight(), viewportReserve()));
    root.style?.setProperty?.('--studio-timeline-dock-height', `${shownHeight}px`);
  }

  // An edit must not force a layout: the dock is measured again only when a part of it appears or goes, or the workspace changes.
  let shownPartsSignature = '';
  function applyHeightWhenPartsChange() {
    const signature = [root.dataset.workspace, element.dataset.viewMode ?? 'rows', ...[...element.children].map(child => (child.hidden ? 0 : 1))].join();
    if (signature === shownPartsSignature) {
      return;
    }
    shownPartsSignature = signature;
    applyHeight();
  }

  function describeButton(button, label) {
    button.setAttribute('aria-label', label);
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

  describeButton(jumpStartButton, 'Jump to start (Home)');
  describeButton(previousKeyButton, 'Previous key');
  describeButton(nextKeyButton, 'Next key');
  describeButton(jumpEndButton, 'Jump to end (End)');
  describeButton(panel.loopButton, 'Loop playback');
  panel.loopButton.className = `${panel.loopButton.className ?? ''} crucible-studio-timeline-switch crucible-studio-timeline-loop`.trim();
  autoKeyButton.className = `${autoKeyButton.className ?? ''} crucible-studio-timeline-switch crucible-studio-timeline-autokey`.trim();
  autoKeyButton.append(createElement(documentReference, 'span', { className: 'crucible-studio-timeline-switch-label', textContent: 'Auto-key' }));
  autoKeyButton.setAttribute('aria-label', 'Auto-key');
  autoKeyButton.title = 'Auto-key: key every change to the selected part at the playhead';

  const frameOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-frame', textContent: 'Frame 0', attributes: { 'aria-label': 'Playhead frame' } });
  const timeOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-seconds', textContent: '0.00 s of 4.00 s' });
  const readout = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-readout', attributes: { role: 'group', 'aria-label': 'Playhead' } }, frameOutput, timeOutput);

  keyframeButton.className = `${keyframeButton.className ?? ''} crucible-studio-timeline-addkey`.trim();
  keyframeButton.append(createElement(documentReference, 'span', { textContent: 'Add key' }));
  const keyGroup = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-keygroup' }, keyframeButton, autoKeyButton);

  // Narrow docks fold Duration, FPS, Interp, the filter and Key channel into this popover instead of wrapping.
  const settingsToggle = createElement(
    documentReference,
    'button',
    { type: 'button', className: 'crucible-studio-timeline-quiet crucible-studio-timeline-settings-toggle', title: 'Timeline settings', attributes: { 'aria-expanded': 'false', 'aria-label': 'Timeline settings' } },
    createIcon(documentReference, 'settings'),
    createElement(documentReference, 'span', { textContent: 'Settings' }),
  );
  panel.drawerToggleButton.title = 'Motion layers, constraints and curve modifiers';
  panel.drawerToggleButton.setAttribute('aria-label', 'Motion & Constraints');
  panel.drawerToggleButton.replaceChildren(createIcon(documentReference, 'modifiers'), createElement(documentReference, 'span', { textContent: 'Motion & Constraints' }));
  panel.drawerToggleButton.className = `${panel.drawerToggleButton.className ?? ''} crucible-studio-timeline-quiet`.trim();

  // The editors (Anim Pro, Grease Pencil, Sequencer) open from one menu here; each item presses the drawer tab it names,
  // so the drawer keeps its handlers and test ids.
  const editorsToggle = createElement(
    documentReference,
    'button',
    { type: 'button', className: 'crucible-studio-timeline-quiet crucible-studio-timeline-editors-toggle', title: 'Open an editor in the drawer', attributes: { 'aria-expanded': 'false', 'aria-haspopup': 'menu', 'aria-label': 'Editors' } },
    createIcon(documentReference, 'film'),
    createElement(documentReference, 'span', { textContent: 'Editors' }),
  );
  const editorsMenu = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-editors-menu', hidden: true, attributes: { role: 'menu', 'aria-label': 'Editors' } });
  const editorsGroup = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-editors' }, editorsToggle, editorsMenu);
  const header = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-timeline-header' },
    transport,
    readout,
    keyGroup,
    settingsToggle,
    editorsGroup,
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
    title: 'Fit the whole duration in view',
    attributes: { 'aria-label': 'Fit the whole duration in view' },
  });
  const edgeArrows = ['start', 'end'].map(side => createElement(documentReference, 'button', {
    type: 'button',
    className: `crucible-studio-ruler-edge crucible-studio-ruler-edge-${side}`,
    hidden: true,
    title: 'Playhead out of view. Click to bring it into view',
    dataset: { side },
    attributes: { 'aria-label': 'Playhead out of view. Click to bring it into view' },
  }));
  const zoomOutput = createElement(documentReference, 'output', { className: 'crucible-studio-timeline-zoom', textContent: '1x' });
  const isDeleteKey = event => event.key === 'Delete' || event.key === 'Backspace';
  const graph = createTimelineGraph({
    documentReference,
    createElement,
    createIconButton,
    controller,
    announce,
    isDeleteKey,
    getScope: () => panel.getScope?.() ?? 'selected',
    getCanvasWidth: () => canvasWidth(),
    getFps: currentFps,
    onModeChange: () => syncViewMode(),
    onLayoutChange: () => applyHeightWhenPartsChange(),
  });
  const cornerActions = createElement(documentReference, 'div', { className: 'crucible-studio-ruler-corner-actions' }, graph.toggleButton, fitButton);
  const rulerCorner = createElement(documentReference, 'div', { className: 'crucible-studio-ruler-corner' }, zoomOutput, cornerActions);
  const rulerCanvas = createElement(documentReference, 'div', {
    className: 'crucible-studio-ruler',
    attributes: { role: 'slider', 'aria-label': 'Playhead time', 'aria-orientation': 'horizontal', tabindex: '0' },
  });
  const rulerRow = createElement(documentReference, 'div', { className: 'crucible-studio-ruler-row' }, rulerCorner, rulerCanvas);

  const emptyNote = createElement(documentReference, 'p', {
    className: 'crucible-studio-timeline-empty',
    textContent: EMPTY_PROMPT_NO_PART,
  });
  const playheadCap = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-playhead-cap',
    attributes: { 'aria-label': 'Drag the playhead', tabindex: '-1' },
  });
  const playhead = createElement(documentReference, 'div', { className: 'crucible-studio-playhead', attributes: { 'aria-hidden': 'true' } }, playheadCap);
  const content = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-content' }, rulerRow, panel.rowsElement, graph.element, emptyNote, playhead);
  const scroller = createElement(documentReference, 'div', { className: 'crucible-studio-timeline-scroll crucible-studio-scroll' }, content);

  const grip = createElement(documentReference, 'div', {
    className: 'crucible-studio-timeline-grip',
    tabIndex: 0,
    attributes: { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize timeline' },
  });

  const element = createElement(
    documentReference,
    'footer',
    { className: 'crucible-studio-timeline-dock', dataset: { viewMode: 'rows' }, attributes: { 'aria-label': 'Timeline' } },
    grip,
    header,
    panel.drawerElement,
    panel.editorElement,
    graph.barElement,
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
        const labelClass = tick.last ? 'crucible-studio-tick-label crucible-studio-tick-label-last' : 'crucible-studio-tick-label';
        mark.append(createElement(documentReference, 'span', { className: labelClass, textContent: tick.label }));
      }
      return mark;
    });
    content.style.setProperty('--studio-timeline-view-width', `${viewWidth()}px`);
    rulerCanvas.replaceChildren(...ticks, ...edgeArrows);
    zoomOutput.textContent = `${Math.round(zoom * 10) / 10}x`;
    fitButton.disabled = zoom === 1 && !graph.isActive();
  }

  function syncViewMode() {
    const graphActive = graph.isActive();
    element.dataset.viewMode = graphActive ? 'graph' : 'rows';
    applyHeightWhenPartsChange();
    if (graphActive) {
      panel.rowsElement.hidden = true;
      panel.editorElement.hidden = true;
      const { hasCurves } = graph.sync(duration);
      emptyNote.hidden = hasCurves;
    } else {
      graph.sync(duration);
      panel.sync(duration);
      emptyNote.hidden = !panel.rowsElement.hidden;
    }
    fitButton.disabled = zoom === 1 && !graphActive;
    applyHeightWhenPartsChange();
    if (graphActive) {
      graph.sync(duration);
    }
  }

  function placePlayhead() {
    const time = controller.motionTime;
    playhead.style.insetInlineStart = `${DOCK_NAME_WIDTH + keyMarkerOffsetPixels(time, duration, canvasWidth())}px`;
    const fps = currentFps();
    frameOutput.textContent = `Frame ${Math.round(time * fps)}`;
    timeOutput.textContent = `${time.toFixed(2)} s of ${duration.toFixed(2)} s`;
    placeEdgeArrows(time);
    rulerCanvas.setAttribute('aria-valuemin', '0');
    rulerCanvas.setAttribute('aria-valuemax', String(duration));
    rulerCanvas.setAttribute('aria-valuenow', time.toFixed(2));
    rulerCanvas.setAttribute('aria-valuetext', `${time.toFixed(2)} seconds`);
  }

  // The playhead can lie outside the zoomed view: an arrow at that edge of the ruler brings the view to it.
  function placeEdgeArrows(time) {
    const playheadX = keyMarkerOffsetPixels(time, duration, canvasWidth());
    const viewStart = scroller.scrollLeft || 0;
    edgeArrows[0].hidden = !(playheadX < viewStart - 1);
    edgeArrows[1].hidden = !(playheadX > viewStart + viewWidth() + 1);
    const label = `Playhead at ${time.toFixed(2)} s. Click to bring it into view`;
    for (const arrow of edgeArrows) {
      arrow.title = label;
      arrow.setAttribute('aria-label', label);
    }
    hideClippedTickLabels();
  }

  // A ruler label cut by the edge of the view or by an edge marker would read as a stray letter, so it is hidden instead.
  function hideClippedTickLabels() {
    const bounds = scroller.getBoundingClientRect();
    if (!(bounds.width > 0)) {
      return;
    }
    const markerWidth = (index) => (edgeArrows[index].hidden ? 0 : EDGE_MARKER_WIDTH);
    const visibleLeft = bounds.left + DOCK_NAME_WIDTH + markerWidth(0);
    const visibleRight = bounds.left + scroller.clientWidth - markerWidth(1);
    const capRect = playheadCap.getBoundingClientRect();
    const headRect = { left: capRect.left, right: capRect.right };
    const endRect = rulerCanvas.querySelector('.crucible-studio-tick-label-last')?.getBoundingClientRect();
    for (const label of rulerCanvas.querySelectorAll('.crucible-studio-tick-label')) {
      const rect = label.getBoundingClientRect();
      const underPlayheadHead = rect.right > headRect.left && rect.left < headRect.right;
      const hitsEndLabel = Boolean(endRect) && !label.classList.contains('crucible-studio-tick-label-last') && labelBoxesCollide(rect, endRect);
      label.style.visibility = rect.left < visibleLeft || rect.right > visibleRight || underPlayheadHead || hitsEndLabel ? 'hidden' : '';
    }
  }

  function jumpViewToPlayhead() {
    const playheadX = keyMarkerOffsetPixels(controller.motionTime, duration, canvasWidth());
    scroller.scrollLeft = Math.max(0, playheadX - viewWidth() / 2);
    placeEdgeArrows(controller.motionTime);
  }

  for (const arrow of edgeArrows) {
    listen(arrow, 'pointerdown', event => event.stopPropagation?.());
    listen(arrow, 'click', jumpViewToPlayhead);
  }
  listen(scroller, 'scroll', () => placeEdgeArrows(controller.motionTime));

  // Add key needs a part to key; the tooltip says so while none is selected.
  const NO_PART_TITLE = 'Select an object to add a key';
  let addKeyTitle = keyframeButton.title || 'Add a keyframe here';
  function syncAddKey() {
    const hasPart = Boolean(controller.selectedNodeId);
    if (keyframeButton.title && keyframeButton.title !== NO_PART_TITLE) {
      addKeyTitle = keyframeButton.title;
    }
    keyframeButton.disabled = !hasPart;
    keyframeButton.title = hasPart ? addKeyTitle : NO_PART_TITLE;
  }

  // Under 1000 px the quiet buttons that do not fit fold into the Settings popover.
  const NARROW_DOCK_WIDTH = 640;
  function placeFoldedControls() {
    const width = element.clientWidth;
    const narrow = width > 0 && width < NARROW_DOCK_WIDTH;
    if (element.dataset.narrow === String(narrow)) {
      return;
    }
    element.dataset.narrow = String(narrow);
    if (narrow) {
      panel.controlsElement.append(editorsGroup, panel.drawerToggleButton);
    } else {
      header.insertBefore(editorsGroup, panel.controlsElement);
      header.insertBefore(panel.drawerToggleButton, panel.controlsElement);
    }
  }

  function fillEditorsMenu() {
    const tabButtons = [...root.querySelectorAll('.crucible-studio-drawer-tab')].filter(button => !button.hidden);
    editorsMenu.replaceChildren(...tabButtons.map(tabButton => {
      const label = tabButton.textContent.trim();
      const item = createElement(documentReference, 'button', { type: 'button', textContent: label, dataset: { tab: tabButton.dataset.tab }, attributes: { role: 'menuitem' } });
      item.addEventListener('click', () => {
        setEditorsOpen(false);
        tabButton.click();
      });
      return item;
    }));
  }

  function setEditorsOpen(open) {
    editorsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    editorsMenu.hidden = !open;
    if (open) {
      fillEditorsMenu();
    }
  }
  listen(editorsToggle, 'click', () => setEditorsOpen(editorsMenu.hidden));

  function editorsItems() {
    return [...editorsMenu.querySelectorAll('[role="menuitem"]')];
  }
  // The menu works from the keyboard: Down opens it and lands on the first item, Up and Down move, Escape closes and gives focus back.
  listen(editorsToggle, 'keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setEditorsOpen(true);
      editorsItems()[0]?.focus?.();
    }
  });
  listen(editorsMenu, 'keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setEditorsOpen(false);
      editorsToggle.focus?.();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const items = editorsItems();
    const index = items.indexOf(documentReference.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus?.();
  });
  listen(documentReference, 'pointerdown', event => {
    if (!editorsMenu.hidden && !editorsGroup.contains?.(event.target)) {
      setEditorsOpen(false);
    }
    if (element.dataset.settingsOpen === 'true' && !panel.controlsElement.contains?.(event.target) && !settingsToggle.contains?.(event.target)) {
      setSettingsOpen(false);
    }
  }, true);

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
    if (open) {
      const anchorGap = header.getBoundingClientRect().right - settingsToggle.getBoundingClientRect().right;
      header.style.setProperty('--studio-settings-offset', `${Math.max(12, Math.round(anchorGap))}px`);
    }
    if (open) {
      fillEditorsMenu();
    }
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
    if (graph.isActive()) {
      graph.sync(duration);
    }
    scroller.scrollLeft = scrollLeftAfterZoom({ time: anchorTime, duration, pointerOffset, canvasWidth: canvasWidth() });
  }

  function fit() {
    zoom = 1;
    shownRulerSignature = '';
    drawRuler();
    placePlayhead();
    graph.fitVertical();
    if (graph.isActive()) {
      graph.sync(duration);
    }
    scroller.scrollLeft = 0;
  }

  listen(fitButton, 'click', fit);
  listen(panel.controlsElement, 'click', () => {
    if (graph.isActive()) {
      syncViewMode();
    }
  });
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
    heightDrag = { y: event.clientY, height: shownHeight - shownDrawerRoom };
    grip.dataset.dragging = 'true';
    grip.setPointerCapture?.(event.pointerId);
  });
  listen(grip, 'pointermove', event => {
    if (heightDrag) {
      height = heightDrag.height + (heightDrag.y - event.clientY);
      applyHeight();
      if (graph.isActive()) {
        graph.sync(duration);
      }
    }
  });
  const finishHeightDrag = () => {
    delete grip.dataset.dragging;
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
    height = shownHeight - shownDrawerRoom + (event.key === 'ArrowUp' ? KEYBOARD_HEIGHT_STEP : -KEYBOARD_HEIGHT_STEP);
    applyHeight();
    writeStoredHeight(storage, height);
  });

  // Opening the drawer grows the dock by its height; closing it takes that back.
  const applyHeightAgain = () => {
    applyHeight();
    windowReference.requestAnimationFrame?.(applyHeight);
  };
  listen(panel.drawerToggleButton, 'click', applyHeightAgain);
  if (typeof windowReference.MutationObserver === 'function') {
    const drawerWatcher = new windowReference.MutationObserver(applyHeightAgain);
    drawerWatcher.observe(panel.drawerElement, { attributes: true, attributeFilter: ['hidden'] });
    disposers.push(() => drawerWatcher.disconnect());
  }

  listen(windowReference, 'resize', () => {
    measureRail();
    applyHeight();
    placeFoldedControls();
    shownRulerSignature = '';
    drawRuler();
    placePlayhead();
    if (graph.isActive()) {
      graph.sync(duration);
    }
  });

  applyHeight();

  return {
    element,
    scroller,
    rulerCanvas,
    playhead,
    stepFrame,
    handleStepKey(event, direction) {
      const sculptingOrPainting = root.dataset.sculptMode === 'true' || Boolean(root.querySelector('.crucible-studio-drawer-tab[data-tab="paint"][aria-selected="true"]')) || root.dataset.meshEdit === 'true';
      if (root.dataset.workspace !== 'animate' || sculptingOrPainting || typingInField(event.target)) {
        return;
      }
      event.preventDefault?.();
      stepFrame(direction);
    },
    jumpToStart: () => moveTimeTo(0),
    jumpToEnd: () => moveTimeTo(duration),
    jumpToKey,
    getHeight: () => shownHeight,
    getZoom: () => zoom,
    setZoom,
    fit,
    graph,
    sync(nextDuration) {
      duration = nextDuration;
      zoom = clampDockZoom(zoom, duration);
      panel.sync(nextDuration);
      if (graph.isActive()) {
        panel.rowsElement.hidden = true;
        panel.editorElement.hidden = true;
        const { hasCurves } = graph.sync(duration);
        emptyNote.hidden = hasCurves;
      } else {
        graph.sync(duration);
        emptyNote.hidden = !panel.rowsElement.hidden;
      }
      emptyNote.textContent = controller.selectedNodeId ? EMPTY_PROMPT_NO_KEYS : EMPTY_PROMPT_NO_PART;
      if (!heightMeasured) {
        heightMeasured = true;
        measureRail();
        applyHeight();
      }
      syncAddKey();
      placeFoldedControls();
      applyHeightWhenPartsChange();
      drawRuler();
      placePlayhead();
    },
    dispose() {
      disposers.splice(0).forEach(dispose => dispose());
    },
  };
}
