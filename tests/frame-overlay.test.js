import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFrameOverlay,
  frameOverlayImageIds,
  frameOverlayFontKeys,
  describeFrameOverlay,
  frameOverlayFont,
  paintFrameOverlay,
  FRAME_OVERLAY_LIMITS,
  FRAME_OVERLAY_FONTS,
} from '../src/frame-overlay.js';
import { FRAME_OVERLAY_FONT_FILES } from '../src/overlay-fonts.js';
import { normalizeAgentLook } from '../src/agent-look.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { existsSync, readFileSync } from 'node:fs';

// Type and a catalog image over the finished frame, so a title still comes out of Crucible whole (#4379).

const MARK = 'ad44434351f348ede08ef85722ae5ca7fa076e2b79057b7b169946c4acc0355e';

test('a line takes its defaults and keeps what it names', () => {
  const overlay = normalizeFrameOverlay({ text: [{ text: 'CRUCIBLE', tracking: 0.4, font: 'jetbrains-mono', color: [1, 0.5, 0] }] });
  assert.deepEqual(overlay.text[0], {
    text: 'CRUCIBLE', font: 'jetbrains-mono', weight: 'regular', size: FRAME_OVERLAY_LIMITS.defaultSize, tracking: 0.4,
    position: [0.5, 0.5], align: 'center', color: '#ff8000', opacity: 1,
  });
  assert.equal(overlay.image, undefined);
});

test('a mask and an overlay image take only their own fields', () => {
  const mask = normalizeFrameOverlay({ image: { image: MARK.toUpperCase(), color: '#EEE', invert: true } }).image;
  assert.deepEqual(mask, { image: MARK, mode: 'mask', position: [0.5, 0.5], size: 0.5, opacity: 1, color: '#eeeeee', invert: true });
  const over = normalizeFrameOverlay({ image: { image: MARK, mode: 'overlay', blend: 'screen', opacity: 0.4 } }).image;
  assert.deepEqual(over, { image: MARK, mode: 'overlay', position: [0.5, 0.5], size: 0.5, opacity: 0.4, blend: 'screen' });
  assert.throws(() => normalizeFrameOverlay({ image: { image: MARK, blend: 'screen' } }), /blend.*mode "overlay"/);
  assert.throws(() => normalizeFrameOverlay({ image: { image: MARK, mode: 'overlay', invert: true } }), /invert is for mode "mask"/);
  assert.throws(() => normalizeFrameOverlay({ image: { image: MARK, mode: 'overlay', color: '#fff' } }), /own colours/);
});

test('remote URLs, unknown fonts and oversize input fail with what to pass instead', () => {
  assert.throws(() => normalizeFrameOverlay({ image: { image: 'https://example.com/logo.png' } }), /catalog image asset ID.*No URLs/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x', font: 'comic-sans' }] }), /one of inter, plus-jakarta-sans, jetbrains-mono/);
  assert.throws(() => normalizeFrameOverlay({ text: Array.from({ length: 7 }, () => ({ text: 'x' })) }), /at most 6 lines/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x'.repeat(121) }] }), /1 to 120 characters/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'two\nlines' }] }), /its own entry/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x', size: 0.9 }] }), /size.*0\.01 to 0\.4/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x', tracking: 3 }] }), /tracking/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x', position: [2, 0] }] }), /position\[0\]/);
  assert.throws(() => normalizeFrameOverlay({ text: [{ text: 'x', shadow: true }] }), /no such field/);
  assert.throws(() => normalizeFrameOverlay({ video: MARK }), /no such field; use one of text, image/);
  assert.throws(() => normalizeFrameOverlay('title'), /or null to remove it/);
});

test('null and an empty overlay leave the key out, and the look keeps a set one', () => {
  assert.equal(normalizeFrameOverlay(null), null);
  assert.equal(normalizeFrameOverlay({ text: [] }), null);
  assert.equal(normalizeAgentLook({ environment: { frameOverlay: null } }).environment.frameOverlay, undefined);
  const look = normalizeAgentLook({ environment: { frameOverlay: { text: [{ text: 'A' }] } } });
  assert.equal(look.environment.frameOverlay.text[0].text, 'A');
  assert.deepEqual(normalizeFrameOverlay(look.environment.frameOverlay), look.environment.frameOverlay);
});

test('the host finds the image IDs and font families a recipe or edit list needs', () => {
  const recipe = { environment: { frameOverlay: { image: { image: MARK.toUpperCase() }, text: [{ text: 'a' }, { text: 'b', font: 'jetbrains-mono' }] } } };
  assert.deepEqual(frameOverlayImageIds(recipe), [MARK]);
  assert.deepEqual(frameOverlayFontKeys(recipe), ['inter', 'jetbrains-mono']);
  const operations = [{ type: 'set-environment', environment: { frameOverlay: { text: [{ text: 'c', font: 'plus-jakarta-sans' }] } } }];
  assert.deepEqual(frameOverlayFontKeys(operations), ['plus-jakarta-sans']);
  assert.deepEqual(frameOverlayImageIds({ environment: {} }), []);
});

test('every font key ships its files, and the package lists them', () => {
  const files = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).files;
  for (const key of Object.keys(FRAME_OVERLAY_FONTS)) {
    assert.equal(FRAME_OVERLAY_FONT_FILES[key].family, FRAME_OVERLAY_FONTS[key].family);
    for (const { file } of FRAME_OVERLAY_FONT_FILES[key].files) {
      assert.ok(existsSync(new URL(`../public/fonts/${file}`, import.meta.url)), file);
      assert.ok(files.includes(`public/fonts/${file}`), `package.json files lists ${file}`);
    }
  }
});

test('scene_inspect lists it, the GLB export names it as left out, and capabilities describe it', () => {
  const overlay = normalizeFrameOverlay({ image: { image: MARK }, text: [{ text: 'T', size: 0.1 }] });
  assert.deepEqual(describeFrameOverlay(overlay), { text: [{ text: 'T', font: 'inter', size: 0.1 }], image: { image: MARK, mode: 'mask' } });
  assert.equal(describeFrameOverlay(null), undefined);
  assert.ok(omittedFromGlb({ environment: { frameOverlay: overlay } }).includes('frame overlay'));
  assert.match(AGENT_SCENE_CAPABILITIES.frameOverlay, /no URLs/);
});

function recordingContext(calls) {
  const state = {};
  return new Proxy(state, {
    get(target, name) {
      if (name in target) return target[name];
      return (...args) => calls.push([name, ...args.map(value => (value && typeof value === 'object' && !Array.isArray(value) ? 'canvas' : value))]);
    },
    set(target, name, value) {
      target[name] = value;
      calls.push([`set ${String(name)}`, value]);
      return true;
    },
  });
}

test('the painter draws the image, then each line with its font, tracking and alignment', () => {
  const calls = [];
  const scratchCalls = [];
  const scratch = { width: 0, height: 0, getContext: () => recordingContext(scratchCalls) };
  const picture = { width: 200, height: 100 };
  const overlay = normalizeFrameOverlay({
    image: { image: MARK, size: 0.5, color: '#efe9df' },
    text: [{ text: 'TITLE', size: 0.1, tracking: 0.5, align: 'center', position: [0.5, 0.8] }, { text: 'left', font: 'jetbrains-mono', weight: 'bold', align: 'left', position: [0.1, 0.9] }],
  });
  paintFrameOverlay(recordingContext(calls), overlay, { width: 1000, height: 500, picture, scratch });
  assert.deepEqual(calls[0], ['clearRect', 0, 0, 1000, 500]);
  // The mask: a sheet of the colour with the picture cut out, 250 px high and 500 wide, centred.
  assert.ok(scratchCalls.some(call => call[0] === 'set fillStyle' && call[1] === '#efe9df'));
  assert.ok(scratchCalls.some(call => call[0] === 'set globalCompositeOperation' && call[1] === 'destination-out'));
  assert.ok(scratchCalls.some(call => call[0] === 'drawImage' && call[2] === 250 && call[3] === 125 && call[4] === 500 && call[5] === 250));
  const texts = calls.filter(call => call[0] === 'fillText');
  // Centred, the line moves right by half its tracking (0.5 em of 50 px), as canvas spacing also follows the last letter.
  assert.deepEqual(texts[0], ['fillText', 'TITLE', 512.5, 400]);
  assert.deepEqual(texts[1], ['fillText', 'left', 100, 450]);
  assert.ok(calls.some(call => call[0] === 'set font' && call[1] === '400 50px "Inter"'));
  assert.ok(calls.some(call => call[0] === 'set font' && call[1] === '500 30px "JetBrains Mono"'));
  assert.ok(calls.some(call => call[0] === 'set letterSpacing' && call[1] === '25px'));
});

test('an overlay image blends over the frame, and a missing picture says what to do', () => {
  const calls = [];
  const overlay = normalizeFrameOverlay({ image: { image: MARK, mode: 'overlay', blend: 'multiply', opacity: 0.5 } });
  paintFrameOverlay(recordingContext(calls), overlay, { width: 100, height: 100, picture: { width: 10, height: 10 } });
  assert.ok(calls.some(call => call[0] === 'set globalCompositeOperation' && call[1] === 'multiply'));
  assert.ok(calls.some(call => call[0] === 'set globalAlpha' && call[1] === 0.5));
  assert.throws(() => paintFrameOverlay(recordingContext([]), overlay, { width: 100, height: 100 }), /not loaded.*scene_asset_catalog/);
  assert.equal(frameOverlayFont({ font: 'plus-jakarta-sans', weight: 'regular', size: 0.05 }, 720), '500 36px "Plus Jakarta Sans"');
});
