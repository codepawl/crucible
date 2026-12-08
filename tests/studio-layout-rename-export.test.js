import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { launchBrowser, openStudio, runAudit, startDevServer, summarize } from '../scripts/studio-layout-audit.mjs';

let sharedResourcesPromise = null;

async function getSharedResources(context) {
  if (!sharedResourcesPromise) {
    sharedResourcesPromise = (async () => {
      const server = await startDevServer();
      try {
        const browser = await launchBrowser();
        return { server, browser };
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

test('the top bar with the scene name editor open, with an error and with a 60 character name passes the layout audit and overlaps nothing at 1280, 921, 919 and 720 px in both themes (#3344)', { timeout: 420000 }, async context => {
  const resources = await getSharedResources(context);
  if (!resources) return;
  const screens = await runAudit({ origin: resources.server.origin, browser: resources.browser, only: 'rename' });
  const expected = [];
  for (const theme of ['dark', 'light']) {
    for (const width of [1280, 921, 919, 720]) {
      for (const kind of ['editing', 'error', 'long', 'long error']) expected.push(`rename ${kind} ${width} (${theme})`);
    }
  }
  assert.deepEqual(screens.map(screen => screen.name).sort(), expected.sort());
  assert.deepEqual(summarize(screens).findings.map(finding => finding.message), []);
  const overlaps = screens.flatMap(screen => (screen.overlaps ?? []).map(problem => `${screen.name}: ${problem}`));
  assert.deepEqual(overlaps, [], 'the name and its reason overlap nothing in the top bar');
});

test('the Export workspace, before and after its actions, passes the layout audit at 1280 and 720 pixels in both themes (#3343)', { timeout: 240000 }, async context => {
  const resources = await getSharedResources(context);
  if (!resources) return;
  const screens = await runAudit({ origin: resources.server.origin, browser: resources.browser, only: 'export' });
  assert.deepEqual(screens.map(screen => screen.name).sort(), [
    'export results 1280 (dark)', 'export results 1280 (light)', 'export results 720 (dark)', 'export results 720 (light)',
    'export workspace 1280 (dark)', 'export workspace 1280 (light)', 'export workspace 720 (dark)', 'export workspace 720 (light)',
  ]);
  for (const screen of screens) {
    assert.ok(screen.records.some(record => String(record.selector).includes('crucible-studio-export-group')), `${screen.name} measured the export panel`);
  }
  assert.deepEqual(summarize(screens).findings.map(finding => finding.message), []);
});

test('the Export frame is the canvas, nothing moves when a result appears, blocked controls look disabled and the narrow picture is not covered (#3343)', { timeout: 240000 }, async context => {
  const resources = await getSharedResources(context);
  if (!resources) return;
  for (const viewport of [{ width: 1280, height: 720 }, { width: 640, height: 480 }]) {
    const { context: pageContext, page } = await openStudio(resources.browser, resources.server.origin, 'dark', '', { viewport });
    await page.evaluate(() => {
      window.__studioPage.setInspectorCollapsed(false);
      window.__studioPage.setActiveTab('export');
    });
    await page.waitForTimeout(400);
    const before = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        buttons: ['image', 'model', 'pack'].map(kind => rect(`[data-export="${kind}"]`)),
        facts: [...document.querySelectorAll('.crucible-studio-export-facts')].map(element => element.getBoundingClientRect().height),
      };
    });
    await page.evaluate(async () => {
      for (const kind of ['image', 'model', 'pack']) {
        document.querySelector(`[data-export="${kind}"]`).click();
        await new Promise(resolveWait => setTimeout(resolveWait, 300));
      }
    });
    const after = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      const inspector = rect('.crucible-studio-inspector');
      return {
        buttons: ['image', 'model', 'pack'].map(kind => rect(`[data-export="${kind}"]`)),
        facts: [...document.querySelectorAll('.crucible-studio-export-facts')].map(element => element.getBoundingClientRect().height),
        canvas: rect('.crucible-studio canvas'),
        guide: rect('.crucible-studio-export-guide'),
        viewport: rect('.crucible-studio-viewport'),
        inspector,
        gridButton: (() => {
          const button = document.querySelector('[aria-label="Show or hide the grid"]');
          return button ? { disabled: button.getAttribute('aria-disabled'), background: getComputedStyle(button).backgroundColor } : null;
        })(),
      };
    });
    assert.deepEqual(after.buttons, before.buttons, `${viewport.width}: the buttons stay where they were when results appear`);
    assert.deepEqual(after.facts, before.facts, `${viewport.width}: the facts keep their rows`);
    assert.deepEqual(after.gridButton, { disabled: 'true', background: 'rgba(0, 0, 0, 0)' }, `${viewport.width}: the grid toggle looks disabled and not pressed`);
    // Export draws the scene's output frame (Render ▸ Output), centred inside the canvas with room around it.
    assert.ok(after.guide.left >= after.canvas.left && after.guide.right <= after.canvas.right, `${viewport.width}: the frame sits inside the canvas across`);
    assert.ok(after.guide.top >= after.canvas.top && after.guide.bottom <= after.canvas.bottom, `${viewport.width}: the frame sits inside the canvas down`);
    assert.ok(Math.abs((after.guide.left + after.guide.right) - (after.canvas.left + after.canvas.right)) <= 2, `${viewport.width}: the frame is centred across the canvas`);
    assert.ok(Math.abs((after.guide.top + after.guide.bottom) - (after.canvas.top + after.canvas.bottom)) <= 2, `${viewport.width}: the frame is centred down the canvas`);
    if (viewport.width < 820) {
      assert.ok(after.viewport.right <= after.inspector.left, `${viewport.width}: the panel sits beside the picture, not over it`);
    }
    await pageContext.close();
  }
});
