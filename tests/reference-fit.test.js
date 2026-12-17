import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertCamera, cameraBasis, depthCheckSummary, depthError, fitNumbers, holdOutCheck, maskIou, pixelRay, projectPoint, sweepDepthCpu,
} from '../packages/reference-fit/index.mjs';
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

test('sweepDepthCpu stays fast when the model misses a photo entirely', () => {
  const scene = buildTexturedPlaneScene();
  const emptyPrior = new Float32Array(scene.priorDepths[1].length).fill(Number.NaN);
  const started = performance.now();
  sweepDepthCpu(sweepOptions(scene, { priorDepths: [scene.priorDepths[0], emptyPrior, scene.priorDepths[2]], searchMm: 2 }));
  assert.ok(performance.now() - started < 20000, 'an empty prior must not make the nearest-depth fill quadratic in the image');
});
