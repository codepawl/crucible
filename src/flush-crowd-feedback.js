import { registeredFeatureCode } from './shader-registry.js';
import { skinTextureLayout } from './skinning.js';
import { crowdSource } from './flush-crowd.js';

// The host can install arbitrary GLSL, which cannot be executed by a WGSL pipeline.
// Run only the vertex transform in an isolated WebGL2 context. The WebGPU renderer
// then shares its result across contact, shadow, colour and object-ID draws.
export function crowdFeedback() {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false });
  if (!gl) throw new Error('Custom GLSL crowds need a WebGL2 context or setCrowdFlushSampler.');
  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const reason = gl.getShaderInfoLog(shader);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      throw new Error('Cannot sample the crowd transform. Use setCrowdFlushSampler. ' + reason);
    }
  }
  attach(gl.VERTEX_SHADER, `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 position;
layout(location=1) in vec4 vertexColor;
uniform float time;
uniform mat4 instanceMatrix;
uniform int actorIndex;
out vec3 worldPosition;
${registeredFeatureCode.get('skin').vertexHead}
${crowdSource().replace(/\bgl_InstanceID\b/g, 'actorIndex')}
void main() {
  vec4 world = instanceMatrix * crowdTransform() * vec4(position, 1.0);
  worldPosition = world.xyz;
  gl_Position = world;
}`);
  attach(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\nvoid main() {}');
  gl.transformFeedbackVaryings(program, ['worldPosition'], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    throw new Error('Cannot link this crowd transform. Supply setCrowdFlushSampler or use WebGL2.');
  }
  gl.useProgram(program);
  gl.enable(gl.RASTERIZER_DISCARD);
  const uniform = name => gl.getUniformLocation(program, name);
  const inputs = [gl.createBuffer(), gl.createBuffer()];
  const feedback = gl.createBuffer();
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.uniform1f(uniform('crowdEnabled'), 1);
  gl.uniform1i(uniform('jointPalette'), 0);
  const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  function attribute(index, values, size) {
    gl.bindBuffer(gl.ARRAY_BUFFER, inputs[index]);
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STREAM_DRAW);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(index);
  }
  return {
    sample(part, frame, slot) {
      const { positions, crowdPacked } = part.geometry;
      const data = part.crowd.data;
      const { width, height, bytes } = skinTextureLayout(data.length / 4, maximum, 4);
      const padded = data.byteLength === bytes ? data : new Float32Array(bytes / 4);
      if (padded !== data) padded.set(data);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, padded);
      gl.uniform1f(uniform('time'), frame.time ?? 0);
      gl.uniform1i(uniform('actorIndex'), slot);
      gl.uniformMatrix4fv(uniform('instanceMatrix'), false, part.matrix);
      attribute(0, positions, 3);
      if (crowdPacked) attribute(1, crowdPacked, 4);
      else gl.disableVertexAttribArray(1);
      const output = new Float32Array(positions.length);
      const target = gl.TRANSFORM_FEEDBACK_BUFFER;
      gl.bindBuffer(target, feedback);
      gl.bufferData(target, output.byteLength, gl.STREAM_READ);
      gl.bindBufferBase(target, 0, feedback);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, positions.length / 3);
      gl.endTransformFeedback();
      gl.bindBufferBase(target, 0, null);
      gl.bindBuffer(target, feedback);
      gl.getBufferSubData(target, 0, output);
      if (gl.getError() !== gl.NO_ERROR || gl.isContextLost() || !output.every(Number.isFinite)) {
        throw new Error('Cannot capture this GLSL crowd pose. Supply setCrowdFlushSampler or use WebGL2.');
      }
      return output;
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteBuffer(feedback);
      for (const buffer of inputs) gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
