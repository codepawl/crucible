import { registerShaderFeatureCode } from './shader-registry.js';
import { createStage, sharedFragmentHeader } from './camera-effects.js';
import { backendFor } from './glaze-backend.js';
import { numberInRange, groupOf, onlyKeys } from './post-fields.js';

// Two finishing steps for a title still or a graded shot (#4379): chromatic aberration and scanlines. post-steps.js imports this
// module, so the core renderer carries none of it, and each step compiles only for a frame that turns it on.
//
// chromaticAberration { strength } splits the frame into a short spectrum that grows from the centre to the edges, the lateral
// colour fringe of a cheap lens. It is a stage on the HDR frame, before bloom, so a bright light line fringes and its glow keeps
// the fringe. Unlike lensDistortion.dispersion it keeps the frame size: green stays where it was and nothing is zoomed.
// scanlines { strength, count } darkens evenly spaced rows of the display frame, after the grade, grain and vignette, so the
// lines read the same on a bright highlight as on a shadow. The count is per frame height, so a preview and a final at another
// size show the same lines.

// Widest shift of the red or blue end at the frame edge at full strength, as a fraction of the distance from the centre.
export const MAXIMUM_ABERRATION = 0.02;
const ABERRATION_TAPS = 9;
export const SCANLINE_LIMITS = Object.freeze({ minimumCount: 16, maximumCount: 2160, defaultCount: 240 });

export function resolveChromaticAberration(input) {
  const group = groupOf(input, 'chromaticAberration');
  onlyKeys(group, ['strength'], 'chromaticAberration');
  return { strength: numberInRange(group.strength, 0.5, 0, 1, 'chromaticAberration.strength') };
}

export function resolveScanlines(input) {
  const group = groupOf(input, 'scanlines');
  onlyKeys(group, ['strength', 'count'], 'scanlines');
  const count = numberInRange(group.count, SCANLINE_LIMITS.defaultCount, SCANLINE_LIMITS.minimumCount, SCANLINE_LIMITS.maximumCount, 'scanlines.count');
  if (!Number.isInteger(count)) throw new RangeError(`scanlines.count must be a whole number of lines across the frame height, got ${count}. Fix: 240 for a CRT look.`);
  return { strength: numberInRange(group.strength, 0.3, 0, 1, 'scanlines.strength'), count };
}

export function isChromaticAberrationActive(effects) {
  return effects?.chromaticAberration !== undefined && resolveChromaticAberration(effects.chromaticAberration).strength > 0;
}

export function isScanlinesActive(effects) {
  return effects?.scanlines !== undefined && resolveScanlines(effects.scanlines).strength > 0;
}

// Taps run from the blue end (t = -1) to the red end (t = 1). Each channel weighs the taps by a smooth band, so a hard edge breaks
// into a short spectrum instead of three offset copies. The weights of a channel sum to one, so a flat area keeps its colour.
export const chromaticAberrationFragment = `${sharedFragmentHeader}
uniform float aberration;
void main() {
  vec2 fromCenter = textureCoordinate - 0.5;
  vec4 center = texture(sourceTexture, textureCoordinate);
  vec3 sum = vec3(0.0);
  vec3 weightSum = vec3(0.0);
  for (int index = 0; index < ${ABERRATION_TAPS}; index++) {
    float t = float(index) / ${(ABERRATION_TAPS - 1) / 2}.0 - 1.0;
    vec3 weight = vec3(smoothstep(-0.4, 1.0, t), 1.0 - abs(t), 1.0 - smoothstep(-1.0, 0.4, t));
    vec3 tap = texture(sourceTexture, clamp(0.5 + fromCenter * (1.0 + aberration * t), 0.0, 1.0)).rgb;
    sum += tap * weight;
    weightSum += weight;
  }
  outputColor = vec4(sum / weightSum, center.a);
}`;

/** The HDR stage that draws chromaticAberration; `stepsOf(frame)` returns the resolved named steps of the frame. */
export function createChromaticAberrationStage(stepsOf) {
  return createStage({
    name: 'Chromatic aberration',
    fragment: chromaticAberrationFragment,
    uniformNames: ['aberration'],
    isActive: (effects, frame) => (stepsOf(frame).chromaticAberration?.strength ?? 0) > 0,
    setUniforms(_context, uniforms, renderer, frame) {
      backendFor(renderer).uniform1f(uniforms.aberration, stepsOf(frame).chromaticAberration.strength * MAXIMUM_ABERRATION);
    },
  });
}

// Scanlines go in after the look and the alpha line, on the display colour, and before dither. A row spacing under about two
// pixels would alias into moire, so the lines fade out as they get that fine.
const ALPHA_LINE = '  float alpha = POST_TRANSPARENT ? coverage : 1.0;\n';
const SCANLINE_DECLARATIONS = 'uniform vec2 scanlines;\n';
const SCANLINE_LINES = `  float scanlinePeriod = resolution.y / scanlines.y;
  float scanlineDip = 0.5 - 0.5 * cos(6.2831853 * gl_FragCoord.y / scanlinePeriod);
  color *= 1.0 - scanlines.x * scanlineDip * smoothstep(2.0, 3.0, scanlinePeriod);
`;

registerShaderFeatureCode('scanlines', {
  /** Adds the scanline rows to the post main after its alpha line. */
  post(mainBody) {
    if (!mainBody.includes(ALPHA_LINE)) throw new Error('The post shader no longer holds the alpha line that scanlines are drawn after.');
    return SCANLINE_DECLARATIONS + mainBody.replace(ALPHA_LINE, () => ALPHA_LINE + SCANLINE_LINES);
  },
  postStep: (_renderer, _frame, effects) => (isScanlinesActive(effects) ? 'scanlines' : null),
  bindPost(backend, uniforms, effects) {
    if (!uniforms.scanlines || !isScanlinesActive(effects)) return;
    const { strength, count } = resolveScanlines(effects.scanlines);
    backend.uniform2f(uniforms.scanlines, strength, count);
  },
});
