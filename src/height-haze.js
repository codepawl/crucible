import { STEP_INTEGRAL_GLSL, stepIntegralWeight } from './volume-step-integral.js';

// Integrate from the denser end so the exponent never overflows on downhill views.
// For a reflection, split the path at the water rather than integrating below it.
/** Mean density relative to the base of an exponential layer, with heights in world units above its base. */
export function meanHazeDensity(startHeight, endHeight, falloff) {
  if (![startHeight, endHeight, falloff].every(value => Number.isFinite(value) && value >= 0)) {
    throw new RangeError('Pass two finite nonnegative heights above the haze base and a finite nonnegative falloff.');
  }
  const lower = Math.min(startHeight, endHeight);
  return Math.exp(-lower * falloff) * stepIntegralWeight(Math.abs(endHeight - startHeight) * falloff);
}

// Standalone fragment for custom WebGL scenes. Includes volumeStepIntegral once.
export const HEIGHT_HAZE_GLSL = STEP_INTEGRAL_GLSL + `
float meanHazeDensity(float startHeight, float endHeight, float falloff) {
  float lower = min(startHeight, endHeight);
  float span = abs(endHeight - startHeight) * falloff;
  return exp(-lower * falloff) * volumeStepIntegral(vec3(span)).x;
}

float hazePath(float lengthOfRay, float cameraHeight, float surfaceHeight, float falloff, bool reflected) {
  if (!reflected) return lengthOfRay * meanHazeDensity(cameraHeight, surfaceHeight, falloff);
  float totalHeight = cameraHeight + surfaceHeight;
  if (totalHeight == 0.0) return lengthOfRay;
  float first = cameraHeight / totalHeight;
  return lengthOfRay * mix(meanHazeDensity(0.0, surfaceHeight, falloff),
                           meanHazeDensity(0.0, cameraHeight, falloff), first);
}
`;
