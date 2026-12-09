import { loadAgentSceneModules } from './agent-scene.js';
import { DEFAULT_SCENE_OUTPUT } from './scene-output.js';
import { selectedAgentItems } from './studio-agent-context.js';
import { registerStudioStyle } from './studio-registry.js';

const STYLE_MARKER = 'crucible-studio-grease-pencil-styles';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const SKETCH_WIDTH = 320;
const SKETCH_HEIGHT = 200;
const MAX_3D_STROKE_POINTS = 32;

export const GREASE_PENCIL_TOOLS = Object.freeze([
  Object.freeze({ id: 'draw', label: 'Draw', icon: 'note' }),
  Object.freeze({ id: 'erase', label: 'Erase', icon: 'remove' }),
  Object.freeze({ id: 'fill', label: 'Fill', icon: 'shadeSolid' }),
  Object.freeze({ id: 'sculpt', label: 'Sculpt Stroke', icon: 'proportional' }),
]);

export const GREASE_PENCIL_PALETTE = Object.freeze([
  Object.freeze({ id: 'ink', label: 'Ink', rgb: [241, 240, 236], linear: [0.89, 0.88, 0.85] }),
  Object.freeze({ id: 'amber', label: 'Amber', rgb: [252, 145, 50], linear: [0.97, 0.28, 0.03] }),
  Object.freeze({ id: 'mint', label: 'Mint', rgb: [95, 196, 138], linear: [0.11, 0.55, 0.25] }),
  Object.freeze({ id: 'coral', label: 'Coral', rgb: [224, 92, 92], linear: [0.75, 0.11, 0.11] }),
]);

const AI_SKETCH_PRESETS = Object.freeze([
  Object.freeze({ id: 'clean-smooth', label: 'Clean & smooth strokes', prompt: 'Clean and smooth the active Grease Pencil sketch strokes while keeping their silhouette.' }),
  Object.freeze({ id: 'sketch-to-prop', label: 'Convert sketch into 3D prop', prompt: 'Convert the current Grease Pencil sketch strokes into a clean 3D prop in the scene.' }),
  Object.freeze({ id: 'in-between', label: 'Generate in-between frame', prompt: 'Generate an interpolated in-between Grease Pencil frame between the surrounding keyframes.' }),
]);

export const STUDIO_GREASE_PENCIL_CSS = `
/* ${STYLE_MARKER} */
.crucible-studio .crucible-studio-grease-pencil-body { min-inline-size: 0; padding: var(--studio-space-12); }
.crucible-studio-gp {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-12);
  align-content: start;
}
.crucible-studio-gp [hidden] { display: none; }
.crucible-studio-gp-card {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
}
.crucible-studio-gp-tools {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-gp-tools > button {
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 28px;
  justify-content: flex-start;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11px;
  white-space: nowrap;
  background: var(--studio-panel);
  border-color: var(--studio-border);
}
.crucible-studio .crucible-studio-gp-tools > button[aria-pressed="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 16%, var(--studio-panel));
  color: var(--studio-text);
}
.crucible-studio-gp-pad {
  position: relative;
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-bg);
  overflow: hidden;
  touch-action: none;
}
.crucible-studio-gp-canvas {
  display: block;
  inline-size: 100%;
  block-size: auto;
  cursor: crosshair;
}
.crucible-studio-gp-svg {
  position: absolute;
  inset: 0;
  inline-size: 100%;
  block-size: 100%;
  pointer-events: none;
}
.crucible-studio-gp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-gp-row > select,
.crucible-studio-gp-row > input {
  min-inline-size: 92px;
  flex: 1 1 92px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-gp-row > button {
  flex: 1 1 auto;
  min-inline-size: 0;
  white-space: normal;
}
.crucible-studio-gp-field {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  align-items: center;
  gap: var(--studio-space-8);
  font-size: 11.5px;
  color: var(--studio-muted);
}
.crucible-studio-gp-field input,
.crucible-studio-gp-field select {
  inline-size: 100%;
  min-inline-size: 0;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  color: var(--studio-text);
  font-size: 11.5px;
}
.crucible-studio-gp-swatches {
  display: flex;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-gp-swatch {
  min-inline-size: 24px;
  min-block-size: 24px;
  padding: 0;
  border-radius: 999px;
  border: 2px solid var(--studio-border);
}
.crucible-studio .crucible-studio-gp-swatch[aria-pressed="true"] {
  border-color: var(--studio-accent);
  outline: 2px solid var(--studio-text);
  outline-offset: 1px;
}
.crucible-studio-gp-layers {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-4);
}
.crucible-studio-gp-layer {
  display: grid;
  min-inline-size: 0;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-panel);
  border: 1px solid var(--studio-border);
}
.crucible-studio-gp-layer[data-active="true"] {
  border-color: var(--studio-accent);
}
.crucible-studio-gp-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  font-size: 11.5px;
  font-weight: 600;
}
.crucible-studio-gp-ai {
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 8%, var(--studio-surface));
  border: 1px solid color-mix(in srgb, var(--studio-accent) 28%, transparent);
}
.crucible-studio-gp-ai-presets {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-gp-ai-presets > button {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 28px;
  justify-content: flex-start;
  text-align: start;
  white-space: normal;
  padding: var(--studio-space-4) var(--studio-space-8);
  font-size: 11px;
  background: var(--studio-panel);
  border-color: var(--studio-border);
}
`;

registerStudioStyle(STUDIO_GREASE_PENCIL_CSS);

function ensurePanelStyles(documentReference) {
  const styleElement = documentReference?.getElementById?.('crucible-studio-styles');
  if (styleElement && typeof styleElement.textContent === 'string' && !styleElement.textContent.includes(STYLE_MARKER)) {
    styleElement.textContent += `\n${STUDIO_GREASE_PENCIL_CSS}`;
  }
}

function rgbCss(rgb, alpha = 1) {
  return `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]} / ${alpha})`;
}

function askSketchAgent({ controller, prompt, announce, label }) {
  const items = selectedAgentItems(controller);
  const askHost = globalThis.crucibleShell?.agentContext?.ask;
  if (typeof askHost === 'function') {
    askHost({ prompt, items });
    announce(`${label} sent to agent`);
    return true;
  }
  announce(`${label}: ${prompt}`);
  return false;
}

function resamplePoints(points, maxCount) {
  if (points.length <= maxCount) return points;
  const sampled = [];
  for (let index = 0; index < maxCount; index++) {
    const mapped = Math.round((index / (maxCount - 1)) * (points.length - 1));
    sampled.push(points[mapped]);
  }
  return sampled;
}

/** Smooths a stroke's 2D points using a simple Laplacian neighbor average while keeping endpoints pinned. */
export function smoothStrokePoints(points, iterations = 1) {
  if (!Array.isArray(points) || points.length < 3) return points;
  let current = points.map(point => ({ ...point }));
  for (let pass = 0; pass < iterations; pass++) {
    const next = current.map(point => ({ ...point }));
    for (let index = 1; index < current.length - 1; index++) {
      next[index].x = (current[index - 1].x + current[index].x * 2 + current[index + 1].x) / 4;
      next[index].y = (current[index - 1].y + current[index].y * 2 + current[index + 1].y) / 4;
    }
    current = next;
  }
  return current;
}

/** Converts 2D Grease Pencil strokes into 3D recipe operations (`curve` or `mesh` tube). */
export function buildStroke3DOperations({ strokes, recipe, mode = 'curve', strokeWidth = 4 }) {
  const validStrokes = (strokes ?? []).filter(stroke => Array.isArray(stroke.points) && stroke.points.length >= 2);
  if (validStrokes.length === 0) {
    throw new RangeError('Draw at least one stroke with 2 or more points before converting to 3D.');
  }
  const existingGeoIds = new Set((recipe.geometries ?? []).map(geometry => geometry.id));
  const existingNodeIds = new Set((recipe.nodes ?? []).map(node => node.id));
  const existingMatIds = new Set((recipe.materials ?? []).map(material => material.id));
  const operations = [];

  let matIndex = 1;
  while (existingMatIds.has(`gp-ink-${matIndex}`)) matIndex += 1;
  const materialId = `gp-ink-${matIndex}`;
  const firstColor = validStrokes[0].linearColor ?? [0.89, 0.88, 0.85];
  operations.push({
    type: 'add-material',
    material: { id: materialId, tag: 'surface', color: firstColor, roughness: 0.55, metallic: 0.05 },
  });

  const radius = Math.max(0.015, Math.min(0.25, strokeWidth * 0.008));
  const mapPoint = point => {
    const worldX = Math.round((((point.x / SKETCH_WIDTH) - 0.5) * 4) * 1000) / 1000;
    const worldY = Math.round(((0.5 - (point.y / SKETCH_HEIGHT)) * 2.5 + 1.25) * 1000) / 1000;
    return [worldX, worldY, 0];
  };

  if (mode === 'mesh') {
    const createdNodes = [];
    validStrokes.forEach((stroke, strokeIndex) => {
      const points = resamplePoints(stroke.points, MAX_3D_STROKE_POINTS).map(mapPoint);
      const closed = Boolean(stroke.closed && points.length >= 3);
      let geoSuffix = strokeIndex + 1;
      while (existingGeoIds.has(`gp-mesh-${geoSuffix}`)) geoSuffix += 1;
      const geometryId = `gp-mesh-${geoSuffix}`;
      existingGeoIds.add(geometryId);

      let nodeSuffix = strokeIndex + 1;
      while (existingNodeIds.has(`sketch-mesh-${nodeSuffix}`)) nodeSuffix += 1;
      const nodeId = `sketch-mesh-${nodeSuffix}`;
      existingNodeIds.add(nodeId);

      operations.push({
        type: 'add-geometry',
        geometry: {
          id: geometryId,
          type: 'mesh',
          base: { type: 'tube', path: points, radius, segments: 32, radialSegments: 8, closed },
        },
      });
      operations.push({
        type: 'add-node',
        node: { id: nodeId, label: `Sketch Mesh ${nodeSuffix}`, geometry: geometryId, material: materialId, translation: [0, 0, 0] },
      });
      createdNodes.push(nodeId);
    });
    return { operations, primaryNodeId: createdNodes[0] };
  }

  let geoSuffix = 1;
  while (existingGeoIds.has(`gp-curve-${geoSuffix}`)) geoSuffix += 1;
  const geometryId = `gp-curve-${geoSuffix}`;

  let nodeSuffix = 1;
  while (existingNodeIds.has(`sketch-curve-${nodeSuffix}`)) nodeSuffix += 1;
  const nodeId = `sketch-curve-${nodeSuffix}`;

  const splines = validStrokes.map(stroke => ({
    points: resamplePoints(stroke.points, MAX_3D_STROKE_POINTS).map(mapPoint),
    closed: Boolean(stroke.closed && stroke.points.length >= 3),
  }));
  operations.push({
    type: 'add-geometry',
    geometry: {
      id: geometryId,
      type: 'curve',
      splines,
      radius,
      radialSegments: 8,
      resolution: 12,
    },
  });
  operations.push({
    type: 'add-node',
    node: { id: nodeId, label: `Sketch Curve ${nodeSuffix}`, geometry: geometryId, material: materialId, translation: [0, 0, 0] },
  });
  return { operations, primaryNodeId: nodeId };
}

function pointToStrokeDistance(pointX, pointY, stroke) {
  let minDistance = Infinity;
  for (const point of stroke.points) {
    const distance = Math.hypot(point.x - pointX, point.y - pointY);
    if (distance < minDistance) minDistance = distance;
  }
  return minDistance;
}

/** Creates the Grease Pencil studio panel (2D sketchpad, layer manager, onion skin, 3D conversion, AI Sketch Assist). */
export function createGreasePencilPanel({ documentReference, controller, announce, builders }) {
  ensurePanelStyles(documentReference);
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-gp' });

  let activeTool = 'draw';
  let strokeWidth = 4;
  let strokeOpacity = 1;
  let activeColor = GREASE_PENCIL_PALETTE[0];
  let onionSkinEnabled = false;
  let onionPrevFrames = 1;
  let onionNextFrames = 1;
  let viewportOverlayEnabled = false;
  let convertMode = 'curve';
  let activeLayerId = 'gp-layer-1';
  let nextLayerNumber = 2;
  let nextStrokeNumber = 1;
  let activeStroke = null;
  let lastSculptPoint = null;

  const layers = [
    { id: 'gp-layer-1', name: 'Sketch Layer 1', visible: true, locked: false, opacity: 1, frames: new Map() },
  ];

  function currentFrameNumber() {
    const fps = controller.exportRecipe().output?.fps ?? DEFAULT_SCENE_OUTPUT.fps;
    return Math.max(0, Math.round(controller.motionTime * fps));
  }

  function activeLayer() {
    return layers.find(layer => layer.id === activeLayerId) ?? layers[0];
  }

  function frameStrokes(layer, frameNumber) {
    if (!layer.frames.has(frameNumber)) layer.frames.set(frameNumber, []);
    return layer.frames.get(frameNumber);
  }

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error));
    }
  }

  // AI Sketch Assist
  const aiPromptInput = createElement(documentReference, 'input', {
    type: 'text',
    placeholder: 'Describe sketch cleanup or 3D conversion...',
    attributes: { 'aria-label': 'AI Sketch Assist prompt' },
  });
  const aiAskButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Ask AI',
    attributes: { 'aria-label': 'Send sketch prompt to AI' },
  });
  if (createIcon) aiAskButton.prepend(createIcon(documentReference, 'agent'));
  aiAskButton.addEventListener('click', () => {
    const prompt = aiPromptInput.value.trim() || 'Clean up Grease Pencil sketch strokes and suggest 3D conversion.';
    askSketchAgent({ controller, prompt, announce, label: 'AI Sketch Assist' });
  });

  const aiPresetButtons = AI_SKETCH_PRESETS.map(preset => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: preset.label,
      attributes: { 'aria-label': preset.label },
    });
    button.addEventListener('click', () => {
      if (preset.id === 'clean-smooth') {
        const layer = activeLayer();
        if (!layer.locked) {
          const strokes = frameStrokes(layer, currentFrameNumber());
          for (const stroke of strokes) {
            stroke.points = smoothStrokePoints(stroke.points, 2);
          }
          renderCanvas();
        }
      }
      askSketchAgent({ controller, prompt: preset.prompt, announce, label: preset.label });
    });
    return button;
  });

  const aiCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-gp-ai', attributes: { role: 'region', 'aria-label': 'AI Sketch Assist' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-head' }, createElement(documentReference, 'span', { textContent: 'AI Sketch Assist' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-row' }, aiPromptInput, aiAskButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-ai-presets' }, ...aiPresetButtons),
  );

  // Tool Palette & Brush Settings
  const toolButtons = new Map();
  const toolGrid = createElement(documentReference, 'div', { className: 'crucible-studio-gp-tools', attributes: { role: 'group', 'aria-label': 'Grease Pencil tools' } });
  for (const tool of GREASE_PENCIL_TOOLS) {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: tool.label,
      dataset: { gpTool: tool.id },
      attributes: { 'aria-pressed': tool.id === activeTool ? 'true' : 'false' },
    });
    if (createIcon) button.prepend(createIcon(documentReference, tool.icon));
    button.addEventListener('click', () => {
      activeTool = tool.id;
      syncToolbar();
    });
    toolButtons.set(tool.id, button);
    toolGrid.append(button);
  }

  const widthInput = createElement(documentReference, 'input', {
    type: 'range',
    min: '1',
    max: '32',
    step: '1',
    value: String(strokeWidth),
    attributes: { 'aria-label': 'Stroke width' },
  });
  widthInput.addEventListener('change', () => { strokeWidth = Number(widthInput.value); });

  const opacityInput = createElement(documentReference, 'input', {
    type: 'range',
    min: '0.05',
    max: '1',
    step: '0.05',
    value: String(strokeOpacity),
    attributes: { 'aria-label': 'Stroke opacity' },
  });
  opacityInput.addEventListener('change', () => { strokeOpacity = Number(opacityInput.value); });

  const swatchButtons = GREASE_PENCIL_PALETTE.map(entry => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-gp-swatch',
      attributes: { 'aria-label': `Color ${entry.label}`, 'aria-pressed': entry.id === activeColor.id ? 'true' : 'false' },
    });
    button.style.background = rgbCss(entry.rgb);
    button.addEventListener('click', () => {
      activeColor = entry;
      syncToolbar();
    });
    return { entry, button };
  });

  // Canvas 2D + SVG Overlay Sketchpad
  const canvas = createElement(documentReference, 'canvas', {
    className: 'crucible-studio-gp-canvas',
    width: SKETCH_WIDTH,
    height: SKETCH_HEIGHT,
    attributes: { 'aria-label': 'Grease Pencil sketchpad' },
  });
  const overlaySvg = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  overlaySvg.setAttribute('class', 'crucible-studio-gp-svg');
  overlaySvg.setAttribute('viewBox', `0 0 ${SKETCH_WIDTH} ${SKETCH_HEIGHT}`);
  overlaySvg.setAttribute('aria-hidden', 'true');

  const padElement = createElement(documentReference, 'div', { className: 'crucible-studio-gp-pad' }, canvas, overlaySvg);

  function padCoordinates(event) {
    const box = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0, width: SKETCH_WIDTH, height: SKETCH_HEIGHT };
    const width = Math.max(1, box.width || SKETCH_WIDTH);
    const height = Math.max(1, box.height || SKETCH_HEIGHT);
    return {
      x: Math.max(0, Math.min(SKETCH_WIDTH, ((event.clientX - box.left) / width) * SKETCH_WIDTH)),
      y: Math.max(0, Math.min(SKETCH_HEIGHT, ((event.clientY - box.top) / height) * SKETCH_HEIGHT)),
      pressure: typeof event.pressure === 'number' && event.pressure > 0 ? event.pressure : 1,
    };
  }

  function eraseAt(layer, frameNumber, coords) {
    const radius = Math.max(8, strokeWidth * 2);
    const current = frameStrokes(layer, frameNumber);
    const kept = current.filter(stroke => pointToStrokeDistance(coords.x, coords.y, stroke) > radius);
    if (kept.length !== current.length) {
      layer.frames.set(frameNumber, kept);
      renderCanvas();
    }
  }

  function fillAt(layer, frameNumber, coords) {
    const current = frameStrokes(layer, frameNumber);
    let nearest = null;
    let bestDistance = 48;
    for (const stroke of current) {
      const distance = pointToStrokeDistance(coords.x, coords.y, stroke);
      if (distance < bestDistance) {
        bestDistance = distance;
        nearest = stroke;
      }
    }
    if (nearest) {
      nearest.closed = true;
      nearest.filled = true;
      nearest.fillRgb = activeColor.rgb;
      nearest.opacity = strokeOpacity;
      renderCanvas();
      announce('Filled stroke region');
      return;
    }
    const radius = Math.max(14, strokeWidth * 3);
    const ring = [];
    for (let step = 0; step < 8; step++) {
      const angle = (step / 8) * Math.PI * 2;
      ring.push({ x: coords.x + Math.cos(angle) * radius, y: coords.y + Math.sin(angle) * radius, pressure: 1 });
    }
    current.push({
      id: `gp-stroke-${nextStrokeNumber++}`,
      points: ring,
      width: strokeWidth,
      opacity: strokeOpacity,
      rgb: activeColor.rgb,
      linearColor: activeColor.linear,
      closed: true,
      filled: true,
      fillRgb: activeColor.rgb,
    });
    renderCanvas();
    announce('Created filled stroke');
  }

  function sculptAt(layer, frameNumber, coords) {
    if (!lastSculptPoint) {
      lastSculptPoint = coords;
      return;
    }
    const deltaX = coords.x - lastSculptPoint.x;
    const deltaY = coords.y - lastSculptPoint.y;
    lastSculptPoint = coords;
    const radius = Math.max(28, strokeWidth * 5);
    for (const stroke of frameStrokes(layer, frameNumber)) {
      for (const point of stroke.points) {
        const distance = Math.hypot(point.x - coords.x, point.y - coords.y);
        if (distance < radius) {
          const weight = 1 - distance / radius;
          point.x += deltaX * weight;
          point.y += deltaY * weight;
        }
      }
    }
    renderCanvas();
  }

  canvas.addEventListener('pointerdown', event => {
    const layer = activeLayer();
    if (layer.locked) {
      announce(`Layer "${layer.name}" is locked.`);
      return;
    }
    const frameNumber = currentFrameNumber();
    const coords = padCoordinates(event);
    if (activeTool === 'erase') {
      activeStroke = { tool: 'erase' };
      eraseAt(layer, frameNumber, coords);
    } else if (activeTool === 'fill') {
      fillAt(layer, frameNumber, coords);
    } else if (activeTool === 'sculpt') {
      activeStroke = { tool: 'sculpt' };
      lastSculptPoint = coords;
    } else {
      const stroke = {
        id: `gp-stroke-${nextStrokeNumber++}`,
        points: [coords],
        width: strokeWidth,
        opacity: strokeOpacity,
        rgb: activeColor.rgb,
        linearColor: activeColor.linear,
        closed: false,
        filled: false,
      };
      frameStrokes(layer, frameNumber).push(stroke);
      activeStroke = { tool: 'draw', stroke };
      renderCanvas();
    }
  });

  canvas.addEventListener('pointermove', event => {
    if (!activeStroke) return;
    const layer = activeLayer();
    const frameNumber = currentFrameNumber();
    const coords = padCoordinates(event);
    if (activeStroke.tool === 'erase') {
      eraseAt(layer, frameNumber, coords);
    } else if (activeStroke.tool === 'sculpt') {
      sculptAt(layer, frameNumber, coords);
    } else if (activeStroke.tool === 'draw') {
      activeStroke.stroke.points.push(coords);
      renderCanvas();
    }
  });

  function finishPointer() {
    activeStroke = null;
    lastSculptPoint = null;
  }
  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', finishPointer);

  // Onion Skin & Viewport Overlay Controls
  const onionToggleButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Onion Skin',
    attributes: { 'aria-pressed': 'false' },
  });
  onionToggleButton.addEventListener('click', () => {
    onionSkinEnabled = !onionSkinEnabled;
    syncOnionControls();
    renderCanvas();
  });
  const onionPrevInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '0',
    max: '3',
    step: '1',
    value: String(onionPrevFrames),
    attributes: { 'aria-label': 'Onion skin previous frames' },
  });
  onionPrevInput.addEventListener('change', () => {
    onionPrevFrames = Math.max(0, Math.min(3, Math.round(Number(onionPrevInput.value))));
    renderCanvas();
  });
  const onionNextInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '0',
    max: '3',
    step: '1',
    value: String(onionNextFrames),
    attributes: { 'aria-label': 'Onion skin next frames' },
  });
  onionNextInput.addEventListener('change', () => {
    onionNextFrames = Math.max(0, Math.min(3, Math.round(Number(onionNextInput.value))));
    renderCanvas();
  });

  const viewportOverlayButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Viewport Overlay',
    attributes: { 'aria-pressed': 'false' },
  });
  viewportOverlayButton.addEventListener('click', () => {
    viewportOverlayEnabled = !viewportOverlayEnabled;
    viewportOverlayButton.setAttribute('aria-pressed', viewportOverlayEnabled ? 'true' : 'false');
    announce(`Viewport overlay ${viewportOverlayEnabled ? 'enabled' : 'disabled'}`);
  });

  // Convert Strokes to 3D Mesh / Curve
  const convertModeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Convert target type' } },
    createElement(documentReference, 'option', { value: 'curve', textContent: '3D Curve' }),
    createElement(documentReference, 'option', { value: 'mesh', textContent: '3D Mesh' }),
  );
  convertModeSelect.addEventListener('change', () => { convertMode = convertModeSelect.value; });

  const convertButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Convert Strokes to 3D',
    attributes: { 'aria-label': 'Convert Strokes to 3D Mesh or Curve' },
  });
  convertButton.addEventListener('click', () => {
    void convertActiveFrameTo3D();
  });

  async function convertActiveFrameTo3D() {
    const frameNumber = currentFrameNumber();
    const visibleStrokes = layers.filter(layer => layer.visible).flatMap(layer => frameStrokes(layer, frameNumber));
    try {
      const recipe = controller.exportRecipe();
      const { operations, primaryNodeId } = buildStroke3DOperations({
        strokes: visibleStrokes,
        recipe,
        mode: convertMode,
        strokeWidth,
      });
      const geometries = operations.filter(operation => operation.type === 'add-geometry').map(operation => operation.geometry);
      const nodes = operations.filter(operation => operation.type === 'add-node').map(operation => operation.node);
      await loadAgentSceneModules({ geometries, nodes });
      controller.applyImportOperations(operations, { selectNodeId: primaryNodeId, detail: { kind: 'topology', nodeId: primaryNodeId } });
      announce(`Converted ${visibleStrokes.length} stroke(s) to 3D ${convertMode}`);
      return primaryNodeId;
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  // Layer Manager
  const addLayerButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Layer' });
  if (createIcon) addLayerButton.prepend(createIcon(documentReference, 'add'));
  addLayerButton.addEventListener('click', () => {
    const newLayer = {
      id: `gp-layer-${nextLayerNumber}`,
      name: `Sketch Layer ${nextLayerNumber}`,
      visible: true,
      locked: false,
      opacity: 1,
      frames: new Map(),
    };
    nextLayerNumber += 1;
    layers.push(newLayer);
    activeLayerId = newLayer.id;
    syncLayers();
    renderCanvas();
    announce(`Added ${newLayer.name}`);
  });
  const layersListElement = createElement(documentReference, 'div', { className: 'crucible-studio-gp-layers' });

  const padCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-gp-card' },
    toolGrid,
    createElement(documentReference, 'label', { className: 'crucible-studio-gp-field' }, createElement(documentReference, 'span', { textContent: 'Width' }), widthInput),
    createElement(documentReference, 'label', { className: 'crucible-studio-gp-field' }, createElement(documentReference, 'span', { textContent: 'Opacity' }), opacityInput),
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-row' }, createElement(documentReference, 'span', { textContent: 'Color' }), createElement(documentReference, 'div', { className: 'crucible-studio-gp-swatches' }, ...swatchButtons.map(item => item.button))),
    padElement,
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-row' }, onionToggleButton, onionPrevInput, onionNextInput, viewportOverlayButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-row' }, convertModeSelect, convertButton),
  );

  const layersCard = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-gp-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-gp-head' }, createElement(documentReference, 'span', { textContent: 'Grease Pencil Layers' }), addLayerButton),
    layersListElement,
  );

  element.append(aiCard, padCard, layersCard);

  function syncToolbar() {
    for (const [id, button] of toolButtons.entries()) {
      button.setAttribute('aria-pressed', id === activeTool ? 'true' : 'false');
    }
    for (const { entry, button } of swatchButtons) {
      button.setAttribute('aria-pressed', entry.id === activeColor.id ? 'true' : 'false');
    }
  }

  function syncOnionControls() {
    onionToggleButton.setAttribute('aria-pressed', onionSkinEnabled ? 'true' : 'false');
  }

  function syncLayers() {
    layersListElement.replaceChildren(...layers.map((layer, index) => {
      const selectButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: layer.name,
        attributes: { 'aria-label': `Select ${layer.name}` },
      });
      selectButton.addEventListener('click', () => {
        activeLayerId = layer.id;
        syncLayers();
      });

      const hideButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: layer.visible ? 'Shown' : 'Hidden',
        attributes: { 'aria-label': `Toggle ${layer.name} visibility`, 'aria-pressed': layer.visible ? 'true' : 'false' },
      });
      hideButton.addEventListener('click', () => {
        layer.visible = !layer.visible;
        syncLayers();
        renderCanvas();
      });

      const lockButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: layer.locked ? 'Locked' : 'Unlocked',
        attributes: { 'aria-label': `Toggle ${layer.name} lock`, 'aria-pressed': layer.locked ? 'true' : 'false' },
      });
      lockButton.addEventListener('click', () => {
        layer.locked = !layer.locked;
        syncLayers();
      });

      const layerOpacityInput = createElement(documentReference, 'input', {
        type: 'range',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(layer.opacity),
        attributes: { 'aria-label': `${layer.name} opacity` },
      });
      layerOpacityInput.addEventListener('change', () => {
        layer.opacity = Number(layerOpacityInput.value);
        renderCanvas();
      });

      const controls = [hideButton, lockButton];
      if (layers.length > 1) {
        const removeButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: 'Delete',
          attributes: { 'aria-label': `Delete ${layer.name}` },
        });
        removeButton.addEventListener('click', () => {
          layers.splice(index, 1);
          if (activeLayerId === layer.id) activeLayerId = layers[0].id;
          syncLayers();
          renderCanvas();
        });
        controls.push(removeButton);
      }

      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-gp-layer', dataset: { active: layer.id === activeLayerId ? 'true' : 'false', layerId: layer.id } },
        createElement(documentReference, 'div', { className: 'crucible-studio-gp-head' }, selectButton, createElement(documentReference, 'div', { className: 'crucible-studio-gp-row' }, ...controls)),
        createElement(documentReference, 'label', { className: 'crucible-studio-gp-field' }, createElement(documentReference, 'span', { textContent: 'Opacity' }), layerOpacityInput),
      );
    }));
  }

  function renderCanvas() {
    const frameNumber = currentFrameNumber();
    const context2d = canvas.getContext?.('2d') ?? null;
    if (context2d) {
      context2d.clearRect(0, 0, SKETCH_WIDTH, SKETCH_HEIGHT);
    }
    const svgPaths = [];

    const drawStroke = (stroke, overrideRgb, opacityScale) => {
      if (!stroke.points.length) return;
      const strokeRgba = rgbCss(overrideRgb ?? stroke.rgb, Math.max(0.05, stroke.opacity * opacityScale));
      const pathString = stroke.points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ') + (stroke.closed ? ' Z' : '');
      const svgPath = documentReference.createElementNS(SVG_NAMESPACE, 'path');
      svgPath.setAttribute('d', pathString);
      svgPath.setAttribute('stroke', strokeRgba);
      svgPath.setAttribute('stroke-width', String(stroke.width));
      svgPath.setAttribute('stroke-linecap', 'round');
      svgPath.setAttribute('stroke-linejoin', 'round');
      svgPath.setAttribute('fill', stroke.filled ? rgbCss(overrideRgb ?? stroke.fillRgb ?? stroke.rgb, stroke.opacity * opacityScale * 0.45) : 'none');
      svgPaths.push(svgPath);

      if (context2d) {
        context2d.save();
        context2d.beginPath();
        stroke.points.forEach((point, index) => {
          if (index === 0) context2d.moveTo(point.x, point.y);
          else context2d.lineTo(point.x, point.y);
        });
        if (stroke.closed) context2d.closePath();
        if (stroke.filled) {
          context2d.fillStyle = rgbCss(overrideRgb ?? stroke.fillRgb ?? stroke.rgb, stroke.opacity * opacityScale * 0.45);
          context2d.fill();
        }
        context2d.strokeStyle = strokeRgba;
        context2d.lineWidth = stroke.width;
        context2d.lineCap = 'round';
        context2d.lineJoin = 'round';
        context2d.stroke();
        context2d.restore();
      }
    };

    if (onionSkinEnabled) {
      for (let offset = 1; offset <= onionPrevFrames; offset++) {
        const targetFrame = frameNumber - offset;
        if (targetFrame < 0) continue;
        for (const layer of layers) {
          if (!layer.visible) continue;
          for (const stroke of frameStrokes(layer, targetFrame)) {
            drawStroke(stroke, GREASE_PENCIL_PALETTE[1].rgb, 0.35 / offset);
          }
        }
      }
      for (let offset = 1; offset <= onionNextFrames; offset++) {
        const targetFrame = frameNumber + offset;
        for (const layer of layers) {
          if (!layer.visible) continue;
          for (const stroke of frameStrokes(layer, targetFrame)) {
            drawStroke(stroke, GREASE_PENCIL_PALETTE[2].rgb, 0.35 / offset);
          }
        }
      }
    }

    for (const layer of layers) {
      if (!layer.visible) continue;
      for (const stroke of frameStrokes(layer, frameNumber)) {
        drawStroke(stroke, null, layer.opacity);
      }
    }
    overlaySvg.replaceChildren(...svgPaths);
  }

  function sync() {
    syncToolbar();
    syncOnionControls();
    syncLayers();
    renderCanvas();
  }

  return {
    element,
    sync,
    convertActiveFrameTo3D,
    getStrokesOnFrame: (frame = currentFrameNumber()) => activeLayer().frames.get(frame) ?? [],
    getLayers: () => layers,
    setTool: toolId => {
      activeTool = toolId;
      syncToolbar();
    },
    dispose() {
      activeStroke = null;
    },
  };
}
