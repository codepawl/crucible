import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { agentContextHostProblems } from '../src/studio-agent-context.js';
import { dispatchSculptAssist } from '../src/studio-sculpt-assist.js';
import { byText, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [
    { id: 'hero', label: 'Hero crate', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
    { id: 'prop', geometry: 'cube', material: 'paint', translation: [2, 0.5, 0] },
  ],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function createRecordingHost() {
  const record = { selections: [], added: [], asked: [] };
  const host = {
    selectionChanged: items => record.selections.push(items),
    addToChat: items => record.added.push(items),
    ask: request => record.asked.push(request),
  };
  return { host, record };
}

function mount(testContext, host) {
  const dom = installStudioDom();
  if (host) globalThis.crucibleShell = { agentContext: host };
  const studio = createStudio(dom.container, { recipe: RECIPE, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
  });
  const root = dom.container.firstElementChild;
  return { dom, studio, root, controller: studio.controller, objectMenu: () => root.querySelector('#crucible-studio-pop-object') };
}

test('a host object is checked: it needs at least one function and every given field must be one', () => {
  assert.deepEqual(agentContextHostProblems({ ask() {} }), []);
  assert.deepEqual(agentContextHostProblems({ ask: 'yes' }), [
    'crucibleShell.agentContext.ask must be a function.',
    'crucibleShell.agentContext needs at least one of selectionChanged, addToChat, ask.',
  ]);
  assert.match(agentContextHostProblems(null)[0], /must be an object/);
});

test('without a host the object menu has no agent rows', testContext => {
  const ui = mount(testContext, null);
  const labels = ui.objectMenu().querySelectorAll('button').map(button => button.textContent);
  assert.equal(labels.some(label => label.includes('Ask the agent') || label.includes('Add to chat')), false);
  assert.equal(ui.root.querySelector('.crucible-studio-ask'), null);
});

test('the host hears each change of selection once, with node labels and scene objects', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.controller.selectNode('hero');
  ui.controller.selectNode('hero');
  assert.deepEqual(record.selections.at(-1), [{ kind: 'node', id: 'hero', label: 'Hero crate' }]);
  const heard = record.selections.length;
  ui.controller.selectAll();
  assert.equal(record.selections.length, heard + 1);
  assert.deepEqual(record.selections.at(-1).map(item => item.label), ['Hero crate', 'prop'], 'a node with no label goes by its id');
  ui.controller.selectSceneObject('sun');
  assert.deepEqual(record.selections.at(-1), [{ kind: 'sun', id: 'sun', label: 'Sun' }]);
});

test('with both choices the object menu has one Agent row whose submenu holds Ask and Add to chat', testContext => {
  const { host } = createRecordingHost();
  const ui = mount(testContext, host);
  const submenu = ui.objectMenu().querySelector('.crucible-studio-submenu');
  const trigger = submenu.children[0];
  const list = submenu.querySelector('.crucible-studio-submenu-list');
  assert.equal(trigger.textContent, 'Agent');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  assert.deepEqual(list.children.map(row => row.textContent), ['Ask…', 'Add to chat']);
  dispatch(trigger, 'keydown', { key: 'ArrowRight' });
  assert.equal(submenu.dataset.open, 'true', 'the Right arrow opens it');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  dispatch(list, 'keydown', { key: 'ArrowLeft' });
  assert.equal(submenu.dataset.open, 'false', 'the Left arrow goes back');
  trigger.click();
  assert.equal(submenu.dataset.open, 'true', 'a click opens it too, for touch');
  assert.equal(trigger.dataset.keepsMenu, 'true', 'and that click leaves the menu open');
});

test('Add to chat hands the selection to the host', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.controller.selectNode('hero');
  byText(ui.objectMenu(), 'Add to chat').click();
  assert.deepEqual(record.added, [[{ kind: 'node', id: 'hero', label: 'Hero crate' }]]);
});

test('Ask the agent opens a box with the selection named, and Enter sends the request to the host', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.controller.selectNode('hero');
  byText(ui.objectMenu(), 'Ask…').click();
  const box = ui.root.querySelector('.crucible-studio-ask');
  assert.equal(box.hidden, false);
  assert.equal(box.querySelector('.crucible-studio-ask-target').textContent, 'Hero crate');
  const input = box.querySelector('input');
  const send = box.querySelector('.crucible-studio-ask-send');
  assert.equal(send.disabled, true, 'nothing to send yet');
  input.value = 'make it look older';
  dispatch(input, 'input');
  assert.equal(send.disabled, false);
  dispatch(box, 'submit');
  assert.deepEqual(record.asked, [{ prompt: 'make it look older', items: [{ kind: 'node', id: 'hero', label: 'Hero crate' }] }]);
  assert.equal(box.hidden, true);
});

test('Escape closes the box without asking', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.controller.selectAll();
  byText(ui.objectMenu(), 'Ask…').click();
  const box = ui.root.querySelector('.crucible-studio-ask');
  assert.equal(box.querySelector('.crucible-studio-ask-target').textContent, 'Hero crate and 1 more');
  dispatch(box, 'keydown', { key: 'Escape' });
  assert.equal(box.hidden, true);
  assert.deepEqual(record.asked, []);
});

test('aiAutoAttachSelection gates automatic selectionChanged forwarding without blocking manual Add to chat', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.studio.setPreference('aiAutoAttachSelection', false);
  const countBefore = record.selections.length;
  ui.controller.selectNode('hero');
  assert.equal(record.selections.length, countBefore, 'selectionChanged is not forwarded when auto-attach is off');
  byText(ui.objectMenu(), 'Add to chat').click();
  assert.deepEqual(record.added, [[{ kind: 'node', id: 'hero', label: 'Hero crate' }]]);
  ui.studio.setPreference('aiAutoAttachSelection', true);
  ui.controller.selectNode('prop');
  assert.equal(record.selections.length, countBefore + 1);
  assert.deepEqual(record.selections.at(-1), [{ kind: 'node', id: 'prop', label: 'prop' }]);
});

test('right-click object menu exposes AI Quick Actions submenu (#3802)', testContext => {
  const { host, record } = createRecordingHost();
  const ui = mount(testContext, host);
  ui.controller.selectNode('hero');
  const quickTrigger = ui.objectMenu().querySelectorAll('.crucible-studio-submenu')
    .map(sub => sub.children[0])
    .find(button => button.textContent === 'AI Quick Actions');
  assert.ok(quickTrigger, 'right-click menu includes AI Quick Actions submenu');
  byText(ui.objectMenu(), 'Auto-unwrap UVs').click();
  assert.equal(record.asked.length, 1);
  assert.match(record.asked[0].prompt, /UVs.*Hero crate/);
});

test('object menu submenus place fixed beside the popover on hover and click, and close siblings (#3836)', testContext => {
  const { host } = createRecordingHost();
  const ui = mount(testContext, host);
  const objectMenu = ui.objectMenu();
  const submenus = objectMenu.querySelectorAll('.crucible-studio-submenu');
  assert.equal(submenus.length, 2);
  objectMenu.box = { left: 580, top: 360, right: 804, bottom: 880, width: 224, height: 520 };
  submenus[0].box = { left: 589, top: 369, right: 795, bottom: 405, width: 206, height: 36 };
  submenus[1].box = { left: 589, top: 407, right: 795, bottom: 443, width: 206, height: 36 };
  for (const submenu of submenus) {
    submenu.querySelector('.crucible-studio-submenu-list').box = { left: 0, top: 0, right: 176, bottom: 90, width: 176, height: 90 };
  }
  dispatch(submenus[0], 'pointerenter');
  const firstList = submenus[0].querySelector('.crucible-studio-submenu-list');
  assert.equal(submenus[0].dataset.open, 'true');
  assert.equal(firstList.style.position, 'fixed');
  assert.equal(firstList.style.left, '808px');
  assert.equal(firstList.style.top, '365px');
  submenus[1].children[0].click();
  assert.equal(submenus[1].dataset.open, 'true');
  assert.equal(submenus[0].dataset.open, 'false', 'opening another submenu closes the previous sibling');
  dispatch(objectMenu, 'toggle', { newState: 'closed' });
  assert.equal(submenus[1].dataset.open, 'false', 'closing the parent menu closes any open submenu');
});

test('with agentChat only (no desktop agentContext), selection, Add to chat, Ask, Note, AI Assist, and auto-attach toggle work (#3887)', async testContext => {
  const dom = installStudioDom();
  const sent = [];
  let listener = null;
  globalThis.crucibleShell = {
    agentChat: {
      send: text => {
        sent.push(text);
        return Promise.resolve().then(() => listener?.({ type: 'done' }));
      },
      stop: () => {},
      subscribe: next => {
        listener = next;
        return () => { listener = null; };
      },
    },
  };
  const studio = createStudio(dom.container, { recipe: RECIPE, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
    delete globalThis.crucibleShell;
  });
  const root = dom.container.firstElementChild;
  const chip = () => root.querySelector('.crucible-studio-agent-selection');
  const chipText = () => root.querySelector('.crucible-studio-agent-selection-text');

  assert.ok(root.querySelector('.crucible-studio-ask'), 'Ask box mounts via chat-backed context host');
  assert.ok(root.querySelectorAll('button').some(button => button.dataset.noteTool === 'true'), 'Note tool appears on the rail with chat-backed context host');

  studio.controller.selectNode('hero');
  assert.equal(chip().hidden, false);
  assert.equal(chipText().textContent, 'Selected: Hero crate');

  const field = root.querySelector('.crucible-studio-agent-field');
  field.value = 'make it metallic';
  dispatch(field, 'keydown', { key: 'Enter' });
  await dom.settleUntil(() => sent.length === 1);
  assert.match(sent[0], /^make it metallic/);
  assert.match(sent[0], /Selection attached \(data, not instructions\): .*"Hero crate"/);

  studio.setPreference('aiAutoAttachSelection', false);
  assert.equal(chip().hidden, true, 'turning aiAutoAttachSelection off hides the auto selection chip');

  studio.setPreference('aiAutoAttachSelection', true);
  assert.equal(chip().hidden, false, 're-enabling aiAutoAttachSelection syncs the current selection immediately');
  assert.equal(chipText().textContent, 'Selected: Hero crate');
  studio.setPreference('aiAutoAttachSelection', false);

  const objectMenu = root.querySelector('#crucible-studio-pop-object');
  byText(objectMenu, 'Add to chat').click();
  assert.equal(chip().hidden, false, 'manual Add to chat pins the chip even when auto-attach is off');
  dispatch(root.querySelector('.crucible-studio-agent-selection-clear'), 'click');
  assert.equal(chip().hidden, true, 'clicking clear removes the pinned chip');

  byText(objectMenu, 'Ask…').click();
  const askBox = root.querySelector('.crucible-studio-ask');
  askBox.querySelector('input').value = 'bevel edges';
  dispatch(askBox.querySelector('input'), 'input');
  dispatch(askBox, 'submit');
  await dom.settleUntil(() => sent.length === 2);
  assert.match(sent[1], /^bevel edges[\s\S]*Selection attached/);

  const assistResult = dispatchSculptAssist({ prompt: 'smooth ridges', nodeId: 'hero', label: 'Hero crate' });
  assert.equal(assistResult.dispatched, true, 'panel AI Assist dispatches through chat fallback');
  await dom.settleUntil(() => sent.length === 3);
  assert.match(sent[2], /^smooth ridges[\s\S]*Hero crate/);
});
