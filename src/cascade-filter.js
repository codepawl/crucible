// The hard cascade filter reads a 3 x 3 grid of bilinear taps this many shadow texels apart. Both backends draw it
// (src/cascaded-shadows.js for WebGL2, src/glaze-webgpu-cascades.js for WebGPU) and each tap's depth bias follows the
// receiver plane out to its offset, so the spacing lives here once and the two shaders cannot drift apart (#4416).
export const HARD_TAP_SPACING_TEXELS = 2.5;

// The spacing as a float literal both GLSL and WGSL accept; "3" would be an integer there.
export const HARD_TAP_SPACING_LITERAL = HARD_TAP_SPACING_TEXELS.toFixed(2);
