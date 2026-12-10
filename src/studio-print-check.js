// The Print check tab: asks the library's print check whether the selected mesh can be printed as it stands, and lists what fails in
// the scene's own length unit. The check runs when the person presses Check, never on a frame. Choosing a failing row selects the part
// and flies the viewport to the first triangle the check names, because no highlight takes a triangle list without Edit mode.
import { checkPrintability, countOpenEdges } from './mesh-print-check.js';
import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { collectDescendantIds } from './studio-parenting.js';
import { hasStudioTab, registerStudioStyle, registerStudioTab } from './studio-registry.js';
import { formatLengthInputValue, lengthToUnit, parseLengthInput, sceneLengthUnit } from './studio-units.js';

const TAB_ID = 'print';
const DEFAULT_MINIMUM_WALL_MILLIMETRES = 0.8;
const MILLIMETRES_PER_METRE = 1000;
const NO_SELECTION = 'Select a mesh to check whether it can be printed.';
const NO_MESH = 'This object draws no mesh to check.';
const IDLE_MESSAGE = 'Press Check to measure the selected mesh.';
const MINIMUM_FLIGHT_DISTANCE = 0.05;
const FLIGHT_DISTANCE_PER_SIZE = 1.2;
const CHECK_LABEL = 'Check';
const NO_BREAK_SPACE = ' ';
const BED_LABELS =Object.freeze(['Bed width', 'Bed depth', 'Bed height']);

registerStudioStyle(`
.crucible-studio .crucible-studio-print-body { padding: var(--studio-space-12); }
.crucible-studio-print {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-12);
}
.crucible-studio-print [hidden] { display: none; }
.crucible-studio-print-fields { display: grid; gap: var(--studio-space-8); }
.crucible-studio-print-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: var(--studio-space-8);
}
.crucible-studio-print-field > span { color: var(--studio-muted); }
.crucible-studio-print-field > input[aria-invalid="true"] { border-color: var(--studio-warning); }
.crucible-studio-print-bed { display: grid; gap: var(--studio-space-8); }
.crucible-studio button.crucible-studio-print-check {
  display: block;
  text-align: center;
  font-weight: 600;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-print[data-busy="true"] button.crucible-studio-print-check { cursor: progress; }
/* An empty slot wears a dashed border on a quiet surface, with equal padding on all four sides. */
.crucible-studio-print-empty {
  margin: 0;
  padding: var(--studio-space-12);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 30%, transparent);
  border-radius: var(--studio-radius-control);
  color: var(--studio-muted);
}
.crucible-studio-print-results { display: grid; gap: var(--studio-space-8); }
.crucible-studio .crucible-studio-print-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  text-align: start;
  white-space: normal;
  min-inline-size: 0;
}
.crucible-studio-print-row .crucible-studio-icon { inline-size: 16px; block-size: 16px; }
.crucible-studio-print-row[data-outcome="fail"] .crucible-studio-icon { color: var(--studio-warning); }
.crucible-studio-print-row[data-outcome="pass"] .crucible-studio-icon { color: var(--studio-ok); }
.crucible-studio-print-row-text { display: grid; gap: var(--studio-space-4); min-inline-size: 0; }
.crucible-studio-print-row-title { font-weight: 600; }
.crucible-studio-print-row-detail { color: var(--studio-muted); overflow-wrap: anywhere; }
.crucible-studio-print-facts { margin: 0; color: var(--studio-muted); }
`);

/** A length in millimetres written in the scene unit with a precision that suits it: 0.0008 m reads as 0.0008 m, 12.5 mm as 12.5 mm. */
export function formatPrintLength(millimetres, unit) {
  const scaled = lengthToUnit(millimetres / MILLIMETRES_PER_METRE, unit);
  const magnitude = Math.abs(scaled);
  const decimals = magnitude >= 100 ? 0 : magnitude >= 1 ? 2 : 4;
  return `${Number(scaled.toFixed(decimals))}${NO_BREAK_SPACE}${unit}`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The failing checks of one result as rows: a title, a plain sentence with the count and measured value, and the triangles it names. */
export function printCheckRows(result, { unit, openEdges = 0 }) {
  const rows = [];
  const shown = millimetres => formatPrintLength(millimetres, unit);
  if (result.fails.includes('closed')) {
    rows.push({
      id: 'closed',
      title: 'Open surface',
      detail: `${plural(openEdges, 'open edge')}. Close the holes so the model has an inside.`,
      count: openEdges,
      samples: [],
    });
  }
  if (result.fails.includes('volume')) {
    rows.push({ id: 'volume', title: 'No inside', detail: 'The surface is closed but flat, so it holds no material.', count: 0, samples: [] });
  }
  if (result.fails.includes('thinWalls')) {
    const { faces, minimum, limit, samples } = result.thinWalls;
    rows.push({
      id: 'thinWalls',
      title: 'Thin walls',
      detail: `${plural(faces, 'face')} thinner than ${shown(limit)}. The thinnest wall is ${shown(minimum)}.`,
      count: faces,
      samples,
    });
  }
  if (result.fails.includes('overhang')) {
    const { faces, maxAngle, samples } = result.overhang;
    rows.push({
      id: 'overhang',
      title: 'Overhangs',
      detail: `${plural(faces, 'face')} lean out more than ${maxAngle}${NO_BREAK_SPACE}degrees and need supports.`,
      count: faces,
      samples,
    });
  }
  if (result.fails.includes('bed')) {
    rows.push({
      id: 'bed',
      title: 'Does not fit the bed',
      detail: `The model is ${result.size.map(shown).join(' by ')}.`,      count: 0,
      samples: [],
    });
  }
  return rows;
}

/** The parts a node draws and its descendants draw (a part is named by its node's id, with a slot or instance suffix after a slash). */
function partsOfNodeAndDescendants(scene, nodes, nodeId) {
  const memberIds = collectDescendantIds(nodes, [nodeId]);
  return scene.parts.filter(part => memberIds.has(part.name) || memberIds.has(part.name.split('/')[0]));
}

/** One geometry for parts that draw different meshes: every vertex moved to world space, so the check measures them together. */
export function mergedWorldGeometry(parts) {
  const vertexTotal = parts.reduce((total, part) => total + part.geometry.positions.length / 3, 0);
  const positions = new Float32Array(vertexTotal * 3);
  const indices = new Uint32Array(parts.reduce((total, part) => total + part.geometry.indices.length, 0));
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const part of parts) {
    const matrix = part.matrix ?? IDENTITY_MATRIX;
    const source = part.geometry.positions;
    for (let vertex = 0; vertex < source.length / 3; vertex++) {
      const [x, y, z] = [source[vertex * 3], source[vertex * 3 + 1], source[vertex * 3 + 2]];
      for (let axis = 0; axis < 3; axis++) {
        positions[(vertexOffset + vertex) * 3 + axis] = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
      }
    }
    part.geometry.indices.forEach((index, position) => { indices[indexOffset + position] = index + vertexOffset; });
    vertexOffset += source.length / 3;
    indexOffset += part.geometry.indices.length;
  }
  return { positions, indices };
}

const IDENTITY_MATRIX = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** The geometry and world matrix to check: one mesh as posed, or several merged in world space. */
function checkInputOf(parts) {
  const sharesOneMesh = parts.every(part => part.geometry.positions === parts[0].geometry.positions);
  if (sharesOneMesh) return { geometry: wholeGeometryOfParts(parts), matrix: parts[0].matrix };
  return { geometry: mergedWorldGeometry(parts), matrix: IDENTITY_MATRIX };
}

/** Resolves after the browser has painted a frame, so a busy state set just before is on screen before the check blocks the thread. */
function afterPaint() {
  return new Promise(resolve => {
    const later = () => setTimeout(resolve, 0);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(later);
    else later();
  });
}

export function createPrintCheckPanel({ documentReference, controller, announce, builders }) {
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-print' });
  const labelSpan = label => createElement(documentReference, 'span', { textContent: label });
  const field = (labelElement, input) => createElement(documentReference, 'label', { className: 'crucible-studio-print-field' }, labelElement, input);
  const textInput = (name, placeholder = '') => createElement(documentReference, 'input', { type: 'text', placeholder, attributes: { 'aria-label': name, inputmode: 'decimal', autocomplete: 'off' } });
  const wallInput = textInput('Minimum wall');
  const bedInputs = BED_LABELS.map(label => textInput(label, 'none'));
  const wallLabel = labelSpan('Minimum wall');
  const bed = createElement(documentReference, 'div', { className: 'crucible-studio-print-bed' }, ...bedInputs.map((input, index) => field(labelSpan(BED_LABELS[index]), input)));
  const fields = createElement(documentReference, 'div', { className: 'crucible-studio-print-fields' }, field(wallLabel, wallInput), bed);
  const checkButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-print-check', textContent: CHECK_LABEL });
  const scopeNote = createElement(documentReference, 'p', { className: 'crucible-studio-print-facts', hidden: true });
  const emptySlot = createElement(documentReference, 'p', { className: 'crucible-studio-print-empty' });
  const results = createElement(documentReference, 'div', { className: 'crucible-studio-print-results', attributes: { 'aria-live': 'polite' } });
  const facts = createElement(documentReference, 'p', { className: 'crucible-studio-print-facts' });
  element.append(fields, checkButton, scopeNote, emptySlot, results, facts);

  let shownUnit = null;
  let wallEdited = false;
  let shown = null;
  let running = false;
  let nodesCache = { revision: -1, nodes: [] };

  // The unit the rest of Studio shows: the scene's own, else the Settings unit (the controller keeps both resolved).
  const unitNow = () => sceneLengthUnit(controller.scene.output, controller.interactionSettings.lengthUnit);

  function recipeNodes() {
    const { scene } = controller;
    const { revision } = scene;
    if (nodesCache.scene !== scene || nodesCache.revision !== revision) nodesCache = { scene, revision, nodes: controller.exportRecipe().nodes };
    return nodesCache.nodes;
  }

  function targetOf() {
    const nodeId = controller.selectedNodeId;
    if (!nodeId) return { refusal: NO_SELECTION };
    const nodes = recipeNodes();
    const parts = partsOfNodeAndDescendants(controller.scene, nodes, nodeId).filter(part => part.geometry?.indices?.length > 0);
    const name = nodes.find(node => node.id === nodeId)?.label ?? nodeId;
    return parts.length === 0 ? { refusal: NO_MESH, name } : { nodeId, parts, name };
  }

  // The scene revision also moves for a camera flight, so the key reads the mesh itself: a vertex move in Edit mode keeps the topology
  // but hands the part new vertex arrays, and a live drag moves a part's matrix before it commits.
  const arrayIds = new WeakMap();
  let arrayCounter = 0;
  const idOfArray = array => {
    if (!array) return 0;
    if (!arrayIds.has(array)) arrayIds.set(array, ++arrayCounter);
    return arrayIds.get(array);
  };
  const stateKeyOf = target => `${target.nodeId}|${controller.scene.topologyRevision ?? 0}|${target.parts.map(part => `${idOfArray(part.geometry.positions)}:${idOfArray(part.geometry.indices)}:${Array.from(part.matrix ?? []).join(',')}`).join(';')}`;

  function readMillimetres(input, label, unit) {
    const metres = parseLengthInput(input.value, unit);
    const valid = metres !== null && metres > 0;
    input.setAttribute('aria-invalid', valid ? 'false' : 'true');
    if (!valid) throw new RangeError(`${label} must be a length above zero, such as 1 ${unit}.`);
    return metres * MILLIMETRES_PER_METRE;
  }

  function readOptions(unit) {
    // Untouched, the wall is exactly 0.8 mm whatever unit the box rounds it to; only a typed value is parsed.
    const options = { minWall: wallEdited ? readMillimetres(wallInput, 'Minimum wall', unit) : DEFAULT_MINIMUM_WALL_MILLIMETRES };
    const filled = bedInputs.filter(input => input.value.trim() !== '');
    for (const input of bedInputs) input.setAttribute('aria-invalid', 'false');
    if (filled.length === 0) return options;
    if (filled.length !== bedInputs.length) throw new RangeError('Give the bed a width, a depth and a height, or leave all three empty.');
    options.bed = bedInputs.map((input, index) => readMillimetres(input, BED_LABELS[index], unit));
    return options;
  }

  function flyTo(sample, size) {
    const camera = controller.viewCamera;
    const target = sample.at.map(value => value / MILLIMETRES_PER_METRE);
    const offset = camera.eye.map((value, axis) => value - camera.target[axis]);
    const length = Math.hypot(...offset) || 1;
    const diagonal = Math.hypot(...size) / MILLIMETRES_PER_METRE;
    const distance = Math.max(MINIMUM_FLIGHT_DISTANCE, diagonal * FLIGHT_DISTANCE_PER_SIZE);
    controller.moveViewportCamera({ target, eye: target.map((value, axis) => value + offset[axis] / length * distance) });
  }

  function choose(row) {
    if (!shown) return;
    controller.selectNode(shown.nodeId);
    if (row.samples.length > 0) flyTo(row.samples[0], shown.result.size);
    else controller.frameSelection();
  }

  function rowElement(row) {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-print-row',
      dataset: { check: row.id, outcome: 'fail' },
    }, createIcon(documentReference, 'warning'), createElement(documentReference, 'span', { className: 'crucible-studio-print-row-text' },
      createElement(documentReference, 'span', { className: 'crucible-studio-print-row-title', textContent: row.title }),
      createElement(documentReference, 'span', { className: 'crucible-studio-print-row-detail', textContent: row.detail })));
    button.addEventListener('click', () => choose(row));
    return button;
  }

  function passRow() {
    return createElement(documentReference, 'div', { className: 'crucible-studio-print-row', dataset: { check: 'ok', outcome: 'pass' } },
      createIcon(documentReference, 'check'),
      createElement(documentReference, 'span', { className: 'crucible-studio-print-row-text' },
        createElement(documentReference, 'span', { className: 'crucible-studio-print-row-title', textContent: 'Ready to print' }),
        createElement(documentReference, 'span', { className: 'crucible-studio-print-row-detail', textContent: 'Closed, walls thick enough, nothing leans out too far.' })));
  }

  function showResults() {
    const unit = shown.unit;
    const { result } = shown;
    const rows = result.ok ? [passRow()] : shown.rows.map(rowElement);
    results.replaceChildren(...rows);
    const size = `Size ${result.size.map(value => formatPrintLength(value, unit)).join(' by ')}.`;
    facts.textContent = result.closed ? `${size} Volume ${result.volumeCm3}${NO_BREAK_SPACE}cm3.` : size;
    facts.hidden = false;
  }

  function showEmpty(message) {
    results.replaceChildren();
    facts.hidden = true;
    emptySlot.textContent = message;
    emptySlot.hidden = false;
  }

  function sync() {
    const unit = unitNow();
    if (unit !== shownUnit) {
      shownUnit = unit;
      wallLabel.textContent = `Minimum wall (${unit})`;
      for (const input of bedInputs) input.placeholder = `none (${unit})`;
      // A typed wall was meant in the old unit, so a new unit starts again from the default.
      wallEdited = false;
      // 0.8 mm reads 0.8 mm, 0.08 cm, 0.0008 m, 0.0315 in and 0.00262 ft: enough digits to round-trip.
      wallInput.value = formatLengthInputValue(DEFAULT_MINIMUM_WALL_MILLIMETRES / MILLIMETRES_PER_METRE, unit, unit === 'ft' ? 5 : 4);
    }
    const target = targetOf();
    const selectedCount = controller.selectedNodeIds.length;
    scopeNote.hidden = selectedCount < 2 || !target.name;
    if (!scopeNote.hidden) scopeNote.textContent = `The check runs on one object at a time: ${target.name}, the active one.`;
    if (!running) checkButton.textContent = target.name && !target.refusal ? `${CHECK_LABEL} ${target.name}` : CHECK_LABEL;
    checkButton.title = checkButton.textContent;
    checkButton.disabled = Boolean(target.refusal) || running;
    checkButton.setAttribute('aria-disabled', checkButton.disabled ? 'true' : 'false');
    if (shown && (target.refusal || shown.key !== stateKeyOf(target) || shown.unit !== unit)) shown = null;
    emptySlot.hidden = true;
    if (shown) {
      showResults();
      return;
    }
    showEmpty(target.refusal ?? IDLE_MESSAGE);
  }

  function setBusy(busy) {
    running = busy;
    element.dataset.busy = busy ? 'true' : 'false';
    element.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (busy) checkButton.textContent = 'Checking';
    checkButton.disabled = busy;
  }

  async function runCheck() {
    const target = targetOf();
    if (target.refusal || running) return null;
    const unit = unitNow();
    let options;
    try {
      options = readOptions(unit);
    } catch (error) {
      announce(error.message);
      return null;
    }
    setBusy(true);
    // The panel paints its busy state before the measuring blocks the thread. The check itself stays synchronous: the library has no sliced or worker form.
    await afterPaint();
    try {
      const { geometry, matrix } = checkInputOf(target.parts);
      const result = checkPrintability(geometry, options, matrix);
      const openEdges = result.closed ? 0 : countOpenEdges(geometry, matrix);
      shown = { nodeId: target.nodeId, key: stateKeyOf(target), unit, result, rows: printCheckRows(result, { unit, openEdges }) };
      return shown;
    } catch (error) {
      shown = null;
      announce(error.message);
      return null;
    } finally {
      setBusy(false);
      sync();
    }
  }

  wallInput.addEventListener('input', () => { wallEdited = true; });
  checkButton.addEventListener('click', () => { void runCheck(); });

  return { element, sync, runCheck, dispose: () => {} };
}

if (!hasStudioTab(TAB_ID)) {
  registerStudioTab({
    id: TAB_ID,
    label: 'Print check',
    icon: 'box',
    order: 37,
    // Build only: Export locks the outliner and shows the saved shot, so choosing a failing row would change nothing visible.
    workspaces: [{ id: 'build', order: 37 }],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-print-body',
    createPanel: createPrintCheckPanel,
  });
}
