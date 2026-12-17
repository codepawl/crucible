// The `loop` setting of a video render job (#4231). The job hands it to the renderer as `frame.loop` on every frame, lasts a
// whole number of loops and stops one frame before the loop comes round, so the clip repeats end to end. The page measures how
// far each frame moved from the one before and from the first, and the job reports the step across the seam next to the
// ordinary steps. Shared by the job settings, the job runner and the preview page.
import { LOOP_EFFECTS, LOOP_LIMITS } from '../src/seamless-loop.js';

/** The longer side of the copy of the frame the steps are measured on. */
export const LOOP_PROBE_SIDE = 128;

/**
 * How far above the largest ordinary step the seam may sit before the job warns. In one clean loop the seam is one more step of
 * the same motion, so it is the largest of them about once in as many frames; a seam that does not loop measured 7 times over.
 */
export const LOOP_SEAM_HEADROOM = 1.25;

/** What scene_capabilities topic jobs says about loop. The details are in docs/agent-render-jobs.md. */
export const LOOP_JOB_NOTE = `settings.loop { seconds, effects? } on a video job renders a clip that repeats with no seam. Ask the person for seconds and for which effects loop: both are their call. seconds is one loop (${LOOP_LIMITS.minSeconds} to 60) and snaps to whole frames; duration snaps to whole loops (default one loop); the frame that would repeat frame 0 is not rendered. effects picks from ${LOOP_EFFECTS.join(', ')}; without it all of them loop. Ocean waves, flickering lights, motion and physics do not loop. The result has metrics.loop { seconds, cycles, frames, seamStep, normalStep { median, max } }: mean change per pixel in 8-bit levels, the last frame to the first against neighbouring frames. A seamStep well above normalStep.max means something in view does not loop; past 1.25 times it the job says so in metrics.diagnostics. Not with renderer, quality final, timeline or a rendererTime.rate other than 1.`;

const LOOP_KEYS = ['seconds', 'effects'];
// The schema leaves loop open, so an error quotes at most this much of a value it refuses.
const MAXIMUM_QUOTED_LENGTH = 80;

function quoted(value) {
  const text = String(JSON.stringify(value));
  return text.length > MAXIMUM_QUOTED_LENGTH ? text.slice(0, MAXIMUM_QUOTED_LENGTH) + '...' : text;
}

function requirePlainLoop(loop) {
  if (!loop || Object.getPrototypeOf(loop) !== Object.prototype) {
    throw new TypeError('loop must be an object such as { seconds: 6 }, with the loop length the person chose.');
  }
  const unknown = Object.keys(loop).find(key => !LOOP_KEYS.includes(key));
  if (unknown !== undefined) throw new TypeError(`Unknown loop field: ${unknown.slice(0, MAXIMUM_QUOTED_LENGTH)}. Allowed fields: ${LOOP_KEYS.join(', ')}.`);
}

function requireLoopContext(input) {
  if (input.kind !== 'video') {
    throw new TypeError(`loop needs kind video: it sets how a clip repeats (received kind ${input.kind}). Send kind video, or leave loop out.`);
  }
  if (input.renderer !== undefined) {
    throw new TypeError('loop is drawn by the raster renderer; the path tracer does not loop effects. Leave renderer and quality final out, or leave loop out.');
  }
  if (input.timeline !== undefined) throw new TypeError('loop renders one continuous shot. Leave timeline out, or leave loop out.');
  if ((input.rendererTime?.rate ?? 1) !== 1) {
    throw new RangeError(`loop.seconds counts on the renderer clock at rate 1, got rendererTime.rate ${input.rendererTime.rate}. Leave rendererTime.rate out, or leave loop out.`);
  }
}

function loopEffectsFrom(effects) {
  const valid = Array.isArray(effects) && effects.length > 0 && effects.length <= LOOP_EFFECTS.length
    && effects.every(effect => LOOP_EFFECTS.includes(effect)) && new Set(effects).size === effects.length;
  if (!valid) {
    throw new TypeError(`loop.effects must list each effect to loop once, from ${LOOP_EFFECTS.join(', ')}, got ${quoted(effects)}. Leave it out to loop every effect.`);
  }
  return [...effects];
}

/**
 * The loop of a video job from its raw settings: the loop length snapped to whole frames, the job length snapped to whole loops
 * and the frame count, which leaves out the frame that would repeat frame 0. Normalizing its own output returns the same values.
 */
export function loopJobSettings(input, { fps, maximumSeconds }) {
  requirePlainLoop(input.loop);
  requireLoopContext(input);
  const longest = Math.min(LOOP_LIMITS.maxSeconds, maximumSeconds);
  const asked = input.loop.seconds;
  if (!Number.isFinite(asked) || asked < LOOP_LIMITS.minSeconds || asked > longest) {
    throw new RangeError(`loop.seconds must be the loop length in seconds from ${LOOP_LIMITS.minSeconds} to ${longest}, got ${quoted(asked)}. Ask the person how long the loop is.`);
  }
  const frames = Math.round(asked * fps);
  if (frames < 2) throw new RangeError(`loop.seconds ${asked} at ${fps} fps is ${frames} frame; a loop needs at least 2. Raise fps or loop.seconds.`);
  const seconds = frames / fps;
  const duration = input.duration;
  if (duration !== undefined && (!Number.isFinite(duration) || duration < 0.1 || duration > maximumSeconds)) {
    throw new RangeError(`duration must be within 0.1 and ${maximumSeconds}.`);
  }
  const wanted = duration === undefined ? 1 : Math.max(1, Math.round(duration / seconds));
  const cycles = Math.min(wanted, Math.floor(maximumSeconds * fps / frames));
  const loop = { seconds };
  if (input.loop.effects !== undefined) loop.effects = loopEffectsFrom(input.loop.effects);
  return { loop, duration: cycles * frames / fps, frameCount: cycles * frames };
}

/** The width and height of the copy of a frame the steps are measured on. */
export function loopProbeSize(width, height) {
  const scale = LOOP_PROBE_SIDE / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Mean absolute difference of the colour channels of two RGBA copies, in 8-bit levels. */
export function meanColorStep(pixels, other) {
  if (pixels.length !== other.length || pixels.length === 0) throw new RangeError('Loop step copies must have the same size.');
  let total = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    total += Math.abs(pixels[index] - other[index]) + Math.abs(pixels[index + 1] - other[index + 1]) + Math.abs(pixels[index + 2] - other[index + 2]);
  }
  return total / (pixels.length / 4 * 3);
}

/** Keeps the first and the last copy of a clip's frames. `add` returns the step from the frame before and the step back to the first. */
export function createLoopStepMeter() {
  let first;
  let previous;
  return {
    add(pixels) {
      const copy = Uint8ClampedArray.from(pixels);
      if (!first) {
        first = copy;
        previous = copy;
        return { toFirst: 0 };
      }
      const steps = { step: meanColorStep(copy, previous), toFirst: meanColorStep(copy, first) };
      previous = copy;
      return steps;
    },
  };
}

function rounded(value) {
  return Math.round(value * 1000) / 1000;
}

/** The `metrics.loop` of a finished job from its settings, the steps between neighbouring frames and the step from the last frame to the first. */
export function loopStepReport(settings, steps, seamStep) {
  const sorted = [...steps].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const frames = Math.round(settings.loop.seconds * settings.fps);
  return { seconds: settings.loop.seconds, cycles: settings.frameCount / frames, frames,
    ...(settings.loop.effects ? { effects: settings.loop.effects } : {}),
    seamStep: rounded(seamStep), normalStep: { median: rounded(median), max: rounded(sorted[sorted.length - 1]) } };
}

/** A diagnostic for a seam that moves further than any ordinary step, or undefined when the seam is clean. */
export function loopSeamDiagnostic(report) {
  // A step is a mean over a small 8-bit copy, so a hundredth of a level is its noise.
  if (report.seamStep <= report.normalStep.max * LOOP_SEAM_HEADROOM + 0.01) return undefined;
  return { kind: 'loop-seam', severity: 'warning', target: 'loop',
    message: `The clip jumps where it repeats: the last frame to the first moves ${report.seamStep} levels and the largest step between neighbouring frames is ${report.normalStep.max}. Something in view does not loop: ocean waves, a flickering light, motion, physics or an effect left out of loop.effects.`,
    fix: 'Look at the first and the last frame to find what jumps, then ask the person whether to freeze it, hide it or keep the seam.' };
}
