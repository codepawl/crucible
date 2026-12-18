// Exact nearest-neighbour search for SIFT descriptors on the GPU (WebGL2): one fragment per query descriptor walks
// every train descriptor and keeps the two smallest squared distances. Byte-valued descriptors keep float32 sums exact.
import { DESCRIPTOR_LENGTH } from "./dog-features.mjs";

const TEXELS_PER_DESCRIPTOR = DESCRIPTOR_LENGTH / 4;
const OUTPUT_WIDTH = 256;

const VERTEX_SHADER = `#version 300 es
in vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D queries;
uniform highp sampler2D trains;
uniform int queryCount;
uniform int trainCount;
out vec4 result;
void main() {
  int query = int(gl_FragCoord.y) * ${OUTPUT_WIDTH} + int(gl_FragCoord.x);
  if (query >= queryCount) { result = vec4(0.0, 0.0, -1.0, 0.0); return; }
  vec4 descriptor[${TEXELS_PER_DESCRIPTOR}];
  for (int k = 0; k < ${TEXELS_PER_DESCRIPTOR}; k++) { descriptor[k] = texelFetch(queries, ivec2(k, query), 0); }
  float best = 3.0e38;
  float second = 3.0e38;
  float bestIndex = -1.0;
  for (int train = 0; train < trainCount; train++) {
    float distance = 0.0;
    for (int k = 0; k < ${TEXELS_PER_DESCRIPTOR}; k++) {
      vec4 difference = descriptor[k] - texelFetch(trains, ivec2(k, train), 0);
      distance += dot(difference, difference);
    }
    if (distance < best) { second = best; best = distance; bestIndex = float(train); }
    else if (distance < second) { second = distance; }
  }
  result = vec4(best, second, bestIndex, 0.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`GPU matcher shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

function descriptorTexture(gl, descriptors, count) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEXELS_PER_DESCRIPTOR, Math.max(count, 1), 0, gl.RGBA, gl.FLOAT, Float32Array.from(descriptors.subarray(0, count * DESCRIPTOR_LENGTH)));
  return texture;
}

// Returns nearest(firstDescriptors, firstCount, secondDescriptors, secondCount) with the CPU matcher's result shape.
export function createGpuMatcher(canvas) {
  const gl = canvas.getContext("webgl2");
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) {
    throw new Error("GPU matcher needs WebGL2 with EXT_color_buffer_float; use the CPU matcher instead");
  }
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`GPU matcher program failed to link: ${gl.getProgramInfoLog(program)}`);
  }
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const vertexArray = gl.createVertexArray();
  gl.bindVertexArray(vertexArray);
  const cornerLocation = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(cornerLocation);
  gl.vertexAttribPointer(cornerLocation, 2, gl.FLOAT, false, 0, 0);

  const search = (queryTexture, queryCount, trainTexture, trainCount) => {
    const rows = Math.ceil(queryCount / OUTPUT_WIDTH);
    const target = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, OUTPUT_WIDTH, rows, 0, gl.RGBA, gl.FLOAT, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, OUTPUT_WIDTH, rows);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, queryTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, trainTexture);
    gl.uniform1i(gl.getUniformLocation(program, "queries"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "trains"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "queryCount"), queryCount);
    gl.uniform1i(gl.getUniformLocation(program, "trainCount"), trainCount);
    gl.bindVertexArray(vertexArray);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const pixels = new Float32Array(OUTPUT_WIDTH * rows * 4);
    gl.readPixels(0, 0, OUTPUT_WIDTH, rows, gl.RGBA, gl.FLOAT, pixels);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(target);
    const best = { first: new Float32Array(queryCount), second: new Float32Array(queryCount), index: new Int32Array(queryCount) };
    for (let query = 0; query < queryCount; query++) {
      best.first[query] = pixels[query * 4];
      best.second[query] = pixels[query * 4 + 1];
      best.index[query] = pixels[query * 4 + 2];
    }
    return best;
  };

  return async (firstDescriptors, firstCount, secondDescriptors, secondCount) => {
    const firstTexture = descriptorTexture(gl, firstDescriptors, firstCount);
    const secondTexture = descriptorTexture(gl, secondDescriptors, secondCount);
    const forward = search(firstTexture, firstCount, secondTexture, secondCount);
    const backward = search(secondTexture, secondCount, firstTexture, firstCount);
    gl.deleteTexture(firstTexture);
    gl.deleteTexture(secondTexture);
    return { forward, backward };
  };
}
