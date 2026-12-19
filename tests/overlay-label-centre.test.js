import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOverlayLayers, paintOverlayFrame } from '../src/canvas2d-overlay.js';

const WIDTH = 1280;
const HEIGHT = 720;
const CAMERA = { eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
const FAKE_CAP_RATIO = 0.7;

function fontPxOf(font) {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)[1]);
}

// A 2D context that records every fillText with the baseline and font in force. `reportsCapHeight: false` models a
// context without glyph bounds, so the painter has to use its fixed fallback ratio.
function recordingContext({ reportsCapHeight = true } = {}) {
  const texts = [];
  const context = {
    texts,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    measureText: text => (reportsCapHeight && text === 'H'
      ? { width: 10, actualBoundingBoxAscent: fontPxOf(context.font) * FAKE_CAP_RATIO }
      : { width: String(text).length * 8 }),
    fillText: (text, x, y) => texts.push({ text, x, y, baseline: context.textBaseline, fontPx: fontPxOf(context.font) }),
  };
  for (const name of ['save', 'restore', 'clearRect', 'beginPath', 'moveTo', 'lineTo', 'arcTo', 'arc', 'closePath', 'fill', 'stroke', 'fillRect', 'setLineDash', 'clip', 'drawImage']) {
    context[name] = () => {};
  }
  return context;
}

function capSpace(entry, box, capRatio) {
  assert.equal(entry.baseline, 'alphabetic', `${entry.text} must sit on an alphabetic baseline so the cap band is what gets centred`);
  return { top: entry.y - entry.fontPx * capRatio - box.y, bottom: box.y + box.height - entry.y };
}

function paintOne(layerShot, options = {}, contextOptions = {}) {
  const context = recordingContext(contextOptions);
  const layers = evaluateOverlayLayers(layerShot, 1, { width: WIDTH, height: HEIGHT, camera: CAMERA, ...options });
  paintOverlayFrame(context, layers, { width: WIDTH, height: HEIGHT });
  return { layers, texts: context.texts };
}

function assertCentred(layer, texts, capRatio = FAKE_CAP_RATIO) {
  const first = capSpace(texts[0], layer.box, capRatio);
  const last = capSpace(texts.at(-1), layer.box, capRatio);
  assert.ok(Math.abs(first.top - last.bottom) <= 1, `space above the first line (${first.top}) and below the last (${last.bottom}) differ by more than 1 px`);
  assert.ok(first.top > 0 && last.bottom > 0, 'the capitals stay inside the box');
}

const TIMELINE = { start: 0, duration: 5, opacity: 1 };

test('a legacy callout centres its one-line capitals in the box', () => {
  const { layers, texts } = paintOne({ overlays: [{ id: 'pin', type: 'callout', point3d: [0, 0, 0], text: 'Bar', start: 0, end: 5 }] });
  assert.equal(texts.length, 1);
  assertCentred(layers[0], texts);
});

test('a legacy caption centres every line and keeps the box size', () => {
  const caption = 'A long caption that wraps across more than one line when the frame is narrow enough to force a break here';
  const { layers, texts } = paintOne({ overlays: [] }, { width: 480, height: 270, activeCaptionText: caption });
  const [layer] = layers;
  assert.ok(texts.length > 1);
  assertCentred(layer, texts);
  assert.equal(layer.box.height, Math.round(18 * 0.75 + texts.length * layer.lineHeight));
});

test('a legacy title card centres the stack of title and subtitle lines', () => {
  const { layers, texts } = paintOne({ overlays: [{ id: 'title', type: 'title', text: 'Precision Assembly', subtitle: 'Client GPU render', start: 0, end: 5, anchor: 'top-left' }] });
  assert.equal(texts.length, 2);
  assertCentred(layers[0], texts);
});

test('an empty media slot centres its placeholder pair in the drop area below a browser bar', () => {
  const { layers, texts } = paintOne({ overlays: [{ id: 'slot', type: 'frame2d', bezel: 'browser', start: 0, end: 5 }] });
  const { box } = layers[0];
  const browserBarHeight = 28;
  const dropArea = { x: box.x + 6, y: box.y + browserBarHeight + 6, width: box.width - 12, height: box.height - browserBarHeight - 12 };
  assert.deepEqual(texts.map(entry => entry.text), ['Drop media clip', 'MP4, WebM, or PNG']);
  assertCentred({ box: dropArea }, texts);
  for (const entry of texts) assert.equal(entry.x, dropArea.x + dropArea.width / 2);
});

test('a timeline callout centres its capitals', () => {
  const { layers, texts } = paintOne({ overlays: [{ id: 'pin', type: 'callout', text: 'Bar', target: [0, 0, 0], ...TIMELINE }] });
  assert.equal(texts.length, 1);
  assertCentred(layers[0], texts);
});

test('timeline text with several lines and a subtitle has even space above the first line and below the last', () => {
  const text = 'Typography wraps across several lines because this sentence is much longer than the frame budget allows on one line';
  const { layers, texts } = paintOne({ overlays: [{ id: 'note', type: 'caption', text, subtitle: 'Sub', placement: 'center', style: { size: 0.06 }, ...TIMELINE }] });
  assert.ok(texts.length > 2);
  assertCentred(layers[0], texts);
});

test('a label with descenders shares the baseline of one without and stays inside the box', () => {
  const plain = paintOne({ overlays: [{ id: 'a', type: 'callout', point3d: [0, 0, 0], text: 'HHH', start: 0, end: 5 }] });
  const descending = paintOne({ overlays: [{ id: 'a', type: 'callout', point3d: [0, 0, 0], text: 'Gyp', start: 0, end: 5 }] });
  assert.equal(descending.texts[0].y, plain.texts[0].y);
  const [layer] = descending.layers;
  const descenderDepth = descending.texts[0].fontPx * 0.25;
  assert.ok(descending.texts[0].y + descenderDepth <= layer.box.y + layer.box.height);
});

test('without glyph bounds the painter centres the capitals with the fixed fallback ratio', () => {
  const { layers, texts } = paintOne({ overlays: [{ id: 'pin', type: 'callout', point3d: [0, 0, 0], text: 'Bar', start: 0, end: 5 }] }, {}, { reportsCapHeight: false });
  assertCentred(layers[0], texts, 0.72);
});

test('centring moves neither the box nor its size', () => {
  const { layers } = paintOne({ overlays: [{ id: 'pin', type: 'callout', text: 'Bar', target: [0, 0, 0], ...TIMELINE }] });
  const [layer] = layers;
  assert.equal(layer.box.height, layer.blocks[0].lineHeight * layer.blocks[0].lines.length + layer.paddingY * 2);
});
