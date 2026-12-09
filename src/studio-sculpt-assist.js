import { expandSymmetryStrokes } from './sculpt-strokes.js';
import { roundAmount } from './studio-mesh-tool.js';
import { registerStudioStyle } from './studio-registry.js';

export const SCULPT_AI_PRESETS = Object.freeze([
  'Add organic micro-detail',
  'Clean & retopo mesh',
  'Sculpt stylized folds',
  'Fix surface pinching',
]);

const MAX_ASSIST_PROMPT_LENGTH = 4000;
const MAX_DYNTOPO_EDGES_PER_STROKE = 256;
const MAX_DYNTOPO_FACES = 40_000;
const DELTA_RECIPE_CONVERT_BRUSHES = new Set(['snakeHook', 'elasticDeform', 'thumb', 'pose', 'nudge']);

export function roundVector3(vector) {
  return [roundAmount(vector[0]), roundAmount(vector[1]), roundAmount(vector[2])];
}

export function wholeMeshCoverage(mesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const base = vertex * 3;
    const x = mesh.positions[base];
    const y = mesh.positions[base + 1];
    const z = mesh.positions[base + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  const radius = Math.max(1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  return { center: roundVector3(center), radius: roundAmount(radius) };
}

export function visibleFaceRuleOf(mesh, hiddenMask) {
  if (!hiddenMask || hiddenMask.length !== mesh.vertexCount) return null;
  const visibleFaces = [];
  for (let face = 0; face < mesh.faceCount; face++) {
    let anyHidden = false;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      if (hiddenMask[mesh.cornerVertices[corner]]) {
        anyHidden = true;
        break;
      }
    }
    if (!anyHidden) visibleFaces.push(face);
  }
  return visibleFaces.length > 0 && visibleFaces.length < mesh.faceCount ? { faces: visibleFaces } : null;
}

export function dyntopoRefineEdges(mesh, strokes, symmetryAxes, maxEdgeLength) {
  if (mesh.faceCount >= MAX_DYNTOPO_FACES) return [];
  const expanded = expandSymmetryStrokes(strokes, symmetryAxes);
  const candidates = [];
  const positions = mesh.positions;
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const first = mesh.edgeVertices[edge * 2];
    const second = mesh.edgeVertices[edge * 2 + 1];
    const ax = positions[first * 3];
    const ay = positions[first * 3 + 1];
    const az = positions[first * 3 + 2];
    const bx = positions[second * 3];
    const by = positions[second * 3 + 1];
    const bz = positions[second * 3 + 2];
    const length = Math.hypot(bx - ax, by - ay, bz - az);
    if (length <= maxEdgeLength) continue;
    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5;
    const midZ = (az + bz) * 0.5;
    const hit = expanded.some(stroke => Math.hypot(midX - stroke.center[0], midY - stroke.center[1], midZ - stroke.center[2]) <= stroke.radius);
    if (hit) candidates.push({ first, second, length });
  }
  candidates.sort((firstEntry, secondEntry) => secondEntry.length - firstEntry.length);
  return candidates.slice(0, MAX_DYNTOPO_EDGES_PER_STROKE).map(entry => [entry.first, entry.second]);
}

export function recipeSafeStrokes(strokes) {
  return strokes.map(stroke => {
    if (stroke.delta === undefined || stroke.type === 'grab') return stroke;
    if (DELTA_RECIPE_CONVERT_BRUSHES.has(stroke.type)) {
      return {
        type: 'grab',
        center: stroke.center,
        radius: stroke.radius,
        strength: stroke.strength,
        falloff: stroke.type === 'snakeHook' ? 'sharp' : stroke.falloff,
        delta: stroke.delta,
      };
    }
    const { delta: _ignoredDelta, ...rest } = stroke;
    return rest;
  });
}

export const SCULPT_ASSIST_CSS = `
.crucible-studio-sculpt-brushes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--studio-space-8);
}
.crucible-studio-sculpt-brush-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.crucible-studio-sculpt-group-title {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--studio-muted);
  padding-inline-end: 4px;
}
.crucible-studio-sculpt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--studio-space-8);
}
.crucible-studio-sculpt-assist {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--studio-space-4);
  inline-size: 100%;
}
.crucible-studio-sculpt-assist-form {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-sculpt-assist-input {
  inline-size: 190px;
  min-block-size: 26px;
  padding: 2px 8px;
  border-radius: var(--studio-radius-control);
  border: 1px solid var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
  font-family: var(--studio-font);
  font-size: 12px;
}
.crucible-studio-sculpt-assist-input::placeholder {
  color: var(--studio-muted);
}
.crucible-studio-sculpt-assist-chip {
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius-control);
  background: color-mix(in srgb, var(--studio-accent) 10%, transparent);
  color: var(--studio-text);
  font-family: var(--studio-font);
  font-size: 11px;
  line-height: 1.2;
  padding: 3px 7px;
  cursor: pointer;
}
.crucible-studio-sculpt-assist-chip:hover,
.crucible-studio-sculpt-assist-chip:focus-visible {
  background: color-mix(in srgb, var(--studio-accent) 22%, transparent);
  color: var(--studio-accent);
}
`;

registerStudioStyle(SCULPT_ASSIST_CSS);

function createElement(documentReference, tag, properties = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (properties.className) element.className = properties.className;
  if (properties.textContent !== undefined) element.textContent = properties.textContent;
  for (const [name, value] of Object.entries(properties.attributes ?? {})) element.setAttribute(name, value);
  for (const [key, value] of Object.entries(properties.dataset ?? {})) element.dataset[key] = value;
  element.append(...children);
  return element;
}

/** Dispatches an AI sculpt assist request through `crucibleShell.agentContext.ask` or announces cleanly when absent. */
export function dispatchSculptAssist({ prompt, nodeId = null, label = null, announce = () => {} } = {}) {
  const trimmed = typeof prompt === 'string' ? prompt.trim().slice(0, MAX_ASSIST_PROMPT_LENGTH) : '';
  if (!trimmed) {
    const message = 'Enter a sculpt assist prompt first.';
    announce(message);
    return { ok: false, dispatched: false, message };
  }
  const items = nodeId ? [{ kind: 'node', id: nodeId, label: (label && label.trim()) || nodeId }] : [];
  const ask = globalThis.crucibleShell?.agentContext?.ask;
  if (typeof ask === 'function') {
    ask({ prompt: trimmed, items });
    announce(`Sent sculpt assist: ${trimmed}`);
    return { ok: true, dispatched: true, prompt: trimmed, items };
  }
  const targetName = items[0]?.label ?? 'mesh';
  const fallbackMessage = `AI Sculpt Assist (${trimmed}) for ${targetName}: connect a host agent to apply.`;
  announce(fallbackMessage);
  return { ok: true, dispatched: false, prompt: trimmed, items, message: fallbackMessage };
}

/** Builds the AI Sculpt Assist prompt input and preset chips row for the Sculpt bar. */
export function createSculptAssistSection({ documentReference, sculptMode, onUpdate = () => {} } = {}) {
  const input = createElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-assist-input',
    dataset: { sculptAssistInput: 'true' },
    attributes: {
      type: 'text',
      placeholder: 'AI Sculpt Assist...',
      'aria-label': 'AI sculpt assist prompt',
      maxlength: String(MAX_ASSIST_PROMPT_LENGTH),
    },
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape') event.stopPropagation();
  });

  const sendButton = createElement(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Ask AI',
    dataset: { sculptAssistSend: 'true' },
    attributes: { type: 'submit', 'aria-label': 'Send AI sculpt assist prompt' },
  });

  const form = createElement(
    documentReference,
    'form',
    {
      className: 'crucible-studio-sculpt-assist-form',
      dataset: { sculptAssistForm: 'true' },
    },
    input,
    sendButton,
  );
  form.addEventListener('submit', event => {
    event.preventDefault();
    const result = sculptMode.askSculptAssist(input.value);
    if (result.ok) input.value = '';
    onUpdate();
  });

  const presetButtons = SCULPT_AI_PRESETS.map(preset => {
    const button = createElement(documentReference, 'button', {
      className: 'crucible-studio-sculpt-assist-chip',
      textContent: preset,
      dataset: { sculptAssistPreset: preset },
      attributes: { type: 'button' },
    });
    button.addEventListener('click', () => {
      sculptMode.askSculptAssist(preset);
      onUpdate();
    });
    return button;
  });

  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-sculpt-assist', dataset: { sculptAssist: 'true' } },
    createElement(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'AI' }),
    form,
    ...presetButtons,
  );
}
