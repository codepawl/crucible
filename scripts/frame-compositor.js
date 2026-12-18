// The one composite point of a timeline frame in the preview page (#4347). A crossfade draws the outgoing shot, copies the
// drawing buffer into a texture, draws the incoming shot, then blends the copy back over it. A dip through a colour other than
// black blends one solid colour over the finished frame. Both mix the display-encoded 8-bit values the canvas already holds,
// the same values a video encoder reads, so the encoded colour range and its filter are unchanged. A frame that needs neither
// never calls this module, so its pixels stay as they were.
// Overlays (titles, captions, callouts, #4355) are painted on a 2D canvas and laid over the finished frame through the same pass.
// The pass restores every piece of GL state it touches, so the renderer that owns the context keeps its own state cache.

const VERTEX_SOURCE = `#version 300 es
out vec2 coordinate;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  coordinate = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec2 coordinate;
uniform sampler2D snapshot;
uniform vec3 solidColor;
uniform float alpha;
uniform float useSnapshot;
uniform float premultiplied;
out vec4 outputColor;
void main() {
  if (premultiplied > 0.5) {
    // alpha is the part of the overlay a dip keeps; the rest goes to the dip colour, as if the overlay was drawn before the dip.
    vec4 overlay = texture(snapshot, vec2(coordinate.x, 1.0 - coordinate.y));
    outputColor = vec4(overlay.rgb * alpha + solidColor * overlay.a * (1.0 - alpha), overlay.a);
    return;
  }
  vec3 color = useSnapshot > 0.5 ? texture(snapshot, coordinate).rgb : solidColor;
  outputColor = vec4(color, alpha);
}`;

const compositors = new WeakMap();

/** Linear light to the 8-bit display value the canvas holds (the sRGB curve). */
export function encodeDisplayColour(linearColour) {
  return linearColour.map(channel => (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055));
}

function compileProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SOURCE], [gl.FRAGMENT_SHADER, FRAGMENT_SOURCE]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`The frame compositor shader failed: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`The frame compositor program failed: ${gl.getProgramInfoLog(program)}`);
  return program;
}

function createCompositor(gl) {
  const program = compileProgram(gl);
  const uniforms = {
    snapshot: gl.getUniformLocation(program, 'snapshot'), solidColor: gl.getUniformLocation(program, 'solidColor'),
    alpha: gl.getUniformLocation(program, 'alpha'), useSnapshot: gl.getUniformLocation(program, 'useSnapshot'),
    premultiplied: gl.getUniformLocation(program, 'premultiplied'),
  };
  return { gl, program, uniforms, vertexArray: gl.createVertexArray(), texture: gl.createTexture(), overlayTexture: gl.createTexture(), framebuffer: gl.createFramebuffer(), width: 0, height: 0 };
}

function compositorFor(canvas) {
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('A crossfade or a coloured dip needs the WebGL2 canvas of the page, which is not available.');
  let compositor = compositors.get(gl);
  if (!compositor) {
    compositor = createCompositor(gl);
    compositors.set(gl, compositor);
  }
  return compositor;
}

function withPreservedState(gl, step, body) {
  const saved = {
    program: gl.getParameter(gl.CURRENT_PROGRAM), vertexArray: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
    activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE), viewport: gl.getParameter(gl.VIEWPORT),
    drawFramebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    blend: gl.isEnabled(gl.BLEND), depthTest: gl.isEnabled(gl.DEPTH_TEST), cullFace: gl.isEnabled(gl.CULL_FACE),
    scissor: gl.isEnabled(gl.SCISSOR_TEST), stencil: gl.isEnabled(gl.STENCIL_TEST), colorMask: gl.getParameter(gl.COLOR_WRITEMASK),
    blendColorSource: gl.getParameter(gl.BLEND_SRC_RGB), blendColorDestination: gl.getParameter(gl.BLEND_DST_RGB),
    blendAlphaSource: gl.getParameter(gl.BLEND_SRC_ALPHA), blendAlphaDestination: gl.getParameter(gl.BLEND_DST_ALPHA),
    blendEquationColor: gl.getParameter(gl.BLEND_EQUATION_RGB), blendEquationAlpha: gl.getParameter(gl.BLEND_EQUATION_ALPHA),
  };
  gl.activeTexture(gl.TEXTURE0);
  const texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
  try {
    body();
    const error = gl.getError();
    if (error) throw new Error(`The frame compositor step ${step} raised WebGL error ${error}.`);
  } finally {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.activeTexture(saved.activeTexture);
    gl.useProgram(saved.program);
    gl.bindVertexArray(saved.vertexArray);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, saved.drawFramebuffer);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.readFramebuffer);
    gl.viewport(...saved.viewport);
    gl.blendEquationSeparate(saved.blendEquationColor, saved.blendEquationAlpha);
    gl.blendFuncSeparate(saved.blendColorSource, saved.blendColorDestination, saved.blendAlphaSource, saved.blendAlphaDestination);
    gl.colorMask(...saved.colorMask);
    for (const [capability, enabled] of [[gl.BLEND, saved.blend], [gl.DEPTH_TEST, saved.depthTest], [gl.CULL_FACE, saved.cullFace], [gl.SCISSOR_TEST, saved.scissor], [gl.STENCIL_TEST, saved.stencil]]) {
      if (enabled) gl.enable(capability);
      else gl.disable(capability);
    }
  }
}

function drawOver(compositor, { alpha, solidColor, useSnapshot, premultiplied = false, texture = compositor.texture }) {
  const { gl, program, uniforms } = compositor;
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.colorMask(true, true, true, true);
  gl.enable(gl.BLEND);
  gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
  gl.blendFuncSeparate(premultiplied ? gl.ONE : gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
  gl.useProgram(program);
  gl.bindVertexArray(compositor.vertexArray);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(uniforms.snapshot, 0);
  gl.uniform3f(uniforms.solidColor, ...solidColor);
  gl.uniform1f(uniforms.alpha, alpha);
  gl.uniform1f(uniforms.useSnapshot, useSnapshot ? 1 : 0);
  gl.uniform1f(uniforms.premultiplied, premultiplied ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// Uploads keep the canvas's premultiplied alpha and its row order; the shader flips the rows. Unpack state belongs to the
// whole context, so it is put back for the renderer that owns it.
function uploadOverlayCanvas(compositor, overlayCanvas) {
  const { gl } = compositor;
  const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
  const premultiplyAlpha = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  gl.bindTexture(gl.TEXTURE_2D, compositor.overlayTexture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, overlayCanvas);
  } finally {
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiplyAlpha);
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** Draws a 2D canvas the size of the drawing buffer over the frame in it, with the canvas's own per-pixel alpha. Titles, captions and callouts use it.
 * In a dip the overlay goes toward the dip colour (linear, black by default) by the same amount as the frame. */
export function drawOverlayCanvas(canvas, overlayCanvas, { brightness = 1, dipColour = [0, 0, 0] } = {}) {
  const compositor = compositorFor(canvas);
  withPreservedState(compositor.gl, 'overlay', () => {
    uploadOverlayCanvas(compositor, overlayCanvas);
    drawOver(compositor, { alpha: brightness, solidColor: encodeDisplayColour(dipColour), useSnapshot: false, premultiplied: true, texture: compositor.overlayTexture });
  });
}

/** Copies the frame in the drawing buffer. Call it in the task of the draw, before the browser presents and clears the buffer. */
export function snapshotFrame(canvas) {
  const compositor = compositorFor(canvas);
  const { gl } = compositor;
  withPreservedState(gl, 'snapshot', () => {
    gl.bindTexture(gl.TEXTURE_2D, compositor.texture);
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    if (compositor.width !== width || compositor.height !== height) {
      // A resolving blit needs the same format as the drawing buffer, with or without alpha.
      const hasAlpha = gl.getContextAttributes().alpha;
      gl.texImage2D(gl.TEXTURE_2D, 0, hasAlpha ? gl.RGBA8 : gl.RGB8, width, height, 0, hasAlpha ? gl.RGBA : gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      compositor.width = width;
      compositor.height = height;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, compositor.framebuffer);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, compositor.texture, 0);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  });
}

/** Lays the saved frame over the one in the drawing buffer. outgoingWeight 1 shows only the saved frame. */
export function blendSnapshotOver(canvas, outgoingWeight) {
  const compositor = compositorFor(canvas);
  withPreservedState(compositor.gl, 'crossfade blend', () => drawOver(compositor, { alpha: outgoingWeight, solidColor: [0, 0, 0], useSnapshot: true }));
}

/** Mixes the frame in the drawing buffer toward a solid colour (linear RGB) by `amount`, 0 to 1. */
export function mixFrameTowardColour(canvas, linearColour, amount) {
  const compositor = compositorFor(canvas);
  withPreservedState(compositor.gl, 'colour dip', () => drawOver(compositor, { alpha: amount, solidColor: encodeDisplayColour(linearColour), useSnapshot: false }));
}
