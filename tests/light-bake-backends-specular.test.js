// The two light bake backends against each other (issue #412): a surface with a specular lobe is where they differ on purpose (the GPU
// kernel follows the lobe, the CPU gatherer treats every part as Lambertian), and this test pins the size of that gap.
// Exercises src/light-bake-gpu.js and src/geometry.js in headless Chrome (SwiftShader, no GPU), and skips when Chrome cannot start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freePort } from './helpers/free-port.js';
import { launchChrome, skipOrThrow, openBlankPage } from './helpers/dev-server-browser.js';
import { startServer, bakeRoomOnBothBackends } from './helpers/light-bake-backends.js';

// Measured 2026-11-04 on an RTX 3060, a closed 8 m room with one lamp, 512 samples, 3 bounces: default ior 1.5 gave 1.029,
// and 1.048 with a glossy floor. This test's smaller room on SwiftShader (256 samples) gave 1.0766 for a glossy dielectric.
const SPECULAR_GAP_AT_LEAST = 0.015;

async function withPage(context, run) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    skipOrThrow(context, 'playwright is not installed');
    return;
  }
  const port = await freePort();
  const server = await startServer(port);
  let browser;
  try {
    try {
      browser = await launchChrome(chromium);
    } catch (error) {
      skipOrThrow(context, `Chrome did not start: ${error.message.split('\n')[0]}`);
      return;
    }
    const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
    page.setDefaultTimeout(0);
    await openBlankPage(page, port);
    await run(material => page.evaluate(bakeRoomOnBothBackends, material));
  } finally {
    await browser?.close();
    server.kill();
  }
}

test('a specular lobe makes the GPU bake brighter than the CPU one, which has none', { timeout: 600000 }, async (context) => {
  await withPage(context, async (ratioFor) => {
    const ratio = await ratioFor({ roughness: 0.25, ior: 1.5 });
    console.log(JSON.stringify({ glossyGpuToCpu: ratio }));
    assert.ok(ratio - 1 > SPECULAR_GAP_AT_LEAST, `GPU light is ${ratio} times the CPU light`);
  });
});
