// The motion blur numbers both renderers share (#4361): the WebGL2 stage in src/camera-effects.js and the WebGPU pass in
// src/glaze-webgpu-motion-blur.js read these two, so the taps and the streak limit cannot drift apart.

export const MOTION_BLUR_SAMPLES = 16;
// Longest motion streak as a fraction of the frame, so a camera cut cannot smear the whole image.
export const MAXIMUM_STREAK = 0.1;
