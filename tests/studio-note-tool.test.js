import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio } from '../src/studio.js';
import { noteItems } from '../src/studio-note-tool.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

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
const VIEWPORT_BOX = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };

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
  const viewport = root.querySelector('.crucible-studio-viewport');
  viewport.box = VIEWPORT_BOX;
  studio.renderNow();
  const toolGroup = root.querySelectorAll('.crucible-studio-group').find(group => group.getAttribute('aria-label') === 'Transform tool');
  return {
    root,
    viewport,
    canvas: viewport.querySelector('canvas'),
    controller: studio.controller,
    noteButton: () => toolGroup.children.find(button => button.dataset.noteTool === 'true'),
    selectButton: () => toolGroup.children.find(button => button.dataset.tool === 'select'),
    noteBox: () => root.querySelectorAll('.crucible-studio-ask').at(-1),
  };
}

function press(element, points) {
  const [first, ...rest] = points;
  dispatch(element, 'pointerdown', { clientX: first[0], clientY: first[1] });
  for (const [clientX, clientY] of rest) dispatch(element, 'pointermove', { clientX, clientY });
  const last = points.at(-1);
  dispatch(element, 'pointerup', { clientX: last[0], clientY: last[1] });
}

function send(box, text) {
  const input = box.querySelector('input');
  input.value = text;
  dispatch(input, 'input');
  dispatch(box, 'submit');
}

test('a pin names the object and the point where it was marked, cut to the label limit', () => {
  const recipe = { nodes: [{ id: 'hull', label: 'Hull' }] };
  assert.deepEqual(noteItems({ kind: 'pin' }, [{ id: 'hull', point: [1.234, 0.4, -3] }], recipe), [{ kind: 'node', id: 'hull', label: 'Hull, marked at 1.23, 0.4, -3' }]);
  assert.deepEqual(noteItems({ kind: 'pin' }, [null], recipe), [], 'a pin on empty sky marks nothing');
  const longName = { nodes: [{ id: 'long', label: 'x'.repeat(200) }] };
  assert.equal(noteItems({ kind: 'pin' }, [{ id: 'long', point: [0, 0, 0] }], longName)[0].label.length, 120);
});

test('a lasso lists what fills the circled area, largest first, and drops slivers', () => {
  const recipe = { nodes: [{ id: 'hull', label: 'Hull' }, { id: 'mast' }] };
  const hits = [...Array(60).fill({ id: 'hull' }), ...Array(38).fill({ id: 'mast' }), { id: 'flag' }, null];
  assert.deepEqual(noteItems({ kind: 'lasso' }, hits, recipe), [
    { kind: 'node', id: 'hull', label: 'Hull, 60% of the circled area' },
    { kind: 'node', id: 'mast', label: 'mast, 38% of the circled area' },
  ]);
  assert.deepEqual(noteItems({ kind: 'lasso' }, [{ id: 'flag' }, ...Array(99).fill(null)], recipe), [{ kind: 'node', id: 'flag', label: 'flag, 1% of the circled area' }], 'the largest part stays even when small');
});

test('the Note tool shows on the rail only when the host can ask its agent', testContext => {
  const plain = mount(testContext);
  assert.equal(plain.noteButton(), undefined);
});

test('a click with the Note tool pins the object under it and sends the note with that point', testContext => {
  const asked = [];
  const ui = mount(testContext, { ask: request => asked.push(request) });
  const noteButton = ui.noteButton();
  assert.equal(noteButton.getAttribute('aria-label'), 'Note for the agent');
  noteButton.click();
  assert.equal(noteButton.getAttribute('aria-pressed'), 'true');
  assert.equal(ui.selectButton().getAttribute('aria-pressed'), 'false', 'one tool shows as on at a time');
  assert.equal(ui.root.dataset.noteTool, 'on');

  const selectedBefore = ui.controller.selectedNodeId;
  press(ui.canvas, [[400, 300]]);
  assert.equal(ui.controller.selectedNodeId, selectedBefore, 'a note press does not select');
  const box = ui.noteBox();
  assert.equal(box.hidden, false);
  assert.match(box.querySelector('.crucible-studio-ask-target').textContent, /^Hero crate, marked at /);
  const marks = ui.viewport.querySelector('.crucible-studio-note-marks');
  assert.equal(marks.hasAttribute('hidden'), false, 'the pin shows where it was placed');
  send(box, 'make this corner rusty');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].prompt, 'make this corner rusty');
  assert.equal(asked[0].items[0].id, 'hero');
  assert.match(asked[0].items[0].label, /^Hero crate, marked at -?\d/);
  assert.equal(box.hidden, true);
  assert.equal(marks.hasAttribute('hidden'), true, 'sending clears the mark');
});

test('a drag with the Note tool circles a region and names each object by how much of it shows', testContext => {
  const asked = [];
  const ui = mount(testContext, { ask: request => asked.push(request) });
  ui.noteButton().click();
  press(ui.canvas, [[300, 200], [500, 200], [500, 400], [300, 400], [300, 210]]);
  const box = ui.noteBox();
  assert.equal(box.hidden, false);
  send(box, 'warmer light here');
  assert.equal(asked[0].items[0].id, 'hero');
  assert.match(asked[0].items[0].label, /^Hero crate, \d+% of the circled area$/);
});

test('a note press on empty sky says so, and another tool turns Note off', testContext => {
  const ui = mount(testContext, { ask: () => {} });
  ui.noteButton().click();
  press(ui.canvas, [[5, 5]]);
  assert.equal(ui.noteBox().hidden, true);
  assert.match(ui.root.querySelector('.crucible-studio-status')?.textContent ?? '', /Nothing there to note/);
  ui.selectButton().click();
  assert.equal(ui.noteButton().getAttribute('aria-pressed'), 'false');
  assert.equal(ui.selectButton().getAttribute('aria-pressed'), 'true');
  assert.equal(ui.root.dataset.noteTool, 'off');
});
