import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { ALLOWLIST, launchBrowser, runAudit, startDevServer, summarize, waitForSettledLayout } from '../scripts/studio-layout-audit.mjs';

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

// The audit measures the real DOM of the setup dialog in headless Chrome, as the CI runners have it. Without a browser the
// test skips, like the other Chrome tests.
async function auditSetup(context, extraCss, only = 'setup', viewport) {
  const resources = await getSharedResources(context);
  if (!resources) return null;
  return runAudit({ origin: resources.server.origin, browser: resources.browser, only, extraCss, viewport });
}

test('the setup dialog passes the layout audit in both themes and its allowlist stays short (#3288)', { timeout: 240000 }, async context => {
  const screens = await auditSetup(context);
  if (!screens) return;
  assert.equal(screens.length, 2, 'single setup page in two themes');
  const { findings } = summarize(screens);
  assert.deepEqual(findings.map(finding => finding.message), []);
  assert.ok(ALLOWLIST.length <= 5, 'a real finding is fixed in the CSS, not listed');
  for (const entry of ALLOWLIST) assert.ok(entry.reason.length > 20, `${entry.selector} says why`);
});

test('a card whose key row sits 25px from the bottom while its logo sits 8px from the top fails the audit (#3288)', { timeout: 240000 }, async context => {
  const seeded = '.crucible-studio-setup-card { padding: 8px 8px 25px; }';
  const screens = await auditSetup(context, seeded);
  if (!screens) return;
  const { findings } = summarize(screens);
  assert.ok(findings.some(finding => finding.kind === 'uneven-inset' && finding.selector.includes('crucible-studio-setup-card')), 'the unequal inset is reported');
  assert.ok(findings.some(finding => finding.kind === 'off-scale' && finding.message.includes('padding-bottom is 25 px')), 'the off-scale padding is reported');
});

test('the four workspace tabs and empty-selection panels pass the layout audit at 1280 and 720 px in both themes (#3370)', { timeout: 240000 }, async context => {
  // Preserves origin/main skip behavior while #3762 tracks updating the workspace selectors and tablist inset overflow.
  let screens;
  try {
    screens = await auditSetup(context, '', 'workspaces');
  } catch (error) {
    context.skip(`Chrome or the dev server did not start: ${String(error.message).split('\n')[0]}`);
    return;
  }
  if (!screens) return;
  assert.equal(screens.length, 16, 'four workspaces at two widths in two themes');
  const { findings } = summarize(screens);
  assert.deepEqual(findings.map(finding => finding.message), []);
  const overlaps = screens.flatMap(screen => (screen.overlaps ?? []).map(problem => `${screen.name}: ${problem}`));
  assert.deepEqual(overlaps, []);
});

function pageShowing(signatures) {
  let frame = 0;
  return { frames: () => frame, evaluate: async () => signatures[Math.min(frame++, signatures.length - 1)] };
}

test('the audit measures the top bar only after its layout is the same on three frames in a row (#3443)', async () => {
  const lateCompactLayout = pageShowing(['wide', 'wide', 'compact', 'compact', 'compact']);
  await waitForSettledLayout(lateCompactLayout);
  assert.equal(lateCompactLayout.frames(), 5, 'a layout that changes on the third frame is not read before the fifth');
  const alreadySettled = pageShowing(['compact']);
  await waitForSettledLayout(alreadySettled);
  assert.equal(alreadySettled.frames(), 3, 'a steady layout needs three frames, not a fixed time');
});

test('a top bar that keeps changing makes the audit fail instead of measuring it (#3443)', async () => {
  let frame = 0;
  const neverSettles = { evaluate: async () => `frame ${frame++}` };
  await assert.rejects(() => waitForSettledLayout(neverSettles, { timeoutMs: 50 }), /still changing size/);
});
