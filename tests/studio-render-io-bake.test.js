import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { createAgentScene } from '../src/agent-scene.js';
import { box, sphere } from '../src/geometry.js';
import { catalogLook } from '../src/look-catalog.js';
import { RENDER_PASS_MODES } from '../src/render-passes.js';
import { createBakeMark } from '../src/studio-bake-mark.js';
import {
  BAKE_JOB_KINDS,
  createBakePopover,
  MESH_MAP_BAKE_RESOLUTIONS,
  runLightmapBakeJob,
  runMeshMapBakeJob,
} from '../src/studio-bake-popover.js';
import { createStudioCatalog } from '../src/studio-catalog.js';
import {
  createExportPanel,
  dataUrlByteLength,
  EXPORT_RENDER_MODES,
  formatFileSize,
  IMAGE_EXPORT_FORMATS,
  lastPathName,
  MODEL_EXPORT_FORMATS,
} from '../src/studio-export.js';
import {
  encodeMultiLayerExrOutput,
  encodePng16Output,
  FLOAT_EXPORT_FORMATS,
  MESH_EXPORT_FORMATS,
  resolveDenoiserChoice,
  toHalfFloatBits,
} from '../src/studio-export-pipeline.js';
import {
  detectTextureMapSlot,
  IMPORT_PBR_MAP_SLOTS,
  importFile,
  importFiles,
  resolveRequestedMapSlot,
  STUDIO_IMPORT_ACCEPT,
} from '../src/studio-import.js';
import {
  captureFloatOutput,
  capturePathTracedOutput,
  captureTurntableOutput,
  captureVideoOutput,
  drawAtOutputSize,
  exportMeshOutput,
} from '../src/studio-output-capture.js';
import { createShadingChooser, STUDIO_RENDER_PASSES } from '../src/studio-shading-chooser.js';
import { createStudioController } from '../src/studio.js';
import { createShadingSwitcher, createViewportShadingControls } from '../src/studio-viewport-shading.js';
import { SHADING_MODES } from '../src/studio-workspace-viewport.js';
import { closedRoomWithoutBake } from './support/agent-bake-rooms.mjs';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';
import { baseRecipe, createHost, installImageDecoder, tinyPng, triangleGlb } from './support/studio-import-fixtures.mjs';

function makeElement(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'attributes') {
      for (const [attributeName, attributeValue] of Object.entries(value)) {
        if (attributeValue !== null && attributeValue !== undefined) {
          element.setAttribute(attributeName, String(attributeValue));
        }
      }
    } else if (key === 'dataset') {
      Object.assign(element.dataset, value);
    } else {
      element[key] = value;
    }
  }
  element.append(...children);
  return element;
}

function makeIcon(documentReference, iconName) {
  const svg = documentReference.createElement('svg');
  svg.dataset.icon = iconName;
  return svg;
}

function makeIconButton(documentReference, iconName, label, options = {}) {
  const button = makeElement(documentReference, 'button', {
    type: 'button',
    dataset: { icon: iconName, ...(options.dataset ?? {}) },
    attributes: { 'aria-label': label, ...(options.attributes ?? {}) },
  }, makeIcon(documentReference, iconName));
  return button;
}

function unitTrianglePart() {
  return {
    name: 'triangle',
    geometry: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { tag: 'surface', color: [0.8, 0.5, 0.3], roughness: 0.5, metallic: 0 },
  };
}

function makeMinimalPlySplat(count = 2) {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${count}`,
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'property float opacity',
    'property float scale_0',
    'property float scale_1',
    'property float scale_2',
    'property float rot_0',
    'property float rot_1',
    'property float rot_2',
    'property float rot_3',
    'end_header\n',
  ].join('\n');
  const headerBytes = new TextEncoder().encode(header);
  const bodyBytes = new Uint8Array(count * 14 * 4);
  const view = new DataView(bodyBytes.buffer);
  for (let index = 0; index < count; index += 1) {
    const base = index * 14 * 4;
    const values = [index, 0, 0, 0.5, 0.2, 0.1, 2.0, -2.0, -2.0, -2.0, 1.0, 0, 0, 0];
    values.forEach((value, slot) => view.setFloat32(base + slot * 4, value, true));
  }
  const combined = new Uint8Array(headerBytes.length + bodyBytes.length);
  combined.set(headerBytes, 0);
  combined.set(bodyBytes, headerBytes.length);
  return combined;
}

function makeMinimalSpzV3(count = 2) {
  const totalBytes = 16 + count * (9 + 1 + 3 + 3 + 4);
  const raw = new Uint8Array(totalBytes);
  const view = new DataView(raw.buffer);
  view.setUint32(0, 0x5053474e, true);
  view.setUint32(4, 3, true);
  view.setUint32(8, count, true);
  view.setUint8(12, 0);
  view.setUint8(13, 12);
  const alphasOffset = 16 + count * 9;
  const colorsOffset = alphasOffset + count;
  const scalesOffset = colorsOffset + count * 3;
  const rotationsOffset = scalesOffset + count * 3;
  for (let index = 0; index < count; index += 1) {
    raw[alphasOffset + index] = 240;
    raw[colorsOffset + index * 3] = 180;
    raw[colorsOffset + index * 3 + 1] = 120;
    raw[colorsOffset + index * 3 + 2] = 90;
    raw[scalesOffset + index * 3] = 120;
    raw[scalesOffset + index * 3 + 1] = 120;
    raw[scalesOffset + index * 3 + 2] = 120;
    view.setUint32(rotationsOffset + index * 4, 3 << 30, true);
  }
  return new Uint8Array(gzipSync(raw));
}

function makeMinimalCubeLut() {
  const lines = ['TITLE "Test Grade"', 'LUT_3D_SIZE 2'];
  for (let blue = 0; blue < 2; blue += 1) {
    for (let green = 0; green < 2; green += 1) {
      for (let red = 0; red < 2; red += 1) {
        lines.push(`${red}.0 ${green}.0 ${blue}.0`);
      }
    }
  }
  return new TextEncoder().encode(`${lines.join('\n')}\n`);
}

// ============================================================================
// 1. Export Panel UI (src/studio-export.js)
// ============================================================================

test('studio-export helpers format sizes, base64 lengths and path basenames', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB');
  assert.equal(dataUrlByteLength('data:image/png;base64,AAAA'), 3);
  assert.equal(dataUrlByteLength('data:image/png;base64,AAA='), 2);
  assert.equal(dataUrlByteLength('data:image/png;base64,AA=='), 1);
  assert.equal(lastPathName('/tmp/export/scene.pack'), 'scene.pack');
  assert.equal(lastPathName('/'), '/');
});

test('createExportPanel manages Raster/Path Traced toggle, OIDN, Samples, all image & model formats and options callbacks', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());

  const panel = createExportPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: iconName => makeIcon(dom.document, iconName),
  });
  dom.document.body.append(panel.element);

  assert.equal(EXPORT_RENDER_MODES.length, 2);
  assert.deepEqual(IMAGE_EXPORT_FORMATS.map(format => format.id), ['png8', 'png16', 'exr', 'mp4', 'webm', 'gif', 'turntable']);
  assert.deepEqual(MODEL_EXPORT_FORMATS.map(format => format.id), ['glb', 'obj', 'stl', 'ply']);

  const groups = panel.element.querySelectorAll('.crucible-studio-export-group');
  assert.equal(groups.length, 3);
  for (const group of groups) {
    assert.equal(group.querySelectorAll('button').length, 1, 'each export group keeps one primary action button');
  }

  assert.deepEqual(panel.getOptions(), {
    renderMode: 'raster',
    pathTracerBackend: 'cpu',
    samples: 64,
    oidnDenoise: true,
    imageFormat: 'png8',
    exrPasses: [],
    modelFormat: 'glb',
    modelUnit: 'm',
    modelUp: 'y',
    turntableFrames: 24,
    turntableAngle: 360,
    videoFps: 30,
    videoDuration: 4,
  });

  const observed = [];
  const unsubscribe = panel.onOptionsChange(snapshot => observed.push(snapshot));

  const pathTracerSection = byDataset(panel.element, 'exportSection', 'pathtracer');
  const turntableSection = byDataset(panel.element, 'exportSection', 'turntable');
  const videoSection = byDataset(panel.element, 'exportSection', 'video');
  assert.equal(pathTracerSection.hidden, true);
  assert.equal(turntableSection.hidden, true);
  assert.equal(videoSection.hidden, true);

  // Toggle to Path Traced via pill click
  byDataset(panel.element, 'renderMode', 'pathtraced').click();
  assert.equal(panel.getOptions().renderMode, 'pathtraced');
  assert.equal(pathTracerSection.hidden, false);
  // Idempotent same mode does not re-notify
  const countAfterMode = observed.length;
  panel.setRenderMode('pathtraced');
  assert.equal(observed.length, countAfterMode);
  assert.throws(() => panel.setRenderMode('invalid'), RangeError);

  // Samples input & API
  const samplesInput = byDataset(panel.element, 'exportSamples', 'true');
  samplesInput.value = '128';
  dispatch(samplesInput, 'input');
  assert.equal(panel.getOptions().samples, 128);
  samplesInput.value = 'not-a-number';
  dispatch(samplesInput, 'change');
  assert.equal(panel.getOptions().samples, 128);
  panel.setSamples(256);
  assert.equal(samplesInput.value, '256');
  assert.throws(() => panel.setSamples(0), RangeError);

  // OIDN checkbox & API
  const oidnInput = byDataset(panel.element, 'exportOidn', 'true');
  oidnInput.checked = false;
  dispatch(oidnInput, 'change');
  assert.equal(panel.getOptions().oidnDenoise, false);
  const countBeforeSameOidn = observed.length;
  panel.setOidnDenoise(false);
  assert.equal(observed.length, countBeforeSameOidn);
  panel.setOidnDenoise(true);
  assert.equal(oidnInput.checked, true);

  // Image format pills
  const imageButton = byDataset(panel.element, 'export', 'image');
  byDataset(panel.element, 'imageFormat', 'png16').click();
  assert.equal(imageButton.textContent, 'Save PNG 16-bit');
  panel.setImageFormat('exr');
  assert.equal(imageButton.textContent, 'Save EXR');
  panel.setImageFormat('mp4');
  assert.equal(imageButton.textContent, 'Save MP4');
  assert.equal(videoSection.hidden, false);
  assert.equal(turntableSection.hidden, true);

  const fpsInput = byDataset(panel.element, 'exportVideoFps', 'true');
  fpsInput.value = '60';
  dispatch(fpsInput, 'input');
  dispatch(fpsInput, 'change');
  assert.equal(panel.getOptions().videoFps, 60);
  const durationInput = byDataset(panel.element, 'exportVideoDuration', 'true');
  durationInput.value = '10';
  dispatch(durationInput, 'input');
  dispatch(durationInput, 'change');
  assert.equal(panel.getOptions().videoDuration, 10);
  panel.setVideoOptions({});
  panel.setVideoOptions({ fps: 24, duration: 5 });
  assert.equal(panel.getOptions().videoFps, 24);
  assert.equal(panel.getOptions().videoDuration, 5);
  assert.throws(() => panel.setVideoOptions({ fps: 0 }), RangeError);
  assert.throws(() => panel.setVideoOptions({ duration: 0 }), RangeError);

  panel.setImageFormat('webm');
  assert.equal(imageButton.textContent, 'Save WebM');
  assert.equal(videoSection.hidden, false);
  panel.setVideoOptions({ fps: 60, duration: 2 });
  assert.equal(panel.getOptions().videoFps, 60);

  panel.setImageFormat('gif');
  assert.equal(imageButton.textContent, 'Save GIF');
  assert.equal(videoSection.hidden, false);
  assert.equal(panel.getOptions().videoFps, 50, 'switching to GIF clamps FPS above 50');
  assert.equal(fpsInput.getAttribute('max'), '50');
  assert.throws(() => panel.setVideoOptions({ fps: 60 }), RangeError);

  panel.setImageFormat('turntable');
  assert.equal(imageButton.textContent, 'Save Turntable');
  assert.equal(turntableSection.hidden, false);
  assert.equal(videoSection.hidden, true);
  const framesInput = byDataset(panel.element, 'exportTurntableFrames', 'true');
  framesInput.value = '36';
  dispatch(framesInput, 'input');
  dispatch(framesInput, 'change');
  assert.equal(panel.getOptions().turntableFrames, 36);
  const angleInput = byDataset(panel.element, 'exportTurntableAngle', 'true');
  angleInput.value = '180';
  dispatch(angleInput, 'input');
  dispatch(angleInput, 'change');
  assert.equal(panel.getOptions().turntableAngle, 180);
  panel.setTurntableOptions({});
  panel.setTurntableOptions({ frames: 12, angle: 90 });
  assert.equal(panel.getOptions().turntableFrames, 12);
  assert.equal(panel.getOptions().turntableAngle, 90);
  assert.throws(() => panel.setTurntableOptions({ frames: 1 }), RangeError);
  assert.throws(() => panel.setTurntableOptions({ angle: 5 }), RangeError);

  panel.setImageFormat('turntable');
  assert.throws(() => panel.setImageFormat('bmp'), RangeError);

  // Model format pills
  const modelButton = byDataset(panel.element, 'export', 'model');
  byDataset(panel.element, 'modelFormat', 'obj').click();
  assert.equal(modelButton.textContent, 'Save OBJ + MTL');
  panel.setModelFormat('stl');
  assert.equal(modelButton.textContent, 'Save STL');
  panel.setModelFormat('stl');
  assert.throws(() => panel.setModelFormat('fbx'), RangeError);

  // Facts, blocked, action payload, results & clear
  panel.showFacts('image', [{ frame: [1080, 1920] }, { text: '1080 x 1920' }, { text: 'Warn', icon: 'warning' }]);
  panel.showFacts('image', [{ frame: [1080, 1920] }, { text: '1080 x 1920' }, { text: 'Warn', icon: 'warning' }]);
  assert.equal(panel.element.querySelector('.crucible-studio-export-frame').dataset.tall, 'true');

  let receivedOptions = null;
  panel.onAction('image', (_event, options) => {
    receivedOptions = options;
  });
  panel.setBlocked('image', true);
  imageButton.click();
  assert.equal(receivedOptions, null);
  panel.setBlocked('image', false);
  imageButton.click();
  assert.equal(receivedOptions.imageFormat, 'turntable');
  assert.equal(receivedOptions.renderMode, 'pathtraced');

  assert.equal(panel.hasResults(), false);
  panel.showResult('image', { ok: true, text: 'Saved render' });
  assert.equal(panel.hasResults(), true);
  panel.showResult('model', { ok: false, text: 'Failed export' });
  panel.clearResults();
  assert.equal(panel.hasResults(), false);

  unsubscribe();
  const countAfterUnsubscribe = observed.length;
  panel.setRenderMode('raster');
  assert.equal(observed.length, countAfterUnsubscribe);
});

// ============================================================================
// 2. Output Capture & Export Pipeline (studio-output-capture.js, studio-export-pipeline.js)
// ============================================================================

test('drawAtOutputSize resizes canvas temporarily and restores viewport size with and without withoutFrameGuide', () => {
  const resizeCalls = [];
  const viewportSizes = [];
  const canvas = { style: { width: '400px', height: '300px' } };
  const controller = {
    viewportWidth: 400,
    viewportHeight: 300,
    setViewportSize(width, height) { viewportSizes.push([width, height]); },
    withoutFrameGuide(callback) { return `wrapped:${callback()}`; },
  };
  const renderer = { pixelRatio: 2, resize() { resizeCalls.push([canvas.style.width, canvas.style.height]); } };
  const result = drawAtOutputSize({ canvas, controller, renderer, output: { width: 1920, height: 1080 }, draw: () => 'ok' });
  assert.equal(result, 'wrapped:ok');
  assert.deepEqual(resizeCalls, [['960px', '540px'], ['400px', '300px']]);
  assert.deepEqual(viewportSizes, [[960, 540], [400, 300]]);

  const plainController = { viewportWidth: 100, viewportHeight: 100, setViewportSize() {} };
  const plainRenderer = { pixelRatio: 0, resize() {} };
  assert.equal(drawAtOutputSize({ canvas, controller: plainController, renderer: plainRenderer, output: { width: 200, height: 100 }, draw: () => 42 }), 42);
});

test('toHalfFloatBits, encodePng16Output and encodeMultiLayerExrOutput encode valid binary files and reject invalid inputs', () => {
  assert.equal(toHalfFloatBits(0), 0);
  assert.equal(toHalfFloatBits(1), 0x3c00);
  assert.equal(toHalfFloatBits(-2), 0xc000);
  assert.equal(toHalfFloatBits(Number.NaN), 0);
  assert.equal(toHalfFloatBits(1e-8), 0);
  assert.ok(toHalfFloatBits(1e-5) > 0);
  assert.equal(toHalfFloatBits(100000), toHalfFloatBits(65504));

  const floatPixels = new Float32Array([
    0.25, 0.5, 0.75, 1.0,
    Number.NaN, -0.5, 2.0, 0.5,
  ]);
  const png16Rgba = encodePng16Output({ pixels: floatPixels, width: 2, height: 1, channels: 4, flipRows: true });
  assert.deepEqual([...png16Rgba.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png16Rgba[24], 16, 'IHDR bit depth is 16');
  assert.equal(png16Rgba[25], 6, 'IHDR color type is RGBA');

  const png16Rgb = encodePng16Output({ pixels: floatPixels, width: 2, height: 1, channels: 3, flipRows: false });
  assert.equal(png16Rgb[25], 2, 'IHDR color type is RGB');

  const uint16Gray = new Uint16Array([0, 65535]);
  const png16Gray = encodePng16Output({ pixels: uint16Gray, width: 2, height: 1, channels: 1, flipRows: false });
  assert.equal(png16Gray[25], 0, 'IHDR color type is grayscale');

  // Exercise multi-block stored zlib (> 65535 raw bytes)
  const bigPixels = new Float32Array(128 * 128 * 4).fill(0.5);
  const bigPng = encodePng16Output({ pixels: bigPixels, width: 128, height: 128, channels: 4 });
  assert.ok(bigPng.byteLength > 128 * 128 * 8);

  assert.throws(() => encodePng16Output({ pixels: floatPixels, width: 0, height: 1 }), RangeError);
  assert.throws(() => encodePng16Output({ pixels: floatPixels, width: 2, height: 1, channels: 2 }), RangeError);
  assert.throws(() => encodePng16Output({ pixels: new Float32Array(2), width: 2, height: 1, channels: 4 }), RangeError);

  const exrBytes = encodeMultiLayerExrOutput({
    width: 2,
    height: 1,
    layers: [
      { name: 'Combined', pixels: floatPixels, hasAlpha: true },
      { name: 'albedo', pixels: floatPixels },
      { name: 'position', pixels: floatPixels, type: 'float' },
      { name: 'depth', pixels: floatPixels },
      { name: 'custom', pixels: floatPixels, channels: [{ suffix: 'X', component: 0, type: 'float' }, { suffix: 'X', component: 0, type: 'float' }] },
    ],
    flipRows: false,
  });
  assert.deepEqual([...exrBytes.subarray(0, 4)], [0x76, 0x2f, 0x31, 0x01]);
  const headerText = new TextDecoder('latin1').decode(exrBytes.subarray(0, 512));
  assert.ok(headerText.includes('Combined.R'));
  assert.ok(headerText.includes('Combined.A'));
  assert.ok(headerText.includes('albedo.R'));
  assert.ok(headerText.includes('depth.Z'));

  assert.throws(() => encodeMultiLayerExrOutput({ width: 0, height: 1, layers: [] }), RangeError);
  assert.throws(() => encodeMultiLayerExrOutput({ width: 2, height: 1, layers: [] }), TypeError);
  assert.throws(() => encodeMultiLayerExrOutput({ width: 2, height: 1, layers: [{ name: '', pixels: floatPixels }] }), TypeError);
  assert.throws(() => encodeMultiLayerExrOutput({ width: 2, height: 1, layers: [{ name: 'bad', pixels: new Float32Array(2) }] }), RangeError);
});

test('resolveDenoiserChoice and capturePathTracedOutput run lazily with OIDN, wavelet fallback, error fallback and cancellation', async () => {
  assert.deepEqual(await resolveDenoiserChoice({ oidnDenoise: false }), { denoise: 'none', denoiser: null, note: null });
  const fallbackChoice = await resolveDenoiserChoice({ oidnDenoise: true, loadOidn: async () => null });
  assert.equal(fallbackChoice.denoise, 'wavelet');
  assert.match(fallbackChoice.note, /OIDN binary unavailable/);

  const mockDenoiser = { denoiseWithOidn: async ({ color }) => new Float32Array(color) };
  const oidnChoice = await resolveDenoiserChoice({ oidnDenoise: true, loadOidn: async () => mockDenoiser });
  assert.equal(oidnChoice.denoise, 'oidn');

  // Exercise default Node loader path (browser non-Node branch, missing OIDN, and found OIDN via env)
  const browserChoice = await resolveDenoiserChoice({ oidnDenoise: true, nodeVersions: null });
  assert.equal(browserChoice.denoise, 'wavelet');
  const previousOidnEnv = process.env.OIDN_DENOISE_PATH;
  try {
    process.env.OIDN_DENOISE_PATH = '/nonexistent-oidn-binary-path';
    const missingChoice = await resolveDenoiserChoice({ oidnDenoise: true });
    assert.equal(missingChoice.denoise, 'wavelet');
    process.env.OIDN_DENOISE_PATH = process.execPath;
    const foundChoice = await resolveDenoiserChoice({ oidnDenoise: true });
    assert.equal(foundChoice.denoise, 'oidn');
  } finally {
    if (previousOidnEnv === undefined) delete process.env.OIDN_DENOISE_PATH;
    else process.env.OIDN_DENOISE_PATH = previousOidnEnv;
  }

  // Exercise real lazy import of src/path-tracer.js at tiny 16x16 resolution
  const realTrace = await capturePathTracedOutput({
    parts: [unitTrianglePart()],
    environment: { lightDirection: [-1, 2, 1], keyColor: [1, 1, 1], keyIntensity: 1 },
    camera: { eye: [0.3, 0.3, 2], target: [0.3, 0.3, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    output: { width: 16, height: 16 },
    samples: 1,
    bounces: 2,
    oidnDenoise: false,
  });
  assert.equal(realTrace.width, 16);
  assert.equal(realTrace.height, 16);
  assert.equal(realTrace.rgba.length, 16 * 16 * 4);
  assert.equal(realTrace.denoiserUsed, 'none');

  // Mocked OIDN success path
  const featureBuffer = new Float32Array(16 * 16 * 3).fill(0.5);
  const fakePathTracer = {
    renderPathTracedImage: async () => ({
      linear: featureBuffer,
      rgba: new Uint8ClampedArray(16 * 16 * 4),
      features: { color: featureBuffer, albedo: featureBuffer, normal: featureBuffer },
      report: { samples: 4 },
    }),
    toneMapToRgba8: () => new Uint8ClampedArray(16 * 16 * 4).fill(200),
  };
  const oidnResult = await capturePathTracedOutput({
    parts: [unitTrianglePart()],
    camera: { eye: [0, 0, 2], target: [0, 0, 0] },
    output: { width: 16, height: 16 },
    samples: 4,
    oidnDenoise: true,
    loadPathTracer: async () => fakePathTracer,
    loadOidn: async () => mockDenoiser,
  });
  assert.equal(oidnResult.denoiserUsed, 'oidn');
  assert.equal(oidnResult.rgba[0], 200);

  // Mocked OIDN runtime failure falls back cleanly
  const failingOidnResult = await capturePathTracedOutput({
    parts: [unitTrianglePart()],
    camera: { eye: [0, 0, 2], target: [0, 0, 0] },
    output: { width: 16, height: 16 },
    samples: 4,
    oidnDenoise: true,
    loadPathTracer: async () => fakePathTracer,
    loadOidn: async () => ({ denoiseWithOidn: async () => { throw new Error('binary crashed'); } }),
  });
  assert.equal(failingOidnResult.denoiserUsed, 'wavelet');
  assert.match(failingOidnResult.denoiserNote, /OIDN failed \(binary crashed\)/);

  // Validation & cancellation
  await assert.rejects(capturePathTracedOutput({ parts: [], camera: {}, output: { width: 16, height: 16 } }), TypeError);
  await assert.rejects(capturePathTracedOutput({ parts: [unitTrianglePart()], camera: null, output: { width: 16, height: 16 } }), TypeError);
  await assert.rejects(capturePathTracedOutput({ parts: [unitTrianglePart()], camera: {}, output: { width: 0, height: 16 } }), RangeError);
  await assert.rejects(capturePathTracedOutput({ parts: [unitTrianglePart()], camera: {}, output: { width: 16, height: 16 }, samples: 0 }), RangeError);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(capturePathTracedOutput({ parts: [unitTrianglePart()], camera: {}, output: { width: 16, height: 16 }, signal: aborted.signal }), /canceled/);
});

test('captureFloatOutput exports PNG 16-bit and Multi-layer EXR via lazy float-output', async () => {
  assert.deepEqual(FLOAT_EXPORT_FORMATS, ['png16', 'exr']);
  const fakeFloatOutput = {
    outputFor: () => ({ framebuffer: { id: 'beauty' } }),
    readFloatPixels: (_backend, framebuffer, width, height) => {
      const fill = framebuffer.id === 'beauty' ? 0.5 : 0.25;
      return new Float32Array(width * height * 4).fill(fill);
    },
  };
  const canvas = { width: 4, height: 2 };
  const record = { renderer: { backend: {}, passSupport: { framebuffer: { id: 'pass' } } } };

  const png16 = await captureFloatOutput({
    record,
    canvas,
    format: 'png16',
    loadFloatOutput: async () => fakeFloatOutput,
  });
  assert.equal(png16.format, 'png16');
  assert.equal(png16.mimeType, 'image/png');
  assert.equal(png16.bytes[24], 16);

  const renderedPasses = [];
  const exr = await captureFloatOutput({
    record: { renderer: { context: {}, passSupport: { framebuffer: { id: 'pass' } } } },
    canvas,
    format: 'exr',
    passes: ['albedo', 'depth'],
    region: { x: 0, y: 0, width: 2, height: 2 },
    renderPass: async passName => { renderedPasses.push(passName); },
    loadFloatOutput: async () => fakeFloatOutput,
  });
  assert.deepEqual(renderedPasses, ['albedo', 'depth']);
  assert.deepEqual(exr.layers, ['Combined', 'albedo', 'depth']);
  assert.deepEqual([...exr.bytes.subarray(0, 4)], [0x76, 0x2f, 0x31, 0x01]);

  // Without renderPass callback and missing passSupport error
  await assert.rejects(
    captureFloatOutput({
      record: { renderer: { context: {} } },
      canvas,
      format: 'exr',
      passes: ['normal'],
      loadFloatOutput: async () => fakeFloatOutput,
    }),
    /installRenderPasses/,
  );
  await assert.rejects(captureFloatOutput({ record, canvas, format: 'jpeg' }), RangeError);
  await assert.rejects(captureFloatOutput({ record: {}, canvas, format: 'png16' }), TypeError);

  // Exercise default lazy loader of src/float-output.js (fails cleanly on stub context without EXT_color_buffer_float)
  await assert.rejects(
    captureFloatOutput({
      record: { renderer: { context: { getExtension: () => null } } },
      canvas,
      format: 'png16',
    }),
    /EXT_color_buffer_float/,
  );
});

test('captureTurntableOutput, captureVideoOutput and exportMeshOutput run end-to-end and restore scene state', async () => {
  assert.deepEqual(MESH_EXPORT_FORMATS, ['obj', 'stl', 'ply']);
  const canvas = { style: { width: '320px', height: '180px' } };
  const renderer = { pixelRatio: 1, resize() {} };

  const cameraLog = [];
  const controllerWithSetter = {
    viewportWidth: 320,
    viewportHeight: 180,
    setViewportSize() {},
    scene: { camera: { eye: [0, 1, 4], target: [0, 1, 0], up: [0, 1, 0] } },
    setCamera(pose) { cameraLog.push(pose); },
  };
  const progressEvents = [];
  const turntable = await captureTurntableOutput({
    canvas,
    controller: controllerWithSetter,
    renderer,
    output: { width: 320, height: 180 },
    frames: 4,
    angleDegrees: 360,
    captureFrame: index => `frame-${index}`,
    onProgress: update => progressEvents.push(update),
  });
  assert.equal(turntable.frameCount, 4);
  assert.equal(progressEvents.at(-1).fraction, 1);
  // Last call restores initial pose
  assert.deepEqual(cameraLog.at(-1).eye, [0, 1, 4]);

  // Partial angle with direct scene camera mutation and exportRecipe fallback
  const directController = {
    viewportWidth: 160,
    viewportHeight: 90,
    setViewportSize() {},
    scene: { camera: { eye: [0, 0, 2], target: [0, 0, 0] } },
  };
  const partialTurntable = await captureTurntableOutput({
    canvas,
    controller: directController,
    renderer,
    output: { width: 160, height: 90 },
    frames: 3,
    angleDegrees: 90,
    captureFrame: index => index,
  });
  assert.equal(partialTurntable.frames[2].angleDegrees, 90);
  assert.deepEqual(directController.scene.camera.eye, [0, 0, 2]);

  const recipeOnlyController = {
    viewportWidth: 160,
    viewportHeight: 90,
    setViewportSize() {},
    exportRecipe: () => ({ camera: { eye: [1, 0, 0], target: [0, 0, 0] } }),
  };
  const recipeTurntable = await captureTurntableOutput({
    canvas,
    controller: recipeOnlyController,
    renderer,
    output: { width: 160, height: 90 },
    frames: 2,
    angleDegrees: 180,
    captureFrame: index => index,
  });
  assert.equal(recipeTurntable.frameCount, 2);

  await assert.rejects(captureTurntableOutput({ canvas, controller: directController, renderer, output: { width: 16, height: 16 }, frames: 1, captureFrame: () => {} }), RangeError);
  await assert.rejects(captureTurntableOutput({ canvas, controller: directController, renderer, output: { width: 16, height: 16 }, frames: 4, angleDegrees: 5, captureFrame: () => {} }), RangeError);
  await assert.rejects(captureTurntableOutput({ canvas, controller: directController, renderer, output: { width: 16, height: 16 }, frames: 4 }), TypeError);
  await assert.rejects(captureTurntableOutput({ canvas, controller: {}, renderer, output: { width: 16, height: 16 }, frames: 4, captureFrame: () => {} }), TypeError);

  // Video capture with & without encoder
  const timeHistory = [];
  const videoController = {
    viewportWidth: 320,
    viewportHeight: 180,
    time: 1.5,
    setViewportSize() {},
    setTime(seconds) { timeHistory.push(seconds); },
  };
  const video = await captureVideoOutput({
    canvas,
    controller: videoController,
    renderer,
    output: { width: 320, height: 180 },
    fps: 10,
    durationSeconds: 0.3,
    captureFrame: (index, time) => ({ index, time }),
    encodeVideo: async ({ frames }) => ({ bytes: new Uint8Array([frames.length]) }),
    onProgress: () => {},
  });
  assert.equal(video.frameCount, 3);
  assert.deepEqual([...video.bytes], [3]);
  assert.equal(timeHistory.at(-1), 1.5, 'initial playback time is restored');

  const rawVideo = await captureVideoOutput({
    canvas,
    controller: { viewportWidth: 160, viewportHeight: 90, setViewportSize() {} },
    renderer,
    output: { width: 160, height: 90 },
    fps: 2,
    durationSeconds: 1,
    captureFrame: index => index,
  });
  assert.equal(rawVideo.bytes, null);
  assert.equal(rawVideo.frameCount, 2);

  await assert.rejects(captureVideoOutput({ canvas, controller: videoController, renderer, output: { width: 16, height: 16 }, fps: 0, captureFrame: () => {} }), RangeError);
  await assert.rejects(captureVideoOutput({ canvas, controller: videoController, renderer, output: { width: 16, height: 16 }, fps: 10, durationSeconds: 0, captureFrame: () => {} }), RangeError);
  await assert.rejects(captureVideoOutput({ canvas, controller: videoController, renderer, output: { width: 16, height: 16 }, fps: 10, durationSeconds: 1 }), TypeError);

  // Real lazy src/export-mesh.js for OBJ + MTL and binary STL
  const objExport = await exportMeshOutput({ parts: [unitTrianglePart()], format: 'obj', mtlFilename: 'hero.mtl' });
  assert.equal(objExport.format, 'obj');
  assert.ok(objExport.obj.includes('mtllib hero.mtl'));
  assert.ok(objExport.mtl.includes('newmtl material_0'));
  assert.ok(objExport.bytes.byteLength > 0);
  assert.ok(objExport.mtlBytes.byteLength > 0);

  const stlExport = await exportMeshOutput({ parts: [unitTrianglePart()], format: 'stl' });
  assert.equal(stlExport.format, 'stl');
  assert.equal(stlExport.bytes.byteLength, 84 + 50);

  await assert.rejects(exportMeshOutput({ parts: [unitTrianglePart()], format: 'usd' }), RangeError);
});

// ============================================================================
// 3. Expanded Import I/O (src/studio-import.js)
// ============================================================================

test('detectTextureMapSlot and resolveRequestedMapSlot cover PBR slots, DirectX normals and invalid overrides', () => {
  assert.ok(STUDIO_IMPORT_ACCEPT.includes('.ply'));
  assert.ok(STUDIO_IMPORT_ACCEPT.includes('.spz'));
  assert.ok(STUDIO_IMPORT_ACCEPT.includes('.cube'));
  assert.ok(IMPORT_PBR_MAP_SLOTS.includes('occlusionMap'));

  assert.deepEqual(detectTextureMapSlot(null), { field: 'colorMap', role: 'color' });
  assert.deepEqual(detectTextureMapSlot('brick.png'), { field: 'colorMap', role: 'color' });
  assert.deepEqual(detectTextureMapSlot('stone_normal.png'), { field: 'normalMap', role: 'normal', convention: 'opengl' });
  assert.deepEqual(detectTextureMapSlot('Stone_NormalDX.png'), { field: 'normalMap', role: 'normal', convention: 'directx' });
  assert.deepEqual(detectTextureMapSlot('oak_roughness.png'), { field: 'roughnessMap', role: 'roughness' });
  assert.deepEqual(detectTextureMapSlot('iron_metallic.png'), { field: 'metallicMap', role: 'metallic' });
  assert.deepEqual(detectTextureMapSlot('tile_ao.png'), { field: 'occlusionMap', role: 'occlusion' });
  assert.deepEqual(detectTextureMapSlot('ground_height.png'), { field: 'heightMap', role: 'height' });

  assert.deepEqual(resolveRequestedMapSlot('auto', 'tile_ao.png'), { field: 'occlusionMap', role: 'occlusion' });
  assert.deepEqual(resolveRequestedMapSlot('roughnessMap', 'plain.png'), { field: 'roughnessMap', role: 'roughness' });
  assert.deepEqual(resolveRequestedMapSlot('normalMap', 'wall_dx.png'), { field: 'normalMap', role: 'normal' });
  assert.deepEqual(resolveRequestedMapSlot('normalMap', 'Wall_NormalDX.png'), { field: 'normalMap', role: 'normal', convention: 'directx' });
  assert.deepEqual(resolveRequestedMapSlot('metallic', 'plain.png'), { field: 'metallicMap', role: 'metallic' });
  assert.deepEqual(resolveRequestedMapSlot('normal', 'Wall_NormalDX.png'), { field: 'normalMap', role: 'normal', convention: 'directx' });
  assert.throws(() => resolveRequestedMapSlot(123, 'plain.png'), TypeError);
  assert.throws(() => resolveRequestedMapSlot('specularMap', 'plain.png'), RangeError);
});

test('studio-import imports Gaussian Splats (.ply and .spz), .cube 3D LUTs, and multi-slot PBR texture maps', async testContext => {
  installImageDecoder(testContext);
  const host = createHost();
  host.files.splat = new Map();
  host.files.look = new Map();
  host.hooks.look = async id => new TextDecoder('utf-8').decode(host.files.look.get(id));
  const catalog = createStudioCatalog(host.hooks);
  const controller = createStudioController({
    scene: createAgentScene(baseRecipe(), {}, { assets: catalog.pool, sequenceFrames: catalog.pool }),
    assets: catalog.pool,
  });
  const prepareRecipe = nextRecipe => catalog.prepare(nextRecipe);

  // 1) .ply Gaussian splat
  const importedSplats = [];
  const plyMessage = await importFile(
    { name: 'garden.ply', bytes: makeMinimalPlySplat(2) },
    { catalog, controller, prepareRecipe, onSplatImported: entry => importedSplats.push(entry) },
  );
  assert.equal(plyMessage, 'Placed Gaussian splat garden.ply (2 splats)');
  assert.equal(importedSplats.length, 1);
  assert.equal(importedSplats[0].extension, 'ply');
  const plyNode = controller.exportRecipe().nodes.find(node => node.id === 'garden');
  assert.equal(plyNode.properties.kind, 'gaussian-splat');
  assert.equal(plyNode.properties.splatCount, 2);
  assert.ok(catalog.pool.has(`splat:${plyNode.properties.splatId}`));
  controller.undo();
  assert.equal(controller.exportRecipe().nodes.some(node => node.id === 'garden'), false);

  // 2) .spz Gaussian splat
  const spzMessage = await importFile(
    { name: 'scan.spz', bytes: makeMinimalSpzV3(2) },
    { catalog, controller, prepareRecipe },
  );
  assert.equal(spzMessage, 'Placed Gaussian splat scan.spz (2 splats)');
  const spzNode = controller.exportRecipe().nodes.find(node => node.id === 'scan');
  assert.equal(spzNode.properties.splatFormat, 'spz');

  // Refused invalid .ply, .spz v4, and oversized .ply
  await assert.rejects(
    importFile({ name: 'broken.ply', bytes: new TextEncoder().encode('ply\nformat ascii 1.0\nend_header\n') }, { catalog, controller, prepareRecipe }),
    /could not be read as a Gaussian splat \(\.ply\)/,
  );
  await assert.rejects(
    importFile({ name: 'v4.spz', bytes: new Uint8Array([0x4e, 0x47, 0x53, 0x50, 4, 0, 0, 0]) }, { catalog, controller, prepareRecipe }),
    /could not be read as a Gaussian splat \(\.spz\)/,
  );
  await assert.rejects(
    importFile({ name: 'huge.ply', size: 70 * 1024 * 1024, arrayBuffer: async () => assert.fail('must not read oversized splat') }, { catalog, controller, prepareRecipe }),
    /Prune low-opacity splats/,
  );

  // 3) .cube 3D LUT
  const cubeMessage = await importFile(
    { name: 'cinema.cube', bytes: makeMinimalCubeLut() },
    { catalog, controller, prepareRecipe },
  );
  assert.equal(cubeMessage, 'Look LUT set to cinema.cube');
  const lookId = controller.exportRecipe().environment.look;
  assert.match(lookId, /^[a-f0-9]{64}$/);
  assert.equal(catalogLook(lookId).size, 2);
  controller.undo();
  assert.equal(controller.exportRecipe().environment.look, undefined);

  await assert.rejects(
    importFile({ name: 'bad.cube', bytes: new TextEncoder().encode('LUT_3D_SIZE 2\n0 0 0\n') }, { catalog, controller, prepareRecipe }),
    /could not be read as a \.cube 3D LUT/,
  );
  await assert.rejects(
    importFile({ name: 'huge.cube', size: 5 * 1024 * 1024, arrayBuffer: async () => assert.fail('must not read oversized cube') }, { catalog, controller, prepareRecipe }),
    /Export a 33-point or 65-point \.cube LUT/,
  );

  // 4) Multi-slot PBR texture maps (auto-detected & explicit + batch importFiles)
  controller.selectNode('floor');
  const batch = await importFiles(
    [
      { name: 'floor_NormalDX.png', bytes: tinyPng() },
      { name: 'floor_roughness.png', bytes: tinyPng() },
      { name: 'floor_metallic.png', bytes: tinyPng() },
      { name: 'floor_ao.png', bytes: tinyPng() },
      { name: 'floor_height.png', bytes: tinyPng() },
      { file: { name: 'custom_albedo.png', bytes: tinyPng() }, mapSlot: 'colorMap' },
      { name: 'invalid.txt', bytes: new TextEncoder().encode('nope') },
    ],
    { catalog, controller, prepareRecipe },
  );
  assert.equal(batch.messages.length, 6);
  assert.equal(batch.errors.length, 1);
  assert.equal(batch.errors[0].fileName, 'invalid.txt');
  const grass = controller.exportRecipe().materials.find(material => material.id === 'grass');
  assert.ok(grass.colorMap);
  assert.ok(grass.normalMap);
  assert.equal(grass.normalConvention, 'directx');
  assert.ok(grass.roughnessMap);
  assert.equal(grass.roughness, 1);
  assert.ok(grass.metallicMap);
  assert.equal(grass.metallic, 1);
  assert.ok(grass.occlusionMap);
  assert.ok(grass.heightMap);

  // Short binary file (< 4 bytes) cleanly fails unknown type check
  await assert.rejects(
    importFile({ name: 'tiny.bin', bytes: new Uint8Array([1, 2]) }, { catalog, controller, prepareRecipe }),
    /not a file Studio can import/,
  );

  // Additional edge cases: WebP, JPEG, ArrayBuffer bytes, non-surface / map-sequence / missing-material refusals, post-read size limit, GLB errors, selection cleared during store
  const minimalWebp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, 0x4c, 0x12, 0x00, 0x00, 0x00, 0x2f, 0x01, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const minimalJpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03, 0x01, 0x11, 0x00,
  ]);
  assert.match(await importFile({ name: 'photo.webp', bytes: minimalWebp.buffer }, { catalog, controller, prepareRecipe }), /Colour map/);
  assert.match(await importFile({ name: 'photo.jpg', bytes: minimalJpeg }, { catalog, controller, prepareRecipe }), /Colour map/);

  // Non-alphanumeric filename falls back to "import" id and increments counter past existing suffixes
  assert.equal(await importFile({ name: '', bytes: triangleGlb() }, { catalog, controller, prepareRecipe }), 'Placed file');
  assert.equal(await importFile({ name: '---.glb', bytes: triangleGlb() }, { catalog, controller, prepareRecipe }), 'Placed ---.glb');
  assert.equal(await importFile({ name: '---.glb', bytes: triangleGlb() }, { catalog, controller, prepareRecipe }), 'Placed ---.glb');
  assert.equal(await importFile({ name: '---.glb', bytes: triangleGlb() }, { catalog, controller, prepareRecipe }), 'Placed ---.glb');

  // Oversized after reading bytes (when file.size is omitted)
  const oversizedCube = new Uint8Array(4 * 1024 * 1024 + 32);
  oversizedCube.set(new TextEncoder().encode('LUT_3D_SIZE 2\n'), 0);
  await assert.rejects(
    importFile({ name: 'unknown.dat', arrayBuffer: async () => oversizedCube.buffer }, { catalog, controller, prepareRecipe }),
    /Export a 33-point or 65-point \.cube LUT/,
  );
  // Corrupt HDR and corrupt GLB staging failures (generic Error and RangeError)
  await assert.rejects(
    importFile({ name: 'bad.hdr', bytes: new TextEncoder().encode('#?RADIANCE\n\nnot-a-size\n') }, { catalog, controller, prepareRecipe }),
    /could not be read as a Radiance \.hdr/,
  );
  const corruptGlb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
  await assert.rejects(
    importFile({ name: 'bad.glb', bytes: corruptGlb }, { catalog, controller, prepareRecipe }),
    /is not a glTF model Studio can read/,
  );
  const rangeErrorCatalog = {
    ...catalog,
    stageFile: async () => { throw new RangeError('Mesh has 99999999 vertices'); },
  };
  await assert.rejects(
    importFile({ name: 'huge-mesh.glb', bytes: triangleGlb() }, { catalog: rangeErrorCatalog, controller, prepareRecipe }),
    /99999999/,
  );

  // Material problems: no material, non-surface material, map sequence material, and selection cleared mid-store
  const edgeRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'g', type: 'plane' }],
    materials: [
      { id: 'leaf', tag: 'foliage', color: [0.2, 0.6, 0.2], roughness: 0.5, metallic: 0 },
      { id: 'plain', tag: 'surface', color: [0.5, 0.5, 0.5], roughness: 0.5, metallic: 0 },
    ],
    nodes: [
      { id: 'bare', geometry: 'g' },
      { id: 'foliage-node', geometry: 'g', material: 'leaf' },
      { id: 'plain-node', geometry: 'g', material: 'plain' },
    ],
  };
  const edgeController = createStudioController({
    scene: createAgentScene(edgeRecipe, {}, { assets: catalog.pool, sequenceFrames: catalog.pool }),
    assets: catalog.pool,
  });
  const bareController = {
    selectedNodeId: 'bare',
    scene: { parts: [] },
    exportRecipe: () => ({
      geometries: [{ id: 'g', type: 'plane' }],
      materials: [],
      nodes: [{ id: 'bare', geometry: 'g' }],
    }),
  };
  await assert.rejects(importFile({ name: 'a.png', bytes: tinyPng() }, { catalog, controller: bareController, prepareRecipe }), /has no material/);
  edgeController.selectNode('foliage-node');
  await assert.rejects(importFile({ name: 'a.png', bytes: tinyPng() }, { catalog, controller: edgeController, prepareRecipe }), /uses a foliage material/);

  const sequenceController = {
    selectedNodeId: 'seq',
    scene: { parts: [] },
    exportRecipe: () => ({
      geometries: [{ id: 'g', type: 'plane' }],
      materials: [{ id: 'seqMat', tag: 'surface', map: { frames: ['a'] } }],
      nodes: [{ id: 'seq', geometry: 'g', material: 'seqMat' }],
    }),
  };
  await assert.rejects(importFile({ name: 'a.png', bytes: tinyPng() }, { catalog, controller: sequenceController, prepareRecipe }), /already plays a map sequence/);

  edgeController.selectNode('plain-node');
  const deselectingCatalog = {
    ...catalog,
    storeFile: async entry => {
      await catalog.storeFile(entry);
      edgeController.selectNode(null);
    },
  };
  await assert.rejects(importFile({ name: 'race.png', bytes: tinyPng() }, { catalog: deselectingCatalog, controller: edgeController, prepareRecipe }), /Select the object/);

  // Multiple unmapped objects trigger "and N more" branch
  const unmappedController = {
    selectedNodeId: 'n1',
    scene: {
      parts: [
        { name: 'u1', material: { id: 'm1' }, geometry: {} },
        { name: 'u2', material: { id: 'm1' }, geometry: {} },
        { name: 'u3', material: { id: 'm1' }, geometry: {} },
        { name: 'u4', material: { id: 'm1' }, geometry: {} },
      ],
    },
    exportRecipe: () => ({
      geometries: [{ id: 'g', type: 'icoSphere' }],
      materials: [{ id: 'm1', tag: 'surface' }],
      nodes: [
        { id: 'n1', geometry: 'g', material: 'm1' },
        { id: 'u1', geometry: 'g', material: 'm1' },
        { id: 'u2', geometry: 'g', material: 'm1' },
        { id: 'u3', geometry: 'g', material: 'm1' },
        { id: 'u4', geometry: 'g', material: 'm1' },
      ],
    }),
  };
  await assert.rejects(importFile({ name: 'tex.png', bytes: tinyPng() }, { catalog, controller: unmappedController, prepareRecipe }), /and 1 more have no UV/);

  // Empty-stem .glb and .ply names fall back to nodeId for label
  assert.equal(await importFile({ name: '.glb', bytes: triangleGlb() }, { catalog, controller, prepareRecipe }), 'Placed .glb');
  assert.equal(await importFile({ name: '.ply', bytes: makeMinimalPlySplat(1) }, { catalog, controller, prepareRecipe }), 'Placed Gaussian splat .ply (1 splats)');

  // Image stage failure, string GLB error, and oversized image (> 64 MiB)
  controller.selectNode('floor');
  const failingImageCatalog = {
    ...catalog,
    stageFile: async () => { throw new Error('corrupt image'); },
  };
  await assert.rejects(
    importFile({ name: 'corrupt.png', bytes: tinyPng() }, { catalog: failingImageCatalog, controller, prepareRecipe }),
    /could not be read as an image/,
  );
  const stringErrorCatalog = {
    ...catalog,
    stageFile: async () => { throw 'raw glb failure'; },
  };
  await assert.rejects(
    importFile({ name: 'raw.glb', bytes: triangleGlb() }, { catalog: stringErrorCatalog, controller, prepareRecipe }),
    /raw glb failure/,
  );
  const oversizedPng = tinyPng();
  const hugePngBytes = new Uint8Array(64 * 1024 * 1024 + 16);
  hugePngBytes.set(oversizedPng, 0);
  await assert.rejects(
    importFile({ name: 'big.png', arrayBuffer: async () => hugePngBytes.buffer }, { catalog, controller, prepareRecipe }),
    /Save a smaller version/,
  );

  // Unmapped users with missing scene, missing part.geometry, and duplicate label
  const dupUnmappedController = {
    selectedNodeId: 'n1',
    scene: {
      parts: [
        { name: 'u1', material: { id: 'm1' } },
        { name: 'u1', material: { id: 'm1' } },
      ],
    },
    exportRecipe: () => ({
      geometries: [{ id: 'g', type: 'icoSphere' }],
      materials: [{ id: 'm1', tag: 'surface' }],
      nodes: [
        { id: 'n1', geometry: 'g', material: 'm1' },
        { id: 'u1', geometry: 'g', material: 'm1' },
      ],
    }),
  };
  await assert.rejects(importFile({ name: 'tex.png', bytes: tinyPng() }, { catalog, controller: dupUnmappedController, prepareRecipe }), /u1 has no UV/);
  const noSceneController = {
    selectedNodeId: 'n1',
    exportRecipe: () => ({
      geometries: [{ id: 'g', type: 'plane' }],
      materials: [{ id: 'm1', tag: 'surface' }],
      nodes: [{ id: 'n1', geometry: 'g', material: 'm1' }],
    }),
    applyImportOperations() {},
  };
  assert.match(await importFile({ name: 'ok.png', bytes: tinyPng() }, { catalog, controller: noSceneController, prepareRecipe }), /Colour map/);

  // Batch importFiles with null entry fallback
  const badBatch = await importFiles([null], { catalog, controller: edgeController, prepareRecipe });
  assert.equal(badBatch.errors[0].fileName, 'file');
});

// ============================================================================
// 4. Interactive Bake Popover & Mark (src/studio-bake-popover.js, src/studio-bake-mark.js)
// ============================================================================

test('runLightmapBakeJob and runMeshMapBakeJob run lazily, report progress and honor cancellation', async () => {
  const roomParts = createAgentScene(closedRoomWithoutBake()).parts;
  const lighting = {
    pointLights: [],
    spotLights: [],
    areaLights: [],
    keyColor: [1, 1, 1],
    skyTop: [0.5, 0.6, 0.8],
    skyBottom: [0.3, 0.3, 0.3],
    lightDirection: [-0.3, -1, -0.2],
  };
  const lightProgress = [];
  const lightResult = await runLightmapBakeJob({
    parts: roomParts,
    lighting,
    options: { samples: 1, bounces: 1, texelsPerUnit: 1, maxResolution: 16 },
    onProgress: update => lightProgress.push(update.percent),
  });
  assert.equal(lightResult.kind, 'lightmap');
  assert.equal(lightResult.parts.length, roomParts.length);
  assert.equal(lightProgress.at(-1), 100);

  await assert.rejects(runLightmapBakeJob({ parts: [], lighting }), TypeError);
  await assert.rejects(runLightmapBakeJob({ parts: roomParts, lighting: null }), TypeError);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(runLightmapBakeJob({ parts: roomParts, lighting, signal: preAborted.signal }), /canceled/);

  const midAbort = new AbortController();
  await assert.rejects(
    runLightmapBakeJob({
      parts: roomParts,
      lighting,
      options: { samples: 1, bounces: 1, texelsPerUnit: 1, maxResolution: 16 },
      signal: midAbort.signal,
      onProgress: update => {
        if (update.percent >= 25) midAbort.abort();
      },
    }),
    /canceled/,
  );

  // Mesh map bakes: AO, Curvature, Normal (self and high-to-low), Thickness
  const uvMesh = sphere(6, 4);
  for (const kind of ['ao', 'curvature', 'normal', 'thickness']) {
    const progress = [];
    const baked = await runMeshMapBakeJob({
      kind,
      geometry: uvMesh,
      highGeometry: kind === 'normal' ? uvMesh : undefined,
      options: { resolution: 8, rays: 2 },
      onProgress: update => progress.push(update.percent),
    });
    assert.equal(baked.kind, kind);
    assert.equal(baked.width, 8);
    assert.equal(baked.height, 8);
    assert.equal(progress.at(-1), 100);
  }
  const selfNormal = await runMeshMapBakeJob({ kind: 'normal', geometry: uvMesh, options: { resolution: 8 } });
  assert.equal(selfNormal.width, 8);

  await assert.rejects(runMeshMapBakeJob({ kind: 'metallic', geometry: uvMesh }), RangeError);
  await assert.rejects(runMeshMapBakeJob({ kind: 'ao', geometry: null }), TypeError);
  await assert.rejects(runMeshMapBakeJob({ kind: 'ao', geometry: uvMesh, signal: preAborted.signal }), /canceled/);
  assert.ok(box(0, 1).positions.length > 0);
});

test('createBakePopover and createBakeMark handle interactive triggers, settings, progress, cancel and clean mark textContent', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());

  assert.deepEqual(BAKE_JOB_KINDS.map(entry => entry.id), ['lightmap', 'ao', 'curvature', 'normal']);
  assert.deepEqual([...MESH_MAP_BAKE_RESOLUTIONS], [128, 256, 512, 1024]);

  // Popover without handler
  let closedCount = 0;
  const barePopover = createBakePopover({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onClose: () => { closedCount += 1; },
  });
  await barePopover.startBake('ao');
  assert.match(barePopover.element.querySelector('.crucible-studio-bake-status').textContent, /No bake handler wired/);
  assert.equal(barePopover.cancelBake(), false);
  await assert.rejects(barePopover.startBake('unknown'), RangeError);
  byDataset(barePopover.element, 'bakeAction', 'close').click();
  assert.equal(closedCount, 1);

  // Settings edits on popover
  const samplesInput = byDataset(barePopover.element, 'bakeSamples', 'true');
  samplesInput.value = '128';
  dispatch(samplesInput, 'input');
  samplesInput.value = 'bad';
  dispatch(samplesInput, 'change');
  const bouncesInput = byDataset(barePopover.element, 'bakeBounces', 'true');
  bouncesInput.value = '5';
  dispatch(bouncesInput, 'input');
  const texelsInput = byDataset(barePopover.element, 'bakeTexels', 'true');
  texelsInput.value = '12.5';
  dispatch(texelsInput, 'input');
  const resolutionSelect = byDataset(barePopover.element, 'bakeResolution', 'true');
  resolutionSelect.value = '256';
  dispatch(resolutionSelect, 'change');
  resolutionSelect.value = '999';
  dispatch(resolutionSelect, 'change');
  const raysInput = byDataset(barePopover.element, 'bakeRays', 'true');
  raysInput.value = '32';
  dispatch(raysInput, 'input');
  assert.deepEqual(barePopover.getSettings(), {
    lightmapSamples: 128,
    lightmapBounces: 5,
    texelsPerUnit: 12.5,
    meshResolution: 256,
    meshRays: 32,
    normalRayDistance: null,
    normalEdgePadding: null,
  });

  // Interactive bake mark + popover lifecycle, progress & cancel
  const viewport = dom.document.createElement('div');
  dom.document.body.append(viewport);
  let resolveDeferred = null;
  let canceledCount = 0;
  let mode = 'succeed';
  const bakeMark = createBakeMark({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onStartBake: async ({ kind, onProgress, signal }) => {
      onProgress({ stage: `Working ${kind}`, fraction: 0.5 });
      if (mode === 'fail') {
        throw new Error('Missing UVs');
      }
      if (mode === 'wait') {
        await new Promise(resolve => { resolveDeferred = resolve; });
        if (signal.aborted) throw new Error('aborted');
      }
      if (mode === 'wait-soft-cancel') {
        await new Promise(resolve => { resolveDeferred = resolve; });
        return null;
      }
      return { summary: `Baked ${kind} ok` };
    },
    onCancelBake: () => { canceledCount += 1; },
  });
  viewport.append(bakeMark.element);

  // Legacy passive show(true) / show(false) keeps exact textContent
  assert.equal(bakeMark.element.hidden, true);
  bakeMark.show(true);
  bakeMark.show(true);
  assert.equal(bakeMark.element.hidden, false);
  assert.equal(bakeMark.element.textContent, 'Baking light');
  bakeMark.show(false);
  assert.equal(bakeMark.element.hidden, true);
  assert.equal(bakeMark.element.textContent, '');

  // Clicking mark opens popover as sibling (never inside mark)
  bakeMark.element.click();
  assert.equal(bakeMark.isPopoverOpen, true);
  assert.equal(bakeMark.element.textContent, '', 'popover text never leaks into mark textContent');
  bakeMark.openPopover(); // idempotent

  // Trigger lightmap bake via DOM click and exercise default summary + no-message error + progress fallbacks
  byDataset(bakeMark.popover.element, 'bakeKind', 'lightmap').click();
  await dom.settle();
  assert.equal(bakeMark.popover.element.querySelector('.crucible-studio-bake-status').textContent, 'Baked lightmap ok');
  assert.equal(bakeMark.popover.isRunning, false);

  // Trigger with default summary (handler returns undefined) & empty progress object
  const defaultSummaryPopover = createBakePopover({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onStartBake: async ({ onProgress, signal }) => {
      onProgress({});
      if (signal.aborted) return undefined;
      return undefined;
    },
  });
  await defaultSummaryPopover.startBake('ao');
  assert.equal(defaultSummaryPopover.element.querySelector('.crucible-studio-bake-status').textContent, 'Baked Mesh AO');

  // Error object without .message uses fallback message
  const noMessageErrorPopover = createBakePopover({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onStartBake: async () => {
      throw {};
    },
  });
  await noMessageErrorPopover.startBake('normal');
  assert.equal(noMessageErrorPopover.element.querySelector('.crucible-studio-bake-status').textContent, 'Normal bake failed.');

  // Failure status
  mode = 'fail';
  await bakeMark.popover.startBake('ao');
  assert.equal(bakeMark.popover.element.querySelector('.crucible-studio-bake-status').dataset.state, 'failed');
  assert.equal(bakeMark.popover.element.querySelector('.crucible-studio-bake-status').textContent, 'Missing UVs');

  // Cancel while running (reject path) & onProgress ignored after abort
  mode = 'wait';
  const runningPromise = bakeMark.popover.startBake('curvature');
  assert.equal(bakeMark.popover.isRunning, true);
  assert.equal(await bakeMark.popover.startBake('normal'), null, 'ignores second concurrent bake');
  byDataset(bakeMark.popover.element, 'bakeAction', 'cancel').click();
  resolveDeferred();
  await runningPromise;
  assert.equal(canceledCount, 1);
  assert.match(bakeMark.popover.element.querySelector('.crucible-studio-bake-status').textContent, /canceled/);

  // Cancel while running (soft resolve path) + post-abort onProgress ignored
  mode = 'wait-soft-cancel';
  let captureProgress = null;
  const abortProgressPopover = createBakePopover({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onStartBake: async ({ onProgress }) => {
      captureProgress = onProgress;
      await new Promise(resolve => { resolveDeferred = resolve; });
      captureProgress({ stage: 'Late', percent: 99 });
      return null;
    },
  });
  const softPromise = abortProgressPopover.startBake('normal');
  abortProgressPopover.cancelBake();
  resolveDeferred();
  await softPromise;
  assert.match(abortProgressPopover.element.querySelector('.crucible-studio-bake-status').textContent, /canceled/);

  // Pointer inside keeps popover open, outside closes it (including event without composedPath), keyboard toggles/escapes
  dispatch(bakeMark.popover.element, 'pointerdown', {});
  assert.equal(bakeMark.isPopoverOpen, true);
  const rawPointerEvent = { type: 'pointerdown' };
  dom.document.listeners.filter(entry => entry.type === 'pointerdown').forEach(entry => entry.listener(rawPointerEvent));
  assert.equal(bakeMark.isPopoverOpen, false);

  dispatch(bakeMark.element, 'keydown', { key: 'x' });
  assert.equal(bakeMark.isPopoverOpen, false);
  dispatch(bakeMark.element, 'keydown', { key: 'Enter' });
  assert.equal(bakeMark.isPopoverOpen, true);
  dispatch(dom.document, 'keydown', { key: 'a' });
  assert.equal(bakeMark.isPopoverOpen, true);
  dispatch(dom.document, 'keydown', { key: 'Escape' });
  assert.equal(bakeMark.isPopoverOpen, false);
  dispatch(bakeMark.element, 'keydown', { key: ' ' });
  assert.equal(bakeMark.isPopoverOpen, true);
  bakeMark.togglePopover();
  assert.equal(bakeMark.isPopoverOpen, false);
  bakeMark.dispose();

  // Detached bakeMark (no parentNode -> falls back to documentReference.body) & pre-mounted popoverContainer + onProgress with percent only
  const customHost = dom.document.createElement('div');
  dom.document.body.append(customHost);
  const minimalMark = createBakeMark({
    documentReference: dom.document,
    createIcon: iconName => makeIcon(dom.document, iconName),
    onStartBake: async ({ onProgress }) => {
      onProgress({});
      onProgress({ percent: 40 });
      await new Promise(resolve => { resolveDeferred = resolve; });
      return { summary: 'Done' };
    },
  });
  minimalMark.openPopover();
  assert.equal(minimalMark.popover.element.parentNode, dom.document.body);
  const minimalBakePromise = minimalMark.popover.startBake('ao');
  minimalMark.popover.cancelBake();
  resolveDeferred();
  await minimalBakePromise;
  minimalMark.closePopover();
  // Pre-mount popover manually before openPopover so autoMountedPopover stays false
  customHost.append(minimalMark.popover.element);
  minimalMark.openPopover();
  minimalMark.closePopover();
  assert.equal(minimalMark.popover.element.parentNode, customHost);
  minimalMark.dispose();
});

// ============================================================================
// 5. Render Pass / AOV Selector (src/studio-shading-chooser.js, src/studio-viewport-shading.js)
// ============================================================================

test('STUDIO_RENDER_PASSES covers every engine render pass mode and collapsible AOV drawer never crowds the 4 primary buttons', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());

  const listedIds = STUDIO_RENDER_PASSES.map(pass => pass.id).filter(Boolean);
  for (const enginePass of Object.keys(RENDER_PASS_MODES)) {
    assert.ok(listedIds.includes(enginePass), `engine render pass "${enginePass}" is available in AOV drawer`);
  }

  const viewport = dom.document.createElement('div');
  viewport.box = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  dom.document.body.append(viewport);

  const pickedModes = [];
  const pickedPasses = [];
  const chooser = createShadingChooser({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    modes: SHADING_MODES,
    container: viewport,
    onPick: modeId => pickedModes.push(modeId),
    onPickPass: passId => pickedPasses.push(passId),
  });
  viewport.append(chooser.element);

  assert.equal(chooser.element.querySelectorAll('.crucible-studio-pie-item').length, 4);
  assert.equal(chooser.aovDrawer.open, false);

  chooser.open({ x: 300, y: 300 }, 'solid', 'normal');
  assert.equal(chooser.isOpen, true);
  assert.equal(chooser.aovDrawer.dataset.active, 'true');
  assert.equal(chooser.aovDrawer.querySelector('.crucible-studio-aov-badge').textContent, 'Normal');
  assert.equal(byDataset(chooser.aovDrawer, 'aovPass', 'normal').getAttribute('aria-checked'), 'true');

  // Pick depth pass via click and Enter/Space keyboard activation
  byDataset(chooser.aovDrawer, 'aovPass', 'depth').click();
  assert.equal(chooser.isOpen, false);
  assert.deepEqual(pickedPasses, ['depth']);

  // Pick Beauty (off) via keyboard
  chooser.open({ x: 300, y: 300 }, 'rendered', 'unknown-fallback');
  assert.equal(chooser.aovDrawer.dataset.active, 'false');
  dispatch(byDataset(chooser.aovDrawer, 'aovPass', 'beauty'), 'keydown', { key: 'Enter' });
  assert.deepEqual(pickedPasses, ['depth', null]);
  chooser.open({ x: 300, y: 300 }, 'rendered', null);
  dispatch(byDataset(chooser.aovDrawer, 'aovPass', 'albedo'), 'keydown', { key: 'a' });
  assert.equal(chooser.isOpen, true);
  dispatch(byDataset(chooser.aovDrawer, 'aovPass', 'albedo'), 'keydown', { key: ' ' });
  assert.deepEqual(pickedPasses, ['depth', null, 'albedo']);

  // Keyboard & outside click coverage (Escape, z, Tab, small container, missing composedPath, double close)
  assert.equal(chooser.handleKey({ key: '1', preventDefault() {} }), false);
  chooser.close(); // idempotent when closed
  chooser.open({ x: 50, y: 50 }, 'solid');
  assert.equal(chooser.handleKey({ key: 'x', preventDefault() {} }), false);
  assert.equal(chooser.handleKey({ key: 'Escape', preventDefault() {} }), true);
  assert.equal(chooser.isOpen, false);
  chooser.open({ x: 50, y: 50 }, 'solid');
  assert.equal(chooser.handleKey({ key: 'z', preventDefault() {} }), true);
  assert.equal(chooser.isOpen, false);
  chooser.open({ x: 50, y: 50 }, 'solid');
  assert.equal(chooser.handleKey({ key: '2', preventDefault() {} }), true);
  assert.deepEqual(pickedModes, ['solid']);
  chooser.open({ x: 50, y: 50 }, 'solid');
  assert.equal(chooser.handleKey({ key: 'Tab', preventDefault() {} }), true);
  assert.equal(chooser.isOpen, false);
  chooser.open({ x: 50, y: 50 }, 'solid');
  dispatch(chooser.element, 'pointerdown', {});
  assert.equal(chooser.isOpen, true);
  const bareEvent = { type: 'pointerdown' };
  dom.document.listeners.filter(entry => entry.type === 'pointerdown').forEach(entry => entry.listener(bareEvent));
  assert.equal(chooser.isOpen, false);

  // Small container without getBoundingClientRect & default onPickPass
  const tinyChooser = createShadingChooser({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    modes: SHADING_MODES,
    container: {},
    onPick: () => {},
  });
  tinyChooser.open({ x: 10, y: 10 }, 'solid');
  byDataset(tinyChooser.aovDrawer, 'aovPass', 'normal').click();
  assert.equal(tinyChooser.isOpen, false);
});

test('createViewportShadingControls manages per-workspace AOV passes and lazily installs render-passes', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());

  const viewport = dom.document.createElement('div');
  viewport.box = { left: 0, top: 0, width: 640, height: 480, right: 640, bottom: 480 };
  dom.document.body.append(viewport);

  let activeWorkspace = 'build';
  let frameRequests = 0;
  const announcements = [];
  const pickedPasses = [];
  let installCalls = 0;
  let shouldFailLoad = false;

  const controls = createViewportShadingControls({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    requestFrame: () => { frameRequests += 1; },
    announce: message => announcements.push(message),
    workspace: () => activeWorkspace,
    viewportElement: viewport,
    onPickPass: passId => pickedPasses.push(passId),
    loadRenderPasses: async () => {
      if (shouldFailLoad) throw new Error('chunk failed');
      return {
        installRenderPasses: renderer => {
          installCalls += 1;
          renderer.passSupport = { active: true };
        },
      };
    },
  });
  viewport.append(controls.element, controls.chooserElement);

  // Switcher keeps strictly the 4 primary mode buttons
  assert.equal(controls.element.querySelectorAll('button').length, 4);
  assert.equal(controls.currentPass(), null);
  assert.deepEqual(controls.framePassFor({}), {});

  // Select Normal pass in build
  controls.selectPass('normal');
  assert.equal(controls.currentPass(), 'normal');
  assert.deepEqual(pickedPasses, ['normal']);
  assert.equal(announcements.at(-1), 'Normal pass');

  // Lazy load kicks off on first framePassFor, then installs and returns { pass }
  const renderer = {};
  assert.deepEqual(controls.framePassFor(renderer), {}, 'returns empty while lazy chunk loads');
  await dom.settle();
  assert.deepEqual(controls.framePassFor(renderer), { pass: 'normal' });
  assert.equal(installCalls, 1);
  assert.deepEqual(controls.framePassFor(renderer), { pass: 'normal' }, 'second frame reuses passSupport');

  // Per-workspace isolation and locked export workspace
  activeWorkspace = 'look';
  assert.equal(controls.currentPass(), null);
  controls.setPass('albedo');
  controls.setPass('albedo'); // idempotent
  assert.equal(controls.currentPass(), 'albedo');
  activeWorkspace = 'export';
  assert.equal(controls.currentPass(), null);
  controls.selectPass('depth');
  controls.setPass('depth');
  assert.equal(controls.currentPass(), null);

  // Return to Beauty announces Beauty view
  activeWorkspace = 'build';
  controls.selectPass(null);
  assert.equal(announcements.at(-1), 'Beauty view');
  assert.throws(() => controls.selectPass('not-a-pass'), RangeError);

  // Open chooser passes active pass (both explicit pointer and default centre) and wireframe/mode helpers still work
  controls.setPass('ao');
  controls.openChooser();
  controls.openChooser({ x: 100, y: 100 });
  assert.equal(controls.chooserElement.querySelector('.crucible-studio-aov-badge').textContent, 'AO');
  // Toggle wireframe without previous mode (falls back to 'solid')
  controls.setMode('wireframe');
  controls.toggleWireframe();
  assert.equal(controls.currentMode(), 'solid');
  // Picking same mode twice hits before === modeId branch
  byDataset(controls.element, 'shading', 'solid').click();
  controls.setMode('material');
  controls.toggleWireframe();
  assert.equal(controls.currentMode(), 'wireframe');
  controls.toggleWireframe();
  assert.equal(controls.currentMode(), 'material');
  activeWorkspace = 'export';
  controls.setMode('solid');
  controls.toggleWireframe();
  controls.openChooser();
  assert.ok(frameRequests > 0);
  controls.dispose();

  // Default loadRenderPasses (real lazy import of src/render-passes.js) and install that leaves passSupport unset
  const defaultLoaderControls = createViewportShadingControls({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    requestFrame: () => {},
    announce: () => {},
    workspace: () => 'build',
    viewportElement: viewport,
  });
  defaultLoaderControls.setPass('albedo');
  const realTargetRenderer = {};
  assert.deepEqual(defaultLoaderControls.framePassFor(realTargetRenderer), {});
  await dom.settle();
  assert.deepEqual(defaultLoaderControls.framePassFor(realTargetRenderer), { pass: 'albedo' });
  defaultLoaderControls.dispose();

  const noopInstallControls = createViewportShadingControls({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    requestFrame: () => {},
    announce: () => {},
    workspace: () => 'build',
    viewportElement: viewport,
    loadRenderPasses: async () => ({ installRenderPasses: () => {} }),
  });
  noopInstallControls.setPass('normal');
  assert.deepEqual(noopInstallControls.framePassFor({}), {});
  await dom.settle();
  assert.deepEqual(noopInstallControls.framePassFor({}), {});
  noopInstallControls.dispose();

  // Failed render-pass loader & failing installRenderPasses stay non-fatal
  const failingLoaderControls = createViewportShadingControls({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    requestFrame: () => {},
    announce: () => {},
    workspace: () => 'build',
    viewportElement: viewport,
    loadRenderPasses: async () => { throw new Error('offline'); },
  });
  failingLoaderControls.setPass('normal');
  assert.deepEqual(failingLoaderControls.framePassFor({}), {});
  await dom.settle();
  assert.deepEqual(failingLoaderControls.framePassFor({}), {});
  failingLoaderControls.dispose();

  const failingInstallControls = createViewportShadingControls({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    requestFrame: () => {},
    announce: () => {},
    workspace: () => 'build',
    viewportElement: viewport,
    loadRenderPasses: async () => ({ installRenderPasses: () => { throw new Error('unsupported'); } }),
  });
  failingInstallControls.setPass('normal');
  assert.deepEqual(failingInstallControls.framePassFor({}), {});
  await dom.settle();
  assert.deepEqual(failingInstallControls.framePassFor({}), {});
  failingInstallControls.dispose();

  // Standalone createShadingSwitcher coverage
  const switcher = createShadingSwitcher({
    documentReference: dom.document,
    createElement: makeElement,
    createIconButton: makeIconButton,
    onPick: () => {},
  });
  switcher.sync('solid', 'build');
  switcher.sync('solid', 'build');
  assert.equal(switcher.buttons.length, 4);
});

test('studio-export exposes path tracer backend and EXR passes', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const exportPanel = createExportPanel({
    documentReference: dom.document,
    createElement: (doc, tag, props = {}, ...children) => {
      const element = doc.createElement(tag);
      if (props.className) element.className = props.className;
      if (props.type) element.type = props.type;
      if (props.name) element.name = props.name;
      if (props.value !== undefined) element.value = props.value;
      if (props.checked !== undefined) element.checked = props.checked;
      if (props.textContent !== undefined) element.textContent = props.textContent;
      if (props.dataset) Object.assign(element.dataset, props.dataset);
      if (props.attributes) Object.entries(props.attributes).forEach(([k, v]) => element.setAttribute(k, v));
      children.forEach(child => element.append(child));
      return element;
    },
    createIcon: () => dom.document.createElement('span'),
  });
  exportPanel.setPathTracerBackend('gpu');
  exportPanel.setImageFormat('exr');
  exportPanel.setExrPasses(['normal', 'depth', 'cryptomatte']);
  const exportOptions = exportPanel.getOptions();
  assert.equal(exportOptions.pathTracerBackend, 'gpu');
  assert.deepEqual(exportOptions.exrPasses, ['normal', 'depth', 'cryptomatte']);
});

test('studio-import converts .bvh motion clips into animated GLB placements', async testContext => {
  assert.ok(STUDIO_IMPORT_ACCEPT.includes('.bvh'));
  const bvhText = `HIERARCHY
ROOT Root
{
  OFFSET 0 0 0
  CHANNELS 3 Xposition Yposition Zposition
  JOINT Child
  {
    OFFSET 0 1 0
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0 0.5 0
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.04
0 0 0 0 0 0
0 0 0 15 0 0
`;
  const host = createHost();
  const catalog = createStudioCatalog(host.hooks);
  const controller = createStudioController({
    scene: createAgentScene(baseRecipe(), {}, { assets: catalog.pool, sequenceFrames: catalog.pool }),
    assets: catalog.pool,
  });
  testContext.after(() => {
    controller.dispose();
    catalog.dispose();
  });
  const message = await importFile(
    { name: 'walk.bvh', bytes: new TextEncoder().encode(bvhText) },
    { catalog, controller, prepareRecipe: nextRecipe => catalog.prepare(nextRecipe) },
  );
  assert.match(message, /^Placed BVH motion walk\.bvh/);
  assert.equal(controller.exportRecipe().nodes.some(node => node.id === 'walk' && Boolean(node.asset?.id)), true);
});
