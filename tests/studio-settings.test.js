import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { STUDIO_CSS } from '../src/studio-styles.js';
import { STUDIO_PREFERENCE_DEFAULTS, normalizeStudioPreferences } from '../src/studio-preferences.js';
import { STUDIO_SETTING_SECTIONS } from '../src/studio-settings.js';
import { createAccountSection, resolveAccountHost, STUDIO_SETTINGS_ACTION_ICONS } from '../src/studio-account.js';
import { STUDIO_ICON_PATHS } from '../src/studio-icons.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function mountStudio(testContext, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { renderer: createFakeRenderer(), ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  const settingsDialog = root.querySelector('.crucible-studio-settings-dialog');
  return {
    dom,
    studio,
    root,
    settingsDialog,
    canvas: viewport.querySelector('canvas'),
    controller: studio.controller,
    control: name => settingsDialog.descendants().find(element => element.dataset?.setting === name),
    sectionButtons: () => settingsDialog.querySelectorAll('.crucible-studio-settings-section'),
    pane: id => settingsDialog.querySelectorAll('.crucible-studio-settings-pane').find(pane => pane.dataset.section === id),
    account: () => settingsDialog.querySelector('.crucible-studio-account'),
    accountButtons: () => (settingsDialog.querySelector('.crucible-studio-account-actions')?.querySelectorAll('button') ?? []).map(button => button.textContent),
    accountButton: label => settingsDialog.querySelectorAll('.crucible-studio-account button').find(button => button.textContent === label),
  };
}

function withShell(testContext, shell) {
  globalThis.crucibleShell = shell;
  testContext.after(() => { delete globalThis.crucibleShell; });
}

const FULL_REPORT = { signedIn: true, name: 'Sample Person', email: 'sample.person@example.com', remainingText: '1,240 credits left', planText: 'Studio plan' };

test('Settings groups its rows into titled sections that each have an icon, and shows one section at a time (#3310)', testContext => {
  const ui = mountStudio(testContext);
  const titles = ui.sectionButtons().map(button => button.querySelector('span').textContent);
  assert.deepEqual(titles, ['Interface', 'Viewport', 'Editing', 'Keyboard', 'AI Agents'], 'no Account section without a host');
  for (const button of ui.sectionButtons()) {
    assert.ok(button.querySelector('svg'), `${button.dataset.section} has an icon in the list`);
    assert.ok(ui.pane(button.dataset.section).querySelector('h3 svg'), `${button.dataset.section} has an icon at its title`);
  }
  const rowsOf = id => ui.pane(id).descendants().filter(element => element.dataset?.setting).map(element => element.dataset.setting);
  assert.deepEqual(rowsOf('interface'), ['theme', 'interfaceScale', 'startWorkspace', 'panelsFloating', 'motion', 'chatTextSize']);
  assert.deepEqual(rowsOf('viewport'), ['performance', 'gridVisible', 'frameGuideVisible', 'readoutVisible', 'viewWidgetVisible', 'agentCursorVisible', 'agentThoughtBubble', 'gizmoSize', 'zoomDirection', 'trackpadNavigation']);
  assert.deepEqual(rowsOf('editing'), ['moveSnapStep', 'rotateSnapDegrees', 'lengthUnit']);
  assert.deepEqual(rowsOf('keys'), ['keymap', 'numberPad']);
  const shownRows = STUDIO_SETTING_SECTIONS.flatMap(section => section.rows.map(row => row[0]));
  assert.equal(new Set(shownRows).size, shownRows.length, 'a preference sits in one section only');
  assert.equal(ui.account(), null);
  assert.equal(ui.settingsDialog.querySelectorAll('.crucible-studio-settings-section').some(button => button.dataset.section === 'account'), false);

  assert.equal(ui.pane('interface').dataset.current, 'true');
  assert.equal(ui.pane('viewport').dataset.current, 'false');
  ui.sectionButtons().find(button => button.dataset.section === 'viewport').click();
  assert.equal(ui.pane('interface').dataset.current, 'false');
  assert.equal(ui.pane('viewport').dataset.current, 'true');
  assert.equal(ui.sectionButtons().find(button => button.dataset.section === 'viewport').getAttribute('aria-current'), 'true');
});

test('Run setup again closes Settings and opens the first-run setup, and Keys can open the shortcuts list (#3310)', testContext => {
  const ui = mountStudio(testContext);
  ui.settingsDialog.showModal();
  ui.settingsDialog.querySelectorAll('button').find(button => button.textContent === 'Run setup again').click();
  assert.equal(ui.settingsDialog.open, false);
  assert.equal(ui.root.querySelector('.crucible-studio-setup-dialog').open, true);
  ui.settingsDialog.showModal();
  ui.settingsDialog.querySelectorAll('button').find(button => button.textContent === 'Show').click();
  assert.equal(ui.settingsDialog.open, false);
  assert.equal(ui.root.querySelector('.crucible-studio-shortcuts-dialog').open, true);
});

test('Reset in a sectioned Settings returns every preference, the new ones too, and keeps setupDone (#3310)', testContext => {
  const saved = new Map();
  const ui = mountStudio(testContext, { preferenceStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } });
  ui.control('motion').value = 'reduced';
  dispatch(ui.control('motion'), 'change');
  ui.control('zoomDirection').value = 'inverted';
  dispatch(ui.control('zoomDirection'), 'change');
  assert.equal(JSON.parse(saved.get('crucible-studio-preferences')).motion, 'reduced');
  ui.settingsDialog.querySelectorAll('button').find(button => button.textContent === 'Reset settings').click();
  const stored = JSON.parse(saved.get('crucible-studio-preferences'));
  assert.equal(stored.motion, 'system');
  assert.equal(stored.zoomDirection, 'normal');
  assert.equal(ui.control('motion').value, 'system');
  assert.equal(ui.root.dataset.motion, 'system');
});

test('the Zoom direction preference inverts the wheel and pinch zoom, is saved and reset (#3310)', testContext => {
  const ui = mountStudio(testContext);
  const distance = () => Math.hypot(...ui.controller.scene.camera.eye.map((value, index) => value - ui.controller.scene.camera.target[index]));
  let before = distance();
  dispatch(ui.canvas, 'wheel', { deltaY: 100 });
  assert.ok(distance() > before, 'normal: scrolling down moves the camera away');
  ui.control('zoomDirection').value = 'inverted';
  dispatch(ui.control('zoomDirection'), 'change');
  before = distance();
  dispatch(ui.canvas, 'wheel', { deltaY: 100 });
  assert.ok(distance() < before, 'inverted: scrolling down brings the camera closer');
  before = distance();
  dispatch(ui.canvas, 'wheel', { deltaY: -2.5, ctrlKey: true });
  assert.ok(distance() > before, 'a pinch (a wheel with Ctrl) follows the same direction');
  assert.equal(ui.studio.preferences.zoomDirection, 'inverted');
});

test('the Motion preference set to Reduced makes the view jump instead of fly, whatever the system says (#3310)', testContext => {
  const ui = mountStudio(testContext);
  ui.controller.orbitCamera({ zoomScale: 6 });
  const goal = ui.controller.frameSelectionPose();
  const distanceToGoal = () => Math.hypot(...ui.controller.scene.camera.eye.map((value, axis) => value - goal.eye[axis]));
  dispatch(ui.dom.document, 'keydown', { key: 'f' });
  assert.ok(distanceToGoal() > 0.01, 'following the system, with no reduced-motion request, the view flies');
  ui.dom.runAnimationFrames(1000);
  ui.dom.runAnimationFrames(2000);
  ui.controller.orbitCamera({ zoomScale: 6 });
  ui.control('motion').value = 'reduced';
  dispatch(ui.control('motion'), 'change');
  assert.equal(ui.root.dataset.motion, 'reduced');
  dispatch(ui.dom.document, 'keydown', { key: 'f' });
  assert.ok(distanceToGoal() < 1e-6, 'with Reduced the view jumps');
});

test('motion and zoom direction are normalised: an unknown value falls back to the default (#3310)', () => {
  const normalised = normalizeStudioPreferences({ motion: 'full', zoomDirection: 'up', moveSnapStep: 1 });
  assert.equal(normalised.motion, STUDIO_PREFERENCE_DEFAULTS.motion);
  assert.equal(normalised.zoomDirection, STUDIO_PREFERENCE_DEFAULTS.zoomDirection);
  assert.equal(normalised.moveSnapStep, 1);
  assert.equal(normalizeStudioPreferences({ motion: 'reduced', zoomDirection: 'inverted' }).motion, 'reduced');
});

test('Interface size zooms the desktop page, where 100% is smaller than the page at its own size, and a browser hides the row', testContext => {
  const zooms = [];
  withShell(testContext, { setInterfaceZoom: factor => zooms.push(factor) });
  const ui = mountStudio(testContext);
  const row = ui.control('interfaceScale').parentNode;
  assert.equal(row.hidden, false);
  assert.equal(zooms.at(-1), 0.9, '100% draws the page a little smaller');
  ui.control('interfaceScale').value = '125';
  dispatch(ui.control('interfaceScale'), 'change');
  assert.equal(ui.studio.preferences.interfaceScale, 125);
  assert.equal(zooms.at(-1), 1.13);
  assert.equal(normalizeStudioPreferences({ interfaceScale: 300 }).interfaceScale, 100, 'a size outside the choices falls back');
});

test('a browser page offers no Interface size, since only the desktop app can zoom', testContext => {
  const ui = mountStudio(testContext);
  assert.equal(ui.control('interfaceScale').parentNode.hidden, true);
});

test('without a host account there is no Account section and no function reads one (#3310)', () => {
  assert.equal(resolveAccountHost(undefined), null);
  assert.equal(resolveAccountHost({}), null);
  assert.equal(resolveAccountHost({ account: { signIn() {} } }), null, 'an account without get() is not one');
  assert.equal(createAccountSection({ documentReference: {}, createElement() {}, createIcon() {}, shell: {} }), null);
});

test('Account shows the signed-out state with one Sign in action, a waiting state and the error when it rejects (#3310)', async testContext => {
  let rejectSignIn;
  let finishSignIn;
  let signInCalls = 0;
  withShell(testContext, {
    account: {
      get: async () => ({ signedIn: false }),
      signIn: () => {
        signInCalls += 1;
        return new Promise((resolve, reject) => {
          finishSignIn = resolve;
          rejectSignIn = reject;
        });
      },
    },
  });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.ok(ui.sectionButtons().some(button => button.dataset.section === 'account'));
  assert.equal(ui.account().dataset.phase, 'signed-out');
  assert.match(ui.account().textContent, /Signed out/);
  assert.deepEqual(ui.accountButtons(), ['Sign in']);
  ui.accountButton('Sign in').click();
  assert.equal(signInCalls, 1);
  assert.equal(ui.account().dataset.phase, 'waiting');
  assert.equal(ui.accountButton('Waiting').disabled, true);
  rejectSignIn(new Error('The browser window was closed.'));
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out');
  assert.match(ui.account().querySelector('.crucible-studio-account-error').textContent, /The browser window was closed\./);
  assert.deepEqual(ui.accountButtons(), ['Sign in'], 'it can be tried again');
  ui.accountButton('Sign in').click();
  finishSignIn();
  await ui.dom.settle();
  assert.equal(ui.account().querySelector('.crucible-studio-account-error'), null, 'a new try clears the old error');
});

test('Account shows a signed-in person with every field, and Sign out, Buy more and Manage billing call the host (#3310)', async testContext => {
  const calls = [];
  let report = { ...FULL_REPORT };
  withShell(testContext, {
    account: {
      get: async () => report,
      signIn: async () => calls.push('signIn'),
      signOut: async () => {
        calls.push('signOut');
        report = { signedIn: false };
      },
      buyCredits: () => calls.push('buyCredits'),
      manageBilling: () => calls.push('manageBilling'),
    },
  });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  const text = ui.account().textContent;
  assert.equal(ui.account().dataset.phase, 'signed-in');
  for (const expected of ['Signed in', 'Sample Person', 'sample.person@example.com', 'Left to use', '1,240 credits left', 'Plan', 'Studio plan']) {
    assert.ok(text.includes(expected), `shows ${expected}`);
  }
  assert.equal(ui.account().querySelector('.crucible-studio-account-avatar').textContent, 'S');
  assert.deepEqual(ui.accountButtons(), ['Sign out', 'Buy more', 'Manage billing']);
  assert.notEqual(ui.account().querySelector('.crucible-studio-account-status svg path').getAttribute('d'), undefined);
  ui.accountButton('Buy more').click();
  ui.accountButton('Manage billing').click();
  ui.accountButton('Sign out').click();
  await ui.dom.settle();
  assert.deepEqual(calls, ['buyCredits', 'manageBilling', 'signOut']);
  assert.equal(ui.account().dataset.phase, 'signed-out', 'the account is read again after signing out');
  assert.deepEqual(ui.accountButtons(), ['Sign in']);
});

test('Account with no optional fields shows only what is known, and offers no Buy more or Manage billing without the functions (#3310)', async testContext => {
  withShell(testContext, { account: { get: async () => ({ signedIn: true }), signIn: async () => {}, signOut: async () => {} } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-in');
  assert.equal(ui.account().querySelector('.crucible-studio-account-who'), null);
  assert.equal(ui.account().querySelector('.crucible-studio-setting'), null, 'no empty value rows');
  assert.deepEqual(ui.accountButtons(), ['Sign out']);
  assert.ok(!ui.account().textContent.includes('undefined'));
});

test('Account takes the initial from the email when there is no name, and shows text only as text (#3310)', async testContext => {
  withShell(testContext, { account: { get: async () => ({ signedIn: true, email: 'ada@example.com', name: 42, remainingText: '<b>5 left</b>' }), signIn: async () => {} } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.equal(ui.account().querySelector('.crucible-studio-account-avatar').textContent, 'A');
  assert.ok(ui.account().textContent.includes('<b>5 left</b>'), 'markup stays text');
  assert.equal(ui.account().querySelector('b'), null);
});

test('the older built-in agent host gets an Account section with its state and sign in only (#3310)', async testContext => {
  let signedIn = false;
  withShell(testContext, { builtInAgent: { isSignedIn: async () => signedIn, signIn: async () => { signedIn = true; return { signedIn: true }; } } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out');
  assert.deepEqual(ui.accountButtons(), ['Sign in']);
  ui.accountButton('Sign in').click();
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-in');
  assert.deepEqual(ui.accountButtons(), [], 'no Sign out, Buy more or Manage billing: the old object has none');
});

test('the host announcing a change makes Account read the account again, and a read that fails shows its message (#3310)', async testContext => {
  let report = { signedIn: false };
  let failing = false;
  withShell(testContext, { account: { get: async () => { if (failing) throw new Error('The host could not answer.'); return report; }, signIn: async () => {} } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out');
  report = { ...FULL_REPORT };
  ui.dom.document.dispatchEvent(ui.dom.document.createEvent('crucible-shell:account-changed'));
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-in');
  failing = true;
  ui.dom.document.dispatchEvent(ui.dom.document.createEvent('crucible-shell:account-changed'));
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out');
  assert.match(ui.account().textContent, /The host could not answer\./);
});

test('disposing Studio removes the account listener from the page (#3310)', async testContext => {
  withShell(testContext, { account: { get: async () => ({ signedIn: false }), signIn: async () => {} } });
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { renderer: createFakeRenderer() });
  testContext.after(() => dom.uninstall());
  assert.equal(dom.document.listeners.filter(entry => entry.type === 'crucible-shell:account-changed').length, 1);
  studio.dispose();
  assert.equal(dom.document.listeners.filter(entry => entry.type === 'crucible-shell:account-changed').length, 0);
});

function deferred() {
  const handle = {};
  handle.promise = new Promise((resolve, reject) => {
    handle.resolve = resolve;
    handle.reject = reject;
  });
  return handle;
}

test('Account with isSignedIn() shows no rows while the host has not answered, then Sign out and Manage billing once, each calling the host once (#3460)', async testContext => {
  const answer = deferred();
  const calls = [];
  withShell(testContext, {
    account: {
      isSignedIn: () => answer.promise,
      signIn: async () => calls.push('signIn'),
      signOut: async () => calls.push('signOut'),
      manageBilling: async () => {
        calls.push('manageBilling');
        return { opened: true };
      },
    },
  });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'loading');
  assert.deepEqual(ui.accountButtons(), [], 'no account rows until the answer settles');
  answer.resolve(true);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-in');
  assert.deepEqual(ui.accountButtons(), ['Sign out', 'Manage billing']);
  ui.accountButton('Manage billing').click();
  await ui.dom.settle();
  assert.deepEqual(calls, ['manageBilling']);
  assert.equal(ui.account().querySelector('.crucible-studio-account-error'), null, 'opened: true shows nothing');
});

test('Account with isSignedIn() reads false, a plain boolean and a rejection as signed in or out, and signs out then reads again (#3460)', async testContext => {
  let signedIn = true;
  let signOutCalls = 0;
  withShell(testContext, { account: { isSignedIn: () => signedIn, signIn: async () => {}, signOut: async () => { signOutCalls += 1; signedIn = false; } } });
  const plainBoolean = mountStudio(testContext);
  await plainBoolean.dom.settle();
  assert.equal(plainBoolean.account().dataset.phase, 'signed-in', 'a plain boolean from an older host works');
  assert.deepEqual(plainBoolean.accountButtons(), ['Sign out'], 'no Manage billing without the function');
  plainBoolean.accountButton('Sign out').click();
  await plainBoolean.dom.settle();
  assert.equal(signOutCalls, 1);
  assert.equal(plainBoolean.account().dataset.phase, 'signed-out', 'isSignedIn is read again after signOut resolves');
  assert.deepEqual(plainBoolean.accountButtons(), ['Sign in']);
});

test('Account counts an isSignedIn() that rejects or throws as signed out, with Sign in and no error (#3460)', async testContext => {
  withShell(testContext, { account: { isSignedIn: async () => { throw new Error('The host is away.'); }, signIn: async () => {}, signOut: async () => {} } });
  const rejected = mountStudio(testContext);
  await rejected.dom.settle();
  assert.equal(rejected.account().dataset.phase, 'signed-out');
  assert.deepEqual(rejected.accountButtons(), ['Sign in']);
  assert.equal(rejected.account().querySelector('.crucible-studio-account-error'), null);
  withShell(testContext, { account: { isSignedIn: () => { throw new Error('Thrown at once.'); }, signIn: async () => {} } });
  const thrown = mountStudio(testContext);
  await thrown.dom.settle();
  assert.equal(thrown.account().dataset.phase, 'signed-out');
});

test('Account keeps showing the person, credits and plan from get() when isSignedIn() says signed in (#3460)', async testContext => {
  withShell(testContext, { account: { isSignedIn: async () => true, get: async () => FULL_REPORT, signOut: async () => {}, buyCredits: () => {}, manageBilling: async () => ({ opened: true }) } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  for (const expected of ['Sample Person', 'sample.person@example.com', 'Left to use', '1,240 credits left', 'Studio plan']) {
    assert.ok(ui.account().textContent.includes(expected), `shows ${expected}`);
  }
  assert.deepEqual(ui.accountButtons(), ['Sign out', 'Buy more', 'Manage billing']);
});

test('Manage billing shows the bounded reason when it did not open, and the message when it rejects (#3460)', async testContext => {
  const outcomes = [{ opened: false, reason: `No portal ${'x'.repeat(400)}` }, { opened: false }, new Error('The billing page is down.')];
  withShell(testContext, {
    account: {
      isSignedIn: async () => true,
      manageBilling: async () => {
        const outcome = outcomes.shift();
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  const problem = () => ui.account().querySelector('.crucible-studio-account-error');
  ui.accountButton('Manage billing').click();
  await ui.dom.settle();
  assert.match(problem().textContent, /^No portal x+$/);
  assert.ok(problem().textContent.length <= 200, 'the reason is bounded');
  assert.equal(problem().getAttribute('role'), 'alert');
  ui.accountButton('Manage billing').click();
  await ui.dom.settle();
  assert.match(problem().textContent, /Billing could not be opened\./, 'no reason falls back to plain words');
  ui.accountButton('Manage billing').click();
  await ui.dom.settle();
  assert.match(problem().textContent, /The billing page is down\./);
});

test('Buy more shows the bounded reason when it did not open, and the message when it rejects (#3765)', async testContext => {
  const outcomes = [{ opened: false, reason: 'No checkout available' }, new Error('The checkout page is down.')];
  withShell(testContext, {
    account: {
      isSignedIn: async () => true,
      buyCredits: async () => {
        const outcome = outcomes.shift();
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  const problem = () => ui.account().querySelector('.crucible-studio-account-error');
  ui.accountButton('Buy more').click();
  await ui.dom.settle();
  assert.match(problem().textContent, /^No checkout available$/);
  assert.equal(problem().getAttribute('role'), 'alert');
  ui.accountButton('Buy more').click();
  await ui.dom.settle();
  assert.match(problem().textContent, /The checkout page is down\./);
});

test('Account drops a slower answer that comes after a newer one (#3460)', async testContext => {
  const [first, second] = [deferred(), deferred()];
  const answers = [first, second];
  withShell(testContext, { account: { isSignedIn: () => answers.shift().promise, signIn: async () => {} } });
  const ui = mountStudio(testContext);
  ui.dom.document.dispatchEvent(ui.dom.document.createEvent('crucible-shell:account-changed'));
  await ui.dom.settle();
  second.resolve(false);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out');
  first.resolve(true);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-out', 'the older answer does not win');
});

test('Account drops an answer that arrives after Settings was closed, and reads again when it opens (#3460)', async testContext => {
  const [initial, whileOpen, nextOpening] = [deferred(), deferred(), deferred()];
  const answers = [initial, whileOpen, nextOpening];
  withShell(testContext, { account: { isSignedIn: () => answers.shift().promise, signIn: async () => {} } });
  const ui = mountStudio(testContext);
  initial.resolve(false);
  await ui.dom.settle();
  openSettingsFromMenu(ui);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'loading', 'opening Settings shows no rows until the host answers');
  ui.settingsDialog.close();
  whileOpen.resolve(true);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'loading', 'the answer to a closed Settings is dropped');
  openSettingsFromMenu(ui);
  nextOpening.resolve(true);
  await ui.dom.settle();
  assert.equal(ui.account().dataset.phase, 'signed-in');
});

function openSettingsFromMenu(ui) {
  ui.root.querySelectorAll('button').find(button => button.textContent.trim().startsWith('Settings')).click();
}

function cssRule(selector) {
  const start = STUDIO_CSS.indexOf(`${selector} {`);
  assert.ok(start >= 0, `a rule for ${selector}`);
  return STUDIO_CSS.slice(start, STUDIO_CSS.indexOf('}', start));
}

test('Done is the one primary button of Settings; Reset settings and Run setup again stay secondary (#3310)', testContext => {
  const ui = mountStudio(testContext);
  const buttonNamed = label => ui.settingsDialog.querySelectorAll('.crucible-studio-dialog-actions button').find(button => button.textContent === label);
  assert.ok(buttonNamed('Done').className.split(/\s+/).includes('crucible-studio-dialog-primary'));
  assert.equal(buttonNamed('Reset settings').className.includes('primary'), false);
  assert.equal(buttonNamed('Run setup again').className.includes('primary'), false);
  assert.equal(ui.settingsDialog.querySelectorAll('.crucible-studio-dialog-primary').length, 1);
  assert.match(STUDIO_CSS, /button\.crucible-studio-dialog-primary,\s*\.crucible-studio dialog button\.crucible-studio-setup-primary \{[^}]*background: var\(--studio-text\)/, 'it shares the look of the setup dialog\'s primary button');
  assert.equal(ui.settingsDialog.querySelectorAll('[autofocus]').length, 0, 'no control grabs focus on open');
});

test('Settings opens the same way every time: first section, focus on the dialog itself, rings drawn inside (#3310)', testContext => {
  const ui = mountStudio(testContext);
  for (const section of ['interface', 'viewport', 'keys', 'interface']) {
    ui.sectionButtons().find(button => button.dataset.section === section).click();
    openSettingsFromMenu(ui);
    assert.equal(ui.dom.document.activeElement, ui.settingsDialog, `focus after opening with ${section} chosen before`);
    assert.equal(ui.pane('interface').dataset.current, 'true');
    assert.equal(ui.pane(section).dataset.current, String(section === 'interface'));
    ui.settingsDialog.close();
  }
  assert.equal(ui.settingsDialog.tabIndex, -1);
  assert.match(cssRule('.crucible-studio-settings-dialog :focus-visible'), /outline-offset: -2px/);
  assert.match(cssRule('.crucible-studio-settings-dialog:focus'), /outline: none/);
});

test('A Settings section with more rows than fit scrolls its rows and keeps the dialog one height (#3310)', () => {
  assert.match(cssRule('.crucible-studio dialog.crucible-studio-settings-dialog'), /block-size: min\(\d+px, calc\(100vh - 48px\)\)/);
  assert.doesNotMatch(cssRule('.crucible-studio dialog.crucible-studio-settings-dialog'), /max-block-size/);
  const rows = cssRule('.crucible-studio-settings-rows');
  assert.match(rows, /overflow-y: auto/);
  assert.match(rows, /min-block-size: 0/);
  assert.match(cssRule('.crucible-studio-settings-pane'), /grid-template-rows: auto minmax\(0, 1fr\)/);
  assert.match(cssRule('.crucible-studio dialog.crucible-studio-settings-dialog[open]'), /gap: var\(--studio-space-16\)/, 'the rows end 16 px above the footer');
  assert.match(cssRule('.crucible-studio dialog.crucible-studio-settings-dialog[open]'), /padding: var\(--studio-space-24\)/, 'one inset on all four sides');
  assert.match(cssRule('.crucible-studio dialog.crucible-studio-settings-dialog h2'), /text-box: trim-both cap alphabetic/);
});

// Icons at main entries (#3310): each main action leads with its own glyph, a plain close has none, and nothing beside it repeats it.
function leadingGlyph(button) {
  const icon = button.querySelector('svg');
  if (!icon) return null;
  assert.equal(button.children[0], icon, `${button.textContent}: the icon comes before the label`);
  assert.equal(icon.getAttribute('aria-hidden'), 'true', `${button.textContent}: the icon is hidden from assistive technology`);
  return icon.querySelector('path').getAttribute('d');
}

function assertActionIcons(buttons, expected, where) {
  const seen = [];
  for (const [label, actionName] of Object.entries(expected)) {
    const button = buttons.find(candidate => candidate.textContent === label);
    assert.ok(button, `${where}: ${label} is there, and its text is its accessible name`);
    const glyph = leadingGlyph(button);
    if (actionName === null) {
      assert.equal(glyph, null, `${where}: ${label} stays text only`);
      continue;
    }
    assert.equal(glyph, STUDIO_ICON_PATHS[STUDIO_SETTINGS_ACTION_ICONS[actionName]], `${where}: ${label} leads with ${STUDIO_SETTINGS_ACTION_ICONS[actionName]}`);
    assert.ok(!seen.includes(glyph), `${where}: ${label} repeats the icon of a button beside it`);
    seen.push(glyph);
  }
  return seen;
}

test('Account actions lead with a door in, a door out, a coin and a card, and Done and the footer follow the same rule (#3310)', async testContext => {
  withShell(testContext, { account: { get: async () => FULL_REPORT, signIn: async () => {}, signOut: async () => {}, buyCredits: () => {}, manageBilling: () => {} } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  const accountButtons = ui.settingsDialog.querySelectorAll('.crucible-studio-account button');
  const accountGlyphs = assertActionIcons(accountButtons, { 'Sign out': 'signOut', 'Buy more': 'buyCredits', 'Manage billing': 'manageBilling' }, 'signed in');
  const titleGlyph = ui.pane('account').querySelector('h3 svg').querySelector('path').getAttribute('d');
  assert.ok(!accountGlyphs.includes(titleGlyph), 'no button repeats the icon of the Account title');
  assert.notEqual(STUDIO_ICON_PATHS.signOut, STUDIO_ICON_PATHS.signIn, 'the two doors differ');
  const footerButtons = ui.settingsDialog.querySelectorAll('.crucible-studio-dialog-actions button');
  assertActionIcons(footerButtons, { 'Run setup again': 'runSetup', 'Reset settings': 'reset', Done: null }, 'footer');
  assert.ok(STUDIO_CSS.includes('.crucible-studio button[data-action-icon] { gap: var(--studio-space-8); }'), 'icon and label sit 8 px apart');
});

test('the signed-out Account offers Sign in with a door-in icon, also while it waits (#3310)', async testContext => {
  withShell(testContext, { account: { get: async () => ({ signedIn: false }), signIn: () => new Promise(() => {}) } });
  const ui = mountStudio(testContext);
  await ui.dom.settle();
  assertActionIcons(ui.settingsDialog.querySelectorAll('.crucible-studio-account button'), { 'Sign in': 'signIn' }, 'signed out');
  ui.accountButton('Sign in').click();
  await ui.dom.settle();
  assertActionIcons(ui.settingsDialog.querySelectorAll('.crucible-studio-account button'), { Waiting: 'signIn' }, 'waiting');
});

test('the Chat text setting sets the chat font size a host reads, and keeps a size it does not know out', async testContext => {
  const { STUDIO_CHAT_TEXT_PIXELS, normalizeStudioPreferences } = await import('../src/studio-preferences.js');
  assert.equal(normalizeStudioPreferences({ chatTextSize: 'large' }).chatTextSize, 'large');
  assert.equal(normalizeStudioPreferences({ chatTextSize: 'huge' }).chatTextSize, 'medium');
  const ui = mountStudio(testContext);
  assert.equal(ui.root.style.getPropertyValue('--studio-chat-font-size'), `${STUDIO_CHAT_TEXT_PIXELS.medium}px`);
});

test('Settings AI Agents section copies MCP setup, toggles AI workflow preferences, and resets cleanly', async testContext => {
  withShell(testContext, {
    agentHarnesses: {
      getSetupPrompt: async () => 'MCP prompt',
    },
  });
  const ui = mountStudio(testContext);
  ui.sectionButtons().find(button => button.dataset.section === 'ai-agents').click();
  await ui.dom.settle();
  const pane = ui.pane('ai-agents');
  assert.equal(pane.dataset.current, 'true');
  const mcpRow = pane.descendants().find(element => element.dataset?.status === 'mcp');
  assert.ok(mcpRow);
  const copyButton = pane.descendants().find(element => element.dataset?.action === 'copy-prompt');
  copyButton.click();
  await ui.dom.settle();
  assert.equal(copyButton.textContent, 'Copied');

  const attachControl = pane.descendants().find(element => element.dataset?.setting === 'aiAutoAttachSelection');
  attachControl.checked = false;
  dispatch(attachControl, 'change');
  assert.equal(ui.studio.preferences.aiAutoAttachSelection, false);

  ui.settingsDialog.querySelectorAll('button').find(button => button.textContent === 'Reset settings').click();
  assert.equal(ui.studio.preferences.aiAutoAttachSelection, true);
  assert.equal(attachControl.checked, true);
});

test('the thought bubble preference defaults to partial, is one select next to Agent cursor, is saved, reset and normalised (#4104)', testContext => {
  const saved = new Map();
  const ui = mountStudio(testContext, { preferenceStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) } });
  assert.equal(STUDIO_PREFERENCE_DEFAULTS.agentThoughtBubble, 'partial');
  assert.equal(ui.studio.preferences.agentThoughtBubble, 'partial');
  const control = ui.control('agentThoughtBubble');
  assert.equal(control.tagName.toLowerCase(), 'select', 'one select, drawn like the other multi-value rows');
  assert.deepEqual(control.querySelectorAll('option').map(option => [option.value, option.textContent]), [['partial', 'Partial'], ['verbose', 'Verbose'], ['off', 'Off']]);
  const rows = STUDIO_SETTING_SECTIONS.find(section => section.id === 'viewport').rows.map(row => row[0]);
  assert.equal(rows[rows.indexOf('agentCursorVisible') + 1], 'agentThoughtBubble');
  control.value = 'verbose';
  dispatch(control, 'change');
  assert.equal(JSON.parse(saved.get('crucible-studio-preferences')).agentThoughtBubble, 'verbose');
  assert.equal(normalizeStudioPreferences({ agentThoughtBubble: 'loud' }).agentThoughtBubble, 'partial');
  assert.equal(normalizeStudioPreferences({ agentThoughtBubble: 'off' }).agentThoughtBubble, 'off');
  ui.settingsDialog.querySelectorAll('button').find(button => button.textContent === 'Reset settings').click();
  assert.equal(JSON.parse(saved.get('crucible-studio-preferences')).agentThoughtBubble, 'partial');
});

test('the Studio handle pushes a thought and an agent kind to the cursor, and the cursor setting and the thought mode gate it (#4104)', testContext => {
  const ui = mountStudio(testContext);
  const cursor = ui.root.querySelector('.crucible-studio-agent-cursor');
  const thoughtBody = cursor.querySelector('.crucible-studio-agent-thought');
  assert.equal(ui.studio.setAgentThought({ text: 'Checking the lights. Moving the orb now', state: 'thinking' }), true);
  assert.equal(thoughtBody.hidden, false);
  assert.equal(thoughtBody.dataset.mode, 'partial');
  assert.equal(ui.studio.setAgentKind('crucible'), true);
  const markSlot = cursor.querySelector('.crucible-studio-agent-mark');
  assert.equal(markSlot.hidden, false, 'the mascot sits in the label');
  assert.equal(ui.studio.setAgentKind('unknown-agent'), false);
  assert.equal(markSlot.hidden, false, 'an agent without art of its own wears the default mascot');
  assert.equal(markSlot.querySelectorAll('path').length >= 1, true);
  const [{ id: nodeId }] = ui.studio.exportRecipe().nodes;
  assert.equal(ui.studio.setAgentThought({ text: 'Moving the node', state: 'working', nodeId }), true);
  assert.equal(cursor.dataset.nodeId, nodeId, 'a nodeId that exists in the scene sends the cursor there');
  assert.equal(ui.studio.setAgentThought({ text: 'Moving the node', state: 'working', nodeId: 'no-such-node' }), true, 'an id that is not in the scene is ignored');
  assert.throws(() => ui.studio.setAgentThought({ text: 'Hello', state: 'dreaming' }), /thought state must be one of/);
  ui.studio.setPreference('agentThoughtBubble', 'off');
  assert.equal(thoughtBody.hidden, true, 'off takes the thought away at once');
  assert.equal(ui.studio.setAgentThought({ text: 'Hello', state: 'thinking' }), false);
  ui.studio.setPreference('agentThoughtBubble', 'verbose');
  ui.studio.setPreference('agentCursorVisible', false);
  assert.equal(ui.studio.setAgentThought({ text: 'Hello', state: 'thinking' }), false, 'no cursor, no thought');
  assert.equal(cursor.hidden, true);
  assert.throws(() => ui.studio.setAgentKind('Not An Id'), /short lowercase id/);
});
