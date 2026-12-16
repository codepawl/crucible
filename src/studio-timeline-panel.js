// The Animate timeline's keys, transport controls (Duration, FPS, Loop, Interpolation, All animated scope, Channel key),
// collapsible Motion & Constraints drawer (NLA Clip Layers, 23 Node Constraints, 6 F-Curve Modifiers), dope-sheet rows,
// and inspector property key buttons. studio.js builds it once and syncs it with the playhead.
import { CONSTRAINT_TYPE_NAMES } from './motion-constraint-types.js';
import { DEFAULT_SCENE_OUTPUT } from './scene-output.js';
import { createKeyMarkers } from './studio-timeline-keys.js';
import {
  BLEND_NEIGHBOUR_PERCENT_RANGE,
  BREAKDOWN_PERCENT_RANGE,
  DEFAULT_BLEND_NEIGHBOUR_PERCENT,
  DEFAULT_BREAKDOWN_PERCENT,
  DEFAULT_PUSH_RELAX_PERCENT,
  PUSH_RELAX_PERCENT_RANGE,
} from './studio-in-between-key.js';
import { createTimelineRows } from './studio-timeline-rows.js';
import { createPropertyKeyButtons } from './studio-property-key-buttons.js';
import {
  createDefaultFCurveModifier,
  F_CURVE_MODIFIER_TYPES,
  TRACK_INTERPOLATIONS,
} from './studio-property-keys.js';

export const TIMELINE_CONSTRAINT_TYPES = CONSTRAINT_TYPE_NAMES;
export const TIMELINE_MODIFIER_TYPES = F_CURVE_MODIFIER_TYPES;
export const TIMELINE_INTERPOLATIONS = TRACK_INTERPOLATIONS;

const LAYER_BLEND_MODES = Object.freeze(['replace', 'add']);
const SELF_CONTAINED_CONSTRAINTS = new Set([
  'limit_location', 'limit_rotation', 'limit_scale', 'maintain_volume', 'follow_path', 'clamp_to',
]);

const QUICK_CHANNEL_OPTIONS = Object.freeze([
  { id: 'node:visible', label: 'Node visibility', kind: 'node', property: 'visible' },
  { id: 'camera:fov', label: 'Camera FOV', kind: 'camera', property: 'fov' },
  { id: 'camera:eye', label: 'Camera eye', kind: 'camera', property: 'eye' },
  { id: 'material:color', label: 'Material color', kind: 'material', property: 'color' },
  { id: 'material:roughness', label: 'Material roughness', kind: 'material', property: 'roughness' },
  { id: 'light:intensity', label: 'Light intensity', kind: 'light', property: 'intensity' },
  { id: 'morph:weight', label: 'Morph weight', kind: 'morph', property: 'weight' },
]);

function formatConstraintTitle(type) {
  return type.replaceAll('_', ' ');
}

/** Builds a schema-valid default node constraint entry for any of the 23 engine constraint types. */
export function buildDefaultConstraint(type, nodeId, targetNodeId, influence = 1) {
  if (!CONSTRAINT_TYPE_NAMES.includes(type)) {
    throw new RangeError(`Constraint type must be one of ${CONSTRAINT_TYPE_NAMES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  if (typeof nodeId !== 'string' || !nodeId.trim()) {
    throw new TypeError('Select a node before adding a constraint.');
  }
  const clampedInfluence = Math.min(1, Math.max(0, Number.isFinite(influence) ? influence : 1));
  if (SELF_CONTAINED_CONSTRAINTS.has(type)) {
    if (type === 'limit_location') {
      return { type, node: nodeId, x: [-5, 5], y: [-5, 5], z: [-5, 5], influence: clampedInfluence };
    }
    if (type === 'limit_rotation') {
      return { type, node: nodeId, x: [-90, 90], y: [-90, 90], z: [-90, 90], influence: clampedInfluence };
    }
    if (type === 'limit_scale') {
      return { type, node: nodeId, x: [0.1, 10], y: [0.1, 10], z: [0.1, 10], influence: clampedInfluence };
    }
    if (type === 'maintain_volume') {
      return { type, node: nodeId, freeAxis: 'y', volume: 1, influence: clampedInfluence };
    }
    return { type, node: nodeId, points: [[0, 0, 0], [2, 0, 0]], influence: clampedInfluence };
  }
  if (typeof targetNodeId !== 'string' || !targetNodeId.trim() || targetNodeId === nodeId) {
    throw new RangeError(`Constraint "${type}" needs a target node other than "${nodeId}".`);
  }
  if (type === 'armature') {
    return { type, node: nodeId, targets: [{ target: targetNodeId, weight: 1 }], influence: clampedInfluence };
  }
  if (type === 'limit_distance') {
    return { type, node: nodeId, target: targetNodeId, distance: 1, mode: 'inside', influence: clampedInfluence };
  }
  if (type === 'transformation') {
    return {
      type,
      node: nodeId,
      target: targetNodeId,
      source: 'translation',
      destination: 'translation',
      fromMin: [0, 0, 0],
      fromMax: [1, 1, 1],
      toMin: [0, 0, 0],
      toMax: [1, 1, 1],
      influence: clampedInfluence,
    };
  }
  if (type === 'action') {
    return {
      type,
      node: nodeId,
      target: targetNodeId,
      source: 'translation',
      axis: 'x',
      min: 0,
      max: 1,
      destination: 'translation',
      keys: [
        { at: 0, value: [0, 0, 0] },
        { at: 1, value: [0, 1, 0] },
      ],
      influence: clampedInfluence,
    };
  }
  if (type === 'geometry_attribute') {
    return { type, node: nodeId, target: targetNodeId, domain: 'point', index: 0, apply: ['position'], influence: clampedInfluence };
  }
  return { type, node: nodeId, target: targetNodeId, influence: clampedInfluence };
}

/** Builds a schema-valid NLA clip layer entry for `motion.layers`. */
export function buildNlaClipLayer({ clip = 0, weight = 1, blend = 'replace', start = 0, scale = 1, repeat = 1 } = {}) {
  if (!Number.isInteger(clip) || clip < 0) {
    throw new RangeError(`Clip index must be a whole number of 0 or more, got ${JSON.stringify(clip)}.`);
  }
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
    throw new RangeError(`Layer weight must be from 0 to 1, got ${JSON.stringify(weight)}.`);
  }
  if (!LAYER_BLEND_MODES.includes(blend)) {
    throw new RangeError(`Layer blend must be one of ${LAYER_BLEND_MODES.join(', ')}, got ${JSON.stringify(blend)}.`);
  }
  if (!Number.isFinite(start) || start < 0) {
    throw new RangeError(`Strip start must be 0 or more, got ${JSON.stringify(start)}.`);
  }
  if (!Number.isFinite(scale) || scale < 0.05 || scale > 20) {
    throw new RangeError(`Strip scale must be between 0.05 and 20, got ${JSON.stringify(scale)}.`);
  }
  if (!Number.isFinite(repeat) || repeat < 0.05 || repeat > 100) {
    throw new RangeError(`Strip repeat must be between 0.05 and 100, got ${JSON.stringify(repeat)}.`);
  }
  return {
    clip,
    weight,
    strip: { start, scale, repeat, blend },
  };
}

function resolveQuickChannelTarget(optionId, controller, recipe) {
  const option = QUICK_CHANNEL_OPTIONS.find(entry => entry.id === optionId);
  if (!option) {
    return null;
  }
  if (option.kind === 'camera') {
    return { kind: 'camera', property: option.property };
  }
  if (option.kind === 'node') {
    return controller.selectedNodeId ? { kind: 'node', id: controller.selectedNodeId, property: option.property } : null;
  }
  if (option.kind === 'material') {
    const node = recipe.nodes?.find(candidate => candidate.id === controller.selectedNodeId);
    const materialId = node?.material ?? recipe.materials?.[0]?.id ?? null;
    return materialId ? { kind: 'material', id: materialId, property: option.property } : null;
  }
  if (option.kind === 'light') {
    const selectedKey = controller.selectedObjectKey;
    if (typeof selectedKey === 'string' && /^(point|spot|area):\d+$/.test(selectedKey)) {
      return { kind: 'light', id: selectedKey, property: option.property };
    }
    if ((recipe.environment?.pointLights?.length ?? 0) > 0) {
      return { kind: 'light', id: 'point:0', property: option.property };
    }
    if ((recipe.environment?.spotLights?.length ?? 0) > 0) {
      return { kind: 'light', id: 'spot:0', property: option.property };
    }
    if ((recipe.environment?.areaLights?.length ?? 0) > 0) {
      return { kind: 'light', id: 'area:0', property: option.property };
    }
    return null;
  }
  for (const geometry of recipe.geometries ?? []) {
    if (geometry.shapeKeys?.length) {
      return { kind: 'morph', id: geometry.shapeKeys[0].name, property: option.property };
    }
  }
  return null;
}

export function createTimelinePanel({
  documentReference,
  createElement,
  createIcon,
  createIconButton,
  controller,
  announce,
  isDeleteKey,
  keysElement,
  trackElement,
  fallbackFocus,
  propertyRows = {},
  channelRows = [],
}) {
  let pendingDuration = 4;
  let pendingLoop = true;
  let drawerOpen = false;
  let lastDuration = 4;

  const keyMarkers = createKeyMarkers({ documentReference, controller, keysElement, trackElement, announce, isDeleteKey, fallbackFocus });
  const rows = createTimelineRows({
    documentReference,
    createElement,
    createIcon,
    createIconButton,
    controller,
    announce,
    isDeleteKey,
    onSelectionChange: () => syncControlsAndDrawer(lastDuration),
  });
  const buttons = createPropertyKeyButtons({ controller, rows: propertyRows, channelRows, createIconButton, announce });

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error);
    }
  }

  function applyMotionSection(nextMotion) {
    const empty = !(
      nextMotion.tracks?.length ||
      nextMotion.layers?.length ||
      nextMotion.constraints?.length ||
      nextMotion.ik?.length ||
      nextMotion.drivers?.length ||
      nextMotion.springs ||
      nextMotion.face ||
      nextMotion.drive
    );
    controller.assertKeyTracksUnlocked?.(controller.exportRecipe().motion?.tracks, nextMotion.tracks);
    controller.applyImportOperations([{ type: 'set-motion', motion: empty ? null : nextMotion }], { detail: { kind: 'motion' } });
  }

  function activeTrackTarget(recipe) {
    const selectedTrack = rows.getSelectedTrack();
    if (selectedTrack) {
      return selectedTrack;
    }
    const tracks = recipe.motion?.tracks ?? [];
    const selectedNodeTrack = controller.selectedNodeId
      ? tracks.find(track => track.kind === 'node' && track.id === controller.selectedNodeId)
      : null;
    const candidate = selectedNodeTrack ?? tracks[0] ?? null;
    return candidate ? { kind: candidate.kind, id: candidate.id ?? null, property: candidate.property } : null;
  }

  // Compact top controls strip: Duration, FPS, Loop, Interpolation, Dope Sheet Scope, Quick Channel Key, Motion & Constraints toggle.
  const durationInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '0.1',
    max: '3600',
    step: '0.5',
    value: String(pendingDuration),
    attributes: { 'aria-label': 'Duration in seconds' },
  });
  const fpsInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '1',
    max: '120',
    step: '1',
    value: String(DEFAULT_SCENE_OUTPUT.fps),
    attributes: { 'aria-label': 'Frames per second' },
  });
  const loopButton = createIconButton('loop', 'Loop playback', { attributes: { 'aria-pressed': 'true' } });
  const interpolationSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Track interpolation' } },
    ...TRACK_INTERPOLATIONS.map(mode => createElement(documentReference, 'option', { value: mode, textContent: mode })),
  );
  const scopeButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-toggle',
    textContent: 'All animated',
    attributes: { 'aria-label': 'Show all animated tracks', 'aria-pressed': 'false' },
  });
  const channelSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Channel to key' } },
    ...QUICK_CHANNEL_OPTIONS.map(option => createElement(documentReference, 'option', { value: option.id, textContent: option.label })),
  );
  const keyChannelButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-toggle',
    textContent: 'Key channel',
    attributes: { 'aria-label': 'Key selected channel' },
  });
  const inBetweenPercentInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '0',
    max: '100',
    step: '1',
    value: '50',
    attributes: { 'aria-label': 'In-between key percent from the previous key to the next' },
  });
  const inBetweenKeyButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-toggle',
    textContent: 'Add in-between',
    attributes: { 'aria-label': 'Add an in-between key at the playhead' },
  });

  function formatSliderPercent(percent, signed) {
    return `${signed && percent > 0 ? `+${percent}` : percent}%`;
  }

  function createInBetweenSlider({ label, range, defaultValue, sliderLabel, applyLabel, signed = false, onApply }) {
    const output = createElement(documentReference, 'output', {
      textContent: formatSliderPercent(defaultValue, signed),
    });
    const slider = createElement(documentReference, 'input', {
      type: 'range',
      min: String(range[0]),
      max: String(range[1]),
      step: '5',
      value: String(defaultValue),
      attributes: { 'aria-label': sliderLabel },
    });
    const syncReadout = () => {
      const percent = Number(slider.value);
      output.textContent = formatSliderPercent(Number.isFinite(percent) ? percent : defaultValue, signed);
    };
    slider.addEventListener('input', syncReadout);
    slider.addEventListener('change', syncReadout);
    const applyButton = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-timeline-toggle',
      textContent: 'Apply',
      attributes: { 'aria-label': applyLabel },
    });
    applyButton.addEventListener('click', () => {
      const percent = Number(slider.value);
      if (!Number.isFinite(percent)) {
        announce(`Choose a percent from ${range[0]} to ${range[1]}.`);
        return;
      }
      onApply(percent);
    });
    const group = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-timeline-slider-group' },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-timeline-slider-head' },
        createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: label }),
        output,
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-timeline-slider-row' }, slider, applyButton),
    );
    return { group, slider, output, applyButton };
  }

  function resolveTimelineKeyTarget(selectedKeys = []) {
    const selectedTrack = rows.getSelectedTrack?.();
    if (selectedKeys.length > 0) {
      const targetId = selectedTrack ? selectedTrack.id : (controller.selectedNodeId ?? selectedKeys[0].id);
      const targetKind = selectedTrack ? (selectedTrack.kind ?? 'node') : (selectedKeys[0].kind ?? 'node');
      const scoped = selectedKeys.filter(key => (
        (key.id ?? null) === (targetId ?? null)
        && (key.kind ?? 'node') === targetKind
        && (!selectedTrack || key.property === selectedTrack.property)
      ));
      const keysToUse = scoped.length > 0
        ? scoped
        : selectedKeys.filter(key => (key.id ?? null) === (targetId ?? null) && (key.kind ?? 'node') === targetKind);
      const uniqueProperties = [...new Set(keysToUse.map(key => key.property))];
      return {
        targetId,
        options: {
          kind: targetKind,
          ...(uniqueProperties.length === 1 ? { property: uniqueProperties[0] } : {}),
          times: keysToUse.map(key => key.time),
        },
      };
    }
    if (selectedTrack) {
      return {
        targetId: selectedTrack.id,
        options: { kind: selectedTrack.kind ?? 'node', property: selectedTrack.property },
      };
    }
    if (controller.selectedNodeId) {
      return { targetId: controller.selectedNodeId, options: { kind: 'node' } };
    }
    return null;
  }

  const breakdownSlider = createInBetweenSlider({
    label: 'Breakdown',
    range: BREAKDOWN_PERCENT_RANGE,
    defaultValue: DEFAULT_BREAKDOWN_PERCENT,
    sliderLabel: 'Breakdown percent',
    applyLabel: 'Apply breakdown key',
    onApply: percent => {
      const selectedTrack = rows.getSelectedTrack?.();
      const hasTarget = Boolean(selectedTrack || controller.selectedNodeId);
      if (!hasTarget) {
        announce('Select a part or track to place a breakdown key.');
        return;
      }
      const targetId = selectedTrack ? selectedTrack.id : controller.selectedNodeId;
      const targetKind = selectedTrack ? (selectedTrack.kind ?? 'node') : 'node';
      run(() => {
        const factor = percent / 100;
        const options = selectedTrack ? { kind: targetKind, property: selectedTrack.property } : { kind: 'node' };
        try {
          controller.breakdownNodeKeys(targetId, controller.motionTime, factor, options);
        } catch (error) {
          if (selectedTrack && targetKind === 'node' && controller.selectedNodeId === selectedTrack.id && /for breakdown/i.test(error.message)) {
            controller.breakdownNodeKeys(controller.selectedNodeId, controller.motionTime, factor, { kind: 'node' });
          } else {
            throw error;
          }
        }
        announce(`Applied breakdown at ${controller.motionTime.toFixed(2)} s (${percent}%)`);
      });
    },
  });

  const pushRelaxSlider = createInBetweenSlider({
    label: 'Push / Relax',
    range: PUSH_RELAX_PERCENT_RANGE,
    defaultValue: DEFAULT_PUSH_RELAX_PERCENT,
    sliderLabel: 'Push or relax percent',
    applyLabel: 'Apply push or relax to keys',
    signed: true,
    onApply: percent => {
      const target = resolveTimelineKeyTarget(rows.getSelectedKeys?.() ?? []);
      if (!target) {
        announce('Select a part or track to push or relax keys.');
        return;
      }
      run(() => {
        controller.pushRelaxNodeKeys(target.targetId, percent / 100, target.options);
        announce(`Applied ${percent < 0 ? 'relax' : 'push'} (${formatSliderPercent(percent, true)})`);
      });
    },
  });

  const blendNeighbourSlider = createInBetweenSlider({
    label: 'Blend neighbour',
    range: BLEND_NEIGHBOUR_PERCENT_RANGE,
    defaultValue: DEFAULT_BLEND_NEIGHBOUR_PERCENT,
    sliderLabel: 'Blend to neighbour percent',
    applyLabel: 'Apply blend to neighbour key',
    signed: true,
    onApply: percent => {
      const target = resolveTimelineKeyTarget(rows.getSelectedKeys?.() ?? []);
      if (!target) {
        announce('Select a part or track to blend keys toward neighbour.');
        return;
      }
      run(() => {
        controller.blendNodeKeysToNeighbour(target.targetId, percent / 100, target.options);
        announce(`Applied blend to neighbour (${formatSliderPercent(percent, true)})`);
      });
    },
  });

  const inBetweenSlidersPanel = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-timeline-inbetween-panel', attributes: { 'aria-label': 'In-between key sliders' } },
    breakdownSlider.group,
    pushRelaxSlider.group,
    blendNeighbourSlider.group,
  );
  const inBetweenSlidersToggle = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-toggle crucible-studio-timeline-sliders-toggle',
    textContent: 'Sliders',
    attributes: { 'aria-label': 'Toggle in-between key sliders', 'aria-expanded': 'false' },
  });
  inBetweenSlidersToggle.addEventListener('click', () => {
    const nextOpen = inBetweenSlidersPanel.dataset.open !== 'true';
    inBetweenSlidersPanel.dataset.open = nextOpen ? 'true' : 'false';
    inBetweenSlidersToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  });
  inBetweenSlidersPanel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && inBetweenSlidersPanel.dataset.open === 'true') {
      event.stopPropagation();
      inBetweenSlidersPanel.dataset.open = 'false';
      inBetweenSlidersToggle.setAttribute('aria-expanded', 'false');
      inBetweenSlidersToggle.focus?.();
    }
  });
  const inBetweenSlidersWrap = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-timeline-inbetween-wrap' },
    inBetweenSlidersToggle,
    inBetweenSlidersPanel,
  );
  const drawerToggleButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-timeline-toggle crucible-studio-timeline-drawer-toggle',
    textContent: 'Motion & Constraints',
    attributes: { 'aria-expanded': 'false' },
  });

  const controlsElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-timeline-controls', attributes: { role: 'group', 'aria-label': 'Timeline settings' } },
    createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
      createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'Duration' }),
      durationInput,
    ),
    createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
      createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'FPS' }),
      fpsInput,
    ),
    createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
      createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'Interp' }),
      interpolationSelect,
    ),
    scopeButton,
    createElement(documentReference, 'div', { className: 'crucible-studio-timeline-group' }, channelSelect, keyChannelButton),
    createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
      createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'In-between %' }),
      inBetweenPercentInput,
    ),
    inBetweenKeyButton,
    drawerToggleButton,
    inBetweenSlidersWrap,
  );

  // Collapsible Motion & Constraints drawer: NLA Clip Layers, 23 Node Constraints, 6 F-Curve Modifiers.
  const nlaListElement = createElement(documentReference, 'div', { className: 'crucible-studio-motion-list' });
  const nlaClipInput = createElement(documentReference, 'input', { type: 'number', min: '0', step: '1', value: '0', attributes: { 'aria-label': 'NLA clip index' } });
  const nlaWeightInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '1', step: '0.1', value: '1', attributes: { 'aria-label': 'NLA layer weight' } });
  const nlaBlendSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'NLA layer blend mode' } },
    ...LAYER_BLEND_MODES.map(mode => createElement(documentReference, 'option', { value: mode, textContent: mode })),
  );
  const nlaAddButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add layer' });
  const nlaSection = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-motion-section', attributes: { 'aria-label': 'NLA Clip Layers' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-motion-section-head', textContent: 'NLA Clip Layers' }),
    nlaListElement,
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-motion-add' },
      createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
        createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'Start' }),
        nlaClipInput,
      ),
      createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
        createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'Weight' }),
        nlaWeightInput,
      ),
      createElement(documentReference, 'label', { className: 'crucible-studio-timeline-group' },
        createElement(documentReference, 'span', { className: 'crucible-studio-timeline-label', textContent: 'Blend' }),
        nlaBlendSelect,
      ),
      nlaAddButton,
    ),
  );

  const constraintListElement = createElement(documentReference, 'div', { className: 'crucible-studio-motion-list' });
  const constraintTypeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Constraint type' } },
    ...CONSTRAINT_TYPE_NAMES.map(type => createElement(documentReference, 'option', { value: type, textContent: formatConstraintTitle(type) })),
  );
  const constraintTargetSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'Constraint target node' } });
  const constraintInfluenceInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '1', step: '0.1', value: '1', attributes: { 'aria-label': 'Constraint influence' } });
  const constraintAddButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add constraint' });
  const constraintSection = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-motion-section', attributes: { 'aria-label': 'Node Constraints' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-motion-section-head', textContent: 'Node Constraints' }),
    constraintListElement,
    createElement(documentReference, 'div', { className: 'crucible-studio-motion-add' }, constraintTypeSelect, constraintTargetSelect, constraintInfluenceInput, constraintAddButton),
  );

  const modifierListElement = createElement(documentReference, 'div', { className: 'crucible-studio-motion-list' });
  const modifierTypeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'F-curve modifier type' } },
    ...F_CURVE_MODIFIER_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
  );
  const modifierAddButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add modifier' });
  const modifierSection = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-motion-section', attributes: { 'aria-label': 'F-Curve Modifiers' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-motion-section-head', textContent: 'F-Curve Modifiers' }),
    modifierListElement,
    createElement(documentReference, 'div', { className: 'crucible-studio-motion-add' }, modifierTypeSelect, modifierAddButton),
  );

  const drawerElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-motion-drawer', hidden: true, attributes: { role: 'region', 'aria-label': 'Motion and Constraints' } },
    nlaSection,
    constraintSection,
    modifierSection,
  );

  durationInput.addEventListener('change', () => {
    const value = Number(durationInput.value);
    const recipe = controller.exportRecipe();
    if (!recipe.motion) {
      if (Number.isFinite(value) && value > 0 && value <= 3600) {
        pendingDuration = value;
      }
      syncControlsAndDrawer(pendingDuration);
      return;
    }
    run(() => {
      controller.updateMotionSettings({ duration: value });
      announce(`Timeline duration set to ${value} s`);
    });
  });

  fpsInput.addEventListener('change', () => {
    const fps = Math.round(Number(fpsInput.value));
    run(() => {
      controller.updateSceneOutput({ fps });
      announce(`Timeline frame rate set to ${fps} FPS`);
    });
  });

  loopButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    if (!recipe.motion) {
      pendingLoop = !pendingLoop;
      syncControlsAndDrawer(lastDuration);
      return;
    }
    const nextLoop = !(recipe.motion.loop ?? true);
    run(() => {
      controller.updateMotionSettings({ loop: nextLoop });
      announce(`Playback loop ${nextLoop ? 'on' : 'off'}`);
    });
  });

  interpolationSelect.addEventListener('change', () => {
    const recipe = controller.exportRecipe();
    const target = activeTrackTarget(recipe);
    if (!target) {
      return;
    }
    run(() => {
      controller.setTrackInterpolationMode(target, interpolationSelect.value);
      announce(`Set ${target.property} interpolation to ${interpolationSelect.value}`);
    });
  });

  scopeButton.addEventListener('click', () => {
    const nextScope = rows.getScope() === 'all' ? 'selected' : 'all';
    rows.setScope(nextScope);
    syncControlsAndDrawer(lastDuration);
  });

  keyChannelButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const target = resolveQuickChannelTarget(channelSelect.value, controller, recipe);
    if (!target) {
      announce('No matching target is available in the scene for that channel.');
      return;
    }
    run(() => {
      const added = controller.toggleChannelKeyframe(target);
      announce(`${added ? 'Keyed' : 'Removed key for'} ${target.kind}.${target.property} at ${controller.motionTime.toFixed(2)} s`);
    });
  });

  inBetweenKeyButton.addEventListener('click', () => {
    const nodeId = controller.selectedNodeId;
    if (!nodeId) {
      announce('Select a part to add an in-between key.');
      return;
    }
    run(() => {
      const percentText = inBetweenPercentInput.value.trim();
      const percent = Number(percentText);
      if (percentText === '' || !Number.isFinite(percent)) {
        throw new RangeError('Type a percent from 0 to 100 for the in-between key.');
      }
      controller.insertNodeInBetweenKey(nodeId, controller.motionTime, percent / 100);
      announce(`Added an in-between key at ${controller.motionTime.toFixed(2)} s, ${percent} % of the way`);
    });
  });

  drawerToggleButton.addEventListener('click', () => {
    setDrawerOpen(!drawerOpen);
  });

  nlaAddButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const layer = buildNlaClipLayer({
        clip: Math.round(Number(nlaClipInput.value)),
        weight: Number(nlaWeightInput.value),
        blend: nlaBlendSelect.value,
      });
      const existing = recipe.motion?.layers ?? [];
      const nextMotion = {
        duration: recipe.motion?.duration ?? pendingDuration,
        loop: recipe.motion?.loop ?? pendingLoop,
        tracks: recipe.motion?.tracks ?? [],
        ...recipe.motion,
        layers: [...existing, layer],
      };
      applyMotionSection(nextMotion);
      announce(`Added NLA clip layer ${layer.clip}`);
    });
  });

  constraintAddButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const constraint = buildDefaultConstraint(
        constraintTypeSelect.value,
        controller.selectedNodeId,
        constraintTargetSelect.value,
        Number(constraintInfluenceInput.value),
      );
      const existing = recipe.motion?.constraints ?? [];
      const nextMotion = {
        duration: recipe.motion?.duration ?? pendingDuration,
        loop: recipe.motion?.loop ?? pendingLoop,
        tracks: recipe.motion?.tracks ?? [],
        ...recipe.motion,
        constraints: [...existing, constraint],
      };
      applyMotionSection(nextMotion);
      announce(`Added ${formatConstraintTitle(constraint.type)} constraint`);
    });
  });

  modifierAddButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const target = activeTrackTarget(recipe);
    if (!target) {
      announce('Add a keyframe track before adding an F-curve modifier.');
      return;
    }
    run(() => {
      controller.addTrackFModifier(target, createDefaultFCurveModifier(modifierTypeSelect.value));
      announce(`Added ${modifierTypeSelect.value} modifier to ${target.property}`);
    });
  });

  function renderNlaLayers(recipe) {
    const layers = recipe.motion?.layers ?? [];
    if (layers.length === 0) {
      nlaListElement.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-motion-empty',
        textContent: 'No NLA clip layers yet.',
      }));
      return;
    }
    nlaListElement.replaceChildren(...layers.map((layer, index) => {
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        attributes: { 'aria-label': `Remove NLA layer ${index + 1}` },
      });
      removeButton.addEventListener('click', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextLayers = (current.motion?.layers ?? []).filter((_, candidateIndex) => candidateIndex !== index);
          const nextMotion = { ...current.motion };
          if (nextLayers.length === 0) {
            delete nextMotion.layers;
          } else {
            nextMotion.layers = nextLayers;
          }
          applyMotionSection(nextMotion);
        });
      });
      const blendText = layer.strip?.blend ?? 'replace';
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-motion-item' },
        createElement(documentReference, 'span', { textContent: `Clip ${layer.clip} (weight ${layer.weight ?? 1}, ${blendText})` }),
        removeButton,
      );
    }));
  }

  function renderConstraints(recipe) {
    const otherNodes = (recipe.nodes ?? []).filter(node => node.id !== controller.selectedNodeId);
    const previousTarget = constraintTargetSelect.value;
    constraintTargetSelect.replaceChildren(...otherNodes.map(node => createElement(documentReference, 'option', { value: node.id, textContent: node.id })));
    if (otherNodes.some(node => node.id === previousTarget)) {
      constraintTargetSelect.value = previousTarget;
    } else if (otherNodes.length > 0) {
      constraintTargetSelect.value = otherNodes[0].id;
    }
    const constraints = recipe.motion?.constraints ?? [];
    if (constraints.length === 0) {
      constraintListElement.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-motion-empty',
        textContent: 'No node constraints yet.',
      }));
      return;
    }
    constraintListElement.replaceChildren(...constraints.map((constraint, index) => {
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        attributes: { 'aria-label': `Remove constraint ${index + 1}` },
      });
      removeButton.addEventListener('click', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextConstraints = (current.motion?.constraints ?? []).filter((_, candidateIndex) => candidateIndex !== index);
          const nextMotion = { ...current.motion };
          if (nextConstraints.length === 0) {
            delete nextMotion.constraints;
          } else {
            nextMotion.constraints = nextConstraints;
          }
          applyMotionSection(nextMotion);
        });
      });
      const targetText = constraint.target ? ` -> ${constraint.target}` : '';
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-motion-item' },
        createElement(documentReference, 'span', { textContent: `${constraint.node}: ${formatConstraintTitle(constraint.type)}${targetText}` }),
        removeButton,
      );
    }));
  }

  function renderModifiers(recipe) {
    const target = activeTrackTarget(recipe);
    const track = target
      ? (recipe.motion?.tracks ?? []).find(candidate => candidate.kind === target.kind && (candidate.id ?? null) === target.id && candidate.property === target.property)
      : null;
    const modifiers = track?.modifiers ?? [];
    if (modifiers.length === 0) {
      modifierListElement.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-motion-empty',
        textContent: target ? `No F-curve modifiers on ${target.property}.` : 'Select or key a track to add F-curve modifiers.',
      }));
      return;
    }
    modifierListElement.replaceChildren(...modifiers.map((modifier, index) => {
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        attributes: { 'aria-label': `Remove ${modifier.type} modifier` },
      });
      removeButton.addEventListener('click', () => {
        run(() => {
          controller.removeTrackFModifier(target, index);
        });
      });
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-motion-item' },
        createElement(documentReference, 'span', { textContent: `${target.property}: ${modifier.type}` }),
        removeButton,
      );
    }));
  }

  function syncControlsAndDrawer(duration) {
    const recipe = controller.exportRecipe();
    const effectiveDuration = recipe.motion?.duration ?? pendingDuration ?? duration;
    const effectiveLoop = recipe.motion ? (recipe.motion.loop ?? true) : pendingLoop;
    durationInput.value = String(effectiveDuration);
    fpsInput.value = String(recipe.output?.fps ?? DEFAULT_SCENE_OUTPUT.fps);
    loopButton.setAttribute('aria-pressed', effectiveLoop ? 'true' : 'false');
    scopeButton.setAttribute('aria-pressed', rows.getScope() === 'all' ? 'true' : 'false');
    scopeButton.textContent = rows.getScope() === 'all' ? 'All animated' : 'Selected';
    const target = activeTrackTarget(recipe);
    const activeTrack = target
      ? (recipe.motion?.tracks ?? []).find(candidate => candidate.kind === target.kind && (candidate.id ?? null) === target.id && candidate.property === target.property)
      : null;
    interpolationSelect.value = activeTrack?.interpolation ?? 'LINEAR';
    interpolationSelect.disabled = !activeTrack;
    drawerToggleButton.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
    drawerElement.hidden = !drawerOpen;
    if (drawerOpen) {
      renderNlaLayers(recipe);
      renderConstraints(recipe);
      renderModifiers(recipe);
    }
  }

  function setDrawerOpen(open) {
    drawerOpen = Boolean(open);
    syncControlsAndDrawer(lastDuration);
    return drawerOpen;
  }

  return {
    controlsElement,
    loopButton,
    fpsInput,
    drawerToggleButton,
    drawerElement,
    rowsElement: rows.rowsElement,
    editorElement: rows.editorElement,
    setScope: scope => {
      const next = rows.setScope(scope);
      syncControlsAndDrawer(lastDuration);
      return next;
    },
    getScope: rows.getScope,
    setDrawerOpen,
    isDrawerOpen: () => drawerOpen,
    sync(duration) {
      lastDuration = duration;
      keyMarkers.sync(duration);
      rows.sync(duration);
      buttons.sync();
      syncControlsAndDrawer(duration);
    },
  };
}
