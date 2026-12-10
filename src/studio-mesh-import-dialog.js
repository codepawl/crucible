// The import step for an OBJ, STL or PLY mesh file: the person picks the unit the file was written in and its up axis, and a line
// under the choices shows the size the mesh gets in the scene's unit, so a wrong unit shows at once. The size comes from the library
// reader (studio-mesh-files.js), read again for each choice. Built on the first mesh file, so Studio's entry does not carry it.
import { registerStudioStyle } from './studio-registry.js';
import {
  DEFAULT_MESH_IMPORT_UNIT,
  DEFAULT_MESH_IMPORT_UP,
  describeMeshImport,
  measureMeshParts,
  MESH_IMPORT_UNITS,
  MESH_IMPORT_UP_AXES,
  readMeshFile,
} from './studio-mesh-files.js';
import { STUDIO_LENGTH_UNIT_LABELS } from './studio-units.js';

registerStudioStyle(`
.crucible-studio-mesh-import-file {
  margin: 0;
  color: var(--studio-muted);
  overflow-wrap: anywhere;
}
.crucible-studio-mesh-import-size { margin: 0; min-block-size: 2.6em; }
.crucible-studio-mesh-import-size[data-state="failed"] { color: var(--studio-warning); }
`);

const UP_AXIS_LABELS = Object.freeze({ y: 'Y up', z: 'Z up' });

function make(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  const { dataset, attributes, ...rest } = properties;
  Object.assign(element, rest);
  for (const [key, value] of Object.entries(dataset ?? {})) element.dataset[key] = value;
  for (const [key, value] of Object.entries(attributes ?? {})) element.setAttribute(key, value);
  element.append(...children);
  return element;
}

function choiceRow(documentReference, label, setting, choices) {
  const select = make(documentReference, 'select', { dataset: { setting } },
    ...choices.map(([value, text]) => make(documentReference, 'option', { value, textContent: text })));
  const row = make(documentReference, 'label', { className: 'crucible-studio-setting' }, make(documentReference, 'span', { textContent: label }), select);
  return { row, select };
}

/** Builds the dialog inside `host` (the Studio root, so its styles apply). `ask` resolves to `{ unit, up }`, or null when the person cancels. */
export function createMeshImportDialog({ documentReference, host }) {
  const heading = make(documentReference, 'h2', { id: 'crucible-studio-mesh-import-title', textContent: 'Import mesh file' });
  const fileLine = make(documentReference, 'p', { className: 'crucible-studio-mesh-import-file' });
  const unitRow = choiceRow(documentReference, 'File unit', 'meshImportUnit', MESH_IMPORT_UNITS.map(unit => [unit, STUDIO_LENGTH_UNIT_LABELS[unit]]));
  const upRow = choiceRow(documentReference, 'Up axis', 'meshImportUp', MESH_IMPORT_UP_AXES.map(axis => [axis, UP_AXIS_LABELS[axis]]));
  const sizeLine = make(documentReference, 'p', { className: 'crucible-studio-confirm-message crucible-studio-mesh-import-size', attributes: { role: 'status' } });
  const cancelButton = make(documentReference, 'button', { type: 'button', textContent: 'Cancel' });
  const importButton = make(documentReference, 'button', { type: 'button', className: 'crucible-studio-dialog-primary', textContent: 'Import' });
  const dialog = make(
    documentReference,
    'dialog',
    { className: 'crucible-studio-confirm-dialog crucible-studio-mesh-import-dialog', attributes: { 'aria-labelledby': 'crucible-studio-mesh-import-title', closedby: 'any' } },
    heading,
    fileLine,
    unitRow.row,
    upRow.row,
    sizeLine,
    make(documentReference, 'div', { className: 'crucible-studio-dialog-actions' }, cancelButton, importButton),
  );
  host.append(dialog);

  let request = null;
  let measuredByChoice = new Map();

  function showSize() {
    const unit = unitRow.select.value;
    const up = upRow.select.value;
    const key = `${unit}|${up}`;
    try {
      if (!measuredByChoice.has(key)) measuredByChoice.set(key, measureMeshParts(readMeshFile(request.bytes, { format: request.format, unit, up, name: request.name })));
      sizeLine.dataset.state = 'ok';
      sizeLine.textContent = describeMeshImport(measuredByChoice.get(key), request.lengthUnit);
      importButton.disabled = false;
    } catch (error) {
      sizeLine.dataset.state = 'failed';
      sizeLine.textContent = error.message;
      importButton.disabled = true;
    }
  }

  unitRow.select.addEventListener('change', showSize);
  upRow.select.addEventListener('change', showSize);
  cancelButton.addEventListener('click', () => dialog.close('cancel'));
  importButton.addEventListener('click', () => dialog.close('import'));

  // One question at a time: asking again while one is open answers the open one as cancelled, so no promise is left that never settles.
  let settleOpen = null;

  function settle(answer) {
    const settleNow = settleOpen;
    settleOpen = null;
    settleNow?.(answer);
  }

  // Escape fires cancel, and some browsers never follow it with close, so both settle the question.
  dialog.addEventListener('cancel', () => settle(null));
  dialog.addEventListener('close', () => settle(dialog.returnValue === 'import' ? { unit: unitRow.select.value, up: upRow.select.value } : null));

  /** `{ fileName, format, bytes, name, lengthUnit, initial? }`: the file, its kind, its bytes, the node name, the scene's length unit and the size already read on the defaults. */
  function ask(nextRequest) {
    settle(null);
    return new Promise(resolve => {
      settleOpen = resolve;
      request = nextRequest;
      measuredByChoice = new Map(nextRequest.initial ? [[`${DEFAULT_MESH_IMPORT_UNIT}|${DEFAULT_MESH_IMPORT_UP}`, nextRequest.initial]] : []);
      fileLine.textContent = `${nextRequest.fileName} (${nextRequest.format.toUpperCase()})`;
      unitRow.select.value = DEFAULT_MESH_IMPORT_UNIT;
      upRow.select.value = DEFAULT_MESH_IMPORT_UP;
      showSize();
      dialog.returnValue = '';
      if (!dialog.open) dialog.showModal();
      importButton.focus();
    });
  }

  return { ask, dialog };
}
