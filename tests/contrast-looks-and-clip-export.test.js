import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAgentLook } from '../src/agent-look.js';
import { encodeGifOutput, encodeWebmOutput, MAXIMUM_GIF_FPS, MAXIMUM_GIF_FRAME_PIXELS, muxWebmVideo } from '../src/export-clip-formats.js';
import { viewTransformShader } from '../src/shaders.js';
import '../src/view-transform-shader.js';
import {
  AGX_CONTRAST_LOOK_PARAMETERS,
  applyViewTransform,
  displayColor,
  FILMIC_CONTRAST_LOOK_SAMPLES,
  namedLook,
  resolveNamedLook,
} from '../src/view-transform.js';
import { AGX_CONTRAST_LOOK_NAMES, FILMIC_CONTRAST_LOOK_NAMES, LOOK_NAMES } from '../src/view-transform-names.js';

function makeRgbaFrame(width, height, seedOffset = 0) {
  const rgba = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const offset = (row * width + column) * 4;
      rgba[offset] = (column * 17 + seedOffset * 29) & 0xff;
      rgba[offset + 1] = (row * 23 + seedOffset * 13) & 0xff;
      rgba[offset + 2] = ((column + row) * 11 + seedOffset * 37) & 0xff;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

// ============================================================================
// 1. AgX and Filmic contrast looks
// ============================================================================

test('AgX contrast looks are deterministic, preserve mid grey, order contrast monotonically and leave base curves untouched', () => {
  assert.deepEqual(AGX_CONTRAST_LOOK_NAMES, [
    'agx-very-low-contrast',
    'agx-low-contrast',
    'agx-medium-low-contrast',
    'agx-medium-high-contrast',
    'agx-high-contrast',
    'agx-very-high-contrast',
  ]);
  for (const name of AGX_CONTRAST_LOOK_NAMES) {
    assert.ok(LOOK_NAMES.includes(name));
    assert.ok(AGX_CONTRAST_LOOK_PARAMETERS[name]);
    const first = namedLook(name);
    const second = namedLook(name);
    assert.equal(first.size, 17);
    assert.deepEqual(first.data, second.data, `${name} is byte-for-byte deterministic`);
    assert.equal(normalizeAgentLook({ environment: { viewTransform: 'agx', look: name } }).environment.look, name);
    assert.equal(viewTransformShader.resolveLook(name).size, 17);
  }

  const baseShadow = displayColor([0.02, 0.02, 0.02], { viewTransform: 'agx' })[0];
  const baseMid = displayColor([0.18, 0.18, 0.18], { viewTransform: 'agx' })[0];
  const baseHigh = displayColor([1.5, 1.5, 1.5], { viewTransform: 'agx' })[0];

  const ordered = [
    'agx-very-low-contrast',
    'agx-low-contrast',
    'agx-medium-low-contrast',
    null,
    'agx-medium-high-contrast',
    'agx-high-contrast',
    'agx-very-high-contrast',
  ];
  const shadows = ordered.map(look => displayColor([0.02, 0.02, 0.02], { viewTransform: 'agx', look })[0]);
  const highs = ordered.map(look => displayColor([1.5, 1.5, 1.5], { viewTransform: 'agx', look })[0]);
  const mids = ordered.map(look => displayColor([0.18, 0.18, 0.18], { viewTransform: 'agx', look })[0]);

  for (let index = 1; index < ordered.length; index += 1) {
    assert.ok(shadows[index] < shadows[index - 1], `AgX shadow drops from ${ordered[index - 1]} (${shadows[index - 1]}) to ${ordered[index]} (${shadows[index]})`);
    assert.ok(highs[index] > highs[index - 1], `AgX highlight rises from ${ordered[index - 1]} (${highs[index - 1]}) to ${ordered[index]} (${highs[index]})`);
  }
  for (let index = 0; index < ordered.length; index += 1) {
    assert.ok(Math.abs(mids[index] - baseMid) < 0.01, `AgX mid grey stays anchored for ${ordered[index]} (${mids[index]} vs ${baseMid})`);
  }
  assert.ok(shadows[0] > baseShadow && shadows.at(-1) < baseShadow);
  assert.ok(highs[0] < baseHigh && highs.at(-1) > baseHigh);

  // Base AgX without look stays unchanged
  assert.deepEqual(displayColor([0.18, 0.5, 1.2], { viewTransform: 'agx' }), applyViewTransform('agx', [0.18, 0.5, 1.2]).map(channel => channel ** (1 / 2.2)));
});

test('Filmic contrast looks are deterministic, preserve mid grey and order contrast monotonically', () => {
  assert.deepEqual(FILMIC_CONTRAST_LOOK_NAMES, [
    'filmic-very-low-contrast',
    'filmic-low-contrast',
    'filmic-medium-low-contrast',
    'filmic-medium-high-contrast',
    'filmic-high-contrast',
    'filmic-very-high-contrast',
  ]);
  for (const name of FILMIC_CONTRAST_LOOK_NAMES) {
    assert.ok(LOOK_NAMES.includes(name));
    assert.equal(FILMIC_CONTRAST_LOOK_SAMPLES[name].length, 17);
    const first = namedLook(name);
    const second = namedLook(name);
    assert.deepEqual(first.data, second.data, `${name} is byte-for-byte deterministic`);
    assert.equal(normalizeAgentLook({ environment: { viewTransform: 'filmic', look: name } }).environment.look, name);
    assert.equal(viewTransformShader.resolveLook(name).size, 17);
  }

  const baseMid = displayColor([0.18, 0.18, 0.18], { viewTransform: 'filmic' })[0];
  const ordered = [
    'filmic-very-low-contrast',
    'filmic-low-contrast',
    'filmic-medium-low-contrast',
    null,
    'filmic-medium-high-contrast',
    'filmic-high-contrast',
    'filmic-very-high-contrast',
  ];
  const shadows = ordered.map(look => displayColor([0.02, 0.02, 0.02], { viewTransform: 'filmic', look })[0]);
  const highs = ordered.map(look => displayColor([1.5, 1.5, 1.5], { viewTransform: 'filmic', look })[0]);
  const mids = ordered.map(look => displayColor([0.18, 0.18, 0.18], { viewTransform: 'filmic', look })[0]);

  for (let index = 1; index < ordered.length; index += 1) {
    assert.ok(shadows[index] < shadows[index - 1], `Filmic shadow drops from ${ordered[index - 1]} to ${ordered[index]}`);
    assert.ok(highs[index] > highs[index - 1], `Filmic highlight rises from ${ordered[index - 1]} to ${ordered[index]}`);
  }
  for (let index = 0; index < ordered.length; index += 1) {
    assert.ok(Math.abs(mids[index] - baseMid) < 0.01, `Filmic mid grey stays anchored for ${ordered[index]} (${mids[index]} vs ${baseMid})`);
  }
});

test('contrast look names resolve cleanly and reject unknown looks', () => {
  assert.equal(resolveNamedLook(null), null);
  assert.equal(resolveNamedLook('agx-high-contrast').size, 17);
  assert.throws(() => resolveNamedLook('unknown-contrast'), RangeError);
});

// ============================================================================
// 2. GIF & WebM clip encoding
// ============================================================================

test('encodeGifOutput writes deterministic GIF89a bytes with global palette, looping extension and LZW reset', () => {
  const width = 24;
  const height = 16;
  const frames = [makeRgbaFrame(width, height, 0), makeRgbaFrame(width, height, 1), makeRgbaFrame(width, height, 2)];
  const first = encodeGifOutput({ frames, width, height, fps: 12 });
  const second = encodeGifOutput({ frames, width, height, fps: 12 });

  assert.equal(first.format, 'gif');
  assert.equal(first.mimeType, 'image/gif');
  assert.equal(first.frameCount, 3);
  assert.deepEqual(first.bytes, second.bytes, 'GIF89a output is deterministic');
  assert.equal(new TextDecoder('latin1').decode(first.bytes.subarray(0, 6)), 'GIF89a');
  const view = new DataView(first.bytes.buffer, first.bytes.byteOffset, first.bytes.byteLength);
  assert.equal(view.getUint16(6, true), width);
  assert.equal(view.getUint16(8, true), height);
  assert.equal(first.bytes[10], 0xf7, '256-colour global color table flag');
  assert.ok(new TextDecoder('latin1').decode(first.bytes.subarray(780, 805)).includes('NETSCAPE2.0'));
  assert.equal(first.bytes.at(-1), 0x3b, 'GIF trailer byte');

  // High-entropy frame forces LZW code width transitions up to 12 bits and clear-code resets
  const noisy = new Uint8Array(128 * 96 * 4);
  let state = 987654321;
  for (let index = 0; index < 128 * 96; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    noisy[index * 4] = (state >>> 16) & 0xff;
    noisy[index * 4 + 1] = (state >>> 8) & 0xff;
    noisy[index * 4 + 2] = state & 0xff;
    noisy[index * 4 + 3] = 255;
  }
  const noisyGif = encodeGifOutput({ frames: [{ rgba: noisy }], width: 128, height: 96, fps: 10 });
  assert.equal(noisyGif.bytes.at(-1), 0x3b);

  // Validation boundaries
  assert.throws(() => encodeGifOutput({ frames, width: 0, height }), RangeError);
  assert.throws(() => encodeGifOutput({ frames, width, height, fps: MAXIMUM_GIF_FPS + 1 }), RangeError);
  assert.throws(() => encodeGifOutput({ frames, width, height, loop: -1 }), RangeError);
  assert.throws(() => encodeGifOutput({ frames: [], width, height }), TypeError);
  assert.throws(() => encodeGifOutput({ frames: [new Uint8Array(4)], width, height }), TypeError);
  assert.throws(
    () => encodeGifOutput({ frames: new Array(10).fill(new Uint8Array(4)), width: 1600, height: 900, fps: 10 }),
    new RegExp(String(MAXIMUM_GIF_FRAME_PIXELS)),
  );
});

test('muxWebmVideo and encodeWebmOutput write valid EBML/WebM containers for VP9 and VP8 and fail cleanly when unsupported', async () => {
  const chunks = [
    { data: new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x01]), timestampUs: 0, keyFrame: true },
    { data: new Uint8Array([0x86, 0x01, 0x02, 0x03]), timestampUs: 40_000, keyFrame: false },
    { data: new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x02]), timestampUs: 35_000_000, keyFrame: false },
  ];
  const webmVp9 = muxWebmVideo({ chunks, width: 320, height: 180, fps: 25, codec: 'vp9' });
  assert.deepEqual([...webmVp9.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], 'EBML magic header');
  const headerAscii = new TextDecoder('latin1').decode(webmVp9);
  assert.ok(headerAscii.includes('webm'), 'DocType is webm');
  assert.ok(headerAscii.includes('V_VP9'), 'CodecID is V_VP9');
  assert.ok(headerAscii.includes('Crucible'));

  const webmVp8 = muxWebmVideo({ chunks, width: 160, height: 120, fps: 30, codec: 'vp8' });
  assert.ok(new TextDecoder('latin1').decode(webmVp8).includes('V_VP8'));

  assert.throws(() => muxWebmVideo({ chunks, width: 0, height: 120 }), RangeError);
  assert.throws(() => muxWebmVideo({ chunks, width: 160, height: 120, fps: 0 }), RangeError);
  assert.throws(() => muxWebmVideo({ chunks, width: 160, height: 120, codec: 'av1' }), RangeError);
  assert.throws(() => muxWebmVideo({ chunks: [], width: 160, height: 120 }), TypeError);
  assert.throws(() => muxWebmVideo({ chunks: [{ data: new Uint8Array(0), timestampUs: 0 }], width: 160, height: 120 }), TypeError);

  // Mock WebCodecs VideoEncoder + VideoFrame (VP8 fallback when VP9 is unsupported)
  const closedFrames = [];
  class FakeVideoFrame {
    constructor(data, init) {
      this.data = data;
      this.timestamp = init.timestamp;
    }
    close() {
      closedFrames.push(this.timestamp);
    }
  }
  class FakeVideoEncoder {
    static async isConfigSupported(config) {
      return { supported: config.codec === 'vp8', config };
    }
    constructor({ output }) {
      this.output = output;
      this.state = 'unconfigured';
    }
    configure() {
      this.state = 'configured';
    }
    encode(frame, { keyFrame }) {
      const payload = new Uint8Array([0x10, 0x20, frame.data[0]]);
      this.output({
        byteLength: payload.byteLength,
        timestamp: frame.timestamp,
        type: keyFrame ? 'key' : 'delta',
        copyTo: target => target.set(payload),
      });
    }
    async flush() {}
    close() {
      this.state = 'closed';
    }
  }

  const encoded = await encodeWebmOutput({
    frames: [makeRgbaFrame(16, 12, 0), makeRgbaFrame(16, 12, 1)],
    width: 16,
    height: 12,
    fps: 10,
    VideoEncoderClass: FakeVideoEncoder,
    VideoFrameClass: FakeVideoFrame,
  });
  assert.equal(encoded.format, 'webm');
  assert.equal(encoded.codec, 'vp8');
  assert.equal(encoded.mimeType, 'video/webm');
  assert.deepEqual([...encoded.bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(closedFrames.length, 2, 'every VideoFrame is closed');

  // Missing WebCodecs & unsupported codec errors
  await assert.rejects(
    encodeWebmOutput({ frames: [makeRgbaFrame(8, 8, 0)], width: 8, height: 8, fps: 10, VideoEncoderClass: null, VideoFrameClass: null }),
    /requires WebCodecs/,
  );
  class UnsupportedEncoder {
    static async isConfigSupported() { return { supported: false }; }
  }
  await assert.rejects(
    encodeWebmOutput({ frames: [makeRgbaFrame(8, 8, 0)], width: 8, height: 8, fps: 10, VideoEncoderClass: UnsupportedEncoder, VideoFrameClass: FakeVideoFrame }),
    /no supported WebCodecs VP9 or VP8/,
  );
});
