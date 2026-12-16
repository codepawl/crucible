import { mat4 } from 'gl-matrix';
import { compileProgram } from '../../src/gl-program.js';

// The camera moves, but the banks and trees stay put between lighting cuts.
export function lakeSun(gl, drawBanks) {
  const size = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const program = compileProgram(gl, `#version 300 es
    layout(location=0) in vec3 position;
    uniform mat4 lightSpace;
    void main() { gl_Position = lightSpace * vec4(position, 1.0); }`,
    `#version 300 es
    precision highp float;
    void main() {}`);
  const projection = gl.getUniformLocation(program, 'lightSpace');
  const target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.activeTexture(gl.TEXTURE5);
  const depth = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
    gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
  }
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('Cannot allocate lake shadows. Free GPU memory and reload the viewer.');
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const lightSpace = mat4.create();
  const center = [0, 17, -85];
  let previous;
  return (direction) => {
    if (previous && direction.every((value, index) => value === previous[index])) return lightSpace;
    const origin = direction.map((value, index) => center[index] + 360 * value);
    const view = mat4.lookAt(mat4.create(), origin, center, [0, 1, 0]);
    mat4.ortho(lightSpace, -158, 158, -108, 108, 1, 720);
    mat4.multiply(lightSpace, lightSpace, view);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, size, size);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniformMatrix4fv(projection, false, lightSpace);
    drawBanks();
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    previous = direction.slice();
    return lightSpace;
  };
}
