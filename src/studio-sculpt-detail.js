// Studio Sculpt Mode "Refine" tool: a click or drag on the model writes `{ filter: 'detail', ... }` entries (library:
// src/sculpt-detail.js) into one sculpt edit, so a whole gesture is one undo step and the recipe holds exactly what an
// agent would write. The tool has no live preview; the mesh changes when the pointer is released.

import { MAX_DETAIL_FACES, MAX_DETAIL_OPERATIONS } from './sculpt-detail.js';
import { MAX_SCULPT_STROKES } from './mesh-operations.js';

export const MIN_DETAIL_SIZE = 0.005;
export const MAX_DETAIL_SIZE = 2;
export const FALLBACK_DETAIL_SIZE = 0.1;
/** Entries one drag may write; under the sculpt edit's own cap so a long drag stays one edit. */
export const MAX_DETAIL_DRAG_ENTRIES = 24;
const DRAG_SPACING_PER_RADIUS = 0.75;
const DEFAULT_SIZE_PER_EDGE = 0.5;
const VECTOR_DECIMALS = 1e5;

function clampSize(value) {
  return Math.min(MAX_DETAIL_SIZE, Math.max(MIN_DETAIL_SIZE, value));
}

function roundSize(value) {
  return Math.round(value * VECTOR_DECIMALS) / VECTOR_DECIMALS;
}

/** Mean edge length of a mesh, or 0 when it has no edges. */
export function averageEdgeLength(mesh) {
  const { positions, edgeVertices, edgeCount } = mesh;
  if (!edgeCount) return 0;
  let total = 0;
  for (let edge = 0; edge < edgeCount; edge++) {
    const first = edgeVertices[edge * 2] * 3;
    const second = edgeVertices[edge * 2 + 1] * 3;
    total += Math.hypot(positions[second] - positions[first], positions[second + 1] - positions[first + 1], positions[second + 2] - positions[first + 2]);
  }
  return total / edgeCount;
}

/** Half the mean edge length, so one click visibly splits the edges under the brush; bounded. */
export function defaultDetailSize(mesh) {
  const average = mesh ? averageEdgeLength(mesh) : 0;
  if (!(average > 0)) return FALLBACK_DETAIL_SIZE;
  return roundSize(clampSize(average * DEFAULT_SIZE_PER_EDGE));
}

function roundCenter(point) {
  return point.map(value => Math.round(value * VECTOR_DECIMALS) / VECTOR_DECIMALS);
}

/**
 * The tool's state and pointer handling. `host` gives it the mesh and the commit path of the sculpt mode:
 * `target()` ({ mesh } or null), `ready()` (an error result or null), `radialOn()`, `raycast(x, y)`, `radius()`, `symmetry()`,
 * `commit(edits, message)` (runs one atomic edit, announces its own failure) and `announce(message)`.
 */
export function createDetailTool({ host }) {
  let active = false;
  let size = null;
  let collapse = false;
  let sizeDefault = null;
  let drag = null;

  function currentSize() {
    if (size !== null) return size;
    if (sizeDefault === null) sizeDefault = defaultDetailSize(host.target()?.mesh ?? null);
    return sizeDefault;
  }

  // The default is read once each time the tool is switched, so it does not shrink as the mesh gets finer under the clicks.
  function setActive(force) {
    const next = force === undefined ? !active : Boolean(force);
    if (next !== active) sizeDefault = null;
    active = next;
    if (!active) drag = null;
    return active;
  }

  function setSize(value) {
    if (!Number.isFinite(value)) throw new TypeError('Edge length must be a finite number, such as 0.05.');
    size = roundSize(clampSize(value));
    return size;
  }

  function setCollapse(value) {
    collapse = Boolean(value);
    return collapse;
  }

  function entryAt(center) {
    return { filter: 'detail', center: roundCenter(center), radius: host.radius(), size: currentSize(), collapse };
  }

  function begin(pixelX, pixelY) {
    if (host.ready()) return false;
    const hit = host.raycast(pixelX, pixelY);
    if (!hit) return false;
    drag = { last: hit.localPoint, entries: [entryAt(hit.localPoint)] };
    return true;
  }

  function move(pixelX, pixelY) {
    if (!drag || drag.entries.length >= MAX_DETAIL_DRAG_ENTRIES) return false;
    const hit = host.raycast(pixelX, pixelY);
    if (!hit) return false;
    const gap = Math.hypot(hit.localPoint[0] - drag.last[0], hit.localPoint[1] - drag.last[1], hit.localPoint[2] - drag.last[2]);
    if (gap < host.radius() * DRAG_SPACING_PER_RADIUS) return false;
    drag.last = hit.localPoint;
    drag.entries.push(entryAt(hit.localPoint));
    return true;
  }

  function end() {
    if (!drag) return false;
    const { entries } = drag;
    drag = null;
    const edit = { op: 'sculpt', strokes: entries };
    const axes = host.symmetry();
    if (axes.length > 0) edit.symmetry = axes;
    const count = entries.length;
    const notice = host.radialOn() ? '. Radial symmetry does not apply to Refine' : '';
    const result = host.commit([edit], `Refined at ${count} ${count === 1 ? 'spot' : 'spots'}${collapse ? ', short edges collapsed' : ''}${notice}`);
    return result.ok === true;
  }

  function cancel() {
    const had = drag !== null;
    drag = null;
    return had;
  }

  return Object.freeze({
    begin,
    move,
    end,
    cancel,
    setActive,
    setSize,
    setCollapse,
    get active() { return active; },
    get dragging() { return drag !== null; },
    get size() { return currentSize(); },
    get collapse() { return collapse; },
    limits: Object.freeze({ faces: MAX_DETAIL_FACES, operations: MAX_DETAIL_OPERATIONS, entriesPerEdit: MAX_SCULPT_STROKES, dragEntries: MAX_DETAIL_DRAG_ENTRIES }),
  });
}

function create(documentReference, tag, properties = {}, ...children) {
  const created = documentReference.createElement(tag);
  if (properties.className) created.className = properties.className;
  if (properties.textContent !== undefined) created.textContent = properties.textContent;
  Object.assign(created.dataset, properties.dataset ?? {});
  for (const [name, value] of Object.entries(properties.attributes ?? {})) created.setAttribute(name, value);
  created.append(...children);
  return created;
}

/** The row of the sculpt bar for the Refine tool: the tool chip, its size field and the collapse switch. */
export function createDetailControls({ documentReference, sculptMode, detailTool, onUpdate = () => {} }) {
  if (!documentReference.querySelector?.('style[data-sculpt-detail-style]')) {
    const style = documentReference.createElement('style');
    style.dataset.sculptDetailStyle = 'true';
    style.textContent = '[data-sculpt-detail-row] .crucible-studio-sculpt-field span { white-space: nowrap; }';
    (documentReference.head ?? documentReference.documentElement)?.append(style);
  }
  const toggle = create(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Refine',
    dataset: { sculptDetail: 'true' },
    attributes: { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Refine tool: click or drag to add triangles where you point' },
  });
  toggle.addEventListener('click', () => {
    detailTool.setActive();
    sync();
    onUpdate();
  });
  const sizeInput = create(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptDetailSize: 'true' },
    attributes: { type: 'number', min: String(MIN_DETAIL_SIZE), max: String(MAX_DETAIL_SIZE), step: '0.005', 'aria-label': 'Edge length to aim for when refining' },
  });
  sizeInput.addEventListener('change', () => {
    const parsed = Number(sizeInput.value);
    if (sizeInput.value !== '' && Number.isFinite(parsed)) detailTool.setSize(parsed);
    sync();
    onUpdate();
  });
  const knob = create(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
  const collapseSwitch = create(documentReference, 'button', {
    className: 'crucible-studio-switch',
    dataset: { sculptDetailCollapse: 'true' },
    attributes: { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': 'Collapse short edges' },
  }, knob);
  collapseSwitch.addEventListener('click', () => {
    detailTool.setCollapse(!detailTool.collapse);
    sync();
    onUpdate();
  });
  const element = create(
    documentReference,
    'div',
    { className: 'crucible-studio-sculpt-row', dataset: { sculptDetailRow: 'true' } },
    create(documentReference, 'div', { className: 'crucible-studio-sculpt-remesh' }, toggle, create(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, create(documentReference, 'span', { textContent: 'Edge length' }), sizeInput)),
    create(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, create(documentReference, 'span', { textContent: 'Collapse short edges' }), collapseSwitch),
  );

  function sync() {
    toggle.setAttribute('aria-pressed', detailTool.active ? 'true' : 'false');
    if (documentReference.activeElement !== sizeInput) sizeInput.value = String(detailTool.size);
    collapseSwitch.setAttribute('aria-checked', detailTool.collapse ? 'true' : 'false');
  }
  sync();
  return Object.freeze({ element, sync, toggle, sizeInput, collapseSwitch });
}
