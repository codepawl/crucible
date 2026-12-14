import { compileClipStrip, stripLength } from './clip-strip.js';
import { easedProgress } from './easing.js';
import { CONSTRAINT_TYPE_NAMES } from './motion-constraint-types.js';
import { IK_SOLVER_TYPE_NAMES } from './motion-ik-solver-types.js';
import { selectedAgentItems } from './studio-agent-context.js';
import { eulerDegreesToQuaternion, quaternionToEulerDegrees } from './studio-controller.js';
import {
  allAnimatedEntries,
  createDefaultFCurveModifier,
  editChannelKey,
  F_CURVE_MODIFIER_TYPES,
  setTrackInterpolation,
  TRACK_INTERPOLATIONS,
  upsertChannelKeyframeTrack,
} from './studio-property-keys.js';
import { registerStudioStyle } from './studio-registry.js';
import { buildDefaultConstraint, buildNlaClipLayer } from './studio-timeline-panel.js';
import { keyValueForEditor, keyValueFromEditor } from './studio-timeline-rows.js';
import { mirrorBoneName } from './mirror-names.js';

const STYLE_MARKER = 'crucible-studio-anim-pro-styles';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const GRAPH_WIDTH = 640;
const GRAPH_HEIGHT = 128;
const GRAPH_PADDING_X = 16;
const GRAPH_PADDING_Y = 14;
const AXIS_LABELS = Object.freeze(['X', 'Y', 'Z']);
const NLA_BLEND_MODES = Object.freeze(['Replace', 'Add', 'Multiply']);
const INTERPOLATION_PRESETS = Object.freeze([
  Object.freeze({ id: 'constant', label: 'Constant', interpolation: 'STEP', easing: null }),
  Object.freeze({ id: 'linear', label: 'Linear', interpolation: 'LINEAR', easing: 'linear' }),
  Object.freeze({ id: 'bezier', label: 'Bezier', interpolation: 'CUBICSPLINE', easing: null }),
  Object.freeze({ id: 'ease', label: 'Ease', interpolation: 'SMOOTH', easing: 'easeInOutCubic' }),
  Object.freeze({ id: 'bounce', label: 'Bounce', interpolation: 'LINEAR', easing: 'easeOutBounce' }),
  Object.freeze({ id: 'elastic', label: 'Elastic', interpolation: 'LINEAR', easing: 'easeOutElastic' }),
]);
const POSE_CONSTRAINT_CHOICES = Object.freeze([
  Object.freeze({ id: 'copy_location', label: 'Copy Location' }),
  Object.freeze({ id: 'copy_rotation', label: 'Copy Rotation' }),
  Object.freeze({ id: 'copy_scale', label: 'Copy Scale' }),
  Object.freeze({ id: 'track_to', label: 'Track To' }),
  Object.freeze({ id: 'damped_track', label: 'Damped Track' }),
  Object.freeze({ id: 'limit_distance', label: 'Limit Distance' }),
  Object.freeze({ id: 'ik', label: 'IK' }),
  Object.freeze({ id: 'child_of', label: 'Child Of' }),
  Object.freeze({ id: 'follow_path', label: 'Follow Path' }),
]);
const AI_MOTION_PRESETS = Object.freeze([
  Object.freeze({ id: 'walk-cycle', label: 'Generate walk cycle', prompt: 'Generate a balanced walk cycle on the active rig or selected character.' }),
  Object.freeze({ id: 'overshoot', label: 'Polish overshoot & easing', prompt: 'Polish keyframe easing and add subtle overshoot on the active animation curves.' }),
  Object.freeze({ id: 'secondary-spring', label: 'Add secondary spring motion', prompt: 'Add secondary spring motion and overlapping follow-through to trailing joints.' }),
  Object.freeze({ id: 'auto-rig-mirror', label: 'Auto-rig & mirror pose', prompt: 'Set up clean rig symmetry and mirror the current pose across the X axis.' }),
]);

export const STUDIO_ANIMATION_PRO_CSS = `
/* ${STYLE_MARKER} */
.crucible-studio .crucible-studio-anim-pro-body { min-inline-size: 0; padding: var(--studio-space-8); }
.crucible-studio-anim-pro { display: grid; min-inline-size: 0; gap: var(--studio-space-8); align-content: start; }
.crucible-studio-anim-pro [hidden] { display: none; }
.crucible-studio-anim-pro :is(button, select, input):focus-visible { outline-offset: -2px; }
.crucible-studio-anim-subtabs { display: flex; flex-wrap: wrap; align-items: center; gap: var(--studio-space-8); padding: 0; border-block-end: 1px solid var(--studio-border); background: transparent; border-radius: 0; }
.crucible-studio .crucible-studio-anim-subtabs > button { flex: 0 0 auto; min-inline-size: 0; min-block-size: 28px; padding: var(--studio-space-4) var(--studio-space-8); border: 0; font-size: 12px; font-weight: 600; color: var(--studio-muted); background: transparent; border-radius: 6px; white-space: nowrap; }
.crucible-studio .crucible-studio-anim-subtabs > button[aria-selected="true"] { background: transparent; color: var(--studio-text); border-radius: 6px 6px 0 0; box-shadow: inset 0 -2px 0 var(--studio-accent); }
@media (hover: hover) {
  .crucible-studio .crucible-studio-anim-subtabs > button:not([aria-selected="true"]):hover { background: transparent; color: var(--studio-text); }
}
.crucible-studio-anim-card { display: grid; gap: var(--studio-space-8); padding: 0; background: transparent; align-content: start; }
.crucible-studio-anim-pane { display: grid; gap: var(--studio-space-4); padding: var(--studio-space-4) var(--studio-space-8); border: 1px solid var(--studio-border); border-radius: var(--studio-radius-control); background: var(--studio-surface); align-content: start; min-inline-size: 0; }
.crucible-studio .crucible-studio-anim-card :is(button, select, input):not(.crucible-studio-anim-bone-btn) { min-inline-size: 0; min-block-size: 24px; padding: 0 var(--studio-space-8); }
.crucible-studio-anim-card .crucible-studio-panel-empty { margin: 0; padding: var(--studio-space-4) var(--studio-space-8); font-size: 11px; }
.crucible-studio-anim-graph-layout { display: grid; grid-template-columns: minmax(0, 1.75fr) minmax(240px, 1fr); gap: var(--studio-space-8); align-items: start; }
.crucible-studio-anim-graph-main { display: grid; gap: var(--studio-space-4); min-inline-size: 0; align-content: start; }
.crucible-studio-anim-split { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--studio-space-8); align-items: start; }
.crucible-studio-anim-fields-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: var(--studio-space-4); min-inline-size: 0; }
.crucible-studio-anim-pose-layout { display: grid; grid-template-columns: minmax(160px, 0.85fr) minmax(280px, 1.3fr) minmax(220px, 1fr); gap: var(--studio-space-8); align-items: start; }
.crucible-studio-anim-pose-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--studio-space-4); min-inline-size: 0; }
.crucible-studio .crucible-studio-anim-pose-actions > button { min-inline-size: 0; min-block-size: 24px; padding: 0 var(--studio-space-8); font-size: 11px; white-space: nowrap; }
.crucible-studio-anim-transform-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--studio-space-4); align-items: start; }
.crucible-studio-anim-transform-col { display: grid; gap: var(--studio-space-4); min-inline-size: 0; align-content: start; }
@media (max-width: 820px) {
  .crucible-studio-anim-pose-layout { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .crucible-studio-anim-graph-layout { grid-template-columns: 1fr; }
}
.crucible-studio-anim-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--studio-space-4); min-inline-size: 0; }
.crucible-studio-anim-row > select, .crucible-studio-anim-row > input { min-inline-size: 0; flex: 1 1 110px; min-block-size: 28px; padding: var(--studio-space-4) var(--studio-space-8); border: 1px solid var(--studio-border); border-radius: var(--studio-radius-control); background: var(--studio-panel); color: var(--studio-text); font-size: 11.5px; }
.crucible-studio-anim-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--studio-space-4); }
.crucible-studio-anim-graph-wrap { position: relative; border: 1px solid var(--studio-border); border-radius: var(--studio-radius-control); background: var(--studio-bg); overflow: hidden; }
.crucible-studio-anim-graph { display: block; inline-size: 100%; block-size: auto; max-block-size: 122px; aspect-ratio: 5 / 1; touch-action: none; }
.crucible-studio-anim-gridline { stroke: var(--studio-border); stroke-width: 1; }
.crucible-studio-anim-playhead { stroke: var(--studio-accent); stroke-width: 1.5; stroke-dasharray: 4 3; }
.crucible-studio-anim-curve-x { stroke: var(--studio-warning); fill: none; stroke-width: 2; }
.crucible-studio-anim-curve-y { stroke: var(--studio-ok); fill: none; stroke-width: 2; }
.crucible-studio-anim-curve-z { stroke: var(--studio-accent); fill: none; stroke-width: 2; }
.crucible-studio-anim-tangent-line { stroke: var(--studio-muted); stroke-width: 1; stroke-dasharray: 2 2; }
.crucible-studio-anim-tangent-handle { fill: var(--studio-panel); stroke: var(--studio-text); stroke-width: 1.5; cursor: grab; }
.crucible-studio-anim-key-dot { fill: var(--studio-accent); stroke: var(--studio-text); stroke-width: 1.5; cursor: grab; }
.crucible-studio-anim-key-dot[data-selected="true"] { fill: var(--studio-text); stroke: var(--studio-accent); }
.crucible-studio-anim-axis-btn[aria-pressed="true"] { border-color: var(--studio-accent); background: color-mix(in srgb, var(--studio-accent) 16%, transparent); }
.crucible-studio-anim-list { display: grid; gap: var(--studio-space-4); align-content: start; min-inline-size: 0; }
.crucible-studio-anim-item { display: grid; gap: var(--studio-space-4); padding: var(--studio-space-8); border-radius: var(--studio-radius-control); background: var(--studio-panel); border: 1px solid var(--studio-border); }
.crucible-studio-anim-item-head { display: flex; align-items: center; justify-content: space-between; gap: var(--studio-space-4); font-size: 11.5px; font-weight: 600; }
.crucible-studio-anim-field { display: grid; grid-template-columns: 70px minmax(0, 1fr); align-items: center; gap: var(--studio-space-4); font-size: 11.5px; color: var(--studio-muted); min-inline-size: 0; }
.crucible-studio-anim-transform-col .crucible-studio-anim-field { grid-template-columns: 52px minmax(0, 1fr); white-space: nowrap; }
.crucible-studio-anim-field input, .crucible-studio-anim-field select { inline-size: 100%; min-inline-size: 0; min-block-size: 24px; padding: var(--studio-space-4) var(--studio-space-8); border: 1px solid var(--studio-border); border-radius: var(--studio-radius-control); background: var(--studio-panel); color: var(--studio-text); font-size: 11.5px; }
.crucible-studio-anim-ai { display: flex; flex-wrap: wrap; align-items: center; gap: var(--studio-space-8); padding: var(--studio-space-8); border-radius: var(--studio-radius-control); background: var(--studio-surface); border: 1px solid var(--studio-border); }
.crucible-studio-anim-ai-prompt { display: flex; align-items: center; gap: var(--studio-space-4); flex: 1 1 240px; min-inline-size: 0; }
.crucible-studio-anim-ai-prompt > input { flex: 1 1 auto; min-inline-size: 0; min-block-size: 28px; padding: var(--studio-space-4) var(--studio-space-8); border: 1px solid var(--studio-border); border-radius: var(--studio-radius-control); background: var(--studio-panel); color: var(--studio-text); font-size: 11.5px; }
.crucible-studio-anim-ai-presets { display: flex; flex-wrap: wrap; align-items: center; gap: var(--studio-space-4); flex: 1 1 auto; }
.crucible-studio .crucible-studio-anim-ai-presets > button { min-inline-size: 0; min-block-size: 28px; padding: var(--studio-space-4) var(--studio-space-8); font-size: 11px; white-space: nowrap; background: var(--studio-panel); border-color: var(--studio-border); }
.crucible-studio-anim-bone-tree { display: grid; gap: 2px; max-block-size: 120px; overflow-y: auto; }
.crucible-studio .crucible-studio-anim-bone-btn { justify-content: flex-start; min-block-size: 26px; padding: var(--studio-space-4) var(--studio-space-8); font-size: 11.5px; border-radius: var(--studio-radius-control); }
.crucible-studio .crucible-studio-anim-bone-btn[aria-selected="true"] { background: color-mix(in srgb, var(--studio-accent) 18%, var(--studio-panel)); border-color: var(--studio-accent); }
`;

registerStudioStyle(STUDIO_ANIMATION_PRO_CSS);

function ensurePanelStyles(documentReference) {
  const styleElement = documentReference?.getElementById?.('crucible-studio-styles');
  if (styleElement && typeof styleElement.textContent === 'string' && !styleElement.textContent.includes(STYLE_MARKER)) {
    styleElement.textContent += `\n${STUDIO_ANIMATION_PRO_CSS}`;
  }
}

function askMotionAgent({ controller, prompt, announce, label, extraItems = [] }) {
  const items = [...selectedAgentItems(controller), ...extraItems].slice(0, 50);
  const askHost = globalThis.crucibleShell?.agentContext?.ask;
  if (typeof askHost === 'function') {
    askHost({ prompt, items });
    announce(`${label} sent to agent`);
    return true;
  }
  announce(`${label}: ${prompt}`);
  return false;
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

function commitMotion(controller, nextMotion) {
  controller.assertKeyTracksUnlocked?.(controller.exportRecipe().motion?.tracks, nextMotion?.tracks);
  controller.applyImportOperations(
    [{ type: 'set-motion', motion: isMotionEmpty(nextMotion) ? null : nextMotion }],
    { detail: { kind: 'motion' } },
  );
}

function trackKey(track) {
  return `${track.kind}:${track.id ?? ''}:${track.property}`;
}

function sameTrackTarget(first, second) {
  return Boolean(first && second && first.kind === second.kind && (first.id ?? null) === (second.id ?? null) && first.property === second.property);
}

function vectorForAxisValues(property, value, axisIndex, nextScalar) {
  const numbers = keyValueForEditor(property, value).slice();
  numbers[axisIndex] = nextScalar;
  const scalar = typeof value === 'number';
  return keyValueFromEditor(property, numbers, scalar);
}

/** Samples one F-curve axis across `[timeMin, timeMax]` for SVG display and scrubbing. */
export function sampleFCurveAxis(track, axisIndex, timeMin, timeMax, sampleCount = 48) {
  const keyframes = (track?.keyframes ?? []).slice().sort((first, second) => first.time - second.time);
  if (keyframes.length === 0) return [];
  const interpolation = track.interpolation ?? 'LINEAR';
  const span = Math.max(1e-4, timeMax - timeMin);
  const points = [];
  for (let step = 0; step <= sampleCount; step++) {
    const time = timeMin + (span * step) / sampleCount;
    let value = evaluateTrackAxisAt(keyframes, track.property, interpolation, track.modifiers ?? [], axisIndex, time);
    points.push({ time, value });
  }
  return points;
}

function evaluateTrackAxisAt(keyframes, property, interpolation, modifiers, axisIndex, time) {
  let effectiveTime = time;
  const firstTime = keyframes[0].time;
  const lastTime = keyframes[keyframes.length - 1].time;
  const span = Math.max(1e-4, lastTime - firstTime);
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

  let baseValue;
  if (effectiveTime <= firstTime) {
    baseValue = keyValueForEditor(property, keyframes[0].value)[axisIndex] ?? 0;
  } else if (effectiveTime >= lastTime) {
    baseValue = keyValueForEditor(property, keyframes[keyframes.length - 1].value)[axisIndex] ?? 0;
  } else {
    let lower = 0;
    while (lower + 1 < keyframes.length && keyframes[lower + 1].time <= effectiveTime) lower += 1;
    const start = keyframes[lower];
    const end = keyframes[lower + 1];
    const startNums = keyValueForEditor(property, start.value);
    const endNums = keyValueForEditor(property, end.value);
    const startVal = startNums[axisIndex] ?? 0;
    const endVal = endNums[axisIndex] ?? 0;
    const interval = Math.max(1e-4, end.time - start.time);
    let progress = (effectiveTime - start.time) / interval;
    if (interpolation === 'STEP') {
      baseValue = startVal;
    } else if (interpolation === 'CUBICSPLINE') {
      const squared = progress * progress;
      const cubed = squared * progress;
      const outTan = Array.isArray(start.outTangent) ? (start.outTangent[axisIndex] ?? 0) : (start.outTangent ?? 0);
      const inTan = Array.isArray(end.inTangent) ? (end.inTangent[axisIndex] ?? 0) : (end.inTangent ?? 0);
      baseValue = (2 * cubed - 3 * squared + 1) * startVal
        + (cubed - 2 * squared + progress) * interval * outTan
        + (-2 * cubed + 3 * squared) * endVal
        + (cubed - squared) * interval * inTan;
    } else {
      if (start.easing) progress = easedProgress(start, progress);
      else if (interpolation === 'SMOOTH') progress = progress * progress * (3 - 2 * progress);
      baseValue = startVal + (endVal - startVal) * progress;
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

/** Computes fitted `[timeMin, timeMax, valueMin, valueMax]` bounds for a track's Graph Editor view. */
export function computeGraphBounds(track, enabledAxes, duration = 4) {
  const keyframes = track?.keyframes ?? [];
  if (keyframes.length === 0) {
    return { timeMin: 0, timeMax: Math.max(1, duration), valueMin: -1, valueMax: 1 };
  }
  let timeMin = Infinity;
  let timeMax = -Infinity;
  let valueMin = Infinity;
  let valueMax = -Infinity;
  for (const keyframe of keyframes) {
    timeMin = Math.min(timeMin, keyframe.time);
    timeMax = Math.max(timeMax, keyframe.time);
    const numbers = keyValueForEditor(track.property, keyframe.value);
    for (let axis = 0; axis < numbers.length; axis++) {
      if (!enabledAxes[axis]) continue;
      valueMin = Math.min(valueMin, numbers[axis]);
      valueMax = Math.max(valueMax, numbers[axis]);
    }
  }
  if (!Number.isFinite(valueMin)) {
    valueMin = -1;
    valueMax = 1;
  }
  const timeSpan = Math.max(0.5, timeMax - timeMin);
  const valueSpan = Math.max(0.5, valueMax - valueMin);
  return {
    timeMin: Math.max(0, timeMin - timeSpan * 0.08),
    timeMax: timeMax + timeSpan * 0.08,
    valueMin: valueMin - valueSpan * 0.15,
    valueMax: valueMax + valueSpan * 0.15,
  };
}

/** Mirrors a quaternion and translation across the X axis. */
export function mirrorTransformX({ translation = [0, 0, 0], rotation = [0, 0, 0, 1] }) {
  return {
    translation: [-translation[0], translation[1], translation[2]],
    rotation: [rotation[0], -rotation[1], -rotation[2], rotation[3]],
  };
}

export { mirrorBoneName };

/** Builds a clean default humanoid armature when no rig exists yet in the recipe. */
export function buildDefaultHumanoidArmature(existingArmatures = []) {
  const index = existingArmatures.length + 1;
  const id = index === 1 ? 'rig' : `rig-${index}`;
  return {
    id,
    prefix: index === 1 ? '' : `rig${index}-`,
    bones: [
      { name: 'hips', parent: null, head: [0, 0.9, 0], tail: [0, 1.05, 0] },
      { name: 'spine', parent: 'hips', head: [0, 1.05, 0], tail: [0, 1.4, 0] },
      { name: 'head', parent: 'spine', head: [0, 1.4, 0], tail: [0, 1.65, 0] },
      { name: 'leftArm', parent: 'spine', head: [-0.2, 1.35, 0], tail: [-0.6, 1.35, 0] },
      { name: 'rightArm', parent: 'spine', head: [0.2, 1.35, 0], tail: [0.6, 1.35, 0] },
      { name: 'leftLeg', parent: 'hips', head: [-0.12, 0.9, 0], tail: [-0.12, 0.1, 0] },
      { name: 'rightLeg', parent: 'hips', head: [0.12, 0.9, 0], tail: [0.12, 0.1, 0] },
    ],
  };
}

/** Creates the Animation Pro inspector panel (`Graph Editor`, `Dope Sheet & NLA`, `Pose & Constraints`, AI Motion Assist). */
export function createAnimationProPanel({ documentReference, controller, announce, builders }) {
  ensurePanelStyles(documentReference);
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-anim-pro' });

  let activeSubTab = 'graph';
  let selectedTrackTarget = null;
  let selectedKeyframeTime = null;
  let enabledAxes = [true, true, true];
  let graphBounds = { timeMin: 0, timeMax: 4, valueMin: -2, valueMax: 2 };
  let autoFitGraph = true;
  let dragHandleState = null;

  // NLA UI metadata (multiplicative blend mode + Mute/Solo flags while keeping recipe.motion.layers schema-valid)
  const nlaMetaByIndex = new Map();
  let localNlaStrips = [];
  let soloedStripIndex = null;

  // Pose Mode state
  let selectedBoneNodeId = null;
  let copiedPose = null;

  function labeledField(labelText, control) {
    return createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: labelText }), control);
  }

  function buildInfluenceCard({ title, ariaPrefix, value, onChange, onRemove }) {
    const influenceInput = createElement(documentReference, 'input', {
      type: 'range',
      min: '0',
      max: '1',
      step: '0.05',
      value: String(value),
      attributes: { 'aria-label': `${ariaPrefix} influence` },
    });
    influenceInput.addEventListener('change', () => onChange(Number(influenceInput.value)));
    const removeButton = createElement(documentReference, 'button', {
      type: 'button',
      textContent: 'Remove',
      attributes: { 'aria-label': `Remove ${ariaPrefix}` },
    });
    removeButton.addEventListener('click', onRemove);
    return createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-anim-item' },
      createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: title }), removeButton),
      labeledField('Influence', influenceInput),
    );
  }

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error instanceof Error ? error.message : String(error));
    }
  }

  // AI Motion & Pose Assist Bar
  const aiPromptInput = createElement(documentReference, 'input', {
    type: 'text',
    placeholder: 'Ask AI to generate or polish motion...',
    attributes: { 'aria-label': 'AI Motion Assist prompt' },
  });
  const aiAskButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Ask AI',
    attributes: { 'aria-label': 'Send motion prompt to AI' },
  });
  if (createIcon) aiAskButton.prepend(createIcon(documentReference, 'agent'));
  aiAskButton.addEventListener('click', () => {
    const prompt = aiPromptInput.value.trim() || 'Improve animation curves, NLA layering, and pose silhouette.';
    askMotionAgent({ controller, prompt, announce, label: 'AI Motion Assist' });
  });

  const aiPresetButtons = AI_MOTION_PRESETS.map(preset => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: preset.label,
      attributes: { 'aria-label': preset.label },
    });
    button.addEventListener('click', () => {
      askMotionAgent({ controller, prompt: preset.prompt, announce, label: preset.label });
    });
    return button;
  });

  const aiBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-ai', attributes: { role: 'region', 'aria-label': 'AI Motion Assist' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'AI Motion Assist' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-ai-prompt' }, aiPromptInput, aiAskButton),
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-ai-presets' }, ...aiPresetButtons),
  );

  // Sub-tab switcher
  const subTabsConfig = [
    { id: 'graph', label: 'Graph Editor' },
    { id: 'nla', label: 'Dope Sheet & NLA' },
    { id: 'pose', label: 'Pose & Constraints' },
  ];
  const subTabButtons = new Map();
  const subTabPanels = new Map();
  const subTabsBar = createElement(documentReference, 'div', {
    className: 'crucible-studio-anim-subtabs',
    attributes: { role: 'tablist', 'aria-label': 'Animation Pro views' },
  });
  for (const config of subTabsConfig) {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: config.label,
      dataset: { animSubtab: config.id },
      attributes: { role: 'tab', 'aria-selected': config.id === activeSubTab ? 'true' : 'false' },
    });
    button.addEventListener('click', () => {
      activeSubTab = config.id;
      sync();
    });
    subTabButtons.set(config.id, button);
    subTabsBar.append(button);
  }

  // =========================================================================
  // SUB-TAB 1: GRAPH EDITOR (SVG F-Curve Canvas, Handles, Presets, Modifiers)
  // =========================================================================
  const trackSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'F-Curve track' } });
  const keySelectedButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Key Selected', attributes: { 'aria-label': 'Key Selected' } });
  const frameFitButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Frame Fit', attributes: { 'aria-label': 'Frame Fit' } });
  if (createIcon) {
    keySelectedButton.prepend(createIcon(documentReference, 'keyframe'));
    frameFitButton.prepend(createIcon(documentReference, 'frame'));
  }

  const axisButtons = AXIS_LABELS.map((axisName, axisIndex) => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-anim-axis-btn',
      textContent: axisName,
      attributes: { 'aria-label': `Toggle ${axisName} curve`, 'aria-pressed': 'true' },
    });
    button.addEventListener('click', () => {
      enabledAxes[axisIndex] = !enabledAxes[axisIndex];
      if (enabledAxes.every(flag => !flag)) enabledAxes[axisIndex] = true;
      autoFitGraph = true;
      syncGraph();
    });
    return button;
  });

  const graphSvg = documentReference.createElementNS(SVG_NAMESPACE, 'svg');
  graphSvg.setAttribute('class', 'crucible-studio-anim-graph');
  graphSvg.setAttribute('viewBox', `0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`);
  graphSvg.setAttribute('role', 'img');
  graphSvg.setAttribute('aria-label', 'F-Curve Graph Canvas');

  const graphWrap = createElement(documentReference, 'div', { className: 'crucible-studio-anim-graph-wrap' }, graphSvg);
  const presetBar = createElement(documentReference, 'div', { className: 'crucible-studio-anim-grid' });
  for (const preset of INTERPOLATION_PRESETS) {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: preset.label,
      dataset: { interpPreset: preset.id },
      attributes: { 'aria-label': `Preset ${preset.label}` },
    });
    button.addEventListener('click', () => applyInterpolationPreset(preset));
    presetBar.append(button);
  }

  const modifierTypeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Graph F-Curve modifier type' } },
    ...['cycles', 'noise', ...F_CURVE_MODIFIER_TYPES.filter(type => type !== 'cycles' && type !== 'noise')].map(type => (
      createElement(documentReference, 'option', { value: type, textContent: type })
    )),
  );
  const addModifierButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Modifier' });
  const modifierList = createElement(documentReference, 'div', { className: 'crucible-studio-anim-list' });

  const graphMain = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-graph-main' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-row' }, trackSelect, keySelectedButton, ...axisButtons, frameFitButton),
    graphWrap,
  );
  const graphInspector = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'Interpolation & Easing' })),
    presetBar,
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'Cycle & Noise Modifiers' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-row' }, modifierTypeSelect, addModifierButton),
    modifierList,
  );
  const graphSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-graph-layout' }, graphMain, graphInspector),
  );
  subTabPanels.set('graph', graphSection);

  function resolvedTrackEntries(recipe) {
    return allAnimatedEntries(recipe.motion?.tracks ?? []);
  }

  function currentTrackEntry(recipe) {
    const entries = resolvedTrackEntries(recipe);
    if (entries.length === 0) return null;
    if (selectedTrackTarget) {
      const match = entries.find(entry => sameTrackTarget(entry, selectedTrackTarget));
      if (match) return match;
    }
    if (controller.selectedNodeId) {
      const nodeMatch = entries.find(entry => entry.kind === 'node' && entry.id === controller.selectedNodeId);
      if (nodeMatch) return nodeMatch;
    }
    return entries[0];
  }

  function applyInterpolationPreset(preset) {
    run(() => {
      const recipe = controller.exportRecipe();
      const entry = currentTrackEntry(recipe);
      if (!entry) {
        announce('Add or select a keyframed track first.');
        return;
      }
      const target = { kind: entry.kind, id: entry.id, property: entry.property };
      let tracks = setTrackInterpolation(recipe.motion?.tracks ?? [], target, preset.interpolation);
      if (preset.easing) {
        const keyTime = selectedKeyframeTime ?? entry.keys[0]?.time;
        if (keyTime !== undefined) {
          tracks = editChannelKey(tracks, target, keyTime, { easing: preset.easing });
        }
      }
      const nextMotion = { duration: 4, loop: true, ...recipe.motion, tracks };
      commitMotion(controller, nextMotion);
      syncGraph();
      announce(`Applied ${preset.label} curve preset`);
    });
  }

  keySelectedButton.addEventListener('click', () => {
    run(() => {
      controller.insertNodeKeyframe();
      autoFitGraph = true;
      syncGraph();
      announce('Inserted keyframe for selected node');
    });
  });

  frameFitButton.addEventListener('click', () => {
    autoFitGraph = true;
    syncGraph();
  });

  trackSelect.addEventListener('change', () => {
    const recipe = controller.exportRecipe();
    const match = resolvedTrackEntries(recipe).find(entry => trackKey(entry) === trackSelect.value);
    if (match) {
      selectedTrackTarget = { kind: match.kind, id: match.id, property: match.property };
      selectedKeyframeTime = match.keys[0]?.time ?? null;
      autoFitGraph = true;
      syncGraph();
    }
  });

  addModifierButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const entry = currentTrackEntry(recipe);
      if (!entry) {
        announce('Select a keyframed track before adding a modifier.');
        return;
      }
      const target = { kind: entry.kind, id: entry.id, property: entry.property };
      controller.addTrackFModifier(target, createDefaultFCurveModifier(modifierTypeSelect.value));
      syncGraph();
      announce(`Added ${modifierTypeSelect.value} modifier`);
    });
  });

  function mapTimeToX(time) {
    const span = Math.max(1e-4, graphBounds.timeMax - graphBounds.timeMin);
    return GRAPH_PADDING_X + ((time - graphBounds.timeMin) / span) * (GRAPH_WIDTH - GRAPH_PADDING_X * 2);
  }

  function mapValueToY(value) {
    const span = Math.max(1e-4, graphBounds.valueMax - graphBounds.valueMin);
    return GRAPH_HEIGHT - GRAPH_PADDING_Y - ((value - graphBounds.valueMin) / span) * (GRAPH_HEIGHT - GRAPH_PADDING_Y * 2);
  }

  function unmapXToTime(pixelX) {
    const span = Math.max(1e-4, graphBounds.timeMax - graphBounds.timeMin);
    const ratio = (pixelX - GRAPH_PADDING_X) / (GRAPH_WIDTH - GRAPH_PADDING_X * 2);
    return Math.max(0, Math.round((graphBounds.timeMin + ratio * span) * 100) / 100);
  }

  function unmapYToValue(pixelY) {
    const span = Math.max(1e-4, graphBounds.valueMax - graphBounds.valueMin);
    const ratio = (GRAPH_HEIGHT - GRAPH_PADDING_Y - pixelY) / (GRAPH_HEIGHT - GRAPH_PADDING_Y * 2);
    return Math.round((graphBounds.valueMin + ratio * span) * 1000) / 1000;
  }

  function svgPointerCoords(event) {
    const box = graphSvg.getBoundingClientRect?.() ?? { left: 0, top: 0, width: GRAPH_WIDTH, height: GRAPH_HEIGHT };
    const width = Math.max(1, box.width || GRAPH_WIDTH);
    const height = Math.max(1, box.height || GRAPH_HEIGHT);
    return {
      x: ((event.clientX - box.left) / width) * GRAPH_WIDTH,
      y: ((event.clientY - box.top) / height) * GRAPH_HEIGHT,
    };
  }

  function commitGraphKeyDrag(target, originalTime, axisIndex, nextTime, nextScalar) {
    run(() => {
      const recipe = controller.exportRecipe();
      const rawTrack = (recipe.motion?.tracks ?? []).find(candidate => sameTrackTarget(candidate, target));
      const keyframe = rawTrack?.keyframes?.find(candidate => Math.abs(candidate.time - originalTime) < 0.005);
      if (!keyframe) return;
      const nextValue = vectorForAxisValues(target.property, keyframe.value, axisIndex, nextScalar);
      const tracks = editChannelKey(recipe.motion.tracks, target, originalTime, { time: nextTime, value: nextValue });
      const duration = Math.max(recipe.motion.duration ?? 4, nextTime);
      commitMotion(controller, { ...recipe.motion, duration, tracks });
      selectedKeyframeTime = nextTime;
    });
  }

  function commitTangentDrag(target, keyTime, axisIndex, handleSide, tangentSlope) {
    run(() => {
      const recipe = controller.exportRecipe();
      const tracks = (recipe.motion?.tracks ?? []).map(track => {
        if (!sameTrackTarget(track, target)) return track;
        const nextKeyframes = track.keyframes.map(keyframe => {
          if (Math.abs(keyframe.time - keyTime) >= 0.005) return keyframe;
          const field = handleSide === 'in' ? 'inTangent' : 'outTangent';
          const current = keyframe[field];
          if (Array.isArray(current)) {
            const copy = current.slice();
            copy[axisIndex] = tangentSlope;
            return { ...keyframe, [field]: copy };
          }
          return { ...keyframe, [field]: tangentSlope };
        });
        return { ...track, keyframes: nextKeyframes };
      });
      commitMotion(controller, { ...recipe.motion, tracks });
    });
  }

  graphSvg.addEventListener('pointermove', event => {
    if (!dragHandleState) return;
    const coords = svgPointerCoords(event);
    const nextTime = unmapXToTime(coords.x);
    const nextVal = unmapYToValue(coords.y);
    dragHandleState.currentTime = nextTime;
    dragHandleState.currentValue = nextVal;
  });

  function finishGraphDrag() {
    if (!dragHandleState) return;
    const state = dragHandleState;
    dragHandleState = null;
    if (state.kind === 'key') {
      commitGraphKeyDrag(state.target, state.keyTime, state.axisIndex, state.currentTime, state.currentValue);
    } else if (state.kind === 'tangent') {
      const deltaT = Math.max(0.05, Math.abs(state.currentTime - state.keyTime));
      const slope = Math.round(((state.currentValue - state.baseValue) / deltaT) * (state.side === 'in' ? -1 : 1) * 100) / 100;
      commitTangentDrag(state.target, state.keyTime, state.axisIndex, state.side, slope);
    }
  }
  graphSvg.addEventListener('pointerup', finishGraphDrag);
  graphSvg.addEventListener('pointercancel', () => { dragHandleState = null; });

  function syncGraph() {
    const recipe = controller.exportRecipe();
    const entries = resolvedTrackEntries(recipe);
    trackSelect.replaceChildren(...entries.map(entry => {
      const label = entry.id ? `${entry.id}.${entry.property}` : `${entry.kind}.${entry.property}`;
      return createElement(documentReference, 'option', { value: trackKey(entry), textContent: label });
    }));
    const entry = currentTrackEntry(recipe);
    if (entry) {
      selectedTrackTarget = { kind: entry.kind, id: entry.id, property: entry.property };
      trackSelect.value = trackKey(entry);
    } else {
      selectedTrackTarget = null;
    }

    axisButtons.forEach((button, index) => {
      button.setAttribute('aria-pressed', enabledAxes[index] ? 'true' : 'false');
    });

    const rawTrack = entry
      ? (recipe.motion?.tracks ?? []).find(candidate => sameTrackTarget(candidate, entry))
      : null;

    if (autoFitGraph) {
      graphBounds = computeGraphBounds(rawTrack, enabledAxes, recipe.motion?.duration ?? 4);
      autoFitGraph = false;
    }

    const svgChildren = [];
    for (let step = 0; step <= 4; step++) {
      const gridY = GRAPH_PADDING_Y + (step / 4) * (GRAPH_HEIGHT - GRAPH_PADDING_Y * 2);
      const horizontal = documentReference.createElementNS(SVG_NAMESPACE, 'line');
      horizontal.setAttribute('x1', String(GRAPH_PADDING_X));
      horizontal.setAttribute('x2', String(GRAPH_WIDTH - GRAPH_PADDING_X));
      horizontal.setAttribute('y1', String(gridY));
      horizontal.setAttribute('y2', String(gridY));
      horizontal.setAttribute('class', 'crucible-studio-anim-gridline');
      svgChildren.push(horizontal);
    }

    const playheadX = mapTimeToX(controller.motionTime);
    const playheadLine = documentReference.createElementNS(SVG_NAMESPACE, 'line');
    playheadLine.setAttribute('x1', String(playheadX));
    playheadLine.setAttribute('x2', String(playheadX));
    playheadLine.setAttribute('y1', String(GRAPH_PADDING_Y));
    playheadLine.setAttribute('y2', String(GRAPH_HEIGHT - GRAPH_PADDING_Y));
    playheadLine.setAttribute('class', 'crucible-studio-anim-playhead');
    svgChildren.push(playheadLine);

    if (rawTrack) {
      const sampleNumbers = keyValueForEditor(rawTrack.property, rawTrack.keyframes[0].value);
      const axisCount = Math.min(3, sampleNumbers.length);
      const axisClasses = ['crucible-studio-anim-curve-x', 'crucible-studio-anim-curve-y', 'crucible-studio-anim-curve-z'];
      for (let axis = 0; axis < axisCount; axis++) {
        if (!enabledAxes[axis]) continue;
        const sampled = sampleFCurveAxis(rawTrack, axis, graphBounds.timeMin, graphBounds.timeMax, 40);
        const pathData = sampled.map((point, index) => `${index === 0 ? 'M' : 'L'}${mapTimeToX(point.time).toFixed(1)},${mapValueToY(point.value).toFixed(1)}`).join(' ');
        const curvePath = documentReference.createElementNS(SVG_NAMESPACE, 'path');
        curvePath.setAttribute('d', pathData);
        curvePath.setAttribute('class', axisClasses[axis]);
        svgChildren.push(curvePath);

        for (const keyframe of rawTrack.keyframes) {
          const axisValue = keyValueForEditor(rawTrack.property, keyframe.value)[axis] ?? 0;
          const keyX = mapTimeToX(keyframe.time);
          const keyY = mapValueToY(axisValue);
          if (rawTrack.interpolation === 'CUBICSPLINE') {
            const outSlope = Array.isArray(keyframe.outTangent) ? (keyframe.outTangent[axis] ?? 0) : (keyframe.outTangent ?? 0);
            const handleTime = keyframe.time + 0.2;
            const handleValue = axisValue + outSlope * 0.2;
            const handleX = mapTimeToX(handleTime);
            const handleY = mapValueToY(handleValue);
            const tangentLine = documentReference.createElementNS(SVG_NAMESPACE, 'line');
            tangentLine.setAttribute('x1', String(keyX));
            tangentLine.setAttribute('y1', String(keyY));
            tangentLine.setAttribute('x2', String(handleX));
            tangentLine.setAttribute('y2', String(handleY));
            tangentLine.setAttribute('class', 'crucible-studio-anim-tangent-line');
            const handleDot = documentReference.createElementNS(SVG_NAMESPACE, 'circle');
            handleDot.setAttribute('cx', String(handleX));
            handleDot.setAttribute('cy', String(handleY));
            handleDot.setAttribute('r', '3.5');
            handleDot.setAttribute('class', 'crucible-studio-anim-tangent-handle');
            handleDot.addEventListener('pointerdown', event => {
              event.stopPropagation();
              dragHandleState = {
                kind: 'tangent',
                target: selectedTrackTarget,
                keyTime: keyframe.time,
                axisIndex: axis,
                side: 'out',
                baseValue: axisValue,
                currentTime: handleTime,
                currentValue: handleValue,
              };
            });
            svgChildren.push(tangentLine, handleDot);
          }

          const keyDot = documentReference.createElementNS(SVG_NAMESPACE, 'circle');
          keyDot.setAttribute('cx', String(keyX));
          keyDot.setAttribute('cy', String(keyY));
          keyDot.setAttribute('r', '4.5');
          keyDot.setAttribute('class', 'crucible-studio-anim-key-dot');
          keyDot.dataset.keyTime = String(keyframe.time);
          keyDot.dataset.axis = String(axis);
          if (selectedKeyframeTime !== null && Math.abs(selectedKeyframeTime - keyframe.time) < 0.005) {
            keyDot.dataset.selected = 'true';
          }
          keyDot.addEventListener('pointerdown', event => {
            event.stopPropagation();
            selectedKeyframeTime = keyframe.time;
            dragHandleState = {
              kind: 'key',
              target: selectedTrackTarget,
              keyTime: keyframe.time,
              axisIndex: axis,
              currentTime: keyframe.time,
              currentValue: axisValue,
            };
            syncGraph();
          });
          svgChildren.push(keyDot);
        }
      }
    }
    graphSvg.replaceChildren(...svgChildren);

    // Render track F-Curve modifiers
    const modifiers = rawTrack?.modifiers ?? [];
    if (modifiers.length === 0) {
      modifierList.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-panel-empty',
        textContent: rawTrack ? 'No cycle or noise modifiers on this curve.' : 'Key an object to inspect and shape F-curves.',
      }));
    } else {
      modifierList.replaceChildren(...modifiers.map((modifier, index) => {
        const removeButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: 'Remove',
          attributes: { 'aria-label': `Remove ${modifier.type} modifier ${index + 1}` },
        });
        removeButton.addEventListener('click', () => {
          run(() => {
            controller.removeTrackFModifier(selectedTrackTarget, index);
            syncGraph();
          });
        });
        const detailText = modifier.type === 'noise'
          ? `noise (strength ${modifier.strength ?? 0.25}, scale ${modifier.scale ?? 0.5})`
          : modifier.type === 'cycles'
            ? `cycles (${modifier.before ?? 'repeat'} / ${modifier.after ?? 'repeat'})`
            : modifier.type;
        return createElement(
          documentReference,
          'div',
          { className: 'crucible-studio-anim-item' },
          createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: detailText }), removeButton),
        );
      }));
    }
  }

  // =========================================================================
  // SUB-TAB 2: DOPE SHEET & NLA (Strips, Trim/Offset/Scale/Repeat/Blend/Mute/Solo)
  // =========================================================================
  const addStripButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add NLA Strip' });
  if (createIcon) addStripButton.prepend(createIcon(documentReference, 'add'));
  const nlaList = createElement(documentReference, 'div', { className: 'crucible-studio-anim-list' });
  const dopeSheetList = createElement(documentReference, 'div', { className: 'crucible-studio-anim-list' });

  const dopePane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'Dope Sheet Channels' })),
    dopeSheetList,
  );
  const nlaPane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'NLA Track Strips' }), addStripButton),
    nlaList,
  );
  const nlaSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-split' }, dopePane, nlaPane),
  );
  subTabPanels.set('nla', nlaSection);

  function ensureNlaMeta(index, layer) {
    if (!nlaMetaByIndex.has(index)) {
      nlaMetaByIndex.set(index, {
        authoredWeight: layer.weight ?? 1,
        blendMode: layer.strip?.blend === 'add' ? 'Add' : 'Replace',
        muted: false,
      });
    }
    return nlaMetaByIndex.get(index);
  }

  function applyNlaLayerUpdate(index, mutator) {
    run(() => {
      const recipe = controller.exportRecipe();
      const usingRecipeLayers = (recipe.motion?.layers?.length ?? 0) > 0;
      const sourceLayers = usingRecipeLayers ? recipe.motion.layers : localNlaStrips;
      const layers = sourceLayers.map(layer => structuredClone(layer));
      if (!layers[index]) return;
      const meta = ensureNlaMeta(index, layers[index]);
      mutator(layers[index], meta, layers);
      for (let slot = 0; slot < layers.length; slot++) {
        const slotMeta = ensureNlaMeta(slot, layers[slot]);
        const audible = !slotMeta.muted && (soloedStripIndex === null || soloedStripIndex === slot);
        const factor = slotMeta.blendMode === 'Multiply' ? 0.5 : 1;
        layers[slot].weight = audible ? Math.max(0, Math.min(1, slotMeta.authoredWeight * factor)) : 0;
      }
      if (usingRecipeLayers) {
        const nextMotion = { duration: 4, loop: true, tracks: [], ...recipe.motion, layers };
        commitMotion(controller, nextMotion);
      } else {
        localNlaStrips = layers;
      }
      syncNla();
    });
  }

  addStripButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const existing = (recipe.motion?.layers?.length ?? 0) > 0 ? recipe.motion.layers : localNlaStrips;
      const layer = buildNlaClipLayer({ clip: 0, weight: 1, blend: 'replace', start: existing.length, scale: 1, repeat: 1 });
      const nextIndex = existing.length;
      nlaMetaByIndex.set(nextIndex, { authoredWeight: 1, blendMode: 'Replace', muted: false });
      try {
        const nextMotion = { duration: 4, loop: true, tracks: [], ...recipe.motion, layers: [...(recipe.motion?.layers ?? []), layer] };
        commitMotion(controller, nextMotion);
      } catch {
        // Plain scene recipes without an imported clip asset track NLA strips locally with compileClipStrip.
        localNlaStrips = [...localNlaStrips, layer];
      }
      syncNla();
      announce(`Added NLA strip ${nextIndex + 1}`);
    });
  });

  function syncNla() {
    const recipe = controller.exportRecipe();
    const layers = (recipe.motion?.layers?.length ?? 0) > 0 ? recipe.motion.layers : localNlaStrips;
    if (layers.length === 0) {
      nlaList.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-panel-empty',
        textContent: 'No NLA strips yet. Add a strip to trim, offset, repeat, and blend clips.',
      }));
    } else {
      nlaList.replaceChildren(...layers.map((layer, index) => {
        const meta = ensureNlaMeta(index, layer);
        const strip = layer.strip ?? { start: 0, scale: 1, repeat: 1, blendIn: 0, blendOut: 0, blend: 'replace', extend: 'nothing' };
        const span = stripLength({ scale: strip.scale ?? 1, repeat: strip.repeat ?? 1 }, 1);
        const compiled = compileClipStrip({ start: strip.start ?? 0, scale: strip.scale ?? 1, repeat: strip.repeat ?? 1, blendIn: strip.blendIn ?? 0, blendOut: strip.blendOut ?? 0, extend: strip.extend ?? 'nothing' }, 1);

        const muteButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: meta.muted ? 'Muted' : 'Mute',
          attributes: { 'aria-label': `Mute strip ${index + 1}`, 'aria-pressed': meta.muted ? 'true' : 'false' },
        });
        muteButton.addEventListener('click', () => applyNlaLayerUpdate(index, (_, targetMeta) => {
          targetMeta.muted = !targetMeta.muted;
        }));

        const isSolo = soloedStripIndex === index;
        const soloButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: isSolo ? 'Soloed' : 'Solo',
          attributes: { 'aria-label': `Solo strip ${index + 1}`, 'aria-pressed': isSolo ? 'true' : 'false' },
        });
        soloButton.addEventListener('click', () => {
          soloedStripIndex = soloedStripIndex === index ? null : index;
          applyNlaLayerUpdate(index, () => {});
        });

        const removeButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: 'Remove',
          attributes: { 'aria-label': `Remove strip ${index + 1}` },
        });
        removeButton.addEventListener('click', () => {
          run(() => {
            const current = controller.exportRecipe();
            if ((current.motion?.layers?.length ?? 0) > 0) {
              const nextLayers = current.motion.layers.filter((_, slot) => slot !== index);
              const nextMotion = { ...current.motion };
              if (nextLayers.length === 0) delete nextMotion.layers;
              else nextMotion.layers = nextLayers;
              commitMotion(controller, nextMotion);
            } else {
              localNlaStrips = localNlaStrips.filter((_, slot) => slot !== index);
            }
            syncNla();
          });
        });

        const startInput = createElement(documentReference, 'input', { type: 'number', step: '0.1', value: String(strip.start ?? 0), attributes: { 'aria-label': `Strip ${index + 1} offset` } });
        startInput.addEventListener('change', () => applyNlaLayerUpdate(index, targetLayer => {
          targetLayer.strip = { ...(targetLayer.strip ?? {}), start: Number(startInput.value) };
        }));

        const scaleInput = createElement(documentReference, 'input', { type: 'number', min: '0.05', max: '20', step: '0.05', value: String(strip.scale ?? 1), attributes: { 'aria-label': `Strip ${index + 1} scale` } });
        scaleInput.addEventListener('change', () => applyNlaLayerUpdate(index, targetLayer => {
          targetLayer.strip = { ...(targetLayer.strip ?? {}), scale: Number(scaleInput.value) };
        }));

        const repeatInput = createElement(documentReference, 'input', { type: 'number', min: '0.05', max: '100', step: '0.5', value: String(strip.repeat ?? 1), attributes: { 'aria-label': `Strip ${index + 1} repeat` } });
        repeatInput.addEventListener('change', () => applyNlaLayerUpdate(index, targetLayer => {
          targetLayer.strip = { ...(targetLayer.strip ?? {}), repeat: Number(repeatInput.value) };
        }));

        const trimInput = createElement(documentReference, 'input', { type: 'number', min: '0', step: '0.05', value: String(strip.blendIn ?? 0), attributes: { 'aria-label': `Strip ${index + 1} trim fade` } });
        trimInput.addEventListener('change', () => applyNlaLayerUpdate(index, targetLayer => {
          targetLayer.strip = { ...(targetLayer.strip ?? {}), blendIn: Number(trimInput.value) };
        }));

        const blendSelect = createElement(
          documentReference,
          'select',
          { attributes: { 'aria-label': `Strip ${index + 1} blend mode` } },
          ...NLA_BLEND_MODES.map(mode => createElement(documentReference, 'option', { value: mode, textContent: mode })),
        );
        blendSelect.value = meta.blendMode;
        blendSelect.addEventListener('change', () => applyNlaLayerUpdate(index, (targetLayer, targetMeta) => {
          targetMeta.blendMode = blendSelect.value;
          const schemaBlend = blendSelect.value === 'Add' ? 'add' : 'replace';
          targetLayer.strip = { ...(targetLayer.strip ?? {}), blend: schemaBlend };
          if (schemaBlend === 'add') targetLayer.additive = true;
          else delete targetLayer.additive;
        }));

        return createElement(
          documentReference,
          'div',
          { className: 'crucible-studio-anim-item' },
          createElement(
            documentReference,
            'div',
            { className: 'crucible-studio-anim-item-head' },
            createElement(documentReference, 'span', { textContent: `Clip ${layer.clip} (${span.toFixed(2)}s, end ${compiled.end.toFixed(2)}s)` }),
            createElement(documentReference, 'div', { className: 'crucible-studio-anim-row' }, muteButton, soloButton, removeButton),
          ),
          createElement(
            documentReference,
            'div',
            { className: 'crucible-studio-anim-fields-grid' },
            createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: 'Offset (s)' }), startInput),
            createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: 'Scale' }), scaleInput),
            createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: 'Repeat' }), repeatInput),
            createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: 'Trim In' }), trimInput),
            createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: 'Blend' }), blendSelect),
          ),
        );
      }));
    }

    const entries = resolvedTrackEntries(recipe);
    if (entries.length === 0) {
      dopeSheetList.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-panel-empty',
        textContent: 'No animated tracks in the Dope Sheet yet.',
      }));
    } else {
      dopeSheetList.replaceChildren(...entries.map(entry => {
        const owner = entry.id ?? entry.kind;
        const keyButtons = entry.keys.map(key => {
          const jumpButton = createElement(documentReference, 'button', {
            type: 'button',
            textContent: `${key.time.toFixed(2)}s`,
            attributes: { 'aria-label': `Jump to ${owner} ${entry.property} at ${key.time.toFixed(2)}s` },
          });
          jumpButton.addEventListener('click', () => run(() => controller.setMotionTime(key.time)));
          return jumpButton;
        });
        return createElement(
          documentReference,
          'div',
          { className: 'crucible-studio-anim-item' },
          createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: `${owner}: ${entry.property}` })),
          createElement(documentReference, 'div', { className: 'crucible-studio-anim-row' }, ...keyButtons),
        );
      }));
    }
  }

  // =========================================================================
  // SUB-TAB 3: POSE & CONSTRAINTS (Bone Tree, Euler Sliders, Pose Lib, Constraints)
  // =========================================================================
  const addRigButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Rig' });
  const boneTreeElement = createElement(documentReference, 'div', { className: 'crucible-studio-anim-bone-tree', attributes: { role: 'listbox', 'aria-label': 'Bone tree' } });
  const resetPoseButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Reset Pose' });
  const mirrorPoseButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Mirror X' });
  const copyPoseButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Copy Pose' });
  const pastePoseButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Paste Pose' });
  if (createIcon) {
    resetPoseButton.prepend(createIcon(documentReference, 'reset'));
    copyPoseButton.prepend(createIcon(documentReference, 'copy'));
    pastePoseButton.prepend(createIcon(documentReference, 'clipboard'));
  }

  const rotInputs = AXIS_LABELS.map(axis => createElement(documentReference, 'input', {
    type: 'range',
    min: '-180',
    max: '180',
    step: '1',
    value: '0',
    attributes: { 'aria-label': `Pose Rotation ${axis}` },
  }));
  const transInputs = AXIS_LABELS.map(axis => createElement(documentReference, 'input', {
    type: 'number',
    step: '0.05',
    value: '0',
    attributes: { 'aria-label': `Pose Translation ${axis}` },
  }));

  const constraintTypeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Pose constraint type' } },
    ...POSE_CONSTRAINT_CHOICES.map(choice => createElement(documentReference, 'option', { value: choice.id, textContent: choice.label })),
  );
  const constraintTargetSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'Pose constraint target' } });
  const addConstraintButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add Constraint' });
  const constraintStackList = createElement(documentReference, 'div', { className: 'crucible-studio-anim-list' });

  const bonePane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'Bone Hierarchy & Pose' }), addRigButton),
    boneTreeElement,
  );
  const transformPane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-pose-actions' }, resetPoseButton, mirrorPoseButton, copyPoseButton, pastePoseButton),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-anim-transform-grid' },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-anim-transform-col' },
        ...AXIS_LABELS.map((axis, index) => createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: `Rot ${axis}°` }), rotInputs[index])),
      ),
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-anim-transform-col' },
        ...AXIS_LABELS.map((axis, index) => createElement(documentReference, 'label', { className: 'crucible-studio-anim-field' }, createElement(documentReference, 'span', { textContent: `Move ${axis}` }), transInputs[index])),
      ),
    ),
  );
  const constraintsPane = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-pane' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-item-head' }, createElement(documentReference, 'span', { textContent: 'Bone & Node Constraints' })),
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-row' }, constraintTypeSelect, constraintTargetSelect, addConstraintButton),
    constraintStackList,
  );
  const poseSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-anim-card' },
    createElement(documentReference, 'div', { className: 'crucible-studio-anim-pose-layout' }, bonePane, transformPane, constraintsPane),
  );
  subTabPanels.set('pose', poseSection);

  function resolvePoseTargetId(recipe) {
    const armatureNodesList = (recipe.armatures ?? []).flatMap(armature => (armature.bones ?? []).map(bone => `${armature.prefix ?? ''}${bone.name}`));
    if (selectedBoneNodeId && (recipe.nodes ?? []).some(node => node.id === selectedBoneNodeId)) {
      return selectedBoneNodeId;
    }
    if (armatureNodesList.length > 0) return armatureNodesList[0];
    return controller.selectedNodeId ?? recipe.nodes?.[0]?.id ?? null;
  }

  function commitPoseTransform(targetId, { rotation, translation }) {
    run(() => {
      const recipe = controller.exportRecipe();
      const isArmatureBone = (recipe.nodes ?? []).some(node => node.id === targetId && Object.hasOwn(node, 'armature'));
      if (!isArmatureBone && !recipe.motion?.tracks?.some(track => track.kind === 'node' && track.id === targetId)) {
        const patch = {};
        if (rotation) patch.rotation = rotation;
        if (translation) patch.translation = translation;
        controller.updateNodeTransform(targetId, patch);
        return;
      }
      let tracks = recipe.motion?.tracks ?? [];
      if (rotation) {
        tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: targetId, property: 'rotation' }, controller.motionTime, rotation);
      }
      if (translation) {
        tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: targetId, property: 'translation' }, controller.motionTime, translation);
      }
      const duration = Math.max(4, recipe.motion?.duration ?? 4, controller.motionTime);
      commitMotion(controller, { loop: true, ...recipe.motion, duration, tracks });
      syncPose();
    });
  }

  rotInputs.forEach(input => {
    input.addEventListener('change', () => {
      const recipe = controller.exportRecipe();
      const targetId = resolvePoseTargetId(recipe);
      if (!targetId) return;
      const euler = rotInputs.map(slider => Number(slider.value));
      commitPoseTransform(targetId, { rotation: eulerDegreesToQuaternion(euler) });
    });
  });

  transInputs.forEach(input => {
    input.addEventListener('change', () => {
      const recipe = controller.exportRecipe();
      const targetId = resolvePoseTargetId(recipe);
      if (!targetId) return;
      const translation = transInputs.map(field => Number(field.value));
      commitPoseTransform(targetId, { translation });
    });
  });

  addRigButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const armature = buildDefaultHumanoidArmature(recipe.armatures ?? []);
      const nextArmatures = [...(recipe.armatures ?? []), armature];
      controller.applyImportOperations([{ type: 'set-armatures', armatures: nextArmatures }], { detail: { kind: 'topology' } });
      selectedBoneNodeId = `${armature.prefix}${armature.bones[0].name}`;
      syncPose();
      announce(`Added armature ${armature.id}`);
    });
  });

  resetPoseButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const targetId = resolvePoseTargetId(recipe);
    if (!targetId) return;
    const node = (recipe.nodes ?? []).find(candidate => candidate.id === targetId);
    const restTranslation = Object.hasOwn(node ?? {}, 'armature') ? (node.translation ?? [0, 0, 0]) : [0, 0, 0];
    commitPoseTransform(targetId, { rotation: [0, 0, 0, 1], translation: restTranslation });
    announce(`Reset pose for ${targetId}`);
  });

  mirrorPoseButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const targetId = resolvePoseTargetId(recipe);
    if (!targetId) return;
    const pose = controller.nodePose(targetId);
    const mirrored = mirrorTransformX(pose);
    const oppositeName = mirrorBoneName(targetId);
    const oppositeId = oppositeName && (recipe.nodes ?? []).some(node => node.id === oppositeName) ? oppositeName : targetId;
    commitPoseTransform(oppositeId, mirrored);
    announce(`Mirrored pose onto ${oppositeId}`);
  });

  copyPoseButton.addEventListener('click', () => {
    const recipe = controller.exportRecipe();
    const targetId = resolvePoseTargetId(recipe);
    if (!targetId) return;
    const pose = controller.nodePose(targetId);
    copiedPose = { translation: pose.translation.slice(), rotation: pose.rotation.slice() };
    announce(`Copied pose from ${targetId}`);
  });

  pastePoseButton.addEventListener('click', () => {
    if (!copiedPose) {
      announce('Copy a pose first.');
      return;
    }
    const recipe = controller.exportRecipe();
    const targetId = resolvePoseTargetId(recipe);
    if (!targetId) return;
    commitPoseTransform(targetId, copiedPose);
    announce(`Pasted pose onto ${targetId}`);
  });

  addConstraintButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const ownerId = resolvePoseTargetId(recipe);
      if (!ownerId) {
        announce('Select a bone or node first.');
        return;
      }
      const chosenType = constraintTypeSelect.value;
      const nextMotion = { duration: 4, loop: true, tracks: [], ...recipe.motion };
      if (chosenType === 'ik') {
        const armature = recipe.armatures?.[0];
        const boneIds = armature ? armature.bones.map(bone => `${armature.prefix ?? ''}${bone.name}`) : [ownerId];
        const chain = boneIds.length >= 3 ? boneIds.slice(0, 3) : [ownerId];
        const ikSolver = chain.length >= 2
          ? { type: IK_SOLVER_TYPE_NAMES[2], chain, target: [0.5, 1, 0.5], weight: 1 }
          : { type: IK_SOLVER_TYPE_NAMES[1], joint: ownerId, target: [0, 1, 2], weight: 1 };
        nextMotion.ik = [...(nextMotion.ik ?? []), ikSolver];
      } else {
        const targetId = constraintTargetSelect.value;
        const constraint = buildDefaultConstraint(chosenType, ownerId, targetId, 1);
        nextMotion.constraints = [...(nextMotion.constraints ?? []), constraint];
      }
      commitMotion(controller, nextMotion);
      syncPose();
      announce(`Added ${chosenType.replaceAll('_', ' ')} constraint`);
    });
  });

  function syncPose() {
    const recipe = controller.exportRecipe();
    const targetId = resolvePoseTargetId(recipe);
    selectedBoneNodeId = targetId;

    // Bone / Node hierarchy list
    const boneItems = [];
    for (const armature of recipe.armatures ?? []) {
      const depthByName = new Map();
      for (const bone of armature.bones ?? []) {
        const depth = bone.parent === null ? 0 : (depthByName.get(bone.parent) ?? 0) + 1;
        depthByName.set(bone.name, depth);
        boneItems.push({ id: `${armature.prefix ?? ''}${bone.name}`, label: `${'  '.repeat(depth)}${bone.name}`, depth });
      }
    }
    if (boneItems.length === 0) {
      for (const node of recipe.nodes ?? []) {
        boneItems.push({ id: node.id, label: node.label || node.id, depth: 0 });
      }
    }

    boneTreeElement.replaceChildren(...boneItems.map(item => {
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-anim-bone-btn',
        textContent: item.label,
        attributes: { role: 'option', 'aria-selected': item.id === targetId ? 'true' : 'false' },
      });
      button.addEventListener('click', () => {
        selectedBoneNodeId = item.id;
        syncPose();
      });
      return button;
    }));

    if (targetId) {
      const pose = controller.nodePose(targetId);
      const euler = quaternionToEulerDegrees(pose.rotation);
      rotInputs.forEach((input, index) => { input.value = String(Math.round(euler[index])); });
      transInputs.forEach((input, index) => { input.value = String(Math.round(pose.translation[index] * 1000) / 1000); });
    }

    const otherTargets = (recipe.nodes ?? []).filter(node => node.id !== targetId);
    const prevTarget = constraintTargetSelect.value;
    constraintTargetSelect.replaceChildren(...otherTargets.map(node => createElement(documentReference, 'option', { value: node.id, textContent: node.id })));
    if (otherTargets.some(node => node.id === prevTarget)) constraintTargetSelect.value = prevTarget;

    const constraints = recipe.motion?.constraints ?? [];
    const ikSolvers = recipe.motion?.ik ?? [];
    if (constraints.length === 0 && ikSolvers.length === 0) {
      constraintStackList.replaceChildren(createElement(documentReference, 'p', {
        className: 'crucible-studio-panel-empty',
        textContent: 'No constraints or IK solvers active.',
      }));
      return;
    }

    const constraintRows = constraints.map((constraint, index) => buildInfluenceCard({
      title: `${constraint.node}: ${constraint.type}${constraint.target ? ` -> ${constraint.target}` : ''}`,
      ariaPrefix: `Constraint ${index + 1}`,
      value: typeof constraint.influence === 'number' ? constraint.influence : 1,
      onChange: influence => run(() => {
        const current = controller.exportRecipe();
        const nextConstraints = (current.motion?.constraints ?? []).map((entry, slot) => (slot === index ? { ...entry, influence } : entry));
        commitMotion(controller, { ...current.motion, constraints: nextConstraints });
        syncPose();
      }),
      onRemove: () => run(() => {
        const current = controller.exportRecipe();
        const nextConstraints = (current.motion?.constraints ?? []).filter((_, slot) => slot !== index);
        const nextMotion = { ...current.motion };
        if (nextConstraints.length === 0) delete nextMotion.constraints;
        else nextMotion.constraints = nextConstraints;
        commitMotion(controller, nextMotion);
        syncPose();
      }),
    }));

    const ikRows = ikSolvers.map((solver, index) => buildInfluenceCard({
      title: `IK: ${solver.type}`,
      ariaPrefix: `IK ${index + 1}`,
      value: typeof solver.weight === 'number' ? solver.weight : 1,
      onChange: weight => run(() => {
        const current = controller.exportRecipe();
        const nextIk = (current.motion?.ik ?? []).map((entry, slot) => (slot === index ? { ...entry, weight } : entry));
        commitMotion(controller, { ...current.motion, ik: nextIk });
        syncPose();
      }),
      onRemove: () => run(() => {
        const current = controller.exportRecipe();
        const nextIk = (current.motion?.ik ?? []).filter((_, slot) => slot !== index);
        const nextMotion = { ...current.motion };
        if (nextIk.length === 0) delete nextMotion.ik;
        else nextMotion.ik = nextIk;
        commitMotion(controller, nextMotion);
        syncPose();
      }),
    }));

    constraintStackList.replaceChildren(...constraintRows, ...ikRows);
  }

  element.append(subTabsBar, graphSection, nlaSection, poseSection, aiBar);

  function sync() {
    for (const [id, button] of subTabButtons.entries()) {
      button.setAttribute('aria-selected', id === activeSubTab ? 'true' : 'false');
    }
    for (const [id, panel] of subTabPanels.entries()) {
      panel.hidden = id !== activeSubTab;
    }
    if (activeSubTab === 'graph') syncGraph();
    else if (activeSubTab === 'nla') syncNla();
    else syncPose();
  }

  return {
    element,
    sync,
    setSubTab(subTabId) {
      if (subTabPanels.has(subTabId)) {
        activeSubTab = subTabId;
        sync();
      }
    },
    getSubTab: () => activeSubTab,
    getSupportedConstraints: () => [...CONSTRAINT_TYPE_NAMES],
    getSupportedInterpolations: () => [...TRACK_INTERPOLATIONS],
    dispose() {
      dragHandleState = null;
    },
  };
}
