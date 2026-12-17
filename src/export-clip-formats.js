// Browser- and Node-safe encoders for animated GIF89a and WebM (VP9/VP8) video clips, loaded lazily from
// studio-export-pipeline.js so Studio startup never pays for clip encoding until a person exports a clip.

export const MAXIMUM_GIF_FPS = 50;
export const MAXIMUM_GIF_FRAME_PIXELS = 12_500_000;
const MAXIMUM_GIF_DIMENSION = 65535;
const GIF_PALETTE_SIZE = 256;
const GIF_SAMPLE_LIMIT = 16384;
const GIF_MIN_CODE_SIZE = 8;
const GIF_CLEAR_CODE = 1 << GIF_MIN_CODE_SIZE;
const GIF_EOI_CODE = GIF_CLEAR_CODE + 1;
const GIF_MAX_CODE = 4095;
const LZW_TABLE_SIZE = 8192;
const LZW_TABLE_MASK = LZW_TABLE_SIZE - 1;
const MAX_CLUSTER_SPAN_MS = 30000;
const NANOSECONDS_PER_SECOND = 1_000_000_000;
const MICROSECONDS_PER_SECOND = 1_000_000;
const WEBM_CODEC_PROFILES = Object.freeze([
  Object.freeze({ id: 'vp9', webCodecs: 'vp09.00.10.08', codecId: 'V_VP9', mime: 'video/webm;codecs=vp9' }),
  Object.freeze({ id: 'vp8', webCodecs: 'vp8', codecId: 'V_VP8', mime: 'video/webm;codecs=vp8' }),
]);

function concatenateBytes(parts) {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function asciiBytes(text) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function extractRgbaFrame(entry, expectedBytes, index, label) {
  const candidate = entry instanceof Uint8Array || entry instanceof Uint8ClampedArray
    ? entry
    : entry?.rgba ?? entry?.frame?.rgba ?? entry?.frame;
  if (!(candidate instanceof Uint8Array || candidate instanceof Uint8ClampedArray) || candidate.length < expectedBytes) {
    throw new TypeError(`${label} frame ${index} must provide an RGBA Uint8Array or Uint8ClampedArray with at least ${expectedBytes} bytes.`);
  }
  return candidate;
}

function sampleClipColors(rgbaFrames, width, height) {
  const pixelsPerFrame = width * height;
  const totalPixels = pixelsPerFrame * rgbaFrames.length;
  const stride = Math.max(1, Math.floor(totalPixels / GIF_SAMPLE_LIMIT));
  const samples = [];
  for (let frameIndex = 0; frameIndex < rgbaFrames.length; frameIndex += 1) {
    const rgba = rgbaFrames[frameIndex];
    const startOffset = frameIndex % stride;
    for (let pixel = startOffset; pixel < pixelsPerFrame; pixel += stride) {
      const offset = pixel * 4;
      samples.push([rgba[offset], rgba[offset + 1], rgba[offset + 2]]);
    }
  }
  return samples;
}

function bucketRange(bucket) {
  let minR = 255;
  let maxR = 0;
  let minG = 255;
  let maxG = 0;
  let minB = 255;
  let maxB = 0;
  for (let index = 0; index < bucket.length; index += 1) {
    const [red, green, blue] = bucket[index];
    if (red < minR) minR = red;
    if (red > maxR) maxR = red;
    if (green < minG) minG = green;
    if (green > maxG) maxG = green;
    if (blue < minB) minB = blue;
    if (blue > maxB) maxB = blue;
  }
  const spanR = maxR - minR;
  const spanG = maxG - minG;
  const spanB = maxB - minB;
  const channel = spanG >= spanR && spanG >= spanB ? 1 : spanR >= spanB ? 0 : 2;
  const span = Math.max(spanR, spanG, spanB);
  return { channel, span };
}

function buildMedianCutPalette(rgbaFrames, width, height) {
  const samples = sampleClipColors(rgbaFrames, width, height);
  const buckets = [samples];
  while (buckets.length < GIF_PALETTE_SIZE) {
    let bestIndex = -1;
    let bestSpan = 0;
    let bestChannel = 0;
    for (let index = 0; index < buckets.length; index += 1) {
      const bucket = buckets[index];
      if (bucket.length < 2) continue;
      const { channel, span } = bucketRange(bucket);
      if (span > bestSpan) {
        bestSpan = span;
        bestIndex = index;
        bestChannel = channel;
      }
    }
    if (bestIndex < 0) break;
    const chosen = buckets[bestIndex];
    chosen.sort((left, right) => left[bestChannel] - right[bestChannel]);
    const midpoint = chosen.length >> 1;
    buckets.splice(bestIndex, 1, chosen.slice(0, midpoint), chosen.slice(midpoint));
  }
  const palette = new Uint8Array(GIF_PALETTE_SIZE * 3);
  for (let index = 0; index < buckets.length; index += 1) {
    const bucket = buckets[index];
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let item = 0; item < bucket.length; item += 1) {
      sumR += bucket[item][0];
      sumG += bucket[item][1];
      sumB += bucket[item][2];
    }
    const count = bucket.length || 1;
    palette[index * 3] = Math.round(sumR / count);
    palette[index * 3 + 1] = Math.round(sumG / count);
    palette[index * 3 + 2] = Math.round(sumB / count);
  }
  return { palette, usedColors: Math.max(1, buckets.length) };
}

function mapFrameToPalette(rgba, pixelCount, palette, usedColors, cache) {
  const indexed = new Uint8Array(pixelCount);
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const offset = pixel * 4;
    const red = rgba[offset];
    const green = rgba[offset + 1];
    const blue = rgba[offset + 2];
    const key = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3);
    let nearest = cache[key];
    if (nearest < 0) {
      let bestDistance = Number.POSITIVE_INFINITY;
      nearest = 0;
      for (let entry = 0; entry < usedColors; entry += 1) {
        const deltaR = red - palette[entry * 3];
        const deltaG = green - palette[entry * 3 + 1];
        const deltaB = blue - palette[entry * 3 + 2];
        const distance = deltaR * deltaR + deltaG * deltaG + deltaB * deltaB;
        if (distance < bestDistance) {
          bestDistance = distance;
          nearest = entry;
          if (distance === 0) break;
        }
      }
      cache[key] = nearest;
    }
    indexed[pixel] = nearest;
  }
  return indexed;
}

function lzwEncodeIndices(indices) {
  const tableKeys = new Int32Array(LZW_TABLE_SIZE).fill(-1);
  const tableValues = new Int32Array(LZW_TABLE_SIZE);
  const subBlocks = [];
  let blockBuffer = new Uint8Array(256);
  let blockLength = 0;
  let bitBuffer = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (blockLength === 0) return;
    blockBuffer[0] = blockLength;
    subBlocks.push(blockBuffer.slice(0, blockLength + 1));
    blockBuffer = new Uint8Array(256);
    blockLength = 0;
  };

  const emitCode = (code, width) => {
    bitBuffer |= code << bitCount;
    bitCount += width;
    while (bitCount >= 8) {
      blockLength += 1;
      blockBuffer[blockLength] = bitBuffer & 0xff;
      bitBuffer >>>= 8;
      bitCount -= 8;
      if (blockLength === 255) flushSubBlock();
    }
  };

  let codeSize = GIF_MIN_CODE_SIZE + 1;
  let nextCode = GIF_EOI_CODE + 1;
  emitCode(GIF_CLEAR_CODE, codeSize);

  let prefix = indices[0];
  for (let index = 1; index < indices.length; index += 1) {
    const suffix = indices[index];
    const combined = (prefix << 8) | suffix;
    let slot = ((prefix << 5) ^ suffix) & LZW_TABLE_MASK;
    let matched = -1;
    while (tableKeys[slot] !== -1) {
      if (tableKeys[slot] === combined) {
        matched = tableValues[slot];
        break;
      }
      slot = (slot + 1) & LZW_TABLE_MASK;
    }
    if (matched !== -1) {
      prefix = matched;
      continue;
    }
    emitCode(prefix, codeSize);
    if (nextCode <= GIF_MAX_CODE) {
      tableKeys[slot] = combined;
      tableValues[slot] = nextCode;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
      nextCode += 1;
    } else {
      emitCode(GIF_CLEAR_CODE, codeSize);
      tableKeys.fill(-1);
      codeSize = GIF_MIN_CODE_SIZE + 1;
      nextCode = GIF_EOI_CODE + 1;
    }
    prefix = suffix;
  }

  emitCode(prefix, codeSize);
  emitCode(GIF_EOI_CODE, codeSize);
  if (bitCount > 0) {
    blockLength += 1;
    blockBuffer[blockLength] = bitBuffer & 0xff;
  }
  flushSubBlock();
  subBlocks.push(new Uint8Array([0x00]));
  return concatenateBytes(subBlocks);
}

/**
 * Encodes one or more top-to-bottom RGBA frames into a deterministic GIF89a Uint8Array with a single
 * median-cut 256-colour global palette. Works in browsers and Node with no external dependency.
 */
export function encodeGifOutput({ frames, width, height, fps = 12, loop = 0 }) {
  if (!Number.isInteger(width) || width < 1 || width > MAXIMUM_GIF_DIMENSION || !Number.isInteger(height) || height < 1 || height > MAXIMUM_GIF_DIMENSION) {
    throw new RangeError(`GIF export requires integer width and height between 1 and ${MAXIMUM_GIF_DIMENSION}.`);
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > MAXIMUM_GIF_FPS) {
    throw new RangeError(`GIF export requires integer fps from 1 to ${MAXIMUM_GIF_FPS}; lower fps or use WebM.`);
  }
  if (!Number.isInteger(loop) || loop < 0 || loop > 65535) {
    throw new RangeError('GIF export loop count must be an integer from 0 (infinite) to 65535.');
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new TypeError('GIF export requires a non-empty frames array.');
  }
  const framePixels = width * height * frames.length;
  if (framePixels > MAXIMUM_GIF_FRAME_PIXELS) {
    throw new RangeError(`GIF export keeps every frame in memory to build its palette: frames x width x height must not exceed ${MAXIMUM_GIF_FRAME_PIXELS} (got ${framePixels}). Pass a shorter duration, a lower fps or a smaller size, or use WebM.`);
  }
  const expectedBytes = width * height * 4;
  const rgbaFrames = frames.map((entry, index) => extractRgbaFrame(entry, expectedBytes, index, 'GIF export'));
  const { palette, usedColors } = buildMedianCutPalette(rgbaFrames, width, height);
  const lookupCache = new Int16Array(32 * 32 * 32).fill(-1);
  const delayCentiseconds = Math.max(2, Math.round(100 / fps));
  const pixelCount = width * height;

  const screenDescriptor = new Uint8Array(7);
  const screenView = new DataView(screenDescriptor.buffer);
  screenView.setUint16(0, width, true);
  screenView.setUint16(2, height, true);
  screenDescriptor[4] = 0xf7;
  screenDescriptor[5] = 0;
  screenDescriptor[6] = 0;

  const netscapeExtension = new Uint8Array(19);
  netscapeExtension.set([0x21, 0xff, 0x0b], 0);
  netscapeExtension.set(asciiBytes('NETSCAPE2.0'), 3);
  netscapeExtension.set([0x03, 0x01, loop & 0xff, (loop >> 8) & 0xff, 0x00], 14);

  const chunks = [asciiBytes('GIF89a'), screenDescriptor, palette, netscapeExtension];
  for (const rgba of rgbaFrames) {
    const graphicControl = new Uint8Array([
      0x21, 0xf9, 0x04, 0x00,
      delayCentiseconds & 0xff, (delayCentiseconds >> 8) & 0xff,
      0x00, 0x00,
    ]);
    const descriptor = new Uint8Array(10);
    const descriptorView = new DataView(descriptor.buffer);
    descriptor[0] = 0x2c;
    descriptorView.setUint16(5, width, true);
    descriptorView.setUint16(7, height, true);
    const indexed = mapFrameToPalette(rgba, pixelCount, palette, usedColors, lookupCache);
    chunks.push(graphicControl, descriptor, new Uint8Array([GIF_MIN_CODE_SIZE]), lzwEncodeIndices(indexed));
  }
  chunks.push(new Uint8Array([0x3b]));

  return {
    format: 'gif',
    width,
    height,
    fps,
    frameCount: rgbaFrames.length,
    mimeType: 'image/gif',
    bytes: concatenateBytes(chunks),
  };
}

// ---- Pure-JS WebM (EBML / Matroska) muxer & WebCodecs encoder ----

function encodeVintSize(value) {
  let width = 1;
  while (width < 8 && value >= (2 ** (7 * width)) - 1) {
    width += 1;
  }
  const bytes = new Uint8Array(width);
  let remaining = BigInt(value);
  for (let index = width - 1; index >= 0; index -= 1) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}

function ebmlElement(idBytes, payload) {
  return concatenateBytes([Uint8Array.from(idBytes), encodeVintSize(payload.byteLength), payload]);
}

function ebmlUint(idBytes, value) {
  if (value === 0) return ebmlElement(idBytes, new Uint8Array([0]));
  const bytes = [];
  let remaining = BigInt(Math.round(value));
  while (remaining > 0n) {
    bytes.unshift(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return ebmlElement(idBytes, Uint8Array.from(bytes));
}

function ebmlFloat64(idBytes, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, false);
  return ebmlElement(idBytes, bytes);
}

function ebmlString(idBytes, text) {
  return ebmlElement(idBytes, asciiBytes(text));
}

function simpleBlockElement(relativeTimestampMs, keyFrame, data) {
  const payload = new Uint8Array(4 + data.byteLength);
  const view = new DataView(payload.buffer);
  payload[0] = 0x81;
  view.setInt16(1, relativeTimestampMs, false);
  payload[3] = keyFrame ? 0x80 : 0x00;
  payload.set(data, 4);
  return ebmlElement([0xa3], payload);
}

/**
 * Muxes encoded VP9 or VP8 video frames into a standalone WebM (EBML/Matroska) container Uint8Array.
 * Each chunk is `{ data: Uint8Array, timestampUs: number, keyFrame?: boolean }`.
 */
export function muxWebmVideo({ chunks, width, height, fps = 30, codec = 'vp9' }) {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError('WebM muxer requires positive integer width and height.');
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError('WebM muxer requires a positive finite fps.');
  }
  const profile = WEBM_CODEC_PROFILES.find(candidate => candidate.id === codec);
  if (!profile) {
    throw new RangeError(`WebM codec must be one of ${WEBM_CODEC_PROFILES.map(candidate => candidate.id).join(', ')}.`);
  }
  if (!Array.isArray(chunks) || chunks.length === 0) {
    throw new TypeError('WebM muxer requires a non-empty chunks array.');
  }

  const normalizedChunks = chunks.map((chunk, index) => {
    const data = chunk?.data instanceof Uint8Array ? chunk.data : new Uint8Array(chunk?.data ?? []);
    if (data.byteLength === 0) {
      throw new TypeError(`WebM chunk ${index} must contain non-empty encoded frame bytes.`);
    }
    const timestampMs = Math.max(0, Math.round((chunk.timestampUs ?? (index * MICROSECONDS_PER_SECOND) / fps) / 1000));
    return { data, timestampMs, keyFrame: Boolean(chunk.keyFrame ?? index === 0) };
  });

  const frameDurationMs = 1000 / fps;
  const durationMs = Math.max(frameDurationMs, normalizedChunks.at(-1).timestampMs + frameDurationMs);
  const defaultDurationNs = Math.round(NANOSECONDS_PER_SECOND / fps);

  const ebmlHeader = ebmlElement([0x1a, 0x45, 0xdf, 0xa3], concatenateBytes([
    ebmlUint([0x42, 0x86], 1),
    ebmlUint([0x42, 0xf7], 1),
    ebmlUint([0x42, 0xf2], 4),
    ebmlUint([0x42, 0xf3], 8),
    ebmlString([0x42, 0x82], 'webm'),
    ebmlUint([0x42, 0x87], 4),
    ebmlUint([0x42, 0x85], 2),
  ]));

  const segmentInfo = ebmlElement([0x15, 0x49, 0xa9, 0x66], concatenateBytes([
    ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000),
    ebmlString([0x4d, 0x80], 'Crucible'),
    ebmlString([0x57, 0x41], 'Crucible'),
    ebmlFloat64([0x44, 0x89], durationMs),
  ]));

  const videoTrack = ebmlElement([0xe0], concatenateBytes([
    ebmlUint([0xb0], width),
    ebmlUint([0xba], height),
  ]));
  const trackEntry = ebmlElement([0xae], concatenateBytes([
    ebmlUint([0xd7], 1),
    ebmlUint([0x73, 0xc5], 1),
    ebmlUint([0x83], 1),
    ebmlUint([0x23, 0xe3, 0x83], defaultDurationNs),
    ebmlString([0x86], profile.codecId),
    videoTrack,
  ]));
  const tracksElement = ebmlElement([0x16, 0x54, 0xae, 0x6b], trackEntry);

  const clusters = [];
  let clusterTimestampMs = normalizedChunks[0].timestampMs;
  let clusterBlocks = [];

  const flushCluster = () => {
    if (clusterBlocks.length === 0) return;
    clusters.push(ebmlElement([0x1f, 0x43, 0xb6, 0x75], concatenateBytes([
      ebmlUint([0xe7], clusterTimestampMs),
      ...clusterBlocks,
    ])));
    clusterBlocks = [];
  };

  for (const chunk of normalizedChunks) {
    const relativeMs = chunk.timestampMs - clusterTimestampMs;
    if (clusterBlocks.length > 0 && (chunk.keyFrame || relativeMs > MAX_CLUSTER_SPAN_MS || relativeMs < -32768)) {
      flushCluster();
      clusterTimestampMs = chunk.timestampMs;
    }
    clusterBlocks.push(simpleBlockElement(chunk.timestampMs - clusterTimestampMs, chunk.keyFrame, chunk.data));
  }
  flushCluster();

  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], concatenateBytes([segmentInfo, tracksElement, ...clusters]));
  return concatenateBytes([ebmlHeader, segment]);
}

async function selectWebmCodecConfig(VideoEncoderClass, width, height, fps, bitrate) {
  for (const profile of WEBM_CODEC_PROFILES) {
    const config = {
      codec: profile.webCodecs,
      width,
      height,
      framerate: fps,
      bitrate,
    };
    const support = await VideoEncoderClass.isConfigSupported(config);
    if (support?.supported) {
      return { profile, config: support.config ?? config };
    }
  }
  return null;
}

/**
 * Encodes top-to-bottom RGBA frames into a VP9 (or VP8 fallback) WebM clip using WebCodecs `VideoEncoder`
 * and `muxWebmVideo`. Throws an actionable error when the environment provides no WebCodecs video encoder.
 */
export async function encodeWebmOutput({
  frames,
  width,
  height,
  fps = 30,
  bitrate = Math.max(500_000, Math.round(width * height * fps * 0.12)),
  VideoEncoderClass = globalThis.VideoEncoder,
  VideoFrameClass = globalThis.VideoFrame,
}) {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError('WebM export requires positive integer width and height.');
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) {
    throw new RangeError('WebM export requires integer fps from 1 to 60.');
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new TypeError('WebM export requires a non-empty frames array.');
  }
  if (typeof VideoEncoderClass !== 'function' || typeof VideoFrameClass !== 'function') {
    throw new Error('In-browser WebM export requires WebCodecs (VideoEncoder and VideoFrame). Use a modern browser, export GIF, or pass a custom encodeVideo encoder.');
  }
  const expectedBytes = width * height * 4;
  const rgbaFrames = frames.map((entry, index) => extractRgbaFrame(entry, expectedBytes, index, 'WebM export'));
  const selected = await selectWebmCodecConfig(VideoEncoderClass, width, height, fps, bitrate);
  if (!selected) {
    throw new Error('This browser has no supported WebCodecs VP9 or VP8 encoder for WebM export. Export GIF or MP4 instead.');
  }

  const encodedChunks = [];
  let encoderError = null;
  const encoder = new VideoEncoderClass({
    output: chunk => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      encodedChunks.push({
        data,
        timestampUs: chunk.timestamp ?? 0,
        keyFrame: chunk.type === 'key',
      });
    },
    error: error => {
      encoderError = error;
    },
  });

  const frameDurationUs = Math.round(MICROSECONDS_PER_SECOND / fps);
  const keyFrameInterval = Math.max(1, fps);
  try {
    encoder.configure(selected.config);
    for (let index = 0; index < rgbaFrames.length; index += 1) {
      if (encoderError) throw encoderError;
      const timestamp = Math.round((index * MICROSECONDS_PER_SECOND) / fps);
      const frame = new VideoFrameClass(rgbaFrames[index], {
        format: 'RGBA',
        codedWidth: width,
        codedHeight: height,
        timestamp,
        duration: frameDurationUs,
      });
      try {
        encoder.encode(frame, { keyFrame: index === 0 || index % keyFrameInterval === 0 });
      } finally {
        frame.close();
      }
    }
    await encoder.flush();
    if (encoderError) throw encoderError;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }

  const bytes = muxWebmVideo({
    chunks: encodedChunks,
    width,
    height,
    fps,
    codec: selected.profile.id,
  });
  return {
    format: 'webm',
    codec: selected.profile.id,
    width,
    height,
    fps,
    frameCount: rgbaFrames.length,
    mimeType: 'video/webm',
    bytes,
  };
}
