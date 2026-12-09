// The two light bake backends against each other (issue #412): on a room whose surfaces are diffuse only, the CPU gatherer and the
// GPU kernel must bring the same light to the texels.
// Exercises src/light-bake-gpu.js and src/geometry.js in headless Chrome (SwiftShader, no GPU), and skips when Chrome cannot start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freePort } from './helpers/free-port.js';
import { launchChrome, skipOrThrow, openBlankPage } from './helpers/dev-server-browser.js';
import { startServer, bakeRoomOnBothBackends } from './helpers/light-bake-backends.js';

// Measured 2026-11-04 on an RTX 3060, a closed 8 m room with one lamp, 512 samples, 3 bounces: diffuse-only surfaces (ior 1)
// gave a GPU to CPU light ratio of 1.0034 on the floor, 1.0014 on the ceiling and 1.008 to 1.011 on the walls (0.6 percent over
// the room). This test's smaller room on SwiftShader (256 samples) gave 1.0046 for diffuse surfaces.
const DIFFUSE_AGREEMENT = 0.01;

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

test('on a room of diffuse surfaces the CPU and GPU bakes bring the same light', { timeout: 600000 }, async (context) => {
  await withPage(context, async (ratioFor) => {
    const ratio = await ratioFor({ roughness: 1, ior: 1 });
    console.log(JSON.stringify({ diffuseGpuToCpu: ratio }));
    assert.ok(Math.abs(ratio - 1) < DIFFUSE_AGREEMENT, `GPU light is ${ratio} times the CPU light`);
  });
});
