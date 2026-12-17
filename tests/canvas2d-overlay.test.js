import test from 'node:test';
import assert from 'node:assert/strict';
import { auditOverlayLayout, evaluateOverlayLayers, paintOverlayFrame } from '../src/canvas2d-overlay.js';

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
