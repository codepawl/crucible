import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { createMeshQueryIndex } from './mesh-query.js';
import { sceneOutputOf } from './scene-output.js';
import { findVertexUnderPointer } from './studio-snapping.js';
import { registerStudioStyle } from './studio-registry.js';
import { formatLength } from './studio-units.js';

// The Measure tool: a person clicks in the viewport and reads a distance, an angle or the thickness of a wall, in the
// scene's working unit. The numbers come from the same query as the agent's measure option (`src/agent-measure.js`), so the
// two cannot disagree. A measurement is a sketch over the viewport: it never enters the recipe, the undo history, a render
// or an export.

export const STUDIO_MEASURE_KINDS = Object.freeze([
  Object.freeze({ id: 'distance', label: 'Distance', picks: 2, prompts: ['Click a point, or Shift+click an object', 'Click the second point, or Shift+click an object'] }),
  Object.freeze({ id: 'angle', label: 'Angle', picks: 3, prompts: ['Click the end of the first arm', 'Click the corner', 'Click the end of the second arm'] }),
  Object.freeze({ id: 'thickness', label: 'Thickness', picks: 1, prompts: ['Click a surface to measure the wall behind it'] }),
]);

// A press that moves farther than this is a drag, not a click.
const CLICK_LEAST_PIXELS = 4;
// The inward ray starts this share of the part's depth under the clicked surface, so it does not find the surface it began on
// and still starts inside a very thin wall.
const THICKNESS_START_DEPTH_SHARE = 1e-3;
// Baseline step between label lines: a 16 px and a 4 px step of the spacing scale, so the 3 px outlines of two lines never touch.
const LABEL_LINE_STEP_PIXELS = 20;
const NO_WALL_TEXT = 'No opposite wall';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

registerStudioStyle(`
.crucible-studio-measure-marks {
  position: absolute;
  inset: 0;
  z-index: 3;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-measure-marks[hidden] { display: none; }
.crucible-studio-measure-marks polyline {
  fill: none;
  stroke: var(--studio-accent);
  stroke-width: 2;
  stroke-linejoin: round;
}
.crucible-studio-measure-marks circle {
  fill: var(--studio-accent);
  stroke: var(--studio-panel);
  stroke-width: 2;
}
.crucible-studio-measure-marks text {
  fill: var(--studio-text);
  stroke: var(--studio-panel);
  stroke-width: 3;
  stroke-linejoin: round;
  paint-order: stroke;
  font: 600 13px/1 var(--studio-font, inherit);
  text-anchor: middle;
}
.crucible-studio-measure-marks text[data-secondary] { fill: var(--studio-muted); font-size: 11px; font-weight: 500; }
.crucible-studio-measure-bar {
  position: absolute;
  inset-block-end: calc(var(--studio-space-24) * 2 + var(--studio-space-16));
  inset-inline-start: 50%;
  transform: translateX(-50%);
  z-index: 4;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  color: var(--studio-text);
}
.crucible-studio-measure-bar[hidden] { display: none; }
.crucible-studio-measure-bar select { flex: none; inline-size: auto; min-inline-size: 0; }
.crucible-studio-measure-bar span { white-space: nowrap; }
.crucible-studio[data-measure-tool="on"] .crucible-studio-viewport canvas { cursor: crosshair; }
`);

const subtract = (first, second) => first.map((value, axis) => value - second[axis]);
const midpoint = (first, second) => first.map((value, axis) => (value + second[axis]) / 2);

/** The unit a scene is worked in: its `output.units`, or metres. */
export function workingUnit(recipe) {
  return sceneOutputOf(recipe).units ?? 'm';
}

function formatDegrees(degrees) {
  return `${degrees.toFixed(1)}°`;
}

/**
 * The scene shape `measureQuery` reads, built from the live parts: every drawn node answers with the geometry and the world
 * matrix of the part it is drawn by. A node drawn by no single part is left out, and the query then says so.
 */
export function measureSceneOf(recipe, parts) {
  const geometries = new Map();
  const matrices = new Map();
  const nodes = recipe.nodes.map(node => {
    const nodeParts = parts.filter(candidate => candidate.name === node.id);
    if (nodeParts.length === 0) return node;
    geometries.set(node.id, wholeGeometryOfParts(nodeParts));
    matrices.set(node.id, nodeParts[0].matrix);
    return { ...node, geometry: node.id };
  });
  return {
    recipe: { ...recipe, nodes },
    geometries,
    graph: { getNode: id => ({ worldMatrix: matrices.get(id) }) },
  };
}

function depthAlongNormal({ geometry, matrix }, normal) {
  let least = Infinity;
  let most = -Infinity;
  const { positions } = geometry;
  for (let offset = 0; offset < positions.length; offset += 3) {
    const [x, y, z] = [positions[offset], positions[offset + 1], positions[offset + 2]];
    let along = 0;
    for (let axis = 0; axis < 3; axis++) along += (matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis]) * normal[axis];
    least = Math.min(least, along);
    most = Math.max(most, along);
  }
  return most - least;
}

/**
 * How thick the part is behind a clicked surface point: a ray goes inward, against the surface normal, to the next surface
 * of the same part. Returns `{ distance, farPoint }` in metres, or null when the part has no wall behind that point.
 */
export function wallThickness({ geometry, matrix }, point, normal) {
  const depth = depthAlongNormal({ geometry, matrix }, normal);
  if (!(depth > 0)) return null;
  const startOffset = depth * THICKNESS_START_DEPTH_SHARE;
  const inward = normal.map(component => -component);
  const origin = point.map((component, axis) => component + inward[axis] * startOffset);
  const index = createMeshQueryIndex(geometry);
  try {
    const hit = index.raycast(matrix, { origin: Float32Array.from(origin), direction: Float32Array.from(inward) });
    return hit ? { distance: hit.distance + startOffset, farPoint: hit.point } : null;
  } finally {
    index.dispose();
  }
}

function endpointOf(pick) {
  return pick.object ? pick.nodeId : pick.point;
}

function distanceMeasurement(measureQuery, scene, [first, second], unit) {
  const answer = measureQuery(scene, { kind: 'distance', from: endpointOf(first), to: endpointOf(second) });
  const anchors = [answer.from, answer.to];
  const bothPoints = !first.object && !second.object;
  if (bothPoints) return { anchors, labelAt: midpoint(...anchors), lines: [formatLength(answer.centreDistance, unit)], values: { centreDistance: answer.centreDistance } };
  const gapText = `${answer.gapExact ? 'Gap' : 'Gap, about'} ${formatLength(answer.surfaceGap, unit)}`;
  return {
    anchors,
    labelAt: midpoint(...anchors),
    lines: [gapText, `Centres ${formatLength(answer.centreDistance, unit)}`],
    values: { centreDistance: answer.centreDistance, surfaceGap: answer.surfaceGap },
  };
}

function angleMeasurement(measureQuery, scene, picks) {
  const answer = measureQuery(scene, { kind: 'angle', points: picks.map(pick => pick.point) });
  return { anchors: picks.map(pick => pick.point), labelAt: answer.vertex, lines: [formatDegrees(answer.degrees)], values: { degrees: answer.degrees } };
}

function thicknessMeasurement(parts, [pick], unit) {
  const nodeParts = parts.filter(candidate => candidate.name === pick.partId);
  const wall = nodeParts.length > 0 && pick.normal ? wallThickness({ geometry: wholeGeometryOfParts(nodeParts), matrix: nodeParts[0].matrix }, pick.point, pick.normal) : null;
  if (!wall) return { anchors: [pick.point], labelAt: pick.point, lines: [NO_WALL_TEXT], values: {} };
  return { anchors: [pick.point, wall.farPoint], labelAt: midpoint(pick.point, wall.farPoint), lines: [formatLength(wall.distance, unit)], values: { thickness: wall.distance } };
}

/**
 * The measurement of finished picks: the points to draw, where the label sits, its text lines and the numbers in metres.
 * A pick is `{ point, nodeId?, partId?, normal?, object? }`; `object` picks a whole node, which a distance measures
 * from its centre and by its exact surface gap. `measureQuery` is the one of `src/agent-measure.js`.
 */
export function measureResult({ measureQuery, recipe, parts, kind, picks }) {
  const unit = workingUnit(recipe);
  if (kind === 'thickness') return thicknessMeasurement(parts, picks, unit);
  const scene = measureSceneOf(recipe, parts);
  return kind === 'angle' ? angleMeasurement(measureQuery, scene, picks) : distanceMeasurement(measureQuery, scene, picks, unit);
}

/** The picked vertex when the pointer is near one, else the surface point the ray found. */
export function snappedPoint({ parts, project, pointer, hitPoint }) {
  return findVertexUnderPointer({ parts, project, pointer })?.point ?? hitPoint;
}

function kindOf(id) {
  return STUDIO_MEASURE_KINDS.find(kind => kind.id === id) ?? STUDIO_MEASURE_KINDS[0];
}

/**
 * Builds the Measure button, its option bar and the viewport handling. `localCoordinates(event)` gives viewport pixels;
 * `onActiveChange(active)` lets the page show the other tools as off.
 */
export function createMeasureTool({ controller, documentReference, createElement, createIconButton, root, viewportElement, localCoordinates, announce, onActiveChange = () => {} }) {
  const button = createIconButton(documentReference, 'measure', 'Measure', { dataset: { measureTool: 'true' }, attributes: { 'aria-pressed': 'false' } });
  const marks = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  marks.setAttribute('class', 'crucible-studio-measure-marks');
  marks.setAttribute('aria-hidden', 'true');
  marks.toggleAttribute('hidden', true);
  viewportElement.append(marks);
  const kindSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'What to measure' } },
    ...STUDIO_MEASURE_KINDS.map(kind => createElement(documentReference, 'option', { value: kind.id, textContent: kind.label })));
  const prompt = createElement(documentReference, 'span', { attributes: { role: 'status' } });
  const bar = createElement(documentReference, 'div', { className: 'crucible-studio-island crucible-studio-measure-bar', attributes: { hidden: '' } }, kindSelect, prompt);
  viewportElement.append(bar);
  const view = documentReference.defaultView;
  let active = false;
  let picks = [];
  let result = null;
  let press = null;
  let drawnKey = '';
  let frameId = 0;
  let measureQueryModule = null;
  // Bumped whenever the picks are cleared, so an answer that was still loading for a cleared measurement is dropped.
  let operation = 0;

  const kind = () => kindOf(kindSelect.value);

  function showPrompt() {
    // The values also go in this live region, because the marks over the viewport are hidden from assistive technology.
    prompt.textContent = result ? `${result.lines.join(', ')}. Click again to measure something else. Esc clears.` : kind().prompts[picks.length];
  }

  function clear() {
    operation += 1;
    picks = [];
    result = null;
    drawnKey = '';
    marks.replaceChildren();
    marks.toggleAttribute('hidden', true);
    showPrompt();
  }

  function shapeOf(tagName, attributes) {
    const shape = documentReference.createElementNS(SVG_NAMESPACE, tagName);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, String(value));
    return shape;
  }

  function draw() {
    frameId = 0;
    const anchorPoints = result ? result.anchors : picks.map(pick => pick.point);
    if (!active || anchorPoints.length === 0) return;
    const project = controller.worldPointProjector();
    const projected = anchorPoints.map(point => project(point));
    const labelAt = result ? project(result.labelAt) : null;
    const key = [...projected, labelAt].map(point => (point ? `${Math.round(point.x)},${Math.round(point.y)},${point.visible === false ? 'x' : ''}` : '')).join('|');
    if (key !== drawnKey) {
      drawnKey = key;
      const shown = projected.filter(point => point.visible !== false);
      const shapes = [];
      if (shown.length === projected.length && shown.length > 1) shapes.push(shapeOf('polyline', { points: shown.map(point => `${Math.round(point.x)},${Math.round(point.y)}`).join(' ') }));
      for (const point of shown) shapes.push(shapeOf('circle', { cx: Math.round(point.x), cy: Math.round(point.y), r: 4 }));
      if (result && labelAt?.visible !== false) {
        result.lines.forEach((line, row) => {
          const text = shapeOf('text', { x: Math.round(labelAt.x), y: Math.round(labelAt.y) - 10 + (row - (result.lines.length - 1)) * LABEL_LINE_STEP_PIXELS });
          if (row > 0) text.setAttribute('data-secondary', '');
          text.textContent = line;
          shapes.push(text);
        });
      }
      marks.replaceChildren(...shapes);
      marks.toggleAttribute('hidden', false);
    }
    scheduleDraw();
  }

  // The marks follow the camera, so they are redrawn each frame while there is something to show.
  function scheduleDraw() {
    if (frameId || !active || !view?.requestAnimationFrame) return;
    if (picks.length === 0 && !result) return;
    frameId = view.requestAnimationFrame(draw);
  }

  // A new pick or answer draws at once; the frame loop then keeps the marks on their points as the camera moves.
  function redraw() {
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    draw();
  }

  async function finishMeasurement() {
    const { id } = kind();
    const finishing = operation;
    const finishedPicks = picks;
    try {
      measureQueryModule ??= await import('./agent-measure.js');
      if (!active || finishing !== operation) return;
      result = measureResult({ measureQuery: measureQueryModule.measureQuery, recipe: controller.exportRecipe(), parts: controller.scene.parts, kind: id, picks: finishedPicks });
    } catch (error) {
      if (finishing !== operation) return;
      clear();
      announce(error.message);
      return;
    }
    drawnKey = '';
    showPrompt();
    redraw();
  }

  function pickAt(event) {
    const { x, y } = localCoordinates(event);
    const [hit] = controller.surfaceHitsAt([[x, y]]);
    if (!hit) {
      announce('Nothing there to measure. Click an object.');
      return;
    }
    if (result) clear();
    const object = event.shiftKey && kind().id === 'distance';
    const point = object ? hit.point : snappedPoint({ parts: controller.scene.parts, project: controller.worldPointProjector(), pointer: { x, y }, hitPoint: hit.point });
    picks.push({ point, nodeId: hit.id, partId: hit.partId, normal: hit.normal, object });
    showPrompt();
    redraw();
    if (picks.length === kind().picks) finishMeasurement();
  }

  function setActive(next) {
    active = Boolean(next);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    root.dataset.measureTool = active ? 'on' : 'off';
    bar.toggleAttribute('hidden', !active);
    if (!active) {
      if (frameId) view?.cancelAnimationFrame?.(frameId);
      frameId = 0;
      press = null;
    }
    clear();
    onActiveChange(active);
  }

  // Capturing on the viewport runs before the selection and camera handlers, which a measuring click must not reach.
  viewportElement.addEventListener('pointerdown', event => {
    if (!active || event.button !== 0 || bar.contains(event.target)) return;
    if (root.dataset.workspace === 'export') {
      setActive(false);
      return;
    }
    if (event.target?.closest?.('button, input, select, [role="menu"], [popover]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { x, y } = localCoordinates(event);
    press = { pointerId: event.pointerId, x, y };
  }, true);
  viewportElement.addEventListener('pointerup', event => {
    if (!press || event.pointerId !== press.pointerId) return;
    event.stopImmediatePropagation();
    const { x, y } = localCoordinates(event);
    const clicked = Math.hypot(x - press.x, y - press.y) <= CLICK_LEAST_PIXELS;
    press = null;
    if (clicked) pickAt(event);
  }, true);
  viewportElement.addEventListener('pointercancel', () => { press = null; }, true);
  kindSelect.addEventListener('change', clear);
  root.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape') return;
    if (picks.length > 0 || result) clear();
    else setActive(false);
  });
  button.addEventListener('click', () => setActive(!active));
  root.dataset.measureTool = 'off';
  // The Export workspace shows the shot, not the scene to work in, so Measure leaves with it.
  const workspaceWatcher = view?.MutationObserver ? new view.MutationObserver(() => { if (active && root.dataset.workspace === 'export') setActive(false); }) : null;
  workspaceWatcher?.observe(root, { attributes: true, attributeFilter: ['data-workspace'] });
  function dispose() {
    active = false;
    operation += 1;
    if (frameId) view?.cancelAnimationFrame?.(frameId);
    frameId = 0;
    workspaceWatcher?.disconnect();
  }
  return { button, isActive: () => active, setActive, clear, dispose };
}
