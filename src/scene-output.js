// The scene's output: the picture size and frame rate a render of the scene is made at, and the length unit people work in. It lives in the recipe as
// recipe.output, so a preview, a saved PNG and a render job all start from the same frame. A job may still pass its own size.
import { MAXIMUM_JOB_FPS, MAXIMUM_JOB_PIXELS, MAXIMUM_JOB_SIDE } from './agent-scene-capabilities.js';

export const SCENE_OUTPUT_LIMITS = Object.freeze({
  minimumSide: 64,
  maximumSide: MAXIMUM_JOB_SIDE,
  maximumPixels: MAXIMUM_JOB_PIXELS,
  maximumFps: MAXIMUM_JOB_FPS,
});
export const DEFAULT_SCENE_OUTPUT = Object.freeze({ width: 1920, height: 1080, fps: 24 });

export const SCENE_LENGTH_UNITS = Object.freeze(['m', 'cm', 'mm', 'ft', 'in']);
const OUTPUT_FIELDS = Object.freeze(['width', 'height', 'fps', 'units', 'variants']);

function wholeNumberWithin(name, value, least, most, example) {
  if (!Number.isInteger(value) || value < least || value > most) {
    throw new RangeError(`output.${name} must be a whole number from ${least} to ${most}, got ${JSON.stringify(value)}. Fix: pass ${example}.`);
  }
  return value;
}

/** Checks a recipe output record and returns a plain copy, with fps filled in and units/variants kept only when given; null clears it. */
export function normalizeSceneOutput(input, { normalizeVariants } = {}) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError(`output must be an object like {"width":1920,"height":1080,"fps":24} or null, got ${JSON.stringify(input)}.`);
  }
  const unknownField = Object.keys(input).find(key => !OUTPUT_FIELDS.includes(key));
  if (unknownField !== undefined) throw new TypeError(`output has no field "${unknownField}". Fix: pass only width, height, fps, units and variants.`);
  const { minimumSide, maximumSide, maximumPixels, maximumFps } = SCENE_OUTPUT_LIMITS;
  // A record that names only units or variants keeps the default frame, so a person can set them before choosing a picture size.
  const metadataOnly = (input.units !== undefined || input.variants !== undefined) && input.width === undefined && input.height === undefined;
  const width = wholeNumberWithin('width', metadataOnly ? DEFAULT_SCENE_OUTPUT.width : input.width, minimumSide, maximumSide, 'the picture width in pixels, for example 1920');
  const height = wholeNumberWithin('height', metadataOnly ? DEFAULT_SCENE_OUTPUT.height : input.height, minimumSide, maximumSide, 'the picture height in pixels, for example 1080');
  if (width * height > maximumPixels) {
    throw new RangeError(`output is ${width} x ${height}, above the ${maximumSide} x ${maximumPixels / maximumSide} pixel limit. Fix: lower width or height.`);
  }
  const fps = wholeNumberWithin('fps', input.fps ?? DEFAULT_SCENE_OUTPUT.fps, 1, maximumFps, 'frames per second, for example 24, 30 or 60');
  const result = { width, height, fps };
  if (input.units !== undefined) {
    if (!SCENE_LENGTH_UNITS.includes(input.units)) {
      throw new RangeError(`output.units must be one of ${SCENE_LENGTH_UNITS.join(', ')}, got ${JSON.stringify(input.units)}. Fix: pass one of them or leave it out for metres.`);
    }
    result.units = input.units;
  }
  if (input.variants !== undefined) {
    if (!normalizeVariants) {
      throw new Error('This recipe needs the exportVariants code, which loads on demand: await loadAgentSceneModules(recipe) before createAgentScene or apply.');
    }
    result.variants = normalizeVariants(input.variants, 'output.variants');
  }
  return result;
}

/** A patch laid over the current output; a patch field set to null removes that field (the unit, to follow Settings again). */
export function mergeSceneOutput(current, patch) {
  const merged = { ...current, ...patch };
  for (const field of Object.keys(merged)) {
    if (merged[field] === null) delete merged[field];
  }
  return merged;
}

/** The output a scene renders at: its own record, or the default frame when it has none. */
export function sceneOutputOf(recipe) {
  return recipe?.output ? { ...recipe.output } : { ...DEFAULT_SCENE_OUTPUT };
}
