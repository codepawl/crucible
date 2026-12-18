// WebGL2 plane sweep: the same algorithm as sweepDepthCpu with the heavy part on the GPU.
// Per photo and per offset, three passes run on float textures: warp the other two photos through the shifted model surface,
// sum the window horizontally, then sum vertically, score and update the best offset with its two neighbouring scores.
// The CPU prepares the inputs before upload and applies the confidence rule after the read-back.
import {
  createInitialState, FAR_DEPTH, finishSweep, preparePhotos, resolveSweepOptions, MINIMUM_REFERENCE_VARIANCE, UNMEASURED_SCORE,
} from './depth-sweep-shared.mjs';

export const GL_SWEEP_PHOTO_COUNT = 3;
export const MAXIMUM_GL_SWEEP_SIZE = 2048;
const UNUSABLE_PIXEL_DEPTH = 1;

const VERTEX_SOURCE = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const WARP_SOURCE = `${HEADER}
uniform float uOffset;
uniform float uSize;
uniform float uTan;
uniform float uTolerance;
uniform vec3 uEye;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uOtherEye[2];
uniform vec3 uOtherForward[2];
uniform vec3 uOtherRight[2];
uniform vec3 uOtherUp[2];
uniform float uOtherTan[2];
uniform sampler2D uBase;
uniform sampler2D uGray0;
uniform sampler2D uGray1;
uniform sampler2D uDepth0;
uniform sampler2D uDepth1;
out vec4 outColor;

float tap(sampler2D image, ivec2 position) {
  int size = int(uSize);
  if (position.x < 0 || position.y < 0 || position.x >= size || position.y >= size) {
    return 0.0;
  }
  return texelFetch(image, position, 0).r;
}

float bilinear(sampler2D image, float column, float row) {
  float baseColumn = floor(column);
  float baseRow = floor(row);
  float fractionColumn = column - baseColumn;
  float fractionRow = row - baseRow;
  ivec2 corner = ivec2(int(baseColumn), int(baseRow));
  float top = mix(tap(image, corner), tap(image, corner + ivec2(1, 0)), fractionColumn);
  float bottom = mix(tap(image, corner + ivec2(0, 1)), tap(image, corner + ivec2(1, 1)), fractionColumn);
  return mix(top, bottom, fractionRow);
}

void warpInto(sampler2D gray, sampler2D otherDepth, int index, vec3 point, out float warped, out float visible) {
  warped = 0.0;
  visible = 0.0;
  vec3 relative = point - uOtherEye[index];
  float depth = dot(relative, uOtherForward[index]);
  if (!(depth > 0.0)) {
    return;
  }
  float column = (dot(relative, uOtherRight[index]) / (depth * uOtherTan[index]) + 1.0) * 0.5 * uSize - 0.5;
  float row = (1.0 - dot(relative, uOtherUp[index]) / (depth * uOtherTan[index])) * 0.5 * uSize - 0.5;
  if (!(column > -2.0 && column < uSize + 1.0 && row > -2.0 && row < uSize + 1.0)) {
    return;
  }
  warped = bilinear(gray, column, row);
  int nearestColumn = int(floor(column + 0.5));
  int nearestRow = int(floor(row + 0.5));
  float seenDepth = ${FAR_DEPTH.toExponential()};
  if (nearestColumn >= 0 && nearestRow >= 0 && nearestColumn < int(uSize) && nearestRow < int(uSize)) {
    seenDepth = texelFetch(otherDepth, ivec2(nearestColumn, nearestRow), 0).r;
  }
  bool inside = column >= 0.0 && column < uSize - 1.0 && row >= 0.0 && row < uSize - 1.0;
  visible = (depth <= seenDepth + uTolerance && inside) ? 1.0 : 0.0;
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec2 baseData = texelFetch(uBase, pixel, 0).rg;
  float distanceAlongRay = baseData.g > 0.5 ? baseData.r + uOffset : ${UNUSABLE_PIXEL_DEPTH.toFixed(1)};
  float horizontal = (2.0 * ((float(pixel.x) + 0.5) / uSize) - 1.0) * uTan;
  float vertical = (1.0 - 2.0 * ((float(pixel.y) + 0.5) / uSize)) * uTan;
  vec3 point = uEye + (uForward + uRight * horizontal + uUp * vertical) * distanceAlongRay;
  float warped0;
  float visible0;
  float warped1;
  float visible1;
  warpInto(uGray0, uDepth0, 0, point, warped0, visible0);
  warpInto(uGray1, uDepth1, 1, point, warped1, visible1);
  outColor = vec4(warped0, warped1, visible0, visible1);
}`;

const SUMS_COMMON = `
uniform float uSize;
uniform int uRadius;
int reflectIndex(int index) {
  int size = int(uSize);
  if (index < 0) {
    index = -index - 1;
  }
  if (index >= size) {
    index = 2 * size - 1 - index;
  }
  return index;
}
`;

const HORIZONTAL_SOURCE = `${HEADER}
${SUMS_COMMON}
uniform sampler2D uWarp;
uniform sampler2D uGray;
layout(location = 0) out vec4 outA;
layout(location = 1) out vec4 outB;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 sumsA = vec4(0.0);
  vec4 sumsB = vec4(0.0);
  for (int offset = -uRadius; offset <= uRadius; offset++) {
    ivec2 position = ivec2(reflectIndex(pixel.x + offset), pixel.y);
    vec4 warp = texelFetch(uWarp, position, 0);
    float reference = texelFetch(uGray, position, 0).r;
    sumsA += vec4(warp.x, warp.x * warp.x, reference * warp.x, warp.y);
    sumsB += vec4(warp.y * warp.y, reference * warp.y, 0.0, 0.0);
  }
  vec4 centre = texelFetch(uWarp, pixel, 0);
  sumsB.zw = centre.zw;
  outA = sumsA;
  outB = sumsB;
}`;

const VERTICAL_SOURCE = `${HEADER}
${SUMS_COMMON}
uniform sampler2D uSumsA;
uniform sampler2D uSumsB;
uniform sampler2D uStats;
uniform sampler2D uState;
uniform sampler2D uPreviousScore;
uniform float uOffsetIndex;
layout(location = 0) out vec4 outState;
layout(location = 1) out vec4 outScore;

float scoreAgainst(float sum, float squareSum, float crossSum, float meanReference, float varianceReference, float windowArea) {
  float mean = sum / windowArea;
  float variance = squareSum / windowArea - mean * mean;
  float covariance = crossSum / windowArea - meanReference * mean;
  return covariance / sqrt(max(varianceReference * variance, 1e-8));
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 sumsA = vec4(0.0);
  vec4 sumsB = vec4(0.0);
  for (int offset = -uRadius; offset <= uRadius; offset++) {
    ivec2 position = ivec2(pixel.x, reflectIndex(pixel.y + offset));
    sumsA += texelFetch(uSumsA, position, 0);
    sumsB.xy += texelFetch(uSumsB, position, 0).xy;
  }
  vec4 centre = texelFetch(uSumsB, pixel, 0);
  vec2 stats = texelFetch(uStats, pixel, 0).rg;
  float windowArea = float((2 * uRadius + 1) * (2 * uRadius + 1));
  float score0 = scoreAgainst(sumsA.x, sumsA.y, sumsA.z, stats.x, stats.y, windowArea);
  float score1 = scoreAgainst(sumsA.w, sumsB.x, sumsB.y, stats.x, stats.y, windowArea);
  bool referenceTextured = stats.y > ${MINIMUM_REFERENCE_VARIANCE.toExponential()};
  bool valid0 = centre.z > 0.5 && referenceTextured && !isnan(score0);
  bool valid1 = centre.w > 0.5 && referenceTextured && !isnan(score1);
  float total = (valid0 ? score0 : 0.0) + (valid1 ? score1 : 0.0);
  float weight = (valid0 ? 1.0 : 0.0) + (valid1 ? 1.0 : 0.0);
  float score = weight > 0.0 ? total / weight : ${UNMEASURED_SCORE.toFixed(1)};
  float comparable = weight > 0.0 ? score : -1.0;

  vec4 state = texelFetch(uState, pixel, 0);
  float best = state.x;
  float bestIndex = state.y;
  float lower = state.z;
  float upper = state.w;
  float previous = texelFetch(uPreviousScore, pixel, 0).r;
  if (bestIndex == uOffsetIndex - 1.0) {
    upper = score;
  }
  if (comparable > best) {
    best = comparable;
    bestIndex = uOffsetIndex;
    lower = previous;
    upper = ${UNMEASURED_SCORE.toFixed(1)};
  }
  outState = vec4(best, bestIndex, lower, upper);
  outScore = vec4(score, 0.0, 0.0, 0.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`The depth sweep shader did not compile: ${log}`);
  }
  return shader;
}

// The shaders are flagged for deletion once linked (or when anything fails), so only the program keeps them alive.
function createProgram(gl, fragmentSource) {
  const vertexShader = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
  let fragmentShader = null;
  let program = null;
  try {
    fragmentShader = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`The depth sweep program did not link: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  } catch (error) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
  }
}

// Creates every program, or none: a failure deletes the programs made before it.
function createPrograms(gl) {
  const sources = { warp: WARP_SOURCE, horizontal: HORIZONTAL_SOURCE, vertical: VERTICAL_SOURCE };
  const programs = {};
  try {
    for (const [name, source] of Object.entries(sources)) programs[name] = createProgram(gl, source);
  } catch (error) {
    for (const program of Object.values(programs)) gl.deleteProgram(program);
    throw error;
  }
  return programs;
}

function createFloatTexture(gl, resources, internalFormat, format, size, data) {
  const texture = gl.createTexture();
  resources.textures.push(texture);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, size, size, 0, format, gl.FLOAT, data);
  return texture;
}

function createFramebuffer(gl, resources, textures) {
  const framebuffer = gl.createFramebuffer();
  resources.framebuffers.push(framebuffer);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  textures.forEach((texture, index) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, texture, 0));
  gl.drawBuffers(textures.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('The float framebuffer is not complete on this GPU; the depth sweep needs rendering to RGBA32F textures (EXT_color_buffer_float).');
  }
  return framebuffer;
}

function bindTexture(gl, unit, texture) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
}

// A one-element array sets a float, a floatArray(...) sets a float[] uniform, any other array sets a vec3 or vec3[].
function floatArray(values) {
  return { floatArray: values };
}

function setUniforms(gl, program, values) {
  for (const [name, value] of Object.entries(values)) {
    const location = gl.getUniformLocation(program, name);
    if (value.floatArray) gl.uniform1fv(location, new Float32Array(value.floatArray));
    else if (value.length === 1) gl.uniform1f(location, value[0]);
    else gl.uniform3fv(location, new Float32Array(value));
  }
}

function setSamplers(gl, program, unitsByName) {
  for (const [name, unit] of Object.entries(unitsByName)) gl.uniform1i(gl.getUniformLocation(program, name), unit);
}

function uploadPhoto(gl, resources, photo, size) {
  const base = new Float32Array(size * size * 2);
  for (let index = 0; index < size * size; index++) {
    base[index * 2] = photo.usable[index] ? photo.prior[index] : UNUSABLE_PIXEL_DEPTH;
    base[index * 2 + 1] = photo.usable[index];
  }
  return {
    gray: createFloatTexture(gl, resources, gl.R32F, gl.RED, size, photo.gray),
    seenDepth: createFloatTexture(gl, resources, gl.R32F, gl.RED, size, photo.seenDepth),
    base: createFloatTexture(gl, resources, gl.RG32F, gl.RG, size, base),
    statistics: createFloatTexture(gl, resources, gl.RG32F, gl.RG, size, photo.statistics),
  };
}

function createPassTargets(gl, resources, size) {
  const empty = () => createFloatTexture(gl, resources, gl.RGBA32F, gl.RGBA, size, null);
  const targets = { warp: empty(), sumsA: empty(), sumsB: empty(), states: [empty(), empty()], scores: [empty(), empty()] };
  targets.warpFramebuffer = createFramebuffer(gl, resources, [targets.warp]);
  targets.sumsFramebuffer = createFramebuffer(gl, resources, [targets.sumsA, targets.sumsB]);
  targets.stateFramebuffers = [0, 1].map(side => createFramebuffer(gl, resources, [targets.states[side], targets.scores[side]]));
  return targets;
}

function resetStateTextures(gl, targets, size) {
  const initialState = createInitialState(size);
  const initialScore = new Float32Array(size * size * 4).fill(UNMEASURED_SCORE);
  for (const side of [0, 1]) {
    gl.bindTexture(gl.TEXTURE_2D, targets.states[side]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.FLOAT, initialState);
    gl.bindTexture(gl.TEXTURE_2D, targets.scores[side]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.FLOAT, initialScore);
  }
}

function flatten(vectors) {
  return vectors.flat();
}

function sweepPhoto(context, photoIndex) {
  const { gl, programs, uploads, targets, photos, resolved } = context;
  const { size, offsetCount, searchUnits, stepUnits, window, visibilityToleranceUnits } = resolved;
  const otherIndices = [0, 1, 2].filter(index => index !== photoIndex);
  const own = photos[photoIndex].basis;
  const others = otherIndices.map(index => photos[index].basis);
  resetStateTextures(gl, targets, size);

  gl.useProgram(programs.warp);
  setUniforms(gl, programs.warp, {
    uSize: [size], uTan: [own.tangent], uTolerance: [visibilityToleranceUnits],
    uEye: own.eye, uForward: own.forward, uRight: own.right, uUp: own.up,
    uOtherEye: flatten(others.map(basis => basis.eye)),
    uOtherForward: flatten(others.map(basis => basis.forward)),
    uOtherRight: flatten(others.map(basis => basis.right)),
    uOtherUp: flatten(others.map(basis => basis.up)),
    uOtherTan: floatArray(others.map(basis => basis.tangent)),
  });
  setSamplers(gl, programs.warp, { uBase: 0, uGray0: 1, uGray1: 2, uDepth0: 3, uDepth1: 4 });
  bindTexture(gl, 0, uploads[photoIndex].base);
  bindTexture(gl, 1, uploads[otherIndices[0]].gray);
  bindTexture(gl, 2, uploads[otherIndices[1]].gray);
  bindTexture(gl, 3, uploads[otherIndices[0]].seenDepth);
  bindTexture(gl, 4, uploads[otherIndices[1]].seenDepth);

  gl.useProgram(programs.horizontal);
  gl.uniform1f(gl.getUniformLocation(programs.horizontal, 'uSize'), size);
  gl.uniform1i(gl.getUniformLocation(programs.horizontal, 'uRadius'), (window - 1) / 2);
  setSamplers(gl, programs.horizontal, { uWarp: 5, uGray: 6 });
  bindTexture(gl, 5, targets.warp);
  bindTexture(gl, 6, uploads[photoIndex].gray);

  gl.useProgram(programs.vertical);
  gl.uniform1f(gl.getUniformLocation(programs.vertical, 'uSize'), size);
  gl.uniform1i(gl.getUniformLocation(programs.vertical, 'uRadius'), (window - 1) / 2);
  setSamplers(gl, programs.vertical, { uSumsA: 7, uSumsB: 8, uStats: 9, uState: 10, uPreviousScore: 11 });
  bindTexture(gl, 7, targets.sumsA);
  bindTexture(gl, 8, targets.sumsB);
  bindTexture(gl, 9, uploads[photoIndex].statistics);

  let readSide = 0;
  for (let offsetIndex = 0; offsetIndex < offsetCount; offsetIndex++) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.warpFramebuffer);
    gl.useProgram(programs.warp);
    gl.uniform1f(gl.getUniformLocation(programs.warp, 'uOffset'), -searchUnits + offsetIndex * stepUnits);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.sumsFramebuffer);
    gl.useProgram(programs.horizontal);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const writeSide = 1 - readSide;
    bindTexture(gl, 10, targets.states[readSide]);
    bindTexture(gl, 11, targets.scores[readSide]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.stateFramebuffers[writeSide]);
    gl.useProgram(programs.vertical);
    gl.uniform1f(gl.getUniformLocation(programs.vertical, 'uOffsetIndex'), offsetIndex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    readSide = writeSide;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.stateFramebuffers[readSide]);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  const state = new Float32Array(size * size * 4);
  gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, state);
  assertNoGlError(gl, size);
  return state;
}

// Without this a failed pass or read-back leaves the zero-filled buffer, which finishes as a clean all-NaN result.
function assertNoGlError(gl, size) {
  const error = gl.getError();
  if (gl.isContextLost()) {
    throw new Error('The WebGL context was lost during the depth sweep; create a new context and a new sweep with createDepthSweepGl.');
  }
  if (error !== gl.NO_ERROR) {
    throw new Error(`The GPU depth sweep failed with WebGL error 0x${error.toString(16)} at ${size} px; pass smaller photos or use sweepDepthCpu.`);
  }
}

function rendererName(gl) {
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  return debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

function releaseResources(gl, resources) {
  for (const texture of resources.textures) gl.deleteTexture(texture);
  for (const framebuffer of resources.framebuffers) gl.deleteFramebuffer(framebuffer);
  for (const vertexArray of resources.vertexArrays) gl.deleteVertexArray(vertexArray);
}

const SWEEP_TEXTURE_UNITS = 12;

// Each is switched to the value the passes need for the sweep and put back afterwards.
function sweepEnableFlags(gl) {
  return [
    gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.POLYGON_OFFSET_FILL, gl.RASTERIZER_DISCARD, gl.SCISSOR_TEST, gl.STENCIL_TEST,
    gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE,
  ];
}

function sweepPixelStores(gl) {
  return [
    [gl.UNPACK_FLIP_Y_WEBGL, false], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false], [gl.UNPACK_ALIGNMENT, 4], [gl.UNPACK_ROW_LENGTH, 0],
    [gl.UNPACK_SKIP_PIXELS, 0], [gl.UNPACK_SKIP_ROWS, 0], [gl.UNPACK_IMAGE_HEIGHT, 0], [gl.UNPACK_SKIP_IMAGES, 0],
    [gl.PACK_ALIGNMENT, 4], [gl.PACK_ROW_LENGTH, 0], [gl.PACK_SKIP_PIXELS, 0], [gl.PACK_SKIP_ROWS, 0],
  ];
}

/** Reads every piece of state the sweep changes, so `restoreCallerState` can put the caller's context back. */
function saveCallerState(gl) {
  const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
  const textureBindings = [];
  for (let unit = 0; unit < SWEEP_TEXTURE_UNITS; unit++) {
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
    packBuffer: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING),
    unpackBuffer: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING),
    colorMask: gl.getParameter(gl.COLOR_WRITEMASK),
    enabled: sweepEnableFlags(gl).map(flag => [flag, gl.isEnabled(flag)]),
    pixelStores: sweepPixelStores(gl).map(([name]) => [name, gl.getParameter(name)]),
    activeTexture,
    textureBindings,
  };
}

/** Sets the state the passes need: no discard, blending, depth, scissor or culling, no buffers bound to the pixel transfers, plain pixel storage. */
function prepareSweepState(gl, resources, size) {
  for (const flag of sweepEnableFlags(gl)) gl.disable(flag);
  for (const [name, value] of sweepPixelStores(gl)) gl.pixelStorei(name, value);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.colorMask(true, true, true, true);
  const vertexArray = gl.createVertexArray();
  resources.vertexArrays.push(vertexArray);
  gl.bindVertexArray(vertexArray);
  gl.viewport(0, 0, size, size);
}

function restoreCallerState(gl, saved) {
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
  gl.useProgram(saved.program);
  gl.viewport(...saved.viewport);
}

// Errors the caller left in the flag would be read as ours after the read-back.
function clearPendingErrors(gl) {
  for (let attempt = 0; attempt < 16; attempt++) {
    if (gl.getError() === gl.NO_ERROR) return;
  }
}

/**
 * Creates the WebGL2 depth sweep on a context. It needs EXT_color_buffer_float, which every desktop GPU and most phones offer.
 * `sweepDepth` takes the options of sweepDepthCpu with exactly 3 photos and up to 2048 px, and returns the same `{ depths, summary }`
 * (it needs `readPixels` of floats, so the call blocks until the GPU finishes). `renderer` names the GPU so a check can refuse a software renderer.
 *
 * @param {WebGL2RenderingContext} gl
 */
export function createDepthSweepGl(gl) {
  const isWebGl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  if (!isWebGl2) {
    throw new Error('createDepthSweepGl needs a WebGL2 context: pass canvas.getContext("webgl2").');
  }
  if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new Error('The depth sweep needs the WebGL2 extension EXT_color_buffer_float to render into float textures, and this GPU or browser does not offer it. Use sweepDepthCpu instead.');
  }
  const programs = createPrograms(gl);
  let disposed = false;

  function sweepDepth(options) {
    if (disposed) {
      throw new Error('This depth sweep was disposed and cannot run again; call createDepthSweepGl(gl) for a new one.');
    }
    const resolved = resolveSweepOptions(options, { maximumSize: MAXIMUM_GL_SWEEP_SIZE, photoCount: GL_SWEEP_PHOTO_COUNT, label: 'sweepDepth' });
    const photos = preparePhotos(resolved);
    const resources = { textures: [], framebuffers: [], vertexArrays: [] };
    const callerState = saveCallerState(gl);
    try {
      clearPendingErrors(gl);
      prepareSweepState(gl, resources, resolved.size);
      const uploads = photos.map(photo => uploadPhoto(gl, resources, photo, resolved.size));
      const targets = createPassTargets(gl, resources, resolved.size);
      const context = { gl, programs, uploads, targets, photos, resolved };
      const states = photos.map((_, photoIndex) => sweepPhoto(context, photoIndex));
      return finishSweep(states, photos, resolved);
    } finally {
      releaseResources(gl, resources);
      restoreCallerState(gl, callerState);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const program of Object.values(programs)) gl.deleteProgram(program);
  }

  return { sweepDepth, dispose, renderer: rendererName(gl) };
}
