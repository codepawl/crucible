// node scripts/check-reference-fit-gpu.mjs
// Runs the GPU paths of packages/reference-fit (WebGL2 and WebGPU compute) in headless Chrome on a real GPU and compares them with
// the CPU: the depth sweep on a synthetic textured plane (tests/helpers/reference-fit-synthetic.mjs), the exact matcher, the
// difference-of-Gaussians detector and the whole camera solve on a synthetic three-photo scene, the host's GL state, and the device
// handling of createReferenceFitGpu (a passed-in GPUDevice is reused and kept, "auto" picks WebGPU and falls back to WebGL2, a lost
// device throws). It refuses a software renderer. CHROME_PATH picks the browser, CHECK_BACKENDS (default "webgl2,webgpu") and
// CHECK_PARTS (default "sweep,detector,solve,state,device") pick what runs.
// Two sweep scenes run: one with the same field of view for all three cameras and one where the reference camera's differs from the others.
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
import { createGpuMatcher, createReferenceFitGpu, nearestBothWays, solveCamerasFromPhotos, sweepDepthCpu } from '/packages/reference-fit/index.mjs';
import { detectDog } from '/packages/reference-fit/src/camera-solve/dog-features.mjs';
import { buildTexturedPlaneScene } from '/tests/helpers/reference-fit-synthetic.mjs';
import { arcCameras, relativePoseErrors, renderTexturedScene } from '/tests/helpers/reference-fit-photo-scene.mjs';

const openSession = (backend, canvas) => createReferenceFitGpu(backend === 'webgl2' ? canvas : undefined, { backend });
const cached = new Map();
const once = (key, make) => {
  if (!cached.has(key)) cached.set(key, make());
  return cached.get(key);
};

function optionsOf(scene) {
  return { images: scene.images, masks: scene.masks, cameras: scene.cameras, priorDepths: scene.priorDepths, size: scene.size, metresPerUnit: 1, searchMm: 25, window: 9 };
}

async function compareWithCpu(session, scene, key) {
  const cpuStarted = performance.now();
  const cpu = once('sweep-' + key, () => sweepDepthCpu(optionsOf(scene)));
  const cpuMs = performance.now() - cpuStarted;
  const gpuStarted = performance.now();
  const gpu = await session.depthSweep(optionsOf(scene));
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
window.runCheck = async (comparisonSize, timingSize, backend) => {
  const session = await openSession(backend, document.createElement('canvas'));
  try {
    const sameFov = await compareWithCpu(session, buildTexturedPlaneScene({ size: comparisonSize }), 'same' + comparisonSize);
    const mixedFov = await compareWithCpu(session, buildTexturedPlaneScene({ size: comparisonSize, fovs: [24, 34, 30] }), 'mixed' + comparisonSize);
    const timingScene = buildTexturedPlaneScene({ size: timingSize });
    await session.depthSweep(optionsOf(timingScene));
    const timingStarted = performance.now();
    await session.depthSweep(optionsOf(timingScene));
    const timingMs = performance.now() - timingStarted;
    return { backend: session.backend, renderer: session.renderer, timingMs, sameFov, mixedFov };
  } finally {
    session.dispose();
  }
};
// The exact matcher of the camera solve on random byte descriptors: the nearest index and both distances must equal the CPU matcher's.
window.runMatcherCheck = async (firstCount, secondCount, backend) => {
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
  const cpu = once('matcher', () => nearestBothWays(first, firstCount, second, secondCount));
  const cpuMs = performance.now() - cpuStarted;
  const session = await openSession(backend, document.createElement('canvas'));
  try {
    await session.match(first, 8, second, 8);
    const gpuStarted = performance.now();
    const gpu = await session.match(first, firstCount, second, secondCount);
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
    const standalone = backend === 'webgl2' ? await createGpuMatcher(document.createElement('canvas'))(first, firstCount, second, secondCount) : null;
    return { cpuMs, gpuMs, forward: compare(cpu.forward, gpu.forward), backward: compare(cpu.backward, gpu.backward), standaloneForward: standalone ? compare(cpu.forward, standalone.forward) : null };
  } finally {
    session.dispose();
  }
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

window.runDetectorCheck = async (width, height, options, backend) => {
  const { scene } = sceneOf(width, height);
  const created = performance.now();
  const session = await openSession(backend, document.createElement('canvas'));
  await session.ready;
  const sessionMs = performance.now() - created;
  try {
    const cpuTimes = [];
    const gpuColdTimes = [];
    const gpuWarmTimes = [];
    const cpuResults = [];
    const gpuResults = [];
    for (const [index, photo] of scene.photos.entries()) {
      const cpuStarted = performance.now();
      cpuResults.push(once('detect-' + width + 'x' + height + '-' + index, () => detectDog(photo, options)));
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
      backend: session.backend, renderer: session.renderer, sessionMs, width, height,
      cpuMs: cpuTimes, gpuColdMs: gpuColdTimes, gpuWarmMs: gpuWarmTimes, gpuStages: stages,
      parity: gpuResults.map((gpu, index) => pairKeypoints(cpuResults[index], gpu)),
      deterministic: again.every((result, index) => identical(result, gpuResults[index])),
    };
  } finally {
    session.dispose();
  }
};

// The whole camera solve on three photos with and without the session; rotation errors against the cameras that rendered them.
window.runSolveCheck = async (width, height, maximumFeatures, backend) => {
  const { scene, cameras } = sceneOf(width, height);
  const solve = async (extra) => {
    const started = performance.now();
    const result = await solveCamerasFromPhotos(scene.photos, scene.masks, scene.intrinsics, { maximumFeatures, ...extra });
    return { ms: performance.now() - started, device: result.device, errors: relativePoseErrors(result.pose, cameras), flagged: result.pose.flagged, featureCounts: result.featureCounts, matchCounts: result.matchCounts };
  };
  const cpu = await once('solve-cpu', () => solve({}));
  const created = performance.now();
  const session = await openSession(backend, document.createElement('canvas'));
  try {
    const gpuCold = await solve({ gpu: session });
    const coldWithCreateMs = performance.now() - created;
    const gpuWarm = await solve({ gpu: session });
    const gpuSecond = await solve({ gpu: session });
    return { backend: session.backend, cpu, gpuCold, gpuWarm, coldWithCreateMs, deterministicSolve: JSON.stringify(gpuWarm.errors) === JSON.stringify(gpuSecond.errors) };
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
  const borrowed = await createReferenceFitGpu({ backend: 'webgl2', glContext: gl, gpuDevice: null });
  if (borrowed.backend !== 'webgl2') throw new Error('The WebGL2 handle must keep its context.');
  borrowed.dispose();
  const session = await createReferenceFitGpu(gl, { backend: 'webgl2' });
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

// Device handling of createReferenceFitGpu: a passed-in GPUDevice is reused and never destroyed, "auto" takes WebGPU and falls back to
// WebGL2 when navigator.gpu is hidden, forced backends say what is missing, a lost device throws a clear error, and the solve reports its device.
window.runDeviceCheck = async () => {
  const failures = [];
  const expect = (condition, message) => { if (!condition) failures.push(message); };
  const rejection = async (work) => { try { await work(); return null; } catch (error) { return error.message; } };
  const hideGpu = () => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
  const showGpu = () => { delete navigator.gpu; };
  const { scene } = sceneOf(480, 360);
  const small = { maximumFeatures: 200 };
  const report = {};

  const requested = [];
  const originalRequestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = function (...parameters) {
    requested.push(1);
    return originalRequestDevice.apply(this, parameters);
  };
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter.requestDevice();
    let lostInfo = null;
    device.lost.then((info) => { lostInfo = info; });
    requested.length = 0;
    const first = await createReferenceFitGpu(device, { backend: 'auto' });
    expect(first?.backend === 'webgpu', 'auto with a GPUDevice gave backend ' + first?.backend);
    const found = await first.detect(scene.photos[0], small);
    first.dispose();
    const borrowed = await createReferenceFitGpu({ backend: 'webgpu', gpuDevice: device, glContext: null });
    await borrowed.detect(scene.photos[0], small);
    borrowed.dispose();
    const second = await createReferenceFitGpu(device, { backend: 'webgpu' });
    const other = await second.detect(scene.photos[1], small);
    await second.match(found.descriptors, found.keypoints.length, other.descriptors, other.keypoints.length);
    second.dispose();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested.length === 0, 'a session on a passed-in device asked the browser for ' + requested.length + ' other devices');
    expect(lostInfo === null, 'dispose destroyed the passed-in device: ' + JSON.stringify(lostInfo && { reason: lostInfo.reason, message: lostInfo.message }));
    const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, new Uint32Array(4));
    await device.queue.onSubmittedWorkDone();
    buffer.destroy();
    report.passedDeviceReused = requested.length === 0 && lostInfo === null;
    device.destroy();

    const autoSession = await createReferenceFitGpu(undefined, { backend: 'auto' });
    report.autoBackend = autoSession?.backend ?? null;
    report.autoRenderer = autoSession?.renderer ?? null;
    expect(autoSession?.backend === 'webgpu', 'auto without a target gave ' + autoSession?.backend);
    const ownedRequests = requested.length;
    autoSession?.dispose();
    expect(ownedRequests === 1, 'auto without a target asked for ' + ownedRequests + ' devices (wanted 1)');
    const solvedAuto = await solveCamerasFromPhotos(scene.photos, scene.masks, scene.intrinsics, { maximumFeatures: 800, gpu: 'auto' });
    report.solveAutoDevice = solvedAuto.device;
    expect(solvedAuto.device === 'webgpu', 'solve with gpu auto ran on ' + solvedAuto.device);

    hideGpu();
    const fallbackReasons = [];
    const fallback = await createReferenceFitGpu(undefined, { backend: 'auto', onFallback: (backend, error) => fallbackReasons.push(backend + ': ' + error.message) });
    report.hiddenGpuBackend = fallback?.backend ?? null;
    report.hiddenGpuFallbackReasons = fallbackReasons;
    expect(fallback?.backend === 'webgl2', 'auto with navigator.gpu hidden gave ' + fallback?.backend);
    expect(fallbackReasons.length === 1 && /navigator\.gpu is not available/.test(fallbackReasons[0]), 'onFallback said ' + JSON.stringify(fallbackReasons));
    fallback?.dispose();
    const solvedFallback = await solveCamerasFromPhotos(scene.photos, scene.masks, scene.intrinsics, { maximumFeatures: 800, gpu: 'auto' });
    report.solveFallbackDevice = solvedFallback.device;
    expect(solvedFallback.device === 'webgl2', 'solve with gpu auto and navigator.gpu hidden ran on ' + solvedFallback.device);
    const forcedMessage = await rejection(() => createReferenceFitGpu(undefined, { backend: 'webgpu' }));
    expect(/navigator\.gpu is not available/.test(forcedMessage ?? ''), 'forced webgpu without navigator.gpu said ' + forcedMessage);
    showGpu();
    expect(await createReferenceFitGpu(undefined, { backend: 'cpu' }) === null, 'backend cpu did not give null');

    const ownDevice = await (await navigator.gpu.requestAdapter()).requestDevice();
    const doomed = await createReferenceFitGpu(ownDevice, { backend: 'webgpu' });
    ownDevice.destroy();
    await ownDevice.lost;
    const lostMessage = await rejection(() => doomed.detect(scene.photos[0], small));
    report.lostMessage = lostMessage;
    expect(/was lost .*create a new session/.test(lostMessage ?? ''), 'a lost device said ' + lostMessage);
    doomed.dispose();
  } finally {
    showGpu();
    GPUAdapter.prototype.requestDevice = originalRequestDevice;
  }
  return { failures, report };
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

const PARTS = new Set((process.env.CHECK_PARTS ?? 'sweep,detector,solve,state,device').split(','));
const BACKENDS = (process.env.CHECK_BACKENDS ?? 'webgl2,webgpu').split(',');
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
    const label = `${report.backend} ${report.label} photo ${photo}`;
    if (parity.pairedFraction < MINIMUM_PAIRED_FRACTION) failures.push(`${label}: only ${(parity.pairedFraction * 100).toFixed(2)} percent of CPU keypoints have a GPU keypoint within 0.5 px and 0.5 scale level (need ${MINIMUM_PAIRED_FRACTION * 100})`);
    if (parity.descriptorMedian > MAXIMUM_MEDIAN_DESCRIPTOR_DISTANCE) failures.push(`${label}: median descriptor distance ${parity.descriptorMedian.toFixed(4)} is above ${MAXIMUM_MEDIAN_DESCRIPTOR_DISTANCE}`);
    if (parity.descriptorP95 > MAXIMUM_P95_DESCRIPTOR_DISTANCE) failures.push(`${label}: 95th percentile descriptor distance ${parity.descriptorP95.toFixed(4)} is above ${MAXIMUM_P95_DESCRIPTOR_DISTANCE}`);
  });
  if (!report.deterministic) failures.push(`${report.backend} ${report.label}: two runs on the same photos gave different keypoints or descriptors`);
  return failures;
}

function solveFailures(solve) {
  const failures = [];
  solve.cpu.errors.rotationErrors.forEach((cpuError, pair) => {
    const gpuError = solve.gpuWarm.errors.rotationErrors[pair];
    const difference = Math.abs(cpuError - gpuError);
    if (difference > MAXIMUM_ROTATION_ERROR_DIFFERENCE_DEGREES) failures.push(`${solve.backend} rotation error of pair ${pair} differs by ${difference.toFixed(4)} deg between the CPU solve (${cpuError.toFixed(4)}) and the GPU solve (${gpuError.toFixed(4)}); the limit is ${MAXIMUM_ROTATION_ERROR_DIFFERENCE_DEGREES}`);
  });
  if (!solve.deterministicSolve) failures.push(`${solve.backend}: two warm solves gave different rotation errors`);
  return failures;
}

const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const timingRows = [];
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
  const requireHardware = (backend, renderer) => {
    if (SOFTWARE_RENDERER.test(renderer)) throw new Error(`A software renderer ran the ${backend} check (${renderer}); run on a machine with a real GPU.`);
  };
  for (const backend of BACKENDS) {
    if (PARTS.has('sweep')) {
      const result = await evaluateWithin(page, ([comparison, timing, name]) => window.runCheck(comparison, timing, name), [COMPARISON_SIZE, TIMING_SIZE, backend]);
      console.log(JSON.stringify(result, null, 2));
      requireHardware(backend, result.renderer);
      const matcher = await evaluateWithin(page, ([first, second, name]) => window.runMatcherCheck(first, second, name), [MATCHER_FIRST_COUNT, MATCHER_SECOND_COUNT, backend]);
      console.log(JSON.stringify({ backend, matcher }));
      failures.push(...verdictOf(result.sameFov, `${backend} same FOV`), ...verdictOf(result.mixedFov, `${backend} mixed FOV`));
      for (const direction of ['forward', 'backward']) {
        const { differentIndex, largestDistanceDifference } = matcher[direction];
        if (differentIndex > 0 || largestDistanceDifference > 0) failures.push(`${backend} camera-solve matcher ${direction}: ${differentIndex} nearest indices differ and distances differ by up to ${largestDistanceDifference}`);
      }
      if (matcher.standaloneForward && (matcher.standaloneForward.differentIndex > 0 || matcher.standaloneForward.largestDistanceDifference > 0)) failures.push('createGpuMatcher differs from the CPU matcher');
      const summaryOf = (label, comparison) => `${label} median depth difference ${comparison.medianDifferenceMm} mm (${comparison.both} pixels on both)`;
      summaries.push(`${backend} on ${result.renderer}: matcher identical to the CPU one on ${MATCHER_FIRST_COUNT} x ${MATCHER_SECOND_COUNT} descriptors (GPU ${matcher.gpuMs.toFixed(0)} ms, CPU ${matcher.cpuMs.toFixed(0)} ms), ${summaryOf('same FOV', result.sameFov)}, ${summaryOf('mixed FOV', result.mixedFov)}, ${COMPARISON_SIZE} px sweep ${result.sameFov.gpuMs.toFixed(0)} ms (CPU ${result.sameFov.cpuMs.toFixed(0)} ms), three ${TIMING_SIZE} px photos ${result.timingMs.toFixed(0)} ms`);
    }
    if (PARTS.has('detector')) {
      for (const detectorCase of DETECTOR_CASES) {
        const measured = await evaluateWithin(page, ([width, height, options, name]) => window.runDetectorCheck(width, height, options, name), [detectorCase.width, detectorCase.height, detectorCase.options, backend]);
        const report = { label: detectorCase.label, ...measured };
        console.log(JSON.stringify(report, null, 2));
        requireHardware(backend, report.renderer);
        failures.push(...detectorFailures(report));
        const paired = report.parity.map(parity => `${(parity.pairedFraction * 100).toFixed(1)} percent paired, descriptor median ${parity.descriptorMedian.toFixed(4)}`).join('; ');
        summaries.push(`${backend} ${report.label}: ${paired}, GPU twice ${report.deterministic ? 'identical' : 'DIFFERENT'}`);
        if (detectorCase.width === SOLVE_SIZE[0]) {
          timingRows.push({ backend, cpuDetectorMs: average(report.cpuMs), coldDetectorMs: average(report.gpuColdMs), warmDetectorMs: average(report.gpuWarmMs), sessionMs: report.sessionMs });
        }
      }
    }
    if (PARTS.has('solve')) {
      const solve = await evaluateWithin(page, ([width, height, features, name]) => window.runSolveCheck(width, height, features, name), [...SOLVE_SIZE, SOLVE_FEATURES, backend]);
      console.log(JSON.stringify(solve, null, 2));
      failures.push(...solveFailures(solve));
      if (solve.gpuWarm.device !== backend) failures.push(`${backend}: the solve reported device ${solve.gpuWarm.device}`);
      summaries.push(`${backend}: three ${SOLVE_SIZE.join(' x ')} photos solved: CPU ${solve.cpu.ms.toFixed(0)} ms, GPU session cold ${solve.gpuCold.ms.toFixed(0)} ms (${solve.coldWithCreateMs.toFixed(0)} ms with the session) and warm ${solve.gpuWarm.ms.toFixed(0)} ms`);
      const row = timingRows.find(entry => entry.backend === backend) ?? { backend };
      Object.assign(row, { cpuSolveMs: solve.cpu.ms, coldSolveMs: solve.gpuCold.ms, warmSolveMs: solve.gpuWarm.ms });
      if (!timingRows.includes(row)) timingRows.push(row);
    }
  }
  if (PARTS.has('state') && BACKENDS.includes('webgl2')) {
    const state = await evaluateWithin(page, () => window.runStateCheck(), null);
    console.log(JSON.stringify(state));
    failures.push(...state.failures.map(failure => `host GL state changed: ${failure}`));
  }
  if (PARTS.has('device') && BACKENDS.includes('webgpu')) {
    const device = await evaluateWithin(page, () => window.runDeviceCheck(), null);
    console.log(JSON.stringify(device, null, 2));
    failures.push(...device.failures.map(failure => `device handling: ${failure}`));
    summaries.push(`device handling: passed-in device reused ${device.report.passedDeviceReused}, auto gave ${device.report.autoBackend}, ${device.report.hiddenGpuBackend} with navigator.gpu hidden, solve device ${device.report.solveAutoDevice} / ${device.report.solveFallbackDevice}`);
  }
  console.log('timings (milliseconds per photo for the detector, per solve for the solve):');
  console.log(JSON.stringify(timingRows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === 'number' ? Math.round(value) : value])))));
  if (failures.length > 0) throw new Error(`The GPU results do not match the CPU reference: ${failures.join('; ')}.`);
  console.log(`ok: ${summaries.join('; ')}`);
} finally {
  await browser.close();
  server.close();
}
