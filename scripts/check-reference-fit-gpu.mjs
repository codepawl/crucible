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
const SERVED_PREFIXES = ['/packages/reference-fit/', '/tests/helpers/reference-fit-synthetic.mjs'];

const PAGE = `<!doctype html><meta charset="utf-8"><title>reference-fit gpu</title><script type="module">
import { createDepthSweepGl, createGpuMatcher, nearestBothWays, sweepDepthCpu } from '/packages/reference-fit/index.mjs';
import { buildTexturedPlaneScene } from '/tests/helpers/reference-fit-synthetic.mjs';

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

const server = await startServer();
const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: GPU_ARGUMENTS });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.log(`[page error] ${error.message}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.ready === true);
  const result = await page.evaluate(([comparison, timing]) => window.runCheck(comparison, timing), [COMPARISON_SIZE, TIMING_SIZE]);
  console.log(JSON.stringify(result, null, 2));
  if (SOFTWARE_RENDERER.test(result.renderer)) throw new Error(`A software renderer ran the sweep (${result.renderer}); run on a machine with a real GPU.`);
  const matcher = await page.evaluate(([first, second]) => window.runMatcherCheck(first, second), [MATCHER_FIRST_COUNT, MATCHER_SECOND_COUNT]);
  console.log(JSON.stringify({ matcher }));
  const failures = [...verdictOf(result.sameFov, 'same FOV'), ...verdictOf(result.mixedFov, 'mixed FOV')];
  for (const direction of ['forward', 'backward']) {
    const { differentIndex, largestDistanceDifference } = matcher[direction];
    if (differentIndex > 0 || largestDistanceDifference > 0) failures.push(`camera-solve matcher ${direction}: ${differentIndex} nearest indices differ and distances differ by up to ${largestDistanceDifference}`);
  }
  if (failures.length > 0) throw new Error(`The GPU results do not match the CPU reference: ${failures.join('; ')}.`);
  const summaryOf = (label, comparison) => `${label} median depth difference ${comparison.medianDifferenceMm} mm (${comparison.both} pixels on both)`;
  console.log(`ok: ${result.renderer}, camera-solve matcher identical to the CPU one on ${MATCHER_FIRST_COUNT} x ${MATCHER_SECOND_COUNT} descriptors (GPU ${matcher.gpuMs.toFixed(0)} ms, CPU ${matcher.cpuMs.toFixed(0)} ms), ${summaryOf('same FOV', result.sameFov)}, ${summaryOf('mixed FOV', result.mixedFov)}, ${COMPARISON_SIZE} px sweep ${result.sameFov.gpuMs.toFixed(0)} ms (CPU ${result.sameFov.cpuMs.toFixed(0)} ms), three ${TIMING_SIZE} px photos ${result.timingMs.toFixed(0)} ms`);
} finally {
  await browser.close();
  server.close();
}
