// Lazy-loaded capture and encoding pipeline for Studio exports: path-traced stills with OIDN/wavelet denoising,
// 16-bit PNG and multi-layer OpenEXR float readback, turntable and MP4 video frame capture, and OBJ/STL/PLY mesh export.
// Loaded on demand from studio-output-capture.js so initial Studio startup stays lean.

import { PNG_SIGNATURE, pngChunk } from './export-png.js';
import { clayPartsFor } from './clay-look.js';
import { drawFor } from './part-display-draw.js';
import { drawAtOutputSize } from './studio-output-capture.js';

export const FLOAT_EXPORT_FORMATS = Object.freeze(['png16', 'exr']);
export const MESH_EXPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply']);
export const VIDEO_CLIP_FORMATS = Object.freeze(['mp4', 'webm', 'gif']);

const VIDEO_CLIP_MIME_TYPES = Object.freeze({
  mp4: 'video/mp4',
  webm: 'video/webm',
  gif: 'image/gif',
});
const MAXIMUM_GIF_FPS = 50;
const MAXIMUM_GIF_FRAME_PIXELS = 12_500_000;

const MAXIMUM_STORED_ZLIB_BLOCK = 65535;
const PNG_COLOR_TYPES = Object.freeze({ 1: 0, 3: 2, 4: 6 });
const EXR_MAGIC = Object.freeze([0x76, 0x2f, 0x31, 0x01]);
const EXR_VERSION = Object.freeze([2, 0, 0, 0]);
const EXR_NO_COMPRESSION = 0;
const EXR_HALF_TYPE = 1;
const EXR_FLOAT_TYPE = 2;
const HALF_FLOAT_MAX = 65504;
const MINIMUM_SAMPLES = 1;
const MAXIMUM_SAMPLES = 1024;
const MINIMUM_TURNTABLE_FRAMES = 2;
const MAXIMUM_TURNTABLE_FRAMES = 120;
const MINIMUM_TURNTABLE_ANGLE = 15;
const MAXIMUM_TURNTABLE_ANGLE = 360;
const MINIMUM_VIDEO_FPS = 1;
const MAXIMUM_VIDEO_FPS = 60;
const MINIMUM_VIDEO_DURATION = 0.1;
const MAXIMUM_VIDEO_DURATION = 60;

// Computed specifier keeps Node-only child_process/fs code in denoise-oidn.js out of browser bundles.
const OIDN_MODULE_SPECIFIER = `./denoise-${'oidn.js'}`;
const float32Scratch = new Float32Array(1);
const uint32Scratch = new Uint32Array(float32Scratch.buffer);

async function defaultLoadPathTracer() {
  return import('./path-tracer.js');
}

async function defaultLoadFloatOutput() {
  return import('./float-output.js');
}

async function defaultLoadExportMesh() {
  return import('./export-mesh.js');
}

async function defaultLoadClipFormats() {
  return import('./export-clip-formats.js');
}

async function defaultLoadOidn(nodeVersions = globalThis.process?.versions) {
  if (!nodeVersions?.node) {
    return null;
  }
  const oidnModule = await import(OIDN_MODULE_SPECIFIER);
  return oidnModule.findOidnBinary() ? oidnModule : null;
}

function assertPositiveDimensions(width, height, label) {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError(`${label} requires positive integer width and height.`);
  }
}

function assertNotAborted(signal, label) {
  if (signal?.aborted) {
    throw new Error(`${label} was canceled.`);
  }
}

function adler32(bytes) {
  let low = 1;
  let high = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    low = (low + bytes[index]) % 65521;
    high = (high + low) % 65521;
  }
  return ((high << 16) | low) >>> 0;
}

function storedZlib(raw) {
  const blockCount = Math.max(1, Math.ceil(raw.length / MAXIMUM_STORED_ZLIB_BLOCK));
  const output = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  const view = new DataView(output.buffer);
  output[0] = 0x78;
  output[1] = 0x01;
  let writeOffset = 2;
  for (let block = 0; block < blockCount; block += 1) {
    const start = block * MAXIMUM_STORED_ZLIB_BLOCK;
    const length = Math.min(MAXIMUM_STORED_ZLIB_BLOCK, raw.length - start);
    output[writeOffset] = block === blockCount - 1 ? 1 : 0;
    view.setUint16(writeOffset + 1, length, true);
    view.setUint16(writeOffset + 3, ~length & 0xffff, true);
    output.set(raw.subarray(start, start + length), writeOffset + 5);
    writeOffset += 5 + length;
  }
  view.setUint32(writeOffset, adler32(raw));
  return output;
}

function concatenateByteArrays(chunks) {
  const totalBytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/** Converts a finite float to IEEE 754 binary16 bits, clamped to the finite half-float range. */
export function toHalfFloatBits(value) {
  const clamped = Number.isNaN(value) ? 0 : Math.min(HALF_FLOAT_MAX, Math.max(-HALF_FLOAT_MAX, value));
  float32Scratch[0] = clamped;
  const bits = uint32Scratch[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  const mantissa = bits & 0x7fffff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    const shifted = (mantissa | 0x800000) >> (1 - exponent);
    return sign | ((shifted + 0x1000) >> 13);
  }
  return sign | (((exponent << 10) | (mantissa >> 13)) + ((mantissa >> 12) & 1));
}

function clampToSixteenBitSample(value) {
  const finite = Number.isFinite(value) ? value : 0;
  return Math.round(Math.min(1, Math.max(0, finite)) * 65535);
}

/**
 * Encodes RGBA float32 (or uint16) pixels into a 16-bit PNG Uint8Array using stored zlib blocks, so it works in
 * both browsers and Node without native dependencies. Set `flipRows: true` for WebGL bottom-to-top readbacks.
 */
export function encodePng16Output({ pixels, width, height, channels = 4, flipRows = true }) {
  assertPositiveDimensions(width, height, 'PNG 16-bit export');
  if (!Object.hasOwn(PNG_COLOR_TYPES, channels)) {
    throw new RangeError('PNG 16-bit export requires channels to be 1, 3 or 4.');
  }
  const sourceChannels = pixels instanceof Float32Array && pixels.length === width * height * 4 ? 4 : channels;
  const needed = width * height * sourceChannels;
  if (!pixels || pixels.length < needed) {
    throw new RangeError(`PNG 16-bit export needs at least ${needed} pixel values for ${width} x ${height}.`);
  }
  const isFloatInput = pixels instanceof Float32Array;
  const rowBytes = width * channels * 2;
  const raw = new Uint8Array((rowBytes + 1) * height);
  const rawView = new DataView(raw.buffer);
  for (let row = 0; row < height; row += 1) {
    const sourceRow = flipRows ? height - 1 - row : row;
    const rowStart = row * (rowBytes + 1);
    raw[rowStart] = 0;
    for (let column = 0; column < width; column += 1) {
      const sourceOffset = (sourceRow * width + column) * sourceChannels;
      const targetOffset = rowStart + 1 + column * channels * 2;
      for (let channel = 0; channel < channels; channel += 1) {
        const rawSample = pixels[sourceOffset + channel];
        const sample = isFloatInput
          ? clampToSixteenBitSample(rawSample)
          : Math.min(65535, Math.max(0, Math.round(rawSample)));
        rawView.setUint16(targetOffset + channel * 2, sample, false);
      }
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width, false);
  headerView.setUint32(4, height, false);
  header[8] = 16;
  header[9] = PNG_COLOR_TYPES[channels];
  return concatenateByteArrays([
    Uint8Array.from(PNG_SIGNATURE),
    pngChunk('IHDR', header),
    pngChunk('IDAT', storedZlib(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function encodeLatin1(text) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function int32Bytes(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return bytes;
}

function float32Bytes(values) {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return bytes;
}

function exrAttribute(name, type, valueBytes) {
  return concatenateByteArrays([
    encodeLatin1(`${name}\0${type}\0`),
    int32Bytes(valueBytes.byteLength),
    valueBytes,
  ]);
}

function exrBox2i(minX, minY, maxX, maxY) {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, minX, true);
  view.setInt32(4, minY, true);
  view.setInt32(8, maxX, true);
  view.setInt32(12, maxY, true);
  return bytes;
}

function exrChannelListBytes(channels) {
  const parts = channels.map(({ name, pixelType }) => {
    const entry = new Uint8Array(name.length + 1 + 16);
    entry.set(encodeLatin1(name), 0);
    const view = new DataView(entry.buffer);
    view.setInt32(name.length + 1, pixelType, true);
    view.setInt32(name.length + 9, 1, true);
    view.setInt32(name.length + 13, 1, true);
    return entry;
  });
  parts.push(new Uint8Array(1));
  return concatenateByteArrays(parts);
}

function extractLayerChannels(layer, width, height, flipRows) {
  if (!layer || typeof layer.name !== 'string' || layer.name.trim().length === 0) {
    throw new TypeError('Multi-layer EXR export requires each layer to have a non-empty name.');
  }
  const expectedPixels = width * height * 4;
  if (!(layer.pixels instanceof Float32Array) || layer.pixels.length < expectedPixels) {
    throw new RangeError(`EXR layer "${layer.name}" needs a Float32Array with at least ${expectedPixels} RGBA floats.`);
  }
  const channelSpecs = layer.channels ?? (layer.name === 'depth'
    ? [{ suffix: 'Z', component: 0, type: 'float' }]
    : [
      { suffix: 'R', component: 0, type: layer.type ?? 'half' },
      { suffix: 'G', component: 1, type: layer.type ?? 'half' },
      { suffix: 'B', component: 2, type: layer.type ?? 'half' },
      ...(layer.hasAlpha ? [{ suffix: 'A', component: 3, type: layer.type ?? 'half' }] : []),
    ]);
  return channelSpecs.map(spec => {
    const values = new Float32Array(width * height);
    for (let row = 0; row < height; row += 1) {
      const sourceRow = flipRows ? height - 1 - row : row;
      for (let column = 0; column < width; column += 1) {
        values[row * width + column] = layer.pixels[(sourceRow * width + column) * 4 + spec.component];
      }
    }
    return {
      name: `${layer.name}.${spec.suffix}`,
      pixelType: spec.type === 'float' ? EXR_FLOAT_TYPE : EXR_HALF_TYPE,
      values,
    };
  });
}

/**
 * Encodes one or more RGBA float layers into a valid uncompressed scanline OpenEXR 2.0 Uint8Array.
 * Each layer is `{ name, pixels: Float32Array, hasAlpha?, type?: 'half' | 'float', channels? }`.
 */
export function encodeMultiLayerExrOutput({ width, height, layers, flipRows = true }) {
  assertPositiveDimensions(width, height, 'Multi-layer EXR export');
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new TypeError('Multi-layer EXR export requires a non-empty layers array.');
  }
  const channels = layers
    .flatMap(layer => extractLayerChannels(layer, width, height, flipRows))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const bytesPerPixel = channels.reduce((sum, channel) => sum + (channel.pixelType === EXR_FLOAT_TYPE ? 4 : 2), 0);
  const header = concatenateByteArrays([
    Uint8Array.from([...EXR_MAGIC, ...EXR_VERSION]),
    exrAttribute('channels', 'chlist', exrChannelListBytes(channels)),
    exrAttribute('compression', 'compression', Uint8Array.from([EXR_NO_COMPRESSION])),
    exrAttribute('dataWindow', 'box2i', exrBox2i(0, 0, width - 1, height - 1)),
    exrAttribute('displayWindow', 'box2i', exrBox2i(0, 0, width - 1, height - 1)),
    exrAttribute('lineOrder', 'lineOrder', Uint8Array.from([0])),
    exrAttribute('pixelAspectRatio', 'float', float32Bytes([1])),
    exrAttribute('screenWindowCenter', 'v2f', float32Bytes([0, 0])),
    exrAttribute('screenWindowWidth', 'float', float32Bytes([1])),
    new Uint8Array(1),
  ]);
  const scanlineDataBytes = width * bytesPerPixel;
  const scanlineBlocks = [];
  for (let row = 0; row < height; row += 1) {
    const block = new Uint8Array(8 + scanlineDataBytes);
    const view = new DataView(block.buffer);
    view.setInt32(0, row, true);
    view.setInt32(4, scanlineDataBytes, true);
    let offset = 8;
    for (const channel of channels) {
      for (let column = 0; column < width; column += 1) {
        const value = channel.values[row * width + column];
        if (channel.pixelType === EXR_FLOAT_TYPE) {
          view.setFloat32(offset, value, true);
          offset += 4;
        } else {
          view.setUint16(offset, toHalfFloatBits(value), true);
          offset += 2;
        }
      }
    }
    scanlineBlocks.push(block);
  }
  const offsetTable = new Uint8Array(height * 8);
  const tableView = new DataView(offsetTable.buffer);
  let cursor = header.byteLength + offsetTable.byteLength;
  for (let row = 0; row < height; row += 1) {
    tableView.setBigUint64(row * 8, BigInt(cursor), true);
    cursor += scanlineBlocks[row].byteLength;
  }
  return concatenateByteArrays([header, offsetTable, ...scanlineBlocks]);
}

/**
 * Resolves the path tracer denoiser from the UI toggle: when `oidnDenoise` is true, tries OIDN and falls back cleanly
 * to the built-in wavelet denoiser when the native OIDN binary is unavailable.
 */
export async function resolveDenoiserChoice({ oidnDenoise = true, loadOidn = defaultLoadOidn, nodeVersions } = {}) {
  if (!oidnDenoise) {
    return { denoise: 'none', denoiser: null, note: null };
  }
  const denoiser = await loadOidn(nodeVersions);
  if (denoiser) {
    return { denoise: 'oidn', denoiser, note: null };
  }
  return {
    denoise: 'wavelet',
    denoiser: null,
    note: 'OIDN binary unavailable; fell back to built-in wavelet denoiser.',
  };
}

/**
 * Lazily runs the path tracer at `output` dimensions with optional OIDN denoising (and automatic wavelet fallback).
 */
export async function capturePathTracedOutput({
  parts,
  environment = {},
  camera,
  output,
  samples = 64,
  bounces = 8,
  oidnDenoise = true,
  backend,
  viewTransform = 'aces',
  look = null,
  exposure = 1,
  loadPathTracer = defaultLoadPathTracer,
  loadOidn = defaultLoadOidn,
  onProgress,
  signal,
}) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('Path traced capture requires a non-empty parts array.');
  }
  if (!camera || typeof camera !== 'object') {
    throw new TypeError('Path traced capture requires a camera object.');
  }
  assertPositiveDimensions(output?.width, output?.height, 'Path traced capture');
  if (!Number.isInteger(samples) || samples < MINIMUM_SAMPLES || samples > MAXIMUM_SAMPLES) {
    throw new RangeError(`Path traced capture samples must be an integer from ${MINIMUM_SAMPLES} to ${MAXIMUM_SAMPLES}.`);
  }
  assertNotAborted(signal, 'Path traced capture');

  const pathTracer = await loadPathTracer();
  const choice = await resolveDenoiserChoice({ oidnDenoise, loadOidn });
  assertNotAborted(signal, 'Path traced capture');

  const renderableParts = parts.filter(part => drawFor(part, 'render') !== 'skip');
  const traced = await pathTracer.renderPathTracedImage(
    { parts: clayPartsFor(renderableParts, Boolean(environment?.clay)), environment, camera },
    {
      width: output.width,
      height: output.height,
      samples,
      bounces,
      denoise: choice.denoise,
      ...(backend ? { backend } : {}),
      viewTransform,
      look,
      exposure,
      onProgress,
      signal,
    },
  );
  assertNotAborted(signal, 'Path traced capture');

  let linear = traced.linear;
  let rgba = traced.rgba;
  let denoiserUsed = choice.denoise;
  let denoiserNote = choice.note;

  if (choice.denoise === 'oidn' && choice.denoiser && traced.features) {
    try {
      const denoisedRgb = await choice.denoiser.denoiseWithOidn({
        width: output.width,
        height: output.height,
        color: traced.features.color,
        albedo: traced.features.albedo,
        normal: traced.features.normal,
      });
      linear = denoisedRgb;
      rgba = pathTracer.toneMapToRgba8(denoisedRgb, output.width, output.height, { viewTransform, look, exposure });
    } catch (error) {
      denoiserUsed = 'wavelet';
      denoiserNote = `OIDN failed (${error.message}); kept fallback output.`;
    }
  }

  return {
    width: output.width,
    height: output.height,
    rgba,
    linear,
    report: traced.report,
    denoiserUsed,
    denoiserNote,
  };
}

/**
 * Lazily reads float pixels via `src/float-output.js` and encodes either a 16-bit PNG or a multi-layer OpenEXR.
 */
export async function captureFloatOutput({
  record,
  canvas,
  format,
  passes = [],
  region,
  renderPass,
  loadFloatOutput = defaultLoadFloatOutput,
}) {
  if (!FLOAT_EXPORT_FORMATS.includes(format)) {
    throw new RangeError(`Float output format must be one of ${FLOAT_EXPORT_FORMATS.join(', ')}.`);
  }
  if (!record?.renderer || !canvas) {
    throw new TypeError('Float output capture requires a record with a renderer and a canvas.');
  }
  const floatOutput = await loadFloatOutput();
  const target = floatOutput.outputFor(record, canvas);
  const width = region?.width ?? canvas.width;
  const height = region?.height ?? canvas.height;
  const beautyPixels = floatOutput.readFloatPixels(record.renderer.backend ?? record.renderer.context, target.framebuffer, canvas.width, canvas.height, region);
  if (format === 'png16') {
    const bytes = encodePng16Output({ pixels: beautyPixels, width, height, channels: 4, flipRows: true });
    return { format: 'png16', width, height, bytes, mimeType: 'image/png', layers: ['Combined'] };
  }
  const layers = [{ name: 'Combined', pixels: beautyPixels, hasAlpha: true, type: 'half' }];
  for (const passName of passes) {
    if (typeof renderPass === 'function') {
      await renderPass(passName);
    }
    const passFramebuffer = record.renderer.passSupport?.framebuffer;
    if (!passFramebuffer) {
      throw new Error(`Multi-layer EXR pass "${passName}" requires installRenderPasses(renderer) to provide a pass framebuffer.`);
    }
    const passPixels = floatOutput.readFloatPixels(record.renderer.backend ?? record.renderer.context, passFramebuffer, canvas.width, canvas.height, region);
    layers.push({ name: passName, pixels: passPixels, hasAlpha: false, type: passName === 'depth' ? 'float' : 'half' });
  }
  const bytes = encodeMultiLayerExrOutput({ width, height, layers, flipRows: true });
  return { format: 'exr', width, height, bytes, mimeType: 'image/x-exr', layers: layers.map(layer => layer.name) };
}

function rotatePointAroundTargetY(eye, target, angleRadians) {
  const offsetX = eye[0] - target[0];
  const offsetY = eye[1] - target[1];
  const offsetZ = eye[2] - target[2];
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return [
    target[0] + offsetX * cosine + offsetZ * sine,
    target[1] + offsetY,
    target[2] - offsetX * sine + offsetZ * cosine,
  ];
}

function readCameraPose(controller) {
  const camera = controller.scene?.camera ?? controller.exportRecipe?.()?.camera;
  if (!camera?.eye || !camera?.target) {
    throw new TypeError('Turntable capture requires a controller with a scene camera (eye and target).');
  }
  return {
    eye: [...camera.eye],
    target: [...camera.target],
    up: [...(camera.up ?? [0, 1, 0])],
  };
}

/**
 * Orbits the camera across `frames` angles spanning `angleDegrees`, draws each frame at `output` size, and restores
 * the starting camera pose before returning.
 */
export async function captureTurntableOutput({
  canvas,
  controller,
  renderer,
  output,
  frames = 24,
  angleDegrees = 360,
  captureFrame,
  onProgress,
  signal,
}) {
  if (!Number.isInteger(frames) || frames < MINIMUM_TURNTABLE_FRAMES || frames > MAXIMUM_TURNTABLE_FRAMES) {
    throw new RangeError(`Turntable frames must be an integer from ${MINIMUM_TURNTABLE_FRAMES} to ${MAXIMUM_TURNTABLE_FRAMES}.`);
  }
  if (typeof angleDegrees !== 'number' || !Number.isFinite(angleDegrees) || angleDegrees < MINIMUM_TURNTABLE_ANGLE || angleDegrees > MAXIMUM_TURNTABLE_ANGLE) {
    throw new RangeError(`Turntable angle must be a number from ${MINIMUM_TURNTABLE_ANGLE} to ${MAXIMUM_TURNTABLE_ANGLE} degrees.`);
  }
  if (typeof captureFrame !== 'function') {
    throw new TypeError('Turntable capture requires a captureFrame callback.');
  }
  assertPositiveDimensions(output?.width, output?.height, 'Turntable capture');
  const initialPose = readCameraPose(controller);
  const applyCamera = pose => {
    if (typeof controller.setCamera === 'function') {
      controller.setCamera(pose);
    } else if (controller.scene?.camera) {
      controller.scene.camera.eye = [...pose.eye];
      controller.scene.camera.target = [...pose.target];
      controller.scene.camera.up = [...pose.up];
    }
  };
  const results = [];
  const totalRadians = (angleDegrees * Math.PI) / 180;
  try {
    for (let index = 0; index < frames; index += 1) {
      assertNotAborted(signal, 'Turntable capture');
      const fraction = angleDegrees === 360 ? index / frames : index / (frames - 1);
      const angleRadians = fraction * totalRadians;
      applyCamera({
        eye: rotatePointAroundTargetY(initialPose.eye, initialPose.target, angleRadians),
        target: initialPose.target,
        up: initialPose.up,
      });
      const frame = await drawAtOutputSize({
        canvas,
        controller,
        renderer,
        output,
        draw: () => captureFrame(index, angleRadians),
      });
      results.push({ index, angleDegrees: (angleRadians * 180) / Math.PI, frame });
      onProgress?.({ completed: index + 1, total: frames, fraction: (index + 1) / frames });
    }
  } finally {
    applyCamera(initialPose);
  }
  return {
    format: 'turntable',
    width: output.width,
    height: output.height,
    frameCount: results.length,
    angleDegrees,
    frames: results,
  };
}

/**
 * Steps scene time across `fps * durationSeconds` frames, captures each frame at `output` size, and encodes an MP4,
 * WebM or GIF clip (delegating to `encodeVideo` when provided, or using the lazy browser clip encoder for WebM and
 * GIF), restoring the initial scene time in finally.
 */
export async function captureVideoOutput({
  canvas,
  controller,
  renderer,
  output,
  format = 'mp4',
  fps = 30,
  durationSeconds = 4,
  captureFrame,
  encodeVideo,
  loadClipFormats = defaultLoadClipFormats,
  onProgress,
  signal,
}) {
  if (!VIDEO_CLIP_FORMATS.includes(format)) {
    throw new RangeError(`Video format must be one of ${VIDEO_CLIP_FORMATS.join(', ')}.`);
  }
  const maximumFps = format === 'gif' ? MAXIMUM_GIF_FPS : MAXIMUM_VIDEO_FPS;
  if (!Number.isInteger(fps) || fps < MINIMUM_VIDEO_FPS || fps > maximumFps) {
    throw new RangeError(format === 'gif'
      ? `GIF export requires integer FPS from ${MINIMUM_VIDEO_FPS} to ${MAXIMUM_GIF_FPS}; lower FPS or use WebM.`
      : `Video FPS must be an integer from ${MINIMUM_VIDEO_FPS} to ${MAXIMUM_VIDEO_FPS}.`);
  }
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < MINIMUM_VIDEO_DURATION || durationSeconds > MAXIMUM_VIDEO_DURATION) {
    throw new RangeError(`Video duration must be a number from ${MINIMUM_VIDEO_DURATION} to ${MAXIMUM_VIDEO_DURATION} seconds.`);
  }
  if (typeof captureFrame !== 'function') {
    throw new TypeError('Video capture requires a captureFrame callback.');
  }
  assertPositiveDimensions(output?.width, output?.height, 'Video capture');
  const frameCount = Math.max(1, Math.round(fps * durationSeconds));
  if (format === 'gif') {
    const framePixels = output.width * output.height * frameCount;
    if (framePixels > MAXIMUM_GIF_FRAME_PIXELS) {
      throw new RangeError(`GIF export keeps every frame in memory to build its palette: frames x width x height must not exceed ${MAXIMUM_GIF_FRAME_PIXELS} (got ${framePixels}). Pass a shorter duration, a lower fps or a smaller size, or use WebM.`);
    }
  }
  const mimeType = VIDEO_CLIP_MIME_TYPES[format];
  const initialTime = controller.time ?? 0;
  const capturedFrames = [];
  try {
    for (let index = 0; index < frameCount; index += 1) {
      assertNotAborted(signal, 'Video capture');
      const timeSeconds = index / fps;
      controller.setTime?.(timeSeconds);
      const frame = await drawAtOutputSize({
        canvas,
        controller,
        renderer,
        output,
        draw: () => captureFrame(index, timeSeconds),
      });
      capturedFrames.push({ index, timeSeconds, frame });
      onProgress?.({ completed: index + 1, total: frameCount, fraction: (index + 1) / frameCount });
    }
  } finally {
    controller.setTime?.(initialTime);
  }
  let encoded = null;
  if (typeof encodeVideo === 'function') {
    encoded = await encodeVideo({ format, frames: capturedFrames, width: output.width, height: output.height, fps, mimeType });
  } else if (format === 'gif' || format === 'webm') {
    const clipFormats = await loadClipFormats();
    encoded = format === 'gif'
      ? clipFormats.encodeGifOutput({ frames: capturedFrames, width: output.width, height: output.height, fps })
      : await clipFormats.encodeWebmOutput({ frames: capturedFrames, width: output.width, height: output.height, fps });
  }
  return {
    format,
    width: output.width,
    height: output.height,
    fps,
    durationSeconds,
    frameCount,
    frames: capturedFrames,
    bytes: encoded?.bytes ?? null,
    mimeType,
  };
}

/**
 * Lazily loads `src/export-mesh.js` and exports scene parts as OBJ + MTL, binary STL or binary PLY, written in `unit` ('m', 'cm', 'mm',
 * 'in' or 'ft'; the library default when omitted) with `up` ('y' or 'z') pointing up.
 */
export async function exportMeshOutput({
  parts,
  format,
  unit,
  up,
  mtlFilename = 'model.mtl',
  loadExportMesh = defaultLoadExportMesh,
}) {
  if (!MESH_EXPORT_FORMATS.includes(format)) {
    throw new RangeError(`Mesh export format must be one of ${MESH_EXPORT_FORMATS.join(', ')}.`);
  }
  const meshExporter = await loadExportMesh();
  if (format === 'obj') {
    const exported = meshExporter.exportObj(parts, { mtlFilename, unit, up });
    const encoder = new TextEncoder();
    return {
      format: 'obj',
      obj: exported.obj,
      mtl: exported.mtl,
      mtlFilename,
      bytes: encoder.encode(exported.obj),
      mtlBytes: encoder.encode(exported.mtl),
      mimeType: 'text/plain',
    };
  }
  if (format === 'ply') {
    return {
      format: 'ply',
      bytes: new Uint8Array(meshExporter.exportPly(parts, { unit, up })),
      mimeType: 'application/octet-stream',
    };
  }
  const buffer = meshExporter.exportStl(parts, { unit, up });
  return {
    format: 'stl',
    bytes: new Uint8Array(buffer),
    mimeType: 'model/stl',
  };
}
