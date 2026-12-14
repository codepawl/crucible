import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { orientedSize } from './oriented-size.js';
import { createShapeSettings } from './studio-shape-settings.js';
import { formatLengthInputValue, lengthToUnit, parseLengthInput, resolveLengthUnit } from './studio-units.js';

// Width, Height and Depth of the selected object, in the display unit, in the node panel beside Scale. Typing one and pressing
// Enter (or leaving the field) sizes the object the way the `set-dimensions` operation does, as one undo step; with the
// proportions lock on, the other two axes follow. Escape puts the shown number back. A refusal is written under the row, once.
// The numbers shown are the size scene_inspect measure reports.

export const SIZE_AXES = Object.freeze([
  Object.freeze({ id: 'width', label: 'Width', short: 'W' }),
  Object.freeze({ id: 'height', label: 'Height', short: 'H' }),
  Object.freeze({ id: 'depth', label: 'Depth', short: 'D' }),
]);

export const SIZE_LIMITS_METRES = Object.freeze({ least: 1e-6, most: 1e6 });

const SIZE_ROW_TITLE = "Size along the object's own X, Y and Z";
const MAXIMUM_SHOWN_DECIMALS = 9;
const DEFAULT_SHOWN_DECIMALS = 3;

/** `[width, height, depth]` in metres of the node the way its own axes measure it in the world, or null when no single part draws it. */
export function measuredSizeOfNode(controller, nodeId) {
  const nodeParts = controller.scene.parts.filter(part => part.name === nodeId && part.matrix && part.geometry?.positions);
  if (nodeParts.length === 0) return null;
  return orientedSize(wholeGeometryOfParts(nodeParts).positions, nodeParts[0].matrix);
}

/**
 * Sizes `nodeId` so `axisId` (width, height or depth) measures `metres`, through the `set-dimensions` operation. With
 * `keepProportions` the other two axes scale by the same factor. A refusal of the operation throws and leaves the scene as it was.
 */
export function changeNodeSize(controller, nodeId, axisId, metres, keepProportions = false) {
  const axis = SIZE_AXES.find(candidate => candidate.id === axisId);
  if (!axis) throw new RangeError(`Size has no axis "${axisId}". Use width, height or depth.`);
  if (!Number.isFinite(metres) || metres <= 0) {
    throw new RangeError(`${axis.label} must be a length above zero, such as 120 mm.`);
  }
  const operation = { type: 'set-dimensions', node: nodeId, [axisId]: metres };
  if (keepProportions) operation.keepProportions = true;
  controller.applyImportOperations([operation], { detail: { kind: 'transform', nodeId } });
}

/** A size in the display unit with enough digits that a real size never reads 0 (0.0004 m shows 0.0004, not 0). */
export function sizeInputText(metres, unit) {
  if (!Number.isFinite(metres) || metres <= 0) return formatLengthInputValue(metres, unit);
  for (let decimals = DEFAULT_SHOWN_DECIMALS; decimals < MAXIMUM_SHOWN_DECIMALS; decimals += 1) {
    const text = formatLengthInputValue(metres, unit, decimals);
    if (text !== '0') return text;
  }
  return formatLengthInputValue(metres, unit, MAXIMUM_SHOWN_DECIMALS);
}

// Rounds a limit inwards to three significant digits so the message never names a size the row would refuse.
function limitText(metres, unit, direction) {
  const inUnit = lengthToUnit(metres, unit);
  const step = 10 ** (Math.floor(Math.log10(inUnit)) - 2);
  const steps = Math.round((inUnit / step) * 1e6) / 1e6;
  const rounded = (direction === 'up' ? Math.ceil(steps) : Math.floor(steps)) * step;
  return String(Number(rounded.toPrecision(12)));
}

/** The refusal text for a size outside the allowed range, naming the range in the display unit, or '' when it is allowed. */
export function sizeRangeProblem(label, metres, unit) {
  if (metres >= SIZE_LIMITS_METRES.least && metres <= SIZE_LIMITS_METRES.most) return '';
  const resolved = resolveLengthUnit(unit);
  const least = limitText(SIZE_LIMITS_METRES.least, resolved, 'up');
  const most = limitText(SIZE_LIMITS_METRES.most, resolved, 'down');
  return `${label} must be from ${least} to ${most} ${resolved}.`;
}

/** The one selected node a size can be read for, or null for no selection, several objects, or a node drawn by no part. */
function sizedSelection(controller) {
  const ids = controller.selectedNodeIds.length > 0 ? controller.selectedNodeIds : [controller.selectedNodeId].filter(Boolean);
  if (ids.length !== 1) return null;
  const size = measuredSizeOfNode(controller, ids[0]);
  return size ? { nodeId: ids[0], size } : null;
}

/** The Size rows of the node panel: three length fields and a proportions lock. `sync` redraws them from the scene. */
export function createSizeFields({ documentReference, createElement, createIconButton, controller, getLengthUnit = () => 'm' }) {
  let locked = false;
  let shownNodeId = null;
  const lockButton = createIconButton(documentReference, 'link', 'Keep proportions', {
    className: 'crucible-studio-mini-btn',
    dataset: { sizeLock: 'true' },
    attributes: { 'aria-pressed': 'false' },
  });
  const head = createElement(documentReference, 'div', { className: 'crucible-studio-field-head' }, createElement(documentReference, 'span', { textContent: 'Size', title: SIZE_ROW_TITLE }), lockButton);
  const inputs = SIZE_AXES.map(axis => createElement(documentReference, 'input', {
    type: 'text',
    dataset: { length: 'true', sizeAxis: axis.id },
    attributes: { 'aria-label': `Object ${axis.label.toLowerCase()}`, inputmode: 'decimal' },
  }));
  const rows = inputs.map((input, index) => createElement(documentReference, 'label', {}, createElement(documentReference, 'span', { className: 'crucible-studio-axis-scrub', textContent: SIZE_AXES[index].short, title: SIZE_AXES[index].label }), input));
  const vector = createElement(documentReference, 'div', { className: 'crucible-studio-vector', dataset: { axes: '3' } }, ...rows);
  // The same line the snap step fields use under a refused value; its alert role makes a screen reader say it once.
  const problem = createElement(documentReference, 'p', { className: 'crucible-studio-step-problem', dataset: { sizeProblem: 'true' }, attributes: { role: 'alert' } });
  problem.hidden = true;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-field', title: SIZE_ROW_TITLE, dataset: { sizeFields: 'true' } }, head, vector, problem);
  element.hidden = true;
  let shownTexts = ['', '', ''];

  function showProblem(message) {
    problem.textContent = message;
    problem.hidden = false;
    problem.scrollIntoView?.({ block: 'nearest' });
  }

  function clearProblem() {
    problem.textContent = '';
    problem.hidden = true;
    inputs.forEach(input => input.setAttribute('aria-invalid', 'false'));
  }

  function hasPendingText() {
    return inputs.some((input, index) => input.value.trim() !== shownTexts[index]);
  }

  // Pressing the lock would blur a field with typed text and commit it with the old lock state. Keeping the focus in the field
  // lets the toggle land first; the text then commits on Enter or blur with the new state.
  lockButton.addEventListener('mousedown', event => {
    if (hasPendingText()) event.preventDefault();
  });
  lockButton.addEventListener('click', () => {
    locked = !locked;
    lockButton.setAttribute('aria-pressed', String(locked));
  });

  function showSizes(selection) {
    const unit = getLengthUnit();
    shownTexts = selection.size.map(metres => sizeInputText(metres, unit));
    inputs.forEach((input, index) => {
      input.value = shownTexts[index];
    });
  }

  function sync() {
    const selection = sizedSelection(controller);
    element.hidden = selection === null;
    if (!selection) return;
    if (selection.nodeId !== shownNodeId) clearProblem();
    shownNodeId = selection.nodeId;
    showSizes(selection);
  }

  function sizeFromText(index) {
    const label = SIZE_AXES[index].label;
    const metres = parseLengthInput(inputs[index].value, getLengthUnit());
    if (metres === null) throw new RangeError(`${label} must be a length, such as 120 mm.`);
    if (metres <= 0) throw new RangeError(`${label} must be a length above zero, such as 120 mm.`);
    const rangeProblem = sizeRangeProblem(label, metres, getLengthUnit());
    if (rangeProblem) throw new RangeError(rangeProblem);
    return metres;
  }

  function commit(index) {
    const input = inputs[index];
    if (input.value.trim() === shownTexts[index]) return;
    const selection = sizedSelection(controller);
    if (!selection) return;
    try {
      changeNodeSize(controller, selection.nodeId, SIZE_AXES[index].id, sizeFromText(index), locked);
      clearProblem();
    } catch (error) {
      showProblem(error.message);
      input.setAttribute('aria-invalid', 'true');
    }
    sync();
  }

  inputs.forEach((input, index) => {
    input.addEventListener('input', clearProblem);
    input.addEventListener('change', () => commit(index));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') commit(index);
      if (event.key === 'Escape') {
        input.value = shownTexts[index];
        clearProblem();
      }
    });
  });

  return { element, sync };
}

/** The shape settings plus the size fields, as one thing the node panel mounts: `element` is the shape section, `sizeElement` the Size rows. */
export function createShapeAndSizeSettings({ createPropertyLine, ...options }) {
  const shape = createShapeSettings({ createPropertyLine, ...options });
  const size = createSizeFields(options);
  return {
    element: shape.element,
    sizeElement: size.element,
    sync() {
      shape.sync();
      size.sync();
    },
  };
}
