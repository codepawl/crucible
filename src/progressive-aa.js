import { compileProgram, fullscreenVertex } from './gl-program.js';

// Paired offsets cover each row and column once, with an exactly centred final footprint.
const patterns = {
  4: [[1, -3], [-1, 3], [-3, -1], [3, 1]],
  8: [[1, -3], [-1, 3], [5, 1], [-3, -5], [-5, 5], [-7, -1], [3, 7], [7, -7]],
};

export function progressiveShift(index, count, width, height, base = [0, 0]) {
  if (count !== 4 && count !== 8) throw new RangeError('Use 4 or 8 progressive samples.');
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError(`Use a sample index from 0 to ${count - 1}.`);
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || width * height > 16777216) {
    throw new RangeError('Use a positive integer size up to 16777216 pixels for progressive AA.');
  }
  if (!base || !Number.isFinite(base[0]) || !Number.isFinite(base[1])) throw new TypeError('Pass a finite camera shift [x, y].');
  const [x, y] = patterns[count][index];
  return [base[0] + x / (2 * count * width), base[1] + y / (2 * count * height)];
}

const resolveSamples = `#version 300 es
precision highp float;
uniform highp sampler2DArray frames;
uniform int count;
out vec4 color;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  pixel.y = textureSize(frames, 0).y - 1 - pixel.y;
  vec3 sum = vec3(0.0);
  for (int layer = 0; layer < 8; layer++) {
    if (layer >= count) break;
    sum += floor(texelFetch(frames, ivec3(pixel, layer), 0).rgb * 255.0 + 0.5);
  }
  color = vec4(floor(sum / float(count) + 0.5) / 255.0, 1.0);
}`;

/** Resolve a stationary, opaque display image in a separate WebGL2 canvas. Draw each sample at the same animation time. */
export function createProgressiveAA(output, { samples = 8 } = {}) {
  progressiveShift(0, samples, 1, 1);
  const context = output?.getContext?.('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!context) throw new Error('Pass a dedicated canvas with WebGL2 available for progressive AA.');
  const program = compileProgram(context, fullscreenVertex, resolveSamples);
  const count = context.getUniformLocation(program, 'count');
  const target = context.TEXTURE_2D_ARRAY;
  let texture;
  let index = 0;
  let disposed = false;

  function reset() {
    index = 0;
  }

  function allocate(width, height) {
    if (width > context.getParameter(context.MAX_TEXTURE_SIZE) || height > context.getParameter(context.MAX_TEXTURE_SIZE)) {
      throw new RangeError('Reduce the progressive AA size to the device texture limit.');
    }
    if (texture) context.deleteTexture(texture);
    output.width = width;
    output.height = height;
    context.viewport(0, 0, width, height);
    context.disable(context.DITHER);
    context.pixelStorei(context.UNPACK_COLORSPACE_CONVERSION_WEBGL, context.NONE);
    texture = context.createTexture();
    context.bindTexture(target, texture);
    context.texStorage3D(target, 1, context.RGBA8, width, height, samples);
    context.texParameteri(target, context.TEXTURE_MIN_FILTER, context.NEAREST);
    context.texParameteri(target, context.TEXTURE_MAG_FILTER, context.NEAREST);
    reset();
  }

  function step(source, draw, base) {
    if (disposed) throw new Error('Create a new progressive AA pass after disposal.');
    if (!source || source === output || typeof draw !== 'function') throw new TypeError('Pass a separate source canvas and a draw(shift) function.');
    const { width, height } = source;
    if (!texture || width !== output.width || height !== output.height) {
      progressiveShift(0, samples, width, height, base);
      allocate(width, height);
    }
    if (index === samples) return true;
    const shift = progressiveShift(index, samples, width, height, base);
    if (draw(shift)?.then) throw new TypeError('Draw the progressive sample synchronously before returning.');
    if (source.width !== width || source.height !== height) throw new Error('Resize before calling step, then restart the pass.');
    context.texSubImage3D(target, 0, 0, 0, index, width, height, 1, context.RGBA, context.UNSIGNED_BYTE, source);
    context.useProgram(program);
    context.uniform1i(count, ++index);
    context.drawArrays(context.TRIANGLES, 0, 3);
    return index === samples;
  }

  function dispose() {
    if (disposed) return;
    if (texture) context.deleteTexture(texture);
    context.deleteProgram(program);
    disposed = true;
  }
  return { step, reset, dispose };
}
