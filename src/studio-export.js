// The panel of the Export workspace: one group for each thing Studio writes (a picture, a model, a web pack), each with
// render/format controls, facts about what will be written, one action button and the result of the last run.
// Heavy export engines load lazily from studio-output-capture.js so the panel itself stays light.
import { hasStudioTab, registerStudioStyle, registerStudioTab } from './studio-registry.js';
import { STUDIO_LENGTH_UNITS } from './studio-units.js';

const KIND_ROWS = Object.freeze([
  Object.freeze({ id: 'image', title: 'Image', icon: 'image', action: 'Save PNG' }),
  Object.freeze({ id: 'model', title: 'Model', icon: 'node', action: 'Save GLB' }),
  Object.freeze({ id: 'pack', title: 'Web pack', icon: 'globe', action: 'Save pack' }),
]);

export const EXPORT_RENDER_MODES = Object.freeze([
  Object.freeze({ id: 'raster', label: 'Raster' }),
  Object.freeze({ id: 'pathtraced', label: 'Path Traced' }),
]);

export const PATH_TRACER_BACKENDS = Object.freeze([
  Object.freeze({ id: 'cpu', label: 'CPU' }),
  Object.freeze({ id: 'gpu', label: 'GPU' }),
  Object.freeze({ id: 'webgpu', label: 'WebGPU' }),
]);

export const EXR_PASS_OPTIONS = Object.freeze([
  Object.freeze({ id: 'normal', label: 'Normal' }),
  Object.freeze({ id: 'depth', label: 'Depth' }),
  Object.freeze({ id: 'albedo', label: 'Albedo' }),
  Object.freeze({ id: 'objectId', label: 'Object ID' }),
  Object.freeze({ id: 'cryptomatte', label: 'Cryptomatte' }),
  Object.freeze({ id: 'aov', label: 'AOV' }),
]);

export const VIDEO_CLIP_EXPORT_FORMATS = Object.freeze(['mp4', 'webm', 'gif']);

export const IMAGE_EXPORT_FORMATS = Object.freeze([
  Object.freeze({ id: 'png8', label: 'PNG 8-bit', action: 'Save PNG', extension: 'png', mimeType: 'image/png' }),
  Object.freeze({ id: 'png16', label: 'PNG 16-bit', action: 'Save PNG 16-bit', extension: 'png', mimeType: 'image/png' }),
  Object.freeze({ id: 'exr', label: 'Multi-layer EXR', action: 'Save EXR', extension: 'exr', mimeType: 'image/x-exr' }),
  Object.freeze({ id: 'mp4', label: 'MP4 Video', action: 'Save MP4', extension: 'mp4', mimeType: 'video/mp4' }),
  Object.freeze({ id: 'webm', label: 'WebM Video', action: 'Save WebM', extension: 'webm', mimeType: 'video/webm' }),
  Object.freeze({ id: 'gif', label: 'GIF Clip', action: 'Save GIF', extension: 'gif', mimeType: 'image/gif' }),
  Object.freeze({ id: 'turntable', label: 'Turntable', action: 'Save Turntable', extension: 'png', mimeType: 'image/png' }),
]);

export const MODEL_EXPORT_FORMATS = Object.freeze([
  Object.freeze({ id: 'glb', label: 'GLB', action: 'Save GLB', extension: 'glb', mimeType: 'model/gltf-binary' }),
  Object.freeze({ id: 'obj', label: 'OBJ + MTL', action: 'Save OBJ + MTL', extension: 'obj', mimeType: 'text/plain' }),
  Object.freeze({ id: 'stl', label: 'STL', action: 'Save STL', extension: 'stl', mimeType: 'model/stl' }),
  Object.freeze({ id: 'ply', label: 'PLY', action: 'Save PLY', extension: 'ply', mimeType: 'application/octet-stream' }),
]);

// OBJ, STL and PLY carry no unit of their own, so the person says which one to write and which axis points up.
export const MESH_EXPORT_FORMAT_IDS = Object.freeze(['obj', 'stl', 'ply']);
export const MESH_EXPORT_UP_CHOICES = Object.freeze([
  Object.freeze({ id: 'y', label: 'Y up' }),
  Object.freeze({ id: 'z', label: 'Z up' }),
]);

const KILOBYTE = 1024;
const MEGABYTE = KILOBYTE * KILOBYTE;
const MINIMUM_SAMPLES = 1;
const MAXIMUM_SAMPLES = 1024;
const MINIMUM_TURNTABLE_FRAMES = 2;
const MAXIMUM_TURNTABLE_FRAMES = 120;
const MINIMUM_TURNTABLE_ANGLE = 15;
const MAXIMUM_TURNTABLE_ANGLE = 360;
const MINIMUM_VIDEO_FPS = 1;
const MAXIMUM_VIDEO_FPS = 60;
const MAXIMUM_GIF_FPS = 50;
const MINIMUM_VIDEO_DURATION = 1;
const MAXIMUM_VIDEO_DURATION = 60;

export const STUDIO_EXPORT_CONTROLS_CSS = `
.crucible-studio-export-controls {
  display: grid;
  gap: var(--studio-space-4, 4px);
}
.crucible-studio-export-controls[hidden] {
  display: none;
}
.crucible-studio-export-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4, 4px);
}
.crucible-studio-export-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
  user-select: none;
}
.crucible-studio-export-pill input {
  position: absolute;
  opacity: 0;
  inline-size: 1px;
  block-size: 1px;
  margin: 0;
  pointer-events: none;
}
.crucible-studio-export-pill[data-selected="true"] {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
  color: var(--studio-text);
  font-weight: 600;
}
.crucible-studio-export-pill:focus-within {
  outline: 2px solid var(--studio-accent);
  outline-offset: 1px;
}
.crucible-studio-export-labelled {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.crucible-studio-export-label {
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-export-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--studio-space-4, 4px);
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.crucible-studio-export-fields[hidden] {
  display: none;
}
.crucible-studio-export-fields .crucible-studio-export-pills {
  grid-column: 1 / -1;
}
.crucible-studio-export-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-export-field input[type="number"] {
  inline-size: 100%;
  min-inline-size: 0;
  box-sizing: border-box;
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-panel);
  color: var(--studio-text);
  font: 500 11.5px/1.3 var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
}
.crucible-studio-export-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4, 4px);
  align-self: end;
  padding-block: var(--studio-space-4, 4px);
  font-size: 11px;
  color: var(--studio-text);
  cursor: pointer;
}
`;

registerStudioStyle(STUDIO_EXPORT_CONTROLS_CSS);

function setElementHidden(element, isHidden) {
  element.hidden = isHidden;
  element.toggleAttribute('hidden', isHidden);
}

function clampInteger(value, minimum, maximum, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, Math.round(numeric)));
}

/** A byte count as a person reads it: 812 B, 49 KB, 1.2 MB. */
export function formatFileSize(byteCount) {
  if (byteCount < KILOBYTE) return `${byteCount} B`;
  if (byteCount < MEGABYTE) return `${Math.round(byteCount / KILOBYTE)} KB`;
  return `${(byteCount / MEGABYTE).toFixed(1)} MB`;
}

/** How many bytes a `data:` URL carries once decoded, without decoding it. */
export function dataUrlByteLength(dataUrl) {
  const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  return Math.floor((encoded.length * 3) / 4) - padding;
}

/** The last name in a path a host returns, so a folder or a file is shown by its own name. */
export function lastPathName(path) {
  return String(path).split(/[\/]/).filter(Boolean).at(-1) ?? String(path);
}

let radioGroupCounter = 0;

export function createExportPanel({ documentReference, createElement, createIcon }) {
  radioGroupCounter += 1;
  const radioPrefix = `crucible-export-${radioGroupCounter}`;
  const state = {
    renderMode: 'raster',
    pathTracerBackend: 'cpu',
    samples: 64,
    oidnDenoise: true,
    imageFormat: 'png8',
    exrPasses: [],
    modelFormat: 'glb',
    modelUnit: 'm',
    modelUp: 'y',
    turntableFrames: 24,
    turntableAngle: 360,
    videoFps: 30,
    videoDuration: 4,
  };
  const changeListeners = new Set();
  const parts = {};

  function getOptions() {
    return { ...state, exrPasses: [...state.exrPasses] };
  }

  function notifyOptionsChanged() {
    const snapshot = getOptions();
    for (const listener of changeListeners) {
      listener(snapshot);
    }
  }

  function createPillGroup(groupName, label, choices, initialValue, dataKey, onSelect) {
    const items = choices.map(choice => {
      const input = createElement(documentReference, 'input', {
        type: 'radio',
        name: `${radioPrefix}-${groupName}`,
        value: choice.id,
        checked: choice.id === initialValue,
      });
      const pill = createElement(
        documentReference,
        'label',
        {
          className: 'crucible-studio-export-pill',
          dataset: { [dataKey]: choice.id, selected: String(choice.id === initialValue) },
        },
        input,
        createElement(documentReference, 'span', { textContent: choice.label }),
      );
      const selectChoice = () => onSelect(choice.id);
      input.addEventListener('change', selectChoice);
      pill.addEventListener('click', selectChoice);
      return { id: choice.id, input, pill };
    });
    const container = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-export-pills', attributes: { role: 'radiogroup', 'aria-label': label } },
      ...items.map(item => item.pill),
    );
    function sync(activeId) {
      for (const item of items) {
        const selected = item.id === activeId;
        item.input.checked = selected;
        item.pill.dataset.selected = String(selected);
      }
    }
    return { container, items, sync };
  }

  function createNumberField(labelText, { min, max, step = 1, value, datasetKey, onInput }) {
    const input = createElement(documentReference, 'input', {
      type: 'number',
      value: String(value),
      dataset: { [datasetKey]: 'true' },
      attributes: { min: String(min), max: String(max), step: String(step), 'aria-label': labelText },
    });
    input.addEventListener('change', () => onInput(input.value));
    input.addEventListener('input', () => onInput(input.value));
    const field = createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-export-field' },
      createElement(documentReference, 'span', { textContent: labelText }),
      input,
    );
    return { field, input };
  }

  const renderModeGroup = createPillGroup('render-mode', 'Render mode', EXPORT_RENDER_MODES, state.renderMode, 'renderMode', modeId => {
    setRenderMode(modeId);
  });

  const samplesField = createNumberField('Samples', {
    min: MINIMUM_SAMPLES,
    max: MAXIMUM_SAMPLES,
    step: 1,
    value: state.samples,
    datasetKey: 'exportSamples',
    onInput: rawValue => {
      const next = clampInteger(rawValue, MINIMUM_SAMPLES, MAXIMUM_SAMPLES, state.samples);
      if (next !== state.samples) {
        state.samples = next;
        notifyOptionsChanged();
      }
    },
  });

  const oidnCheckbox = createElement(documentReference, 'input', {
    type: 'checkbox',
    checked: state.oidnDenoise,
    dataset: { exportOidn: 'true' },
    attributes: { 'aria-label': 'OIDN Denoise' },
  });
  oidnCheckbox.addEventListener('change', () => {
    setOidnDenoise(Boolean(oidnCheckbox.checked));
  });
  const oidnToggle = createElement(
    documentReference,
    'label',
    { className: 'crucible-studio-export-toggle' },
    oidnCheckbox,
    createElement(documentReference, 'span', { textContent: 'OIDN Denoise' }),
  );
  const backendGroup = createPillGroup('pt-backend', 'Path tracer backend', PATH_TRACER_BACKENDS, state.pathTracerBackend, 'pathTracerBackend', backendId => {
    setPathTracerBackend(backendId);
  });
  const pathTracerFields = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-fields', dataset: { exportSection: 'pathtracer' } },
    samplesField.field,
    oidnToggle,
    backendGroup.container,
  );
  setElementHidden(pathTracerFields, true);

  const imageFormatGroup = createPillGroup('image-format', 'Image format', IMAGE_EXPORT_FORMATS, state.imageFormat, 'imageFormat', formatId => {
    setImageFormat(formatId);
  });

  const exrPassCheckboxes = {};
  const exrPassToggles = EXR_PASS_OPTIONS.map(option => {
    const checkbox = createElement(documentReference, 'input', {
      type: 'checkbox',
      checked: false,
      dataset: { exportExrPass: option.id },
      attributes: { 'aria-label': `EXR ${option.label}` },
    });
    checkbox.addEventListener('change', () => {
      const selected = EXR_PASS_OPTIONS.filter(item => Boolean(exrPassCheckboxes[item.id].checked)).map(item => item.id);
      setExrPasses(selected);
    });
    exrPassCheckboxes[option.id] = checkbox;
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-export-toggle' },
      checkbox,
      createElement(documentReference, 'span', { textContent: option.label }),
    );
  });
  const exrFields = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-fields', dataset: { exportSection: 'exr' } },
    ...exrPassToggles,
  );
  setElementHidden(exrFields, true);

  const turntableFramesField = createNumberField('Frames', {
    min: MINIMUM_TURNTABLE_FRAMES,
    max: MAXIMUM_TURNTABLE_FRAMES,
    step: 1,
    value: state.turntableFrames,
    datasetKey: 'exportTurntableFrames',
    onInput: rawValue => {
      const next = clampInteger(rawValue, MINIMUM_TURNTABLE_FRAMES, MAXIMUM_TURNTABLE_FRAMES, state.turntableFrames);
      if (next !== state.turntableFrames) {
        state.turntableFrames = next;
        notifyOptionsChanged();
      }
    },
  });
  const turntableAngleField = createNumberField('Angle (deg)', {
    min: MINIMUM_TURNTABLE_ANGLE,
    max: MAXIMUM_TURNTABLE_ANGLE,
    step: 15,
    value: state.turntableAngle,
    datasetKey: 'exportTurntableAngle',
    onInput: rawValue => {
      const next = clampInteger(rawValue, MINIMUM_TURNTABLE_ANGLE, MAXIMUM_TURNTABLE_ANGLE, state.turntableAngle);
      if (next !== state.turntableAngle) {
        state.turntableAngle = next;
        notifyOptionsChanged();
      }
    },
  });
  const turntableFields = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-fields', dataset: { exportSection: 'turntable' } },
    turntableFramesField.field,
    turntableAngleField.field,
  );
  setElementHidden(turntableFields, true);

  const videoFpsField = createNumberField('FPS', {
    min: MINIMUM_VIDEO_FPS,
    max: MAXIMUM_VIDEO_FPS,
    step: 1,
    value: state.videoFps,
    datasetKey: 'exportVideoFps',
    onInput: rawValue => {
      const maximumFps = state.imageFormat === 'gif' ? MAXIMUM_GIF_FPS : MAXIMUM_VIDEO_FPS;
      const next = clampInteger(rawValue, MINIMUM_VIDEO_FPS, maximumFps, state.videoFps);
      if (next !== state.videoFps) {
        state.videoFps = next;
        notifyOptionsChanged();
      }
    },
  });
  const videoDurationField = createNumberField('Duration (s)', {
    min: MINIMUM_VIDEO_DURATION,
    max: MAXIMUM_VIDEO_DURATION,
    step: 1,
    value: state.videoDuration,
    datasetKey: 'exportVideoDuration',
    onInput: rawValue => {
      const next = clampInteger(rawValue, MINIMUM_VIDEO_DURATION, MAXIMUM_VIDEO_DURATION, state.videoDuration);
      if (next !== state.videoDuration) {
        state.videoDuration = next;
        notifyOptionsChanged();
      }
    },
  });
  const videoFields = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-fields', dataset: { exportSection: 'video' } },
    videoFpsField.field,
    videoDurationField.field,
  );
  setElementHidden(videoFields, true);

  const imageControls = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-controls', dataset: { exportControls: 'image' } },
    renderModeGroup.container,
    pathTracerFields,
    imageFormatGroup.container,
    exrFields,
    turntableFields,
    videoFields,
  );

  const modelFormatGroup = createPillGroup('model-format', 'Model format', MODEL_EXPORT_FORMATS, state.modelFormat, 'modelFormat', formatId => {
    setModelFormat(formatId);
  });
  const modelUnitGroup = createPillGroup('model-unit', 'Unit', STUDIO_LENGTH_UNITS.map(unit => ({ id: unit, label: unit })), state.modelUnit, 'modelUnit', unitId => {
    setModelUnit(unitId);
  });
  const modelUpGroup = createPillGroup('model-up', 'Up axis', MESH_EXPORT_UP_CHOICES, state.modelUp, 'modelUp', axisId => {
    setModelUp(axisId);
  });
  const labelled = (text, group) => createElement(documentReference, 'div', { className: 'crucible-studio-export-labelled' }, createElement(documentReference, 'span', { className: 'crucible-studio-export-label', textContent: text }), group.container);
  const meshFields = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-controls', dataset: { exportSection: 'mesh' } },
    labelled('Unit', modelUnitGroup),
    labelled('Up axis', modelUpGroup),
  );
  setElementHidden(meshFields, true);
  const modelControls = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-export-controls', dataset: { exportControls: 'model' } },
    modelFormatGroup.container,
    meshFields,
  );
  let unitChosenByPerson = false;

  const extraControlsByKind = { image: imageControls, model: modelControls };

  for (const kind of KIND_ROWS) {
    const heading = createElement(documentReference, 'div', { className: 'crucible-studio-export-heading' }, createIcon(kind.icon), createElement(documentReference, 'span', { textContent: kind.title }));
    const facts = createElement(documentReference, 'div', { className: 'crucible-studio-export-facts' });
    const action = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-export-action', textContent: kind.action, dataset: { export: kind.id } });
    // The line under the button is for the eye; the status region below says the same to a screen reader.
    const result = createElement(documentReference, 'div', { className: 'crucible-studio-export-result', attributes: { hidden: '', 'aria-hidden': 'true' } });
    const children = [heading, facts, ...(extraControlsByKind[kind.id] ? [extraControlsByKind[kind.id]] : []), action, result];
    const group = createElement(documentReference, 'section', { className: 'crucible-studio-export-group', dataset: { kind: kind.id }, attributes: { 'aria-label': kind.title } }, ...children);
    parts[kind.id] = { group, facts, action, result };
  }
  // Always in the page and never hidden, so a screen reader has it registered before the first message: only its text changes.
  const status = createElement(documentReference, 'div', { className: 'crucible-studio-export-status', attributes: { role: 'status' } });
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-export-body' }, ...KIND_ROWS.map(kind => parts[kind.id].group), status);

  function setRenderMode(modeId) {
    if (!EXPORT_RENDER_MODES.some(candidate => candidate.id === modeId)) {
      throw new RangeError(`Unknown render mode "${String(modeId)}". Use ${EXPORT_RENDER_MODES.map(candidate => candidate.id).join(' or ')}.`);
    }
    if (state.renderMode === modeId) return;
    state.renderMode = modeId;
    renderModeGroup.sync(modeId);
    setElementHidden(pathTracerFields, modeId !== 'pathtraced');
    notifyOptionsChanged();
  }

  function setSamples(samples) {
    if (!Number.isInteger(samples) || samples < MINIMUM_SAMPLES || samples > MAXIMUM_SAMPLES) {
      throw new RangeError(`Path tracer samples must be an integer from ${MINIMUM_SAMPLES} to ${MAXIMUM_SAMPLES}.`);
    }
    state.samples = samples;
    samplesField.input.value = String(samples);
    notifyOptionsChanged();
  }

  function setOidnDenoise(enabled) {
    const next = Boolean(enabled);
    if (state.oidnDenoise === next) return;
    state.oidnDenoise = next;
    oidnCheckbox.checked = next;
    notifyOptionsChanged();
  }

  function setPathTracerBackend(backendId) {
    if (!PATH_TRACER_BACKENDS.some(candidate => candidate.id === backendId)) {
      throw new RangeError(`Unknown path tracer backend "${String(backendId)}". Use ${PATH_TRACER_BACKENDS.map(candidate => candidate.id).join(', ')}.`);
    }
    if (state.pathTracerBackend === backendId) return;
    state.pathTracerBackend = backendId;
    backendGroup.sync(backendId);
    notifyOptionsChanged();
  }

  function setExrPasses(passes) {
    if (!Array.isArray(passes)) {
      throw new TypeError('EXR passes must be an array of pass IDs.');
    }
    const validIds = new Set(EXR_PASS_OPTIONS.map(item => item.id));
    for (const id of passes) {
      if (!validIds.has(id)) {
        throw new RangeError(`Unknown EXR pass "${String(id)}". Use one of ${[...validIds].join(', ')}.`);
      }
    }
    state.exrPasses = [...new Set(passes)];
    for (const item of EXR_PASS_OPTIONS) {
      exrPassCheckboxes[item.id].checked = state.exrPasses.includes(item.id);
    }
    notifyOptionsChanged();
  }

  function setImageFormat(formatId) {
    const format = IMAGE_EXPORT_FORMATS.find(candidate => candidate.id === formatId);
    if (!format) {
      throw new RangeError(`Unknown image export format "${String(formatId)}". Use one of ${IMAGE_EXPORT_FORMATS.map(candidate => candidate.id).join(', ')}.`);
    }
    if (state.imageFormat === formatId) return;
    state.imageFormat = formatId;
    imageFormatGroup.sync(formatId);
    setElementHidden(exrFields, formatId !== 'exr');
    setElementHidden(turntableFields, formatId !== 'turntable');
    setElementHidden(videoFields, !VIDEO_CLIP_EXPORT_FORMATS.includes(formatId));
    const maximumFps = formatId === 'gif' ? MAXIMUM_GIF_FPS : MAXIMUM_VIDEO_FPS;
    videoFpsField.input.setAttribute('max', String(maximumFps));
    if (state.videoFps > maximumFps) {
      state.videoFps = maximumFps;
      videoFpsField.input.value = String(maximumFps);
    }
    parts.image.action.textContent = format.action;
    notifyOptionsChanged();
  }

  function setModelFormat(formatId) {
    const format = MODEL_EXPORT_FORMATS.find(candidate => candidate.id === formatId);
    if (!format) {
      throw new RangeError(`Unknown model export format "${String(formatId)}". Use one of ${MODEL_EXPORT_FORMATS.map(candidate => candidate.id).join(', ')}.`);
    }
    if (state.modelFormat === formatId) return;
    state.modelFormat = formatId;
    modelFormatGroup.sync(formatId);
    setElementHidden(meshFields, !MESH_EXPORT_FORMAT_IDS.includes(formatId));
    parts.model.action.textContent = format.action;
    notifyOptionsChanged();
  }

  function setModelUnit(unitId) {
    if (!STUDIO_LENGTH_UNITS.includes(unitId)) {
      throw new RangeError(`Unknown export unit "${String(unitId)}". Use one of ${STUDIO_LENGTH_UNITS.join(', ')}.`);
    }
    unitChosenByPerson = true;
    applyModelUnit(unitId);
  }

  function applyModelUnit(unitId) {
    if (state.modelUnit === unitId) return;
    state.modelUnit = unitId;
    modelUnitGroup.sync(unitId);
    notifyOptionsChanged();
  }

  /** The unit follows the scene's length unit until the person picks one here; the scene's unit is the default of a mesh file. */
  function followSceneUnit(unitId) {
    if (!unitChosenByPerson && STUDIO_LENGTH_UNITS.includes(unitId)) applyModelUnit(unitId);
  }

  /** A scene that sets `output.units` starts the export on it; any other scene starts on metres. */
  function followSceneOutput(output) {
    followSceneUnit(output?.units ?? 'm');
  }

  function setModelUp(axisId) {
    if (!MESH_EXPORT_UP_CHOICES.some(choice => choice.id === axisId)) {
      throw new RangeError(`Unknown up axis "${String(axisId)}". Use one of ${MESH_EXPORT_UP_CHOICES.map(choice => choice.id).join(', ')}.`);
    }
    if (state.modelUp === axisId) return;
    state.modelUp = axisId;
    modelUpGroup.sync(axisId);
    notifyOptionsChanged();
  }

  function setTurntableOptions({ frames, angle } = {}) {
    let changed = false;
    if (frames !== undefined) {
      if (!Number.isInteger(frames) || frames < MINIMUM_TURNTABLE_FRAMES || frames > MAXIMUM_TURNTABLE_FRAMES) {
        throw new RangeError(`Turntable frames must be an integer from ${MINIMUM_TURNTABLE_FRAMES} to ${MAXIMUM_TURNTABLE_FRAMES}.`);
      }
      state.turntableFrames = frames;
      turntableFramesField.input.value = String(frames);
      changed = true;
    }
    if (angle !== undefined) {
      if (typeof angle !== 'number' || !Number.isFinite(angle) || angle < MINIMUM_TURNTABLE_ANGLE || angle > MAXIMUM_TURNTABLE_ANGLE) {
        throw new RangeError(`Turntable angle must be a number from ${MINIMUM_TURNTABLE_ANGLE} to ${MAXIMUM_TURNTABLE_ANGLE}.`);
      }
      state.turntableAngle = Math.round(angle);
      turntableAngleField.input.value = String(state.turntableAngle);
      changed = true;
    }
    if (changed) notifyOptionsChanged();
  }

  function setVideoOptions({ fps, duration } = {}) {
    let changed = false;
    if (fps !== undefined) {
      const maximumFps = state.imageFormat === 'gif' ? MAXIMUM_GIF_FPS : MAXIMUM_VIDEO_FPS;
      if (!Number.isInteger(fps) || fps < MINIMUM_VIDEO_FPS || fps > maximumFps) {
        throw new RangeError(`Video FPS must be an integer from ${MINIMUM_VIDEO_FPS} to ${maximumFps}.`);
      }
      state.videoFps = fps;
      videoFpsField.input.value = String(fps);
      changed = true;
    }
    if (duration !== undefined) {
      if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < MINIMUM_VIDEO_DURATION || duration > MAXIMUM_VIDEO_DURATION) {
        throw new RangeError(`Video duration must be a number from ${MINIMUM_VIDEO_DURATION} to ${MAXIMUM_VIDEO_DURATION} seconds.`);
      }
      state.videoDuration = Math.round(duration);
      videoDurationField.input.value = String(state.videoDuration);
      changed = true;
    }
    if (changed) notifyOptionsChanged();
  }

  function onOptionsChange(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  }

  function chipFor(fact) {
    if (fact.frame) {
      const [width, height] = fact.frame;
      const picture = createElement(documentReference, 'span', { className: 'crucible-studio-export-frame', dataset: { tall: String(height > width) }, attributes: { role: 'img', 'aria-label': 'Shape of the picture' } });
      picture.style.aspectRatio = `${width} / ${height}`;
      return createElement(documentReference, 'span', { className: 'crucible-studio-export-fact' }, picture);
    }
    return createElement(documentReference, 'span', { className: 'crucible-studio-export-fact', dataset: { warning: String(Boolean(fact.icon === 'warning')) } }, ...(fact.icon ? [createIcon(fact.icon)] : []), createElement(documentReference, 'span', { textContent: fact.text }));
  }

  const shownKeys = {};
  /** Replaces the facts of one kind. Each fact is `{ text, icon? }`, or `{ frame: [width, height] }` for the shape of the picture. Unchanged facts are left alone. */
  function showFacts(kindId, facts) {
    const key = JSON.stringify(facts);
    if (shownKeys[kindId] === key) return;
    shownKeys[kindId] = key;
    parts[kindId].facts.replaceChildren(...facts.map(chipFor));
  }

  /** A kind that cannot be saved right now: its button is disabled and its facts line says why. */
  function setBlocked(kindId, blocked) {
    if (blocked) parts[kindId].action.setAttribute('aria-disabled', 'true');
    else parts[kindId].action.removeAttribute('aria-disabled');
  }

  /** Runs `handler` when the kind's button is pressed, unless the kind is blocked. A new run clears the line of the last one first. */
  function onAction(kindId, handler) {
    parts[kindId].action.addEventListener('click', event => {
      if (parts[kindId].action.getAttribute('aria-disabled') === 'true') return;
      clearResult(kindId);
      return handler(event, getOptions());
    });
  }

  /** The line under an action: a check for a file that was written, a warning for one that was not. */
  function showResult(kindId, { ok, text }) {
    const { result } = parts[kindId];
    result.dataset.state = ok ? 'ok' : 'failed';
    result.replaceChildren(createIcon(ok ? 'check' : 'warning'), createElement(documentReference, 'span', { textContent: text }));
    result.removeAttribute('hidden');
    status.textContent = text;
  }

  function clearResult(kindId) {
    parts[kindId].result.setAttribute('hidden', '');
    parts[kindId].result.replaceChildren();
  }

  function clearResults() {
    for (const kind of KIND_ROWS) clearResult(kind.id);
    status.textContent = '';
  }

  function hasResults() {
    return KIND_ROWS.some(kind => !parts[kind.id].result.hasAttribute('hidden'));
  }

  return {
    element,
    onAction,
    showFacts,
    setBlocked,
    showResult,
    clearResult,
    clearResults,
    hasResults,
    getOptions,
    setRenderMode,
    setPathTracerBackend,
    setSamples,
    setOidnDenoise,
    setImageFormat,
    setExrPasses,
    setModelFormat,
    setModelUnit,
    setModelUp,
    followSceneUnit,
    followSceneOutput,
    setTurntableOptions,
    setVideoOptions,
    onOptionsChange,
  };
}

if (!hasStudioTab('export')) {
  registerStudioTab({
    id: 'export',
    label: 'Export',
    order: 60,
    workspaces: ['export'],
    createPanel: ({ documentReference, builders }) => createExportPanel({
      documentReference,
      createElement: builders.createElement,
      createIcon: iconName => builders.createIcon(documentReference, iconName),
    }),
  });
}
