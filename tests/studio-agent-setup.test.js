import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_WORKFLOW_PREFERENCES,
  KNOWN_AGENT_HARNESSES,
  createAgentSetupPanel,
  createCrucibleSignInControl,
  harnessStatusBadgeText,
  normalizeHarnessList,
  readSignInState,
} from '../src/studio-agent-setup.js';
import { ACCOUNT_CHANGED_EVENT } from '../src/studio-account.js';
import '../src/studio-setup.js';
import { studioIconPath } from '../src/studio-icons.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import { byDataset, installStudioDom } from './support/studio-dom.mjs';

function createHelpers(documentReference) {
  function createElement(doc, tagName, properties = {}, ...children) {
    const element = doc.createElement(tagName);
    for (const [key, value] of Object.entries(properties)) {
      if (key === 'attributes') {
        for (const [attr, attrVal] of Object.entries(value)) {
          if (attrVal !== null && attrVal !== undefined) element.setAttribute(attr, String(attrVal));
        }
      } else if (key === 'dataset') {
        Object.assign(element.dataset, value);
      } else {
        element[key] = value;
      }
    }
    element.append(...children);
    return element;
  }
  function createIcon(doc, name) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'crucible-studio-icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', studioIconPath(name));
    svg.append(path);
    return svg;
  }
  return { createElement, createIcon };
}

test('KNOWN_AGENT_HARNESSES lists all supported MCP harnesses and normalizeHarnessList normalizes host payloads', () => {
  assert.deepEqual(
    KNOWN_AGENT_HARNESSES.map(item => item.name),
    ['Claude Code', 'Cursor', 'Antigravity', 'Codex', 'Windsurf', 'OpenCode'],
  );
  assert.deepEqual(normalizeHarnessList(null), []);
  assert.deepEqual(normalizeHarnessList({
    items: [
      null,
      { id: '  ' },
      { id: 'cursor', installed: true },
      { id: 'claude-code', name: 'Claude Code', configured: true },
    ],
  }), [
    { id: 'cursor', name: 'cursor', detected: true, connected: false, configPath: null },
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: true, configPath: null },
  ]);
  assert.equal(harnessStatusBadgeText({ connected: true, detected: true }), 'Connected');
  assert.equal(harnessStatusBadgeText({ connected: false, detected: true }), 'Detected');
  assert.equal(harnessStatusBadgeText({ connected: false, detected: false }), 'Not installed');
});

test('readSignInState supports account.isSignedIn + get, account.get alone, builtInAgent, and no host', async () => {
  assert.deepEqual(await readSignInState(undefined, undefined), { signedIn: false });
  assert.deepEqual(await readSignInState({ isSignedIn: async () => true }, undefined), { signedIn: true });
  assert.deepEqual(
    await readSignInState(undefined, { get: async () => ({ signedIn: true, name: 'An', email: 'an@example.com' }) }),
    { signedIn: true, name: 'An', email: 'an@example.com' },
  );
  assert.deepEqual(
    await readSignInState(undefined, { isSignedIn: async () => false, get: async () => ({ signedIn: true, name: 'Ignored' }) }),
    { signedIn: false },
  );
  assert.deepEqual(
    await readSignInState(undefined, { isSignedIn: async () => true, get: async () => ({ name: 'Ada', email: 'ada@example.com' }) }),
    { signedIn: true, name: 'Ada', email: 'ada@example.com' },
  );
});

test('createCrucibleSignInControl handles browser-only mode, sign-in flow, errors, and account-changed events', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  const browserOnly = createCrucibleSignInControl({
    documentReference: dom.document,
    createElement,
    createIcon,
    showSignedOutText: false,
  });
  await dom.settle();
  assert.equal(browserOnly.element.dataset.state, 'signed-out');
  assert.match(browserOnly.element.textContent, /Not signed in/);
  browserOnly.dispose();

  let signedIn = false;
  let shouldReject = false;
  let resolveSignIn;
  const states = [];
  const control = createCrucibleSignInControl({
    documentReference: dom.document,
    createElement,
    createIcon,
    account: {
      isSignedIn: async () => signedIn,
      get: async () => ({ signedIn, name: 'An' }),
      signIn: () => new Promise((resolve, reject) => {
        if (shouldReject) reject(new Error('Cancelled'));
        else resolveSignIn = () => resolve({ signedIn });
      }),
    },
    onStateChange: state => states.push(state),
  });
  await dom.settle();
  assert.equal(control.element.dataset.state, 'signed-out');

  shouldReject = true;
  control.element.querySelector('button').click();
  await dom.settle();
  assert.equal(control.element.dataset.state, 'signed-out');

  shouldReject = false;
  control.element.querySelector('button').click();
  assert.equal(control.element.dataset.state, 'waiting');
  signedIn = false;
  resolveSignIn();
  await dom.settle();
  assert.equal(control.element.dataset.state, 'signed-out');

  control.element.querySelector('button').click();
  signedIn = true;
  resolveSignIn();
  await dom.settle();
  assert.equal(control.element.dataset.state, 'signed-in');
  assert.match(control.element.textContent, /Signed in as An/);

  signedIn = false;
  dom.document.dispatchEvent(dom.document.createEvent(ACCOUNT_CHANGED_EVENT));
  await dom.settle();
  assert.equal(control.element.dataset.state, 'signed-out');
  assert.ok(states.length >= 2);
  control.dispose();

  const failing = createCrucibleSignInControl({
    documentReference: dom.document,
    createElement,
    createIcon,
    builtInAgent: { isSignedIn: async () => { throw new Error('offline'); } },
  });
  await dom.settle();
  assert.equal(failing.element.dataset.state, 'signed-out');
  failing.dispose();
});

test('agent setup CSS hides empty/hidden error banners and uses uniform single-column rows and collapsible status summary', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-agent-error\[hidden\],\s*\.crucible-studio-agent-error:empty\s*\{\s*display:\s*none;/);
  assert.match(styles, /\.crucible-studio-agent-status-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(styles, /\.crucible-studio-setup-dialog\s+\.crucible-studio-harness-list,[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(styles, /\.crucible-studio-harness-row\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*min-block-size:\s*36px/);
  assert.match(styles, /\.crucible-studio-setup-dialog\s+\.crucible-studio-setting\s*\{\s*min-block-size:\s*32px;/);
  assert.match(styles, /\.crucible-studio-agent-status-details\b/);
  assert.match(styles, /\.crucible-studio-setup-body::-webkit-scrollbar-thumb/);
});

test('createAgentSetupPanel works gracefully in browser-only mode when agentHarnesses is undefined', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);
  let copyReturns = true;
  const prefs = {
    aiBubbleOnSelect: true,
    aiAutoAttachSelection: true,
    agentCursorVisible: true,
    aiPanelCollapsedOnStart: false,
    aiBubblePosition: 'selection',
  };
  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    readPreferences: () => prefs,
    changePreferences: patch => Object.assign(prefs, patch),
    copyAgentPrompt: async () => copyReturns,
  });
  await dom.settle();
  const mcpStatus = byDataset(panel.element, 'status', 'mcp');
  assert.match(mcpStatus.textContent, /Not connected/);
  assert.match(panel.element.textContent, /desktop app/i);
  assert.equal(panel.element.descendants().find(element => element.dataset?.action === 'pick-config') ?? null, null);

  const copyBtn = byDataset(panel.element, 'action', 'copy-prompt');
  copyBtn.click();
  await dom.settle();
  assert.equal(copyBtn.textContent, 'Copied');

  copyReturns = false;
  await panel.refresh();
  assert.equal(copyBtn.textContent, 'Copy setup prompt');
  copyBtn.click();
  await dom.settle();
  assert.equal(copyBtn.textContent, 'Copy setup prompt');
  panel.dispose();
});

test('createAgentSetupPanel renders brand/Studio icons and uses progressive disclosure for harnesses and setup-mode AI options', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  const prefs = {
    aiBubbleOnSelect: true,
    aiAutoAttachSelection: true,
    agentCursorVisible: true,
    aiPanelCollapsedOnStart: false,
    aiBubblePosition: 'selection',
  };
  let detectItems = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'cursor', name: 'Cursor', detected: false, connected: false },
    { id: 'custom-agent', name: 'Custom Agent', detected: true, connected: false },
  ];

  const setupPanel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    mode: 'setup',
    readPreferences: () => prefs,
    changePreferences: patch => Object.assign(prefs, patch),
    copyAgentPrompt: async () => true,
    agentHarnesses: {
      detect: async () => detectItems,
      getSetupPrompt: async () => 'Setup prompt text',
    },
  });
  await dom.settle();

  // Status cards render Studio account icon and LobeHub MCP brand icon
  const accountLabel = byDataset(setupPanel.element, 'status', 'account').querySelector('.crucible-studio-agent-status-label');
  assert.equal(accountLabel.querySelector('svg path').getAttribute('d'), studioIconPath('account'));
  const mcpLabel = byDataset(setupPanel.element, 'status', 'mcp').querySelector('.crucible-studio-agent-status-label');
  assert.equal(mcpLabel.querySelector('svg').dataset.brandIcon, 'mcp');

  // Top-level harness list shows only installed/connected rows (claude-code + custom-agent), while cursor & other live in <details>
  const harnessList = setupPanel.element.querySelector('.crucible-studio-harness-list');
  const topHarnessIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(topHarnessIds, ['claude-code', 'custom-agent']);
  assert.equal(byDataset(setupPanel.element, 'harness', 'claude-code').querySelector('svg').dataset.brandIcon, 'claude-code');
  assert.equal(byDataset(setupPanel.element, 'harness', 'custom-agent').querySelector('svg path').getAttribute('d'), studioIconPath('agent'));

  const moreHarnesses = byDataset(setupPanel.element, 'agentMore', 'harnesses');
  assert.equal(moreHarnesses.open, false);
  const moreHarnessIds = moreHarnesses.querySelectorAll('.crucible-studio-harness-row').map(row => row.dataset.harness);
  assert.deepEqual(moreHarnessIds, ['cursor', 'other']);

  // Setup mode shows only primary 2 AI workflow toggles at top level and puts the remaining 3 inside <details>
  const prefsContainer = setupPanel.element.querySelector('.crucible-studio-agent-prefs');
  const topPrefNames = prefsContainer.children
    .filter(child => child.className === 'crucible-studio-setting')
    .map(label => label.descendants().find(node => node.dataset?.setting).dataset.setting);
  assert.deepEqual(topPrefNames, ['aiBubbleOnSelect', 'aiAutoAttachSelection']);
  const morePrefs = byDataset(setupPanel.element, 'agentMore', 'prefs');
  assert.equal(morePrefs.open, false);
  const morePrefNames = morePrefs.querySelectorAll('.crucible-studio-setting').map(label => label.descendants().find(node => node.dataset?.setting).dataset.setting);
  assert.deepEqual(morePrefNames, ['agentCursorVisible', 'aiPanelCollapsedOnStart', 'aiBubblePosition']);
  for (const label of setupPanel.element.querySelectorAll('.crucible-studio-setting')) {
    assert.ok(label.querySelector('.crucible-studio-setting-label svg'), 'every AI workflow preference has a leading Studio icon');
  }

  // Zero installed/connected harnesses shows compact 2-row fallback (claude-code, cursor) + direct Copy setup prompt
  detectItems = [
    { id: 'opencode', name: 'OpenCode', detected: false, connected: false },
    { id: 'cursor', name: 'Cursor', detected: false, connected: false },
    { id: 'claude-code', name: 'Claude Code', detected: false, connected: false },
  ];
  await setupPanel.refresh();
  const fallbackTopIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(fallbackTopIds, ['claude-code', 'cursor']);
  const directCopy = byDataset(setupPanel.element, 'action', 'copy-prompt-direct');
  directCopy.click();
  await dom.settle();
  assert.equal(directCopy.textContent, 'Copied');
  assert.equal(byDataset(setupPanel.element, 'action', 'copy-prompt').textContent, 'Copied');

  // Unrecognized harness IDs with zero detected falls back to first two entries cleanly
  detectItems = [
    { id: 'alpha', name: 'Alpha', detected: false, connected: false },
    { id: 'beta', name: 'Beta', detected: false, connected: false },
    { id: 'gamma', name: 'Gamma', detected: false, connected: false },
  ];
  await setupPanel.refresh();
  const genericFallbackTopIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(genericFallbackTopIds, ['alpha', 'beta']);

  setupPanel.dispose();
});

test('createAgentSetupPanel auto-minimizes connection and harnesses into a compact 1-line summary when signed in or connected', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  let signedInState = { signedIn: false };
  let harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'antigravity', name: 'Antigravity', detected: true, connected: false },
  ];
  let detectCalls = 0;

  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    account: {
      isSignedIn: async () => signedInState.signedIn,
      get: async () => signedInState,
    },
    agentHarnesses: {
      detect: async () => {
        detectCalls += 1;
        return harnesses;
      },
    },
    showCustomization: false,
  });
  await dom.settle();

  // Neither signed in nor connected: compact 2-row status list is visible, not wrapped in closed <details>
  assert.equal(panel.element.querySelector('.crucible-studio-agent-status-details'), null);
  assert.equal(panel.element.querySelectorAll('.crucible-studio-agent-status-row').length, 2);

  // Connected harness only (not signed in): auto-minimizes to closed <details> summary
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: true },
    { id: 'custom-mcp', name: 'Custom MCP', detected: true, connected: true },
  ];
  await panel.refresh();
  const details = panel.element.querySelector('.crucible-studio-agent-status-details');
  assert.ok(details);
  assert.equal(details.open, false);
  const summaryText = details.querySelector('.crucible-studio-agent-status-summary-text').textContent;
  assert.equal(summaryText, 'Connected: Claude Code, Custom MCP');
  assert.equal(/[\u00b7\u2014\u2013]/.test(summaryText), false);
  const brandIcons = details.querySelectorAll('.crucible-studio-agent-status-brand-icons svg');
  assert.equal(brandIcons.length, 2);
  assert.equal(brandIcons[0].dataset.brandIcon, 'claude-code');
  assert.equal(brandIcons[0].getAttribute('width'), '14');

  // Signed in + connected: includes Crucible in comma-separated summary
  signedInState = { signedIn: true, name: 'An' };
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: true },
    { id: 'antigravity', name: 'Antigravity', detected: true, connected: true },
  ];
  await panel.refresh();
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Connected: Crucible, Claude Code, Antigravity');

  // Compact icon-only refresh button triggers refresh without error
  const beforeCalls = detectCalls;
  byDataset(panel.element, 'action', 'refresh-harnesses-compact').click();
  await dom.settle();
  assert.ok(detectCalls > beforeCalls);

  // Signed in only (no connected harnesses): shows Ready summary
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
  ];
  await panel.refresh();
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Ready: Signed in as An');

  // Signed in without name/email falls back to "Ready: Signed in"
  panel.syncSignInState({ signedIn: true });
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Ready: Signed in');

  // Signing out and disconnecting unminimizes back to open 2-row status list
  signedInState = { signedIn: false };
  await panel.refresh();
  assert.equal(panel.element.querySelector('.crucible-studio-agent-status-details'), null);
  assert.equal(panel.element.querySelectorAll('.crucible-studio-agent-status-row').length, 2);

  panel.dispose();
});

test('hidden AI agent setup sections stay display: none (#3795)', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-agent-section\[hidden\] \{\s*display:\s*none;/);
});

test('createAgentSetupPanel detects harnesses, auto-configures, picks config file, handles errors, and syncs AI workflow prefs', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  let harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'cursor', name: 'Cursor', detected: true, connected: false },
    { id: 'antigravity', name: 'Antigravity', detected: false, connected: false },
  ];
  let detectMode = 'list';
  let autoError = null;
  let pickResult = { ok: true };
  let promptResult = 'Connect to Crucible MCP at http://localhost:3333';
  const prefs = {
    aiBubbleOnSelect: true,
    aiAutoAttachSelection: true,
    agentCursorVisible: true,
    aiPanelCollapsedOnStart: false,
    aiBubblePosition: 'selection',
  };

  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    readPreferences: () => prefs,
    changePreferences: patch => Object.assign(prefs, patch),
    copyAgentPrompt: async () => {
      dom.clipboardTexts.push('fallback prompt');
      return true;
    },
    agentHarnesses: {
      detect: async () => {
        if (detectMode === 'throw') throw new Error('Scan failed');
        if (detectMode === 'empty') return [];
        return harnesses;
      },
      autoConfigure: async id => {
        if (autoError === 'throw') throw new Error('Write denied');
        if (autoError === 'fail') return { ok: false, error: 'Config locked' };
        harnesses = harnesses.map(item => (item.id === id ? { ...item, connected: true } : item));
        return { ok: true };
      },
      pickAndConfigure: async () => {
        if (pickResult === 'throw') throw new Error('Picker cancelled');
        if (pickResult?.ok === false) return pickResult;
        harnesses = harnesses.map(item => (item.id === 'cursor' ? { ...item, connected: true } : item));
        return { ok: true };
      },
      getSetupPrompt: async () => {
        if (promptResult === 'throw') throw new Error('Prompt unavailable');
        return promptResult;
      },
    },
  });
  await dom.settle();

  const mcpCard = byDataset(panel.element, 'status', 'mcp');
  assert.match(mcpCard.textContent, /Not connected/);
  assert.equal(byDataset(panel.element, 'harness', 'claude-code').dataset.state, 'detected');
  assert.equal(byDataset(panel.element, 'harness', 'antigravity').dataset.state, 'not-installed');

  // Auto-add error handling ({ ok: false } and throw)
  autoError = 'fail';
  byDataset(panel.element, 'harnessId', 'claude-code').click();
  await dom.settle();
  assert.match(panel.element.querySelector('[role="alert"]').textContent, /Config locked/);

  autoError = 'throw';
  byDataset(panel.element, 'harnessId', 'claude-code').click();
  await dom.settle();
  assert.match(panel.element.querySelector('[role="alert"]').textContent, /Write denied/);

  // Successful auto-add updates live status strip and badge
  autoError = null;
  byDataset(panel.element, 'harnessId', 'claude-code').click();
  await dom.settle();
  assert.equal(panel.element.querySelector('[role="alert"]').hidden, true);
  assert.match(mcpCard.textContent, /Connected \(Claude Code\)/);
  assert.equal(byDataset(panel.element, 'harness', 'claude-code').dataset.state, 'connected');
  assert.equal(panel.element.descendants().find(element => element.dataset?.harnessId === 'claude-code') ?? null, null);

  // Pick config error and success
  pickResult = { ok: false, error: 'Invalid JSON' };
  byDataset(panel.element, 'action', 'pick-config').click();
  await dom.settle();
  assert.match(panel.element.querySelector('[role="alert"]').textContent, /Invalid JSON/);

  pickResult = 'throw';
  byDataset(panel.element, 'action', 'pick-config').click();
  await dom.settle();
  assert.match(panel.element.querySelector('[role="alert"]').textContent, /Picker cancelled/);

  pickResult = { ok: true };
  byDataset(panel.element, 'action', 'pick-config').click();
  await dom.settle();
  assert.match(mcpCard.textContent, /Connected \(Claude Code, Cursor\)/);

  // Copy setup prompt via agentHarnesses.getSetupPrompt and fallback
  byDataset(panel.element, 'action', 'copy-prompt').click();
  await dom.settle();
  assert.equal(dom.clipboardTexts.at(-1), 'Connect to Crucible MCP at http://localhost:3333');
  assert.equal(byDataset(panel.element, 'action', 'copy-prompt').textContent, 'Copied');

  promptResult = 'throw';
  byDataset(panel.element, 'action', 'copy-prompt').click();
  await dom.settle();
  assert.equal(dom.clipboardTexts.at(-1), 'fallback prompt');

  // Empty detect fallback and throw detect fallback
  detectMode = 'empty';
  byDataset(panel.element, 'action', 'refresh-harnesses').click();
  await dom.settle();
  assert.equal(panel.element.querySelectorAll('.crucible-studio-harness-row').length, KNOWN_AGENT_HARNESSES.length + 1);

  detectMode = 'throw';
  byDataset(panel.element, 'action', 'refresh-harnesses').click();
  await dom.settle();
  assert.match(panel.element.querySelector('[role="alert"]').textContent, /Scan failed/);

  // AI workflow toggles
  for (const pref of AI_WORKFLOW_PREFERENCES) {
    const control = panel.controls.get(pref.name);
    if (pref.kind === 'choice') {
      control.value = 'corner';
      control.dispatchEvent({ type: 'change', target: control });
      assert.equal(prefs[pref.name], 'corner');
    } else {
      const next = !prefs[pref.name];
      control.checked = next;
      control.dispatchEvent({ type: 'change', target: control });
      assert.equal(prefs[pref.name], next);
    }
  }
  prefs.aiBubbleOnSelect = true;
  prefs.aiBubblePosition = 'selection';
  panel.syncPreferences();
  assert.equal(panel.controls.get('aiBubbleOnSelect').checked, true);
  assert.equal(panel.controls.get('aiBubblePosition').value, 'selection');

  panel.dispose();
});

test('createAgentSetupPanel renders brand/Studio icons and uses progressive disclosure for harnesses and setup-mode AI options', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  const prefs = {
    aiBubbleOnSelect: true,
    aiAutoAttachSelection: true,
    agentCursorVisible: true,
    aiPanelCollapsedOnStart: false,
    aiBubblePosition: 'selection',
  };
  let detectItems = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'cursor', name: 'Cursor', detected: false, connected: false },
    { id: 'custom-agent', name: 'Custom Agent', detected: true, connected: false },
  ];

  const setupPanel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    mode: 'setup',
    readPreferences: () => prefs,
    changePreferences: patch => Object.assign(prefs, patch),
    copyAgentPrompt: async () => true,
    agentHarnesses: {
      detect: async () => detectItems,
      getSetupPrompt: async () => 'Setup prompt text',
    },
  });
  await dom.settle();

  // Status cards render Studio account icon and LobeHub MCP brand icon
  const accountLabel = byDataset(setupPanel.element, 'status', 'account').querySelector('.crucible-studio-agent-status-label');
  assert.equal(accountLabel.querySelector('svg path').getAttribute('d'), studioIconPath('account'));
  const mcpLabel = byDataset(setupPanel.element, 'status', 'mcp').querySelector('.crucible-studio-agent-status-label');
  assert.equal(mcpLabel.querySelector('svg').dataset.brandIcon, 'mcp');

  // Top-level harness list shows only installed/connected rows (claude-code + custom-agent), while cursor & other live in <details>
  const harnessList = setupPanel.element.querySelector('.crucible-studio-harness-list');
  const topHarnessIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(topHarnessIds, ['claude-code', 'custom-agent']);
  assert.equal(byDataset(setupPanel.element, 'harness', 'claude-code').querySelector('svg').dataset.brandIcon, 'claude-code');
  assert.equal(byDataset(setupPanel.element, 'harness', 'custom-agent').querySelector('svg path').getAttribute('d'), studioIconPath('agent'));

  const moreHarnesses = byDataset(setupPanel.element, 'agentMore', 'harnesses');
  assert.equal(moreHarnesses.open, false);
  const moreHarnessIds = moreHarnesses.querySelectorAll('.crucible-studio-harness-row').map(row => row.dataset.harness);
  assert.deepEqual(moreHarnessIds, ['cursor', 'other']);

  // Setup mode shows only primary 2 AI workflow toggles at top level and puts the remaining 3 inside <details>
  const prefsContainer = setupPanel.element.querySelector('.crucible-studio-agent-prefs');
  const topPrefNames = prefsContainer.children
    .filter(child => child.className === 'crucible-studio-setting')
    .map(label => label.descendants().find(node => node.dataset?.setting).dataset.setting);
  assert.deepEqual(topPrefNames, ['aiBubbleOnSelect', 'aiAutoAttachSelection']);
  const morePrefs = byDataset(setupPanel.element, 'agentMore', 'prefs');
  assert.equal(morePrefs.open, false);
  const morePrefNames = morePrefs.querySelectorAll('.crucible-studio-setting').map(label => label.descendants().find(node => node.dataset?.setting).dataset.setting);
  assert.deepEqual(morePrefNames, ['agentCursorVisible', 'aiPanelCollapsedOnStart', 'aiBubblePosition']);
  for (const label of setupPanel.element.querySelectorAll('.crucible-studio-setting')) {
    assert.ok(label.querySelector('.crucible-studio-setting-label svg'), 'every AI workflow preference has a leading Studio icon');
  }

  // Zero installed/connected harnesses shows compact 2-row fallback (claude-code, cursor) + direct Copy setup prompt
  detectItems = [
    { id: 'opencode', name: 'OpenCode', detected: false, connected: false },
    { id: 'cursor', name: 'Cursor', detected: false, connected: false },
    { id: 'claude-code', name: 'Claude Code', detected: false, connected: false },
  ];
  await setupPanel.refresh();
  const fallbackTopIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(fallbackTopIds, ['claude-code', 'cursor']);
  const directCopy = byDataset(setupPanel.element, 'action', 'copy-prompt-direct');
  directCopy.click();
  await dom.settle();
  assert.equal(directCopy.textContent, 'Copied');
  assert.equal(byDataset(setupPanel.element, 'action', 'copy-prompt').textContent, 'Copied');

  // Unrecognized harness IDs with zero detected falls back to first two entries cleanly
  detectItems = [
    { id: 'alpha', name: 'Alpha', detected: false, connected: false },
    { id: 'beta', name: 'Beta', detected: false, connected: false },
    { id: 'gamma', name: 'Gamma', detected: false, connected: false },
  ];
  await setupPanel.refresh();
  const genericFallbackTopIds = harnessList.children
    .filter(child => child.className === 'crucible-studio-harness-row')
    .map(child => child.dataset.harness);
  assert.deepEqual(genericFallbackTopIds, ['alpha', 'beta']);

  setupPanel.dispose();
});

test('createAgentSetupPanel auto-minimizes connection and harnesses into a compact 1-line summary when signed in or connected', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  let signedInState = { signedIn: false };
  let harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
    { id: 'antigravity', name: 'Antigravity', detected: true, connected: false },
  ];
  let detectCalls = 0;

  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    account: {
      isSignedIn: async () => signedInState.signedIn,
      get: async () => signedInState,
    },
    agentHarnesses: {
      detect: async () => {
        detectCalls += 1;
        return harnesses;
      },
    },
    showCustomization: false,
  });
  await dom.settle();

  // Neither signed in nor connected: compact 2-row status list is visible, not wrapped in closed <details>
  assert.equal(panel.element.querySelector('.crucible-studio-agent-status-details'), null);
  assert.equal(panel.element.querySelectorAll('.crucible-studio-agent-status-row').length, 2);

  // Connected harness only (not signed in): auto-minimizes to closed <details> summary
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: true },
    { id: 'custom-mcp', name: 'Custom MCP', detected: true, connected: true },
  ];
  await panel.refresh();
  const details = panel.element.querySelector('.crucible-studio-agent-status-details');
  assert.ok(details);
  assert.equal(details.open, false);
  const summaryText = details.querySelector('.crucible-studio-agent-status-summary-text').textContent;
  assert.equal(summaryText, 'Connected: Claude Code, Custom MCP');
  assert.equal(/[\u00b7\u2014\u2013]/.test(summaryText), false);
  const brandIcons = details.querySelectorAll('.crucible-studio-agent-status-brand-icons svg');
  assert.equal(brandIcons.length, 2);
  assert.equal(brandIcons[0].dataset.brandIcon, 'claude-code');
  assert.equal(brandIcons[0].getAttribute('width'), '14');

  // Signed in + connected: includes Crucible in comma-separated summary
  signedInState = { signedIn: true, name: 'An' };
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: true },
    { id: 'antigravity', name: 'Antigravity', detected: true, connected: true },
  ];
  await panel.refresh();
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Connected: Crucible, Claude Code, Antigravity');

  // Compact icon-only refresh button triggers refresh without error
  const beforeCalls = detectCalls;
  byDataset(panel.element, 'action', 'refresh-harnesses-compact').click();
  await dom.settle();
  assert.ok(detectCalls > beforeCalls);

  // Signed in only (no connected harnesses): shows Ready summary
  harnesses = [
    { id: 'claude-code', name: 'Claude Code', detected: true, connected: false },
  ];
  await panel.refresh();
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Ready: Signed in as An');

  // Signed in without name/email falls back to "Ready: Signed in"
  panel.syncSignInState({ signedIn: true });
  assert.equal(details.querySelector('.crucible-studio-agent-status-summary-text').textContent, 'Ready: Signed in');

  // Signing out and disconnecting unminimizes back to open 2-row status list
  signedInState = { signedIn: false };
  await panel.refresh();
  assert.equal(panel.element.querySelector('.crucible-studio-agent-status-details'), null);
  assert.equal(panel.element.querySelectorAll('.crucible-studio-agent-status-row').length, 2);

  panel.dispose();
});

test('hidden AI agent setup sections stay display: none (#3795)', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-agent-section\[hidden\] \{\s*display:\s*none;/);
});
