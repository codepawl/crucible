import { lassoSamplePixels, polygonArea } from './agent-annotate.js';
import { AGENT_CONTEXT_LIMITS, createAskBox } from './studio-agent-context.js';
import { registerStudioStyle } from './studio-registry.js';

// The Note tool: a click pins a point on an object and a drag circles a region, then a small box at the pointer takes a note
// for the agent. The note goes to the host's agent with the marked objects, each labelled with where it was marked (the
// point, or how much of the circled area it fills), so a person can say "warmer here" without naming parts. The tool exists
// only while a host offers `crucibleShell.agentContext.ask`; the marks are a sketch on the viewport and never enter the recipe.

// A press that moves less than this is a click (a pin); farther, it is a lasso.
const LASSO_START_PIXELS = 6;
// Lasso points closer than this to the last one are skipped, which keeps the outline short.
const LASSO_STEP_PIXELS = 4;
// A circled area smaller than this (in square pixels) is read as a pin at its centre.
const LASSO_LEAST_AREA = 64;
// Parts covering less than this share of the circled area are left out, unless nothing covers more.
const LASSO_LEAST_COVERAGE = 0.05;
// Space between the mark and the note box beside it.
const MARK_GAP_PIXELS = 12;
const SVG_NAMESPACE ='http://www.w3.org/2000/svg';

registerStudioStyle(`
.crucible-studio-note-marks {
  position: absolute;
  inset: 0;
  z-index: 3;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
  pointer-events: none;
}
.crucible-studio-note-marks[hidden] { display: none; }
.crucible-studio-note-marks polygon,
.crucible-studio-note-marks polyline {
  fill: color-mix(in srgb, var(--studio-accent) 14%, transparent);
  stroke: var(--studio-accent);
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-dasharray: 6 4;
}
.crucible-studio-note-marks circle {
  fill: var(--studio-accent);
  stroke: #fff;
  stroke-width: 2;
}
.crucible-studio[data-note-tool="on"] .crucible-studio-viewport canvas { cursor: crosshair; }
`);

function roundedPoint(point) {
  return point.map(component => Math.round(component * 100) / 100).join(', ');
}

function nodeLabel(nodesById, id) {
  const label = nodesById.get(id)?.label;
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : id;
}

/** The marked objects as agent items: a pin names its point, a lasso how much of the circled area each object fills. */
export function noteItems(mark, hits, recipe) {
  const nodesById = new Map((recipe?.nodes ?? []).map(node => [node.id, node]));
  const bounded = text => text.slice(0, AGENT_CONTEXT_LIMITS.labelLength);
  if (mark.kind === 'pin') {
    const [hit] = hits;
    if (!hit) return [];
    return [{ kind: 'node', id: hit.id, label: bounded(`${nodeLabel(nodesById, hit.id)}, marked at ${roundedPoint(hit.point)}`) }];
  }
  const counts = new Map();
  for (const hit of hits) {
    if (hit) counts.set(hit.id, (counts.get(hit.id) ?? 0) + 1);
  }
  const total = hits.length;
  const covered = [...counts.entries()].map(([id, count]) => ({ id, coverage: count / total })).sort((first, second) => second.coverage - first.coverage);
  const kept = covered.filter((part, index) => index === 0 || part.coverage >= LASSO_LEAST_COVERAGE).slice(0, AGENT_CONTEXT_LIMITS.itemCount);
  return kept.map(part => ({ kind: 'node', id: part.id, label: bounded(`${nodeLabel(nodesById, part.id)}, ${Math.max(1, Math.round(part.coverage * 100))}% of the circled area`) }));
}

/**
 * Builds the Note button and the viewport handling. `host` is `crucibleShell.agentContext`; without `ask` this returns null.
 * `localCoordinates(event)` gives viewport pixels; `onActiveChange(active)` lets the page show the other tools as off.
 */
export function createNoteTool({ host, controller, documentReference, createElement, createIcon, createIconButton, root, viewportElement, localCoordinates, announce, onActiveChange = () => {} }) {
  if (typeof host?.ask !== 'function') return null;
  const button = createIconButton(documentReference, 'note', 'Note for the agent', { dataset: { noteTool: 'true' }, attributes: { 'aria-pressed': 'false' } });
  const marks = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  marks.setAttribute('class', 'crucible-studio-note-marks');
  marks.setAttribute('aria-hidden', 'true');
  marks.toggleAttribute('hidden', true);
  viewportElement.append(marks);
  const askBox = createAskBox({
    documentReference,
    createElement,
    createIcon,
    createIconButton,
    root,
    placeholder: 'What should change here?',
    headIcon: 'note',
    onSubmit: request => host.ask(request),
    onClose: () => clearMarks(),
  });
  let active = false;
  let stroke = null;

  function setActive(next) {
    active = Boolean(next);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    root.dataset.noteTool = active ? 'on' : 'off';
    if (!active) askBox.close();
    onActiveChange(active);
  }

  function clearMarks() {
    marks.replaceChildren();
    marks.toggleAttribute('hidden', true);
  }

  function drawShape(tagName, attributes) {
    const shape = documentReference.createElementNS(SVG_NAMESPACE, tagName);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, String(value));
    marks.replaceChildren(shape);
    marks.toggleAttribute('hidden', false);
  }

  const outline = points => points.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(' ');

  function finishStroke(event) {
    const { points, lasso } = stroke;
    stroke = null;
    const closedLasso = lasso && points.length >= 3 && Math.abs(polygonArea(points)) >= LASSO_LEAST_AREA;
    const mark = closedLasso ? { kind: 'lasso', points } : { kind: 'pin', points: [points[0]] };
    const pixels = closedLasso ? lassoSamplePixels(points) : mark.points;
    const items = noteItems(mark, controller.surfaceHitsAt(pixels), controller.exportRecipe());
    if (items.length === 0) {
      clearMarks();
      announce('Nothing there to note. Click an object, or circle one.');
      return;
    }
    if (closedLasso) drawShape('polygon', { points: outline(points) });
    else drawShape('circle', { cx: Math.round(points[0][0]), cy: Math.round(points[0][1]), r: 6 });
    const [boxX, boxY] = besideMark(closedLasso ? points : [points[0]], event);
    askBox.open(items, boxX, boxY);
  }

  // The box opens to the right of the mark, level with its top, so it never covers what the note is about.
  function besideMark(points, event) {
    const bounds = viewportElement.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    if (!Number.isFinite(bounds.left)) return [event.clientX, event.clientY];
    const right = Math.max(...points.map(([x]) => x));
    const top = Math.min(...points.map(([, y]) => y));
    return [bounds.left + right + MARK_GAP_PIXELS, bounds.top + top - (points.length === 1 ? MARK_GAP_PIXELS : 0)];
  }

  // Capturing on the viewport runs before the selection and camera handlers, which a note press must not reach.
  viewportElement.addEventListener('pointerdown', event => {
    if (!active || event.button !== 0 || event.target === marks || askBox.element.contains(event.target)) return;
    if (event.target?.closest?.('button, input, select, [role="menu"], [popover]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    askBox.close();
    const { x, y } = localCoordinates(event);
    stroke = { pointerId: event.pointerId, points: [[x, y]], lasso: false };
    viewportElement.setPointerCapture?.(event.pointerId);
  }, true);
  viewportElement.addEventListener('pointermove', event => {
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    event.stopImmediatePropagation();
    const { x, y } = localCoordinates(event);
    const last = stroke.points.at(-1);
    const [startX, startY] = stroke.points[0];
    if (!stroke.lasso && Math.hypot(x - startX, y - startY) < LASSO_START_PIXELS) return;
    stroke.lasso = true;
    if (Math.hypot(x - last[0], y - last[1]) < LASSO_STEP_PIXELS) return;
    stroke.points.push([x, y]);
    drawShape('polyline', { points: outline(stroke.points) });
  }, true);
  const endStroke = event => {
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    event.stopImmediatePropagation();
    viewportElement.releasePointerCapture?.(event.pointerId);
    if (event.type === 'pointercancel') {
      stroke = null;
      clearMarks();
      return;
    }
    finishStroke(event);
  };
  viewportElement.addEventListener('pointerup', endStroke, true);
  viewportElement.addEventListener('pointercancel', endStroke, true);

  button.addEventListener('click', () => setActive(!active));
  root.dataset.noteTool = 'off';
  return { button, askBox, isActive: () => active, setActive };
}
