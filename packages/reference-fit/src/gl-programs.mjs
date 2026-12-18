// Shader programs that compile in parallel: beginProgram starts a compile and a link and returns at once, so several programs
// (and the host's image decoding) overlap; finishProgram reads the status, which waits only if the driver is still busy.
export const FULLSCREEN_TRIANGLE_VERTEX_SHADER = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

export function beginProgram(gl, label, fragmentSource) {
  const vertexShader = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vertexShader, FULLSCREEN_TRIANGLE_VERTEX_SHADER);
  gl.compileShader(vertexShader);
  const fragmentShader = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fragmentShader, fragmentSource);
  gl.compileShader(fragmentShader);
  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  return { label, program, vertexShader, fragmentShader };
}

/** Returns the linked program, or throws with the driver's log. The shaders are released either way. */
export function finishProgram(gl, begun) {
  const { label, program, vertexShader, fragmentShader } = begun;
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS);
  const log = linked ? '' : `${gl.getShaderInfoLog(vertexShader) ?? ''}${gl.getShaderInfoLog(fragmentShader) ?? ''}${gl.getProgramInfoLog(program) ?? ''}`;
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!linked) {
    gl.deleteProgram(program);
    throw new Error(`The GPU ${label} program did not compile or link: ${log}`);
  }
  return program;
}

/** Resolves when every begun program has finished compiling (at once when the browser has no parallel compile extension). */
export function whenProgramsCompiled(gl, begunPrograms) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  if (!parallel) return Promise.resolve();
  return new Promise(resolve => {
    const poll = () => {
      if (begunPrograms.every(begun => gl.getProgramParameter(begun.program, parallel.COMPLETION_STATUS_KHR))) resolve();
      else setTimeout(poll, 4);
    };
    poll();
  });
}

export function uniformLocations(gl, program, names) {
  return Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program, name)]));
}
