// Each pass finds the farthest remaining surface per pixel. Replay all fragments at that
// depth in stable scene order into the real target. Its opaque depth and MSAA stay intact.
const PEEL = `
uniform highp sampler2D previousLayer;
uniform highp int layerPass;
uniform highp float nearerSign;
void main() {
  if (layerPass >= 2) {
    highp vec4 packedDepth = texelFetch(previousLayer, ivec2(gl_FragCoord.xy), 0);
    highp uvec4 bytes = uvec4(round(packedDepth * 255.0));
    highp uint bits = bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u);
    if (bits == 0u) discard;
    highp float previous = uintBitsToFloat(bits - 1u);
    if (layerPass == 3 ? gl_FragCoord.z != previous : (gl_FragCoord.z - previous) * nearerSign <= 0.0) discard;
  }
  shadeSurface();
  if (layerPass == 1 || layerPass == 2) {
    highp uint bits = floatBitsToUint(gl_FragCoord.z) + 1u;
    outputColor = vec4(uvec4(bits, bits >> 8u, bits >> 16u, bits >> 24u) & 255u) / 255.0;
  }
}`;

export function startDepthProgram(renderer, vertex, fragment) {
  if (renderer.benchmark) return null;
  const blend = renderer.shaderFeatures.has('alphaMode');
  const source = blend ? fragment.replace('void main() {', 'void shadeSurface() {') + PEEL : fragment;
  // A split draw starts gl_InstanceID at zero again. Keep a custom crowd shader on its
  // original palette entry when a per-instance contact forces that draw to split.
  if (renderer.shaderFeatures.has('crowd') && vertex.includes('gl_InstanceID')) {
    vertex = vertex.replace('precision highp float;', 'precision highp float;\nuniform highp int crowdBase;')
      .replace(/\bgl_InstanceID\b/g, '(gl_InstanceID + crowdBase)');
  }
  const started = renderer.backend.startProgram(vertex, source);
  if (renderer.hasSkins || renderer.hasMorphs) {
    const gl = renderer.context;
    gl.transformFeedbackVaryings(started.program, ['worldPosition'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(started.program);
  }
  return started;
}

// Capture with the linked colour vertex shader, including morphs, wind and all instance attributes.
// The search and this draw must see the same pose. A previous frame's asynchronous result would
// be incorrect on a seek, so read only batches that have no matching CPU sampler.
export function capturePositions(renderer, batch) {
  const gl = renderer.context;
  const vertices = batch.parts[0].geometry.positions.length / 3;
  const data = new Float32Array(vertices * 3 * batch.instanceCount);
  const buffer = gl.createBuffer();
  const previous = renderer.frameDraws;
  const target = gl.TRANSFORM_FEEDBACK_BUFFER;
  try {
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data.byteLength, gl.STREAM_READ);
    renderer.frameDraws = new Map([[batch.parts, () => {
      gl.bindVertexArray(batch.vertexArray);
      gl.bindBufferBase(target, 0, buffer);
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArraysInstanced(gl.POINTS, 0, vertices, batch.instanceCount);
      gl.endTransformFeedback();
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(target, 0, null);
      gl.bindBuffer(target, buffer);
      gl.getBufferSubData(target, 0, data);
    }]]);
    renderer.drawAlphaBatch(batch, true);
    if (gl.getError() !== gl.NO_ERROR || !data.every(Number.isFinite)) throw new Error('Could not capture finite vertex positions. Provide a crowd sampler or use offset.');
    return data;
  } finally {
    renderer.frameDraws = previous;
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(target, 0, null);
    gl.deleteBuffer(buffer);
    gl.bindVertexArray(null);
    renderer.applyDepthRank(0);
  }
}

function layerTexture(gl, width, height) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

export function peelLayers(renderer, batches, accurate, incomplete) {
  if (!batches.length) return true;
  const gl = renderer.context;
  const { width, height } = renderer.canvas;
  const pixels = width * height;
  const uniform = name => gl.getUniformLocation(renderer.program, name);
  const phase = uniform('layerPass');
  const required = (renderer.memoryPlan?.estimatedBytes ?? 0) + pixels * 12;
  if (!phase || pixels * 12 > 256 * 1048576 || (required > renderer.memoryBudgetMiB * 1048576 && !renderer.growAutomaticBudgetTo(required))) {
    incomplete('transparent layer storage');
    return false;
  }
  const unit = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1;
  const active = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0 + unit);
  const saved = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const destination = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const depthFunc = gl.getParameter(gl.DEPTH_FUNC);
  const reversed = depthFunc === gl.GREATER;
  const dither = gl.isEnabled(gl.DITHER);
  const previousRenderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING);
  const frame = gl.createFramebuffer();
  const depth = gl.createRenderbuffer();
  const textures = [layerTexture(gl, width, height), layerTexture(gl, width, height)];
  const empty = new Float32Array(4);
  const far = new Float32Array([reversed ? 1 : 0]);
  const readback = accurate ? new Uint8Array(pixels * 4) : null;
  const triangles = batches.reduce((sum, batch) => sum + batch.indexCount / 3 * batch.instanceCount, 0);
  const limit = Math.min(accurate ? 256 : 4, triangles);
  const draw = () => {
    for (const batch of batches) renderer.drawAlphaBatch(batch, true);
  };
  function composite() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination);
    gl.depthFunc(depthFunc);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    if (dither) gl.enable(gl.DITHER);
  }
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, width, height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.uniform1i(uniform('previousLayer'), unit);
    gl.uniform1f(uniform('nearerSign'), reversed ? 1 : -1);
    // One final visibility probe distinguishes exactly 256 layers from an incomplete export.
    const passes = accurate && triangles > limit ? limit + 1 : limit;
    for (let layer = 0; layer < passes; layer++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[1 - layer % 2]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textures[layer % 2], 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Cannot allocate transparency layers. Reduce the output resolution.');
      gl.disable(gl.BLEND);
      gl.disable(gl.DITHER);
      gl.depthMask(true);
      gl.depthFunc(reversed ? gl.LEQUAL : gl.GEQUAL);
      gl.clearBufferfv(gl.COLOR, 0, empty);
      gl.clearBufferfv(gl.DEPTH, 0, far);
      gl.uniform1i(phase, layer ? 2 : 1);
      draw();
      if (accurate) {
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, readback);
        if (gl.getError() !== gl.NO_ERROR) throw new Error('Cannot read a transparency layer. Reduce resolution or select realtime.');
        if (!new Uint32Array(readback.buffer).some(Boolean)) return true;
        if (layer === limit) incomplete('transparent layer limit');
      }
      composite();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[layer % 2]);
      gl.uniform1i(phase, 3);
      draw();
    }
    if (limit < triangles) {
      // Realtime retains all remaining fragments using the normal sorted blend.
      incomplete('transparent layer limit');
      gl.uniform1i(phase, 4);
      renderer.drawBlendedInOrder(batches);
    }
    return true;
  } finally {
    composite();
    gl.uniform1i(phase, 0);
    gl.uniform1i(uniform('previousLayer'), 1);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, saved);
    gl.activeTexture(active);
    gl.bindRenderbuffer(gl.RENDERBUFFER, previousRenderbuffer);
    gl.deleteFramebuffer(frame);
    gl.deleteRenderbuffer(depth);
    for (const texture of textures) gl.deleteTexture(texture);
  }
}
