import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, vec4 } from 'gl-matrix';
import { applyProjection } from '../src/camera.js';
import { FRAME_GUIDE_MARGIN, frameFitFor, frameGuideRect, placeFrameGuide } from '../src/studio-frame-guide.js';

const OUTPUT = { width: 1920, height: 1080 };
const VIEWPORT = { width: 1148, height: 832 };
const WORLD_POINT = [0.9, -0.4, -6];

function normalizedDeviceCoordinates(frame, aspect, point) {
  const projection = applyProjection(mat4.create(), frame, aspect);
  const clip = vec4.transformMat4(vec4.create(), [...point, 1], projection);
  return [clip[0] / clip[3], clip[1] / clip[3]];
}

test('the frame is the largest rectangle of the output shape inside the margin, centred', () => {
  const rect = frameGuideRect(VIEWPORT.width, VIEWPORT.height, OUTPUT);
  assert.equal(rect.width, VIEWPORT.width - 2 * FRAME_GUIDE_MARGIN);
  assert.ok(Math.abs(rect.width / rect.height - 16 / 9) < 1e-9);
  assert.equal(rect.left, FRAME_GUIDE_MARGIN);
  assert.ok(Math.abs(rect.top - (VIEWPORT.height - rect.height) / 2) < 1e-9);
  const tall = frameGuideRect(1200, 600, { width: 1080, height: 1920 });
  assert.equal(tall.height, 600 - 2 * FRAME_GUIDE_MARGIN);
  assert.ok(Math.abs(tall.left - (1200 - tall.width) / 2) < 1e-9);
});

for (const [name, lens] of [
  ['a field of view', { fov: 40 }],
  ['a focal length', { focalLength: 35, sensorWidth: 36 }],
  ['an orthographic height', { projection: 'orthographic', orthoScale: 5 }],
  ['a lens shift', { fov: 50, shift: [0.2, -0.1] }],
]) {
  test(`with ${name}, a point inside the frame sits where the saved picture has it`, () => {
    const frame = { ...lens, near: 0.1, far: 100 };
    const fit = frameFitFor(VIEWPORT.width, VIEWPORT.height, OUTPUT);
    const inViewport = normalizedDeviceCoordinates({ ...frame, frameFit: fit }, VIEWPORT.width / VIEWPORT.height, WORLD_POINT);
    const inPicture = normalizedDeviceCoordinates(frame, OUTPUT.width / OUTPUT.height, WORLD_POINT);
    assert.ok(Math.abs(inViewport[0] / fit.scaleX - inPicture[0]) < 1e-6, `x ${inViewport[0] / fit.scaleX} vs ${inPicture[0]}`);
    assert.ok(Math.abs(inViewport[1] / fit.scaleY - inPicture[1]) < 1e-6, `y ${inViewport[1] / fit.scaleY} vs ${inPicture[1]}`);
  });
}

test('a frameFit that would enlarge the picture is refused with what to pass', () => {
  assert.throws(() => applyProjection(mat4.create(), { fov: 40, frameFit: { aspect: 1.5, scaleX: 1.2, scaleY: 0.5 } }, 1), /scales in \(0, 1\]/);
  assert.throws(() => applyProjection(mat4.create(), { fov: 40, frameFit: { aspect: 0, scaleX: 1, scaleY: 1 } }, 1), /positive aspect/);
});

test('the guide element covers the rectangle and hides when the guide is off', () => {
  const element = { hidden: false, style: {} };
  placeFrameGuide(element, { left: 24, top: 90.5, width: 1100, height: 618.75 });
  assert.deepEqual(element.style, { left: '24px', top: '90.5px', width: '1100px', height: '618.75px' });
  placeFrameGuide(element, null);
  assert.equal(element.hidden, true);
});
