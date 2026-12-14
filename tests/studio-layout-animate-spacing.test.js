import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { launchBrowser, openStudio, startDevServer } from '../scripts/studio-layout-audit.mjs';
import { probeAnimateSpacing } from '../scripts/studio-animate-spacing-audit.mjs';
import { probeFocusRings } from '../scripts/studio-focus-rings.mjs';

let sharedResourcesPromise = null;

async function getSharedResources(context) {
  if (!sharedResourcesPromise) {
    sharedResourcesPromise = (async () => {
      const server = await startDevServer();
      try {
        return { server, browser: await launchBrowser() };
      } catch (error) {
        server.stop();
        throw error;
      }
    })();
  }
  try {
    return await sharedResourcesPromise;
  } catch (error) {
    context.skip(`Chrome or the dev server did not start: ${String(error.message).split('\n')[0]}`);
    return null;
  }
}

after(async () => {
  if (!sharedResourcesPromise) return;
  const resources = await sharedResourcesPromise.catch(() => null);
  await resources?.browser.close();
  resources?.server.stop();
});

async function measureAnimate(context, { width, height, drawerOpen, extraCss = '', withFocusRings = false }) {
  const resources = await getSharedResources(context);
  if (!resources) return null;
  const { context: pageContext, page } = await openStudio(resources.browser, resources.server.origin, 'dark', extraCss, { viewport: { width, height } });
  try {
    const problems = await probeAnimateSpacing(page, { drawerOpen });
    const rings = withFocusRings ? await probeFocusRings(page) : null;
    return { problems, rings };
  } finally {
    await pageContext.close();
  }
}

for (const [width, height] of [[1440, 900], [1024, 768]]) {
  for (const drawerOpen of [false, true]) {
    test(`the Animate dock${drawerOpen ? ' and its open drawer sit' : ' sits'} on the spacing scale at ${width}x${height}`, { timeout: 240000 }, async context => {
      const result = await measureAnimate(context, { width, height, drawerOpen });
      if (result) assert.deepEqual(result.problems, []);
    });
  }
}

test('the audit catches a header gap off the scale and cards of unequal height in the drawer', { timeout: 240000 }, async context => {
  const headerGap = await measureAnimate(context, { width: 1440, height: 900, drawerOpen: false, extraCss: '.crucible-studio-timeline-header { gap: 35px; }' });
  if (headerGap) assert.ok(headerGap.problems.some(problem => /header: .* 35 px, the scale says 12/.test(problem)), headerGap.problems.join('\n'));
  const ragged = await measureAnimate(context, { width: 1440, height: 900, drawerOpen: true, extraCss: '.crucible-studio-motion-drawer { align-items: start; }' });
  if (ragged) assert.ok(ragged.problems.some(problem => /ragged/.test(problem)), ragged.problems.join('\n'));
});

test('the dock header and the open drawer draw whole focus rings at 1024x768', { timeout: 240000 }, async context => {
  const result = await measureAnimate(context, { width: 1024, height: 768, drawerOpen: true, withFocusRings: true });
  if (!result) return;
  const dockProblems = result.rings.problems.filter(problem => /timeline|motion|anim/i.test(problem));
  assert.deepEqual(dockProblems, []);
});
