import assert from 'node:assert/strict';
import test from 'node:test';
import { fitLens } from '../packages/reference-fit/index.mjs';

const landmarks = [
  { point: [-1, 0, -4], pixel: [100, 500] },
  { point: [1, 1, -4], pixel: [400, 350] },
  { point: [0, -0.5, -2], pixel: [250, 650] },
];
const frame = { width: 500, height: 800, eye: [0, 0, 0], target: [0, 0, -1], landmarks };

test('portrait, off-centre, unequal depths, positive Y shift', () => {
  const fit = fitLens(frame);
  assert.ok(Math.abs(fit.focalPixels - 600) < 1e-9);
  assert.ok(Math.abs(fit.fov - 67.380135) < 1e-5);
  assert.deepEqual(fit.shift, [0, 0.125]);
  assert.ok(fit.rmsPixels < 1e-9);
});

test('landscape with a rotated camera and a horizontal shift', () => {
  const fit = fitLens({ ...frame, target: [1, 0, 0], width: 1000, height: 1000,
    landmarks: landmarks.map(({ point: [x, y, z], pixel }) => ({ point: [-z, y, x], pixel })) });
  assert.ok(Math.abs(fit.shift[0] - 0.25) < 1e-9);
  assert.ok(fit.rmsPixels < 1e-9);
});

test('residuals report noisy marks in input order', () => {
  const fit = fitLens({ ...frame, landmarks: [...landmarks, { point: [0, -0.5, -2], pixel: [260, 650] }] });
  assert.ok(fit.errors[3] > fit.errors[2]);
  assert.ok(fit.rmsPixels > 0 && fit.rmsPixels < 5);
});

test('reject unusable dimensions, landmarks and fits', () => {
  const pair = second => fitLens({ ...frame, landmarks: [landmarks[0], second] });
  assert.throws(() => fitLens(), /width/);
  assert.throws(() => fitLens({ ...frame, landmarks: [] }), /landmarks/);
  assert.throws(() => fitLens({ ...frame, landmarks: new Array(4097) }), /landmarks/);
  assert.throws(() => pair(undefined), /point/);
  assert.throws(() => pair({ point: [0, 0, -1], pixel: [, 20] }), /pixel/);
  assert.throws(() => pair({ point: [0, 0, 1], pixel: [0, 0] }), /front/);
  assert.throws(() => pair(landmarks[0]), /distinct/);
  assert.throws(() => pair({ point: [1, 0, -4], pixel: [0, 500] }), /positive/);
  assert.throws(() => pair({ point: [1, 0, -4], pixel: [3000, 500] }), /shift/);
});
