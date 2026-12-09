import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function mount(testContext, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { renderer: createFakeRenderer(), ...options });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  return { dom, studio, root, leftColumn: root.querySelector('.crucible-studio-side-left') };
}

test('the left dock column is hidden and takes no width until a host adds a card', testContext => {
  const ui = mount(testContext);
  assert.equal(ui.leftColumn.hasAttribute('hidden'), true);
  assert.equal(ui.root.dataset.leftDock, 'false');
  const element = ui.dom.document.createElement('div');
  const handle = ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element, side: 'left' });
  assert.equal(ui.leftColumn.hasAttribute('hidden'), false);
  assert.equal(ui.root.dataset.leftDock, 'true');
  assert.ok(handle.element.parentNode === ui.leftColumn);
  assert.ok(handle.element.className.includes('crucible-studio-dock'), 'the card wears the dock card markup');
  assert.equal(handle.element.querySelector('.crucible-studio-dock-title').textContent.trim(), 'Agent');
  assert.equal(handle.element.querySelector('.crucible-studio-dock-body').children.length, 1, 'the host element is the card body');
  handle.remove();
  assert.equal(ui.leftColumn.hasAttribute('hidden'), true);
  assert.equal(ui.root.dataset.leftDock, 'false');
});

test('a card collapses from its head, and a card for the right column joins the Scene and Properties cards', testContext => {
  const ui = mount(testContext);
  const element = ui.dom.document.createElement('div');
  const card = ui.studio.addDockCard({ id: 'notes', title: 'Notes', element }).element;
  const minimize = card.querySelector('.crucible-studio-dock-head button');
  minimize.click();
  assert.equal(card.dataset.minimized, 'true');
  assert.equal(minimize.getAttribute('aria-expanded'), 'false');
  minimize.click();
  assert.equal(card.dataset.minimized, 'false');
  const right = ui.studio.addDockCard({ id: 'side-note', title: 'Side', element: ui.dom.document.createElement('div'), side: 'right' });
  assert.equal(right.element.parentNode.className, 'crucible-studio-side');
  assert.equal(ui.leftColumn.hasAttribute('hidden'), false);
});

test('the left column width is a remembered preference changed by its grip', testContext => {
  const ui = mount(testContext);
  ui.studio.addDockCard({ id: 'agent', title: 'Agent', element: ui.dom.document.createElement('div') });
  const grip = ui.leftColumn.querySelector('.crucible-studio-grip-left-width');
  assert.equal(grip.getAttribute('role'), 'separator');
  dispatch(grip, 'keydown', { key: 'ArrowRight' });
  assert.equal(grip.getAttribute('aria-valuenow'), '300');
  dispatch(grip, 'dblclick');
  assert.equal(grip.getAttribute('aria-valuenow'), '284');
});

test('addDockCard says what to pass when the call is wrong', testContext => {
  const ui = mount(testContext);
  const element = ui.dom.document.createElement('div');
  assert.throws(() => ui.studio.addDockCard({ title: 'x', element }), /id/);
  assert.throws(() => ui.studio.addDockCard({ id: 'a', element }), /title/);
  assert.throws(() => ui.studio.addDockCard({ id: 'a', title: 'x' }), /element/);
  assert.throws(() => ui.studio.addDockCard({ id: 'a', title: 'x', element, side: 'top' }), /left, right/);
});

test('an element a host script appends with data-crucible-dock-card becomes a card in that column', testContext => {
  const dom = installStudioDom();
  const hostElement = dom.document.createElement('div');
  for (const [name, value] of Object.entries({ 'data-crucible-dock-card': 'agent', 'data-title': 'Agent', 'data-icon': 'agent', 'data-side': 'left' })) hostElement.setAttribute(name, value);
  dom.document.body.append(hostElement);
  const studio = createStudio(dom.container, { renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  const card = root.querySelector('.crucible-studio-side-left').querySelector('.crucible-studio-dock-card');
  assert.ok(card, 'the column holds a card');
  assert.equal(card.querySelector('.crucible-studio-dock-title').textContent.trim(), 'Agent');
  assert.ok(card.querySelector('.crucible-studio-dock-body').children[0] === hostElement, 'the host element is the card body');
  assert.equal(root.dataset.leftDock, 'true');
});

test('the left dock records desktop platform, folds to a rail on narrow viewports, and hides when compact (#3765)', testContext => {
  const previousShell = globalThis.crucibleShell;
  globalThis.crucibleShell = { platform: 'darwin' };
  testContext.after(() => {
    if (previousShell === undefined) delete globalThis.crucibleShell;
    else globalThis.crucibleShell = previousShell;
  });
  const ui = mount(testContext, { desktop: {} });
  assert.equal(ui.root.dataset.desktop, 'true');
  assert.equal(ui.root.dataset.desktopPlatform, 'darwin');
  ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element: ui.dom.document.createElement('div') });
  const resize = () => ui.dom.observers.resize.forEach(observer => observer.callback([]));

  ui.root.clientWidth = 1280;
  resize();
  assert.notEqual(ui.root.dataset.compact, 'true');
  assert.equal(ui.root.dataset.leftPanelRailed, 'false');
  assert.equal(ui.leftColumn.hasAttribute('hidden'), false);

  ui.root.clientWidth = 900;
  resize();
  assert.notEqual(ui.root.dataset.compact, 'true');
  assert.equal(ui.root.dataset.leftPanelRailed, 'true');
  assert.equal(ui.leftColumn.hasAttribute('hidden'), false);
  ui.leftColumn.querySelector('.crucible-studio-panel-rail button').click();
  assert.equal(ui.root.dataset.leftPanelRailed, 'false', 'clicking the folded rail icon opens the left dock on narrow viewports');

  ui.root.clientWidth = 720;
  resize();
  assert.equal(ui.root.dataset.compact, 'true');
  assert.equal(ui.leftColumn.hasAttribute('hidden'), true);
  assert.equal(ui.root.dataset.leftDock, 'false');

  ui.root.clientWidth = 1280;
  resize();
  assert.notEqual(ui.root.dataset.compact, 'true');
  assert.equal(ui.root.dataset.leftPanelRailed, 'false');
  assert.equal(ui.leftColumn.hasAttribute('hidden'), false);
});

test('a sole left card uses foldLeft and switches to vertical minimize when another left card joins (#3793)', testContext => {
  const ui = mount(testContext);
  const agent = ui.studio.addDockCard({ id: 'agent', title: 'Agent', icon: 'agent', element: ui.dom.document.createElement('div'), side: 'left' });
  const agentBtn = agent.element.querySelector('.crucible-studio-dock-head button');
  assert.equal(agentBtn.dataset.icon, 'foldLeft');

  const second = ui.studio.addDockCard({ id: 'notes', title: 'Notes', icon: 'note', element: ui.dom.document.createElement('div'), side: 'left' });
  assert.equal(agentBtn.dataset.icon, 'minimize');
  assert.equal(second.element.querySelector('.crucible-studio-dock-head button').dataset.icon, 'minimize');

  second.remove();
  assert.equal(agentBtn.dataset.icon, 'foldLeft');

  const right = ui.studio.addDockCard({ id: 'side-note', title: 'Side', icon: 'note', element: ui.dom.document.createElement('div'), side: 'right' });
  assert.equal(right.element.querySelector('.crucible-studio-dock-head button').dataset.icon, 'minimize');
});
