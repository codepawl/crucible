// Exact nearest-neighbour search for SIFT descriptors on the GPU (WebGL2): one fragment per query descriptor walks
// every train descriptor and keeps the two smallest squared distances. Byte-valued descriptors keep float32 sums exact.
import { beginProgram, finishProgram, uniformLocations } from "../gl-programs.mjs";
import { withCallerState } from "../gl-state.mjs";
import { describeBuffer, isByteImage } from "../typed-arrays.mjs";
import { DESCRIPTOR_LENGTH } from "./dog-features.mjs";

const TEXELS_PER_DESCRIPTOR = DESCRIPTOR_LENGTH / 4;
const OUTPUT_WIDTH = 256;
const CACHED_DESCRIPTOR_SETS = 6;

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

export function assertWebGl2WithFloatTargets(gl, who) {
  const isWebGl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
  if (!isWebGl2) {
    throw new Error(`${who} needs a WebGL2 context: pass canvas.getContext("webgl2").`);
  }
  if (!gl.getExtension("EXT_color_buffer_float")) {
    throw new Error(`${who} needs WebGL2 with EXT_color_buffer_float to render into float textures; use the CPU path instead.`);
  }
}

/** Starts compiling the matcher program (see gl-programs.mjs); pass the result to createMatcher. */
export function beginMatcherProgram(gl) {
  return beginProgram(gl, "descriptor matcher", FRAGMENT_SHADER);
}

export function assertDescriptors(descriptors, count, name) {
  if (!isByteImage(descriptors) || !Number.isInteger(count) || count < 0 || descriptors.length < count * DESCRIPTOR_LENGTH) {
    throw new Error(`${name} must be a Uint8Array holding at least count * ${DESCRIPTOR_LENGTH} bytes for a whole number count; got ${describeBuffer(descriptors)} of length ${descriptors?.length} with count ${JSON.stringify(count)}.`);
  }
}

function uploadDescriptors(gl, descriptors, count) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEXELS_PER_DESCRIPTOR, Math.max(count, 1), 0, gl.RGBA, gl.FLOAT, Float32Array.from(descriptors.subarray(0, count * DESCRIPTOR_LENGTH)));
  return texture;
}

/**
 * The matcher on a context: nearest(firstDescriptors, firstCount, secondDescriptors, secondCount) returns { forward, backward }
 * with the CPU matcher's shape. A descriptor array uploaded once stays on the GPU for the next calls (the last few arrays),
 * so three photos matched in three pairs upload three times, not six. The caller's GL state is saved and restored around a call.
 */
export function createMatcher(gl, begunProgram) {
  assertWebGl2WithFloatTargets(gl, "The GPU matcher");
  const program = finishProgram(gl, begunProgram);
  const locations = uniformLocations(gl, program, ["queries", "trains", "queryCount", "trainCount"]);
  const vertexArray = gl.createVertexArray();
  const uploaded = new Map();

  const textureFor = (descriptors, count) => {
    const cached = uploaded.get(descriptors);
    if (cached && cached.count === count) {
      return cached.texture;
    }
    if (cached) {
      gl.deleteTexture(cached.texture);
      uploaded.delete(descriptors);
    }
    if (uploaded.size >= CACHED_DESCRIPTOR_SETS) {
      const [oldest, entry] = uploaded.entries().next().value;
      gl.deleteTexture(entry.texture);
      uploaded.delete(oldest);
    }
    const texture = uploadDescriptors(gl, descriptors, count);
    uploaded.set(descriptors, { texture, count });
    return texture;
  };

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
    gl.uniform1i(locations.queries, 0);
    gl.uniform1i(locations.trains, 1);
    gl.uniform1i(locations.queryCount, queryCount);
    gl.uniform1i(locations.trainCount, trainCount);
    gl.bindVertexArray(vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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

  const nearest = async (firstDescriptors, firstCount, secondDescriptors, secondCount) => {
    assertDescriptors(firstDescriptors, firstCount, "firstDescriptors");
    assertDescriptors(secondDescriptors, secondCount, "secondDescriptors");
    return withCallerState(gl, () => {
      const firstTexture = textureFor(firstDescriptors, firstCount);
      const secondTexture = textureFor(secondDescriptors, secondCount);
      return {
        forward: search(firstTexture, firstCount, secondTexture, secondCount),
        backward: search(secondTexture, secondCount, firstTexture, firstCount),
      };
    });
  };

  const dispose = () => {
    for (const { texture } of uploaded.values()) gl.deleteTexture(texture);
    uploaded.clear();
    gl.deleteVertexArray(vertexArray);
    gl.deleteProgram(program);
  };

  return { nearest, dispose };
}

// Returns nearest(firstDescriptors, firstCount, secondDescriptors, secondCount) with the CPU matcher's result shape.
export function createGpuMatcher(canvas) {
  const gl = canvas?.getContext?.("webgl2");
  if (!gl) {
    throw new Error("createGpuMatcher needs a canvas that gives a WebGL2 context (canvas.getContext(\"webgl2\")); use the CPU matcher instead.");
  }
  return createMatcher(gl, beginMatcherProgram(gl)).nearest;
}
