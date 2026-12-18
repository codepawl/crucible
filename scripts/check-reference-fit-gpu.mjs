// node scripts/check-reference-fit-gpu.mjs
// Runs the WebGL2 depth sweep of packages/reference-fit in headless Chrome on a real GPU and compares it with sweepDepthCpu on the same
// synthetic textured plane (tests/helpers/reference-fit-synthetic.mjs). It refuses a software renderer. CHROME_PATH picks the browser.
// Two scenes run: one with the same field of view for all three cameras and one where the reference camera's differs from the others.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_PATH = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const GPU_ARGUMENTS = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-audio-output'];
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software/i;
const COMPARISON_SIZE = 96;
const TIMING_SIZE = 640;
const MATCHER_FIRST_COUNT = 1500;
const MATCHER_SECOND_COUNT = 1700;
const MAXIMUM_MEDIAN_DEPTH_DIFFERENCE_MM = 0.05;
const MINIMUM_AGREEING_FRACTION = 0.98;
const SERVED_PREFIXES = ['/packages/reference-fit/', '/tests/helpers/reference-fit-synthetic.mjs', '/tests/helpers/reference-fit-photo-scene.mjs'];

const PAGE = `<!doctype html><meta charset="utf-8"><title>reference-fit gpu</title><script type="module">
import { createDepthSweepGl, createGpuMatcher, createReferenceFitGpu, nearestBothWays, solveCamerasFromPhotos, sweepDepthCpu } from '/packages/reference-fit/index.mjs';
import { detectDog } from '/packages/reference-fit/src/camera-solve/dog-features.mjs';
import { buildTexturedPlaneScene } from '/tests/helpers/reference-fit-synthetic.mjs';
import { arcCameras, relativePoseErrors, renderTexturedScene } from '/tests/helpers/reference-fit-photo-scene.mjs';

function optionsOf(scene) {
  return { images: scene.images, masks: scene.masks, cameras: scene.cameras, priorDepths: scene.priorDepths, size: scene.size, metresPerUnit: 1, searchMm: 25, window: 9 };
}

function compareWithCpu(sweep, scene) {
  const cpuStarted = performance.now();
  const cpu = sweepDepthCpu(optionsOf(scene));
  const cpuMs = performance.now() - cpuStarted;
  const gpuStarted = performance.now();
  const gpu = sweep.sweepDepth(optionsOf(scene));
  const gpuMs = performance.now() - gpuStarted;
  const differencesMm = [];
  let onlyCpu = 0;
  let onlyGpu = 0;
  let both = 0;
  for (let photo = 0; photo < cpu.depths.length; photo++) {
    for (let index = 0; index < cpu.depths[photo].length; index++) {
      const cpuDepth = cpu.depths[photo][index];
      const gpuDepth = gpu.depths[photo][index];
      if (Number.isFinite(cpuDepth) && Number.isFinite(gpuDepth)) {
        both++;
        differencesMm.push(Math.abs(cpuDepth - gpuDepth) * 1000);
      } else if (Number.isFinite(cpuDepth)) onlyCpu++;
      else if (Number.isFinite(gpuDepth)) onlyGpu++;
    }
  }
  differencesMm.sort((first, second) => first - second);
  return {
    cpuMs, gpuMs, cpuSummary: cpu.summary, gpuSummary: gpu.summary,
    both, onlyCpu, onlyGpu,
    medianDifferenceMm: differencesMm[differencesMm.length >> 1],
    p99DifferenceMm: differencesMm[Math.floor(differencesMm.length * 0.99)],
    maximumDifferenceMm: differencesMm[differencesMm.length - 1],
  };
}

// The same-FOV scene, then one where the reference camera's field of view differs from the two it is matched against.
window.runCheck = (comparisonSize, timingSize) => {
  const canvas = document.createElement('canvas');
  const sweep = createDepthSweepGl(canvas.getContext('webgl2'));
  try {
    const sameFov = compareWithCpu(sweep, buildTexturedPlaneScene({ size: comparisonSize }));
    const mixedFov = compareWithCpu(sweep, buildTexturedPlaneScene({ size: comparisonSize, fovs: [24, 34, 30] }));
    const timingScene = buildTexturedPlaneScene({ size: timingSize });
    sweep.sweepDepth(optionsOf(timingScene));
    const timingStarted = performance.now();
    sweep.sweepDepth(optionsOf(timingScene));
    const timingMs = performance.now() - timingStarted;
    return { renderer: sweep.renderer, timingMs, sameFov, mixedFov };
  } finally {
    sweep.dispose();
  }
};
// The exact matcher of the camera solve on random byte descriptors: the nearest index and both distances must equal the CPU matcher's.
window.runMatcherCheck = async (firstCount, secondCount) => {
  const randomDescriptors = (count, seed) => {
    const descriptors = new Uint8Array(count * 128);
    let state = seed;
    for (let index = 0; index < descriptors.length; index++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      descriptors[index] = state >>> 24;
    }
    return descriptors;
  };
  const first = randomDescriptors(firstCount, 1);
  const second = randomDescriptors(secondCount, 2);
  const cpuStarted = performance.now();
  const cpu = nearestBothWays(first, firstCount, second, secondCount);
  const cpuMs = performance.now() - cpuStarted;
  const gpuStarted = performance.now();
  const gpu = await createGpuMatcher(document.createElement('canvas'))(first, firstCount, second, secondCount);
  const gpuMs = performance.now() - gpuStarted;
  const compare = (cpuBest, gpuBest) => {
    let differentIndex = 0;
    let largestDistanceDifference = 0;
    for (let query = 0; query < cpuBest.index.length; query++) {
      if (cpuBest.index[query] !== gpuBest.index[query]) differentIndex++;
      largestDistanceDifference = Math.max(largestDistanceDifference, Math.abs(cpuBest.first[query] - gpuBest.first[query]), Math.abs(cpuBest.second[query] - gpuBest.second[query]));
    }
    return { differentIndex, largestDistanceDifference };
  };
  return { cpuMs, gpuMs, forward: compare(cpu.forward, gpu.forward), backward: compare(cpu.backward, gpu.backward) };
};
// The GPU detector against the CPU one. Keypoints pair up when a GPU keypoint lies within 0.5 px and 0.5 scale level of a CPU one
// (the nearest orientation wins); the descriptor distance is of unit-length vectors (0 is identical, about 1 is unrelated).
function pairKeypoints(cpu, gpu) {
  const cell = 4;
  const grid = new Map();
  gpu.keypoints.forEach((keypoint, index) => {
    const key = Math.floor(keypoint.x / cell) + ',' + Math.floor(keypoint.y / cell);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(index);
  });
  const distances = [];
  const angleErrors = [];
  cpu.keypoints.forEach((keypoint, cpuIndex) => {
    let best = -1;
    let bestAngle = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const index of grid.get((Math.floor(keypoint.x / cell) + dx) + ',' + (Math.floor(keypoint.y / cell) + dy)) ?? []) {
          const other = gpu.keypoints[index];
          if (Math.hypot(other.x - keypoint.x, other.y - keypoint.y) > 0.5) continue;
          if (Math.abs(Math.log2(other.size / keypoint.size)) * 3 > 0.5) continue;
          const angleError = Math.abs(((other.angle - keypoint.angle + 540) % 360) - 180);
          if (angleError < bestAngle) { bestAngle = angleError; best = index; }
        }
      }
    }
    if (best < 0) return;
    let sum = 0;
    for (let component = 0; component < 128; component++) {
      const difference = (cpu.descriptors[cpuIndex * 128 + component] - gpu.descriptors[best * 128 + component]) / 512;
      sum += difference * difference;
    }
    distances.push(Math.sqrt(sum));
    angleErrors.push(bestAngle);
  });
  distances.sort((first, second) => first - second);
  angleErrors.sort((first, second) => first - second);
  const quantile = (sorted, fraction) => sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
  return {
    cpuCount: cpu.keypoints.length, gpuCount: gpu.keypoints.length, paired: distances.length, pairedFraction: distances.length / Math.max(cpu.keypoints.length, 1),
    descriptorMedian: quantile(distances, 0.5), descriptorP95: quantile(distances, 0.95), descriptorMax: distances.length === 0 ? null : distances[distances.length - 1], angleErrorMedianDegrees: quantile(angleErrors, 0.5), angleErrorP95Degrees: quantile(angleErrors, 0.95),
  };
}

const sceneCache = new Map();
function sceneOf(width, height) {
  const key = width + 'x' + height;
  if (!sceneCache.has(key)) {
    const cameras = arcCameras({ stepDegrees: 22 });
    sceneCache.set(key, { cameras, scene: renderTexturedScene({ cameras, width, height, focalLength: width }) });
  }
  return sceneCache.get(key);
}

const identical = (first, second) => first.keypoints.length === second.keypoints.length && JSON.stringify(first.keypoints) === JSON.stringify(second.keypoints) && first.descriptors.every((value, index) => value === second.descriptors[index]);

window.runDetectorCheck = async (width, height, options) => {
  const { scene } = sceneOf(width, height);
  const canvas = document.createElement('canvas');
  const created = performance.now();
  const session = createReferenceFitGpu(canvas);
  await session.ready;
  const sessionMs = performance.now() - created;
  try {
    const cpuTimes = [];
    const gpuColdTimes = [];
    const gpuWarmTimes = [];
    const cpuResults = [];
    const gpuResults = [];
    for (const photo of scene.photos) {
      const cpuStarted = performance.now();
      cpuResults.push(detectDog(photo, options));
      cpuTimes.push(performance.now() - cpuStarted);
    }
    const stages = [];
    for (const photo of scene.photos) {
      const timings = {};
      const started = performance.now();
      gpuResults.push(await session.detect(photo, options, timings));
      gpuColdTimes.push(performance.now() - started);
      stages.push(timings);
    }
    const again = [];
    for (const photo of scene.photos) {
      const started = performance.now();
      again.push(await session.detect(photo, options));
      gpuWarmTimes.push(performance.now() - started);
    }
    return {
      renderer: session.renderer, sessionMs, width, height,
      cpuMs: cpuTimes, gpuColdMs: gpuColdTimes, gpuWarmMs: gpuWarmTimes, gpuStages: stages,
      parity: gpuResults.map((gpu, index) => pairKeypoints(cpuResults[index], gpu)),
      deterministic: again.every((result, index) => identical(result, gpuResults[index])),
    };
  } finally {
    session.dispose();
  }
};

// The whole camera solve on three photos with and without the session; rotation errors against the cameras that rendered them.
window.runSolveCheck = async (width, height, maximumFeatures) => {
  const { scene, cameras } = sceneOf(width, height);
  const solve = async (extra) => {
    const started = performance.now();
    const result = await solveCamerasFromPhotos(scene.photos, scene.masks, scene.intrinsics, { maximumFeatures, ...extra });
    return { ms: performance.now() - started, errors: relativePoseErrors(result.pose, cameras), flagged: result.pose.flagged, featureCounts: result.featureCounts, matchCounts: result.matchCounts };
  };
  const cpu = await solve({});
  const canvas = document.createElement('canvas');
  const created = performance.now();
  const session = createReferenceFitGpu(canvas);
  try {
    const gpuCold = await solve({ gpu: session });
    const coldWithCreateMs = performance.now() - created;
    const gpuWarm = await solve({ gpu: session });
    const gpuSecond = await solve({ gpu: session });
    return { cpu, gpuCold, gpuWarm, coldWithCreateMs, deterministicSolve: JSON.stringify(gpuWarm.errors) === JSON.stringify(gpuSecond.errors) };
  } finally {
    session.dispose();
  }
};

// A host that hands over its own context in a dirty state gets the same state back after detect, match and depthSweep.
window.runStateCheck = async () => {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  const objectIds = new Map();
  const idOf = (object) => {
    if (object === null) return null;
    if (!objectIds.has(object)) objectIds.set(object, objectIds.size + 1);
    return objectIds.get(object);
  };
  const dirty = () => {
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    for (const unit of [0, 1, 3, 5]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.viewport(3, 5, 7, 9);
    gl.enable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.colorMask(false, true, false, true);
  };
  const snapshot = () => {
    const state = [gl.getParameter(gl.VIEWPORT).join(), idOf(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)), idOf(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)),
      idOf(gl.getParameter(gl.CURRENT_PROGRAM)), idOf(gl.getParameter(gl.VERTEX_ARRAY_BINDING)), idOf(gl.getParameter(gl.ARRAY_BUFFER_BINDING)),
      gl.getParameter(gl.ACTIVE_TEXTURE), gl.getParameter(gl.COLOR_WRITEMASK).join(), gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL), gl.getParameter(gl.UNPACK_ALIGNMENT)];
    for (const flag of [gl.BLEND, gl.SCISSOR_TEST, gl.CULL_FACE, gl.DITHER, gl.DEPTH_TEST, gl.STENCIL_TEST]) state.push(gl.isEnabled(flag));
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    for (let unit = 0; unit < 8; unit++) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      state.push(idOf(gl.getParameter(gl.TEXTURE_BINDING_2D)));
    }
    gl.activeTexture(active);
    return state;
  };
  const session = createReferenceFitGpu(gl);
  await session.ready;
  try {
    const { scene } = sceneOf(480, 360);
    const sweepScene = buildTexturedPlaneScene({ size: 64 });
    const failures = [];
    const calls = {
      detect: () => session.detect(scene.photos[0], { maximumFeatures: 300 }),
      match: async () => {
        const found = await session.detect(scene.photos[1], { maximumFeatures: 300 });
        const first = await session.detect(scene.photos[0], { maximumFeatures: 300 });
        return session.match(first.descriptors, first.keypoints.length, found.descriptors, found.keypoints.length);
      },
      depthSweep: () => session.depthSweep({ images: sweepScene.images, masks: sweepScene.masks, cameras: sweepScene.cameras, priorDepths: sweepScene.priorDepths, size: sweepScene.size, metresPerUnit: 1, searchMm: 25, window: 9 }),
    };
    for (const [name, call] of Object.entries(calls)) {
      dirty();
      const before = snapshot();
      await call();
      const after = snapshot();
      const error = gl.getError();
      if (JSON.stringify(before) !== JSON.stringify(after)) failures.push(name + ': before ' + JSON.stringify(before) + ' after ' + JSON.stringify(after));
      if (error !== gl.NO_ERROR) failures.push(name + ': left GL error 0x' + error.toString(16));
    }
    return { failures };
  } finally {
    session.dispose();
  }
};
window.ready = true;
</script>`;

function startServer() {
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(PAGE);
      return;
    }
    const served = SERVED_PREFIXES.some(prefix => pathname.startsWith(prefix));
    const resolved = path.resolve(repositoryRoot, `.${pathname}`);
    if (!served || !resolved.startsWith(repositoryRoot)) {
      response.writeHead(404);
      response.end('not served');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/javascript' });
    response.end(await readFile(resolved));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function verdictOf(result, label) {
  const agreeing = result.both / Math.max(result.both + result.onlyCpu + result.onlyGpu, 1);
  const failures = [];
  if (agreeing < MINIMUM_AGREEING_FRACTION) failures.push(`${label}: only ${(agreeing * 100).toFixed(2)} percent of confident pixels are confident on both (need ${MINIMUM_AGREEING_FRACTION * 100})`);
  if (result.medianDifferenceMm > MAXIMUM_MEDIAN_DEPTH_DIFFERENCE_MM) failures.push(`${label}: median depth difference ${result.medianDifferenceMm} mm is above ${MAXIMUM_MEDIAN_DEPTH_DIFFERENCE_MM}`);
  return failures;
}

const PARTS = new Set((process.env.CHECK_PARTS ?? 'sweep,detector,solve,state').split(','));
const EVALUATE_TIMEOUT_MS = 240000;
const DETECTOR_CASES = [
  { label: 'doubled first octave, 640 x 480', width: 640, height: 480, options: { maximumFeatures: 2000 } },
  { label: 'native first octave, 1600 x 1200', width: 1600, height: 1200, options: { maximumFeatures: 4000, firstOctave: 'native', baseSigma: 0.8 } },
];
const SOLVE_SIZE = [1600, 1200];
const SOLVE_FEATURES = 4000;
const MINIMUM_PAIRED_FRACTION = 0.95;
const MAXIMUM_MEDIAN_DESCRIPTOR_DISTANCE = 0.05;
const MAXIMUM_P95_DESCRIPTOR_DISTANCE = 0.2;
const MAXIMUM_ROTATION_ERROR_DIFFERENCE_DEGREES = 0.05;

// A hung shader must not leave Chrome running: the race rejects, and the finally below closes the browser.
function evaluateWithin(page, work, argument) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The page did not answer within ${EVALUATE_TIMEOUT_MS / 1000} s.`)), EVALUATE_TIMEOUT_MS);
  });
  return Promise.race([page.evaluate(work, argument), timeout]).finally(() => clearTimeout(timer));
}

function detectorFailures(report) {
  const failures = [];
  report.parity.forEach((parity, photo) => {
    if (parity.pairedFraction < MINIMUM_PAIRED_FRACTION) failures.push(`${report.label} photo ${photo}: only ${(parity.pairedFraction * 100).toFixed(2)} percent of CPU keypoints have a GPU keypoint within 0.5 px and 0.5 scale level (need ${MINIMUM_PAIRED_FRACTION * 100})`);
    if (parity.descriptorMedian > MAXIMUM_MEDIAN_DESCRIPTOR_DISTANCE) failures.push(`${report.label} photo ${photo}: median descriptor distance ${parity.descriptorMedian.toFixed(4)} is above ${MAXIMUM_MEDIAN_DESCRIPTOR_DISTANCE}`);
    if (parity.descriptorP95 > MAXIMUM_P95_DESCRIPTOR_DISTANCE) failures.push(`${report.label} photo ${photo}: 95th percentile descriptor distance ${parity.descriptorP95.toFixed(4)} is above ${MAXIMUM_P95_DESCRIPTOR_DISTANCE}`);
  });
  return failures;
}

function solveFailures(solve) {
  const failures = [];
  solve.cpu.errors.rotationErrors.forEach((cpuError, pair) => {
    const gpuError = solve.gpuWarm.errors.rotationErrors[pair];
    const difference = Math.abs(cpuError - gpuError);
    if (difference > MAXIMUM_ROTATION_ERROR_DIFFERENCE_DEGREES) failures.push(`rotation error of pair ${pair} differs by ${difference.toFixed(4)} deg between the CPU solve (${cpuError.toFixed(4)}) and the GPU solve (${gpuError.toFixed(4)}); the limit is ${MAXIMUM_ROTATION_ERROR_DIFFERENCE_DEGREES}`);
  });
  return failures;
}

const server = await startServer();
const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: GPU_ARGUMENTS });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.log(`[page error] ${error.message}`));
  page.on('console', message => console.log(`[page ${message.type()}] ${message.text()}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.ready === true);
  const failures = [];
  const summaries = [];
  if (PARTS.has('sweep')) {
    const result = await evaluateWithin(page, ([comparison, timing]) => window.runCheck(comparison, timing), [COMPARISON_SIZE, TIMING_SIZE]);
    console.log(JSON.stringify(result, null, 2));
    if (SOFTWARE_RENDERER.test(result.renderer)) throw new Error(`A software renderer ran the sweep (${result.renderer}); run on a machine with a real GPU.`);
    const matcher = await evaluateWithin(page, ([first, second]) => window.runMatcherCheck(first, second), [MATCHER_FIRST_COUNT, MATCHER_SECOND_COUNT]);
    console.log(JSON.stringify({ matcher }));
    failures.push(...verdictOf(result.sameFov, 'same FOV'), ...verdictOf(result.mixedFov, 'mixed FOV'));
    for (const direction of ['forward', 'backward']) {
      const { differentIndex, largestDistanceDifference } = matcher[direction];
      if (differentIndex > 0 || largestDistanceDifference > 0) failures.push(`camera-solve matcher ${direction}: ${differentIndex} nearest indices differ and distances differ by up to ${largestDistanceDifference}`);
    }
    const summaryOf = (label, comparison) => `${label} median depth difference ${comparison.medianDifferenceMm} mm (${comparison.both} pixels on both)`;
    summaries.push(`${result.renderer}, camera-solve matcher identical to the CPU one on ${MATCHER_FIRST_COUNT} x ${MATCHER_SECOND_COUNT} descriptors (GPU ${matcher.gpuMs.toFixed(0)} ms, CPU ${matcher.cpuMs.toFixed(0)} ms), ${summaryOf('same FOV', result.sameFov)}, ${summaryOf('mixed FOV', result.mixedFov)}, ${COMPARISON_SIZE} px sweep ${result.sameFov.gpuMs.toFixed(0)} ms (CPU ${result.sameFov.cpuMs.toFixed(0)} ms), three ${TIMING_SIZE} px photos ${result.timingMs.toFixed(0)} ms`);
  }
  if (PARTS.has('detector')) {
    for (const detectorCase of DETECTOR_CASES) {
      const measured = await evaluateWithin(page, ([width, height, options]) => window.runDetectorCheck(width, height, options), [detectorCase.width, detectorCase.height, detectorCase.options]);
      const report = { label: detectorCase.label, ...measured };
      console.log(JSON.stringify(report, null, 2));
      if (SOFTWARE_RENDERER.test(report.renderer)) throw new Error(`A software renderer ran the detector (${report.renderer}); run on a machine with a real GPU.`);
      failures.push(...detectorFailures(report));
      const paired = report.parity.map(parity => `${(parity.pairedFraction * 100).toFixed(1)} percent paired, descriptor median ${parity.descriptorMedian.toFixed(4)}`).join('; ');
      summaries.push(`${report.label}: ${paired}, GPU twice ${report.deterministic ? 'identical' : 'DIFFERENT'}`);
    }
  }
  if (PARTS.has('solve')) {
    const solve = await evaluateWithin(page, ([width, height, features]) => window.runSolveCheck(width, height, features), [...SOLVE_SIZE, SOLVE_FEATURES]);
    console.log(JSON.stringify(solve, null, 2));
    failures.push(...solveFailures(solve));
    summaries.push(`three ${SOLVE_SIZE.join(' x ')} photos solved: CPU ${solve.cpu.ms.toFixed(0)} ms, GPU session cold ${solve.gpuCold.ms.toFixed(0)} ms and warm ${solve.gpuWarm.ms.toFixed(0)} ms`);
  }
  if (PARTS.has('state')) {
    const state = await evaluateWithin(page, () => window.runStateCheck(), null);
    console.log(JSON.stringify(state));
    failures.push(...state.failures.map(failure => `host GL state changed: ${failure}`));
  }
  if (failures.length > 0) throw new Error(`The GPU results do not match the CPU reference: ${failures.join('; ')}.`);
  console.log(`ok: ${summaries.join('; ')}`);
} finally {
  await browser.close();
  server.close();
}
