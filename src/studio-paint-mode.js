// Interactive Paint Modes tab panel (Weight Paint, Vertex Paint, Texture Paint), lazy-loaded via studio-paint-mode-tab.js.
// Integrates with mesh-weight-modifiers.js (Weight Paint), vertex_color + curvature/AO bakes (Vertex Paint),
// paint-map.js + export-png.js (Texture Paint), and globalThis.crucibleShell?.agentContext?.ask (AI Paint Assist).
import { polygonMeshOf } from './agent-mesh.js';
import { encodePng } from './export-png.js';
import { meshBounds, vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { WEIGHT_FALLOFF_TYPES } from './mesh-weight-modifiers.js';
import { bakePaintMap, readPaintSettings } from './paint-map.js';
import { blendChannel } from './paint-stroke-modes.js';
import { hexToLinearRgb } from './studio-controller.js';
import { resolveAgentAsk } from './studio-agent-context.js';
import { planDirtyVertexColorEdits } from './studio-dirty-vertex-colors.js';
import { nodeGeometrySpec, planOwnMesh } from './studio-own-mesh.js';
import { buildStrokeModeRows, defaultStrokeModes } from './studio-paint-stroke-modes.js';
import { attachViewportPaint, createViewportPaint, paintStrokesOf } from './studio-paint-strokes.js';
import { planSmearWeightEdits, sampleWeightBrush } from './studio-paint-weights.js';
import { planWhiteTint, vertexColorNote, vertexStrokeCount } from './studio-vertex-paint-strokes.js';

export const PAINT_TARGETS = Object.freeze([
  Object.freeze({ id: 'texture', label: 'Texture' }),
  Object.freeze({ id: 'vertex', label: 'Vertex colors' }),
]);

function strokeCountOf(recipe, nodeId) {
  return paintStrokesOf(recipe, nodeId).length + vertexStrokeCount(recipe, nodeId);
}
import { registerStudioStyle } from './studio-registry.js';

const PAINT_STYLE_ID = 'crucible-studio-paint-styles';
const TEXTURE_SIZE = 128;
const HISTOGRAM_BUCKETS = 16;
const MAX_FACE_SELECTION = 2048;

export const PAINT_MODES = Object.freeze([
  Object.freeze({ id: 'weight', label: 'Weight Paint', shortLabel: 'Weight' }),
  Object.freeze({ id: 'vertex', label: 'Vertex Paint', shortLabel: 'Vertex' }),
  Object.freeze({ id: 'texture', label: 'Texture Paint', shortLabel: 'Texture' }),
]);

export const WEIGHT_BRUSHES = Object.freeze([
  Object.freeze({ id: 'paint', label: 'Paint' }),
  Object.freeze({ id: 'subtract', label: 'Subtract' }),
  Object.freeze({ id: 'smooth', label: 'Smooth' }),
  Object.freeze({ id: 'normalize', label: 'Normalize' }),
  Object.freeze({ id: 'smear', label: 'Smear' }),
  Object.freeze({ id: 'sample', label: 'Sample' }),
]);

export const VERTEX_BLEND_MODES = Object.freeze([
  Object.freeze({ id: 'mix', label: 'Mix' }),
  Object.freeze({ id: 'multiply', label: 'Multiply' }),
  Object.freeze({ id: 'screen', label: 'Screen' }),
  Object.freeze({ id: 'overlay', label: 'Overlay' }),
  Object.freeze({ id: 'add', label: 'Add' }),
  Object.freeze({ id: 'subtract', label: 'Subtract' }),
  Object.freeze({ id: 'darken', label: 'Darken' }),
  Object.freeze({ id: 'lighten', label: 'Lighten' }),
]);

export const TEXTURE_CHANNELS = Object.freeze([
  Object.freeze({ id: 'color', label: 'Base Color' }),
  Object.freeze({ id: 'roughness', label: 'Roughness' }),
  Object.freeze({ id: 'metallic', label: 'Metallic' }),
  Object.freeze({ id: 'bump', label: 'Bump' }),
]);

export const TEXTURE_TOOLS = Object.freeze([
  Object.freeze({ id: 'brush', label: 'Brush' }),
  Object.freeze({ id: 'eraser', label: 'Eraser' }),
  Object.freeze({ id: 'fill', label: 'Fill' }),
]);

export const PAINT_MODE_CSS = `
.crucible-studio .crucible-studio-paint-body {
  padding: var(--studio-space-12);
}
.crucible-studio-paint {
  display: grid;
  gap: var(--studio-space-12);
  min-inline-size: 0;
}
.crucible-studio-paint [hidden] {
  display: none;
}
.crucible-studio-paint-sections {
  display: grid;
  gap: var(--studio-space-12);
  min-inline-size: 0;
}
.crucible-studio-paint-col {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-paint-modes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-paint-mode-btn {
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4);
  border: 1px solid transparent;
  border-radius: var(--studio-radius-control);
  font-size: 11px;
  font-weight: 500;
  color: var(--studio-muted);
  background: transparent;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crucible-studio button.crucible-studio-paint-mode-btn[aria-selected="true"] {
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
  border-color: var(--studio-border);
  font-weight: 600;
}
.crucible-studio-paint-card {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  padding: 0;
  min-inline-size: 0;
}
.crucible-studio-paint-card-grid {
  display: grid;
  align-items: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-paint-tex-only {
  display: grid;
  align-content: start;
  gap: var(--studio-space-8);
  min-inline-size: 0;
}
.crucible-studio-paint-heading {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-paint-heading .crucible-studio-icon {
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-muted);
}
.crucible-studio-paint-row {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr);
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio-paint-label {
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-paint-control-group {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  min-inline-size: 0;
}
.crucible-studio-paint-range {
  flex: 1 1 auto;
  min-inline-size: 0;
}
.crucible-studio-paint-readout {
  min-inline-size: 34px;
  text-align: end;
  font-family: var(--studio-font-mono);
  font-size: 11px;
  color: var(--studio-text);
}
.crucible-studio-paint-select,
.crucible-studio-paint-input {
  inline-size: 100%;
  min-inline-size: 0;
  block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-paint-color-input {
  flex: 0 0 auto;
  inline-size: 28px;
  block-size: 28px;
  padding: 0;
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: transparent;
  cursor: pointer;
}
.crucible-studio-paint-canvas {
  display: block;
  inline-size: 100%;
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-bg);
  cursor: crosshair;
  touch-action: none;
}
.crucible-studio-paint-heatmap {
  block-size: 88px;
}
.crucible-studio-paint-tex-canvas {
  inline-size: 100%;
  max-inline-size: 168px;
  aspect-ratio: 1;
  block-size: auto;
}
.crucible-studio-paint-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-paint-btn {
  flex: 0 1 auto;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  font-size: 11.5px;
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-text) 5%, transparent);
}
.crucible-studio button.crucible-studio-paint-btn[data-paint-stroke-symmetry] {
  flex: 0 0 auto;
  min-inline-size: 32px;
  text-align: center;
}
.crucible-studio button.crucible-studio-paint-btn[aria-pressed="true"] {
  background: color-mix(in srgb, var(--studio-accent) 18%, transparent);
  border-color: color-mix(in srgb, var(--studio-accent) 55%, var(--studio-border));
}
.crucible-studio button.crucible-studio-paint-ai-btn {
  flex: 1 1 auto;
  justify-content: flex-start;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  font-size: 11.5px;
  color: var(--studio-text);
  background: color-mix(in srgb, var(--studio-accent) 8%, transparent);
}
.crucible-studio-paint-stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-8);
  font-family: var(--studio-font-mono);
  font-size: 11px;
  color: var(--studio-muted);
}
`;

registerStudioStyle(PAINT_MODE_CSS);

function ensurePaintStyles(documentReference) {
  if (!documentReference?.head) return;
  if (documentReference.getElementById?.(PAINT_STYLE_ID)) return;
  const style = documentReference.createElement('style');
  style.id = PAINT_STYLE_ID;
  style.textContent = PAINT_MODE_CSS;
  documentReference.head.append(style);
}

function clampUnit(value) {
  return Math.min(1, Math.max(0, value));
}

function parseHexRgba(hex, alpha = 1) {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#fc9132';
  return [
    Number.parseInt(clean.slice(1, 3), 16),
    Number.parseInt(clean.slice(3, 5), 16),
    Number.parseInt(clean.slice(5, 7), 16),
    Math.round(clampUnit(alpha) * 255),
  ];
}

function weightHeatmapCssColor(weight) {
  const clamped = clampUnit(weight);
  const hue = Math.round((1 - clamped) * 240);
  return `hsl(${hue}, 82%, 52%)`;
}

/** Computes a bucketed histogram and summary statistics for vertex weight values. */
export function computeWeightHistogram(weights, bucketCount = HISTOGRAM_BUCKETS) {
  const buckets = new Array(bucketCount).fill(0);
  if (!weights || weights.length === 0) {
    return { buckets, min: 0, max: 0, mean: 0, weightedCount: 0, totalCount: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let weightedCount = 0;
  for (let index = 0; index < weights.length; index += 1) {
    const value = clampUnit(weights[index]);
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    if (value > 0.001) weightedCount += 1;
    const bucket = Math.min(bucketCount - 1, Math.floor(value * bucketCount));
    buckets[bucket] += 1;
  }
  return {
    buckets,
    min: Math.round(min * 100) / 100,
    max: Math.round(max * 100) / 100,
    mean: Math.round((sum / weights.length) * 100) / 100,
    weightedCount,
    totalCount: weights.length,
  };
}

/** Computes the blended linear RGB vertex color `[r, g, b]` for `Fill Color` or brush strokes. */
export function blendVertexRgb(baseLinearRgb, targetHex, blendMode, strength, alpha = 1) {
  const target = hexToLinearRgb(targetHex);
  const weight = clampUnit(strength) * clampUnit(alpha);
  const mode = blendMode === 'mix' ? 'normal' : blendMode;
  return baseLinearRgb.map((base, channel) => {
    const mixed = clampUnit(blendChannel(mode, base, target[channel]));
    return Math.round(clampUnit(base + (mixed - base) * weight) * 10000) / 10000;
  });
}

function defaultChannelRgba(channel) {
  if (channel === 'roughness') return [180, 180, 180, 255];
  if (channel === 'metallic') return [0, 0, 0, 255];
  if (channel === 'bump') return [128, 128, 128, 255];
  return [220, 218, 212, 255];
}

/** Creates an RGBA texture buffer initialized for the given PBR channel. */
export function createTextureBuffer(size = TEXTURE_SIZE, channel = 'color') {
  const pixels = new Uint8ClampedArray(size * size * 4);
  const [red, green, blue, alpha] = defaultChannelRgba(channel);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = red;
    pixels[offset + 1] = green;
    pixels[offset + 2] = blue;
    pixels[offset + 3] = alpha;
  }
  return pixels;
}

/** Paints a soft circular dab onto an RGBA texture buffer in UV `[0..1]` space. */
export function paintTextureDab(pixels, size, u, v, { radius = 0.12, strength = 0.75, falloff = 'smooth', color = '#fc9132', erase = false, channel = 'color' }) {
  const clampedU = clampUnit(u);
  const clampedV = clampUnit(v);
  const radiusPixels = Math.max(1, radius * size * 0.35);
  const centerX = clampedU * size;
  const centerY = (1 - clampedV) * size;
  const minX = Math.max(0, Math.floor(centerX - radiusPixels));
  const maxX = Math.min(size - 1, Math.ceil(centerX + radiusPixels));
  const minY = Math.max(0, Math.floor(centerY - radiusPixels));
  const maxY = Math.min(size - 1, Math.ceil(centerY + radiusPixels));
  const [targetR, targetG, targetB] = erase ? defaultChannelRgba(channel) : parseHexRgba(color, 1);

  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      const dist = Math.hypot(px + 0.5 - centerX, py + 0.5 - centerY) / radiusPixels;
      if (dist > 1) continue;
      let t = 1 - dist;
      if (falloff === 'smooth') t = t * t * (3 - 2 * t);
      else if (falloff === 'step') t = 1;
      else if (falloff === 'sharp') t = t * t;
      else if (falloff === 'sphere') t = Math.sqrt(Math.max(0, 1 - dist * dist));
      else if (falloff === 'root') t = Math.sqrt(t);
      const alpha = clampUnit(strength * t);
      const offset = (py * size + px) * 4;
      pixels[offset] = Math.round(pixels[offset] + (targetR - pixels[offset]) * alpha);
      pixels[offset + 1] = Math.round(pixels[offset + 1] + (targetG - pixels[offset + 1]) * alpha);
      pixels[offset + 2] = Math.round(pixels[offset + 2] + (targetB - pixels[offset + 2]) * alpha);
      pixels[offset + 3] = 255;
    }
  }
}

function facesNearNormalizedPoint(mesh, normX, normY, radius) {
  if (!mesh || mesh.faceCount === 0) return [];
  const bounds = meshBounds(mesh);
  const spanX = Math.max(1e-5, bounds.max[0] - bounds.min[0]);
  const spanY = Math.max(1e-5, bounds.max[1] - bounds.min[1]);
  const targetX = bounds.min[0] + clampUnit(normX) * spanX;
  const targetY = bounds.min[1] + clampUnit(1 - normY) * spanY;
  const worldRadius = Math.max(spanX, spanY) * Math.max(0.05, radius * 0.5);
  const faces = [];
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let cx = 0;
    let cy = 0;
    const count = Math.max(1, end - start);
    for (let corner = start; corner < end; corner += 1) {
      const vertex = mesh.cornerVertices[corner];
      cx += mesh.positions[vertex * 3];
      cy += mesh.positions[vertex * 3 + 1];
    }
    cx /= count;
    cy /= count;
    if (Math.hypot(cx - targetX, cy - targetY) <= worldRadius) {
      faces.push(face);
    }
  }
  return faces.slice(0, MAX_FACE_SELECTION);
}

function mapUvToMeshPoint(mesh, u, v) {
  const uvData = mesh?.attributes?.corner?.uv?.data;
  if (!mesh || !uvData) return [u - 0.5, 0, v - 0.5];
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    for (let corner = start + 1; corner < end - 1; corner += 1) {
      const corners = [start, corner, corner + 1];
      const u0 = uvData[corners[0] * 2];
      const v0 = uvData[corners[0] * 2 + 1];
      const u1 = uvData[corners[1] * 2];
      const v1 = uvData[corners[1] * 2 + 1];
      const u2 = uvData[corners[2] * 2];
      const v2 = uvData[corners[2] * 2 + 1];
      const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
      if (Math.abs(denom) < 1e-10) continue;
      const weightA = ((v1 - v2) * (u - u2) + (u2 - u1) * (v - v2)) / denom;
      const weightB = ((v2 - v0) * (u - u2) + (u0 - u2) * (v - v2)) / denom;
      const weightC = 1 - weightA - weightB;
      if (weightA >= -1e-4 && weightB >= -1e-4 && weightC >= -1e-4) {
        const verts = corners.map(item => mesh.cornerVertices[item]);
        return [0, 1, 2].map(axis => (
          weightA * mesh.positions[verts[0] * 3 + axis]
          + weightB * mesh.positions[verts[1] * 3 + axis]
          + weightC * mesh.positions[verts[2] * 3 + axis]
        ));
      }
    }
  }
  return [u - 0.5, 0, v - 0.5];
}

function meanCornerLinearColor(mesh) {
  const colorAttr = mesh?.attributes?.corner?.color;
  if (!colorAttr || colorAttr.size !== 3 || colorAttr.data.length < 3) return [1, 1, 1];
  const count = colorAttr.data.length / 3;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  for (let index = 0; index < count; index += 1) {
    rSum += colorAttr.data[index * 3];
    gSum += colorAttr.data[index * 3 + 1];
    bSum += colorAttr.data[index * 3 + 2];
  }
  return [rSum / count, gSum / count, bSum / count];
}

/** Creates the Weight / Vertex / Texture Paint Mode inspector panel. */
export function createPaintModePanel({ documentReference, controller, announce = () => {}, builders }) {
  ensurePaintStyles(documentReference);
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-paint' });
  const emptyMessage = createElement(documentReference, 'p', {
    className: 'crucible-studio-panel-empty',
    textContent: 'Select a mesh or shape to paint weights, vertex colors, or textures.',
  });
  const container = createElement(documentReference, 'div', { className: 'crucible-studio-paint-sections', hidden: true });

  const state = {
    mode: 'weight',
    radius: 0.25,
    strength: 0.75,
    falloff: 'smooth',
    color: '#fc9132',
    alpha: 1,
    weightBrush: 'paint',
    selectedGroup: '',
    blendMode: 'mix',
    textureChannel: 'color',
    textureTool: 'brush',
    paintTarget: 'texture',
    ...defaultStrokeModes(),
    textureBuffers: new Map(),
    textureStrokes: new Map(),
  };

  let currentTarget = null;
  let currentPart = null;
  let currentMesh = null;
  let weightDrag = null;
  let isDrawingTexture = false;
  let activeTextureStrokePoints = [];
  let detachViewport = null;
  // The toast that says a stroke was saved belongs to that stroke: undo or redo changes the count, and sync then clears it.
  let strokeToast = null;
  function announceStroke(message, savedStrokeNodeId) {
    announce(message);
    strokeToast = savedStrokeNodeId ? { nodeId: savedStrokeNodeId, count: strokeCountOf(controller.exportRecipe(), savedStrokeNodeId) } : null;
  }
  function clearStaleStrokeToast() {
    if (!strokeToast) return;
    if (strokeCountOf(controller.exportRecipe(), strokeToast.nodeId) === strokeToast.count) return;
    announce('');
    strokeToast = null;
  }
  const viewportPaint = createViewportPaint({
    controller,
    announce: announceStroke,
    getBrush: () => state,
    getTarget: () => state.paintTarget,
    isEnabled: () => state.mode === 'texture' && (state.paintTarget === 'vertex' || (state.textureTool === 'brush' && state.textureChannel === 'color')) && currentTarget !== null && !element.closest?.('[hidden]'),
  });

  // The viewport is outside this panel, so it is looked up once the panel sits in the page.
  function attachViewport() {
    if (detachViewport) return;
    const viewport = element.closest?.('.crucible-studio')?.querySelector?.('.crucible-studio-viewport');
    if (viewport) detachViewport = attachViewportPaint({ viewport, paint: viewportPaint, onChange: sync });
  }

  function bufferKey(nodeId, channel) {
    return `${nodeId ?? 'scene'}:${channel}`;
  }

  function activeBuffer() {
    const key = bufferKey(currentTarget?.nodeId, state.textureChannel);
    let buffer = state.textureBuffers.get(key);
    if (!buffer) {
      buffer = createTextureBuffer(TEXTURE_SIZE, state.textureChannel);
      state.textureBuffers.set(key, buffer);
    }
    return buffer;
  }

  function activeStrokesList() {
    const key = bufferKey(currentTarget?.nodeId, state.textureChannel);
    let list = state.textureStrokes.get(key);
    if (!list) {
      list = [];
      state.textureStrokes.set(key, list);
    }
    return list;
  }

  // Mode switcher (quiet text tabs)
  const modeButtons = new Map();
  const modeBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-modes', attributes: { role: 'tablist', 'aria-label': 'Paint mode' } },
    ...PAINT_MODES.map(entry => {
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-paint-mode-btn',
        textContent: entry.shortLabel,
        title: entry.label,
        dataset: { paintMode: entry.id },
        attributes: { role: 'tab', 'aria-label': entry.label, 'aria-selected': entry.id === state.mode ? 'true' : 'false' },
      });
      button.addEventListener('click', () => setMode(entry.id));
      modeButtons.set(entry.id, button);
      return button;
    }),
  );

  // Shared brush controls
  function buildRangeRow(label, { min, max, step, value, format }, onInput) {
    const readout = createElement(documentReference, 'span', { className: 'crucible-studio-paint-readout', textContent: format(value) });
    const input = createElement(documentReference, 'input', {
      type: 'range',
      className: 'crucible-studio-paint-range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(value),
      attributes: { 'aria-label': label },
    });
    input.addEventListener('input', () => {
      const numeric = Number(input.value);
      readout.textContent = format(numeric);
      onInput(numeric);
    });
    const row = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-row' },
      createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: label }),
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-control-group' }, input, readout),
    );
    return { row, input, readout };
  }

  const radiusControl = buildRangeRow('Radius', { min: 0.02, max: 2, step: 0.02, value: state.radius, format: value => value.toFixed(2) }, value => { state.radius = value; showStoredBrush(); });
  const strengthControl = buildRangeRow('Strength', { min: 0, max: 1, step: 0.01, value: state.strength, format: value => `${Math.round(value * 100)}%` }, value => { state.strength = value; showStoredBrush(); });
  function setBrushStrength(nextStrength) {
    const clamped = clampUnit(nextStrength);
    state.strength = clamped;
    strengthControl.input.value = String(Math.round(clamped * 100) / 100);
    strengthControl.readout.textContent = `${Math.round(clamped * 100)}%`;
    showStoredBrush();
  }

  const falloffSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-paint-select', attributes: { 'aria-label': 'Brush falloff' } },
    ...WEIGHT_FALLOFF_TYPES.map(kind => createElement(documentReference, 'option', { value: kind, textContent: kind[0].toUpperCase() + kind.slice(1) })),
  );
  falloffSelect.value = state.falloff;
  falloffSelect.addEventListener('change', () => { state.falloff = falloffSelect.value; showStoredBrush(); });
  const falloffRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Falloff' }),
    falloffSelect,
  );

  const colorPicker = createElement(documentReference, 'input', {
    type: 'color',
    className: 'crucible-studio-paint-color-input',
    value: state.color,
    attributes: { 'aria-label': 'Brush color' },
  });
  const colorHexInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-paint-input',
    value: state.color,
    maxLength: 7,
    attributes: { 'aria-label': 'Brush hex color' },
  });
  colorPicker.addEventListener('input', () => {
    state.color = colorPicker.value.toLowerCase();
    colorHexInput.value = state.color;
    showStoredBrush();
  });
  colorHexInput.addEventListener('change', () => {
    if (/^#[0-9a-fA-F]{6}$/.test(colorHexInput.value.trim())) {
      state.color = colorHexInput.value.trim().toLowerCase();
      colorPicker.value = state.color;
      showStoredBrush();
    } else {
      colorHexInput.value = state.color;
    }
  });
  const colorRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Color' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-control-group' }, colorPicker, colorHexInput),
  );

  const brushCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-heading' }, createIcon(documentReference, 'edit'), createElement(documentReference, 'span', { textContent: 'Brush' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-col' },
      radiusControl.row,
      strengthControl.row,
      falloffRow,
      colorRow,
    ),
  );

  function askPaintAi(prompt, extraContext) {
    const nodeLabel = currentTarget?.label ?? 'Scene';
    const contextText = `Node: ${nodeLabel} (${currentTarget?.nodeId ?? 'none'}), Mode: ${state.mode}, Radius: ${state.radius}, Strength: ${state.strength}, Falloff: ${state.falloff}, ${extraContext}`;
    const ask = resolveAgentAsk();
    if (typeof ask === 'function') {
      const items = currentTarget ? [{ kind: 'node', id: currentTarget.nodeId, label: nodeLabel }] : [];
      ask({ prompt: `${prompt}\n\n[Paint Context] ${contextText}`, items });
      announce(`Sent paint request to agent: ${prompt}`);
      return;
    }
    announce(`AI Paint Assist: ${prompt} (${contextText})`);
  }

  function applyMeshPaintEdits(edits, noticeText) {
    if (!currentTarget) {
      announce('Select a mesh or shape first.');
      return false;
    }
    try {
      const recipe = controller.exportRecipe();
      const own = planOwnMesh(recipe, currentTarget.nodeId);
      controller.applyImportOperations(
        [...own.operations, { type: 'edit-mesh', geometry: own.geometryId, edits }],
        { detail: { kind: 'topology', nodeId: currentTarget.nodeId } },
      );
      if (noticeText) announce(noticeText);
      sync();
      return true;
    } catch (error) {
      announce(error.message);
      return false;
    }
  }

  // --- 1. Weight Paint section ---
  const groupSelect = createElement(documentReference, 'select', {
    className: 'crucible-studio-paint-select',
    attributes: { 'aria-label': 'Vertex group or bone' },
  });
  groupSelect.addEventListener('change', () => {
    state.selectedGroup = groupSelect.value;
    drawWeightHeatmap();
  });
  const newGroupInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-paint-input',
    placeholder: 'New group name',
    attributes: { 'aria-label': 'New vertex group name' },
  });
  const addGroupBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Add',
    dataset: { paintAction: 'add-group' },
  });
  addGroupBtn.addEventListener('click', () => {
    const clean = newGroupInput.value.trim();
    if (!clean) return;
    state.selectedGroup = clean;
    newGroupInput.value = '';
    applyMeshPaintEdits([{ op: 'vertex_group', select: { all: true }, name: clean, weight: 0 }], `Created vertex group ${clean}`);
  });

  const weightBrushButtons = new Map();
  const weightBrushRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-actions' },
    ...WEIGHT_BRUSHES.map(brush => {
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-paint-btn',
        textContent: brush.label,
        dataset: { weightBrush: brush.id },
        attributes: { 'aria-pressed': brush.id === state.weightBrush ? 'true' : 'false' },
      });
      button.addEventListener('click', () => {
        state.weightBrush = brush.id;
        weightDrag = null;
        for (const [id, candidate] of weightBrushButtons) {
          candidate.setAttribute('aria-pressed', id === brush.id ? 'true' : 'false');
        }
      });
      weightBrushButtons.set(brush.id, button);
      return button;
    }),
  );

  const weightCanvas = createElement(documentReference, 'canvas', {
    className: 'crucible-studio-paint-canvas crucible-studio-paint-heatmap',
    width: 260,
    height: 96,
    attributes: { 'aria-label': 'Vertex weight heatmap' },
  });
  const weightStats = createElement(documentReference, 'div', { className: 'crucible-studio-paint-stats', textContent: 'No vertex group weights' });

  function currentWeightArray() {
    if (!currentMesh || !state.selectedGroup) return null;
    try {
      return vertexGroupWeights(currentMesh, state.selectedGroup);
    } catch {
      return null;
    }
  }

  function drawWeightHeatmap() {
    const weights = currentWeightArray();
    const summary = computeWeightHistogram(weights);
    weightStats.textContent = weights
      ? `Min ${summary.min} | Max ${summary.max} | Mean ${summary.mean} | Active ${summary.weightedCount}/${summary.totalCount}`
      : 'No vertex group weights yet';

    const ctx = weightCanvas.getContext?.('2d');
    if (!ctx) return;
    const { width, height } = weightCanvas;
    ctx.clearRect(0, 0, width, height);

    const maxBucket = Math.max(1, ...summary.buckets);
    const barWidth = width / summary.buckets.length;
    for (let index = 0; index < summary.buckets.length; index += 1) {
      const ratio = summary.buckets[index] / maxBucket;
      const barHeight = Math.round(ratio * (height - 16));
      ctx.fillStyle = weightHeatmapCssColor((index + 0.5) / summary.buckets.length);
      ctx.fillRect(index * barWidth + 1, height - barHeight - 2, Math.max(2, barWidth - 2), barHeight);
    }

    if (currentMesh && weights && currentMesh.vertexCount > 0) {
      const bounds = meshBounds(currentMesh);
      const spanX = Math.max(1e-5, bounds.max[0] - bounds.min[0]);
      const spanY = Math.max(1e-5, bounds.max[1] - bounds.min[1]);
      for (let vertex = 0; vertex < currentMesh.vertexCount; vertex += 1) {
        const px = ((currentMesh.positions[vertex * 3] - bounds.min[0]) / spanX) * (width - 12) + 6;
        const py = (1 - (currentMesh.positions[vertex * 3 + 1] - bounds.min[1]) / spanY) * (height - 12) + 6;
        ctx.fillStyle = weightHeatmapCssColor(weights[vertex]);
        ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
    }
  }

  function canvasNormPoint(event) {
    const rect = weightCanvas.getBoundingClientRect?.() ?? { left: 0, top: 0, width: weightCanvas.width, height: weightCanvas.height };
    const normX = clampUnit(((event.clientX ?? 0) - rect.left) / Math.max(1, rect.width));
    const normY = clampUnit(((event.clientY ?? 0) - rect.top) / Math.max(1, rect.height));
    return [normX, normY];
  }

  function applySampleWeight(normPoint) {
    if (!currentTarget || !currentMesh) {
      announce('Select a mesh or shape first.');
      return;
    }
    const outcome = sampleWeightBrush(currentMesh, state.selectedGroup || 'weights', normPoint);
    if (!outcome.ok) {
      announce(outcome.message);
      return;
    }
    setBrushStrength(outcome.weight);
    announce(outcome.message);
  }

  function applySmearStroke(normPoints) {
    if (!currentTarget || !currentMesh) {
      announce('Select a mesh or shape first.');
      return;
    }
    try {
      const recipe = controller.exportRecipe();
      const own = planOwnMesh(recipe, currentTarget.nodeId);
      const targetNode = recipe.nodes.find(candidate => candidate.id === currentTarget.nodeId);
      const spec = recipe.geometries?.find(candidate => candidate.id === own.geometryId) ?? nodeGeometrySpec(recipe, targetNode);
      const outcome = planSmearWeightEdits({
        partGeometry: currentPart?.geometry ?? null,
        currentMesh,
        group: state.selectedGroup || 'weights',
        normPoints,
        radius: state.radius,
        strength: state.strength,
        existingEditCount: spec?.edits?.length ?? 0,
      });
      if (!outcome.ok || outcome.edits.length === 0) {
        if (outcome.message) announce(outcome.message);
        return;
      }
      applyMeshPaintEdits(outcome.edits, outcome.message);
    } catch (error) {
      announce(error.message);
    }
  }

  function runWeightAction(brushMode, normPoint = null) {
    if (brushMode === 'sample') {
      applySampleWeight(normPoint);
      return;
    }
    if (brushMode === 'smear') {
      applySmearStroke(normPoint ? [normPoint] : null);
      return;
    }
    const group = state.selectedGroup || 'weights';
    const edits = [];
    const exists = currentMesh && vertexGroupNames(currentMesh).includes(group);
    if (!exists) {
      edits.push({ op: 'vertex_group', select: { all: true }, name: group, weight: 0 });
    }
    if (brushMode === 'normalize') {
      edits.push({ op: 'vertex_weight_edit', group, falloff: state.falloff, normalize: true });
    } else if (brushMode === 'smooth') {
      edits.push({ op: 'vertex_weight_edit', group, falloff: 'smooth', maskConstant: state.strength });
    } else {
      const faces = normPoint ? facesNearNormalizedPoint(currentMesh, normPoint[0], normPoint[1], state.radius) : [];
      const select = faces.length > 0 ? { faces } : { all: true };
      const targetWeight = brushMode === 'subtract' ? 0 : clampUnit(state.strength);
      edits.push({ op: 'vertex_group', select, name: group, weight: targetWeight });
    }
    applyMeshPaintEdits(edits, `Applied ${brushMode} weight to ${group}`);
  }

  weightCanvas.addEventListener('pointerdown', event => {
    const normPoint = canvasNormPoint(event);
    if (state.weightBrush === 'smear') {
      weightDrag = { points: [normPoint], pointerId: event.pointerId ?? null };
      try {
        weightCanvas.setPointerCapture?.(event.pointerId);
      } catch {}
      return;
    }
    runWeightAction(state.weightBrush, normPoint);
  });
  weightCanvas.addEventListener('pointermove', event => {
    if (!weightDrag || state.weightBrush !== 'smear') return;
    const normPoint = canvasNormPoint(event);
    const previousPoint = weightDrag.points[weightDrag.points.length - 1];
    if (Math.hypot(normPoint[0] - previousPoint[0], normPoint[1] - previousPoint[1]) > 1e-4) {
      weightDrag.points.push(normPoint);
    }
  });
  weightCanvas.addEventListener('pointerup', event => {
    if (!weightDrag) return;
    const points = weightDrag.points;
    weightDrag = null;
    try {
      weightCanvas.releasePointerCapture?.(event.pointerId);
    } catch {}
    applySmearStroke(points);
  });
  weightCanvas.addEventListener('pointercancel', () => {
    weightDrag = null;
  });

  const applyWeightBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Apply Brush',
    dataset: { paintAction: 'apply-weight' },
  });
  applyWeightBtn.addEventListener('click', () => runWeightAction(state.weightBrush, null));

  const normalizeWeightBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Normalize',
    dataset: { paintAction: 'normalize-weight' },
  });
  normalizeWeightBtn.addEventListener('click', () => runWeightAction('normalize', null));

  const aiAutoWeightsBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-ai-btn',
    textContent: 'AI Auto-Weights',
    dataset: { paintAi: 'auto-weights' },
  });
  aiAutoWeightsBtn.addEventListener('click', () => askPaintAi('Generate clean automatic bone weights for this mesh', `Group: ${state.selectedGroup || 'none'}`));

  const aiFixPinchBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-ai-btn',
    textContent: 'AI Fix Joint Pinch',
    dataset: { paintAi: 'fix-joint-pinch' },
  });
  aiFixPinchBtn.addEventListener('click', () => askPaintAi('Smooth and fix weight pinching around deformed joints', `Group: ${state.selectedGroup || 'none'}`));

  const weightSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-heading' }, createIcon(documentReference, 'node'), createElement(documentReference, 'span', { textContent: 'Weight Paint' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-card-grid crucible-studio-paint-card-grid--two' },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-paint-col' },
        createElement(documentReference, 'div', { className: 'crucible-studio-paint-row' }, createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Group' }), groupSelect),
        createElement(documentReference, 'div', { className: 'crucible-studio-paint-control-group' }, newGroupInput, addGroupBtn),
        weightBrushRow,
        createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, applyWeightBtn, normalizeWeightBtn),
        createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, aiAutoWeightsBtn, aiFixPinchBtn),
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-col' }, weightCanvas, weightStats),
    ),
  );

  // --- 2. Vertex Paint section ---
  const alphaControl = buildRangeRow('Alpha', { min: 0, max: 1, step: 0.05, value: state.alpha, format: value => `${Math.round(value * 100)}%` }, value => { state.alpha = value; });
  const blendSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-paint-select', attributes: { 'aria-label': 'Vertex blend mode' } },
    ...VERTEX_BLEND_MODES.map(mode => createElement(documentReference, 'option', { value: mode.id, textContent: mode.label })),
  );
  blendSelect.value = state.blendMode;
  blendSelect.addEventListener('change', () => { state.blendMode = blendSelect.value; });
  const blendRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Blend' }),
    blendSelect,
  );

  const fillVertexColorBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Fill Color',
    dataset: { paintAction: 'fill-vertex-color' },
  });
  fillVertexColorBtn.addEventListener('click', () => {
    const baseRgb = meanCornerLinearColor(currentMesh);
    const blended = blendVertexRgb(baseRgb, state.color, state.blendMode, state.strength, state.alpha);
    applyMeshPaintEdits([{ op: 'vertex_color', select: { all: true }, color: blended }], 'Filled vertex color');
  });

  const bakeCurvatureBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Bake Curvature',
    dataset: { paintAction: 'bake-curvature' },
  });
  bakeCurvatureBtn.addEventListener('click', () => {
    applyMeshPaintEdits([
      { op: 'vertex_group', select: { all: true }, name: 'curvature', measure: 'curvature', gain: 2 },
      { op: 'vertex_color', select: { all: true }, gradient: { group: 'curvature', colors: [[0.14, 0.12, 0.11], [0.78, 0.78, 0.78], [1, 0.96, 0.88]] } },
    ], 'Baked curvature to vertex colors');
  });

  const bakeAoBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Bake AO',
    dataset: { paintAction: 'bake-ao' },
  });
  bakeAoBtn.addEventListener('click', () => {
    applyMeshPaintEdits([
      { op: 'vertex_group', select: { all: true }, name: 'occlusion', measure: 'occlusion', rays: 16, seed: 0 },
      { op: 'vertex_color', select: { all: true }, gradient: { group: 'occlusion', colors: [[1, 1, 1], [0.1, 0.1, 0.12]] } },
    ], 'Baked AO to vertex colors');
  });

  const dirtyVertexColorsBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Dirty Vertex Colors',
    dataset: { paintAction: 'dirty-vertex-colors' },
  });
  dirtyVertexColorsBtn.addEventListener('click', () => {
    const edits = planDirtyVertexColorEdits({ vertexCount: currentMesh?.vertexCount ?? 0, strength: state.strength });
    applyMeshPaintEdits(edits, 'Baked dirty vertex colors');
  });

  const aiDirtMaskBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-ai-btn',
    textContent: 'AI Smart Dirt & Cavity Mask',
    dataset: { paintAi: 'smart-dirt-cavity' },
  });
  aiDirtMaskBtn.addEventListener('click', () => askPaintAi('Paint a smart dirt and cavity mask into vertex colors', `Blend: ${state.blendMode}, Color: ${state.color}`));

  const vertexSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-card', hidden: true },
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-heading' }, createIcon(documentReference, 'looks'), createElement(documentReference, 'span', { textContent: 'Vertex Paint' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-col crucible-studio-paint-compact' },
      alphaControl.row,
      blendRow,
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, fillVertexColorBtn, bakeCurvatureBtn, bakeAoBtn, dirtyVertexColorsBtn),
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, aiDirtMaskBtn),
    ),
  );

  // --- 3. Texture Paint section ---
  const channelSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-paint-select', attributes: { 'aria-label': 'Texture channel' } },
    ...TEXTURE_CHANNELS.map(channel => createElement(documentReference, 'option', { value: channel.id, textContent: channel.label })),
  );
  channelSelect.value = state.textureChannel;
  channelSelect.addEventListener('change', () => {
    state.textureChannel = channelSelect.value;
    showStoredBrush();
    drawTextureCanvas();
  });

  const texToolButtons = new Map();
  const texToolRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-actions' },
    ...TEXTURE_TOOLS.map(tool => {
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-paint-btn',
        textContent: tool.label,
        dataset: { textureTool: tool.id },
        attributes: { 'aria-pressed': tool.id === state.textureTool ? 'true' : 'false' },
      });
      button.addEventListener('click', () => {
        if (tool.id === 'fill') {
          fillActiveTexture();
          return;
        }
        state.textureTool = tool.id;
        for (const [id, candidate] of texToolButtons) {
          candidate.setAttribute('aria-pressed', id === tool.id ? 'true' : 'false');
        }
      });
      texToolButtons.set(tool.id, button);
      return button;
    }),
  );

  // The radius and strength readouts above show exactly what a stroke stores; the falloff sets its hardness.
  const storedBrushNote = createElement(documentReference, 'div', { className: 'crucible-studio-paint-label', dataset: { paintStored: 'brush' } });
  function showStoredBrush() {
    if (state.paintTarget === 'vertex') {
      storedBrushNote.textContent = 'Drag on the object to blend the brush color into the vertices under the brush.';
      return;
    }
    storedBrushNote.textContent = state.textureChannel === 'color'
      ? 'Drag on the object to paint a stroke into its material.'
      : 'Dragging on the object paints Base Color. Switch the channel to Base Color to paint it.';
  }

  const texCanvas = createElement(documentReference, 'canvas', {
    className: 'crucible-studio-paint-canvas crucible-studio-paint-tex-canvas',
    width: TEXTURE_SIZE,
    height: TEXTURE_SIZE,
    attributes: { 'aria-label': '2D texture paint canvas' },
  });

  function drawTextureCanvas() {
    const ctx = texCanvas.getContext?.('2d');
    if (!ctx) return;
    const buffer = activeBuffer();
    if (typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function') {
      const img = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
      img.data.set(buffer);
      ctx.putImageData(img, 0, 0);
    } else {
      ctx.clearRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
    }
    const uvData = currentMesh?.attributes?.corner?.uv?.data;
    if (uvData && currentMesh) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (let face = 0; face < currentMesh.faceCount; face += 1) {
        const start = currentMesh.faceOffsets[face];
        const end = currentMesh.faceOffsets[face + 1];
        for (let corner = start; corner < end; corner += 1) {
          const next = corner + 1 < end ? corner + 1 : start;
          ctx.moveTo(uvData[corner * 2] * TEXTURE_SIZE, (1 - uvData[corner * 2 + 1]) * TEXTURE_SIZE);
          ctx.lineTo(uvData[next * 2] * TEXTURE_SIZE, (1 - uvData[next * 2 + 1]) * TEXTURE_SIZE);
        }
      }
      ctx.stroke();
    }
  }

  function fillActiveTexture() {
    const buffer = activeBuffer();
    const [red, green, blue, alpha] = parseHexRgba(state.color, 1);
    for (let offset = 0; offset < buffer.length; offset += 4) {
      buffer[offset] = red;
      buffer[offset + 1] = green;
      buffer[offset + 2] = blue;
      buffer[offset + 3] = alpha;
    }
    drawTextureCanvas();
    announce(`Filled ${state.textureChannel} texture`);
  }

  function paintAtCanvasEvent(event) {
    const rect = texCanvas.getBoundingClientRect?.() ?? { left: 0, top: 0, width: texCanvas.width, height: texCanvas.height };
    const u = clampUnit(((event.clientX ?? 0) - rect.left) / Math.max(1, rect.width));
    const v = clampUnit(1 - ((event.clientY ?? 0) - rect.top) / Math.max(1, rect.height));
    paintTextureDab(activeBuffer(), TEXTURE_SIZE, u, v, {
      radius: state.radius,
      strength: state.strength,
      falloff: state.falloff,
      color: state.color,
      erase: state.textureTool === 'eraser',
      channel: state.textureChannel,
    });
    if (activeTextureStrokePoints.length < 32) {
      activeTextureStrokePoints.push(mapUvToMeshPoint(currentMesh, u, v));
    }
    drawTextureCanvas();
  }

  texCanvas.addEventListener('pointerdown', event => {
    isDrawingTexture = true;
    activeTextureStrokePoints = [];
    paintAtCanvasEvent(event);
  });
  texCanvas.addEventListener('pointermove', event => {
    if (!isDrawingTexture) return;
    paintAtCanvasEvent(event);
  });
  const finishTextureStroke = () => {
    if (!isDrawingTexture) return;
    isDrawingTexture = false;
    if (activeTextureStrokePoints.length > 0 && state.textureTool !== 'eraser') {
      const strokes = activeStrokesList();
      if (strokes.length >= 64) strokes.shift();
      strokes.push({
        points: activeTextureStrokePoints,
        radius: Math.max(0.02, state.radius),
        strength: state.strength,
        hardness: state.falloff === 'step' ? 1 : 0.5,
        color: state.color,
      });
    }
    activeTextureStrokePoints = [];
  };
  texCanvas.addEventListener('pointerup', finishTextureStroke);
  texCanvas.addEventListener('pointerleave', finishTextureStroke);

  function bake3dStrokesToCanvas() {
    const strokes = activeStrokesList();
    if (strokes.length === 0 || !currentMesh?.attributes?.corner?.uv?.data) return;
    const part = controller.scene?.parts?.find(candidate => candidate.name === currentTarget?.nodeId);
    if (!part?.geometry?.uvs) return;
    const output = state.textureChannel === 'color' ? 'color' : 'mask';
    const settings = readPaintSettings({ strokes, output, space: 'object' });
    const baked = bakePaintMap(part.geometry, settings, TEXTURE_SIZE);
    activeBuffer().set(baked.data);
    drawTextureCanvas();
    announce(`Baked ${strokes.length} paint stroke(s) via paint-map`);
  }

  function exportTexturePng() {
    const pngBytes = encodePng(activeBuffer(), TEXTURE_SIZE, TEXTURE_SIZE);
    const filename = `crucible-paint-${state.textureChannel}.png`;
    if (typeof URL?.createObjectURL === 'function' && typeof Blob === 'function') {
      const url = URL.createObjectURL(new Blob([pngBytes], { type: 'image/png' }));
      const link = createElement(documentReference, 'a', { href: url, download: filename });
      link.click?.();
      setTimeout?.(() => URL.revokeObjectURL?.(url), 1000);
    }
    announce(`Exported ${filename} (${pngBytes.byteLength} B)`);
    return pngBytes;
  }

  const bakeMapBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Bake Strokes',
    dataset: { paintAction: 'bake-paint-map' },
  });
  bakeMapBtn.addEventListener('click', bake3dStrokesToCanvas);

  const exportPngBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Export PNG',
    dataset: { paintAction: 'export-png' },
  });
  exportPngBtn.addEventListener('click', exportTexturePng);

  const aiEdgeWearBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-ai-btn',
    textContent: 'AI Paint Edge Wear & Weathering',
    dataset: { paintAi: 'edge-wear-weathering' },
  });
  aiEdgeWearBtn.addEventListener('click', () => askPaintAi('Paint realistic edge wear and weathering onto the active texture channel', `Channel: ${state.textureChannel}, Strokes: ${activeStrokesList().length}`));

  // Where a stroke goes: into the material's texture, or onto the vertices of the mesh (no UVs needed).
  const targetButtons = new Map();
  const targetRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-actions', attributes: { role: 'group', 'aria-label': 'Paint onto' } },
    ...PAINT_TARGETS.map(target => {
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-paint-btn',
        textContent: target.label,
        dataset: { paintTarget: target.id },
        attributes: { 'aria-pressed': target.id === state.paintTarget ? 'true' : 'false' },
      });
      button.addEventListener('click', () => setPaintTarget(target.id));
      targetButtons.set(target.id, button);
      return button;
    }),
  );

  const tintNote = createElement(documentReference, 'div', { className: 'crucible-studio-paint-label', dataset: { paintNote: 'vertex-tint' } });
  const whiteTintBtn = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-paint-btn',
    textContent: 'Set tint to white',
    dataset: { paintAction: 'white-tint' },
  });
  whiteTintBtn.addEventListener('click', () => {
    if (!currentTarget) return;
    const operations = planWhiteTint(controller.exportRecipe(), currentTarget.nodeId);
    if (operations.length === 0) return;
    controller.applyImportOperations(operations, { detail: { kind: 'material', nodeId: currentTarget.nodeId } });
    announce('Set the material tint to white');
    sync();
  });
  const tintBlock = createElement(documentReference, 'div', { className: 'crucible-studio-paint-col', hidden: true }, tintNote, createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, whiteTintBtn));

  const strokeModeRows = buildStrokeModeRows({ documentReference, createElement, brushState: state });

  const textureOnly = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-tex-only' },
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-col' },
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-row' }, createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Channel' }), channelSelect),
      texToolRow,
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, bakeMapBtn, exportPngBtn),
      createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, aiEdgeWearBtn),
    ),
    texCanvas,
  );

  const textureSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-card', hidden: true },
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-heading' }, createIcon(documentReference, 'material'), createElement(documentReference, 'span', { textContent: 'Texture Paint' })),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-paint-card-grid crucible-studio-paint-card-grid--tex' },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-paint-col' },
        targetRow,
        ...strokeModeRows,
        storedBrushNote,
        tintBlock,
      ),
      textureOnly,
    ),
  );

  function setPaintTarget(nextTarget) {
    if (!PAINT_TARGETS.some(target => target.id === nextTarget)) {
      throw new RangeError(`Unknown paint target "${String(nextTarget)}".`);
    }
    state.paintTarget = nextTarget;
    viewportPaint.cancel();
    for (const [id, button] of targetButtons) button.setAttribute('aria-pressed', id === nextTarget ? 'true' : 'false');
    textureOnly.hidden = nextTarget === 'vertex';
    showStoredBrush();
    showTintNote();
  }

  function showTintNote() {
    const note = state.paintTarget === 'vertex' && currentTarget ? vertexColorNote(controller.exportRecipe(), currentTarget.nodeId) : null;
    tintBlock.hidden = note === null;
    tintNote.textContent = note ?? '';
  }

  function setMode(nextMode) {
    if (!PAINT_MODES.some(entry => entry.id === nextMode)) {
      throw new RangeError(`Unknown paint mode "${String(nextMode)}".`);
    }
    state.mode = nextMode;
    weightDrag = null;
    viewportPaint.cancel();
    for (const [id, button] of modeButtons) {
      button.setAttribute('aria-selected', id === nextMode ? 'true' : 'false');
    }
    weightSection.hidden = nextMode !== 'weight';
    vertexSection.hidden = nextMode !== 'vertex';
    textureSection.hidden = nextMode !== 'texture';
    if (nextMode === 'weight') drawWeightHeatmap();
    if (nextMode === 'texture') drawTextureCanvas();
  }

  container.append(modeBar, brushCard, weightSection, vertexSection, textureSection);
  element.append(emptyMessage, container);

  function refreshGroupOptions(recipe) {
    const meshGroups = currentMesh ? vertexGroupNames(currentMesh) : [];
    const boneNames = (recipe.armatures ?? []).flatMap(armature => (armature.bones ?? []).map(bone => bone.name));
    const names = [...new Set([...meshGroups, ...boneNames])];
    if (names.length === 0) names.push('weights');
    if (!names.includes(state.selectedGroup)) state.selectedGroup = names[0];
    groupSelect.replaceChildren(
      ...names.map(name => createElement(documentReference, 'option', { value: name, textContent: name })),
    );
    groupSelect.value = state.selectedGroup;
  }

  function sync() {
    clearStaleStrokeToast();
    const nodeId = controller.selectedNodeId;
    const recipe = controller.exportRecipe();
    const node = nodeId ? recipe.nodes.find(candidate => candidate.id === nodeId) : null;
    const spec = nodeGeometrySpec(recipe, node);
    if (!node || !spec) {
      currentTarget = null;
      currentPart = null;
      currentMesh = null;
      emptyMessage.hidden = false;
      container.hidden = true;
      return;
    }
    currentTarget = { nodeId: node.id, label: node.label || node.id, geometryId: spec.id ?? node.geometry ?? null };
    currentPart = controller.scene?.parts?.find(candidate => candidate.name === nodeId) ?? null;
    currentMesh = currentPart?.geometry ? polygonMeshOf(currentPart.geometry) : null;
    refreshGroupOptions(recipe);
    emptyMessage.hidden = true;
    container.hidden = false;
    drawWeightHeatmap();
    drawTextureCanvas();
    showStoredBrush();
    showTintNote();
    attachViewport();
  }

  return {
    element,
    sync,
    setMode,
    setPaintTarget,
    getState: () => ({ ...state }),
    exportTexturePng,
    dispose: () => detachViewport?.(),
    viewportPaint,
  };
}
