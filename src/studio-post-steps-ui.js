// Toggleable collapsible cards for the 11 post-steps.js stages, Line Art (line-art.js), and .cube LUT selection in Studio.
import { METERING_MODES } from './auto-exposure.js';
import { LINE_ART_DEFAULTS, LINE_COLOR_MODES, LINE_SILHOUETTE_SIDES } from './line-art.js';
import { BUNDLED_CUBE_LOOK_NAMES, CATALOG_FILE_ID } from './look-catalog.js';
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import { choiceDisplayLabel, formatPropertyNumber } from './studio-properties.js';
import { registerStudioStyle } from './studio-registry.js';

const CUSTOM_LUT_VALUE = '__custom__';
const COMPOSITE_KEY_MODES = Object.freeze(['none', 'chroma', 'luma']);
const DISTORTION_SHAPES = Object.freeze(['ring', 'haze']);
const HAZE_REGIONS = Object.freeze(['box', 'sphere']);

export const POST_STAGE_ICONS = Object.freeze({
  colorBalance: 'theme',
  colorCorrection: 'look',
  sunRays: 'sun',
  glare: 'agent',
  lensDistortion: 'depthOfField',
  stylize: 'looks',
  composite: 'panels',
  localToneMapping: 'film',
  autoExposure: 'camera',
  distortion: 'fog',
  flash: 'pointLight',
  lineArt: 'edit',
});

registerStudioStyle(`
.crucible-studio-post-steps {
  display: grid;
  gap: var(--studio-space-8);
  padding-block-start: var(--studio-space-12);
}
.crucible-studio-post-group-title {
  margin: 0;
  padding-block: var(--studio-space-4);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-post-cards {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-post-card {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-post-card[data-active="true"] {
  background: color-mix(in srgb, var(--studio-text) 5%, transparent);
}
.crucible-studio-post-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-8);
}
.crucible-studio button.crucible-studio-post-card-toggle {
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  flex: 1 1 auto;
  align-items: center;
  justify-content: stretch;
  justify-items: start;
  gap: var(--studio-space-4);
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.crucible-studio-post-card-toggle .crucible-studio-chevron {
  inline-size: 14px;
  block-size: 14px;
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio-post-stage-icon {
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-muted);
}
.crucible-studio-post-card[data-active="true"] .crucible-studio-post-stage-icon {
  color: var(--studio-text);
}
.crucible-studio-post-card[data-open="true"] .crucible-studio-post-card-toggle .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-post-card-body {
  display: grid;
  gap: var(--studio-space-4);
  padding-block-start: var(--studio-space-4);
}
.crucible-studio-post-card-body[hidden] {
  display: none;
}
.crucible-studio-post-lut {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-post-lut [hidden] {
  display: none;
}
`);

function replaceFirstSource(stageValue, nextSource) {
  const rest = stageValue.length > 1 ? stageValue.slice(1) : [];
  return [nextSource, ...rest];
}

function defaultRingDistortion() {
  return { shape: 'ring', centre: [0, 0, 0], time: 0, startTime: 0, speed: 40, thickness: 1.5, strength: 0.5, falloff: 0.4, maxRadius: 200, edge: 0 };
}

function defaultHazeDistortion() {
  return { shape: 'haze', centre: [0, 0, 0], time: 0, region: 'box', size: [2, 2, 2], noiseScale: 1.5, scroll: 1, strength: 0.3 };
}

function defaultFlashSource() {
  return { centre: [0, 0, 0], time: 0, startTime: 0, attack: 0.05, decay: 0.4, intensity: 4, color: [1, 0.85, 0.6], radius: 50, ambient: 0 };
}

function compositeKeyMode(stageValue) {
  if (stageValue?.key?.chroma) return 'chroma';
  if (stageValue?.key?.luma) return 'luma';
  return 'none';
}

function compositeWithKeyMode(stageValue, mode) {
  const base = { background: stageValue.background };
  if (mode === 'chroma') {
    return { ...base, key: { chroma: { color: [0, 0.8, 0], tolerance: 0.3, softness: 0.1 } } };
  }
  if (mode === 'luma') {
    return { ...base, key: { luma: { low: 0, high: 0.5, invert: false } } };
  }
  return base;
}

function directField({ fallback, integer = false, ...rest }) {
  const hasFallback = fallback !== undefined;
  return Object.freeze({
    ...rest,
    read: stage => (hasFallback ? stage[rest.id] ?? fallback : stage[rest.id]),
    write: (stage, value) => ({ ...stage, [rest.id]: integer ? Math.round(value) : value }),
  });
}

function compositeKeyField({ mode, subKey, fallback, ...rest }) {
  return Object.freeze({
    ...rest,
    visibleWhen: stage => compositeKeyMode(stage) === mode,
    read: stage => (mode === 'luma' && subKey === 'invert' ? stage.key?.luma?.invert === true : stage.key?.[mode]?.[subKey] ?? fallback),
    write: (stage, value) => ({ ...stage, key: { [mode]: { ...stage.key[mode], [subKey]: value } } }),
  });
}

function firstSourceField({ prop, fallback, visibleShape, ...rest }) {
  const key = prop ?? rest.id;
  const hasFallback = fallback !== undefined;
  return Object.freeze({
    ...rest,
    ...(visibleShape ? { visibleWhen: stage => stage[0].shape === visibleShape } : {}),
    read: stage => (hasFallback ? stage[0][key] ?? fallback : stage[0][key]),
    write: (stage, value) => replaceFirstSource(stage, { ...stage[0], [key]: value }),
  });
}

function stageDefinition(id, label, defaultConfig, fields) {
  return Object.freeze({
    id,
    label,
    defaultValue: () => structuredClone(defaultConfig),
    fields: Object.freeze(fields),
  });
}

/** Declarative schema for all 11 stages of src/post-steps.js. */
export const POST_STAGE_DEFINITIONS = Object.freeze([
  stageDefinition('colorBalance', 'Color balance', { lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] }, [
    directField({ id: 'lift', label: 'Lift', control: 'vector', axisNames: ['r', 'g', 'b'], min: -1, max: 1, step: 0.02 }),
    directField({ id: 'gamma', label: 'Gamma', control: 'vector', axisNames: ['r', 'g', 'b'], min: 0.1, max: 4, step: 0.02 }),
    directField({ id: 'gain', label: 'Gain', control: 'vector', axisNames: ['r', 'g', 'b'], min: 0, max: 4, step: 0.02 }),
  ]),
  stageDefinition('colorCorrection', 'Color correction', { brightness: 0, contrast: 0, saturation: 0, tint: [1, 1, 1] }, [
    directField({ id: 'brightness', label: 'Brightness', control: 'slider', min: -1, max: 1, step: 0.02 }),
    directField({ id: 'contrast', label: 'Contrast', control: 'slider', min: -1, max: 1, step: 0.02 }),
    directField({ id: 'saturation', label: 'Saturation', control: 'slider', min: -1, max: 1, step: 0.02 }),
    directField({ id: 'tint', label: 'Tint', control: 'colour' }),
  ]),
  stageDefinition('sunRays', 'Sun rays', { intensity: 0.25, spread: 0.8 }, [
    directField({ id: 'intensity', label: 'Intensity', control: 'slider', min: 0, max: 4, step: 0.05 }),
    directField({ id: 'spread', label: 'Spread', control: 'slider', min: 0, max: 1, step: 0.02 }),
  ]),
  stageDefinition('glare', 'Glare', { streaks: 0.3, count: 4, angle: 0, fogGlow: 0.15, threshold: 1, size: 0.15 }, [
    directField({ id: 'streaks', label: 'Streaks', control: 'slider', min: 0, max: 1, step: 0.02 }),
    directField({ id: 'count', label: 'Arms', control: 'number', min: 1, max: 8, step: 1, integer: true }),
    directField({ id: 'angle', label: 'Angle', control: 'slider', unit: '°', min: -360, max: 360, step: 1 }),
    directField({ id: 'fogGlow', label: 'Fog glow', control: 'slider', min: 0, max: 1, step: 0.02 }),
    directField({ id: 'threshold', label: 'Threshold', control: 'number', min: 0, max: 10, step: 0.05 }),
    directField({ id: 'size', label: 'Size', control: 'slider', min: 0.01, max: 1, step: 0.01 }),
  ]),
  stageDefinition('lensDistortion', 'Lens distortion', { distortion: 0.05, dispersion: 0.1 }, [
    directField({ id: 'distortion', label: 'Distortion', control: 'slider', min: -1, max: 1, step: 0.02 }),
    directField({ id: 'dispersion', label: 'Dispersion', control: 'slider', min: 0, max: 1, step: 0.02 }),
  ]),
  stageDefinition('stylize', 'Stylize', { sharpen: 0.35 }, [
    directField({ id: 'sharpen', label: 'Sharpen', control: 'slider', min: 0, max: 2, step: 0.05, fallback: 0 }),
    directField({ id: 'kuwahara', label: 'Kuwahara', control: 'number', min: 0, max: 8, step: 1, integer: true, fallback: 0 }),
    directField({ id: 'posterize', label: 'Posterize', control: 'number', min: 0, max: 256, step: 1, integer: true, fallback: 0 }),
    directField({ id: 'pixelate', label: 'Pixelate', control: 'number', min: 0, max: 64, step: 1, integer: true, fallback: 0 }),
  ]),
  stageDefinition('composite', 'Composite', { background: { color: [0.05, 0.08, 0.14] } }, [
    Object.freeze({
      id: 'backgroundColor',
      label: 'Backdrop',
      control: 'colour',
      read: stage => stage.background.color ?? stage.background.top,
      write: (stage, value) => ({ ...stage, background: { color: value } }),
    }),
    Object.freeze({
      id: 'keyMode',
      label: 'Key mode',
      control: 'select',
      choices: COMPOSITE_KEY_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })),
      read: compositeKeyMode,
      write: compositeWithKeyMode,
    }),
    compositeKeyField({ id: 'chromaColor', mode: 'chroma', subKey: 'color', label: 'Chroma color', control: 'colour', fallback: [0, 0.8, 0] }),
    compositeKeyField({ id: 'chromaTolerance', mode: 'chroma', subKey: 'tolerance', label: 'Tolerance', control: 'slider', min: 0, max: 1, step: 0.02, fallback: 0.3 }),
    compositeKeyField({ id: 'chromaSoftness', mode: 'chroma', subKey: 'softness', label: 'Softness', control: 'slider', min: 0, max: 1, step: 0.02, fallback: 0.1 }),
    compositeKeyField({ id: 'lumaLow', mode: 'luma', subKey: 'low', label: 'Luma low', control: 'number', min: 0, max: 9.9, step: 0.05, fallback: 0 }),
    compositeKeyField({ id: 'lumaHigh', mode: 'luma', subKey: 'high', label: 'Luma high', control: 'number', min: 0.05, max: 10, step: 0.05, fallback: 0.5 }),
    compositeKeyField({ id: 'lumaInvert', mode: 'luma', subKey: 'invert', label: 'Invert key', control: 'toggle', fallback: false }),
  ]),
  stageDefinition('localToneMapping', 'Local tone map', { strength: 0.4, highlightContrast: 0.6, shadowContrast: 0.6, detail: 1, blurRadius: 0.08, midtoneRange: 1.5 }, [
    directField({ id: 'strength', label: 'Strength', control: 'slider', min: 0, max: 1, step: 0.02 }),
    directField({ id: 'highlightContrast', label: 'Highlights', control: 'slider', min: 0, max: 1, step: 0.02 }),
    directField({ id: 'shadowContrast', label: 'Shadows', control: 'slider', min: 0, max: 1, step: 0.02 }),
    directField({ id: 'detail', label: 'Detail', control: 'slider', min: 0, max: 2, step: 0.05 }),
    directField({ id: 'blurRadius', label: 'Blur radius', control: 'slider', min: 0.01, max: 0.25, step: 0.01 }),
    directField({ id: 'midtoneRange', label: 'Midtone range', control: 'slider', min: 0, max: 4, step: 0.1 }),
  ]),
  stageDefinition('autoExposure', 'Auto exposure', { metering: 'average', key: 0.18, minimum: 0.25, maximum: 4, speed: 1.5 }, [
    directField({ id: 'metering', label: 'Metering', control: 'select', choices: METERING_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })) }),
    directField({ id: 'key', label: 'Target key', control: 'slider', min: 0.01, max: 1, step: 0.01 }),
    directField({ id: 'minimum', label: 'Min exposure', control: 'number', min: 0.01, max: 16, step: 0.05 }),
    directField({ id: 'maximum', label: 'Max exposure', control: 'number', min: 0.01, max: 16, step: 0.1 }),
    directField({ id: 'speed', label: 'Speed', control: 'number', min: 0.01, max: 100, step: 0.1 }),
  ]),
  stageDefinition('distortion', 'Air distortion', [defaultRingDistortion()], [
    Object.freeze({
      id: 'shape',
      label: 'Shape',
      control: 'select',
      choices: DISTORTION_SHAPES.map(shape => ({ value: shape, label: choiceDisplayLabel(shape) })),
      read: stage => stage[0].shape,
      write: (stage, value) => {
        const current = stage[0];
        const next = value === 'haze'
          ? { ...defaultHazeDistortion(), centre: current.centre, time: current.time }
          : { ...defaultRingDistortion(), centre: current.centre, time: current.time };
        return replaceFirstSource(stage, next);
      },
    }),
    firstSourceField({ id: 'centre', label: 'Centre', control: 'vector', min: -1e5, max: 1e5, step: 0.1 }),
    firstSourceField({ id: 'strength', label: 'Strength', control: 'slider', min: 0, max: 1, step: 0.02 }),
    firstSourceField({ id: 'speed', label: 'Ring speed', control: 'number', min: 0, max: 10000, step: 1, visibleShape: 'ring', fallback: 40 }),
    firstSourceField({ id: 'thickness', label: 'Thickness', control: 'number', min: 0.01, max: 1000, step: 0.1, visibleShape: 'ring', fallback: 1.5 }),
    firstSourceField({ id: 'region', label: 'Haze region', control: 'select', choices: HAZE_REGIONS.map(region => ({ value: region, label: choiceDisplayLabel(region) })), visibleShape: 'haze', fallback: 'box' }),
    firstSourceField({ id: 'size', label: 'Haze size', control: 'vector', min: 0.01, max: 1000, step: 0.1, visibleShape: 'haze', fallback: [2, 2, 2] }),
    firstSourceField({ id: 'noiseScale', label: 'Noise scale', control: 'number', min: 0.01, max: 100, step: 0.1, visibleShape: 'haze', fallback: 1.5 }),
  ]),
  stageDefinition('flash', 'Air flash', [defaultFlashSource()], [
    firstSourceField({ id: 'centre', label: 'Centre', control: 'vector', min: -1e5, max: 1e5, step: 0.1 }),
    firstSourceField({ id: 'intensity', label: 'Intensity', control: 'number', min: 0, max: 1000, step: 0.25 }),
    firstSourceField({ id: 'color', label: 'Color', control: 'colour' }),
    firstSourceField({ id: 'radius', label: 'Radius', control: 'number', min: 0.01, max: 1e5, step: 1 }),
    firstSourceField({ id: 'attack', label: 'Attack', control: 'number', min: 0, max: 60, step: 0.01 }),
    firstSourceField({ id: 'decay', label: 'Decay', control: 'number', min: 0.01, max: 60, step: 0.05 }),
    firstSourceField({ id: 'ambient', label: 'Ambient', control: 'slider', min: 0, max: 0.5, step: 0.02 }),
  ]),
]);

/** Declarative schema for Line Art (environment.lines in src/line-art.js). */
export const LINE_ART_FIELD_DEFINITIONS = Object.freeze([
  directField({ id: 'width', label: 'Width', control: 'slider', unit: 'px', min: 0.25, max: 16, step: 0.25 }),
  directField({ id: 'color', label: 'Color', control: 'colour' }),
  directField({ id: 'boundaries', label: 'Boundaries', control: 'toggle' }),
  directField({ id: 'creaseAngle', label: 'Crease angle', control: 'slider', unit: '°', min: 0, max: 180, step: 1 }),
  directField({ id: 'depthJump', label: 'Depth jump', control: 'slider', min: 0, max: 10, step: 0.02 }),
  directField({ id: 'toon', label: 'Toon bands', control: 'number', min: 0, max: 8, step: 1, integer: true }),
  directField({ id: 'colorMode', label: 'Color mode', control: 'select', choices: LINE_COLOR_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })) }),
  directField({ id: 'darkenFactor', label: 'Darken factor', control: 'slider', min: 0, max: 1, step: 0.02, visibleWhen: lines => lines.colorMode === 'darken' }),
  directField({ id: 'silhouetteSide', label: 'Silhouette', control: 'select', choices: LINE_SILHOUETTE_SIDES.map(side => ({ value: side, label: choiceDisplayLabel(side) })) }),
  directField({ id: 'convexHighlight', label: 'Convex lift', control: 'slider', min: 0, max: 4, step: 0.05 }),
]);

/** Default environment.lines object when enabling Line Art. */
export function defaultLineArtConfig() {
  return { ...LINE_ART_DEFAULTS, color: [...LINE_ART_DEFAULTS.color] };
}

/** Classifies `environment.look` for the .cube LUT selector: bundled name, custom 64-hex ID, or null. */
export function activeCubeLutSelection(environment = {}) {
  const look = environment?.look;
  if (typeof look !== 'string') {
    return { choice: '', customId: '' };
  }
  if (BUNDLED_CUBE_LOOK_NAMES.includes(look)) {
    return { choice: look, customId: '' };
  }
  if (CATALOG_FILE_ID.test(look)) {
    return { choice: CUSTOM_LUT_VALUE, customId: look };
  }
  return { choice: '', customId: '' };
}

/** Validates a custom .cube LUT catalog ID (64 lowercase hex characters). */
export function normalizeCubeLutId(rawText) {
  const trimmed = String(rawText ?? '').trim().toLowerCase();
  if (trimmed === '') {
    return null;
  }
  if (!CATALOG_FILE_ID.test(trimmed)) {
    throw new RangeError('Custom .cube LUT ID must be 64 hexadecimal characters from the asset catalog.');
  }
  return trimmed;
}

/**
 * Builds the Post stages, Line Art, and .cube LUT panel for Studio's Effects tab.
 * Each of the 11 post-steps.js stages and Line Art is a compact toggleable collapsible card.
 */
export function createPostStepsPanel({
  documentReference,
  controller,
  announce = () => {},
  builders,
  groups = null,
  prepareRecipe = null,
}) {
  const { createElement, createIcon, createVectorRow } = builders;
  const openState = new Map();

  function isGroupOpen(groupId, defaultOpen = false) {
    if (groups) {
      return groups.isOpen(groupId, defaultOpen);
    }
    return openState.has(groupId) ? openState.get(groupId) : defaultOpen;
  }

  function setGroupOpen(groupId, open) {
    if (groups) {
      groups.setOpen(groupId, open);
    } else {
      openState.set(groupId, open);
    }
  }

  function runWithPreparation(preparationPatch, applyChange) {
    const run = () => {
      try {
        applyChange();
      } catch (error) {
        announce(error.message);
        sync();
      }
    };
    if (preparationPatch && prepareRecipe) {
      Promise.resolve(prepareRecipe(preparationPatch)).then(run).catch(error => {
        announce(error.message);
        sync();
      });
      return;
    }
    run();
  }

  function buildLine(label, ...controls) {
    const head = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-prop-head' },
      createElement(documentReference, 'span', { className: 'crucible-studio-prop-label', textContent: label, title: label }),
    );
    return createElement(documentReference, 'div', { className: 'crucible-studio-prop' }, head, ...controls);
  }

  function buildFieldControl(field, accessiblePrefix, onCommit) {
    const accessibleName = `${accessiblePrefix} ${field.label}`;
    if (field.control === 'slider') {
      const output = createElement(documentReference, 'output');
      const input = createElement(documentReference, 'input', {
        type: 'range',
        min: String(field.min),
        max: String(field.max),
        step: String(field.step),
        value: String(field.min),
        attributes: { 'aria-label': accessibleName },
      });
      input.addEventListener('input', () => {
        const value = Number(input.value);
        output.textContent = formatPropertyNumber(value);
        onCommit(value);
      });
      const unitMark = createElement(documentReference, 'span', { className: 'crucible-studio-prop-unit', textContent: field.unit ?? '', attributes: { 'aria-hidden': 'true' } });
      const container = buildLine(field.label, input, output, unitMark);
      container.dataset.control = 'slider';
      return {
        container,
        setValue: value => {
          input.value = String(value);
          output.textContent = formatPropertyNumber(value);
        },
        setDisabled: disabled => {
          input.disabled = disabled;
        },
      };
    }
    if (field.control === 'number') {
      const input = createElement(documentReference, 'input', {
        type: 'number',
        min: String(field.min),
        max: String(field.max),
        step: String(field.step),
        attributes: { 'aria-label': accessibleName },
      });
      input.addEventListener('change', () => {
        const parsed = Number(input.value);
        if (input.value.trim() !== '' && Number.isFinite(parsed)) {
          onCommit(field.integer ? Math.round(parsed) : parsed);
        } else {
          sync();
        }
      });
      const unitMark = createElement(documentReference, 'span', { className: 'crucible-studio-prop-unit', textContent: field.unit ?? '', attributes: { 'aria-hidden': 'true' } });
      return {
        container: buildLine(field.label, input, unitMark),
        setValue: value => {
          input.value = formatPropertyNumber(value);
        },
        setDisabled: disabled => {
          input.disabled = disabled;
        },
      };
    }
    if (field.control === 'colour') {
      const input = createElement(documentReference, 'input', {
        type: 'color',
        value: '#ffffff',
        attributes: { 'aria-label': accessibleName },
      });
      input.addEventListener('input', () => onCommit(hexToLinearRgb(input.value)));
      return {
        container: buildLine(field.label, input),
        setValue: value => {
          input.value = linearRgbToHex(value);
        },
        setDisabled: disabled => {
          input.disabled = disabled;
        },
      };
    }
    if (field.control === 'toggle') {
      const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
      const button = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-switch',
        attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': accessibleName },
      }, knob);
      button.addEventListener('click', () => onCommit(button.getAttribute('aria-checked') !== 'true'));
      return {
        container: buildLine(field.label, button),
        setValue: value => button.setAttribute('aria-checked', value ? 'true' : 'false'),
        setDisabled: disabled => {
          button.disabled = disabled;
          button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        },
      };
    }
    if (field.control === 'select') {
      const select = createElement(documentReference, 'select', { attributes: { 'aria-label': accessibleName } });
      select.append(...field.choices.map(choice => createElement(documentReference, 'option', { value: choice.value, textContent: choice.label })));
      select.addEventListener('change', () => onCommit(select.value));
      return {
        container: buildLine(field.label, select),
        setValue: value => {
          select.value = value;
        },
        setDisabled: disabled => {
          select.disabled = disabled;
        },
      };
    }
    const vectorRow = createVectorRow(documentReference, field.label, values => onCommit(values), {
      axisNames: field.axisNames ?? ['x', 'y', 'z'],
      accessibleTitle: accessibleName,
      onGestureStart: () => controller.beginUndoGroup?.(),
      onGestureEnd: () => controller.endUndoGroup?.(),
    });
    return {
      container: vectorRow.container,
      setValue: values => vectorRow.setValues(values, 1000),
      setDisabled: vectorRow.setDisabled,
    };
  }

  function buildStageCard({ id, label, fields, readSource, isEnabled, onToggle, onWrite }) {
    const groupKey = `postStage.${id}`;
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const stageIcon = createIcon(documentReference, POST_STAGE_ICONS[id]);
    stageIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-post-stage-icon');
    const toggleOpenButton = createElement(
      documentReference,
      'button',
      { type: 'button', className: 'crucible-studio-post-card-toggle', attributes: { 'aria-expanded': 'false' } },
      chevron,
      stageIcon,
      createElement(documentReference, 'span', { textContent: label }),
    );
    const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
    const enableSwitch = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-switch',
      attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': `Enable ${label}` },
    }, knob);
    const head = createElement(documentReference, 'div', { className: 'crucible-studio-post-card-head' }, toggleOpenButton, enableSwitch);

    const fieldControls = fields.map(field => {
      const control = buildFieldControl(field, label, nextValue => {
        onWrite(() => field.write(readSource(), nextValue));
      });
      control.container.dataset.postField = field.id;
      return { field, ...control };
    });
    const body = createElement(documentReference, 'div', { className: 'crucible-studio-post-card-body', hidden: true }, ...fieldControls.map(item => item.container));
    const card = createElement(documentReference, 'div', { className: 'crucible-studio-post-card', dataset: { postStage: id, active: 'false', open: 'false' } }, head, body);

    function showOpen(open) {
      card.dataset.open = open ? 'true' : 'false';
      toggleOpenButton.setAttribute('aria-expanded', open ? 'true' : 'false');
      body.hidden = !open;
    }

    toggleOpenButton.addEventListener('click', () => {
      const nextOpen = card.dataset.open !== 'true';
      setGroupOpen(groupKey, nextOpen);
      showOpen(nextOpen);
    });

    enableSwitch.addEventListener('click', () => {
      const nextEnabled = enableSwitch.getAttribute('aria-checked') !== 'true';
      setGroupOpen(groupKey, nextEnabled);
      showOpen(nextEnabled);
      onToggle(nextEnabled);
    });

    showOpen(isGroupOpen(groupKey));

    return {
      card,
      sync() {
        const active = isEnabled();
        card.dataset.active = active ? 'true' : 'false';
        enableSwitch.setAttribute('aria-checked', active ? 'true' : 'false');
        showOpen(isGroupOpen(groupKey, active));
        const source = readSource();
        for (const item of fieldControls) {
          item.container.hidden = item.field.visibleWhen ? !item.field.visibleWhen(source) : false;
          item.setDisabled(!active);
          item.setValue(item.field.read(source));
        }
      },
    };
  }

  // .cube LUT selector (bundled + custom 64-hex catalog ID)
  const lutSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Cube LUT' } },
    createElement(documentReference, 'option', { value: '', textContent: 'None' }),
    ...BUNDLED_CUBE_LOOK_NAMES.map(name => createElement(documentReference, 'option', { value: name, textContent: choiceDisplayLabel(name) })),
    createElement(documentReference, 'option', { value: CUSTOM_LUT_VALUE, textContent: 'Custom .cube ID' }),
  );
  const customLutInput = createElement(documentReference, 'input', {
    type: 'text',
    placeholder: '64-hex catalog .cube ID',
    attributes: { 'aria-label': 'Custom cube LUT ID' },
  });
  const customLutRow = buildLine('Custom LUT', customLutInput);
  customLutRow.hidden = true;

  function applyCubeLut(lookValue) {
    const patch = { environment: { look: lookValue } };
    runWithPreparation(lookValue ? patch : null, () => {
      controller.updateLook(patch);
      announce(lookValue ? `Applied ${choiceDisplayLabel(lookValue)} LUT` : 'Cleared cube LUT');
    });
  }

  lutSelect.addEventListener('change', () => {
    const chosen = lutSelect.value;
    if (chosen === CUSTOM_LUT_VALUE) {
      customLutRow.hidden = false;
      return;
    }
    customLutRow.hidden = true;
    applyCubeLut(chosen === '' ? null : chosen);
  });

  customLutInput.addEventListener('change', () => {
    try {
      const normalized = normalizeCubeLutId(customLutInput.value);
      applyCubeLut(normalized);
    } catch (error) {
      announce(error.message);
      sync();
    }
  });

  const lutSection = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-post-lut', dataset: { postLut: 'true' } },
    buildLine('Cube LUT', lutSelect),
    customLutRow,
  );

  const stageCards = POST_STAGE_DEFINITIONS.map(definition => buildStageCard({
    id: definition.id,
    label: definition.label,
    fields: definition.fields,
    readSource: () => controller.exportRecipe().effects?.[definition.id] ?? definition.defaultValue(),
    isEnabled: () => controller.exportRecipe().effects?.[definition.id] !== undefined,
    onToggle: enabled => {
      const value = enabled ? definition.defaultValue() : null;
      const patch = { effects: { [definition.id]: value } };
      runWithPreparation(enabled ? patch : null, () => {
        controller.updateLook(patch);
        announce(`${definition.label} ${enabled ? 'enabled' : 'disabled'}`);
      });
    },
    onWrite: buildNextStageValue => {
      const previewPatch = { effects: { [definition.id]: definition.defaultValue() } };
      runWithPreparation(previewPatch, () => {
        controller.updateLook({ effects: { [definition.id]: buildNextStageValue() } });
      });
    },
  }));

  const lineArtCard = buildStageCard({
    id: 'lineArt',
    label: 'Line art',
    fields: LINE_ART_FIELD_DEFINITIONS,
    readSource: () => controller.exportRecipe().environment?.lines ?? defaultLineArtConfig(),
    isEnabled: () => Boolean(controller.exportRecipe().environment?.lines),
    onToggle: enabled => {
      const value = enabled ? defaultLineArtConfig() : null;
      const patch = { environment: { lines: value } };
      runWithPreparation(enabled ? patch : null, () => {
        controller.updateLook(patch);
        announce(`Line art ${enabled ? 'enabled' : 'disabled'}`);
      });
    },
    onWrite: buildNextLinesValue => {
      const previewPatch = { environment: { lines: defaultLineArtConfig() } };
      runWithPreparation(previewPatch, () => {
        controller.updateLook({ environment: { lines: buildNextLinesValue() } });
      });
    },
  });

  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-post-steps', dataset: { postStepsPanel: 'true' } },
    lutSection,
    createElement(documentReference, 'p', { className: 'crucible-studio-post-group-title', textContent: 'Post stages and line art' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-post-cards' }, ...stageCards.map(item => item.card), lineArtCard.card),
  );

  function sync() {
    const recipe = controller.exportRecipe();
    const lutState = activeCubeLutSelection(recipe.environment);
    lutSelect.value = lutState.choice;
    customLutRow.hidden = lutState.choice !== CUSTOM_LUT_VALUE;
    customLutInput.value = lutState.customId;
    for (const card of stageCards) {
      card.sync();
    }
    lineArtCard.sync();
  }

  return { element, sync };
}
