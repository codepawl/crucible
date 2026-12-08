import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { launchBrowser, runAudit, runFocusRingCheck, startDevServer, summarize } from '../scripts/studio-layout-audit.mjs';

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

async function auditNewScene(context, extraCss, viewport) {
  const resources = await getSharedResources(context);
  if (!resources) return null;
  return runAudit({ origin: resources.server.origin, browser: resources.browser, only: 'newscene', extraCss, viewport });
}

async function checkFocusRings(context, extraCss) {
  const resources = await getSharedResources(context);
  if (!resources) return null;
  return runFocusRingCheck({ origin: resources.server.origin, browser: resources.browser, extraCss });
}

test('the New scene chooser, its unsaved-changes question and the File menu with recent scenes pass the layout audit at 1280 and 720 wide (#3327)', { timeout: 240000 }, async context => {
  for (const viewport of [undefined, { width: 720, height: 720 }]) {
    const screens = await auditNewScene(context, '', viewport);
    if (!screens) return;
    assert.equal(screens.length, 6, 'three screens in two themes');
    const { findings } = summarize(screens);
    assert.deepEqual(findings.map(finding => finding.message), [], viewport ? '720 wide' : '1280 wide');
  }
});

test('a chooser card with 25px under its name fails the audit (#3327)', { timeout: 240000 }, async context => {
  const screens = await auditNewScene(context, '.crucible-studio dialog button.crucible-studio-new-card { padding: 8px 8px 25px !important; }');
  if (!screens) return;
  const { findings } = summarize(screens);
  assert.ok(findings.some(finding => finding.kind === 'off-scale' && finding.message.includes('padding-bottom is 25 px')), 'the off-scale padding is reported');
});

test('a Save button taller than Cancel and Discard fails the audit (#3327)', { timeout: 240000 }, async context => {
  const screens = await auditNewScene(context, '.crucible-studio dialog button.crucible-studio-setup-primary { height: 39px !important; }');
  if (!screens) return;
  const { findings } = summarize(screens);
  assert.ok(findings.some(finding => finding.kind === 'uneven-height' && finding.message.includes('39 px')), 'the uneven button height is reported');
});

test('every focus ring on the Studio page shows whole and goes round the whole row it belongs to', { timeout: 240000 }, async context => {
  const result = await checkFocusRings(context);
  if (!result) return;
  assert.ok(result.controlCount > 50, `the check focused ${result.controlCount} controls`);
  assert.deepEqual(result.problems, []);
});

test('a ring round only the name of a Scene row, or a canvas ring cut by the viewport edge, fails the focus ring check', { timeout: 240000 }, async context => {
  const seeded = `
    .crucible-studio .crucible-studio-tree-row > button.crucible-studio-tree-select:focus-visible { outline: 2px solid red; outline-offset: 2px; }
    .crucible-studio .crucible-studio-tree-row { outline: none !important; }
    .crucible-studio .crucible-studio-canvas:focus-visible { outline-offset: 2px; }`;
  const result = await checkFocusRings(context, seeded);
  if (!result) return;
  assert.ok(result.problems.some(problem => problem.includes('crucible-studio-tree-select') && problem.includes('part of row')), result.problems.join('\n'));
  assert.ok(result.problems.some(problem => problem.includes('crucible-studio-canvas') && problem.includes('clipped')), result.problems.join('\n'));
});
