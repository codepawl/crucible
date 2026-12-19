// The numbers both backends share for depth of field (#4361): src/camera-effects.js (WebGL2) and
// src/glaze-webgpu-depth-of-field.js (WebGPU) import them, so the two blurs cannot drift apart.

/** Taps on the golden-angle spiral of one blur. */
export const DEPTH_OF_FIELD_SAMPLES = 32;
/** The largest blur circle as a fraction of image height at full blur; the blur setting scales it from zero. */
export const MAXIMUM_BLUR_HEIGHT_FRACTION = 0.05;
