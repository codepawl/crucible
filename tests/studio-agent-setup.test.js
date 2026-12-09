import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_WORKFLOW_PREFERENCES,
  createAgentSetupPanel,
  createCrucibleSignInControl,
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

test('AI_WORKFLOW_PREFERENCES lists only the three non-intrusive agent workflow toggles', () => {
  assert.deepEqual(
    AI_WORKFLOW_PREFERENCES.map(item => item.name),
    ['aiAutoAttachSelection', 'agentCursorVisible', 'aiPanelCollapsedOnStart'],
  );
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

test('agent setup CSS uses flat borderless rows with zero status chips or dots', () => {
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-agent-error\[hidden\],\s*\.crucible-studio-agent-error:empty\s*\{\s*display:\s*none;/);
  assert.match(styles, /\.crucible-studio-agent-row\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
  assert.match(styles, /\.crucible-studio-agent-section\[hidden\] \{\s*display:\s*none;/);
  assert.doesNotMatch(styles, /\.crucible-studio-harness-badge/);
  assert.doesNotMatch(styles, /\.crucible-studio-agent-status-details/);
  assert.doesNotMatch(styles, /\.crucible-studio-agent-more/);
});

test('createAgentSetupPanel renders flat rows, copies MCP instructions with fallback/error handling, and syncs workflow toggles', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  let copyReturns = true;
  let promptResult = 'Connect to Crucible MCP at http://localhost:3333';
  const prefs = {
    aiAutoAttachSelection: true,
    agentCursorVisible: true,
    aiPanelCollapsedOnStart: false,
  };

  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    readPreferences: () => prefs,
    changePreferences: patch => Object.assign(prefs, patch),
    copyAgentPrompt: async () => {
      if (copyReturns) dom.clipboardTexts.push('fallback prompt');
      return copyReturns;
    },
    agentHarnesses: {
      getSetupPrompt: async () => {
        if (promptResult === 'throw') throw new Error('Prompt unavailable');
        return promptResult;
      },
    },
  });
  await dom.settle();

  const accountRow = byDataset(panel.element, 'status', 'account');
  assert.equal(accountRow.querySelector('.crucible-studio-agent-row-label svg path').getAttribute('d'), studioIconPath('account'));
  const mcpRow = byDataset(panel.element, 'status', 'mcp');
  assert.equal(mcpRow.querySelector('.crucible-studio-agent-row-label svg').dataset.brandIcon, 'mcp');

  // No external harness auto-detect/auto-add controls or status chips
  assert.equal(panel.element.querySelector('.crucible-studio-harness-row'), null);
  assert.equal(panel.element.querySelector('.crucible-studio-harness-badge'), null);

  // Copy via host getSetupPrompt
  const copyButton = byDataset(panel.element, 'action', 'copy-prompt');
  copyButton.click();
  await dom.settle();
  assert.equal(dom.clipboardTexts.at(-1), 'Connect to Crucible MCP at http://localhost:3333');
  assert.equal(copyButton.textContent, 'Copied');

  // Fallback to copyAgentPrompt when getSetupPrompt fails
  promptResult = 'throw';
  copyButton.click();
  await dom.settle();
  assert.equal(dom.clipboardTexts.at(-1), 'fallback prompt');
  assert.equal(copyButton.textContent, 'Copied');

  // Shows error alert if both copy paths fail
  copyReturns = false;
  copyButton.click();
  await dom.settle();
  assert.equal(copyButton.textContent, 'Copy setup prompt');
  assert.equal(panel.element.querySelector('[role="alert"]').hidden, false);

  // Refresh resets copied state & clears errors
  await panel.refresh();
  assert.equal(copyButton.textContent, 'Copy setup prompt');
  assert.equal(panel.element.querySelector('[role="alert"]').hidden, true);

  // Sign-in state updates directly
  panel.syncSignInState({ signedIn: true, name: 'An' });
  assert.match(accountRow.textContent, /Signed in as An/);

  // Workflow preference toggles
  for (const pref of AI_WORKFLOW_PREFERENCES) {
    const control = panel.controls.get(pref.name);
    const next = !prefs[pref.name];
    control.checked = next;
    control.dispatchEvent({ type: 'change', target: control });
    assert.equal(prefs[pref.name], next);
    assert.ok(control.parentNode.querySelector('.crucible-studio-setting-label svg'));
  }

  prefs.aiAutoAttachSelection = true;
  panel.syncPreferences();
  assert.equal(panel.controls.get('aiAutoAttachSelection').checked, true);

  panel.dispose();
});

test('createAgentSetupPanel works cleanly without account or customization rows', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const { createElement, createIcon } = createHelpers(dom.document);

  const panel = createAgentSetupPanel({
    documentReference: dom.document,
    createElement,
    createIcon,
    showAccountStatus: false,
    showCustomization: false,
    copyAgentPrompt: async () => { throw new Error('Clipboard denied'); },
  });
  await dom.settle();

  assert.equal(panel.element.querySelector('[data-status="account"]'), null);
  assert.equal(panel.controls.size, 0);
  byDataset(panel.element, 'action', 'copy-prompt').click();
  await dom.settle();
  assert.equal(panel.element.querySelector('[role="alert"]').hidden, false);

  panel.dispose();
});
