import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { orientedSize } from './oriented-size.js';
import { createShapeSettings } from './studio-shape-settings.js';
import { formatLengthInputValue, parseLengthInput } from './studio-units.js';

// Width, Height and Depth of the selected object, in the display unit, in the node panel beside Scale. Typing one and pressing
// Enter (or leaving the field) sizes the object the way the `set-dimensions` operation does, as one undo step; with the
// proportions lock on, the other two axes follow. The numbers shown are the size scene_inspect measure reports.

export const SIZE_AXES = Object.freeze([
  Object.freeze({ id: 'width', label: 'Width', short: 'W' }),
  Object.freeze({ id: 'height', label: 'Height', short: 'H' }),
  Object.freeze({ id: 'depth', label: 'Depth', short: 'D' }),
]);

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

/** The one selected node a size can be read for, or null for no selection, several objects, or a node drawn by no part. */
function sizedSelection(controller) {
  const ids = controller.selectedNodeIds.length > 0 ? controller.selectedNodeIds : [controller.selectedNodeId].filter(Boolean);
  if (ids.length !== 1) return null;
  const size = measuredSizeOfNode(controller, ids[0]);
  return size ? { nodeId: ids[0], size } : null;
}

/** The Size rows of the node panel: three length fields and a proportions lock. `sync` redraws them from the scene. */
export function createSizeFields({ documentReference, createElement, createIconButton, controller, announce, getLengthUnit = () => 'm' }) {
  let locked = false;
  const lockButton = createIconButton(documentReference, 'link', 'Keep proportions', {
    className: 'crucible-studio-mini-btn',
    dataset: { sizeLock: 'true' },
    attributes: { 'aria-pressed': 'false' },
  });
  const head = createElement(documentReference, 'div', { className: 'crucible-studio-field-head' }, createElement(documentReference, 'span', { textContent: 'Size' }), lockButton);
  const inputs = SIZE_AXES.map(axis => createElement(documentReference, 'input', {
    type: 'text',
    dataset: { length: 'true', sizeAxis: axis.id },
    attributes: { 'aria-label': `Object ${axis.label.toLowerCase()}`, inputmode: 'decimal' },
  }));
  const rows = inputs.map((input, index) => createElement(documentReference, 'label', {}, createElement(documentReference, 'span', { className: 'crucible-studio-axis-scrub', textContent: SIZE_AXES[index].short, title: SIZE_AXES[index].label }), input));
  const vector = createElement(documentReference, 'div', { className: 'crucible-studio-vector', dataset: { axes: '3' } }, ...rows);
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-field', dataset: { sizeFields: 'true' } }, head, vector);
  element.hidden = true;
  let shownTexts = ['', '', ''];

  lockButton.addEventListener('click', () => {
    locked = !locked;
    lockButton.setAttribute('aria-pressed', String(locked));
  });

  function sync() {
    const selection = sizedSelection(controller);
    element.hidden = selection === null;
    if (!selection) return;
    const unit = getLengthUnit();
    shownTexts = selection.size.map(metres => formatLengthInputValue(metres, unit));
    inputs.forEach((input, index) => {
      input.value = shownTexts[index];
    });
  }

  function commit(index) {
    const input = inputs[index];
    if (input.value.trim() === shownTexts[index]) return;
    const selection = sizedSelection(controller);
    if (!selection) return;
    try {
      const metres = parseLengthInput(input.value, getLengthUnit());
      if (metres === null) throw new RangeError(`${SIZE_AXES[index].label} must be a length, such as 120 mm.`);
      changeNodeSize(controller, selection.nodeId, SIZE_AXES[index].id, metres, locked);
    } catch (error) {
      announce(error.message);
    }
    sync();
  }

  inputs.forEach((input, index) => {
    input.addEventListener('change', () => commit(index));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') commit(index);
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
