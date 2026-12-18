// Coordinate descent over a flat vector of numbers against reference silhouettes (and optionally reference depth maps).
// The caller owns the model and the renderer: renderMasks(parameters) draws the model for every view.
import { describeBuffer, isDepthBuffer, isMaskBuffer } from './typed-arrays.mjs';

export const MAXIMUM_EVALUATIONS = 100000;
export const MAXIMUM_PARAMETERS = 4096;
export const DEFAULT_DEPTH_CAP = 0.02;
export const DEFAULT_DEPTH_WEIGHT = 0.5;

const IMPROVEMENT_THRESHOLD = 1e-5;
const GROW_FACTOR = 1.5;
const SHRINK_FACTOR = 0.6;
const DEFAULT_MINIMUM_STEP = 1e-4;
const UNBUILDABLE_SCORE = -1;

function assertMask(value, label) {
  if (!isMaskBuffer(value)) {
    throw new Error(`${label} must be a mask (Uint8Array, 1 = object); got ${describeBuffer(value)}.`);
  }
}

function assertDepthMap(value, label) {
  if (!isDepthBuffer(value)) {
    throw new Error(`${label} must be a depth map (Float32Array, NaN where unknown); got ${describeBuffer(value)}.`);
  }
}

/** Intersection over union of two equally long masks (Uint8Array). Two empty masks score 0, so an empty render never looks perfect. */
export function maskIou(first, second) {
  assertMask(first, 'maskIou first argument');
  assertMask(second, 'maskIou second argument');
  if (first.length !== second.length) {
    throw new Error(`maskIou needs masks of the same length; got ${first.length} and ${second.length}.`);
  }
  let intersection = 0;
  let union = 0;
  for (let index = 0; index < first.length; index++) {
    const inFirst = first[index] ? 1 : 0;
    const inSecond = second[index] ? 1 : 0;
    intersection += inFirst & inSecond;
    union += inFirst | inSecond;
  }
  return union === 0 ? 0 : intersection / union;
}

/**
 * Mean over the target pixels that have a depth of min(|rendered - target|, cap) / cap. A target pixel the render leaves
 * empty (NaN) counts as the cap. A NaN target is ignored. 0 means every compared pixel matches; 1 means all are at the cap or beyond.
 */
export function depthError(renderedDepth, targetDepth, cap = DEFAULT_DEPTH_CAP) {
  assertDepthMap(renderedDepth, 'depthError renderedDepth');
  assertDepthMap(targetDepth, 'depthError targetDepth');
  if (renderedDepth.length !== targetDepth.length) {
    throw new Error(`depthError needs depth maps of the same length; got ${renderedDepth.length} and ${targetDepth.length}.`);
  }
  let sum = 0;
  let count = 0;
  for (let index = 0; index < targetDepth.length; index++) {
    const target = targetDepth[index];
    if (!Number.isFinite(target)) continue;
    const rendered = renderedDepth[index];
    sum += Number.isFinite(rendered) ? Math.min(Math.abs(rendered - target), cap) : cap;
    count++;
  }
  return count === 0 ? 0 : sum / count / cap;
}

function assertNumberArray(value, label) {
  const valid = Array.isArray(value) || ArrayBuffer.isView(value);
  if (!valid || value.length === 0 || !Array.from(value).every(Number.isFinite)) {
    throw new Error(`${label} must be a non-empty array of finite numbers; got ${Array.isArray(value) ? 'a list with a non-number or empty list' : typeof value}.`);
  }
}

// `noLimit` is the infinity that means "no limit" for this side: -Infinity for lower, Infinity for upper. The other sign would pin the value there.
function expandToParameterCount(value, count, label, noLimit) {
  if (value === undefined) return new Array(count).fill(noLimit);
  const list = Array.from(value);
  if (list.length !== count) {
    throw new Error(`${label} has ${list.length} numbers but parameters has ${count}; pass one per parameter.`);
  }
  const badIndex = list.findIndex(entry => typeof entry !== 'number' || Number.isNaN(entry) || entry === -noLimit);
  if (badIndex !== -1) {
    throw new Error(`${label}[${badIndex}] is ${list[badIndex]}; pass a finite number, or ${noLimit} for no limit.`);
  }
  return list;
}

function checkedBounds(lower, upper) {
  const crossedIndex = lower.findIndex((value, index) => value > upper[index]);
  if (crossedIndex !== -1) {
    throw new Error(`lower[${crossedIndex}] is ${lower[crossedIndex]}, above upper[${crossedIndex}] ${upper[crossedIndex]}; pass lower at or below upper.`);
  }
}

function checkedMinimumStep(value) {
  if (value === undefined) return DEFAULT_MINIMUM_STEP;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`minimumStep is ${value}; pass a positive finite number such as ${DEFAULT_MINIMUM_STEP}.`);
  }
  return value;
}

function validateOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('fitNumbers takes one object { parameters, steps, renderMasks, targetMasks, evaluations, lower?, upper?, depth? }.');
  }
  const { parameters, steps, renderMasks, targetMasks, evaluations, depth } = options;
  assertNumberArray(parameters, 'parameters');
  if (parameters.length > MAXIMUM_PARAMETERS) {
    throw new Error(`parameters holds ${parameters.length} numbers; fit at most ${MAXIMUM_PARAMETERS} at a time.`);
  }
  const count = parameters.length;
  const stepList = typeof steps === 'number' ? new Array(count).fill(steps) : steps;
  assertNumberArray(stepList, 'steps');
  if (stepList.length !== count || !Array.from(stepList).every(step => step > 0)) {
    throw new Error(`steps must be one positive number, or ${count} positive numbers (one per parameter); got ${JSON.stringify(Array.from(stepList ?? []))}.`);
  }
  if (typeof renderMasks !== 'function') {
    throw new Error('renderMasks must be a function (parameters) => ({ masks: [one Uint8Array per view], depths?: [one Float32Array per view] }).');
  }
  if (!Array.isArray(targetMasks) || targetMasks.length === 0) {
    throw new Error('targetMasks must be a non-empty array with one mask (Uint8Array, 1 = object) per view.');
  }
  const validBudget = Number.isInteger(evaluations) && evaluations >= 1 && evaluations <= MAXIMUM_EVALUATIONS;
  if (!validBudget) {
    throw new Error(`evaluations must be an integer from 1 to ${MAXIMUM_EVALUATIONS}; got ${evaluations}. It caps how many times renderMasks is called.`);
  }
  // An indexed loop, since forEach skips the holes of a sparse array.
  for (let view = 0; view < targetMasks.length; view++) {
    assertMask(targetMasks[view], `targetMasks[${view}]`);
  }
  if (depth !== undefined) validateDepthOption(depth, targetMasks.length);
  return { count, stepList: Array.from(stepList) };
}

function validateDepthOption(depth, viewCount) {
  const targets = depth?.targets;
  if (!Array.isArray(targets) || targets.length !== viewCount) {
    throw new Error(`depth.targets must be an array of ${viewCount} Float32Array depth maps (NaN where unknown), one per view.`);
  }
  for (let view = 0; view < targets.length; view++) {
    assertDepthMap(targets[view], `depth.targets[${view}]`);
  }
  const cap = depth.cap ?? DEFAULT_DEPTH_CAP;
  const weight = depth.weight ?? DEFAULT_DEPTH_WEIGHT;
  if (!(cap > 0) || !Number.isFinite(cap)) throw new Error(`depth.cap must be a positive number in the units of the depth maps; got ${depth.cap}.`);
  if (!(weight >= 0) || !Number.isFinite(weight)) throw new Error(`depth.weight must be 0 or more; got ${depth.weight}.`);
}

const UNBUILDABLE = { buildable: false, score: UNBUILDABLE_SCORE };

// A null rendering is a model the caller cannot build: it carries the score -1 but is never a buildable result.
function scoreRendering(rendering, targetMasks, depth) {
  if (!rendering) return UNBUILDABLE;
  const { masks, depths } = rendering;
  if (!Array.isArray(masks) || masks.length !== targetMasks.length) {
    throw new Error(`renderMasks must return { masks } with ${targetMasks.length} masks, one per target mask; got ${Array.isArray(masks) ? masks.length : typeof masks}.`);
  }
  let iouSum = 0;
  for (let view = 0; view < masks.length; view++) {
    assertMask(masks[view], `renderMasks masks[${view}]`);
    iouSum += maskIou(targetMasks[view], masks[view]);
  }
  let score = iouSum / masks.length;
  if (!depth) return { buildable: true, score };
  if (!Array.isArray(depths) || depths.length !== masks.length) {
    throw new Error(`depth is set, so renderMasks must also return depths: ${masks.length} Float32Array depth maps (NaN where the model is absent).`);
  }
  let errorSum = 0;
  for (let view = 0; view < depths.length; view++) {
    assertDepthMap(depths[view], `renderMasks depths[${view}]`);
    errorSum += depthError(depths[view], depth.targets[view], depth.cap ?? DEFAULT_DEPTH_CAP);
  }
  score -= (depth.weight ?? DEFAULT_DEPTH_WEIGHT) * (errorSum / depths.length);
  return { buildable: true, score };
}

// The first buildable result replaces an unbuildable one whatever its score; an unbuildable result never replaces a buildable one.
function improves(candidate, best) {
  if (!candidate.buildable) return false;
  if (!best.buildable) return true;
  return candidate.score > best.score + IMPROVEMENT_THRESHOLD;
}

function clamp(value, lower, upper) {
  return Math.min(upper, Math.max(lower, value));
}

/**
 * Fits a flat vector of numbers by coordinate descent. Each parameter tries +step then -step and keeps the first change that
 * raises the score by more than 1e-5, then grows its step by 1.5. A parameter with no gain shrinks its step by 0.6. The fit
 * stops when `evaluations` calls to renderMasks are used, or when no parameter improved and every step is below `minimumStep`.
 *
 * The score is the mean silhouette IoU over the views, minus `depth.weight` times the mean depth error when `depth` is given.
 * A renderMasks that returns null marks parameters the model cannot build (score -1), so the search steps back from them.
 *
 * @param {object} options
 * @param {number[]} options.parameters starting numbers
 * @param {number|number[]} options.steps first step per parameter, in the units of that parameter
 * @param {(parameters: number[]) => ({masks: Uint8Array[], depths?: Float32Array[]}|null)} options.renderMasks
 * @param {Uint8Array[]} options.targetMasks reference silhouette per view (non-zero = object)
 * @param {number} options.evaluations hard cap on renderMasks calls
 * @param {number[]} [options.lower] lowest allowed value per parameter (default no limit)
 * @param {number[]} [options.upper] highest allowed value per parameter (default no limit)
 * @param {{targets: Float32Array[], cap?: number, weight?: number}} [options.depth] reference depth per view; cap defaults to 0.02, weight to 0.5
 * @param {number} [options.minimumStep] steps below this end the fit once nothing improves (default 1e-4)
 * @returns {{parameters: number[], score: number, initialScore: number, history: {evaluations: number, score: number}[], evaluations: number}}
 */
export function fitNumbers(options) {
  const { count, stepList } = validateOptions(options);
  const { renderMasks, targetMasks, depth, evaluations: budget } = options;
  const minimumStep = checkedMinimumStep(options.minimumStep);
  const lower = expandToParameterCount(options.lower, count, 'lower', -Infinity);
  const upper = expandToParameterCount(options.upper, count, 'upper', Infinity);
  checkedBounds(lower, upper);
  const current = Array.from(options.parameters, (value, index) => clamp(value, lower[index], upper[index]));
  let evaluationsUsed = 0;

  function evaluate(candidate) {
    evaluationsUsed++;
    return scoreRendering(renderMasks([...candidate]), targetMasks, depth);
  }

  let best = evaluate(current);
  const initialScore = best.score;
  const history = [{ evaluations: evaluationsUsed, score: best.score }];

  function tryParameter(index) {
    const original = current[index];
    for (const direction of [1, -1]) {
      if (evaluationsUsed >= budget) break;
      const candidate = clamp(original + direction * stepList[index], lower[index], upper[index]);
      if (candidate === original || !Number.isFinite(candidate)) continue;
      current[index] = candidate;
      const result = evaluate(current);
      if (improves(result, best)) {
        best = result;
        history.push({ evaluations: evaluationsUsed, score: result.score });
        stepList[index] *= GROW_FACTOR;
        return true;
      }
    }
    current[index] = original;
    stepList[index] *= SHRINK_FACTOR;
    return false;
  }

  while (evaluationsUsed < budget) {
    let improved = false;
    const evaluationsBeforePass = evaluationsUsed;
    for (let index = 0; index < count && evaluationsUsed < budget; index++) {
      if (tryParameter(index)) improved = true;
    }
    // A pass where every step lands back on the same value (pinned bounds, or a step below float precision) renders
    // nothing, so it can never use up the budget: stop there.
    if (evaluationsUsed === evaluationsBeforePass) break;
    if (!improved && stepList.every(step => step < minimumStep)) break;
  }
  return { parameters: current, score: best.score, initialScore, history, evaluations: evaluationsUsed };
}
