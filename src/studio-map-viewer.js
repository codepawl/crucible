// The Map viewer panel (#3875): the flat image of the selected part's baked and painted maps (base colour, roughness,
// metallic, normal, height, emission, the paint mask) laid out in UV space, so seams, stretched islands and missed
// spots show without exporting a file. Wheel zooms, drag pans, the UV wire overlay sits over the map and a readout
// under the pointer gives the texel, the UV and the value. The image work is in studio-map-viewer-image.js.
import { paintMap, readPaintSettings } from './paint-map.js';
import { registerStudioStyle } from './studio-registry.js';
import { paintStrokesOf } from './studio-paint-strokes.js';
import {
  clampView, emptyStateText, fitView, mapChannelsOf, readoutText, screenToImage, uvEdgesOf, zoomViewAt,
} from './studio-map-viewer-image.js';

const PAINT_MASK_RESOLUTION = 256;
const CANVAS_HEIGHT = 190;
const WHEEL_ZOOM_STEP = 1.0015;
const KEY_ZOOM_FACTOR = 1.25;
const KEY_PAN_PIXELS = 32;
const CHECKER_CELL = 8;

export const MAP_VIEWER_CSS = `
.crucible-studio .crucible-studio-map-body {
  min-inline-size: 0;
  max-inline-size: 100%;
  box-sizing: border-box;
  padding: var(--studio-space-8);
}
.crucible-studio-map-viewer {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-8);
}
.crucible-studio-map-viewer [hidden] {
  display: none;
}
.crucible-studio-map-body-grid {
  display: grid;
  grid-template-columns: minmax(150px, 220px) minmax(0, 1fr);
  align-items: start;
  gap: var(--studio-space-8);
}
.crucible-studio-map-side {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-8);
}
.crucible-studio-map-controls {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-map-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio-map-controls label {
  display: grid;
  gap: var(--studio-space-4);
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-map-controls select {
  min-block-size: 24px;
  max-inline-size: 100%;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  font-size: 11px;
  color: var(--studio-text);
  background: var(--studio-bg);
}
.crucible-studio button.crucible-studio-map-chip {
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 2px var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  font-size: 11px;
  color: var(--studio-muted);
  background: transparent;
}
.crucible-studio button.crucible-studio-map-chip[aria-pressed="true"] {
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-accent) 18%, transparent);
  border-color: color-mix(in srgb, var(--studio-accent) 55%, var(--studio-border));
}
.crucible-studio-map-canvas-wrap {
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-bg);
  overflow: hidden;
}
.crucible-studio-map-canvas {
  display: block;
  inline-size: 100%;
  block-size: ${CANVAS_HEIGHT}px;
  cursor: grab;
  touch-action: none;
}
.crucible-studio-map-canvas:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.crucible-studio-map-readout {
  min-block-size: 18px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--studio-muted);
  overflow-wrap: anywhere;
}
.crucible-studio-map-note {
  font-size: 11px;
  color: var(--studio-muted);
}
`;
registerStudioStyle(MAP_VIEWER_CSS);

// The panel loads after Studio has built its stylesheet, so it adds its own once.
const MAP_STYLE_ID = 'crucible-studio-map-styles';
function ensureMapStyles(documentReference) {
  if (!documentReference?.head || documentReference.getElementById?.(MAP_STYLE_ID)) return;
  const style = documentReference.createElement('style');
  style.id = MAP_STYLE_ID;
  style.textContent = MAP_VIEWER_CSS;
  documentReference.head.append(style);
}

const uvEdgeCache = new WeakMap();
function uvEdgesCached(geometry) {
  let edges = uvEdgeCache.get(geometry);
  if (!edges) {
    edges = uvEdgesOf(geometry);
    uvEdgeCache.set(geometry, edges);
  }
  return edges;
}

function paintMaskOf(controller, part, nodeId) {
  try {
    const strokes = paintStrokesOf(controller.exportRecipe(), nodeId);
    if (strokes.length === 0 || !part.geometry?.uvs) return null;
    return paintMap(part.geometry, readPaintSettings({ strokes, output: 'mask', space: 'object' }), PAINT_MASK_RESOLUTION, nodeId);
  } catch {
    return null;
  }
}

/** What the viewer shows for the selected part: its maps, its UV edges and, when there is nothing to show, why. */
export function resolveMapTarget(controller) {
  const nodeId = controller.selectedNodeId;
  const part = nodeId ? controller.scene?.parts?.find(candidate => candidate.name === nodeId) : null;
  if (!part) return { nodeId: null, channels: [], uv: null, emptyText: emptyStateText({ hasPart: false }) };
  const uv = part.geometry ? uvEdgesCached(part.geometry) : { edges: new Float32Array(0), truncated: false, hasUvs: false };
  const channels = uv.hasUvs ? mapChannelsOf(part.material, paintMaskOf(controller, part, nodeId)) : [];
  return { nodeId, channels, uv, emptyText: emptyStateText({ hasPart: true, hasUvs: uv.hasUvs, channelCount: channels.length }) };
}

const rendered = new WeakMap();
function renderedImage(documentReference, channel) {
  let byChannel = rendered.get(channel.image);
  if (!byChannel) {
    byChannel = new Map();
    rendered.set(channel.image, byChannel);
  }
  if (byChannel.has(channel.id)) return byChannel.get(channel.id);
  const { width, height, data } = channel.image;
  const surface = documentReference.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const context = surface.getContext?.('2d');
  if (!context) return null;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (channel.channel === null) {
      pixels.set([data[offset], data[offset + 1], data[offset + 2], channel.kind === 'color' ? data[offset + 3] : 255], offset);
    } else {
      const level = data[offset + channel.channel];
      pixels.set([level, level, level, 255], offset);
    }
  }
  context.putImageData(new ImageData(pixels, width, height), 0, 0);
  byChannel.set(channel.id, surface);
  return surface;
}

export function createMapViewerPanel({ documentReference, controller, builders }) {
  const { createElement } = builders;
  ensureMapStyles(documentReference);
  const state = { channelId: null, overlay: true, view: { zoom: 1, panX: 0, panY: 0 }, fitted: true, target: null, lastKey: '' };
  let drag = null;

  const element = createElement(documentReference, 'div', { className: 'crucible-studio-map-viewer' });
  const emptyMessage = createElement(documentReference, 'p', { className: 'crucible-studio-panel-empty', dataset: { mapEmpty: 'true' } });
  const channelSelect = createElement(documentReference, 'select', { id: 'crucible-studio-map-channel', dataset: { mapChannel: 'true' } });
  const channelLabel = createElement(documentReference, 'label', { textContent: 'Map' }, channelSelect);
  channelLabel.htmlFor = 'crucible-studio-map-channel';
  const overlayButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-map-chip', textContent: 'UV wire', title: 'Draw the part\'s UV edges over the map', attributes: { 'aria-pressed': 'true' }, dataset: { mapOverlay: 'true' } });
  const fitButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-map-chip', textContent: 'Fit', title: 'Fit the map to the panel (0)', dataset: { mapFit: 'true' } });
  const buttons = createElement(documentReference, 'div', { className: 'crucible-studio-map-buttons' }, overlayButton, fitButton);
  const controls = createElement(documentReference, 'div', { className: 'crucible-studio-map-controls' }, channelLabel, buttons);
  const canvas = createElement(documentReference, 'canvas', {
    className: 'crucible-studio-map-canvas',
    width: 280,
    height: CANVAS_HEIGHT,
    tabIndex: 0,
    attributes: { 'aria-label': 'Map. Plus and minus zoom, arrow keys pan, zero fits.', role: 'img' },
  });
  const canvasWrap = createElement(documentReference, 'div', { className: 'crucible-studio-map-canvas-wrap' }, canvas);
  const readout = createElement(documentReference, 'div', { className: 'crucible-studio-map-readout', dataset: { mapReadout: 'true' } });
  const note = createElement(documentReference, 'div', { className: 'crucible-studio-map-note', dataset: { mapNote: 'true' } });
  const side = createElement(documentReference, 'div', { className: 'crucible-studio-map-side' }, controls, readout, note);
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-map-body-grid', hidden: true }, side, canvasWrap);
  element.append(emptyMessage, body);

  const currentChannel = () => state.target?.channels.find(channel => channel.id === state.channelId) ?? null;
  const boxOf = () => ({ width: canvas.clientWidth || canvas.width, height: canvas.clientHeight || canvas.height });

  function tokenColor(name) {
    const resolved = globalThis.getComputedStyle?.(canvas)?.getPropertyValue(name)?.trim();
    return resolved || null;
  }

  function drawChecker(context, rectangle) {
    const light = tokenColor('--studio-bg');
    const dark = tokenColor('--studio-border');
    if (!light || !dark) return;
    context.save();
    context.beginPath();
    context.rect(rectangle.x, rectangle.y, rectangle.width, rectangle.height);
    context.clip();
    for (let y = 0; y * CHECKER_CELL < rectangle.height; y += 1) {
      for (let x = 0; x * CHECKER_CELL < rectangle.width; x += 1) {
        context.fillStyle = (x + y) % 2 === 0 ? light : dark;
        context.fillRect(rectangle.x + x * CHECKER_CELL, rectangle.y + y * CHECKER_CELL, CHECKER_CELL, CHECKER_CELL);
      }
    }
    context.restore();
  }

  function drawOverlay(context, channel) {
    const { edges } = state.target.uv;
    if (!state.overlay || edges.length === 0) return;
    const { width, height } = channel.image;
    const { zoom, panX, panY } = state.view;
    context.beginPath();
    for (let index = 0; index < edges.length; index += 4) {
      context.moveTo(edges[index] * width * zoom + panX, edges[index + 1] * height * zoom + panY);
      context.lineTo(edges[index + 2] * width * zoom + panX, edges[index + 3] * height * zoom + panY);
    }
    context.strokeStyle = tokenColor('--studio-accent') ?? 'currentColor';
    context.lineWidth = 0.5;
    context.globalAlpha = 0.45;
    context.stroke();
    context.globalAlpha = 1;
  }

  function redraw() {
    const channel = currentChannel();
    const context = canvas.getContext?.('2d');
    if (!channel || !context) return;
    const box = boxOf();
    if (state.fitted) state.view = fitView(box.width, box.height, channel.image.width, channel.image.height);
    context.clearRect(0, 0, canvas.width, canvas.height);
    const { zoom, panX, panY } = state.view;
    const { width, height } = channel.image;
    drawChecker(context, { x: panX, y: panY, width: width * zoom, height: height * zoom });
    const surface = renderedImage(documentReference, channel);
    if (surface) {
      context.imageSmoothingEnabled = zoom < 2;
      context.drawImage(surface, panX, panY, width * zoom, height * zoom);
    }
    drawOverlay(context, channel);
  }

  function resizeCanvas() {
    const box = boxOf();
    if (canvas.width !== box.width || canvas.height !== box.height) {
      canvas.width = box.width;
      canvas.height = box.height;
    }
  }

  function setView(next) {
    const channel = currentChannel();
    if (!channel) return;
    const box = boxOf();
    state.view = clampView(next, box.width, box.height, channel.image.width, channel.image.height);
    state.fitted = false;
    redraw();
  }

  function zoomBy(factor, x, y) {
    const channel = currentChannel();
    if (!channel) return;
    const box = boxOf();
    state.view = zoomViewAt(state.view, factor, x ?? box.width / 2, y ?? box.height / 2, box.width, box.height, channel.image.width, channel.image.height);
    state.fitted = false;
    redraw();
  }

  function fit() {
    state.fitted = true;
    redraw();
  }

  function pointerPosition(event) {
    const bounds = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    return { x: (event.clientX ?? 0) - bounds.left, y: (event.clientY ?? 0) - bounds.top };
  }

  function updateReadout(event) {
    const channel = currentChannel();
    if (!channel) return;
    const { x, y } = pointerPosition(event);
    const point = screenToImage(state.view, x, y);
    readout.textContent = readoutText(channel, point.x, point.y);
  }

  canvas.addEventListener('wheel', event => {
    event.preventDefault?.();
    const { x, y } = pointerPosition(event);
    zoomBy(WHEEL_ZOOM_STEP ** -event.deltaY, x, y);
    updateReadout(event);
  }, { passive: false });
  canvas.addEventListener('pointerdown', event => {
    drag = { pointerId: event.pointerId, startX: event.clientX ?? 0, startY: event.clientY ?? 0, view: state.view };
    canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (drag) setView({ ...drag.view, panX: drag.view.panX + (event.clientX ?? 0) - drag.startX, panY: drag.view.panY + (event.clientY ?? 0) - drag.startY });
    updateReadout(event);
  });
  const endDrag = () => { drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { readout.textContent = ''; });
  canvas.addEventListener('keydown', event => {
    const pan = { ArrowLeft: [KEY_PAN_PIXELS, 0], ArrowRight: [-KEY_PAN_PIXELS, 0], ArrowUp: [0, KEY_PAN_PIXELS], ArrowDown: [0, -KEY_PAN_PIXELS] }[event.key];
    if (pan) setView({ ...state.view, panX: state.view.panX + pan[0], panY: state.view.panY + pan[1] });
    else if (event.key === '+' || event.key === '=') zoomBy(KEY_ZOOM_FACTOR);
    else if (event.key === '-' || event.key === '_') zoomBy(1 / KEY_ZOOM_FACTOR);
    else if (event.key === '0') fit();
    else return;
    event.preventDefault?.();
  });
  overlayButton.addEventListener('click', () => {
    state.overlay = !state.overlay;
    overlayButton.setAttribute('aria-pressed', state.overlay ? 'true' : 'false');
    redraw();
  });
  fitButton.addEventListener('click', fit);
  channelSelect.addEventListener('change', () => {
    state.channelId = channelSelect.value;
    readout.textContent = '';
    fit();
    updateNote();
  });
  globalThis.ResizeObserver && new globalThis.ResizeObserver(() => {
    resizeCanvas();
    redraw();
  }).observe(canvasWrap);

  function updateNote() {
    const truncated = state.target?.uv?.truncated;
    note.textContent = truncated ? 'The UV wire shows the first edges only; this part has more than the viewer draws.' : '';
  }

  function fillChannelPicker(channels) {
    channelSelect.replaceChildren(...channels.map(channel => createElement(documentReference, 'option', { value: channel.id, textContent: channel.label })));
    channelSelect.value = state.channelId;
  }

  function sync() {
    const target = resolveMapTarget(controller);
    const previousNode = state.target?.nodeId;
    state.target = target;
    emptyMessage.textContent = target.emptyText;
    emptyMessage.hidden = target.emptyText === '';
    body.hidden = target.emptyText !== '';
    if (target.emptyText !== '') return;
    if (!target.channels.some(channel => channel.id === state.channelId)) state.channelId = target.channels[0].id;
    if (previousNode !== target.nodeId) state.fitted = true;
    const key = target.channels.map(channel => channel.id).join(',');
    if (key !== state.lastKey) {
      state.lastKey = key;
      fillChannelPicker(target.channels);
    }
    channelSelect.value = state.channelId;
    updateNote();
    resizeCanvas();
    redraw();
  }

  return { element, sync, getState: () => ({ channelId: state.channelId, overlay: state.overlay, view: { ...state.view }, fitted: state.fitted }), dispose: () => {} };
}
