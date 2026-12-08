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

test('agent setup CSS hides empty/hidden error banners and uses responsive auto-fit status cards', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-agent-error\[hidden\],\s*\.crucible-studio-agent-error:empty\s*\{\s*display:\s*none;/);
  assert.match(styles, /\.crucible-studio-agent-status-strip\s*\{[^}]*repeat\(auto-fit,\s*minmax\(230px,\s*1fr\)\)/);
  assert.match(styles, /\.crucible-studio-setup-dialog\s+\.crucible-studio-harness-list\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /\.crucible-studio-setup-dialog\s+\.crucible-studio-agent-prefs\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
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
