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
  display: flex;
  flex: 1 1 auto;
  align-items: center;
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

/** Declarative schema for all 11 stages of src/post-steps.js. */
export const POST_STAGE_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'colorBalance',
    label: 'Color balance',
    defaultValue: () => ({ lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] }),
    fields: Object.freeze([
      Object.freeze({ id: 'lift', label: 'Lift', control: 'vector', min: -1, max: 1, step: 0.02, read: stage => stage.lift, write: (stage, value) => ({ ...stage, lift: value }) }),
      Object.freeze({ id: 'gamma', label: 'Gamma', control: 'vector', min: 0.1, max: 4, step: 0.02, read: stage => stage.gamma, write: (stage, value) => ({ ...stage, gamma: value }) }),
      Object.freeze({ id: 'gain', label: 'Gain', control: 'vector', min: 0, max: 4, step: 0.02, read: stage => stage.gain, write: (stage, value) => ({ ...stage, gain: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'colorCorrection',
    label: 'Color correction',
    defaultValue: () => ({ brightness: 0, contrast: 0, saturation: 0, tint: [1, 1, 1] }),
    fields: Object.freeze([
      Object.freeze({ id: 'brightness', label: 'Brightness', control: 'slider', min: -1, max: 1, step: 0.02, read: stage => stage.brightness, write: (stage, value) => ({ ...stage, brightness: value }) }),
      Object.freeze({ id: 'contrast', label: 'Contrast', control: 'slider', min: -1, max: 1, step: 0.02, read: stage => stage.contrast, write: (stage, value) => ({ ...stage, contrast: value }) }),
      Object.freeze({ id: 'saturation', label: 'Saturation', control: 'slider', min: -1, max: 1, step: 0.02, read: stage => stage.saturation, write: (stage, value) => ({ ...stage, saturation: value }) }),
      Object.freeze({ id: 'tint', label: 'Tint', control: 'colour', read: stage => stage.tint, write: (stage, value) => ({ ...stage, tint: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'sunRays',
    label: 'Sun rays',
    defaultValue: () => ({ intensity: 0.25, spread: 0.8 }),
    fields: Object.freeze([
      Object.freeze({ id: 'intensity', label: 'Intensity', control: 'slider', min: 0, max: 4, step: 0.05, read: stage => stage.intensity, write: (stage, value) => ({ ...stage, intensity: value }) }),
      Object.freeze({ id: 'spread', label: 'Spread', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.spread, write: (stage, value) => ({ ...stage, spread: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'glare',
    label: 'Glare',
    defaultValue: () => ({ streaks: 0.3, count: 4, angle: 0, fogGlow: 0.15, threshold: 1, size: 0.15 }),
    fields: Object.freeze([
      Object.freeze({ id: 'streaks', label: 'Streaks', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.streaks, write: (stage, value) => ({ ...stage, streaks: value }) }),
      Object.freeze({ id: 'count', label: 'Arms', control: 'number', min: 1, max: 8, step: 1, integer: true, read: stage => stage.count, write: (stage, value) => ({ ...stage, count: Math.round(value) }) }),
      Object.freeze({ id: 'angle', label: 'Angle', control: 'slider', unit: '°', min: -360, max: 360, step: 1, read: stage => stage.angle, write: (stage, value) => ({ ...stage, angle: value }) }),
      Object.freeze({ id: 'fogGlow', label: 'Fog glow', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.fogGlow, write: (stage, value) => ({ ...stage, fogGlow: value }) }),
      Object.freeze({ id: 'threshold', label: 'Threshold', control: 'number', min: 0, max: 10, step: 0.05, read: stage => stage.threshold, write: (stage, value) => ({ ...stage, threshold: value }) }),
      Object.freeze({ id: 'size', label: 'Size', control: 'slider', min: 0.01, max: 1, step: 0.01, read: stage => stage.size, write: (stage, value) => ({ ...stage, size: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'lensDistortion',
    label: 'Lens distortion',
    defaultValue: () => ({ distortion: 0.05, dispersion: 0.1 }),
    fields: Object.freeze([
      Object.freeze({ id: 'distortion', label: 'Distortion', control: 'slider', min: -1, max: 1, step: 0.02, read: stage => stage.distortion, write: (stage, value) => ({ ...stage, distortion: value }) }),
      Object.freeze({ id: 'dispersion', label: 'Dispersion', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.dispersion, write: (stage, value) => ({ ...stage, dispersion: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'stylize',
    label: 'Stylize',
    defaultValue: () => ({ sharpen: 0.35 }),
    fields: Object.freeze([
      Object.freeze({ id: 'sharpen', label: 'Sharpen', control: 'slider', min: 0, max: 2, step: 0.05, read: stage => stage.sharpen ?? 0, write: (stage, value) => ({ ...stage, sharpen: value }) }),
      Object.freeze({ id: 'kuwahara', label: 'Kuwahara', control: 'number', min: 0, max: 8, step: 1, integer: true, read: stage => stage.kuwahara ?? 0, write: (stage, value) => ({ ...stage, kuwahara: Math.round(value) }) }),
      Object.freeze({ id: 'posterize', label: 'Posterize', control: 'number', min: 0, max: 256, step: 1, integer: true, read: stage => stage.posterize ?? 0, write: (stage, value) => ({ ...stage, posterize: Math.round(value) }) }),
      Object.freeze({ id: 'pixelate', label: 'Pixelate', control: 'number', min: 0, max: 64, step: 1, integer: true, read: stage => stage.pixelate ?? 0, write: (stage, value) => ({ ...stage, pixelate: Math.round(value) }) }),
    ]),
  }),
  Object.freeze({
    id: 'composite',
    label: 'Composite',
    defaultValue: () => ({ background: { color: [0.05, 0.08, 0.14] } }),
    fields: Object.freeze([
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
      Object.freeze({
        id: 'chromaColor',
        label: 'Chroma color',
        control: 'colour',
        visibleWhen: stage => compositeKeyMode(stage) === 'chroma',
        read: stage => stage.key?.chroma?.color ?? [0, 0.8, 0],
        write: (stage, value) => ({ ...stage, key: { chroma: { ...stage.key.chroma, color: value } } }),
      }),
      Object.freeze({
        id: 'chromaTolerance',
        label: 'Tolerance',
        control: 'slider',
        min: 0, max: 1, step: 0.02,
        visibleWhen: stage => compositeKeyMode(stage) === 'chroma',
        read: stage => stage.key?.chroma?.tolerance ?? 0.3,
        write: (stage, value) => ({ ...stage, key: { chroma: { ...stage.key.chroma, tolerance: value } } }),
      }),
      Object.freeze({
        id: 'chromaSoftness',
        label: 'Softness',
        control: 'slider',
        min: 0, max: 1, step: 0.02,
        visibleWhen: stage => compositeKeyMode(stage) === 'chroma',
        read: stage => stage.key?.chroma?.softness ?? 0.1,
        write: (stage, value) => ({ ...stage, key: { chroma: { ...stage.key.chroma, softness: value } } }),
      }),
      Object.freeze({
        id: 'lumaLow',
        label: 'Luma low',
        control: 'number',
        min: 0, max: 9.9, step: 0.05,
        visibleWhen: stage => compositeKeyMode(stage) === 'luma',
        read: stage => stage.key?.luma?.low ?? 0,
        write: (stage, value) => ({ ...stage, key: { luma: { ...stage.key.luma, low: value } } }),
      }),
      Object.freeze({
        id: 'lumaHigh',
        label: 'Luma high',
        control: 'number',
        min: 0.05, max: 10, step: 0.05,
        visibleWhen: stage => compositeKeyMode(stage) === 'luma',
        read: stage => stage.key?.luma?.high ?? 0.5,
        write: (stage, value) => ({ ...stage, key: { luma: { ...stage.key.luma, high: value } } }),
      }),
      Object.freeze({
        id: 'lumaInvert',
        label: 'Invert key',
        control: 'toggle',
        visibleWhen: stage => compositeKeyMode(stage) === 'luma',
        read: stage => stage.key?.luma?.invert === true,
        write: (stage, value) => ({ ...stage, key: { luma: { ...stage.key.luma, invert: value } } }),
      }),
    ]),
  }),
  Object.freeze({
    id: 'localToneMapping',
    label: 'Local tone map',
    defaultValue: () => ({ strength: 0.4, highlightContrast: 0.6, shadowContrast: 0.6, detail: 1, blurRadius: 0.08, midtoneRange: 1.5 }),
    fields: Object.freeze([
      Object.freeze({ id: 'strength', label: 'Strength', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.strength, write: (stage, value) => ({ ...stage, strength: value }) }),
      Object.freeze({ id: 'highlightContrast', label: 'Highlights', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.highlightContrast, write: (stage, value) => ({ ...stage, highlightContrast: value }) }),
      Object.freeze({ id: 'shadowContrast', label: 'Shadows', control: 'slider', min: 0, max: 1, step: 0.02, read: stage => stage.shadowContrast, write: (stage, value) => ({ ...stage, shadowContrast: value }) }),
      Object.freeze({ id: 'detail', label: 'Detail', control: 'slider', min: 0, max: 2, step: 0.05, read: stage => stage.detail, write: (stage, value) => ({ ...stage, detail: value }) }),
      Object.freeze({ id: 'blurRadius', label: 'Blur radius', control: 'slider', min: 0.01, max: 0.25, step: 0.01, read: stage => stage.blurRadius, write: (stage, value) => ({ ...stage, blurRadius: value }) }),
      Object.freeze({ id: 'midtoneRange', label: 'Midtone range', control: 'slider', min: 0, max: 4, step: 0.1, read: stage => stage.midtoneRange, write: (stage, value) => ({ ...stage, midtoneRange: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'autoExposure',
    label: 'Auto exposure',
    defaultValue: () => ({ metering: 'average', key: 0.18, minimum: 0.25, maximum: 4, speed: 1.5 }),
    fields: Object.freeze([
      Object.freeze({ id: 'metering', label: 'Metering', control: 'select', choices: METERING_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })), read: stage => stage.metering, write: (stage, value) => ({ ...stage, metering: value }) }),
      Object.freeze({ id: 'key', label: 'Target key', control: 'slider', min: 0.01, max: 1, step: 0.01, read: stage => stage.key, write: (stage, value) => ({ ...stage, key: value }) }),
      Object.freeze({ id: 'minimum', label: 'Min exposure', control: 'number', min: 0.01, max: 16, step: 0.05, read: stage => stage.minimum, write: (stage, value) => ({ ...stage, minimum: value }) }),
      Object.freeze({ id: 'maximum', label: 'Max exposure', control: 'number', min: 0.01, max: 16, step: 0.1, read: stage => stage.maximum, write: (stage, value) => ({ ...stage, maximum: value }) }),
      Object.freeze({ id: 'speed', label: 'Speed', control: 'number', min: 0.01, max: 100, step: 0.1, read: stage => stage.speed, write: (stage, value) => ({ ...stage, speed: value }) }),
    ]),
  }),
  Object.freeze({
    id: 'distortion',
    label: 'Air distortion',
    defaultValue: () => [defaultRingDistortion()],
    fields: Object.freeze([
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
      Object.freeze({
        id: 'centre',
        label: 'Centre',
        control: 'vector',
        min: -1e5, max: 1e5, step: 0.1,
        read: stage => stage[0].centre,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], centre: value }),
      }),
      Object.freeze({
        id: 'strength',
        label: 'Strength',
        control: 'slider',
        min: 0, max: 1, step: 0.02,
        read: stage => stage[0].strength,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], strength: value }),
      }),
      Object.freeze({
        id: 'speed',
        label: 'Ring speed',
        control: 'number',
        min: 0, max: 10000, step: 1,
        visibleWhen: stage => stage[0].shape === 'ring',
        read: stage => stage[0].speed ?? 40,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], speed: value }),
      }),
      Object.freeze({
        id: 'thickness',
        label: 'Thickness',
        control: 'number',
        min: 0.01, max: 1000, step: 0.1,
        visibleWhen: stage => stage[0].shape === 'ring',
        read: stage => stage[0].thickness ?? 1.5,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], thickness: value }),
      }),
      Object.freeze({
        id: 'region',
        label: 'Haze region',
        control: 'select',
        choices: HAZE_REGIONS.map(region => ({ value: region, label: choiceDisplayLabel(region) })),
        visibleWhen: stage => stage[0].shape === 'haze',
        read: stage => stage[0].region ?? 'box',
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], region: value }),
      }),
      Object.freeze({
        id: 'size',
        label: 'Haze size',
        control: 'vector',
        min: 0.01, max: 1000, step: 0.1,
        visibleWhen: stage => stage[0].shape === 'haze',
        read: stage => stage[0].size ?? [2, 2, 2],
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], size: value }),
      }),
      Object.freeze({
        id: 'noiseScale',
        label: 'Noise scale',
        control: 'number',
        min: 0.01, max: 100, step: 0.1,
        visibleWhen: stage => stage[0].shape === 'haze',
        read: stage => stage[0].noiseScale ?? 1.5,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], noiseScale: value }),
      }),
    ]),
  }),
  Object.freeze({
    id: 'flash',
    label: 'Air flash',
    defaultValue: () => [defaultFlashSource()],
    fields: Object.freeze([
      Object.freeze({
        id: 'centre',
        label: 'Centre',
        control: 'vector',
        min: -1e5, max: 1e5, step: 0.1,
        read: stage => stage[0].centre,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], centre: value }),
      }),
      Object.freeze({
        id: 'intensity',
        label: 'Intensity',
        control: 'number',
        min: 0, max: 1000, step: 0.25,
        read: stage => stage[0].intensity,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], intensity: value }),
      }),
      Object.freeze({
        id: 'color',
        label: 'Color',
        control: 'colour',
        read: stage => stage[0].color,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], color: value }),
      }),
      Object.freeze({
        id: 'radius',
        label: 'Radius',
        control: 'number',
        min: 0.01, max: 1e5, step: 1,
        read: stage => stage[0].radius,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], radius: value }),
      }),
      Object.freeze({
        id: 'attack',
        label: 'Attack',
        control: 'number',
        min: 0, max: 60, step: 0.01,
        read: stage => stage[0].attack,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], attack: value }),
      }),
      Object.freeze({
        id: 'decay',
        label: 'Decay',
        control: 'number',
        min: 0.01, max: 60, step: 0.05,
        read: stage => stage[0].decay,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], decay: value }),
      }),
      Object.freeze({
        id: 'ambient',
        label: 'Ambient',
        control: 'slider',
        min: 0, max: 0.5, step: 0.02,
        read: stage => stage[0].ambient,
        write: (stage, value) => replaceFirstSource(stage, { ...stage[0], ambient: value }),
      }),
    ]),
  }),
]);

/** Declarative schema for Line Art (environment.lines in src/line-art.js). */
export const LINE_ART_FIELD_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'width', label: 'Width', control: 'slider', unit: 'px', min: 0.25, max: 16, step: 0.25, read: lines => lines.width, write: (lines, value) => ({ ...lines, width: value }) }),
  Object.freeze({ id: 'color', label: 'Color', control: 'colour', read: lines => lines.color, write: (lines, value) => ({ ...lines, color: value }) }),
  Object.freeze({ id: 'boundaries', label: 'Boundaries', control: 'toggle', read: lines => lines.boundaries, write: (lines, value) => ({ ...lines, boundaries: value }) }),
  Object.freeze({ id: 'creaseAngle', label: 'Crease angle', control: 'slider', unit: '°', min: 0, max: 180, step: 1, read: lines => lines.creaseAngle, write: (lines, value) => ({ ...lines, creaseAngle: value }) }),
  Object.freeze({ id: 'depthJump', label: 'Depth jump', control: 'slider', min: 0, max: 10, step: 0.02, read: lines => lines.depthJump, write: (lines, value) => ({ ...lines, depthJump: value }) }),
  Object.freeze({ id: 'toon', label: 'Toon bands', control: 'number', min: 0, max: 8, step: 1, integer: true, read: lines => lines.toon, write: (lines, value) => ({ ...lines, toon: Math.round(value) }) }),
  Object.freeze({ id: 'colorMode', label: 'Color mode', control: 'select', choices: LINE_COLOR_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })), read: lines => lines.colorMode, write: (lines, value) => ({ ...lines, colorMode: value }) }),
  Object.freeze({ id: 'darkenFactor', label: 'Darken factor', control: 'slider', min: 0, max: 1, step: 0.02, visibleWhen: lines => lines.colorMode === 'darken', read: lines => lines.darkenFactor, write: (lines, value) => ({ ...lines, darkenFactor: value }) }),
  Object.freeze({ id: 'silhouetteSide', label: 'Silhouette', control: 'select', choices: LINE_SILHOUETTE_SIDES.map(side => ({ value: side, label: choiceDisplayLabel(side) })), read: lines => lines.silhouetteSide, write: (lines, value) => ({ ...lines, silhouetteSide: value }) }),
  Object.freeze({ id: 'convexHighlight', label: 'Convex lift', control: 'slider', min: 0, max: 4, step: 0.05, read: lines => lines.convexHighlight, write: (lines, value) => ({ ...lines, convexHighlight: value }) }),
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

  function isGroupOpen(groupId) {
    if (groups) {
      return groups.isOpen(groupId, false);
    }
    return openState.get(groupId) ?? false;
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
      axisNames: ['x', 'y', 'z'],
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
    const toggleOpenButton = createElement(
      documentReference,
      'button',
      { type: 'button', className: 'crucible-studio-post-card-toggle', attributes: { 'aria-expanded': 'false' } },
      chevron,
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
