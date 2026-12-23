// Starts the Vite dev server and headless Chrome for the tests that need a real WebGL context.
import { spawn } from 'node:child_process';
import { freePort } from './free-port.js';

const CHROME_ARGUMENTS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--disable-audio-output'];

async function startServer(port, serverLog) {
  const server = spawn(process.execPath, ['tests/helpers/vite-dev-server.mjs', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (data) => serverLog.push(data.toString()));
  server.stderr.on('data', (data) => serverLog.push(data.toString()));
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The dev server did not start.')), 30000);
    server.stdout.on('data', (data) => {
      if (/ready in/.test(data.toString())) {
        clearTimeout(timeout);
        resolve();
      }
    });
    server.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`The dev server exited ${code}.\n${serverLog.join('').trim()}`));
    });
  });
  return server;
}

const WARM_UP_ENTRY = '/src/renderer.js';
const WARM_UP_MODULE_LIMIT = 600;
const WARM_UP_TIMEOUT_MS = 60000;
const WARM_UP_WALK_LIMIT = 4;
const WARM_UP_REQUEST_TIMEOUT_MS = 20000;
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\/[^"']+)["']/g;

// A request the server never answers must fail by itself, with the path in the message, instead of hanging the test file.
async function fetchModule(origin, path) {
  try {
    const response = await fetch(origin + path, { signal: AbortSignal.timeout(WARM_UP_REQUEST_TIMEOUT_MS) });
    const text = await response.text();
    return { status: response.status, text };
  } catch (error) {
    throw new Error(`The dev server did not answer for ${path} while warming up: ${error.message}`);
  }
}

// "Ready in" only means the port is open. Vite transforms each module on its first request and, when a request meets a
// dependency its start-up scan missed, optimises it and reloads the page, which drops the module requests then in flight: the page
// saw "Failed to fetch dynamically imported module" on a loaded runner (#3752). Walking the entry's import graph from Node does
// that first-request work, and the optimiser pass it may trigger, before any page exists; a request for the entry that
// answers 200 only after the walk means the optimiser is idle.
const OUTDATED_DEPENDENCY_STATUS = 504;

// One walk of the entry's import graph. It returns false when the server answers 504: Vite answers that for a dependency
// URL whose hash went stale because the optimiser ran again during the walk, and only a fresh walk from the entry learns
// the new URLs.
async function walkModules(origin, deadline, requestModule) {
  const seen = new Set([WARM_UP_ENTRY]);
  const queue = [WARM_UP_ENTRY];
  while (queue.length > 0 && seen.size <= WARM_UP_MODULE_LIMIT) {
    const batch = queue.splice(0, 16);
    const results = await Promise.all(batch.map((path) => requestModule(origin, path)));
    if (results.some((result) => result.status === OUTDATED_DEPENDENCY_STATUS)) return false;
    results.forEach((result, index) => {
      if (result.status !== 200) throw new Error(`The dev server answered ${result.status} for ${batch[index]} while warming up.`);
      for (const [, specifier] of result.text.matchAll(IMPORT_SPECIFIER)) {
        if (specifier.startsWith('//') || seen.has(specifier)) continue;
        seen.add(specifier);
        queue.push(specifier);
      }
    });
    if (Date.now() > deadline) throw new Error(`Warming up the dev server took over ${WARM_UP_TIMEOUT_MS} ms.`);
  }
  return true;
}

export async function warmUpModules(port, requestModule = fetchModule) {
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + WARM_UP_TIMEOUT_MS;
  let walked = false;
  for (let attempt = 0; attempt < WARM_UP_WALK_LIMIT && !walked; attempt++) {
    walked = await walkModules(origin, deadline, requestModule);
  }
  if (!walked) throw new Error(`The dev server kept answering ${OUTDATED_DEPENDENCY_STATUS} (a dependency optimised again) through ${WARM_UP_WALK_LIMIT} warm-up walks.`);
  const { status } = await requestModule(origin, WARM_UP_ENTRY);
  if (status !== 200) throw new Error(`The dev server answered ${status} for ${WARM_UP_ENTRY} after warming up.`);
}

// Playwright's own browser download is not installed on CI, so fall back to the Google Chrome the runner already has.
export async function launchChrome(chromium) {
  try {
    return await chromium.launch({ headless: true, args: CHROME_ARGUMENTS });
  } catch {
    return chromium.launch({ headless: true, channel: 'chrome', args: CHROME_ARGUMENTS });
  }
}

// Where Chrome or playwright is missing a test skips on a developer machine and fails on CI, where Chrome is required.
export function skipOrThrow(testContext, message) {
  if (process.env.CI) throw new Error(message);
  testContext.skip(message);
}

// What the browser saw go wrong (a failed or rejected request, a console error), so a failure that only shows as "Failed to fetch" names the request behind it.
function watchPageProblems(page) {
  const problems = [];
  page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`response ${response.status()}: ${response.url()}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  return problems;
}

// The tests import /src modules into a blank page of the dev server's origin. The home page would start the live hero, whose
// world load keeps a software renderer (SwiftShader on CI) busy for minutes beside the code under test (#2684, #2686).
export const BLANK_PAGE_PATH = '/__test-page.html';
const BLANK_PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
};

/** Opens a blank page of the dev server's origin, with its isolation headers, so `/src` modules import without the site's page scripts. */
export async function openBlankPage(page, port) {
  const address = `http://127.0.0.1:${port}${BLANK_PAGE_PATH}`;
  await page.route(address, (route) => route.fulfill({ status: 200, headers: BLANK_PAGE_HEADERS, body: '<!doctype html><title>Test page</title>' }));
  await page.goto(address);
}

/**
 * Runs `body(page)` on a blank page of the dev server in headless Chrome and cleans up.
 * Where Chrome or playwright is missing the test skips on a developer machine and fails on CI, where Chrome is required.
 */
export async function withDevServerPage(testContext, body) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    skipOrThrow(testContext, 'playwright is not installed');
    return;
  }
  const port = await freePort();
  const serverLog = [];
  const server = await startServer(port, serverLog);
  let browser;
  try {
    await warmUpModules(port);
    try {
      browser = await launchChrome(chromium);
    } catch (error) {
      skipOrThrow(testContext, `Chrome did not start: ${error.message.split('\n')[0]}`);
      return;
    }
    const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
    const pageProblems = watchPageProblems(page);
    await openBlankPage(page, port);
    try {
      await body(page);
    } catch (error) {
      error.message += `\nDev server output:\n${serverLog.join('').trim()}\nPage problems:\n${pageProblems.join('\n')}`;
      throw error;
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}
