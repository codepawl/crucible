import { numberInRange, groupOf, onlyKeys } from './post-fields.js';

// The pure half of automatic exposure (#2797): settings, the meter grid weights and the exposure maths. src/auto-exposure.js adds the
// WebGL2 meter and src/glaze-webgpu-auto-exposure.js the WebGPU one, so the WebGPU entry reads these without the GLSL and the GL helpers.

export const METERING_MODES = Object.freeze(['average', 'centre-weighted']);
export const METER_GRID = 16;
export const SAMPLES_PER_CELL_SIDE = 4;
export const CENTRE_SPREAD = 0.35;
export const MINIMUM_LUMINANCE = 0.0001;
export const LUMA_WEIGHTS = '0.2126, 0.7152, 0.0722';
const DEFAULTS = Object.freeze({ metering: 'average', key: 0.18, minimum: 0.25, maximum: 4, speed: 1.5 });

/** The autoExposure settings with defaults filled in; errors name the field and what to pass. */
export function resolveAutoExposure(input) {
  const group = groupOf(input, 'effects.autoExposure');
  onlyKeys(group, Object.keys(DEFAULTS), 'effects.autoExposure');
  const metering = group.metering ?? DEFAULTS.metering;
  if (!METERING_MODES.includes(metering)) {
    throw new TypeError(`effects.autoExposure.metering must be one of ${METERING_MODES.join(', ')}. Pass "average" to weigh the whole frame equally or "centre-weighted" to favour the middle.`);
  }
  const resolved = {
    metering,
    key: numberInRange(group.key, DEFAULTS.key, 0.01, 1, 'effects.autoExposure.key'),
    minimum: numberInRange(group.minimum, DEFAULTS.minimum, 0.01, 16, 'effects.autoExposure.minimum'),
    maximum: numberInRange(group.maximum, DEFAULTS.maximum, 0.01, 16, 'effects.autoExposure.maximum'),
    speed: numberInRange(group.speed, DEFAULTS.speed, 0.01, 100, 'effects.autoExposure.speed'),
  };
  if (resolved.minimum > resolved.maximum) {
    throw new RangeError(`effects.autoExposure.minimum (${resolved.minimum}) must not exceed maximum (${resolved.maximum}). Pass a minimum at or below the maximum, such as { "minimum": 0.25, "maximum": 4 }.`);
  }
  return resolved;
}

function gridWeight(metering, column, row) {
  if (metering === 'average') return 1;
  const offsetX = (column + 0.5) / METER_GRID - 0.5;
  const offsetY = (row + 0.5) / METER_GRID - 0.5;
  return Math.exp(-(offsetX * offsetX + offsetY * offsetY) / (2 * CENTRE_SPREAD * CENTRE_SPREAD));
}

/** The weighted log-average luminance of a METER_GRID x METER_GRID grid of mean log luminances (row major), as a luminance. */
export function meteredLuminance(logLuminances, metering) {
  if (logLuminances.length !== METER_GRID * METER_GRID) {
    throw new RangeError(`The meter grid holds ${METER_GRID * METER_GRID} values, got ${logLuminances.length}.`);
  }
  let weightedSum = 0;
  let totalWeight = 0;
  for (let row = 0; row < METER_GRID; row++) {
    for (let column = 0; column < METER_GRID; column++) {
      const weight = gridWeight(metering, column, row);
      weightedSum += weight * logLuminances[row * METER_GRID + column];
      totalWeight += weight;
    }
  }
  return Math.exp(weightedSum / totalWeight);
}

/** The exposure that brings a frame with this luminance at exposure 1 to the key, within the limits. */
export function targetExposure(luminanceAtUnitExposure, settings) {
  const wanted = settings.key / Math.max(luminanceAtUnitExposure, MINIMUM_LUMINANCE);
  return Math.min(settings.maximum, Math.max(settings.minimum, wanted));
}

/**
 * The exposure of the frame at `time`, adapted from `previous` ({ exposure, time }) toward `target`. The step is exponential in log
 * exposure with the elapsed frame time. A first frame, a repeated time or a seek back snaps to the target, so a still never depends
 * on what was drawn before it.
 */
export function adaptExposure(previous, target, time, speed) {
  const elapsed = previous ? time - previous.time : 0;
  if (!previous || !(elapsed > 0)) return target;
  const remaining = Math.exp(-speed * elapsed);
  return Math.exp(Math.log(target) + (Math.log(previous.exposure) - Math.log(target)) * remaining);
}
