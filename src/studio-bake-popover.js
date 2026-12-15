// Interactive Bake popover for Crucible Studio: triggers Lightmap bake (src/light-bake.js) and UV-space Mesh Map
// bakes (AO, Curvature, Normal via src/mesh-map-bake.js) with live progress and cancellation.
// Heavy bake engines load lazily when a job starts so Studio startup stays light.
import { registerStudioStyle } from './studio-registry.js';

export const BAKE_JOB_KINDS = Object.freeze([
  Object.freeze({ id: 'lightmap', label: 'Lightmap', action: 'Bake lightmap', group: 'scene' }),
  Object.freeze({ id: 'ao', label: 'Mesh AO', action: 'Bake AO', group: 'mesh' }),
  Object.freeze({ id: 'curvature', label: 'Curvature', action: 'Bake Curvature', group: 'mesh' }),
  Object.freeze({ id: 'normal', label: 'Normal', action: 'Bake Normal', group: 'mesh' }),
]);

export const MESH_MAP_BAKE_RESOLUTIONS = Object.freeze([128, 256, 512, 1024]);

const VALID_MESH_MAP_KINDS = Object.freeze(['ao', 'curvature', 'normal', 'thickness']);
const MINIMUM_LIGHTMAP_SAMPLES = 1;
const MAXIMUM_LIGHTMAP_SAMPLES = 512;
const MINIMUM_LIGHTMAP_BOUNCES = 1;
const MAXIMUM_LIGHTMAP_BOUNCES = 8;
const MINIMUM_TEXELS_PER_UNIT = 0.5;
const MAXIMUM_TEXELS_PER_UNIT = 64;
const MINIMUM_MESH_RAYS = 1;
const MAXIMUM_MESH_RAYS = 64;
const MINIMUM_RAY_DISTANCE = 1e-9;
const MAXIMUM_RAY_DISTANCE = 1e9;
const MINIMUM_EDGE_PADDING = 0;
const MAXIMUM_EDGE_PADDING = 64;

export const STUDIO_BAKE_POPOVER_CSS = `
.crucible-studio-bake-popover {
  position: absolute;
  inset-block-start: calc(var(--studio-edge, 12px) + 104px);
  inset-inline-start: 50%;
  translate: -50% 0;
  z-index: 16;
  inline-size: min(296px, calc(100% - 24px));
  padding: var(--studio-space-12, 12px);
  border: 1px solid var(--studio-border);
  border-radius: 12px;
  background: var(--studio-panel);
  box-shadow: var(--studio-shadow);
  color: var(--studio-text);
  font-family: var(--studio-font);
  display: grid;
  gap: var(--studio-space-12, 12px);
}
.crucible-studio-bake-popover[hidden] {
  display: none;
}
.crucible-studio-bake-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8, 8px);
}
.crucible-studio-bake-title {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4, 4px);
  font-family: var(--studio-font-heading);
  font-size: 12.5px;
  font-weight: 600;
}
.crucible-studio-bake-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 24px;
  block-size: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  cursor: pointer;
}
.crucible-studio-bake-close:hover {
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
  color: var(--studio-text);
}
.crucible-studio-bake-section {
  display: grid;
  gap: var(--studio-space-8, 8px);
}
.crucible-studio-bake-section-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
}
.crucible-studio-bake-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-4, 4px);
}
.crucible-studio-bake-fields[data-columns="2"] {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.crucible-studio-bake-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-bake-field input,
.crucible-studio-bake-field select {
  inline-size: 100%;
  min-inline-size: 0;
  box-sizing: border-box;
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-bg, var(--studio-panel));
  color: var(--studio-text);
  font: 500 11.5px/1.3 var(--studio-font-mono);
  font-variant-numeric: tabular-nums;
}
.crucible-studio-bake-field input::placeholder {
  color: var(--studio-muted);
  opacity: 1;
}
.crucible-studio-bake-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--studio-space-4, 4px);
}
.crucible-studio .crucible-studio-bake-trigger {
  inline-size: 100%;
  justify-content: center;
  min-block-size: 28px;
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border: 1px solid color-mix(in srgb, var(--studio-text) 16%, var(--studio-border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
  color: var(--studio-text);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.crucible-studio .crucible-studio-bake-trigger:hover:not(:disabled) {
  border-color: var(--studio-accent);
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
}
.crucible-studio .crucible-studio-bake-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.crucible-studio-bake-progress {
  display: grid;
  gap: var(--studio-space-4, 4px);
  padding: var(--studio-space-8, 8px);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 5%, transparent);
}
.crucible-studio-bake-progress[hidden] {
  display: none;
}
.crucible-studio-bake-progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8, 8px);
  font-size: 11.5px;
}
.crucible-studio-bake-track {
  inline-size: 100%;
  block-size: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--studio-text) 12%, transparent);
  overflow: hidden;
}
.crucible-studio-bake-fill {
  block-size: 100%;
  inline-size: 0%;
  border-radius: 999px;
  background: var(--studio-accent);
}
.crucible-studio-bake-cancel {
  padding: var(--studio-space-4, 4px) var(--studio-space-8, 8px);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: transparent;
  color: var(--studio-text);
  font-size: 11px;
  cursor: pointer;
}
.crucible-studio-bake-status {
  font-size: 11.5px;
  color: var(--studio-muted);
  min-block-size: 16px;
}
.crucible-studio-bake-status[data-state="ok"] {
  color: var(--studio-ok);
}
.crucible-studio-bake-status[data-state="failed"] {
  color: var(--studio-accent);
}
`;

registerStudioStyle(STUDIO_BAKE_POPOVER_CSS);

function defaultCreateElement(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'attributes') {
      for (const [attributeName, attributeValue] of Object.entries(value)) {
        if (attributeValue !== null && attributeValue !== undefined) {
          element.setAttribute(attributeName, String(attributeValue));
        }
      }
    } else if (key === 'dataset') {
      Object.assign(element.dataset, value);
    } else {
      element[key] = value;
    }
  }
  element.append(...children);
  return element;
}

function setElementHidden(element, isHidden) {
  element.hidden = isHidden;
  element.toggleAttribute('hidden', isHidden);
}

function clampNumber(value, minimum, maximum, fallback, integer = false) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  const clamped = Math.min(maximum, Math.max(minimum, numeric));
  return integer ? Math.round(clamped) : clamped;
}

function optionalClampedNumber(value, minimum, maximum, integer) {
  if (String(value).trim() === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return clampNumber(numeric, minimum, maximum, minimum, integer);
}

function throwIfCanceled(signal, label) {
  if (signal?.aborted) {
    throw new Error(`${label} was canceled.`);
  }
}

async function defaultLoadLightBake() {
  return import('./light-bake.js');
}

async function defaultLoadMeshMapBake() {
  return import('./mesh-map-bake.js');
}

/**
 * Runs a stepped CPU lightmap bake via `src/light-bake.js`, reporting progress at checkpoints and stopping
 * immediately when `signal` aborts.
 */
export async function runLightmapBakeJob({
  parts,
  lighting,
  options = {},
  signal,
  onProgress,
  loadLightBake = defaultLoadLightBake,
}) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('Lightmap bake requires a non-empty parts array.');
  }
  if (!lighting || typeof lighting !== 'object') {
    throw new TypeError('Lightmap bake requires a lighting object.');
  }
  throwIfCanceled(signal, 'Lightmap bake');
  const started = performance.now();
  const lightBake = await loadLightBake();
  throwIfCanceled(signal, 'Lightmap bake');

  const normalized = lightBake.normalizeBakeOptions(options);
  onProgress?.({ stage: 'Planning lightmaps', fraction: 0.05, percent: 5 });

  const planSteps = lightBake.planLightmapsSteps(parts, lighting, normalized);
  let planStep = planSteps.next();
  while (!planStep.done) {
    throwIfCanceled(signal, 'Lightmap bake');
    planStep = planSteps.next();
  }
  const plan = planStep.value;
  onProgress?.({ stage: 'Tracing bounced light', fraction: 0.25, percent: 25 });

  const traceSteps = lightBake.traceLightmapsSteps(plan, normalized);
  let traceCount = 0;
  let traceStep = traceSteps.next();
  while (!traceStep.done) {
    throwIfCanceled(signal, 'Lightmap bake');
    traceCount += 1;
    const fraction = Math.min(0.95, 0.25 + (traceCount / (traceCount + 8)) * 0.7);
    onProgress?.({ stage: 'Tracing bounced light', fraction, percent: Math.round(fraction * 100) });
    traceStep = traceSteps.next();
  }
  onProgress?.({ stage: 'Finished lightmap bake', fraction: 1, percent: 100 });
  return {
    kind: 'lightmap',
    parts: traceStep.value.parts,
    report: traceStep.value.report,
    durationMilliseconds: Math.round(performance.now() - started),
  };
}

/**
 * Runs a UV-space mesh map bake (`ao`, `curvature`, `normal`, or `thickness`) lazily via `src/mesh-map-bake.js`.
 */
export async function runMeshMapBakeJob({
  kind,
  geometry,
  highGeometry,
  options = {},
  signal,
  onProgress,
  loadMeshMapBake = defaultLoadMeshMapBake,
}) {
  if (!VALID_MESH_MAP_KINDS.includes(kind)) {
    throw new RangeError(`Unknown mesh map bake kind "${String(kind)}". Use one of ${VALID_MESH_MAP_KINDS.join(', ')}.`);
  }
  if (!geometry || typeof geometry !== 'object') {
    throw new TypeError(`Mesh map bake "${kind}" requires a target geometry with positions and UVs.`);
  }
  throwIfCanceled(signal, `Mesh ${kind} bake`);
  const started = performance.now();
  const meshMapBake = await loadMeshMapBake();
  throwIfCanceled(signal, `Mesh ${kind} bake`);

  onProgress?.({ stage: `Baking ${kind} map`, fraction: 0.2, percent: 20 });
  let map;
  if (kind === 'normal') {
    map = meshMapBake.bakeHighToLowNormalMap(geometry, highGeometry ?? geometry, options);
  } else if (highGeometry) {
    const baked = meshMapBake.bakeHighToLowMaps(geometry, highGeometry, { ...options, maps: [kind] });
    if (baked.hitTexels === 0) {
      throw new Error(`The ${kind} bake found no detail: the detailed mesh is out of reach of the low-poly mesh. Move the two meshes so they overlap, then bake again.`);
    }
    map = baked[kind];
  } else {
    map = meshMapBake.bakeMeshMap(geometry, kind, options);
  }
  throwIfCanceled(signal, `Mesh ${kind} bake`);

  onProgress?.({ stage: `Finished ${kind} map`, fraction: 1, percent: 100 });
  return {
    kind,
    map,
    width: map.width,
    height: map.height,
    durationMilliseconds: Math.round(performance.now() - started),
  };
}

/**
 * Creates the interactive Bake popover dialog with Lightmap and Mesh Map (AO, Curvature, Normal) controls,
 * live progress indicator, and Cancel button.
 */
export function createBakePopover({
  documentReference,
  createElement = defaultCreateElement,
  createIcon,
  onStartBake,
  onCancelBake,
  onClose,
}) {
  const settings = {
    lightmapSamples: 64,
    lightmapBounces: 3,
    texelsPerUnit: 6,
    meshResolution: 512,
    meshRays: 16,
    normalRayDistance: null,
    normalEdgePadding: null,
  };

  let activeJob = null;
  let activeAbortController = null;

  const closeButton = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-bake-close',
      dataset: { bakeAction: 'close' },
      attributes: { 'aria-label': 'Close bake popover' },
    },
    createIcon('close'),
  );
  closeButton.addEventListener('click', () => onClose?.());

  const header = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-bake-header' },
    createElement(
      documentReference,
      'span',
      { className: 'crucible-studio-bake-title' },
      createIcon('sun'),
      createElement(documentReference, 'span', { textContent: 'Bake' }),
    ),
    closeButton,
  );

  function numberField(labelText, { min, max, step, value, datasetKey, onChange, placeholder, title }) {
    const input = createElement(documentReference, 'input', {
      type: 'number',
      value: value === null ? '' : String(value),
      dataset: { [datasetKey]: 'true' },
      attributes: { min: String(min), max: String(max), step: String(step), 'aria-label': labelText },
    });
    if (placeholder) input.setAttribute('placeholder', placeholder);
    if (title) input.setAttribute('title', title);
    input.addEventListener('change', () => onChange(input.value));
    input.addEventListener('input', () => onChange(input.value));
    return {
      input,
      field: createElement(
        documentReference,
        'label',
        { className: 'crucible-studio-bake-field' },
        createElement(documentReference, 'span', { textContent: labelText }),
        input,
      ),
    };
  }

  const samplesField = numberField('Samples', {
    min: MINIMUM_LIGHTMAP_SAMPLES,
    max: MAXIMUM_LIGHTMAP_SAMPLES,
    step: 1,
    value: settings.lightmapSamples,
    datasetKey: 'bakeSamples',
    onChange: rawValue => {
      settings.lightmapSamples = clampNumber(rawValue, MINIMUM_LIGHTMAP_SAMPLES, MAXIMUM_LIGHTMAP_SAMPLES, settings.lightmapSamples, true);
    },
  });

  const bouncesField = numberField('Bounces', {
    min: MINIMUM_LIGHTMAP_BOUNCES,
    max: MAXIMUM_LIGHTMAP_BOUNCES,
    step: 1,
    value: settings.lightmapBounces,
    datasetKey: 'bakeBounces',
    onChange: rawValue => {
      settings.lightmapBounces = clampNumber(rawValue, MINIMUM_LIGHTMAP_BOUNCES, MAXIMUM_LIGHTMAP_BOUNCES, settings.lightmapBounces, true);
    },
  });

  const texelsField = numberField('Texels / m', {
    min: MINIMUM_TEXELS_PER_UNIT,
    max: MAXIMUM_TEXELS_PER_UNIT,
    step: 0.5,
    value: settings.texelsPerUnit,
    datasetKey: 'bakeTexels',
    onChange: rawValue => {
      settings.texelsPerUnit = clampNumber(rawValue, MINIMUM_TEXELS_PER_UNIT, MAXIMUM_TEXELS_PER_UNIT, settings.texelsPerUnit, false);
    },
  });

  const lightmapButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-bake-trigger',
    textContent: 'Bake lightmap',
    dataset: { bakeKind: 'lightmap' },
  });

  const lightmapSection = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-bake-section', attributes: { 'aria-label': 'Lightmap bake' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-section-title', textContent: 'Lightmap' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-fields' }, samplesField.field, bouncesField.field, texelsField.field),
    lightmapButton,
  );

  const resolutionSelect = createElement(
    documentReference,
    'select',
    { dataset: { bakeResolution: 'true' }, attributes: { 'aria-label': 'Mesh map resolution' } },
    ...MESH_MAP_BAKE_RESOLUTIONS.map(size => createElement(documentReference, 'option', { value: String(size), textContent: `${size} px` })),
  );
  resolutionSelect.value = String(settings.meshResolution);
  resolutionSelect.addEventListener('change', () => {
    const parsed = Number(resolutionSelect.value);
    if (MESH_MAP_BAKE_RESOLUTIONS.includes(parsed)) {
      settings.meshResolution = parsed;
    }
  });
  const resolutionField = createElement(
    documentReference,
    'label',
    { className: 'crucible-studio-bake-field' },
    createElement(documentReference, 'span', { textContent: 'Resolution' }),
    resolutionSelect,
  );

  const raysField = numberField('Rays', {
    min: MINIMUM_MESH_RAYS,
    max: MAXIMUM_MESH_RAYS,
    step: 1,
    value: settings.meshRays,
    datasetKey: 'bakeRays',
    onChange: rawValue => {
      settings.meshRays = clampNumber(rawValue, MINIMUM_MESH_RAYS, MAXIMUM_MESH_RAYS, settings.meshRays, true);
    },
  });

  const rayDistanceField = numberField('Ray distance (m)', {
    min: MINIMUM_RAY_DISTANCE,
    max: MAXIMUM_RAY_DISTANCE,
    step: 0.01,
    value: settings.normalRayDistance,
    datasetKey: 'bakeRayDistance',
    placeholder: 'Default',
    title: 'Normal bake: how far below the low surface a ray may reach. Empty uses the cage.',
    onChange: rawValue => {
      settings.normalRayDistance = optionalClampedNumber(rawValue, MINIMUM_RAY_DISTANCE, MAXIMUM_RAY_DISTANCE, false);
    },
  });

  const edgePaddingField = numberField('Edge padding (px)', {
    min: MINIMUM_EDGE_PADDING,
    max: MAXIMUM_EDGE_PADDING,
    step: 1,
    value: settings.normalEdgePadding,
    datasetKey: 'bakeEdgePadding',
    placeholder: 'Default',
    title: 'Normal bake: texels past each UV island edge that take the island colour. Empty uses 0.',
    onChange: rawValue => {
      settings.normalEdgePadding = optionalClampedNumber(rawValue, MINIMUM_EDGE_PADDING, MAXIMUM_EDGE_PADDING, true);
    },
  });

  const meshButtons = BAKE_JOB_KINDS.filter(kind => kind.group === 'mesh').map(kind =>
    createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-bake-trigger',
      textContent: kind.action,
      dataset: { bakeKind: kind.id },
    }),
  );

  const meshSection = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-bake-section', attributes: { 'aria-label': 'Mesh map bake' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-section-title', textContent: 'Mesh maps' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-fields', dataset: { columns: '2' } }, resolutionField, raysField.field),
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-actions' }, ...meshButtons.filter(button => button.dataset.bakeKind !== 'normal')),
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-fields', dataset: { columns: '2' } }, rayDistanceField.field, edgePaddingField.field),
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-actions' }, ...meshButtons.filter(button => button.dataset.bakeKind === 'normal')),
  );

  const progressStage = createElement(documentReference, 'span', { className: 'crucible-studio-bake-stage' });
  const cancelButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-bake-cancel',
    textContent: 'Cancel',
    dataset: { bakeAction: 'cancel' },
  });
  const progressFill = createElement(documentReference, 'div', { className: 'crucible-studio-bake-fill' });
  const progressBar = createElement(
    documentReference,
    'div',
    {
      className: 'crucible-studio-bake-track',
      attributes: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' },
    },
    progressFill,
  );
  const progressContainer = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-bake-progress' },
    createElement(documentReference, 'div', { className: 'crucible-studio-bake-progress-row' }, progressStage, cancelButton),
    progressBar,
  );
  setElementHidden(progressContainer, true);

  const statusLine = createElement(documentReference, 'div', {
    className: 'crucible-studio-bake-status',
    attributes: { role: 'status', 'aria-live': 'polite' },
  });

  const element = createElement(
    documentReference,
    'div',
    {
      className: 'crucible-studio-bake-popover',
      attributes: { role: 'dialog', 'aria-label': 'Bake maps' },
    },
    header,
    lightmapSection,
    meshSection,
    progressContainer,
    statusLine,
  );
  setElementHidden(element, true);

  const allTriggerButtons = [lightmapButton, ...meshButtons];

  function setBusy(busy) {
    for (const button of allTriggerButtons) {
      button.disabled = busy;
      if (busy) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    setElementHidden(progressContainer, !busy);
  }

  function setProgress({ stage, percent = 0 }) {
    const clampedPercent = Math.min(100, Math.max(0, Math.round(percent)));
    progressStage.textContent = `${stage} (${clampedPercent}%)`;
    progressBar.setAttribute('aria-valuenow', String(clampedPercent));
    progressFill.style.setProperty('inline-size', `${clampedPercent}%`);
  }

  function setStatus(text, state = 'idle') {
    statusLine.textContent = text;
    statusLine.dataset.state = state;
  }

  function getSettings() {
    return { ...settings };
  }

  function optionsForKind(kind) {
    if (kind === 'lightmap') {
      return {
        samples: settings.lightmapSamples,
        bounces: settings.lightmapBounces,
        texelsPerUnit: settings.texelsPerUnit,
      };
    }
    const meshOptions = {
      resolution: settings.meshResolution,
      rays: settings.meshRays,
    };
    if (kind !== 'normal') return meshOptions;
    if (settings.normalRayDistance !== null) meshOptions.rayDistance = settings.normalRayDistance;
    if (settings.normalEdgePadding !== null) meshOptions.bleed = settings.normalEdgePadding;
    return meshOptions;
  }

  async function startBake(kind) {
    if (activeJob) return null;
    const descriptor = BAKE_JOB_KINDS.find(entry => entry.id === kind);
    if (!descriptor) {
      throw new RangeError(`Unknown bake kind "${String(kind)}". Use one of ${BAKE_JOB_KINDS.map(entry => entry.id).join(', ')}.`);
    }
    if (typeof onStartBake !== 'function') {
      setStatus(`No bake handler wired for ${descriptor.label}.`, 'failed');
      return null;
    }
    const controller = new AbortController();
    activeAbortController = controller;
    setBusy(true);
    setStatus('', 'idle');
    setProgress({ stage: `Baking ${descriptor.label}`, percent: 0 });
    const jobPromise = (async () => {
      try {
        const result = await onStartBake({
          kind,
          options: optionsForKind(kind),
          signal: controller.signal,
          onProgress: update => {
            if (!controller.signal.aborted) {
              setProgress({
                stage: update.stage ?? `Baking ${descriptor.label}`,
                percent: update.percent ?? Math.round((update.fraction ?? 0) * 100),
              });
            }
          },
        });
        if (controller.signal.aborted) {
          setStatus(`${descriptor.label} bake canceled.`, 'idle');
          return null;
        }
        const summary = result?.summary ?? `Baked ${descriptor.label}`;
        setStatus(summary, 'ok');
        return result ?? null;
      } catch (error) {
        if (controller.signal.aborted) {
          setStatus(`${descriptor.label} bake canceled.`, 'idle');
          return null;
        }
        setStatus(error?.message ?? `${descriptor.label} bake failed.`, 'failed');
        return null;
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null;
          activeJob = null;
          setBusy(false);
        }
      }
    })();
    activeJob = jobPromise;
    return jobPromise;
  }

  function cancelBake() {
    if (!activeAbortController) return false;
    activeAbortController.abort();
    onCancelBake?.();
    return true;
  }

  for (const button of allTriggerButtons) {
    button.addEventListener('click', () => {
      startBake(button.dataset.bakeKind);
    });
  }
  cancelButton.addEventListener('click', () => {
    cancelBake();
  });

  return {
    element,
    getSettings,
    startBake,
    cancelBake,
    setProgress,
    setStatus,
    get isRunning() {
      return activeJob !== null;
    },
  };
}
