import { glassWorkShader } from './flush-glass-rays.js';
import { glassWorkPlan } from './flush-glass-work.js';

const vertex = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

function fragment() {
  return `#version 300 es
precision highp float;
precision highp int;
uniform mat4 inverseProjectionView;
uniform vec3 cameraOrigin;
uniform vec2 dimensions;
uniform vec2 tileOrigin;
uniform bool firstPass;
uniform highp sampler2DArray previousWork;
layout(location=0) out vec4 nextPoint;
layout(location=1) out vec4 nextRay;
layout(location=2) out vec4 nextLight;
${glassWorkShader(false)}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  GlassWork work;
  if (firstPass) {
    vec2 clip = (gl_FragCoord.xy + tileOrigin) * 2.0 / dimensions - 1.0;
    vec4 world = inverseProjectionView * vec4(clip, 0.5, 1.0);
    work = GlassWork(vec4(cameraOrigin, 0.0), vec4(normalize(world.xyz / world.w - cameraOrigin), 0.0), vec4(1.0));
  } else {
    work = GlassWork(texelFetch(previousWork, ivec3(pixel, 0), 0),
      texelFetch(previousWork, ivec3(pixel, 1), 0), texelFetch(previousWork, ivec3(pixel, 2), 0));
  }
  if (work.light.w < 2.0) work = advanceGlass(work);
  nextPoint = work.point;
  nextRay = work.ray;
  nextLight = work.light;
}`;
}

export function waveReader(source) {
  return source.replace('void main() {', `
uniform highp sampler2DArray glassQueue;
uniform highp ivec4 workRegion;
GlassPath queuedPath(vec3 position, vec3 view, vec3 normal, int shell) {
  vec4 startPoint = vec4(eye, 0.0);
  vec4 startRay = vec4(-view, 0.0);
  vec4 startLight = vec4(1.0, 1.0, 1.0, 0.0);
  ivec2 pixel = ivec2(gl_FragCoord.xy) - workRegion.xy;
  if (all(greaterThanEqual(pixel, ivec2(0))) && all(lessThan(pixel, workRegion.zw))) {
    vec4 point = texelFetch(glassQueue, ivec3(pixel, 0), 0);
    vec4 tint = texelFetch(glassQueue, ivec3(pixel, 2), 0);
    if (point.w > 0.0) {
      if (int(point.w) != shell) discard;
      startPoint = point;
      startRay = texelFetch(glassQueue, ivec3(pixel, 1), 0);
      startLight = tint;
      if (tint.w == 2.0) return GlassPath(point.xyz, startRay.xyz, tint.xyz);
    }
  }
  return continueGlass(position, normal, shell, startPoint, startRay, startLight);
}
void main() {`).replace('GlassPath path = throughVolumes(', 'GlassPath path = queuedPath(');
}

function allocate(gl, columns, rows) {
  const texture = gl.createTexture();
  const frame = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA32F, columns, rows, 3);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frame);
  const attachments = [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2];
  attachments.forEach((slot, index) => gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, slot, texture, 0, index));
  gl.drawBuffers(attachments);
  return { frame, texture, dispose() {
    gl.deleteFramebuffer(frame);
    gl.deleteTexture(texture);
  } };
}

export function resumeGlass(renderer, tree, unit, available) {
  const plan = glassWorkPlan(renderer, tree, available / 2, false);
  const gl = renderer.context;
  if (!plan || !gl.getExtension('EXT_color_buffer_float')) return null;
  const { columns, rows, passes, uniforms } = plan;
  const owner = renderer.peelTargets;
  const program = owner.waveProgram ??= renderer.backend.compileProgram(vertex, fragment());
  const location = name => gl.getUniformLocation(program, name);
  const viewport = gl.getParameter(gl.VIEWPORT);
  const destination = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM);
  const settings = [gl.BLEND, gl.CULL_FACE, gl.SCISSOR_TEST, gl.DEPTH_TEST].filter(flag => gl.isEnabled(flag));
  try {
    gl.activeTexture(gl.TEXTURE0 + unit - 3);
    if (!owner.wave || owner.wave.columns !== columns || owner.wave.rows !== rows) {
      owner.wave?.targets.forEach(target => target.dispose());
      owner.wave = { columns, rows, targets: [allocate(gl, columns, rows), allocate(gl, columns, rows)] };
    }
    const targets = owner.wave.targets;
    settings.forEach(flag => gl.disable(flag));
    gl.viewport(0, 0, columns, rows);
    gl.useProgram(program);
    gl.uniform1i(location('rayTree'), unit - 2);
    gl.uniform1i(location('previousWork'), unit - 3);
    gl.uniformMatrix4fv(location('inverseProjectionView'), false, uniforms.subarray(0, 16));
    gl.uniform3fv(location('cameraOrigin'), uniforms.subarray(16, 19));
    gl.uniform2fv(location('tileOrigin'), uniforms.subarray(20, 22));
    gl.uniform2fv(location('dimensions'), uniforms.subarray(24, 26));
    for (let i = 0; i < passes; i++) {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets[i % 2].frame);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, targets[1 - i % 2].texture);
      gl.uniform1i(location('firstPass'), i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, targets[(passes - 1) % 2].texture);
    return plan;
  } finally {
    gl.viewport(...viewport);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, destination);
    gl.useProgram(previousProgram);
    settings.forEach(flag => gl.enable(flag));
  }
}
