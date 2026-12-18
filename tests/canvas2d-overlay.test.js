import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CALLOUT_COLOR, auditOverlayLayout, createContextTextMeasurer, evaluateOverlayLayers, fitMediaRects, paintOverlayFrame, paintOverlayShot } from '../src/canvas2d-overlay.js';

const CAMERA = { eye: [0, 1, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

test('evaluateOverlayLayers projects 3D callout pins and auditOverlayLayout detects collisions', () => {
  const shot = {
    overlays: [
      { id: 'main-title', type: 'title', text: 'Precision Assembly', subtitle: 'Client GPU render', start: 0, end: 3, anchor: 'top-left', style: 'glass' },
      { id: 'pin-core', type: 'callout', point3d: [0, 0, 0], text: 'Center motor', start: 0, end: 3 },
      { id: 'ui-card', type: 'frame2d', slotId: 'clip-1', x: 0.2, y: 0.2, widthRatio: 0.6, heightRatio: 0.6, start: 0, end: 3 },
    ],
  };
  const evaluated = evaluateOverlayLayers(shot, 0.5, {
    width: 1280,
    height: 720,
    camera: CAMERA,
    activeCaptionText: 'Synchronized subtitle caption line',
  });
  assert.equal(evaluated.length, 4);
  const title = evaluated.find(item => item.id === 'main-title');
  const pin = evaluated.find(item => item.id === 'pin-core');
  assert.ok(title.opacity > 0.9);
  assert.ok(Math.abs(pin.anchorScreen.x - 640) < 20);
  const cleanAudit = auditOverlayLayout(evaluated, { width: 1280, height: 720 });
  assert.equal(cleanAudit.ok, true, JSON.stringify(cleanAudit));

  const collidingShot = {
    overlays: [
      { id: 'first', type: 'title', text: 'First card', anchor: 'top-left', start: 0, end: 2 },
      { id: 'second', type: 'title', text: 'Overlapping card', anchor: 'top-left', start: 0, end: 2 },
    ],
  };
  const brokenAudit = auditOverlayLayout(evaluateOverlayLayers(collidingShot, 0.5, { width: 1280, height: 720 }), { width: 1280, height: 720 });
  assert.equal(brokenAudit.ok, false);
  assert.ok(brokenAudit.overlapCount >= 1);
});

test('paintOverlayFrame draws all layer types cleanly on a 2D context mock', () => {
  const ops = [];
  const noop = name => (...argumentsValue) => ops.push([name, argumentsValue.length]);
  const mockContext = {
    save: noop('save'),
    restore: noop('restore'),
    clearRect: noop('clearRect'),
    beginPath: noop('beginPath'),
    moveTo: noop('moveTo'),
    lineTo: noop('lineTo'),
    arcTo: noop('arcTo'),
    arc: noop('arc'),
    closePath: noop('closePath'),
    fill: noop('fill'),
    stroke: noop('stroke'),
    fillRect: noop('fillRect'),
    fillText: noop('fillText'),
    setLineDash: noop('setLineDash'),
    clip: noop('clip'),
    drawImage: noop('drawImage'),
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
  };
  const layers = evaluateOverlayLayers({
    overlays: [
      { id: 't1', type: 'title', text: 'Title line', subtitle: 'Sub', start: 0, end: 2 },
      { id: 'p1', type: 'callout', point3d: [0, 0, 0], text: 'Pin', start: 0, end: 2 },
      { id: 'f1', type: 'frame2d', slotId: 'slot-a', bezel: 'browser', start: 0, end: 2 },
    ],
  }, 0.5, { width: 1280, height: 720, camera: CAMERA, activeCaptionText: 'Subtitle caption' });

  paintOverlayFrame(mockContext, layers, { width: 1280, height: 720 });
  assert.ok(ops.some(([name]) => name === 'clearRect'));
  assert.ok(ops.some(([name]) => name === 'fillText'));
});

const DRAWING_METHODS = ['save', 'restore', 'clearRect', 'beginPath', 'moveTo', 'lineTo', 'arcTo', 'arc', 'closePath', 'fill', 'stroke', 'fillRect', 'fillText', 'setLineDash', 'clip', 'drawImage'];

function recordingContext(measureWidth = text => text.length * 10) {
  const calls = [];
  const strokeStyles = [];
  const context = {
    calls,
    strokeStyles,
    globalAlpha: 1,
    fillStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    measureText: text => ({ width: measureWidth(text) }),
    set strokeStyle(value) {
      strokeStyles.push(value);
    },
  };
  for (const name of DRAWING_METHODS) {
    context[name] = (...args) => calls.push({ name, args });
  }
  return context;
}

function paintFrame2d(media, fit) {
  const context = recordingContext();
  const overlay = { id: 'f1', type: 'frame2d', slotId: 'slot-a', x: 0, y: 0, widthRatio: 0.5, heightRatio: 0.5, start: 0, end: 2 };
  if (fit) overlay.fit = fit;
  const layers = evaluateOverlayLayers({ overlays: [overlay] }, 0.5, { width: 1000, height: 1000 });
  paintOverlayFrame(context, layers, { width: 1000, height: 1000, mediaLookup: () => media });
  return context.calls.find(call => call.name === 'drawImage').args;
}

test('frame2d media covers the card by default and crops the source instead of stretching', () => {
  const [, sourceX, sourceY, sourceWidth, sourceHeight, destX, destY, destWidth, destHeight] = paintFrame2d({ videoWidth: 2000, videoHeight: 500 });
  assert.equal(destWidth, 488);
  assert.equal(destHeight, 488);
  assert.equal(sourceHeight, 500);
  assert.equal(sourceWidth, 500);
  assert.equal(sourceX, 750);
  assert.equal(sourceY, 0);
  assert.equal(destX, 6);
  assert.equal(destY, 6);
});

test('frame2d fit contain letterboxes the whole media inside the card', () => {
  const [, sourceX, sourceY, sourceWidth, sourceHeight, , destY, destWidth, destHeight] = paintFrame2d({ videoWidth: 2000, videoHeight: 500 }, 'contain');
  assert.deepEqual([sourceX, sourceY, sourceWidth, sourceHeight], [0, 0, 2000, 500]);
  assert.equal(destWidth, 488);
  assert.equal(destHeight, 122);
  assert.equal(destY, 6 + (488 - 122) / 2);
});

test('frame2d rejects an unknown fit with the allowed values', () => {
  assert.throws(
    () => evaluateOverlayLayers({ overlays: [{ id: 'f', type: 'frame2d', fit: 'stretch' }] }, 0),
    /cover, contain/,
  );
});

test('callout box width follows measureText when the caller passes it', () => {
  const context = recordingContext(text => text.length * 20);
  const shot = { overlays: [{ id: 'pin', type: 'callout', point3d: [0, 0, 0], text: 'Motor', start: 0, end: 3 }] };
  const options = { width: 1280, height: 720, camera: CAMERA };
  const estimated = evaluateOverlayLayers(shot, 1, options)[0];
  const measured = evaluateOverlayLayers(shot, 1, { ...options, measureText: createContextTextMeasurer(context) })[0];
  assert.equal(estimated.box.width, 120);
  assert.equal(measured.box.width, Math.max(120, 5 * 20 + measured.paddingX * 2));
  assert.equal(measured.box.width, 124);
  assert.match(context.font, /^500 \d+px /);
});

test('title lines wrap by measured width', () => {
  const shot = { overlays: [{ id: 't', type: 'title', text: 'aa bb cc dd', start: 0, end: 3 }] };
  const wide = evaluateOverlayLayers(shot, 1, { width: 1280, height: 720, measureText: text => text.length * 200 })[0];
  const narrow = evaluateOverlayLayers(shot, 1, { width: 1280, height: 720, measureText: text => text.length })[0];
  assert.ok(wide.titleLines.length > 1);
  assert.equal(narrow.titleLines.length, 1);
});

test('an overwide word is cut at letters, never between a letter and its accents', () => {
  const layout = text => evaluateOverlayLayers({ overlays: [{ id: 't', type: 'title', text, start: 0, end: 3 }] }, 1, { width: 640, height: 360 })[0];
  const accented = layout('â'.repeat(20)).titleLines;
  assert.ok(accented.length > 1);
  for (const line of accented) assert.match(line, /^(â)+$/u);
  assert.equal(accented.join(''), 'â'.repeat(20));
  // A letter wider than the whole line stays in one piece with all its accents.
  const narrowShot = { overlays: [{ id: 'c', type: 'title', text: 'ấ', start: 0, end: 3 }] };
  const lines = evaluateOverlayLayers(narrowShot, 1, { width: 640, height: 360, measureText: () => 10000 })[0].titleLines;
  assert.deepEqual(lines, ['ấ']);
});

test('callout pin colour defaults to the house orange and can be set', () => {
  function strokeStylesFor(overlay) {
    const context = recordingContext();
    paintOverlayFrame(context, evaluateOverlayLayers({ overlays: [overlay] }, 1, {}), {});
    return context.strokeStyles;
  }
  const base = { id: 'p', type: 'callout', text: 'x' };
  assert.equal(evaluateOverlayLayers({ overlays: [base] }, 1, {})[0].color, DEFAULT_CALLOUT_COLOR);
  assert.ok(strokeStylesFor(base).includes('#fc9132'));
  const custom = strokeStylesFor({ ...base, color: '#3366ff' });
  assert.ok(custom.includes('#3366ff'));
  assert.ok(!custom.includes('#fc9132'));
  assert.throws(() => evaluateOverlayLayers({ overlays: [{ ...base, color: 5 }] }, 1, {}), /CSS color/);
});

test('fitMediaRects crops for cover, letterboxes for contain and returns null for unknown natural size', () => {
  const box = { x: 10, y: 20, width: 200, height: 100 };
  const cover = fitMediaRects({ videoWidth: 400, videoHeight: 400 }, box);
  assert.deepEqual(cover.destination, box);
  assert.deepEqual(cover.source, { x: 0, y: 100, width: 400, height: 200 });
  const contain = fitMediaRects({ naturalWidth: 400, naturalHeight: 400 }, box, 'contain');
  assert.deepEqual(contain.source, { x: 0, y: 0, width: 400, height: 400 });
  assert.deepEqual(contain.destination, { x: 60, y: 20, width: 100, height: 100 });
  assert.equal(fitMediaRects({ videoWidth: 0, videoHeight: 0 }, box), null);
  assert.equal(fitMediaRects({ width: 300 }, box, 'contain'), null);
});

test('frame2d falls back to the box when the media has no natural size yet', () => {
  const args = paintFrame2d({ videoWidth: 0, videoHeight: 0 });
  assert.equal(args.length, 5);
});

test('paintOverlayShot measures with the painting context by default and both paths wrap by pixel width', () => {
  const shot = { overlays: [{ id: 't', type: 'title', text: 'aa bb cc dd', start: 0, end: 3 }] };
  const wideContext = recordingContext(text => text.length * 200);
  const wideLayers = paintOverlayShot(wideContext, shot, 1, { width: 1280, height: 720 });
  assert.ok(wideLayers[0].titleLines.length > 1);
  const narrowLayers = paintOverlayShot(recordingContext(text => text.length), shot, 1, { width: 1280, height: 720 });
  assert.equal(narrowLayers[0].titleLines.length, 1);
  const withContext = evaluateOverlayLayers(shot, 1, { width: 1280, height: 720, context: recordingContext(text => text.length * 200) });
  assert.deepEqual(withContext[0].titleLines, wideLayers[0].titleLines);
  const estimated = evaluateOverlayLayers({ overlays: [{ ...shot.overlays[0], text: 'word '.repeat(40) }] }, 1, { width: 1280, height: 720 });
  assert.ok(estimated[0].titleLines.length > 1);
  assert.ok(estimated[0].titleLines.every(line => line.length * estimated[0].titleFontPx * 0.52 <= 1280 * 0.7));
});
