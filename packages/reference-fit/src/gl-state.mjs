// The WebGL2 state that the addon's GPU passes change, saved before a call and put back after it, so a host renderer can hand its
// own context to the sweep, the detector or the matcher and keep drawing with it afterwards.
const SAVED_TEXTURE_UNITS = 12;

// Each is switched off for the passes and put back afterwards. DITHER would nudge the 8-bit flag texture.
function passEnableFlags(gl) {
  return [
    gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.POLYGON_OFFSET_FILL, gl.RASTERIZER_DISCARD, gl.SCISSOR_TEST, gl.STENCIL_TEST,
    gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE, gl.DITHER,
  ];
}

function passPixelStores(gl) {
  return [
    [gl.UNPACK_FLIP_Y_WEBGL, false], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false], [gl.UNPACK_ALIGNMENT, 4], [gl.UNPACK_ROW_LENGTH, 0],
    [gl.UNPACK_SKIP_PIXELS, 0], [gl.UNPACK_SKIP_ROWS, 0], [gl.UNPACK_IMAGE_HEIGHT, 0], [gl.UNPACK_SKIP_IMAGES, 0],
    [gl.PACK_ALIGNMENT, 4], [gl.PACK_ROW_LENGTH, 0], [gl.PACK_SKIP_PIXELS, 0], [gl.PACK_SKIP_ROWS, 0],
  ];
}

/** Reads every piece of state the passes change, so `restoreCallerState` can put the caller's context back. */
export function saveCallerState(gl) {
  const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
  const textureBindings = [];
  for (let unit = 0; unit < SAVED_TEXTURE_UNITS; unit++) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    textureBindings.push(gl.getParameter(gl.TEXTURE_BINDING_2D));
  }
  gl.activeTexture(activeTexture);
  return {
    viewport: gl.getParameter(gl.VIEWPORT),
    drawFramebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
    readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    program: gl.getParameter(gl.CURRENT_PROGRAM),
    vertexArray: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
    arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING),
    packBuffer: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING),
    unpackBuffer: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING),
    colorMask: gl.getParameter(gl.COLOR_WRITEMASK),
    enabled: passEnableFlags(gl).map(flag => [flag, gl.isEnabled(flag)]),
    pixelStores: passPixelStores(gl).map(([name]) => [name, gl.getParameter(name)]),
    activeTexture,
    textureBindings,
  };
}

/** Sets the state the passes need: no discard, blending, depth, scissor or culling, no buffers bound to the pixel transfers, plain pixel storage. */
export function preparePassState(gl) {
  for (const flag of passEnableFlags(gl)) gl.disable(flag);
  for (const [name, value] of passPixelStores(gl)) gl.pixelStorei(name, value);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.colorMask(true, true, true, true);
}

export function restoreCallerState(gl, saved) {
  for (const [name, value] of saved.pixelStores) gl.pixelStorei(name, value);
  for (const [flag, enabled] of saved.enabled) {
    if (enabled) gl.enable(flag);
    else gl.disable(flag);
  }
  gl.colorMask(...saved.colorMask);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, saved.packBuffer);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, saved.unpackBuffer);
  saved.textureBindings.forEach((texture, unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  });
  gl.activeTexture(saved.activeTexture);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, saved.drawFramebuffer);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.readFramebuffer);
  gl.bindVertexArray(saved.vertexArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, saved.arrayBuffer);
  gl.useProgram(saved.program);
  gl.viewport(...saved.viewport);
}

// Errors the caller left in the flag would be read as ours after the read-back.
export function clearPendingErrors(gl) {
  for (let attempt = 0; attempt < 16; attempt++) {
    if (gl.getError() === gl.NO_ERROR) return;
  }
}

/** Runs work(gl) between saving and restoring the caller's state, with the passes' state set. */
export function withCallerState(gl, work) {
  const saved = saveCallerState(gl);
  try {
    clearPendingErrors(gl);
    preparePassState(gl);
    return work(gl);
  } finally {
    restoreCallerState(gl, saved);
  }
}
