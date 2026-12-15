// Multi-curve graph view and Bezier handle editor for the Animate timeline dock (#4164).
// Plots all enabled animated channels together on the dock's time scale so keys sit directly under ruler ticks,
// and wires keyframe and tangent handle dragging through animation-key-handles.js as single undo steps.
import './studio-timeline-graph-styles.js';
import { easedProgress } from './easing.js';
import {
  KEY_HANDLE_TYPES,
  moveKeyHandle,
  setKeyHandleTypes,
  stripKeyHandleTypes,
} from './animation-key-handles.js';
import { nodeAnimatedEntries, editChannelKey } from './studio-property-keys.js';
import { keyValueForEditor, keyValueFromEditor } from './studio-timeline-rows.js';
import { SCRUB_THUMB_WIDTH, snapTimeToFrame } from './studio-timeline-keys.js';
import { timelineLocksFor } from './studio-timeline-row-toggles.js';
import { lockedRowMessage } from './studio-key-lock.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const DEFAULT_FPS = 24;
const GRAPH_HEIGHT = 152;
const GRAPH_PAD_TOP = 14;
const GRAPH_PAD_BOTTOM = 14;
const KEY_TIME_TOLERANCE = 0.005;
const MIN_KEY_GAP = 0.01;
const MIN_HANDLE_DELTA_TIME = 0.02;
const SAMPLE_STEPS = 64;
const DRAG_THRESHOLD_PIXELS = 3;

export const CURVE_AXIS_NAMES = Object.freeze(['X', 'Y', 'Z', 'W']);
export const HANDLE_TYPE_LABELS = Object.freeze({
  auto: 'Auto',
  auto_clamped: 'Auto clamped',
  vector: 'Vector',
  aligned: 'Aligned',
  free: 'Free',
});

const PROPERTY_TITLES = Object.freeze({
  translation: 'Position',
  rotation: 'Rotation',
  scale: 'Scale',
  opacity: 'Opacity',
  color: 'Color',
  emissiveColor: 'Emissive',
  emission: 'Emission',
  metallic: 'Metallic',
  roughness: 'Roughness',
  eye: 'Camera Eye',
  target: 'Camera Target',
  fov: 'FOV',
  roll: 'Roll',
  weight: 'Weight',
  position: 'Position',
  direction: 'Direction',
  intensity: 'Intensity',
  oceanTime: 'Ocean Time',
  waveTime: 'Wave Time',
});

const KIND_LABELS = Object.freeze({
  camera: 'Camera',
  sun: 'Sun',
  environment: 'World',
  effects: 'Effects',
});

function sameTrack(first, second) {
  return Boolean(first && second && (first.kind ?? 'node') === (second.kind ?? 'node') && (first.id ?? null) === (second.id ?? null) && first.property === second.property);
}

function sameTime(first, second) {
  return Math.abs(first - second) < KEY_TIME_TOLERANCE;
}

function trackIdentity(track) {
  return `${track.kind ?? 'node'}:${track.id ?? ''}:${track.property}`;
}

export function curveIdentity(track, axisIndex) {
  return `${trackIdentity(track)}:${axisIndex}`;
}

function handleStateKey(track, time) {
  return `${trackIdentity(track)}@${Math.round(time * 1e4)}`;
}

function ownerLabel(entry) {
  return entry.id ?? KIND_LABELS[entry.kind] ?? entry.kind;
}

function propertyLabel(property) {
  return PROPERTY_TITLES[property] ?? property;
}

function componentsOf(value) {
  return Array.isArray(value) ? value : [value];
}

function usesRawComponents(track) {
  return track.property !== 'rotation' || track.interpolation === 'CUBICSPLINE';
}

function plottedValuesForKey(track, keyframe) {
  if (usesRawComponents(track)) {
    return componentsOf(keyframe.value);
  }
  return keyValueForEditor(track.property, keyframe.value);
}

function axisColorSlot(componentCount, axisIndex, scalarIndex) {
  if (componentCount === 1) {
    return scalarIndex % 2 === 0 ? 'scalar' : 'alt';
  }
  return ['x', 'y', 'z', 'w'][axisIndex] ?? 'scalar';
}

function keyOffsetPixels(time, duration, canvasWidth) {
  const fraction = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  return SCRUB_THUMB_WIDTH / 2 + (canvasWidth - SCRUB_THUMB_WIDTH) * fraction;
}

function timeFromOffsetPixels(pixelX, duration, canvasWidth) {
  const usable = Math.max(1, canvasWidth - SCRUB_THUMB_WIDTH);
  const fraction = Math.min(1, Math.max(0, (pixelX - SCRUB_THUMB_WIDTH / 2) / usable));
  return fraction * duration;
}

/** Collects every numeric curve across visible animated tracks so multiple tracks and axes plot together. */
export function collectGraphCurves(entries, rawTracks, { hiddenCurveIds = new Set(), scope = 'selected' } = {}) {
  const curves = [];
  let scalarIndex = 0;
  for (const entry of entries) {
    if (entry.property === 'visible') continue;
    const rawTrack = rawTracks.find(candidate => sameTrack(candidate, entry));
    if (!rawTrack?.keyframes?.length) continue;
    const sampleValues = plottedValuesForKey(rawTrack, rawTrack.keyframes[0]);
    const componentCount = sampleValues.length;
    const baseName = scope === 'all'
      ? `${ownerLabel(entry)} ${propertyLabel(entry.property)}`
      : propertyLabel(entry.property);
    for (let axisIndex = 0; axisIndex < componentCount; axisIndex += 1) {
      const id = curveIdentity(entry, axisIndex);
      const axisLabel = componentCount === 1 ? '' : CURVE_AXIS_NAMES[axisIndex] ?? String(axisIndex);
      const colorSlot = axisColorSlot(componentCount, axisIndex, scalarIndex);
      if (componentCount === 1) scalarIndex += 1;
      curves.push({
        id,
        target: { kind: entry.kind, id: entry.id ?? null, property: entry.property },
        track: rawTrack,
        property: entry.property,
        axisIndex,
        axisLabel,
        componentCount,
        colorSlot,
        label: axisLabel ? `${baseName} ${axisLabel}` : baseName,
        visible: !hiddenCurveIds.has(id),
        muted: Boolean(entry.muted),
      });
    }
  }
  return curves;
}

function evaluateAxisAt(keyframes, track, axisIndex, time) {
  let effectiveTime = time;
  const firstTime = keyframes[0].time;
  const lastTime = keyframes[keyframes.length - 1].time;
  const span = Math.max(1e-4, lastTime - firstTime);
  const modifiers = track.modifiers ?? [];
  for (const modifier of modifiers) {
    if (modifier.type === 'cycles' && (time < firstTime || time > lastTime)) {
      const mode = time < firstTime ? modifier.before : modifier.after;
      if (mode === 'repeat') {
        const wrapped = ((time - firstTime) % span + span) % span;
        effectiveTime = firstTime + wrapped;
      } else if (mode === 'mirror') {
        const cycle = Math.floor((time - firstTime) / span);
        const wrapped = ((time - firstTime) % span + span) % span;
        effectiveTime = cycle % 2 === 0 ? firstTime + wrapped : lastTime - wrapped;
      }
    } else if (modifier.type === 'stepped' && modifier.step > 0) {
      const offset = modifier.offset ?? 0;
      effectiveTime = Math.floor((effectiveTime - offset) / modifier.step) * modifier.step + offset;
    }
  }

  const interpolation = track.interpolation ?? 'LINEAR';
  let baseValue;
  if (effectiveTime <= firstTime) {
    baseValue = plottedValuesForKey(track, keyframes[0])[axisIndex] ?? 0;
  } else if (effectiveTime >= lastTime) {
    baseValue = plottedValuesForKey(track, keyframes[keyframes.length - 1])[axisIndex] ?? 0;
  } else {
    let lower = 0;
    while (lower + 1 < keyframes.length && keyframes[lower + 1].time <= effectiveTime) lower += 1;
    const start = keyframes[lower];
    const end = keyframes[lower + 1];
    const startValue = plottedValuesForKey(track, start)[axisIndex] ?? 0;
    const endValue = plottedValuesForKey(track, end)[axisIndex] ?? 0;
    const interval = Math.max(1e-4, end.time - start.time);
    let progress = (effectiveTime - start.time) / interval;
    if (interpolation === 'STEP') {
      baseValue = startValue;
    } else if (interpolation === 'CUBICSPLINE') {
      const squared = progress * progress;
      const cubed = squared * progress;
      const outSlope = componentsOf(start.outTangent ?? 0)[axisIndex] ?? 0;
      const inSlope = componentsOf(end.inTangent ?? 0)[axisIndex] ?? 0;
      baseValue = (2 * cubed - 3 * squared + 1) * startValue
        + (cubed - 2 * squared + progress) * interval * outSlope
        + (-2 * cubed + 3 * squared) * endValue
        + (cubed - squared) * interval * inSlope;
    } else {
      if (start.easing) progress = easedProgress(start, progress);
      else if (interpolation === 'SMOOTH') progress = progress * progress * (3 - 2 * progress);
      baseValue = startValue + (endValue - startValue) * progress;
    }
  }

  for (const modifier of modifiers) {
    if (modifier.type === 'noise') {
      const scale = Math.max(1e-3, modifier.scale ?? 0.5);
      const strength = modifier.strength ?? 0.25;
      const phase = modifier.phase ?? 0;
      const seed = modifier.seed ?? 1;
      baseValue += Math.sin((time / scale) * Math.PI * 2 + phase + seed * 1.37) * strength;
    } else if (modifier.type === 'limits') {
      if (modifier.min !== undefined) baseValue = Math.max(modifier.min, baseValue);
      if (modifier.max !== undefined) baseValue = Math.min(modifier.max, baseValue);
    }
  }
  return baseValue;
}

/** Samples one curve axis across `[timeMin, timeMax]` for SVG path plotting. */
export function sampleMultiCurve(track, axisIndex, timeMin, timeMax, sampleCount = SAMPLE_STEPS) {
  const keyframes = (track?.keyframes ?? []).slice().sort((first, second) => first.time - second.time);
  if (keyframes.length === 0) return [];
  const span = Math.max(1e-4, timeMax - timeMin);
  const points = [];
  for (let step = 0; step <= sampleCount; step += 1) {
    const time = timeMin + (span * step) / sampleCount;
    points.push({ time, value: evaluateAxisAt(keyframes, track, axisIndex, time) });
  }
  return points;
}

/** Effective incoming and outgoing slopes for a keyframe on one axis: stored spline tangents or neighbor chord slopes. */
export function effectiveKeyTangents(track, keyIndex, axisIndex) {
  const keyframes = (track?.keyframes ?? []).slice().sort((first, second) => first.time - second.time);
  const key = keyframes[keyIndex];
  if (!key) return { inSlope: 0, outSlope: 0 };
  if (track.interpolation === 'CUBICSPLINE' && key.inTangent !== undefined && key.outTangent !== undefined) {
    return {
      inSlope: componentsOf(key.inTangent)[axisIndex] ?? 0,
      outSlope: componentsOf(key.outTangent)[axisIndex] ?? 0,
    };
  }
  const current = plottedValuesForKey(track, key)[axisIndex] ?? 0;
  let inSlope = 0;
  let outSlope = 0;
  if (keyIndex > 0) {
    const previous = keyframes[keyIndex - 1];
    const previousValue = plottedValuesForKey(track, previous)[axisIndex] ?? 0;
    const gap = Math.max(1e-4, key.time - previous.time);
    inSlope = (current - previousValue) / gap;
  }
  if (keyIndex + 1 < keyframes.length) {
    const next = keyframes[keyIndex + 1];
    const nextValue = plottedValuesForKey(track, next)[axisIndex] ?? 0;
    const gap = Math.max(1e-4, next.time - key.time);
    outSlope = (nextValue - current) / gap;
  }
  return { inSlope, outSlope };
}

/** Visual handle arm length in seconds around `keyIndex`, scaled to neighbor intervals so handles never collide. */
export function computeHandleSpan(keyframes, keyIndex, duration, side) {
  const safeDuration = Math.max(0.25, duration);
  const fallback = safeDuration * 0.08;
  const neighbour = side === 'in' ? keyframes[keyIndex - 1] : keyframes[keyIndex + 1];
  if (!neighbour) {
    return Math.min(safeDuration * 0.12, Math.max(safeDuration * 0.04, fallback));
  }
  const interval = Math.abs(neighbour.time - keyframes[keyIndex].time);
  return Math.min(safeDuration * 0.16, Math.max(MIN_HANDLE_DELTA_TIME * 2, interval * 0.28));
}

/** Position of a tangent handle knob in `(time, value)` curve coordinates. */
export function tangentHandlePosition({ keyTime, keyValue, slope, side, handleSpan }) {
  const signedSpan = side === 'in' ? -handleSpan : handleSpan;
  return {
    time: keyTime + signedSpan,
    value: keyValue + slope * signedSpan,
  };
}

/** Converts a pointer position in `(time, value)` coordinates into a finite tangent slope (value per second). */
export function slopeFromHandleDrag({ keyTime, keyValue, pointerTime, pointerValue, side, minDeltaTime = MIN_HANDLE_DELTA_TIME }) {
  const deltaTime = side === 'in'
    ? Math.max(minDeltaTime, keyTime - pointerTime)
    : Math.max(minDeltaTime, pointerTime - keyTime);
  const deltaValue = side === 'in' ? keyValue - pointerValue : pointerValue - keyValue;
  return Math.round((deltaValue / deltaTime) * 1000) / 1000;
}

/** Computes shared vertical value bounds across all visible curves (and their spline handles) so multi-curve editing stays readable. */
export function computeMultiCurveValueBounds(curves, duration = 4) {
  let valueMin = Infinity;
  let valueMax = -Infinity;
  for (const curve of curves) {
    if (!curve.visible) continue;
    const sampled = sampleMultiCurve(curve.track, curve.axisIndex, 0, Math.max(0.1, duration), 32);
    for (const point of sampled) {
      if (Number.isFinite(point.value)) {
        valueMin = Math.min(valueMin, point.value);
        valueMax = Math.max(valueMax, point.value);
      }
    }
    const keyframes = (curve.track.keyframes ?? []).slice().sort((first, second) => first.time - second.time);
    keyframes.forEach((keyframe, keyIndex) => {
      const keyValue = plottedValuesForKey(curve.track, keyframe)[curve.axisIndex] ?? 0;
      const tangents = effectiveKeyTangents(curve.track, keyIndex, curve.axisIndex);
      for (const side of ['in', 'out']) {
        if ((side === 'in' && keyIndex === 0) || (side === 'out' && keyIndex === keyframes.length - 1)) continue;
        const span = computeHandleSpan(keyframes, keyIndex, duration, side);
        const slope = side === 'in' ? tangents.inSlope : tangents.outSlope;
        const point = tangentHandlePosition({ keyTime: keyframe.time, keyValue, slope, side, handleSpan: span });
        if (Number.isFinite(point.value)) {
          valueMin = Math.min(valueMin, point.value);
          valueMax = Math.max(valueMax, point.value);
        }
      }
    });
  }
  if (!Number.isFinite(valueMin) || !Number.isFinite(valueMax)) {
    return { valueMin: -1, valueMax: 1 };
  }
  const span = Math.max(0.5, valueMax - valueMin);
  return {
    valueMin: valueMin - span * 0.16,
    valueMax: valueMax + span * 0.16,
  };
}

function hydrateHandleTypes(track, handleTypeState) {
  const prepared = structuredClone(track);
  for (const keyframe of prepared.keyframes) {
    delete keyframe.easing;
    const stored = handleTypeState?.get(handleStateKey(prepared, keyframe.time));
    if (stored && KEY_HANDLE_TYPES.includes(stored)) {
      keyframe.handleType = stored;
    }
  }
  return prepared;
}

function recordHandleTypes(track, handleTypeState) {
  if (!handleTypeState) return;
  for (const keyframe of track.keyframes) {
    if (keyframe.handleType) {
      handleTypeState.set(handleStateKey(track, keyframe.time), keyframe.handleType);
    }
  }
}

/** Applies a handle type (`auto`, `auto_clamped`, `vector`, `aligned`, `free`) to one key via `setKeyHandleTypes`. */
export function applyHandleTypeToTracks(tracks, target, keyTime, handleType, handleTypeState = null) {
  let updatedTrack = null;
  const nextTracks = tracks.map(track => {
    if (!sameTrack(track, target)) return track;
    const prepared = hydrateHandleTypes(track, handleTypeState);
    updatedTrack = setKeyHandleTypes(prepared, { type: handleType, times: [keyTime] });
    recordHandleTypes(updatedTrack, handleTypeState);
    return updatedTrack;
  });
  return {
    tracks: stripKeyHandleTypes(nextTracks),
    track: updatedTrack,
    handleType,
  };
}

/** Applies a tangent handle drag on one axis of a key via `moveKeyHandle`, preserving linked/free handle semantics. */
export function applyHandleDragToTracks(tracks, target, keyTime, axisIndex, side, slope, handleTypeState = null) {
  let updatedTrack = null;
  let resultingType = 'free';
  const nextTracks = tracks.map(track => {
    if (!sameTrack(track, target)) return track;
    const prepared = hydrateHandleTypes(track, handleTypeState);
    const key = prepared.keyframes.find(candidate => sameTime(candidate.time, keyTime));
    if (!key) return track;
    const size = componentsOf(key.value).length;
    const field = side === 'in' ? 'inTangent' : 'outTangent';
    let slopeValue;
    if (size === 1) {
      slopeValue = slope;
    } else {
      const existing = key[field] !== undefined
        ? componentsOf(key[field]).slice()
        : Array.from({ length: size }, (_, index) => {
          const keyIndex = prepared.keyframes.findIndex(candidate => sameTime(candidate.time, keyTime));
          const tangents = effectiveKeyTangents(prepared, keyIndex, index);
          return side === 'in' ? tangents.inSlope : tangents.outSlope;
        });
      existing[axisIndex] = slope;
      slopeValue = existing;
    }
    updatedTrack = moveKeyHandle(prepared, { time: keyTime, side, slope: slopeValue });
    const updatedKey = updatedTrack.keyframes.find(candidate => sameTime(candidate.time, keyTime));
    resultingType = updatedKey?.handleType ?? 'free';
    recordHandleTypes(updatedTrack, handleTypeState);
    return updatedTrack;
  });
  return {
    tracks: stripKeyHandleTypes(nextTracks),
    track: updatedTrack,
    handleType: resultingType,
  };
}

function formatAxisTick(value) {
  const abs = Math.abs(value);
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function isMotionEmpty(motion) {
  if (!motion) return true;
  return !(
    motion.tracks?.length ||
    motion.layers?.length ||
    motion.constraints?.length ||
    motion.ik?.length ||
    motion.drivers?.length ||
    motion.springs ||
    motion.face ||
    motion.drive
  );
}

/**
 * Builds the multi-curve graph editor surface for the Animate timeline dock.
 * Shares the dock's time scale, ruler ticks, zoom/pan, playhead, and scope with the dope-sheet rows.
 */
export function createTimelineGraph({
  documentReference,
  createElement,
  createIconButton,
  controller,
  announce,
  isDeleteKey,
  getScope,
  getCanvasWidth,
  getFps,
  onModeChange = null,
  onLayoutChange = null,
}) {
  let active = false;
  let shownDuration = 4;
  let valueBounds = { valueMin: -1, valueMax: 1 };
  let autoFitValue = true;
  let selectedKey = null;
  let dragState = null;
  const hiddenCurveIds = new Set();
  const handleTypeState = new Map();
  const locks = timelineLocksFor(controller, announce);

  const toggleButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-graph-toggle',
    textContent: 'Graph',
    title: 'Switch between key rows and the multi-curve graph',
    attributes: { 'aria-label': 'Graph view', 'aria-pressed': 'false' },
  });

  const channelList = createElement(documentReference, 'div', {
    className: 'crucible-studio-graph-channels',
    attributes: { role: 'group', 'aria-label': 'Graph curves' },
  });

  const svg = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('class', 'crucible-studio-graph-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Multi-curve animation graph');

  const stage = createElement(documentReference, 'div', { className: 'crucible-studio-graph-stage' }, svg);
  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-graph-view', hidden: true, attributes: { role: 'region', 'aria-label': 'Multi-curve graph editor' } },
    channelList,
    stage,
  );

  // Compact handle and value bar shown above the scroller while a graph key is selected.
  const selectionName = createElement(documentReference, 'span', { className: 'crucible-studio-graph-selection-name' });
  const handleTypeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Key handle type' } },
    ...KEY_HANDLE_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: HANDLE_TYPE_LABELS[type] })),
  );
  const timeInput = createElement(documentReference, 'input', { type: 'number', step: '0.05', min: '0', attributes: { 'aria-label': 'Graph key time in seconds' } });
  const valueInput = createElement(documentReference, 'input', { type: 'number', step: '0.05', attributes: { 'aria-label': 'Graph key value' } });
  const inSlopeInput = createElement(documentReference, 'input', { type: 'number', step: '0.1', attributes: { 'aria-label': 'Incoming handle slope' } });
  const outSlopeInput = createElement(documentReference, 'input', { type: 'number', step: '0.1', attributes: { 'aria-label': 'Outgoing handle slope' } });
  const deleteButton = createIconButton('remove', 'Delete graph key', { className: 'crucible-studio-mini-btn' });

  function labelledField(labelText, control) {
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-timeline-group crucible-studio-keyfield' },
      createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: labelText }),
      control,
    );
  }

  const barElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-graph-bar', hidden: true, attributes: { role: 'group', 'aria-label': 'Graph key handles' } },
    selectionName,
    labelledField('Handle', handleTypeSelect),
    labelledField('Time (s)', timeInput),
    labelledField('Value', valueInput),
    labelledField('In', inSlopeInput),
    labelledField('Out', outSlopeInput),
    deleteButton,
  );

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error));
    }
  }

  function visibleEntries(recipe) {
    const scope = getScope?.() ?? 'selected';
    if (scope === 'all') {
      return controller.allPropertyKeys();
    }
    const nodeId = controller.selectedNodeId;
    if (!nodeId) return [];
    return nodeAnimatedEntries(recipe.motion?.tracks ?? [], nodeId);
  }

  function currentCurves(recipe = controller.exportRecipe()) {
    const entries = visibleEntries(recipe);
    const scope = getScope?.() ?? 'selected';
    return collectGraphCurves(entries, recipe.motion?.tracks ?? [], { hiddenCurveIds, scope });
  }

  function commitMotion(nextMotion) {
    controller.assertKeyTracksUnlocked?.(controller.exportRecipe().motion?.tracks, nextMotion?.tracks);
    controller.applyImportOperations(
      [{ type: 'set-motion', motion: isMotionEmpty(nextMotion) ? null : nextMotion }],
      { detail: { kind: 'motion' } },
    );
  }

  function stageHeight() {
    const measured = stage.clientHeight || stage.getBoundingClientRect?.().height || 0;
    return measured > 40 ? Math.round(measured) : GRAPH_HEIGHT;
  }

  function mapValueToY(value, height) {
    const span = Math.max(1e-4, valueBounds.valueMax - valueBounds.valueMin);
    const usable = Math.max(1, height - GRAPH_PAD_TOP - GRAPH_PAD_BOTTOM);
    return height - GRAPH_PAD_BOTTOM - ((value - valueBounds.valueMin) / span) * usable;
  }

  function unmapYToValue(pixelY, height) {
    const span = Math.max(1e-4, valueBounds.valueMax - valueBounds.valueMin);
    const usable = Math.max(1, height - GRAPH_PAD_TOP - GRAPH_PAD_BOTTOM);
    const ratio = (height - GRAPH_PAD_BOTTOM - pixelY) / usable;
    return Math.round((valueBounds.valueMin + ratio * span) * 1000) / 1000;
  }

  function pointerToGraph(event) {
    const width = Math.max(1, getCanvasWidth?.() ?? 640);
    const height = stageHeight();
    const box = svg.getBoundingClientRect?.() ?? { left: 0, top: 0, width, height };
    const scaleX = width / Math.max(1, box.width || width);
    const scaleY = height / Math.max(1, box.height || height);
    const pixelX = (event.clientX - box.left) * scaleX;
    const pixelY = (event.clientY - box.top) * scaleY;
    return {
      time: timeFromOffsetPixels(pixelX, shownDuration, width),
      value: unmapYToValue(pixelY, height),
      pixelX,
      pixelY,
    };
  }

  function findSelectedCurveAndKey(curves) {
    if (!selectedKey) return null;
    const curve = curves.find(candidate => candidate.id === selectedKey.curveId);
    if (!curve) return null;
    const keyframes = curve.track.keyframes.slice().sort((first, second) => first.time - second.time);
    const keyIndex = keyframes.findIndex(candidate => sameTime(candidate.time, selectedKey.time));
    if (keyIndex === -1) return null;
    return { curve, keyframes, keyIndex, keyframe: keyframes[keyIndex] };
  }

  function commitKeyTimeAndValue(curve, originalTime, nextTime, nextScalar) {
    if (locks.isLocked(curve.target)) {
      announce(lockedRowMessage(curve.label, 'edited'));
      return;
    }
    run(() => {
      const recipe = controller.exportRecipe();
      const rawTrack = (recipe.motion?.tracks ?? []).find(candidate => sameTrack(candidate, curve.target));
      const keyframe = rawTrack?.keyframes?.find(candidate => sameTime(candidate.time, originalTime));
      if (!keyframe) return;
      let nextValue;
      if (usesRawComponents(rawTrack)) {
        if (typeof keyframe.value === 'number') {
          nextValue = nextScalar;
        } else {
          const copy = keyframe.value.slice();
          copy[curve.axisIndex] = nextScalar;
          nextValue = copy;
        }
      } else {
        const numbers = keyValueForEditor(rawTrack.property, keyframe.value).slice();
        numbers[curve.axisIndex] = nextScalar;
        nextValue = keyValueFromEditor(rawTrack.property, numbers, typeof keyframe.value === 'number');
      }
      const tracks = editChannelKey(recipe.motion.tracks, curve.target, originalTime, { time: nextTime, value: nextValue });
      const nextDuration = Math.max(recipe.motion.duration ?? shownDuration, nextTime);
      const oldHandleKey = handleStateKey(rawTrack, originalTime);
      const existingHandleType = handleTypeState.get(oldHandleKey);
      if (existingHandleType && !sameTime(originalTime, nextTime)) {
        handleTypeState.delete(oldHandleKey);
        handleTypeState.set(handleStateKey(rawTrack, nextTime), existingHandleType);
      }
      commitMotion({ ...recipe.motion, duration: nextDuration, tracks });
      selectedKey = { curveId: curve.id, target: curve.target, axisIndex: curve.axisIndex, time: nextTime };
      controller.setMotionTime(nextTime);
    });
  }

  function commitHandleType(curve, keyTime, nextType) {
    if (locks.isLocked(curve.target)) {
      announce(lockedRowMessage(curve.label, 'edited'));
      return;
    }
    run(() => {
      const recipe = controller.exportRecipe();
      const { tracks } = applyHandleTypeToTracks(recipe.motion?.tracks ?? [], curve.target, keyTime, nextType, handleTypeState);
      commitMotion({ ...recipe.motion, tracks });
      announce(`Set ${curve.label} handle to ${HANDLE_TYPE_LABELS[nextType]}`);
    });
  }

  function commitHandleSlope(curve, keyTime, side, nextSlope) {
    if (locks.isLocked(curve.target)) {
      announce(lockedRowMessage(curve.label, 'edited'));
      return;
    }
    run(() => {
      const recipe = controller.exportRecipe();
      const { tracks } = applyHandleDragToTracks(recipe.motion?.tracks ?? [], curve.target, keyTime, curve.axisIndex, side, nextSlope, handleTypeState);
      commitMotion({ ...recipe.motion, tracks });
    });
  }

  function deleteSelectedGraphKey() {
    const curves = currentCurves();
    const match = findSelectedCurveAndKey(curves);
    if (!match) return;
    if (locks.isLocked(match.curve.target)) {
      announce(lockedRowMessage(match.curve.label, 'deleted'));
      return;
    }
    run(() => {
      controller.deleteChannelKeyframe(match.curve.target, match.keyframe.time);
      selectedKey = null;
      announce(`Deleted ${match.curve.label} key at ${match.keyframe.time.toFixed(2)} s`);
    });
  }

  function cancelDragOnEscape(event) {
    if (event.key === 'Escape' && dragState) {
      event.preventDefault();
      event.stopPropagation();
      finishDrag(false);
    }
  }

  function beginDrag(state, event) {
    dragState = state;
    svg.setPointerCapture?.(event.pointerId);
    documentReference.addEventListener('keydown', cancelDragOnEscape, true);
  }

  function finishDrag(commit) {
    const finished = dragState;
    if (!finished) return;
    dragState = null;
    documentReference.removeEventListener('keydown', cancelDragOnEscape, true);
    if (commit && finished.moved) {
      if (finished.kind === 'key') {
        commitKeyTimeAndValue(finished.curve, finished.originalTime, finished.previewTime, finished.previewValue);
      } else if (finished.kind === 'handle') {
        commitHandleSlope(finished.curve, finished.keyTime, finished.side, finished.previewSlope);
      }
    }
    renderGraph(currentCurves());
  }

  svg.addEventListener('pointermove', event => {
    if (!dragState) return;
    if (!dragState.moved && Math.hypot(event.clientX - dragState.startClientX, event.clientY - dragState.startClientY) < DRAG_THRESHOLD_PIXELS) {
      return;
    }
    dragState.moved = true;
    const pointer = pointerToGraph(event);
    if (dragState.kind === 'key') {
      const snapped = event.altKey ? pointer.time : snapTimeToFrame(pointer.time, shownDuration, getFps?.() ?? DEFAULT_FPS);
      const clampedTime = Math.min(dragState.maxTime, Math.max(dragState.minTime, snapped));
      dragState.previewTime = Math.round(clampedTime * 1000) / 1000;
      dragState.previewValue = pointer.value;
    } else if (dragState.kind === 'handle') {
      dragState.previewSlope = slopeFromHandleDrag({
        keyTime: dragState.keyTime,
        keyValue: dragState.keyValue,
        pointerTime: pointer.time,
        pointerValue: pointer.value,
        side: dragState.side,
      });
    }
    renderGraph(currentCurves());
  });
  svg.addEventListener('pointerup', () => finishDrag(true));
  svg.addEventListener('pointercancel', () => finishDrag(false));
  svg.addEventListener('lostpointercapture', () => finishDrag(false));

  handleTypeSelect.addEventListener('change', () => {
    const match = findSelectedCurveAndKey(currentCurves());
    if (match) commitHandleType(match.curve, match.keyframe.time, handleTypeSelect.value);
  });
  timeInput.addEventListener('change', () => {
    const match = findSelectedCurveAndKey(currentCurves());
    if (!match) return;
    const value = plottedValuesForKey(match.curve.track, match.keyframe)[match.curve.axisIndex] ?? 0;
    const nextTime = Math.max(0, Number(timeInput.value));
    if (Number.isFinite(nextTime)) commitKeyTimeAndValue(match.curve, match.keyframe.time, nextTime, value);
  });
  valueInput.addEventListener('change', () => {
    const match = findSelectedCurveAndKey(currentCurves());
    if (!match) return;
    const nextValue = Number(valueInput.value);
    if (Number.isFinite(nextValue)) commitKeyTimeAndValue(match.curve, match.keyframe.time, match.keyframe.time, nextValue);
  });
  inSlopeInput.addEventListener('change', () => {
    const match = findSelectedCurveAndKey(currentCurves());
    const slope = Number(inSlopeInput.value);
    if (match && Number.isFinite(slope)) commitHandleSlope(match.curve, match.keyframe.time, 'in', slope);
  });
  outSlopeInput.addEventListener('change', () => {
    const match = findSelectedCurveAndKey(currentCurves());
    const slope = Number(outSlopeInput.value);
    if (match && Number.isFinite(slope)) commitHandleSlope(match.curve, match.keyframe.time, 'out', slope);
  });
  deleteButton.addEventListener('click', deleteSelectedGraphKey);

  toggleButton.addEventListener('click', () => {
    setActive(!active);
  });

  function syncBar(curves) {
    const match = active ? findSelectedCurveAndKey(curves) : null;
    const locked = match ? locks.isLocked(match.curve.target) : false;
    const nextHidden = !match || locked;
    const changed = barElement.hidden !== nextHidden;
    barElement.hidden = nextHidden;
    if (changed) onLayoutChange?.();
    if (nextHidden) return;
    const { curve, keyframes, keyIndex, keyframe } = match;
    const value = plottedValuesForKey(curve.track, keyframe)[curve.axisIndex] ?? 0;
    const tangents = effectiveKeyTangents(curve.track, keyIndex, curve.axisIndex);
    const storedType = handleTypeState.get(handleStateKey(curve.track, keyframe.time))
      ?? (curve.track.interpolation === 'CUBICSPLINE' ? 'free' : 'vector');
    const canHandle = keyframes.length >= 2;
    selectionName.textContent = curve.label;
    handleTypeSelect.value = storedType;
    handleTypeSelect.disabled = !canHandle;
    timeInput.value = String(Math.round(keyframe.time * 1000) / 1000);
    valueInput.value = String(Math.round(value * 1000) / 1000);
    inSlopeInput.value = String(Math.round(tangents.inSlope * 1000) / 1000);
    outSlopeInput.value = String(Math.round(tangents.outSlope * 1000) / 1000);
    inSlopeInput.disabled = !canHandle;
    outSlopeInput.disabled = !canHandle;
  }

  function previewTrackForCurve(curve) {
    if (!dragState || !dragState.moved || dragState.curve.id !== curve.id) {
      return curve.track;
    }
    if (dragState.kind === 'handle') {
      const { track } = applyHandleDragToTracks(
        [curve.track],
        curve.target,
        dragState.keyTime,
        curve.axisIndex,
        dragState.side,
        dragState.previewSlope,
        new Map(handleTypeState),
      );
      return track ?? curve.track;
    }
    if (dragState.kind === 'key') {
      const copy = structuredClone(curve.track);
      const key = copy.keyframes.find(candidate => sameTime(candidate.time, dragState.originalTime));
      if (key) {
        key.time = dragState.previewTime;
        if (usesRawComponents(copy)) {
          if (typeof key.value === 'number') key.value = dragState.previewValue;
          else key.value[curve.axisIndex] = dragState.previewValue;
        } else {
          const numbers = keyValueForEditor(copy.property, key.value).slice();
          numbers[curve.axisIndex] = dragState.previewValue;
          key.value = keyValueFromEditor(copy.property, numbers, typeof key.value === 'number');
        }
      }
      return copy;
    }
    return curve.track;
  }

  function renderChannels(curves) {
    channelList.replaceChildren(...curves.map(curve => {
      const swatch = createElement(documentReference, 'span', {
        className: 'crucible-studio-graph-swatch',
        dataset: { color: curve.colorSlot },
        attributes: { 'aria-hidden': 'true' },
      });
      const text = createElement(documentReference, 'span', {
        className: 'crucible-studio-graph-channel-label',
        textContent: curve.label,
      });
      const isSelectedCurve = selectedKey?.curveId === curve.id;
      const button = createElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-graph-channel',
          title: `${curve.label} (click to toggle, Alt+click to solo)`,
          dataset: {
            curveId: curve.id,
            selected: isSelectedCurve ? 'true' : 'false',
            locked: locks.isLocked(curve.target) ? 'true' : 'false',
          },
          attributes: { 'aria-pressed': curve.visible ? 'true' : 'false' },
        },
        swatch,
        text,
      );
      button.addEventListener('click', event => {
        if (event.altKey) {
          const onlyThis = curves.every(candidate => candidate.id === curve.id ? candidate.visible : !candidate.visible);
          hiddenCurveIds.clear();
          if (!onlyThis) {
            for (const candidate of curves) {
              if (candidate.id !== curve.id) hiddenCurveIds.add(candidate.id);
            }
          }
        } else if (hiddenCurveIds.has(curve.id)) {
          hiddenCurveIds.delete(curve.id);
        } else {
          const visibleCount = curves.filter(candidate => candidate.visible).length;
          if (visibleCount > 1) hiddenCurveIds.add(curve.id);
        }
        autoFitValue = true;
        renderGraph(currentCurves());
      });
      return button;
    }));
  }

  function renderGraph(curves) {
    renderChannels(curves);
    syncBar(curves);

    const width = Math.max(1, getCanvasWidth?.() ?? 640);
    const height = stageHeight();
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    if (autoFitValue && !dragState) {
      valueBounds = computeMultiCurveValueBounds(curves, shownDuration);
      autoFitValue = false;
    }

    const svgChildren = [];
    const gridSteps = 4;
    for (let step = 0; step <= gridSteps; step += 1) {
      const fraction = step / gridSteps;
      const value = valueBounds.valueMax - fraction * (valueBounds.valueMax - valueBounds.valueMin);
      const y = GRAPH_PAD_TOP + fraction * (height - GRAPH_PAD_TOP - GRAPH_PAD_BOTTOM);
      const line = documentReference.createElementNS(SVG_NAMESPACE, 'line');
      line.setAttribute('x1', String(SCRUB_THUMB_WIDTH / 2));
      line.setAttribute('x2', String(width - SCRUB_THUMB_WIDTH / 2));
      line.setAttribute('y1', y.toFixed(1));
      line.setAttribute('y2', y.toFixed(1));
      line.setAttribute('class', 'crucible-studio-graph-gridline');
      svgChildren.push(line);

      const label = documentReference.createElementNS(SVG_NAMESPACE, 'text');
      label.setAttribute('x', String(SCRUB_THUMB_WIDTH / 2 + 4));
      label.setAttribute('y', String(Math.max(10, y - 3)));
      label.setAttribute('class', 'crucible-studio-graph-axis-label');
      label.textContent = formatAxisTick(value);
      svgChildren.push(label);
    }

    if (valueBounds.valueMin < 0 && valueBounds.valueMax > 0) {
      const zeroY = mapValueToY(0, height);
      const zeroLine = documentReference.createElementNS(SVG_NAMESPACE, 'line');
      zeroLine.setAttribute('x1', String(SCRUB_THUMB_WIDTH / 2));
      zeroLine.setAttribute('x2', String(width - SCRUB_THUMB_WIDTH / 2));
      zeroLine.setAttribute('y1', zeroY.toFixed(1));
      zeroLine.setAttribute('y2', zeroY.toFixed(1));
      zeroLine.setAttribute('class', 'crucible-studio-graph-zeroline');
      svgChildren.push(zeroLine);
    }

    const hasSelection = Boolean(selectedKey);
    const keyOverlays = [];
    const handleOverlays = [];

    for (const curve of curves) {
      if (!curve.visible) continue;
      const track = previewTrackForCurve(curve);
      const sampled = sampleMultiCurve(track, curve.axisIndex, 0, shownDuration, SAMPLE_STEPS);
      if (sampled.length > 0) {
        const pathData = sampled
          .map((point, index) => `${index === 0 ? 'M' : 'L'}${keyOffsetPixels(point.time, shownDuration, width).toFixed(1)},${mapValueToY(point.value, height).toFixed(1)}`)
          .join(' ');
        const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
        path.setAttribute('d', pathData);
        path.setAttribute('class', 'crucible-studio-graph-curve');
        path.setAttribute('data-curve-id', curve.id);
        path.setAttribute('data-color', curve.colorSlot);
        path.setAttribute('data-selected', selectedKey?.curveId === curve.id ? 'true' : 'false');
        path.setAttribute('data-dimmed', hasSelection && selectedKey?.curveId !== curve.id ? 'true' : 'false');
        path.setAttribute('data-muted', curve.muted ? 'true' : 'false');
        svgChildren.push(path);
      }

      const keyframes = track.keyframes.slice().sort((first, second) => first.time - second.time);
      keyframes.forEach((keyframe, keyIndex) => {
        const value = plottedValuesForKey(track, keyframe)[curve.axisIndex] ?? 0;
        const keyX = keyOffsetPixels(keyframe.time, shownDuration, width);
        const keyY = mapValueToY(value, height);
        const isSelected = Boolean(selectedKey && selectedKey.curveId === curve.id && sameTime(selectedKey.time, dragState?.kind === 'key' && dragState.moved ? dragState.originalTime : keyframe.time));

        if (isSelected && keyframes.length >= 2) {
          const tangents = effectiveKeyTangents(track, keyIndex, curve.axisIndex);
          for (const side of ['in', 'out']) {
            if (side === 'in' && keyIndex === 0) continue;
            if (side === 'out' && keyIndex === keyframes.length - 1) continue;
            const slope = side === 'in' ? tangents.inSlope : tangents.outSlope;
            const handleSpan = computeHandleSpan(keyframes, keyIndex, shownDuration, side);
            const handlePoint = tangentHandlePosition({ keyTime: keyframe.time, keyValue: value, slope, side, handleSpan });
            const handleX = keyOffsetPixels(Math.min(shownDuration, Math.max(0, handlePoint.time)), shownDuration, width);
            const handleY = Math.min(height - 4, Math.max(4, mapValueToY(handlePoint.value, height)));

            const arm = documentReference.createElementNS(SVG_NAMESPACE, 'line');
            arm.setAttribute('x1', keyX.toFixed(1));
            arm.setAttribute('y1', keyY.toFixed(1));
            arm.setAttribute('x2', handleX.toFixed(1));
            arm.setAttribute('y2', handleY.toFixed(1));
            arm.setAttribute('class', 'crucible-studio-graph-handle-line');
            arm.setAttribute('data-side', side);

            const knob = documentReference.createElementNS(SVG_NAMESPACE, 'circle');
            knob.setAttribute('cx', handleX.toFixed(1));
            knob.setAttribute('cy', handleY.toFixed(1));
            knob.setAttribute('r', '4');
            knob.setAttribute('class', 'crucible-studio-graph-handle');
            knob.setAttribute('data-role', 'handle');
            knob.setAttribute('data-side', side);
            knob.setAttribute('data-curve-id', curve.id);
            knob.setAttribute('data-time', String(keyframe.time));
            knob.setAttribute('data-dragging', dragState?.kind === 'handle' && dragState.side === side ? 'true' : 'false');
            knob.setAttribute('aria-label', `${curve.label} ${side} handle at ${keyframe.time.toFixed(2)} s`);
            knob.addEventListener('pointerdown', event => {
              if ((event.button ?? 0) !== 0) return;
              event.stopPropagation();
              event.preventDefault?.();
              if (locks.isLocked(curve.target)) {
                announce(lockedRowMessage(curve.label, 'edited'));
                return;
              }
              beginDrag({
                kind: 'handle',
                curve,
                keyTime: keyframe.time,
                keyValue: value,
                side,
                startClientX: event.clientX,
                startClientY: event.clientY,
                moved: false,
                previewSlope: slope,
              }, event);
            });
            handleOverlays.push(arm, knob);
          }
        }

        const dot = documentReference.createElementNS(SVG_NAMESPACE, 'circle');
        dot.setAttribute('cx', keyX.toFixed(1));
        dot.setAttribute('cy', keyY.toFixed(1));
        dot.setAttribute('r', isSelected ? '5' : '4');
        dot.setAttribute('tabindex', '0');
        dot.setAttribute('class', 'crucible-studio-graph-key');
        dot.setAttribute('data-role', 'key');
        dot.setAttribute('data-curve-id', curve.id);
        dot.setAttribute('data-color', curve.colorSlot);
        dot.setAttribute('data-time', String(keyframe.time));
        dot.setAttribute('data-selected', isSelected ? 'true' : 'false');
        dot.setAttribute('aria-label', `${curve.label} key at ${keyframe.time.toFixed(2)} s`);
        dot.addEventListener('pointerdown', event => {
          if ((event.button ?? 0) !== 0) return;
          event.stopPropagation();
          event.preventDefault?.();
          selectedKey = { curveId: curve.id, target: curve.target, axisIndex: curve.axisIndex, time: keyframe.time };
          run(() => controller.setMotionTime(keyframe.time));
          if (locks.isLocked(curve.target)) {
            announce(lockedRowMessage(curve.label, 'moved'));
            renderGraph(currentCurves());
            return;
          }
          const minTime = keyIndex > 0 ? keyframes[keyIndex - 1].time + MIN_KEY_GAP : 0;
          const maxTime = keyIndex + 1 < keyframes.length ? keyframes[keyIndex + 1].time - MIN_KEY_GAP : shownDuration;
          beginDrag({
            kind: 'key',
            curve,
            originalTime: keyframe.time,
            minTime,
            maxTime,
            startClientX: event.clientX,
            startClientY: event.clientY,
            moved: false,
            previewTime: keyframe.time,
            previewValue: value,
          }, event);
          renderGraph(currentCurves());
        });
        dot.addEventListener('keydown', event => {
          if (isDeleteKey?.(event)) {
            event.preventDefault();
            event.stopPropagation();
            selectedKey = { curveId: curve.id, target: curve.target, axisIndex: curve.axisIndex, time: keyframe.time };
            deleteSelectedGraphKey();
          }
        });
        keyOverlays.push(dot);
      });
    }

    svg.replaceChildren(...svgChildren, ...handleOverlays, ...keyOverlays);
  }

  function setActive(nextActive) {
    const flag = Boolean(nextActive);
    if (active === flag) return active;
    active = flag;
    toggleButton.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) {
      autoFitValue = true;
    } else {
      dragState = null;
      barElement.hidden = true;
      element.hidden = true;
    }
    onModeChange?.(active);
    sync(shownDuration);
    return active;
  }

  function fitVertical() {
    autoFitValue = true;
    if (active) renderGraph(currentCurves());
  }

  function sync(duration) {
    shownDuration = duration;
    if (!active) {
      element.hidden = true;
      barElement.hidden = true;
      return { hasCurves: false };
    }
    const curves = currentCurves();
    const hasCurves = curves.length > 0;
    element.hidden = !hasCurves;
    if (!hasCurves) {
      selectedKey = null;
      barElement.hidden = true;
      channelList.replaceChildren();
      svg.replaceChildren();
      return { hasCurves: false };
    }
    if (selectedKey && !findSelectedCurveAndKey(curves)) {
      selectedKey = null;
    }
    if (!dragState) {
      renderGraph(curves);
    }
    return { hasCurves: true };
  }

  return {
    element,
    barElement,
    toggleButton,
    setActive,
    isActive: () => active,
    fitVertical,
    sync,
  };
}
