import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAgentLook } from '../src/agent-look.js';
import { encodeGifOutput, encodeWebmOutput, MAXIMUM_GIF_FPS, MAXIMUM_GIF_FRAME_PIXELS, muxWebmVideo } from '../src/export-clip-formats.js';
import { normalizePathTracerOptions, renderPathTracedImage, toneMapToRgba8 } from '../src/path-tracer.js';
import { viewTransformShader } from '../src/shaders.js';
import '../src/view-transform-shader.js';
import { capturePathTracedOutput, captureVideoOutput, VIDEO_CLIP_FORMATS } from '../src/studio-export-pipeline.js';
import { exportStudioImage } from '../src/studio-features-wiring.js';
import { STUDIO_LOOK_PRESETS } from '../src/studio-look-gallery.js';
import { createStudio } from '../src/studio.js';
import {
  AGX_CONTRAST_LOOK_PARAMETERS,
  applyViewTransform,
  displayColor,
  FILMIC_CONTRAST_LOOK_SAMPLES,
  namedLook,
  resolveNamedLook,
} from '../src/view-transform.js';
import { AGX_CONTRAST_LOOK_NAMES, FILMIC_CONTRAST_LOOK_NAMES, LOOK_NAMES } from '../src/view-transform-names.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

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

test('path tracer accepts string contrast look names in options, toneMapToRgba8 and renderPathTracedImage', async () => {
  assert.equal(resolveNamedLook(null), null);
  assert.equal(resolveNamedLook('agx-high-contrast').size, 17);
  assert.throws(() => resolveNamedLook('unknown-contrast'), RangeError);
  assert.throws(() => normalizePathTracerOptions({ look: 'unknown-contrast' }), /Path tracer look must be one of/);
  assert.equal(normalizePathTracerOptions({ viewTransform: 'agx', look: 'agx-high-contrast' }).look, 'agx-high-contrast');

  const ramp = new Float32Array([0.02, 0.02, 0.02, 1.5, 1.5, 1.5]);
  const baseBytes = toneMapToRgba8(ramp, 2, 1, { viewTransform: 'agx' });
  const highBytes = toneMapToRgba8(ramp, 2, 1, { viewTransform: 'agx', look: 'agx-high-contrast' });
  const lowBytes = toneMapToRgba8(ramp, 2, 1, { viewTransform: 'agx', look: 'agx-low-contrast' });
  assert.ok(highBytes[0] < baseBytes[0] && baseBytes[0] < lowBytes[0], 'AgX shadow byte ordering in path tracer');
  assert.ok(highBytes[4] > baseBytes[4] && baseBytes[4] > lowBytes[4], 'AgX highlight byte ordering in path tracer');

  const filmicBase = toneMapToRgba8(ramp, 2, 1, { viewTransform: 'filmic' });
  const filmicHigh = toneMapToRgba8(ramp, 2, 1, { viewTransform: 'filmic', look: 'filmic-very-high-contrast' });
  assert.ok(filmicHigh[0] < filmicBase[0] && filmicHigh[4] > filmicBase[4], 'Filmic contrast ordering in path tracer');

  const triangle = {
    name: 'panel',
    geometry: {
      positions: new Float32Array([-2, -2, 0, 2, -2, 0, 0, 2, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 },
  };
  const scene = {
    parts: [triangle],
    environment: { lightDirection: [0, 0.5, 1], keyColor: [1, 1, 1], keyIntensity: 2.5 },
    camera: { eye: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 50 },
  };
  const tracedPlain = await renderPathTracedImage(scene, { width: 16, height: 16, samples: 1, bounces: 1, denoise: false, viewTransform: 'agx' });
  const tracedHigh = await renderPathTracedImage(scene, { width: 16, height: 16, samples: 1, bounces: 1, denoise: false, viewTransform: 'agx', look: 'agx-very-high-contrast' });
  assert.deepEqual(tracedPlain.linear, tracedHigh.linear, 'look applies at tone map without altering linear radiance');
  assert.notDeepEqual([...tracedPlain.rgba], [...tracedHigh.rgba]);

  // capturePathTracedOutput forwards look through to path tracer
  let forwardedLook = null;
  await capturePathTracedOutput({
    ...scene,
    output: { width: 16, height: 16 },
    samples: 1,
    oidnDenoise: false,
    viewTransform: 'filmic',
    look: 'filmic-high-contrast',
    loadPathTracer: async () => ({
      renderPathTracedImage: async (_scene, options) => {
        forwardedLook = options.look;
        return tracedHigh;
      },
      toneMapToRgba8,
    }),
  });
  assert.equal(forwardedLook, 'filmic-high-contrast');
});

test('Studio Looks gallery and Film Look preset selector pair AgX and Filmic contrast looks cleanly', async testContext => {
  for (const name of AGX_CONTRAST_LOOK_NAMES) {
    const preset = STUDIO_LOOK_PRESETS.find(item => item.id === name);
    assert.equal(preset?.viewTransform, 'agx');
    assert.equal(preset?.look, name);
  }
  for (const name of FILMIC_CONTRAST_LOOK_NAMES) {
    const preset = STUDIO_LOOK_PRESETS.find(item => item.id === name);
    assert.equal(preset?.viewTransform, 'filmic');
    assert.equal(preset?.look, name);
  }

  const dom = installStudioDom();
  const studio = createStudio(dom.container, {
    recipe: {
      format: 'crucible.scene',
      schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box' }],
      materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.3, 0.2], roughness: 0.4, metallic: 0 }],
      nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
      camera: { eye: [0, 2, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      environment: { setup: 'studio' },
    },
    createRenderer: () => createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });

  studio.setWorkspace('look', 'effects');
  const viewTransformSelect = dom.container.descendants().find(element => element.getAttribute?.('aria-label') === 'View transform');
  const lookPresetSelect = dom.container.descendants().find(element => element.getAttribute?.('aria-label') === 'Look preset');
  assert.ok(viewTransformSelect);
  assert.ok(lookPresetSelect);

  lookPresetSelect.value = 'agx-high-contrast';
  dispatch(lookPresetSelect, 'change');
  await dom.settle();
  assert.equal(studio.exportRecipe().environment.viewTransform, 'agx');
  assert.equal(studio.exportRecipe().environment.look, 'agx-high-contrast');

  // Switching to Filmic drops the incompatible AgX contrast look
  viewTransformSelect.value = 'filmic';
  dispatch(viewTransformSelect, 'change');
  await dom.settle();
  assert.equal(studio.exportRecipe().environment.viewTransform, 'filmic');
  assert.equal(studio.exportRecipe().environment.look, undefined);
  assert.equal(lookPresetSelect.value, '');

  // Picking a Filmic contrast look pairs viewTransform: 'filmic'
  lookPresetSelect.value = 'filmic-very-high-contrast';
  dispatch(lookPresetSelect, 'change');
  await dom.settle();
  assert.equal(studio.exportRecipe().environment.viewTransform, 'filmic');
  assert.equal(studio.exportRecipe().environment.look, 'filmic-very-high-contrast');

  // Clearing back to None clears environment.look
  lookPresetSelect.value = '';
  dispatch(lookPresetSelect, 'change');
  await dom.settle();
  assert.equal(studio.exportRecipe().environment.look, undefined);
});

// ============================================================================
// 2. Studio WebM & GIF clip export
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

test('captureVideoOutput and exportStudioImage export GIF and WebM clips end-to-end and restore scene time', async () => {
  assert.deepEqual(VIDEO_CLIP_FORMATS, ['mp4', 'webm', 'gif']);
  const canvas = { width: 16, height: 12, style: { width: '16px', height: '12px' } };
  const renderer = { pixelRatio: 1, resize() {} };
  const times = [];
  const controller = {
    viewportWidth: 16,
    viewportHeight: 12,
    time: 2.5,
    scene: { output: { width: 16, height: 12 }, environment: {}, effects: {}, parts: [], camera: {} },
    setViewportSize() {},
    setTime(seconds) { times.push(seconds); },
  };

  const gifResult = await captureVideoOutput({
    canvas,
    controller,
    renderer,
    output: { width: 16, height: 12 },
    format: 'gif',
    fps: 10,
    durationSeconds: 0.3,
    captureFrame: index => ({ rgba: makeRgbaFrame(16, 12, index) }),
  });
  assert.equal(gifResult.format, 'gif');
  assert.equal(gifResult.mimeType, 'image/gif');
  assert.equal(gifResult.frameCount, 3);
  assert.equal(new TextDecoder('latin1').decode(gifResult.bytes.subarray(0, 6)), 'GIF89a');
  assert.equal(times.at(-1), 2.5, 'scene time is restored');

  await assert.rejects(
    captureVideoOutput({ canvas, controller, renderer, output: { width: 16, height: 12 }, format: 'avi', fps: 10, durationSeconds: 1, captureFrame: () => {} }),
    /Video format must be one of mp4, webm, gif/,
  );
  await assert.rejects(
    captureVideoOutput({ canvas, controller, renderer, output: { width: 16, height: 12 }, format: 'gif', fps: 60, durationSeconds: 1, captureFrame: () => {} }),
    /GIF export requires integer FPS/,
  );

  // Studio wiring saves real .gif and .webm downloads with matching MIME types
  const downloads = [];
  const reports = [];
  const baseWiring = {
    activeFileName: 'lighthouse.scene.json',
    desktop: null,
    controller,
    canvas,
    getRenderer: () => renderer,
    captureOutputStill: () => { throw new Error('not used for clip'); },
    capturePngDataUrl: () => 'data:image/png;base64,AAAA',
    captureRgbaFrame: () => ({ width: 16, height: 12, rgba: makeRgbaFrame(16, 12, 1) }),
    reportExport: (kind, payload) => reports.push({ kind, ...payload }),
    reportExportFailure: (_kind, error) => { throw error; },
    announce: () => {},
    triggerBlobDownload: (bytes, fileName, mimeType) => downloads.push({ bytes, fileName, mimeType }),
    dataUrlByteLength: () => 0,
  };

  await exportStudioImage({ ...baseWiring, options: { renderMode: 'raster', imageFormat: 'gif', videoFps: 10, videoDuration: 1 } });
  assert.equal(downloads.at(-1).fileName, 'lighthouse.gif');
  assert.equal(downloads.at(-1).mimeType, 'image/gif');
  assert.equal(new TextDecoder('latin1').decode(downloads.at(-1).bytes.subarray(0, 6)), 'GIF89a');

  await exportStudioImage({
    ...baseWiring,
    options: {
      renderMode: 'raster',
      imageFormat: 'webm',
      videoFps: 10,
      videoDuration: 1,
      encodeVideo: async ({ frames, width, height, fps }) => ({
        bytes: muxWebmVideo({
          chunks: frames.map((entry, index) => ({ data: new Uint8Array([0x82, index + 1]), timestampUs: Math.round(entry.timeSeconds * 1e6), keyFrame: index === 0 })),
          width,
          height,
          fps,
        }),
      }),
    },
  });
  assert.equal(downloads.at(-1).fileName, 'lighthouse.webm');
  assert.equal(downloads.at(-1).mimeType, 'video/webm');
  assert.deepEqual([...downloads.at(-1).bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(reports.at(-1).fileName, 'lighthouse.webm');
});
