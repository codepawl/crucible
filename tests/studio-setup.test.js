import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { byDataset, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function setupButton(ui, text) {
  return ui.root.querySelector('.crucible-studio-setup-dialog').descendants().find(element => element.tagName === 'BUTTON' && element.textContent === text);
}

function setupCard(ui, preferenceName, value) {
  return ui.root.querySelector('.crucible-studio-setup-dialog').descendants().find(element => element.tagName === 'INPUT' && element.dataset.setup === preferenceName && element.value === String(value));
}

function mount(testContext, shell = undefined) {
  const dom = installStudioDom();
  if (shell) globalThis.crucibleShell = shell;
  const studio = createStudio(dom.container, { renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
  });
  return { dom, studio, root: dom.container.firstElementChild };
}

test('two-step setup opens on Step 1 Welcome to Crucible with no AI Agents list visible and navigates cleanly to Step 2', async testContext => {
  let signedIn = false;
  let harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'cursor', name: 'Cursor', detected: false, connected: false },
  ];
  const ui = mount(testContext, {
    account: {
      isSignedIn: async () => signedIn,
      get: async () => ({ signedIn, name: 'An' }),
      signIn: async () => { signedIn = true; return { signedIn: true }; },
    },
    agentHarnesses: {
      detect: async () => harnesses,
      autoConfigure: async id => {
        harnesses = harnesses.map(item => (item.id === id ? { ...item, connected: true } : item));
        return { ok: true };
      },
      pickAndConfigure: async () => ({ ok: true }),
      getSetupPrompt: async () => 'Use Crucible MCP',
    },
  });

  const dialog = ui.root.querySelector('.crucible-studio-setup-dialog');
  ui.studio.openSetup();
  await ui.dom.settle();

  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.step, 'welcome');
  assert.match(dialog.querySelector('h2').textContent, /Welcome to Crucible/);
  assert.equal(byDataset(dialog, 'stepPane', 'welcome').hidden, false);
  assert.equal(byDataset(dialog, 'stepPane', 'agents').hidden, true);
  assert.equal(setupButton(ui, 'Back').hidden, true);
  assert.equal(setupButton(ui, 'Skip setup').hidden, false);
  assert.equal(setupButton(ui, 'Next: AI Agents').hidden, false);
  assert.equal(setupButton(ui, 'Start modeling').hidden, true);

  // Sign in on Step 1
  setupButton(ui, 'Sign in to Crucible').click();
  await ui.dom.settle();
  assert.match(byDataset(dialog, 'stepPane', 'welcome').querySelector('.crucible-studio-agent-sign-in').textContent, /Signed in as An/);

  // Theme + Keys + Number pad on Step 1
  const dark = setupCard(ui, 'theme', 'dark');
  dark.checked = true;
  dispatch(dark, 'change');
  assert.equal(ui.root.dataset.theme, 'dark');

  // Next opens Step 2: AI Agents
  setupButton(ui, 'Next: AI Agents').click();
  await ui.dom.settle();
  assert.equal(dialog.dataset.step, 'agents');
  assert.match(dialog.querySelector('h2').textContent, /AI Agents/);
  assert.equal(byDataset(dialog, 'stepPane', 'welcome').hidden, true);
  assert.equal(byDataset(dialog, 'stepPane', 'agents').hidden, false);
  assert.equal(setupButton(ui, 'Back').hidden, false);
  assert.equal(setupButton(ui, 'Skip').hidden, false);
  assert.equal(setupButton(ui, 'Start modeling').hidden, false);
  assert.match(byDataset(dialog, 'status', 'account').textContent, /Signed in as An/);
  assert.match(byDataset(dialog, 'status', 'mcp').textContent, /Not connected/);

  // Auto-add updates live status strip
  byDataset(dialog, 'harnessId', 'claude-code').click();
  await ui.dom.settle();
  assert.match(byDataset(dialog, 'status', 'mcp').textContent, /Connected \(Claude Code\)/);

  // Step 2 uses compact disclosure: only detected harnesses at top level, uninstalled in <details>, and secondary AI options in <details>
  assert.equal(byDataset(dialog, 'agentMore', 'harnesses').open, false);
  assert.equal(byDataset(dialog, 'agentMore', 'prefs').open, false);
  assert.equal(byDataset(dialog, 'harness', 'claude-code').querySelector('svg').dataset.brandIcon, 'claude-code');

  // AI workflow toggles work on Step 2
  const bubbleToggle = byDataset(dialog, 'setting', 'aiBubbleOnSelect');
  bubbleToggle.checked = false;
  dispatch(bubbleToggle, 'change');
  assert.equal(ui.studio.preferences.aiBubbleOnSelect, false);

  // Back returns to Step 1; step pills switch too
  setupButton(ui, 'Back').click();
  assert.equal(dialog.dataset.step, 'welcome');
  byDataset(dialog, 'step', 'agents').click();
  assert.equal(dialog.dataset.step, 'agents');
  byDataset(dialog, 'step', 'welcome').click();
  assert.equal(dialog.dataset.step, 'welcome');

  // Start modeling closes and marks setupDone; reopening resets to Step 1
  setupButton(ui, 'Next: AI Agents').click();
  setupButton(ui, 'Start modeling').click();
  assert.equal(dialog.open, false);
  assert.equal(ui.studio.setupDone, true);

  ui.studio.openSetup();
  assert.equal(dialog.dataset.step, 'welcome');
  setupButton(ui, 'Skip setup').click();
  assert.equal(dialog.open, false);
});
