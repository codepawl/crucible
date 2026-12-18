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
const MAXIMUM_MEDIAN_DEPTH_DIFFERENCE_MM = 0.05;
const MINIMUM_AGREEING_FRACTION = 0.98;
const SERVED_PREFIXES = ['/packages/reference-fit/', '/tests/helpers/reference-fit-synthetic.mjs'];

const PAGE = `<!doctype html><meta charset="utf-8"><title>reference-fit gpu</title><script type="module">
import { createDepthSweepGl, sweepDepthCpu } from '/packages/reference-fit/index.mjs';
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
  const failures = [...verdictOf(result.sameFov, 'same FOV'), ...verdictOf(result.mixedFov, 'mixed FOV')];
  if (failures.length > 0) throw new Error(`The GPU sweep does not match sweepDepthCpu: ${failures.join('; ')}.`);
  const summaryOf = (label, comparison) => `${label} median depth difference ${comparison.medianDifferenceMm} mm (${comparison.both} pixels on both)`;
  console.log(`ok: ${result.renderer}, ${summaryOf('same FOV', result.sameFov)}, ${summaryOf('mixed FOV', result.mixedFov)}, ${COMPARISON_SIZE} px sweep ${result.sameFov.gpuMs.toFixed(0)} ms (CPU ${result.sameFov.cpuMs.toFixed(0)} ms), three ${TIMING_SIZE} px photos ${result.timingMs.toFixed(0)} ms`);
} finally {
  await browser.close();
  server.close();
}
