// MAX blending of (-z, z) gives both extrema without a depth buffer.
// Keep both until replay so normal and additive layers share the same ordering.
export const DUAL_SEARCH = `
  if (layerPass >= 6) {
    highp ivec2 pixel = ivec2(gl_FragCoord.xy);
    highp vec2 range = texelFetch(previousLayer, pixel, 0).rg;
    if (layerPass == 7 && range.y < 0.0) discard;
    highp int low = floatBitsToInt(max(0.0, -range.x)) + 1;
    highp int high = floatBitsToInt(range.y) + 1;
    if (layerPass == 7 && (key <= low + tieSteps || key >= high - tieSteps)) discard;
    if (layerPass >= 8) {
      if (range.y < 0.0) discard;
      bool nearSide = (layerPass & 1) == 1;
      highp int chosen = nearSide == (nearerSign > 0) ? high : low;
      if (abs(key - chosen) > tieSteps) discard;
      if (nearSide && abs(key - (nearerSign > 0 ? low : high)) <= tieSteps) discard;
      if (layerPass >= 10) {
        highp vec2 prior = texelFetch(replayLayer, pixel, 0).rg;
        if (key <= floatBitsToInt(-prior.x) + 1 + tieSteps || key >= floatBitsToInt(prior.y) + 1 - tieSteps) discard;
      }
    }
    shadeSurface();
    if (layerPass < 8) outputColor = vec4(-gl_FragCoord.z, gl_FragCoord.z, 0.0, 1.0);
    return;
  }
`;

export function dualPeel(gl, width, height, limit, unit, draw, composite) {
  const pairs = [];
  const clear = new Float32Array([-1, -1, 0, 0]);
  const rgb = gl.getParameter(gl.BLEND_EQUATION_RGB);
  const alpha = gl.getParameter(gl.BLEND_EQUATION_ALPHA);
  const bind = (slot, texture) => {
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  };
  try {
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.DITHER);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    for (let i = 0; i < limit; i += 2) {
      const texture = gl.createTexture();
      bind(unit, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      bind(unit, pairs.at(-1) ?? null);
      pairs.push(texture);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Dual depth peeling needs a renderable RG32F texture.');
      gl.clearBufferfv(gl.COLOR, 0, clear);
      draw(i ? 7 : 6);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.blendEquationSeparate(rgb, alpha);
    composite();
    for (let i = 0; i < pairs.length * 2; i++) {
      const front = i >= pairs.length;
      const index = front ? pairs.length * 2 - 1 - i : i;
      bind(unit, pairs[index]);
      bind(unit - 1, pairs[index - 1] ?? null);
      draw((index ? 10 : 8) + Number(front));
    }
  } finally {
    gl.enable(gl.DEPTH_TEST);
    gl.blendEquationSeparate(rgb, alpha);
    for (const texture of pairs) gl.deleteTexture(texture);
  }
}
