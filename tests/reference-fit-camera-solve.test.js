import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cameraFromPose, consensusPose, createGpuMatcher, createReferenceFitGpu, prepareInput, solveCameras, solveCamerasFromPhotos,
} from '../packages/reference-fit/index.mjs';
import { bundleAdjust } from '../packages/reference-fit/src/camera-solve/bundle-adjust.mjs';
import { DESCRIPTOR_LENGTH, detectDog, resolveDetectorOptions } from '../packages/reference-fit/src/camera-solve/dog-features.mjs';
import { fivePointEssentials } from '../packages/reference-fit/src/camera-solve/five-point.mjs';
import { apply3, multiply3, rotationFromVector, seededRandom, transpose3 } from '../packages/reference-fit/src/camera-solve/linalg.mjs';
import { nearestBothWays, ratioMatches } from '../packages/reference-fit/src/camera-solve/match.mjs';
import { p3p, pnpRansac } from '../packages/reference-fit/src/camera-solve/pnp.mjs';
import { estimatePose } from '../packages/reference-fit/src/camera-solve/pose-ransac.mjs';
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
  assert.equal(result.runs.length, 1, 'one seed by default');
  assert.equal(result.pose.flagged, false);
  assert.equal(result.runs[0].fallback, 'none');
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

test('essential RANSAC finds the relative pose through noise and 30 percent outliers', () => {
  const random = seededRandom(7);
  const { rotation, translation, rows } = twoViewCorrespondences(200, random);
  const noisy = Float64Array.from(rows.flat());
  for (let index = 0; index < noisy.length; index++) noisy[index] += (random() - 0.5) * 0.001;
  for (let index = 0; index < 60; index++) {
    noisy[index * 4 + 2] = random() - 0.5;
    noisy[index * 4 + 3] = random() - 0.5;
  }
  const fit = estimatePose(noisy, 200, null, 1.5 / 1000, seededRandom(1));
  const [best] = fit.hypotheses;
  assert.ok(best.inliers.slice(60).reduce((sum, inside) => sum + inside, 0) > 130, 'most true matches are inliers');
  assert.ok(best.inliers.slice(0, 60).reduce((sum, inside) => sum + inside, 0) < 10, 'almost no outlier is an inlier');
  assert.ok(angleDegrees(multiply3(best.rotation, transpose3(rotation))) < 0.5);
  const unitTranslation = translation.map(value => value / Math.hypot(...translation));
  const direction = best.translation.reduce((sum, value, axis) => sum + value * unitTranslation[axis], 0);
  assert.ok((Math.acos(Math.min(1, direction)) * 180) / Math.PI < 1);
});

test('essential RANSAC with ranked matches gives the same pose as unranked ones and refuses fewer than 8 matches', () => {
  const { rotation, rows } = twoViewCorrespondences(60, seededRandom(3));
  const corr = Float64Array.from(rows.flat());
  const scores = Float64Array.from({ length: 60 }, (_, index) => 60 - index);
  const ranked = estimatePose(corr, 60, scores, 1.5 / 1000, seededRandom(2)).hypotheses[0];
  const unranked = estimatePose(corr, 60, null, 1.5 / 1000, seededRandom(2)).hypotheses[0];
  assert.ok(angleDegrees(multiply3(ranked.rotation, transpose3(rotation))) < 0.1);
  assert.ok(angleDegrees(multiply3(unranked.rotation, transpose3(rotation))) < 0.1);
  assert.equal(estimatePose(corr, 7, null, 1.5 / 1000, seededRandom(2)), null);
});

test('PnP RANSAC places a camera from points with 20 percent wrong pixels', () => {
  const random = seededRandom(5);
  const { rotation, translation, points } = twoViewCorrespondences(160, random);
  const observations = new Float64Array(points.length * 2);
  points.forEach((point, index) => {
    const moved = apply3(rotation, point).map((value, axis) => value + translation[axis]);
    observations[index * 2] = moved[0] / moved[2] + (random() - 0.5) / 1000;
    observations[index * 2 + 1] = moved[1] / moved[2] + (random() - 0.5) / 1000;
  });
  for (let index = 0; index < 32; index++) {
    observations[index * 2] = random() * 1.6 - 0.8;
    observations[index * 2 + 1] = random() * 1.2 - 0.6;
  }
  const solved = pnpRansac(Float64Array.from(points.flat()), observations, points.length, 2 / 1000, seededRandom(2));
  assert.ok(angleDegrees(multiply3(solved.rotation, transpose3(rotation))) < 0.2);
  solved.translation.forEach((value, axis) => assert.ok(Math.abs(value - translation[axis]) < 0.02));
  assert.ok(solved.inlierCount >= 120, `${solved.inlierCount} inliers of 160`);
  assert.equal(pnpRansac(Float64Array.from(points.flat()), observations, 3, 2 / 1000, seededRandom(2)), null);
});

test('P3P returns the true pose among its candidates for exact points, for many poses', () => {
  const random = seededRandom(11);
  for (let trial = 0; trial < 40; trial++) {
    const rotation = rotationFromVector([0, 1, 2].map(() => (random() - 0.5) * 1.5));
    const translation = [0, 1, 2].map(() => (random() - 0.5) * 2);
    const points = [...Array(3)].map(() => [random() * 4 - 2, random() * 4 - 2, 4 + random() * 4]);
    const rays = points.map(point => {
      const moved = apply3(rotation, point).map((value, axis) => value + translation[axis]);
      return [moved[0] / moved[2], moved[1] / moved[2]];
    });
    const closest = Math.min(...p3p(points, rays).map(candidate => angleDegrees(multiply3(candidate.rotation, transpose3(rotation)))
      + Math.hypot(...candidate.translation.map((value, axis) => value - translation[axis])) * 1000));
    assert.ok(closest < 1e-3, `trial ${trial}: closest candidate is ${closest} off`);
  }
});

// A smooth texture of random Gaussian blobs at two scales, as a gray photo of the given size.
function blobTexture(size, seed) {
  const random = seededRandom(seed);
  const blobs = [...Array(260)].map(() => ({ x: random() * size, y: random() * size, spread: 2 + random() * 9, weight: random() * 2 - 1 }));
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = 0.5;
      for (const blob of blobs) {
        const squared = (x - blob.x) ** 2 + (y - blob.y) ** 2;
        if (squared < 9 * blob.spread ** 2) value += 0.25 * blob.weight * Math.exp(-squared / (2 * blob.spread ** 2));
      }
      data[y * size + x] = Math.round(255 * Math.min(1, Math.max(0, value)));
    }
  }
  return { width: size, height: size, data };
}

// The photo turned by `degrees` and scaled by `zoom` about its centre, sampled bilinearly. Returns the new photo and the
// map from a pixel of the original to its pixel in the new one.
function similarityPhoto(photo, degrees, zoom) {
  const cosine = Math.cos((degrees * Math.PI) / 180);
  const sine = Math.sin((degrees * Math.PI) / 180);
  const centre = (photo.width - 1) / 2;
  const forward = ([x, y]) => [centre + zoom * (cosine * (x - centre) - sine * (y - centre)), centre + zoom * (sine * (x - centre) + cosine * (y - centre))];
  const data = new Uint8Array(photo.width * photo.height);
  for (let y = 0; y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++) {
      const sourceX = centre + (cosine * (x - centre) + sine * (y - centre)) / zoom;
      const sourceY = centre + (-sine * (x - centre) + cosine * (y - centre)) / zoom;
      const left = Math.floor(sourceX);
      const top = Math.floor(sourceY);
      if (left < 0 || top < 0 || left + 1 >= photo.width || top + 1 >= photo.height) continue;
      const fx = sourceX - left;
      const fy = sourceY - top;
      const at = (column, row) => photo.data[row * photo.width + column];
      data[y * photo.width + x] = Math.round((1 - fy) * ((1 - fx) * at(left, top) + fx * at(left + 1, top)) + fy * ((1 - fx) * at(left, top + 1) + fx * at(left + 1, top + 1)));
    }
  }
  return { photo: { width: photo.width, height: photo.height, data }, forward };
}

test('the DoG detector finds keypoints that repeat, with descriptors that match, under a known turn and zoom', async () => {
  const original = blobTexture(320, 21);
  const { photo: moved, forward } = similarityPhoto(original, 20, 0.85);
  const first = detectDog(original, { maximumFeatures: 1500, contrastThreshold: 0.003 });
  const second = detectDog(moved, { maximumFeatures: 1500, contrastThreshold: 0.003 });
  assert.ok(first.keypoints.length > 100 && second.keypoints.length > 100, `${first.keypoints.length} and ${second.keypoints.length} keypoints`);
  assert.equal(first.descriptors.length, first.keypoints.length * DESCRIPTOR_LENGTH);
  const pointsFirst = first.keypoints.map(({ x, y }) => [x, y]);
  const pointsSecond = second.keypoints.map(({ x, y }) => [x, y]);
  const found = await nearestBothWays(first.descriptors, pointsFirst.length, second.descriptors, pointsSecond.length);
  const matches = ratioMatches(found.forward, 0.8, index => pointsFirst[index], index => pointsSecond[index]);
  const correct = matches.filter(([query, train]) => {
    const [expectedX, expectedY] = forward(pointsFirst[query]);
    return Math.hypot(expectedX - pointsSecond[train][0], expectedY - pointsSecond[train][1]) < 2;
  });
  assert.ok(matches.length > 40, `${matches.length} ratio matches`);
  assert.ok(correct.length / matches.length > 0.8, `${correct.length} of ${matches.length} matches follow the known transform`);
  const again = detectDog(original, { maximumFeatures: 1500, contrastThreshold: 0.003 });
  assert.deepEqual(again.keypoints, first.keypoints, 'the same photo gives the same keypoints');
});

test('photo 3 sharing too few matches with the others is placed by a fallback and flagged, a good input is not', async () => {
  const small = renderTexturedScene({ cameras: TRUE_CAMERAS, width: 320, height: 240, focalLength: 320 });
  const input = await prepareInput(small.photos, small.masks, small.intrinsics, { maximumFeatures: 800 });
  const healthy = solveCameras(input, { seed: 0 });
  assert.equal(healthy.fallback, 'none');
  assert.equal(healthy.flagged, false);
  assert.equal(healthy.rough, false);
  const starved = { ...input, matches: Object.fromEntries(Object.entries(input.matches).map(([pair, list]) => [pair, pair.includes('2') ? list.slice(0, 3) : list])) };
  const guessed = solveCameras(starved, { seed: 0 });
  assert.equal(guessed.fallback, 'rough');
  assert.equal(guessed.rough, true);
  assert.equal(guessed.flagged, true);
  assert.ok(guessed.failures.length > 0, 'the steps before the guess say why they failed');
  assert.equal(guessed.rotations.length, 3);
  assert.throws(() => solveCameras(starved, { seed: 0, fallbacks: false }), /could not be placed/);
  assert.equal(consensusPose([guessed]).flagged, true);
  assert.equal(consensusPose([healthy]).flagged, false);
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

test('the detector options are checked once for the CPU and GPU detectors, with errors that say what to pass', () => {
  const photo = { width: 64, height: 64, data: new Uint8Array(64 * 64) };
  const resolved = resolveDetectorOptions(photo, {});
  assert.deepEqual(resolved, { maximumFeatures: 4000, contrastThreshold: 0.01, edgeThreshold: 20, rootSift: true, firstOctave: 'auto', baseSigma: 1.6, doubled: true });
  assert.equal(resolveDetectorOptions({ width: 800, height: 8, data: new Uint8Array(6400) }, {}).doubled, false, 'a photo of 800 px or more starts at its own size');
  assert.equal(resolveDetectorOptions(photo, { firstOctave: 'native' }).doubled, false);
  assert.throws(() => detectDog(photo, { maximumFeatures: 0 }), /maximumFeatures must be a whole number of at least 1/);
  assert.throws(() => detectDog(photo, { contrastThreshold: -1 }), /contrastThreshold must be a finite number above 0/);
  assert.throws(() => detectDog(photo, { edgeThreshold: Number.NaN }), /edgeThreshold must be a finite number above 0/);
  assert.throws(() => detectDog(photo, { rootSift: 1 }), /rootSift must be true or false/);
  assert.throws(() => detectDog(photo, { firstOctave: 'triple' }), /firstOctave must be one of "auto", "double", "native"/);
  assert.throws(() => detectDog(photo, { firstOctave: 'native', baseSigma: 0.5 }), /baseSigma must be a number above 0\.5 for a native first octave/);
  assert.throws(() => detectDog(photo, { baseSigma: 0.9 }), /baseSigma must be a number above 1 for a doubled first octave/);
  assert.throws(() => detectDog({ ...photo, data: new Float32Array(64 * 64) }, {}), /needs a gray photo .* with a Uint8Array/);
  assert.throws(() => detectDog({ width: 64, height: 64, data: new Uint8Array(10) }, {}), /needs a gray photo/);
});

test('the GPU session says what to pass when there is no WebGL2 context, and the solve options say how gpu, detector and nearest combine', async () => {
  await assert.rejects(() => createReferenceFitGpu({}), /needs a GPUDevice, a WebGL2RenderingContext, a canvas or nothing/);
  await assert.rejects(() => createReferenceFitGpu(7), /got number/);
  await assert.rejects(() => createReferenceFitGpu({ getContext: () => null }, { backend: 'webgl2' }), /canvas that gives no WebGL2 context/);
  assert.throws(() => createGpuMatcher({ getContext: () => null }), /canvas that gives a WebGL2 context/);
  const { photos, masks, intrinsics } = SCENE;
  const session = { isSession: true, detect: async (gray, options) => detectDog(gray, options), match: nearestBothWays, depthSweep: () => null, dispose: () => null };
  const rejects = (options, pattern) => assert.rejects(() => solveCamerasFromPhotos(photos, masks, intrinsics, options), pattern);
  await rejects({ gpu: {} }, /gpu must be the session that `await createReferenceFitGpu\(\)` resolves to/);
  await rejects({ gpu: 'yes' }, /gpu must be the session/);
  await rejects({ detector: 'gpu' }, /detector "gpu" needs the gpu option/);
  await rejects({ detector: 'fast' }, /detector must be "cpu" or "gpu"; got "fast"/);
  await rejects({ gpu: session, nearest: nearestBothWays }, /either gpu .* or nearest .*, not both/);
  await assert.rejects(() => prepareInput(photos, masks, intrinsics, { gpu: session, nearest: () => null }), /not both/);
});

async function withNavigatorGpu(fakeGpu, work) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { gpu: fakeGpu }, configurable: true, writable: true });
  try {
    return await work();
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  }
}

test('createReferenceFitGpu checks its options and says what to pass', async () => {
  await assert.rejects(() => createReferenceFitGpu(undefined, { backend: 'metal' }), /backend must be one of "auto", "webgpu", "webgl2", "cpu"; got "metal"/);
  await assert.rejects(() => createReferenceFitGpu(undefined, null), /options object such as \{ backend: "auto" \}/);
  await assert.rejects(() => createReferenceFitGpu(undefined, { onFallback: 'log' }), /onFallback must be a function/);
  assert.equal(await createReferenceFitGpu(undefined, { backend: 'cpu' }), null);
  await assert.rejects(() => createReferenceFitGpu({ getContext: () => null }, { backend: 'webgpu' }), /backend "webgpu" takes a GPUDevice or nothing .* got a canvas/);
  const fakeDevice = { queue: {}, createBuffer() {}, createComputePipeline() {} };
  await assert.rejects(() => createReferenceFitGpu(fakeDevice, { backend: 'webgl2' }), /backend "webgl2" takes a WebGL2RenderingContext, a canvas or nothing, but got a GPUDevice/);
});

test('backend "webgpu" says what is missing, and "auto" without any GPU path resolves to null and reports each fallback', async () => {
  await withNavigatorGpu(undefined, async () => {
    await assert.rejects(() => createReferenceFitGpu(undefined, { backend: 'webgpu' }), /navigator\.gpu is not available: WebGPU needs a secure context/);
    const reasons = [];
    const session = await createReferenceFitGpu(undefined, { backend: 'auto', onFallback: (backend, error) => reasons.push(`${backend}: ${error.message}`) });
    assert.equal(session, null);
    assert.equal(reasons.length, 2);
    assert.match(reasons[0], /^webgpu: navigator\.gpu is not available/);
    assert.match(reasons[1], /^webgl2: /);
  });
  await withNavigatorGpu({ requestAdapter: async () => null }, async () => {
    await assert.rejects(() => createReferenceFitGpu(undefined, { backend: 'webgpu' }), /returned no adapter/);
    assert.equal(await createReferenceFitGpu(undefined), null);
  });
  await withNavigatorGpu({ requestAdapter: async () => ({ limits: { maxStorageBufferBindingSize: 1, maxBufferSize: 1 }, isFallbackAdapter: true, info: {}, requestDevice: async () => ({ destroy() {} }) }) }, async () => {
    const reasons = [];
    const session = await createReferenceFitGpu(undefined, { backend: 'auto', onFallback: (backend, error) => reasons.push(`${backend}: ${error.message}`) });
    assert.equal(session, null);
    assert.match(reasons[0], /^webgpu: The only WebGPU adapter is a software one/);
  });
});

test('solveCamerasFromPhotos with gpu "auto" runs on the CPU when no GPU path exists and says so, and the default stays the CPU', async () => {
  const { photos, masks, intrinsics } = SCENE;
  await withNavigatorGpu(undefined, async () => {
    const automatic = await solveCamerasFromPhotos(photos, masks, intrinsics, { gpu: 'auto', maximumFeatures: 600 });
    assert.equal(automatic.device, 'cpu');
  });
  const byDefault = await solveCamerasFromPhotos(photos, masks, intrinsics, { maximumFeatures: 600 });
  assert.equal(byDefault.device, 'cpu');
  await assert.rejects(() => prepareInput(photos, masks, intrinsics, { gpu: 'auto' }), /gpu "auto" belongs to solveCamerasFromPhotos/);
});

test('a GPU session is used for detection and matching when it is passed, and detector "cpu" keeps the detector on the CPU', async () => {
  const small = renderTexturedScene({ cameras: TRUE_CAMERAS, width: 320, height: 240, focalLength: 320 });
  const calls = { detect: 0, match: 0 };
  const session = {
    isSession: true,
    detect: async (gray, options) => {
      calls.detect++;
      return detectDog(gray, options);
    },
    match: async (...args) => {
      calls.match++;
      return nearestBothWays(...args);
    },
    depthSweep: () => null,
    dispose: () => null,
  };
  const onCpu = await prepareInput(small.photos, small.masks, small.intrinsics, { maximumFeatures: 600 });
  const throughSession = await prepareInput(small.photos, small.masks, small.intrinsics, { maximumFeatures: 600, gpu: session });
  assert.deepEqual(calls, { detect: 3, match: 3 }, 'one detect per photo and one match per pair');
  assert.deepEqual(throughSession.keypoints, onCpu.keypoints);
  assert.deepEqual(throughSession.matches, onCpu.matches);
  await prepareInput(small.photos, small.masks, small.intrinsics, { maximumFeatures: 600, gpu: session, detector: 'cpu' });
  assert.deepEqual(calls, { detect: 3, match: 6 }, 'detector "cpu" skips the session detector but still matches on it');
  const solved = await solveCamerasFromPhotos(small.photos, small.masks, small.intrinsics, { maximumFeatures: 600, gpu: session });
  assert.equal(calls.detect, 6);
  assert.ok(Math.max(...relativePoseErrors(solved.pose, TRUE_CAMERAS).rotationErrors) < MAXIMUM_ROTATION_ERROR_DEGREES);
});

test('an acquired reference fit device cannot silently switch backends', async () => {
  const cpu = { backend: 'cpu', glContext: null, gpuDevice: null };
  assert.equal(await createReferenceFitGpu(cpu), null);
  await assert.rejects(createReferenceFitGpu(cpu, { backend: 'webgpu' }), /matching handle/);
  for (const backend of ['webgl2', 'webgpu', 'wasm']) {
    await assert.rejects(createReferenceFitGpu({ ...cpu, backend }), /acquireDevice/);
  }
});
