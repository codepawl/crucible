import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cameraFromPose, consensusPose, prepareInput, solveCameras, solveCamerasFromPhotos,
} from '../packages/reference-fit/index.mjs';
import { bundleAdjust } from '../packages/reference-fit/src/camera-solve/bundle-adjust.mjs';
import { fivePointEssentials } from '../packages/reference-fit/src/camera-solve/five-point.mjs';
import { apply3, multiply3, rotationFromVector, seededRandom, transpose3 } from '../packages/reference-fit/src/camera-solve/linalg.mjs';
import { essentialRansac, pnpRansac, recoverPose } from '../packages/reference-fit/src/camera-solve/two-view.mjs';
import { cameraBasis, projectPoint } from '../packages/reference-fit/src/cameras.mjs';
import { arcCameras, pinholeIntrinsics, relativePoseErrors, renderTexturedScene } from './helpers/reference-fit-photo-scene.mjs';

const SCENE_WIDTH = 480;
const SCENE_HEIGHT = 360;
const END_TO_END_FEATURES = 1500;
const MAXIMUM_ROTATION_ERROR_DEGREES = 1;
const MAXIMUM_DIRECTION_ERROR_DEGREES = 2;

const TRUE_CAMERAS = arcCameras({ stepDegrees: 22 });
const SCENE = renderTexturedScene({ cameras: TRUE_CAMERAS, width: SCENE_WIDTH, height: SCENE_HEIGHT, focalLength: SCENE_WIDTH });

function angleDegrees(rotation) {
  return (Math.acos(Math.min(1, Math.max(-1, (rotation[0] + rotation[4] + rotation[8] - 1) / 2))) * 180) / Math.PI;
}

function twoViewCorrespondences(count, random) {
  const rotation = rotationFromVector([0.1, -0.3, 0.05]);
  const translation = [0.6, 0.1, -0.2];
  const points = [...Array(count)].map(() => [random() * 2 - 1, random() * 2 - 1, 4 + random() * 2]);
  const rows = [];
  for (const point of points) {
    const moved = apply3(rotation, point).map((value, axis) => value + translation[axis]);
    rows.push([point[0] / point[2], point[1] / point[2], moved[0] / moved[2], moved[1] / moved[2]]);
  }
  return { rotation, translation, points, rows };
}

test('three synthetic photos give back the cameras that rendered them', async () => {
  const started = performance.now();
  const result = await solveCamerasFromPhotos(SCENE.photos, SCENE.masks, SCENE.intrinsics, { maximumFeatures: END_TO_END_FEATURES });
  const { rotationErrors, directionErrors } = relativePoseErrors(result.pose, TRUE_CAMERAS);
  console.log(`# camera solve ${(performance.now() - started).toFixed(0)} ms, rotation errors ${rotationErrors.map(value => value.toFixed(3)).join(' ')} deg, baseline direction errors ${directionErrors.map(value => value.toFixed(3)).join(' ')} deg, ${result.pose.used} of ${result.runs.length} seeds used`);
  assert.equal(result.runs.length, 6);
  assert.deepEqual([...result.pose.order].sort(), [0, 1, 2]);
  assert.ok(Math.max(...rotationErrors) < MAXIMUM_ROTATION_ERROR_DEGREES, `rotation errors ${rotationErrors}`);
  assert.ok(Math.max(...directionErrors) < MAXIMUM_DIRECTION_ERROR_DEGREES, `direction errors ${directionErrors}`);
  assert.ok(result.featureCounts.every(count => count > 500));
});

test('the same photos and seed give the same solve, and the seeds can run apart from solveCamerasFromPhotos', async () => {
  const small = renderTexturedScene({ cameras: TRUE_CAMERAS, width: 320, height: 240, focalLength: 320 });
  const input = await prepareInput(small.photos, small.masks, small.intrinsics, { maximumFeatures: 800 });
  const first = solveCameras(input, { seed: 3 });
  const second = solveCameras(input, { seed: 3 });
  assert.deepEqual(first.rotations, second.rotations);
  assert.deepEqual(first.translations, second.translations);
  const runs = [0, 1, 2].map(seed => ({ seed, ...solveCameras(input, { seed }) }));
  const pose = consensusPose(runs);
  const viaHighLevel = await solveCamerasFromPhotos(small.photos, small.masks, small.intrinsics, { seeds: 3, maximumFeatures: 800 });
  assert.deepEqual(viaHighLevel.pose, pose);
  const { rotationErrors } = relativePoseErrors(pose, TRUE_CAMERAS);
  assert.ok(Math.max(...rotationErrors) < MAXIMUM_ROTATION_ERROR_DEGREES, `rotation errors ${rotationErrors}`);
});

test('five-point returns the true essential matrix among its solutions for five exact correspondences', () => {
  const { rotation, translation, rows } = twoViewCorrespondences(5, seededRandom(7));
  const skew = [0, -translation[2], translation[1], translation[2], 0, -translation[0], -translation[1], translation[0], 0];
  const truth = multiply3(skew, rotation);
  const length = Math.hypot(...truth);
  const closest = Math.min(...fivePointEssentials(rows).map(essential => Math.min(
    Math.hypot(...essential.map((value, index) => value - truth[index] / length)),
    Math.hypot(...essential.map((value, index) => value + truth[index] / length)),
  )));
  assert.ok(closest < 1e-6, `closest solution is ${closest} from the true matrix`);
});

test('essential RANSAC and recoverPose find the relative pose through noise and 30 percent outliers', () => {
  const random = seededRandom(7);
  const { rotation, translation, rows } = twoViewCorrespondences(200, random);
  const noisy = Float64Array.from(rows.flat());
  for (let index = 0; index < noisy.length; index++) noisy[index] += (random() - 0.5) * 0.001;
  for (let index = 0; index < 60; index++) {
    noisy[index * 4 + 2] = random() - 0.5;
    noisy[index * 4 + 3] = random() - 0.5;
  }
  const fit = essentialRansac(noisy, 1.5 / 1000, seededRandom(1));
  assert.ok(fit.inliers.slice(60).filter(Boolean).length > 130, 'most true matches are inliers');
  assert.ok(fit.inliers.slice(0, 60).filter(Boolean).length < 10, 'almost no outlier is an inlier');
  const kept = [];
  fit.inliers.forEach((inside, index) => {
    if (inside) kept.push(...noisy.subarray(index * 4, index * 4 + 4));
  });
  const pose = recoverPose(fit.essential, Float64Array.from(kept));
  assert.ok(angleDegrees(multiply3(pose.rotation, transpose3(rotation))) < 0.5);
  const unitTranslation = translation.map(value => value / Math.hypot(...translation));
  const direction = pose.translation.reduce((sum, value, axis) => sum + value * unitTranslation[axis], 0);
  assert.ok((Math.acos(Math.min(1, direction)) * 180) / Math.PI < 1);
});

test('PnP RANSAC places a camera from points with 20 percent wrong pixels', () => {
  const random = seededRandom(5);
  const { rotation, translation, points } = twoViewCorrespondences(160, random);
  const intrinsics = [1000, 0, 800, 0, 1000, 600, 0, 0, 1];
  const pixels = points.map(point => {
    const moved = apply3(rotation, point).map((value, axis) => value + translation[axis]);
    return [(1000 * moved[0]) / moved[2] + 800 + (random() - 0.5), (1000 * moved[1]) / moved[2] + 600 + (random() - 0.5)];
  });
  for (let index = 0; index < 32; index++) pixels[index] = [random() * 1600, random() * 1200];
  const solved = pnpRansac(intrinsics, points, pixels, seededRandom(2));
  assert.ok(angleDegrees(multiply3(solved.rotation, transpose3(rotation))) < 0.2);
  solved.translation.forEach((value, axis) => assert.ok(Math.abs(value - translation[axis]) < 0.02));
});

test('bundle adjustment lowers the cost of noisy tracks and keeps the fixed camera and baseline length', () => {
  const random = seededRandom(9);
  const intrinsics = [1000, 0, 500, 0, 1000, 400, 0, 0, 1];
  const rotations = [rotationFromVector([0, 0, 0]), rotationFromVector([0.02, -0.4, 0.01]), rotationFromVector([-0.03, 0.45, 0.02])];
  const translations = [[0, 0, 0], [0.9, 0.02, 0.1], [-1, 0.03, 0.15]];
  const points = [...Array(150)].map(() => [random() * 1.6 - 0.8, random() * 1.2 - 0.6, 4 + random() * 1.5]);
  const keypoints = [[], [], []];
  const tracks = points.map((point, index) => {
    for (let view = 0; view < 3; view++) {
      const camera = apply3(rotations[view], point).map((value, axis) => value + translations[view][axis]);
      keypoints[view].push([(1000 * camera[0]) / camera[2] + 500 + (random() - 0.5), (1000 * camera[1]) / camera[2] + 400 + (random() - 0.5)]);
    }
    return new Map([[0, index], [1, index], [2, index]]);
  });
  const offPose = [rotations[0], multiply3(rotationFromVector([0.01, 0.01, -0.01]), rotations[1]), multiply3(rotationFromVector([-0.012, 0.008, 0.01]), rotations[2])];
  const offTranslations = [translations[0], translations[1].map(value => value * 1.0), translations[2].map(value => value * 1.03)];
  const offPoints = points.map(point => point.map(value => value + (random() - 0.5) * 0.05));
  const adjusted = bundleAdjust({ intrinsics: [intrinsics, intrinsics, intrinsics], keypoints, tracks, rotations: offPose, translations: offTranslations, points: offPoints });
  assert.ok(adjusted.cost < adjusted.startCost * 0.1, `cost ${adjusted.startCost} -> ${adjusted.cost}`);
  assert.deepEqual(Array.from(adjusted.rotations[0]), Array.from(offPose[0]));
  assert.ok(Math.abs(Math.hypot(...adjusted.translations[1]) - Math.hypot(...offTranslations[1])) < 1e-9);
  assert.ok(angleDegrees(multiply3(adjusted.rotations[2], transpose3(rotations[2]))) < 0.1);
});

// A run of the solve as photographed from `trueCameras`, listed in `order` with the first listed camera as the origin,
// the scene scaled by `scale` and each rotation turned by a small deterministic error.
function makeRun(trueCameras, order, { scale = 1, errorDegrees = 0, threeViewMedian = 0.5, inFrontShare = 1, random }) {
  const root = trueCameras[order[0]];
  const rotations = [];
  const translations = [];
  for (const photo of order) {
    const camera = trueCameras[photo];
    const relative = multiply3(camera.rotation, transpose3(root.rotation));
    const centre = apply3(root.rotation, [0, 1, 2].map(axis => (
      -apply3(transpose3(camera.rotation), camera.translation)[axis] + apply3(transpose3(root.rotation), root.translation)[axis]
    )));
    const axis = [random() - 0.5, random() - 0.5, random() - 0.5];
    const error = rotationFromVector(axis.map(value => (value / Math.hypot(...axis)) * (errorDegrees * Math.PI) / 180));
    const noisy = photo === order[0] ? relative : multiply3(error, relative);
    rotations.push(Array.from(noisy));
    translations.push(apply3(noisy, centre.map(value => value * scale)).map(value => -value));
  }
  return { order, rotations, translations, threeViewMedian, inFrontShare };
}

test('consensus combines runs of different solve orders and drops a run with a bad three-view median or points behind a camera', () => {
  const random = seededRandom(4);
  const orders = [[0, 1, 2], [1, 0, 2], [0, 1, 2], [0, 1, 2], [1, 2, 0]];
  const good = orders.map((order, index) => makeRun(TRUE_CAMERAS, order, { scale: 0.5 + index, errorDegrees: 0.2, random }));
  const wrongMedian = makeRun(TRUE_CAMERAS, [0, 1, 2], { errorDegrees: 15, threeViewMedian: 4, random });
  const behind = makeRun(TRUE_CAMERAS, [0, 1, 2], { errorDegrees: 15, inFrontShare: 0.6, random });
  const pose = consensusPose([...good, wrongMedian, behind]);
  assert.equal(pose.used, 5);
  assert.deepEqual(pose.order, [0, 1, 2]);
  const { rotationErrors, directionErrors } = relativePoseErrors(pose, TRUE_CAMERAS);
  assert.ok(Math.max(...rotationErrors) < 0.5, `rotation errors ${rotationErrors}`);
  assert.ok(Math.max(...directionErrors) < 1, `direction errors ${directionErrors}`);
  assert.ok(Math.abs(Math.hypot(...apply3(transpose3(pose.rotations[1]), pose.translations[1])) - 1) < 1e-9, 'the second camera is one unit from the first');
  assert.equal(consensusPose(good.slice(0, 1), { minimumInFront: 1.1 }).used, 1, 'all runs are kept when none passes');
});

test('cameraFromPose gives the fit a camera and a square crop that see each point where the solved camera does', () => {
  const pose = { order: [2, 0, 1], rotations: [2, 0, 1].map(photo => TRUE_CAMERAS[photo].rotation), translations: [2, 0, 1].map(photo => TRUE_CAMERAS[photo].translation) };
  const intrinsics = pinholeIntrinsics(SCENE_WIDTH, SCENE_HEIGHT, SCENE_WIDTH);
  const { camera, crop } = cameraFromPose(pose, 1, intrinsics, { width: SCENE_WIDTH, height: SCENE_HEIGHT });
  camera.eye.forEach((value, axis) => assert.ok(Math.abs(value - TRUE_CAMERAS[1].eye[axis]) < 1e-9));
  assert.deepEqual(crop, { left: 62, top: 2, size: 358 });
  const basis = cameraBasis(camera);
  const { rotation, translation } = TRUE_CAMERAS[1];
  for (const point of [[0.1, 0.2, 0.1], [0.4, 0, -0.2], [-0.3, 0.5, 0.3]]) {
    const inCamera = [0, 1, 2].map(row => rotation[row * 3] * point[0] + rotation[row * 3 + 1] * point[1] + rotation[row * 3 + 2] * point[2] + translation[row]);
    const column = (intrinsics[0] * inCamera[0]) / inCamera[2] + intrinsics[2] + 0.5 - crop.left;
    const row = (intrinsics[4] * inCamera[1]) / inCamera[2] + intrinsics[5] + 0.5 - crop.top;
    const projected = projectPoint(basis, point, crop.size);
    // The crop sits on whole pixels, so its centre can be half a pixel off the principal point.
    assert.ok(Math.abs(projected.column - column) <= 0.5 + 1e-9 && Math.abs(projected.row - row) <= 0.5 + 1e-9, `${JSON.stringify(projected)} against ${column}, ${row}`);
  }
  const scaled = cameraFromPose(pose, 1, intrinsics, { width: SCENE_WIDTH, height: SCENE_HEIGHT }, { scale: 2 });
  scaled.camera.eye.forEach((value, axis) => assert.ok(Math.abs(value - 2 * TRUE_CAMERAS[1].eye[axis]) < 1e-9));
  assert.throws(() => cameraFromPose(pose, 5, intrinsics, { width: SCENE_WIDTH, height: SCENE_HEIGHT }), /photo 5 is not in the pose; pass one of \[2,0,1\]/);
  assert.throws(() => cameraFromPose(pose, 1, [480, 0, 240, 0, 400, 180, 0, 0, 1], { width: SCENE_WIDTH, height: SCENE_HEIGHT }), /square pixels/);
  assert.throws(() => cameraFromPose(pose, 1, intrinsics, { width: 0, height: 10 }), /whole pixels/);
  assert.throws(() => cameraFromPose({ order: [0] }, 0, intrinsics, { width: SCENE_WIDTH, height: SCENE_HEIGHT }), /pose must be/);
});

test('the public functions say what to pass when the input is wrong', async () => {
  const { photos, masks, intrinsics } = SCENE;
  const rejects = (args, pattern, options) => assert.rejects(() => solveCamerasFromPhotos(...args, options), pattern);
  await rejects([photos.slice(0, 2), masks, intrinsics], /exactly 3 grayscale images/);
  await rejects([photos, masks.slice(0, 1), intrinsics], /exactly 3 object masks/);
  await rejects([[photos[0], photos[1], { width: 100, height: 100, data: new Uint8Array(10000) }], masks, intrinsics], /same size.*photos\[2\]/);
  await rejects([photos, [masks[0], masks[1], { width: 100, height: 100, data: new Uint8Array(10000).fill(1) }], intrinsics], /masks\[2\] is 100 x 100 but photos\[2\]/);
  await rejects([photos, [masks[0], masks[1], { ...masks[2], data: new Uint8Array(masks[2].data.length) }], intrinsics], /masks\[2\] has no pixel above 0/);
  await rejects([[{ ...photos[0], data: new Float32Array(photos[0].data.length) }, photos[1], photos[2]], masks, intrinsics], /photos\[0\]\.data must be a Uint8Array/);
  await rejects([photos, masks, [1, 0, 2]], /intrinsics must be 9 finite numbers/);
  await rejects([photos, masks, [0, 0, 240, 0, 0, 180, 0, 0, 1]], /focal lengths above 0/);
  await rejects([photos, masks, intrinsics], /seeds must be a whole number from 1 to 64/, { seeds: 0 });
  await rejects([photos, masks, intrinsics], /nearest must be a function/, { nearest: 'gpu' });
});
