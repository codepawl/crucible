import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  assertCamera, cameraBasis, depthCheckSummary, depthError, fitNumbers, holdOutCheck, maskIou, pixelRay, projectPoint, sweepDepthCpu,
} from '../packages/reference-fit/index.mjs';
import { estimateCpuSweepTaps, MAXIMUM_CPU_SWEEP_TAPS } from '../packages/reference-fit/src/depth-sweep-cpu.mjs';
import {
  createInitialState, fillFromNearest, finishPhoto, searchOffsetCount, UNMEASURED_SCORE,
} from '../packages/reference-fit/src/depth-sweep-shared.mjs';
import { buildTexturedPlaneScene, rasterizeEllipsoid, surroundingCameras } from './helpers/reference-fit-synthetic.mjs';

const IMAGE_SIZE = 48;
const CAMERAS = surroundingCameras();
const TRUE_ELLIPSOID = { center: [0.1, -0.05, 0.08], radii: [0.8, 0.5, 0.6] };

function renderEllipsoidViews(parameters) {
  const shape = { center: parameters.slice(0, 3), radii: parameters.slice(3, 6) };
  const renderings = CAMERAS.map(camera => rasterizeEllipsoid(camera, IMAGE_SIZE, shape));
  return { masks: renderings.map(rendering => rendering.mask), depths: renderings.map(rendering => rendering.depth) };
}

const TARGET_RENDERINGS = CAMERAS.map(camera => rasterizeEllipsoid(camera, IMAGE_SIZE, TRUE_ELLIPSOID));
const TRUE_PARAMETERS = [...TRUE_ELLIPSOID.center, ...TRUE_ELLIPSOID.radii];
const PERTURBED_PARAMETERS = [0.0, 0.0, 0.0, 0.6, 0.7, 0.45];

function ellipsoidFitOptions(extra = {}) {
  return {
    parameters: PERTURBED_PARAMETERS,
    steps: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    lower: [-2, -2, -2, 0.05, 0.05, 0.05],
    upper: [2, 2, 2, 2, 2, 2],
    renderMasks: renderEllipsoidViews,
    targetMasks: TARGET_RENDERINGS.map(rendering => rendering.mask),
    evaluations: 2000,
    ...extra,
  };
}

function assertParametersNear(actual, expected, tolerance) {
  actual.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) <= tolerance, `parameter ${index} is ${value.toFixed(3)}, expected ${expected[index]} within ${tolerance}`);
  });
}

test('pixel rays and projection agree: a point on a pixel ray lands on that pixel centre at its depth', () => {
  const basis = cameraBasis({ eye: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40 });
  const { origin, direction } = pixelRay(basis, 10, 20, 64);
  const point = origin.map((value, axis) => value + direction[axis] * 2.5);
  const projected = projectPoint(basis, point, 64);
  assert.ok(Math.abs(projected.column - 10.5) < 1e-9);
  assert.ok(Math.abs(projected.row - 20.5) < 1e-9);
  assert.ok(Math.abs(projected.depth - 2.5) < 1e-9);
});

test('the image centre ray is the forward axis and the view corners map to the image corners', () => {
  const camera = { eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 90 };
  const basis = cameraBasis(camera);
  const corner = projectPoint(basis, [-5, 5, 0], 100);
  assert.ok(Math.abs(corner.column - 0) < 1e-9 && Math.abs(corner.row - 0) < 1e-9);
  const centre = projectPoint(basis, [0, 0, 0], 100);
  assert.ok(Math.abs(centre.column - 50) < 1e-9 && Math.abs(centre.row - 50) < 1e-9);
});

test('camera validation names the field and the fix', () => {
  assert.throws(() => assertCamera({ eye: [0, 0], target: [0, 0, 0], fov: 30 }, 'cameras[2]'), /cameras\[2\]\.eye must be an array of 3 finite numbers/);
  assert.throws(() => assertCamera({ eye: [0, 0, 1], target: [0, 0, 0], fov: 0 }), /fov is the vertical field of view in degrees/);
  assert.throws(() => assertCamera({ eye: [1, 1, 1], target: [1, 1, 1], fov: 30 }), /same point/);
  assert.throws(() => assertCamera({ eye: [0, 5, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 30 }), /up is parallel to the view direction/);
});

test('maskIou and depthError follow the stated rules', () => {
  assert.equal(maskIou(Uint8Array.of(1, 1, 0, 0), Uint8Array.of(1, 0, 1, 0)), 1 / 3);
  assert.equal(maskIou(Uint8Array.of(0, 0), Uint8Array.of(0, 0)), 0);
  const target = Float32Array.of(1, 1, NaN, 1);
  const rendered = Float32Array.of(1.01, NaN, 5, 9);
  // pixel 0: 0.01 / 0.02 = 0.5, pixel 1: empty render counts as the cap, pixel 2: NaN target ignored, pixel 3: capped
  assert.ok(Math.abs(depthError(rendered, target, 0.02) - (0.5 + 1 + 1) / 3) < 1e-6);
});

test('fitNumbers recovers a perturbed ellipsoid from four silhouettes', () => {
  const fit = fitNumbers(ellipsoidFitOptions());
  assertParametersNear(fit.parameters, TRUE_PARAMETERS, 0.04);
  assert.ok(fit.score > 0.97, `final silhouette agreement ${fit.score}`);
  assert.ok(fit.score > fit.initialScore + 0.2);
  assert.ok(fit.evaluations <= 2000);
  assert.equal(fit.history[0].score, fit.initialScore);
  assert.equal(fit.history.at(-1).score, fit.score);
});

test('fitNumbers stops at the evaluation budget and never leaves the bounds', () => {
  const fit = fitNumbers(ellipsoidFitOptions({ evaluations: 12, upper: [2, 2, 2, 0.65, 0.65, 0.65] }));
  assert.equal(fit.evaluations, 12);
  assert.ok(fit.parameters.slice(3).every(value => value <= 0.65 + 1e-12));
});

test('fitNumbers pulls the surface toward a depth target when depth is given', () => {
  const depth = { targets: TARGET_RENDERINGS.map(rendering => rendering.depth), cap: 0.2, weight: 0.5 };
  const fit = fitNumbers(ellipsoidFitOptions({ depth }));
  assertParametersNear(fit.parameters, TRUE_PARAMETERS, 0.04);
  const withDepthPenalty = fitNumbers(ellipsoidFitOptions({ depth, evaluations: 1 }));
  assert.ok(withDepthPenalty.initialScore < fitNumbers(ellipsoidFitOptions({ evaluations: 1 })).initialScore);
});

test('fitNumbers treats a null rendering as a shape that cannot be built', () => {
  const fit = fitNumbers(ellipsoidFitOptions({
    renderMasks: parameters => (parameters[3] > 0.9 ? null : renderEllipsoidViews(parameters)),
    upper: [2, 2, 2, 2, 2, 2],
  }));
  assert.ok(fit.parameters[3] <= 0.9);
});

test('fitNumbers input errors say what to pass', () => {
  assert.throws(() => fitNumbers(null), /fitNumbers takes one object/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ parameters: [] })), /parameters must be a non-empty array of finite numbers/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ parameters: [1, NaN, 1, 1, 1, 1] })), /parameters must be a non-empty array of finite numbers/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ steps: [0.1] })), /steps must be one positive number/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ steps: 0 })), /steps must be one positive number/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ evaluations: 0 })), /evaluations must be an integer from 1 to 100000/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ evaluations: 100001 })), /evaluations must be an integer from 1 to 100000/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ renderMasks: 'not a function' })), /renderMasks must be a function/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ targetMasks: [] })), /targetMasks must be a non-empty array/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ lower: [0] })), /lower has 1 numbers but parameters has 6/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ depth: { targets: [] } })), /depth.targets must be an array of 4/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ renderMasks: () => ({ masks: [] }) })), /renderMasks must return \{ masks \} with 4 masks/);
  const depth = { targets: TARGET_RENDERINGS.map(rendering => rendering.depth) };
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ depth, renderMasks: parameters => ({ masks: renderEllipsoidViews(parameters).masks }) })), /renderMasks must also return depths/);
});

function holdOutViews() {
  return CAMERAS.map((camera, index) => ({ camera, targetMask: TARGET_RENDERINGS[index].mask }));
}

function fitEllipsoidOnViews(trainingViews) {
  const fit = fitNumbers({
    ...ellipsoidFitOptions(),
    renderMasks: parameters => ({ masks: trainingViews.map(view => rasterizeEllipsoid(view.camera, IMAGE_SIZE, { center: parameters.slice(0, 3), radii: parameters.slice(3, 6) }).mask) }),
    targetMasks: trainingViews.map(view => view.targetMask),
  });
  return { renderMask: view => rasterizeEllipsoid(view.camera, IMAGE_SIZE, { center: fit.parameters.slice(0, 3), radii: fit.parameters.slice(3, 6) }).mask };
}

function fitSphereOnViews(trainingViews) {
  const sphere = parameters => ({ center: parameters.slice(0, 3), radii: [parameters[3], parameters[3], parameters[3]] });
  const fit = fitNumbers({
    parameters: [0, 0, 0, 0.6],
    steps: 0.1,
    lower: [-2, -2, -2, 0.05],
    renderMasks: parameters => ({ masks: trainingViews.map(view => rasterizeEllipsoid(view.camera, IMAGE_SIZE, sphere(parameters)).mask) }),
    targetMasks: trainingViews.map(view => view.targetMask),
    evaluations: 800,
  });
  return { renderMask: view => rasterizeEllipsoid(view.camera, IMAGE_SIZE, sphere(fit.parameters)).mask };
}

test('holdOutCheck passes a model that can describe the object and fails one that cannot', async () => {
  const views = holdOutViews();
  const right = await holdOutCheck({ fit: fitEllipsoidOnViews, views, heldOutView: 3 });
  assert.equal(right.passed, true, `held-out IoU ${right.heldOutIou}`);
  assert.equal(right.fittedViewCount, 3);
  assert.equal(right.threshold, 0.92);
  const wrong = await holdOutCheck({ fit: fitSphereOnViews, views, heldOutView: 3 });
  assert.equal(wrong.passed, false, `held-out IoU ${wrong.heldOutIou}`);
  assert.ok(wrong.heldOutIou < right.heldOutIou);
});

test('holdOutCheck gives the fit only the other views and honours the threshold', async () => {
  const views = holdOutViews();
  let seenViews = null;
  const result = await holdOutCheck({
    fit: trainingViews => {
      seenViews = trainingViews;
      return { renderMask: view => view.targetMask };
    },
    views,
    heldOutView: 1,
    threshold: 1,
  });
  assert.equal(seenViews.length, 3);
  assert.ok(!seenViews.includes(views[1]));
  assert.deepEqual({ iou: result.heldOutIou, passed: result.passed }, { iou: 1, passed: true });
});

test('holdOutCheck input errors say what to pass', async () => {
  const views = holdOutViews();
  const fit = () => ({ renderMask: view => view.targetMask });
  await assert.rejects(holdOutCheck(null), /holdOutCheck takes one object/);
  await assert.rejects(holdOutCheck({ fit: 1, views, heldOutView: 0 }), /fit must be a function/);
  await assert.rejects(holdOutCheck({ fit, views: [views[0]], heldOutView: 0 }), /at least 2 photos/);
  await assert.rejects(holdOutCheck({ fit, views, heldOutView: 4 }), /heldOutView must be an index from 0 to 3/);
  await assert.rejects(holdOutCheck({ fit, views, heldOutView: 0, threshold: 2 }), /threshold must be a number above 0 and at most 1/);
  await assert.rejects(holdOutCheck({ fit: () => ({}), views, heldOutView: 0 }), /fit must return an object with a renderMask/);
  await assert.rejects(holdOutCheck({ fit, views: [{ targetMask: null }, views[1]], heldOutView: 0 }), /views\[0\]\.targetMask/);
});

function sweepOptions(scene, extra = {}) {
  return {
    images: scene.images, masks: scene.masks, cameras: scene.cameras, priorDepths: scene.priorDepths,
    size: scene.size, metresPerUnit: scene.metresPerUnit, searchMm: 25, window: 9, ...extra,
  };
}

function confidentErrorsMm(result, scene) {
  const errors = [];
  result.depths.forEach((depth, photo) => {
    depth.forEach((value, index) => {
      if (Number.isFinite(value)) errors.push(Math.abs(value - scene.trueDepths[photo][index]) * 1000);
    });
  });
  return errors;
}

test('sweepDepthCpu recovers a textured plane the model placed 10 mm off', () => {
  const scene = buildTexturedPlaneScene();
  const result = sweepDepthCpu(sweepOptions(scene));
  const errors = confidentErrorsMm(result, scene).sort((first, second) => first - second);
  assert.ok(errors.length > 1000, `only ${errors.length} confident pixels`);
  const withinOneMm = errors.filter(error => error < 1).length / errors.length;
  // Rare wrong peaks remain where the window straddles the plane border; the fusion filter of the research script is not part of this addon.
  assert.ok(withinOneMm > 0.9, `only ${(withinOneMm * 100).toFixed(1)} percent of confident pixels are within 1 mm`);
  assert.ok(errors[errors.length >> 1] < 0.2, `median error ${errors[errors.length >> 1]} mm`);
  assert.ok(result.summary.medianMoveMm > 9 && result.summary.medianMoveMm < 11, JSON.stringify(result.summary));
  assert.ok(result.summary.meanMoveMm > 9 && result.summary.meanMoveMm < 11);
  assert.ok(result.summary.keptFraction > 0.5);
  assert.ok(result.summary.within3MmOfUsable < 0.05, 'a 10 mm pull leaves almost nothing within 3 mm');
});

test('sweepDepthCpu reports a model that already sits on the surface as a small pull', () => {
  const scene = buildTexturedPlaneScene({ priorOffsetMetres: 0 });
  const result = sweepDepthCpu(sweepOptions(scene));
  assert.ok(result.summary.medianMoveMm < 1, JSON.stringify(result.summary));
  assert.ok(result.summary.within3MmOfUsable > 0.5);
});

test('sweepDepthCpu gives the same answer in millimetre units as in metres', () => {
  const scene = buildTexturedPlaneScene({ size: 64 });
  const inMetres = sweepDepthCpu(sweepOptions(scene));
  const toMillimetres = value => value * 1000;
  const millimetres = sweepDepthCpu(sweepOptions(scene, {
    metresPerUnit: 0.001,
    cameras: scene.cameras.map(camera => ({ ...camera, eye: camera.eye.map(toMillimetres), target: camera.target.map(toMillimetres) })),
    priorDepths: scene.priorDepths.map(depth => depth.map(toMillimetres)),
  }));
  assert.ok(Math.abs(millimetres.summary.medianMoveMm - inMetres.summary.medianMoveMm) < 0.2, JSON.stringify([millimetres.summary, inMetres.summary]));
  assert.ok(Math.abs(millimetres.summary.keptFraction - inMetres.summary.keptFraction) < 0.03);
});

test('sweepDepthCpu leaves pixels without a clear answer as NaN', () => {
  const scene = buildTexturedPlaneScene({ size: 64 });
  const flat = scene.images.map(image => new Float32Array(image.length).fill(0.5));
  const result = sweepDepthCpu(sweepOptions(scene, { images: flat }));
  assert.ok(result.depths.every(depth => depth.every(Number.isNaN)));
  assert.equal(result.summary.keptFraction, 0);
  assert.equal(result.summary.medianMoveMm, 0);
});

test('sweepDepthCpu input errors say what to pass', () => {
  const scene = buildTexturedPlaneScene({ size: 32 });
  assert.throws(() => sweepDepthCpu(null), /sweepDepthCpu takes one object/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { size: 1000 })), /handles images up to 256 px square/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { metresPerUnit: 0 })), /metresPerUnit must be a positive number/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { cameras: [scene.cameras[0]] })), /at least 2 photos/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { images: scene.images.slice(0, 2) })), /images must be an array of 3 items/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { masks: [new Uint8Array(4), scene.masks[1], scene.masks[2]] })), /masks\[0\] must be a mask/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { window: 8 })), /window must be an odd integer/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { searchMm: 500 })), /the most is 201/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { searchMm: 0 })), /searchMm must be at least 1/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { cameras: [scene.cameras[0], scene.cameras[1], { eye: [0, 0, 0], target: [0, 0, 0], fov: 30 }] })), /cameras\[2\]/);
});

test('depthCheckSummary rounds the four numbers it reports', () => {
  const summary = depthCheckSummary([1, 2, 4, 10], 8);
  assert.deepEqual(summary, { keptFraction: 0.5, medianMoveMm: 3, meanMoveMm: 4.25, within3MmOfUsable: 0.25 });
});

test('fitNumbers stops when every step lands on the same value instead of looping', () => {
  let renders = 0;
  const fit = fitNumbers({
    parameters: [1],
    steps: 0.1,
    lower: [1],
    upper: [1],
    renderMasks: () => {
      renders++;
      return { masks: [TARGET_RENDERINGS[0].mask] };
    },
    targetMasks: [TARGET_RENDERINGS[0].mask],
    evaluations: 5,
  });
  assert.equal(renders, 1);
  assert.deepEqual(fit.parameters, [1]);
});

test('fitNumbers rejects a minimumStep, bound or bound pair that could never end the fit', () => {
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ minimumStep: 0 })), /minimumStep is 0; pass a positive finite number/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ minimumStep: Number.NaN })), /minimumStep is NaN/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ lower: [Number.NaN, -2, -2, 0.05, 0.05, 0.05] })), /lower\[0\] is NaN/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ lower: [3, -2, -2, 0.05, 0.05, 0.05] })), /lower\[0\] is 3, above upper\[0\] 2/);
});

test('fitNumbers starts inside the bounds', () => {
  const firstValues = [];
  fitNumbers(ellipsoidFitOptions({
    parameters: [5, 0, 0, 0.6, 0.7, 0.45],
    evaluations: 3,
    renderMasks: parameters => {
      firstValues.push(parameters[0]);
      return renderEllipsoidViews(parameters);
    },
  }));
  assert.equal(firstValues[0], 2);
});

test('holdOutCheck says what renderMask must return', async () => {
  const views = holdOutViews();
  await assert.rejects(holdOutCheck({ fit: () => ({ renderMask: () => null }), views, heldOutView: 0 }), /renderMask\(view\) must return a typed array/);
});

test('sweepDepthCpu returns no depth for a photo the model misses entirely', () => {
  const scene = buildTexturedPlaneScene();
  const emptyPrior = new Float32Array(scene.priorDepths[1].length).fill(Number.NaN);
  const result = sweepDepthCpu(sweepOptions(scene, { priorDepths: [scene.priorDepths[0], emptyPrior, scene.priorDepths[2]], searchMm: 2 }));
  assert.equal(result.depths.length, 3);
  assert.ok(result.depths[1].every(Number.isNaN));
});

test('the nearest-depth fill visits each pixel a bounded number of times', () => {
  const size = 64;
  const mask = new Uint8Array(size * size).fill(1);
  const empty = fillFromNearest(new Float32Array(size * size).fill(Number.NaN), mask, size);
  assert.equal(empty.work.queuedPixels, 0);
  assert.equal(empty.work.neighbourChecks, 0);
  assert.ok(empty.filled.every(Number.isNaN));
  const oneCovered = new Float32Array(size * size).fill(Number.NaN);
  oneCovered[0] = 2.5;
  const spread = fillFromNearest(oneCovered, mask, size);
  assert.equal(spread.work.queuedPixels, size * size, 'every pixel is queued once');
  assert.ok(spread.work.neighbourChecks <= 9 * size * size, `${spread.work.neighbourChecks} neighbour checks`);
  assert.ok(spread.filled.every(value => value === 2.5));
});

test('a peak beside an offset no photo measured keeps the best sample instead of a parabola', () => {
  const size = 8;
  const resolved = { size, offsetCount: 5, searchUnits: 0.002, stepUnits: 0.001 };
  const photo = { mask: new Uint8Array(size * size).fill(1), usable: new Uint8Array(size * size).fill(1), prior: new Float32Array(size * size).fill(1) };
  const stateWith = (below, above) => {
    const state = createInitialState(size);
    for (let index = 0; index < size * size; index++) state.set([0.9, 2, below, above], index * 4);
    return state;
  };
  const measured = finishPhoto(stateWith(0.2, 0.7), photo, resolved);
  assert.ok(Math.abs(measured.depth[20] - 1) > 1e-6, 'measured neighbours refine the peak off the sample');
  const unmeasuredBelow = finishPhoto(stateWith(UNMEASURED_SCORE, 0.7), photo, resolved);
  assert.equal(unmeasuredBelow.depth[20], 1, 'the unrefined best sample is offset index 2, zero move');
  const unmeasuredAbove = finishPhoto(stateWith(0.2, UNMEASURED_SCORE), photo, resolved);
  assert.equal(unmeasuredAbove.depth[20], 1);
  const bothUnmeasured = finishPhoto(stateWith(UNMEASURED_SCORE, UNMEASURED_SCORE), photo, resolved);
  assert.equal(bothUnmeasured.depth[20], 1, 'the sentinel reads as -1 in the confidence rule, so the peak stays confident');
});

test('the search offsets match numpy arange(-S, S + step / 2, step) for a fractional searchMm', () => {
  assert.equal(searchOffsetCount(25), 51);
  assert.equal(searchOffsetCount(25.3), 52);
  assert.equal(searchOffsetCount(25.5), 52);
  assert.equal(searchOffsetCount(25.25), 51);
  assert.equal(searchOffsetCount(100), 201);
});

test('sweepDepthCpu rejects work it cannot finish and says what to reduce', () => {
  const scene = buildTexturedPlaneScene({ size: 32 });
  const size = 128;
  const photoCount = 20;
  const many = {
    images: Array.from({ length: photoCount }, () => new Float32Array(size * size)),
    masks: Array.from({ length: photoCount }, () => new Uint8Array(size * size)),
    priorDepths: Array.from({ length: photoCount }, () => new Float32Array(size * size)),
    cameras: Array.from({ length: photoCount }, () => scene.cameras[0]),
    size,
    metresPerUnit: 1,
  };
  assert.throws(() => sweepDepthCpu(many), /Pass fewer photos, smaller images or a smaller searchMm/);
  assert.ok(estimateCpuSweepTaps({ cameras: scene.cameras, offsetCount: 51, size: 256, window: 9 }) <= MAXIMUM_CPU_SWEEP_TAPS, 'three 256 px photos with the defaults fit');
});

test('sweepDepthCpu rejects sparse slots, wrong buffer types and a window larger than the image before preparing photos', () => {
  const scene = buildTexturedPlaneScene({ size: 32 });
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { images: [scene.images[0], , scene.images[2]] })), /images\[1\] must be a grayscale image/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { masks: [scene.masks[0], scene.masks[1], new BigInt64Array(32 * 32)] })), /masks\[2\] must be a mask/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { images: [scene.images[0], scene.images[1], new BigInt64Array(32 * 32)] })), /images\[2\] must be a grayscale image/);
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { priorDepths: [scene.priorDepths[0], scene.priorDepths[1], new Int32Array(32 * 32)] })), /priorDepths\[2\] must be a depth map/);
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => sweepDepthCpu(sweepOptions(scene, { cameras: [scene.cameras[0], , scene.cameras[2]] })), /cameras\[1\] must be an object/);
  const tiny = buildTexturedPlaneScene({ size: 4 });
  assert.throws(() => sweepDepthCpu(sweepOptions(tiny, { window: 9 })), /window 9 is larger than the 4 px image/);
  const small = buildTexturedPlaneScene({ size: 12 });
  assert.doesNotThrow(() => sweepDepthCpu(sweepOptions(small, { window: 9, searchMm: 2 })));
});

test('sweepDepthCpu reads a byte image from another realm as 0..255', () => {
  const scene = buildTexturedPlaneScene({ size: 32 });
  const asBytes = scene.images.map(image => Uint8Array.from(image, value => Math.round(value * 255)));
  const otherRealmBytes = asBytes.map(bytes => {
    const foreign = vm.runInNewContext('new Uint8Array(buffer)', { buffer: bytes.buffer.slice(0) });
    assert.ok(!(foreign instanceof Uint8Array), 'the array comes from another realm');
    return foreign;
  });
  const sameRealm = sweepDepthCpu(sweepOptions(scene, { images: asBytes, searchMm: 5 }));
  const otherRealm = sweepDepthCpu(sweepOptions(scene, { images: otherRealmBytes, searchMm: 5 }));
  assert.deepEqual(otherRealm.summary, sameRealm.summary);
});

test('camera validation rejects sparse vectors and frames that overflow', () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => assertCamera({ eye: [0, , 1], target: [0, 0, 0], fov: 30 }, 'cameras[0]'), /cameras\[0\]\.eye must be an array of 3 finite numbers/);
  assert.throws(() => assertCamera({ eye: [-1e308, 0, 0], target: [1e308, 0, 0], fov: 30 }), /overflows/);
  assert.throws(() => assertCamera({ eye: [0, 0, 1], target: [0, 0, 0], up: [1.7e308, 1.7e308, 0], fov: 30 }), /camera frame overflows/);
});

test('fitNumbers never lets a null rendering replace a buildable fit and lets the first buildable one replace an unbuildable start', () => {
  const mask = TARGET_RENDERINGS[0].mask;
  const buildableAbove = parameters => (parameters[0] > 0 ? null : { masks: [mask] });
  const kept = fitNumbers({ parameters: [-1], steps: 0.5, renderMasks: buildableAbove, targetMasks: [mask], evaluations: 20 });
  assert.ok(kept.parameters[0] <= 0, 'a null render at +step never wins');
  assert.equal(kept.score, 1);
  const unbuildableStart = parameters => (parameters[0] > 0 ? { masks: [new Uint8Array(mask.length)] } : null);
  const rescued = fitNumbers({ parameters: [-1], steps: 2, renderMasks: unbuildableStart, targetMasks: [mask], evaluations: 5 });
  assert.equal(rescued.initialScore, -1);
  assert.ok(rescued.parameters[0] > 0, 'a buildable render with a score of 0 replaces the unbuildable start');
});

test('fitNumbers rejects bounds that pin a value at infinity and skips trials that overflow', () => {
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ lower: [Infinity, -2, -2, 0.05, 0.05, 0.05] })), /lower\[0\] is Infinity; pass a finite number, or -Infinity for no limit/);
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ upper: [-Infinity, 2, 2, 2, 2, 2] })), /upper\[0\] is -Infinity; pass a finite number, or Infinity for no limit/);
  const seen = [];
  const mask = TARGET_RENDERINGS[0].mask;
  fitNumbers({
    parameters: [1e308], steps: 1e308, targetMasks: [mask], evaluations: 6,
    renderMasks: parameters => {
      seen.push(parameters[0]);
      return { masks: [mask] };
    },
  });
  assert.ok(seen.every(Number.isFinite), `a nonfinite value reached the renderer: ${seen}`);
});

test('maskIou, depthError and fitNumbers reject buffers of the wrong type instead of scoring 0', () => {
  assert.throws(() => maskIou({}, {}), /maskIou first argument must be a mask \(Uint8Array/);
  assert.throws(() => depthError({}, {}), /depthError renderedDepth must be a depth map \(Float32Array/);
  const options = ellipsoidFitOptions({ renderMasks: () => ({ masks: [{}, {}, {}, {}] }) });
  assert.throws(() => fitNumbers(options), /renderMasks masks\[0\] must be a mask/);
  const depth = { targets: TARGET_RENDERINGS.map(rendering => rendering.depth) };
  const badDepths = fitNumbers.bind(null, ellipsoidFitOptions({
    depth,
    renderMasks: parameters => ({ masks: renderEllipsoidViews(parameters).masks, depths: [{}, {}, {}, {}] }),
  }));
  assert.throws(badDepths, /renderMasks depths\[0\] must be a depth map/);
});

test('fitNumbers rejects sparse targetMasks and depth.targets before it renders anything', () => {
  let renderCalls = 0;
  const renderMasks = parameters => {
    renderCalls++;
    return renderEllipsoidViews(parameters);
  };
  const masks = TARGET_RENDERINGS.map(rendering => rendering.mask);
  const sparseMasks = [...masks];
  delete sparseMasks[1];
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ renderMasks, targetMasks: sparseMasks })), /targetMasks\[1\] must be a mask/);
  const sparseTargets = TARGET_RENDERINGS.map(rendering => rendering.depth);
  delete sparseTargets[2];
  assert.throws(() => fitNumbers(ellipsoidFitOptions({ renderMasks, depth: { targets: sparseTargets } })), /depth\.targets\[2\] must be a depth map/);
  assert.equal(renderCalls, 0);
});

test('holdOutCheck rejects sparse views and a numeric string threshold before fitting, and scores the view it was given', async () => {
  const views = holdOutViews();
  let fitCalls = 0;
  const fit = () => {
    fitCalls++;
    return { renderMask: view => view.targetMask };
  };
  // eslint-disable-next-line no-sparse-arrays
  await assert.rejects(holdOutCheck({ fit, views: [views[0], , views[2]], heldOutView: 1 }), /views\[1\]\.targetMask/);
  await assert.rejects(holdOutCheck({ fit, views, heldOutView: 0, threshold: '0.9' }), /threshold must be a number/);
  assert.equal(fitCalls, 0);
  const heldOut = views[2];
  const reorderingFit = trainingViews => {
    views.reverse();
    return { renderMask: view => (view === heldOut ? view.targetMask : new Uint8Array(view.targetMask.length)) };
  };
  const result = await holdOutCheck({ fit: reorderingFit, views, heldOutView: 2 });
  assert.equal(result.heldOutIou, 1);
});
