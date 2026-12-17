import { LOOK_NAMES, VIEW_TRANSFORM_NAMES } from './view-transform-names.js';

// Display transforms and look LUTs as plain functions, shared by the path tracer, the tests and the GLSL in
// view-transform-shader.js (which prints the constants below, so the three cannot drift apart).
// - aces is the Narkowicz fit the rasterizer has always used, applied per channel.
// - agx is Blender 5.2's AgX (the sRGB view of its OCIO config: E-Gamut log2 between -12.47393 and 4.026069 EV, a per-channel
//   sigmoid, a 2.4 power, a matrix back to Rec.709) as a fit of AgX_Base_sRGB.cube, not the 57-point LUT itself. The
//   older Filament/three.js polynomial put 0.18 grey 0.04 above Blender (0.501 against 0.461).
// - neutral is the Khronos PBR Neutral tone mapper: base colours below 0.76 pass unchanged.
// - standard is Blender's Standard: the sRGB encoding of the clipped scene value, with no tone curve. A value above 1 clips.
// - filmic is the reference Filmic sRGB view at its base contrast (its Medium Contrast look gives the same values). It is one curve
//   applied to each channel on its own. The table below folds the log shaper, the 33-point cube (a per-channel curve up to about
//   16 in the largest channel) and the 4096-point 1D table into 49 samples read with linear interpolation. Above that the reference
//   desaturates a very bright channel toward white (a channel of 20 lifts the others by 0.03 encoded, of 50 by 0.21), which this
//   curve does not do: a lone channel above 16 stays pure.
// All five take linear sRGB and return display-linear sRGB in 0 to 1; the caller encodes with a power of 1 / 2.2.

const rowsToColumns = rows => rows[0].map((_, column) => rows.map(row => row[column]));

/**
 * Matrices as columns, as GLSL writes them. inset takes linear Rec.709 to the space the log and the sigmoid work in; outset
 * takes the linearised sigmoid output back to Rec.709. Rows sum to 1, so grey stays grey. Both were fitted to the LUT, and
 * the sigmoid to its grey diagonal. From the pivot (0.18 grey) it rises by scale * v / (1 + v ** power) ** (1 / power)
 * with v = slope * distance / scale, and falls the same way with the toe's own scale and power.
 */
export const AGX_CONSTANTS = Object.freeze({
  inset: rowsToColumns([[0.57215, 0.33216, 0.09569], [0.12368, 0.74091, 0.13541], [0.09814, 0.19729, 0.70457]]),
  outset: rowsToColumns([[1.84762, -0.70741, -0.14021], [-0.2341, 1.3225, -0.0884], [-0.19713, -0.30062, 1.49775]]),
  minimumEv: -12.47393,
  maximumEv: 4.026069,
  pivot: [0.60608, 0.48834],
  slope: 2.39013,
  toe: { scale: 0.56474, power: 1.50159 },
  shoulder: { scale: 0.70613, power: 1.53357 },
  encodingPower: 2.4,
});
/**
 * Filmic's output, sRGB encoded, at 49 even steps of the log position t = (log2(x) - minimumEv) / evRange, from 0 to lastPosition;
 * above lastPosition the curve is 1 (x above about 16). Sampled from filmic_desat_33.cube and filmic_to_0-70_1-03.spi1d of the reference colour configuration (bench/reference/view-transform-score.py).
 * Read with linear interpolation it is within 0.00043 of those files in encoded units.
 */
export const FILMIC_CONSTANTS = Object.freeze({
  minimumEv: -12.473931188,
  evRange: 25,
  lastPosition: 0.66,
  encodedSamples: Object.freeze([
    0.00001, 0.00126, 0.00274, 0.00448, 0.00653, 0.00895, 0.0118, 0.01514, 0.01907, 0.02368, 0.02908, 0.03539, 0.04277,
    0.05137, 0.06137, 0.07296, 0.08635, 0.10176, 0.11941, 0.13954, 0.16235, 0.18803, 0.21671, 0.24848, 0.28332, 0.32114,
    0.36172, 0.40471, 0.44964, 0.49596, 0.5424, 0.58878, 0.63444, 0.67869, 0.72091, 0.76057, 0.79727, 0.83072, 0.86079,
    0.88742, 0.91069, 0.93073, 0.94775, 0.96197, 0.97364, 0.98303, 0.9904, 0.99598, 1,
  ]),
});
export const NEUTRAL_CONSTANTS = Object.freeze({ startCompression: 0.8 - 0.04, desaturation: 0.15 });

function multiply(columns, vector) {
  const result = [0, 0, 0];
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) result[row] += columns[column][row] * vector[column];
  }
  return result;
}

const clampUnit = value => Math.min(1, Math.max(0, value));

/** The rasterizer's ACES fit for one channel. */
export function acesChannel(value) {
  const color = Math.max(value, 0);
  return clampUnit((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14));
}

function agxSigmoidSide(distance, side) {
  const scaled = distance / side.scale;
  return side.scale * scaled / (1 + scaled ** side.power) ** (1 / side.power);
}

function agxCurve(value) {
  const { pivot, slope, toe, shoulder } = AGX_CONSTANTS;
  const distance = slope * (value - pivot[0]);
  return pivot[1] + (distance >= 0 ? agxSigmoidSide(distance, shoulder) : -agxSigmoidSide(-distance, toe));
}

export function agxColor(rgb) {
  const { inset, outset, minimumEv, maximumEv, encodingPower } = AGX_CONSTANTS;
  const linear = multiply(inset, rgb).map(channel => {
    const logged = (Math.log2(Math.max(channel, 1e-10)) - minimumEv) / (maximumEv - minimumEv);
    return Math.max(0, agxCurve(clampUnit(logged))) ** encodingPower;
  });
  return multiply(outset, linear).map(clampUnit);
}

function srgbDecode(encoded) {
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
}

function filmicChannel(value) {
  const { minimumEv, evRange, lastPosition, encodedSamples } = FILMIC_CONSTANTS;
  const position = clampUnit((Math.log2(Math.max(value, 1e-10)) - minimumEv) / evRange) / lastPosition;
  if (position >= 1) return 1;
  const scaled = position * (encodedSamples.length - 1);
  const index = Math.floor(scaled);
  const encoded = encodedSamples[index] + (encodedSamples[index + 1] - encodedSamples[index]) * (scaled - index);
  return srgbDecode(encoded);
}

export function filmicColor(rgb) {
  return rgb.map(filmicChannel);
}

export function neutralColor(rgb) {
  const { startCompression, desaturation } = NEUTRAL_CONSTANTS;
  const lowest = Math.min(...rgb);
  const offset = lowest < 0.08 ? lowest - 6.25 * lowest * lowest : 0.04;
  const shifted = rgb.map(channel => channel - offset);
  const peak = Math.max(...shifted);
  if (peak < startCompression) return shifted.map(clampUnit);
  const distance = 1 - startCompression;
  const newPeak = 1 - distance * distance / (peak + distance - startCompression);
  const mix = 1 - 1 / (desaturation * (peak - newPeak) + 1);
  return shifted.map(channel => clampUnit(channel * newPeak / peak * (1 - mix) + newPeak * mix));
}

/** The sRGB transfer function of one linear channel clipped to 0 to 1 (IEC 61966-2-1). */
export function srgbEncode(value) {
  const color = clampUnit(value);
  return color <= 0.0031308 ? color * 12.92 : 1.055 * color ** (1 / 2.4) - 0.055;
}

/** Blender Standard. The caller encodes with a power of 1 / 2.2, so this returns the value that power turns into the sRGB encoding. */
export function standardColor(rgb) {
  return rgb.map(channel => srgbEncode(channel) ** 2.2);
}

const LARGEST_RADIANCE = 1e30;

// NaN reads as black and infinity as a very bright finite value, so one bad channel cannot turn the whole pixel into NaN
// through the matrices and the neutral compression.
const finiteChannel = value => (Number.isNaN(value) ? 0 : Math.min(LARGEST_RADIANCE, Math.max(-LARGEST_RADIANCE, value)));

/** Linear sRGB in, display transform out, still linear: the part before the 1 / 2.2 power. */
export function applyViewTransform(name, rgb) {
  const finite = rgb.map(finiteChannel);
  if (name === 'agx') return agxColor(finite);
  if (name === 'neutral') return neutralColor(finite);
  if (name === 'standard') return standardColor(finite);
  if (name === 'filmic') return filmicColor(finite);
  if (name === 'aces' || name === undefined) return finite.map(acesChannel);
  throw new RangeError(`viewTransform must be one of ${VIEW_TRANSFORM_NAMES.join(', ')}.`);
}

// ---- Looks ----

export const MAXIMUM_LOOK_SIZE = 65;
const MAXIMUM_LOOK_TEXT = 16 * 1024 * 1024;

function parseCubeTriple(keyword, rest) {
  const triple = rest.map(Number);
  if (triple.length !== 3 || !triple.every(Number.isFinite)) throw new RangeError(`${keyword} needs three finite numbers.`);
  return triple;
}

/** A look is { size, data }: size cubed RGB triples in 0 to 1, red varying fastest, applied to display-encoded colour. */
export function parseCube(text) {
  if (typeof text !== 'string' || text.length > MAXIMUM_LOOK_TEXT) throw new RangeError('A .cube look must be text of at most 16 MiB.');
  let size = 0;
  let domainMinimum = [0, 0, 0];
  let domainMaximum = [1, 1, 1];
  const values = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (line === '' || line.startsWith('TITLE')) continue;
    const [keyword, ...rest] = line.split(/\s+/);
    if (keyword === 'LUT_3D_SIZE') size = rest.length === 1 && /^\d+$/.test(rest[0]) ? Number(rest[0]) : 0;
    else if (keyword === 'LUT_1D_SIZE') throw new RangeError('Only 3D .cube looks are supported (LUT_3D_SIZE).');
    else if (keyword === 'DOMAIN_MIN') domainMinimum = parseCubeTriple(keyword, rest);
    else if (keyword === 'DOMAIN_MAX') domainMaximum = parseCubeTriple(keyword, rest);
    else if (/^[-+0-9.]/.test(keyword)) values.push(...parseCubeTriple('A .cube row', [keyword, ...rest]));
    else throw new RangeError(`Unknown .cube line: ${keyword}`);
  }
  if (!Number.isInteger(size) || size < 2 || size > MAXIMUM_LOOK_SIZE) throw new RangeError(`LUT_3D_SIZE must be an integer from 2 to ${MAXIMUM_LOOK_SIZE}.`);
  if (domainMaximum.some((maximum, channel) => !(maximum > domainMinimum[channel]))) throw new RangeError('DOMAIN_MAX must be above DOMAIN_MIN in every channel.');
  if (values.length !== size ** 3 * 3 || values.some(value => !Number.isFinite(value))) throw new RangeError(`A ${size}x${size}x${size} .cube look needs ${size ** 3} finite RGB rows.`);
  const data = new Float32Array(values.length);
  for (let index = 0; index < values.length; index++) {
    const channel = index % 3;
    const range = domainMaximum[channel] - domainMinimum[channel];
    data[index] = clampUnit((values[index] - domainMinimum[channel]) / range);
  }
  return { size, data };
}

function lookFromFunction(size, grade) {
  const data = new Float32Array(size ** 3 * 3);
  let offset = 0;
  for (let blue = 0; blue < size; blue++) {
    for (let green = 0; green < size; green++) {
      for (let red = 0; red < size; red++) {
        data.set(grade([red / (size - 1), green / (size - 1), blue / (size - 1)]).map(clampUnit), offset);
        offset += 3;
      }
    }
  }
  return { size, data };
}

const smooth = value => value * value * (3 - 2 * value);

// Inverse of AGX_CONSTANTS.outset (column-major), taking display-linear Rec.709 back to AgX post-sigmoid linear space.
// Rows sum to 1 and all entries are non-negative, so display RGB in [0, 1] stays inside [0, 1].
const AGX_OUTSET_INVERSE = [
  [0.59149, 0.1114, 0.10021],
  [0.33345, 0.82923, 0.21033],
  [0.07505, 0.05937, 0.68946],
];

/**
 * AgX contrast look parameters in AgX log space (OCIO GradingPrimary log style pivoted at 0.18 mid grey).
 * Base Contrast is plain `agx` with no look (`contrast: 1, saturation: 1`).
 */
export const AGX_CONTRAST_LOOK_PARAMETERS = /* @__PURE__ */ Object.freeze({
  'agx-very-low-contrast': /* @__PURE__ */ Object.freeze({ contrast: 0.7, saturation: 1.15 }),
  'agx-low-contrast': /* @__PURE__ */ Object.freeze({ contrast: 0.8, saturation: 1.1 }),
  'agx-medium-low-contrast': /* @__PURE__ */ Object.freeze({ contrast: 0.9, saturation: 1.05 }),
  'agx-medium-high-contrast': /* @__PURE__ */ Object.freeze({ contrast: 1.2, saturation: 1 }),
  'agx-high-contrast': /* @__PURE__ */ Object.freeze({ contrast: 1.4, saturation: 0.95 }),
  'agx-very-high-contrast': /* @__PURE__ */ Object.freeze({ contrast: 1.57, saturation: 0.9 }),
});

/**
 * Filmic contrast look transfer curves at 17 even display-encoded (power 1 / 2.2) steps from 0 to 1,
 * matching the reference Filmic 1D contrast LUTs relative to Filmic Medium Contrast (the base `filmic` curve).
 */
export const FILMIC_CONTRAST_LOOK_SAMPLES = /* @__PURE__ */ Object.freeze({
  'filmic-very-low-contrast': /* @__PURE__ */ Object.freeze([0, 0.10425, 0.19453, 0.25864, 0.31273, 0.36184, 0.40835, 0.45371, 0.4987, 0.54026, 0.58339, 0.6291, 0.67867, 0.734, 0.7983, 0.87828, 1]),
  'filmic-low-contrast': /* @__PURE__ */ Object.freeze([0, 0.08778, 0.17076, 0.23633, 0.29418, 0.34787, 0.39923, 0.4494, 0.49912, 0.54726, 0.59648, 0.64752, 0.70133, 0.75924, 0.82332, 0.89782, 1]),
  'filmic-medium-low-contrast': /* @__PURE__ */ Object.freeze([0, 0.0734, 0.14602, 0.21108, 0.27202, 0.33053, 0.38756, 0.44375, 0.49955, 0.55477, 0.61047, 0.66712, 0.72523, 0.78546, 0.84888, 0.91748, 1]),
  'filmic-medium-high-contrast': /* @__PURE__ */ Object.freeze([0, 0.04879, 0.10067, 0.15789, 0.22103, 0.28816, 0.35786, 0.42899, 0.50058, 0.57229, 0.64273, 0.71116, 0.77692, 0.83936, 0.89784, 0.95164, 1]),
  'filmic-high-contrast': /* @__PURE__ */ Object.freeze([0, 0.03764, 0.08219, 0.13207, 0.19325, 0.26315, 0.33936, 0.41948, 0.50122, 0.58325, 0.66262, 0.73756, 0.80662, 0.86862, 0.92255, 0.96731, 1]),
  'filmic-very-high-contrast': /* @__PURE__ */ Object.freeze([0, 0.02533, 0.06377, 0.1033, 0.15917, 0.23044, 0.31422, 0.40636, 0.50209, 0.59761, 0.68734, 0.76799, 0.83757, 0.89519, 0.9409, 0.97531, 1]),
});

let agxCurveBounds = null;

function agxInverseCurve(value) {
  if (!agxCurveBounds) agxCurveBounds = [agxCurve(0), agxCurve(1)];
  if (value <= agxCurveBounds[0]) return 0;
  if (value >= agxCurveBounds[1]) return 1;
  const { pivot, slope, toe, shoulder } = AGX_CONSTANTS;
  const offset = value - pivot[1];
  const side = offset >= 0 ? shoulder : toe;
  const normalized = Math.min(Math.abs(offset) / side.scale, 0.999999);
  const powered = normalized ** side.power;
  const scaled = (powered / (1 - powered)) ** (1 / side.power);
  const delta = (scaled * side.scale) / slope;
  return offset >= 0 ? pivot[0] + delta : pivot[0] - delta;
}

function agxContrastGrade(color, { contrast, saturation }) {
  const { outset, pivot, encodingPower } = AGX_CONSTANTS;
  const linear = color.map(channel => clampUnit(channel) ** 2.2);
  const logRgb = multiply(AGX_OUTSET_INVERSE, linear).map(channel => agxInverseCurve(Math.max(0, channel) ** (1 / encodingPower)));
  const contrasted = logRgb.map(channel => pivot[0] + contrast * (channel - pivot[0]));
  const luma = contrasted[0] * 0.2126 + contrasted[1] * 0.7152 + contrasted[2] * 0.0722;
  const gradedLog = contrasted.map(channel => clampUnit(luma + saturation * (channel - luma)));
  const outLinear = gradedLog.map(channel => Math.max(0, agxCurve(channel)) ** encodingPower);
  return multiply(outset, outLinear).map(channel => clampUnit(channel) ** (1 / 2.2));
}

function sampleOneDimensionalCurve(samples, value) {
  const position = clampUnit(value) * (samples.length - 1);
  const index = Math.min(samples.length - 2, Math.floor(position));
  const fraction = position - index;
  return samples[index] + (samples[index + 1] - samples[index]) * fraction;
}

const NAMED_LOOK_GRADES = {
  warm: ([red, green, blue]) => [red * 1.06 + 0.01, green, blue * 0.92],
  cool: ([red, green, blue]) => [red * 0.93, green, blue * 1.07 + 0.01],
  contrast: color => color.map(channel => channel * 0.5 + smooth(channel) * 0.5),
  faded: color => {
    const gray = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
    return color.map(channel => 0.06 + 0.88 * (channel * 0.85 + gray * 0.15));
  },
};

function gradeForNamedLook(name) {
  if (Object.hasOwn(NAMED_LOOK_GRADES, name)) return NAMED_LOOK_GRADES[name];
  if (Object.hasOwn(AGX_CONTRAST_LOOK_PARAMETERS, name)) return color => agxContrastGrade(color, AGX_CONTRAST_LOOK_PARAMETERS[name]);
  if (Object.hasOwn(FILMIC_CONTRAST_LOOK_SAMPLES, name)) return color => color.map(channel => sampleOneDimensionalCurve(FILMIC_CONTRAST_LOOK_SAMPLES[name], channel));
  throw new RangeError(`look must be one of ${LOOK_NAMES.join(', ')}.`);
}

let cachedNamedLooks = null;

/** One of the LOOK_NAMES, as a 17-point look. */
export function namedLook(name) {
  return lookFromFunction(17, gradeForNamedLook(name));
}

/** Resolves a look input (null/undefined, a built-in look name, or a parsed `{ size, data }` LUT) once for repeated sampling. */
export function resolveNamedLook(look) {
  if (look == null) return null;
  if (typeof look === 'string') {
    if (!LOOK_NAMES.includes(look)) throw new RangeError(`look must be one of ${LOOK_NAMES.join(', ')}.`);
    if (!cachedNamedLooks) cachedNamedLooks = new Map();
    if (!cachedNamedLooks.has(look)) cachedNamedLooks.set(look, namedLook(look));
    return cachedNamedLooks.get(look);
  }
  return look;
}

/** Trilinear lookup of a display-encoded colour, as the GPU filters the 3D texture. */
export function sampleLook(look, rgb) {
  const { size, data } = look;
  const position = rgb.map(channel => clampUnit(finiteChannel(channel)) * (size - 1));
  const base = position.map(value => Math.min(Math.floor(value), size - 2));
  const result = [0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const offsets = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
    let weight = 1;
    for (let axis = 0; axis < 3; axis++) {
      const fraction = position[axis] - base[axis];
      weight *= offsets[axis] ? fraction : 1 - fraction;
    }
    const index = ((base[2] + offsets[2]) * size * size + (base[1] + offsets[1]) * size + base[0] + offsets[0]) * 3;
    for (let channel = 0; channel < 3; channel++) result[channel] += data[index + channel] * weight;
  }
  return result;
}

/** Linear radiance to the display-encoded colour in 0 to 1 that the rasterizer's frame holds for it. */
export function displayColor(rgb, { viewTransform = 'aces', look = null } = {}) {
  const encoded = applyViewTransform(viewTransform, rgb).map(channel => channel ** (1 / 2.2));
  const resolvedLook = resolveNamedLook(look);
  return resolvedLook ? sampleLook(resolvedLook, encoded) : encoded;
}
