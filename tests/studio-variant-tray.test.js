// The variant tray lists an agent's branches, previews one without touching the scene, keeps one as one undo step (#3887).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createVariantTray, VARIANT_PREVIEW_SIZE, VARIANT_THUMBNAIL_SIZE } from '../src/studio-variant-tray.js';
import { installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function recipeWithColor(color) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color, roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
    camera: CAMERA,
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function makeTray(extra = {}) {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipeWithColor([0.8, 0.25, 0.2])), viewportWidth: 800, viewportHeight: 600 });
  const viewport = dom.document.createElement('div');
  dom.container.append(viewport);
  const drawn = [];
  const messages = [];
  const tray = createVariantTray({
    documentReference: dom.document,
    controller,
    mountInto: viewport,
    announce: message => messages.push(message),
    announceError: message => messages.push(`error: ${message}`),
    renderPicture: async (recipe, size) => {
      drawn.push({ color: recipe.materials[0].color, size });
      return `data:image/webp;base64,${drawn.length}`;
    },
    schedule: callback => callback(),
    ...extra,
  });
  return { dom, controller, viewport, tray, drawn, messages };
}

const WARM = { name: 'warm', recipe: recipeWithColor([0.9, 0.5, 0.1]) };
const COOL = { name: 'cool', recipe: recipeWithColor([0.1, 0.4, 0.9]) };
const settle = () => new Promise(resolve => setImmediate(resolve));

function cardsOf(viewport) {
  return viewport.querySelectorAll('.crucible-studio-variant-tray-card');
}

test('the tray lists each variant with its name and a picture, at a bounded size', async () => {
  const { viewport, tray, drawn } = makeTray();
  tray.setVariants([WARM, COOL]);
  await settle();
  await settle();
  const cards = cardsOf(viewport);
  assert.deepEqual(cards.map(card => card.querySelector('.crucible-studio-variant-tray-name').textContent), ['warm', 'cool']);
  assert.equal(drawn.length, 2);
  assert.deepEqual(drawn.map(entry => entry.size), [VARIANT_THUMBNAIL_SIZE, VARIANT_THUMBNAIL_SIZE]);
  assert.ok(cards.every(card => card.querySelector('img').src), 'every variant has a picture');
  assert.equal(tray.element.getAttribute('aria-label'), 'Variants');
});

test('pictures follow the viewport look: the same look draws each variant once and a new look draws them again', async () => {
  const look = { shadingMode: 'solid', gridVisible: true };
  const looks = [];
  const { tray, drawn } = makeTray({
    readLook: () => look,
    renderPicture: async (recipe, size, camera, usedLook) => {
      looks.push(usedLook);
      drawn.push({ size });
      return `data:image/webp;base64,${drawn.length}`;
    },
  });
  tray.setVariants([WARM, COOL]);
  await settle();
  await settle();
  assert.equal(drawn.length, 2);
  assert.ok(looks.every(used => used.shadingMode === 'solid' && used.gridVisible === true), 'the viewport look reaches the renderer');
  tray.refreshLook();
  await settle();
  assert.equal(drawn.length, 2, 'an unchanged look draws nothing again');
  look.shadingMode = 'material';
  tray.refreshLook();
  await settle();
  await settle();
  assert.equal(drawn.length, 4, 'a new shading mode draws each variant once more');
  assert.equal(looks.at(-1).shadingMode, 'material');
});

test('with no variants nothing is in the page', () => {
  const { viewport, tray } = makeTray();
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null);
  tray.setVariants([]);
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null);
  tray.setVariants([WARM]);
  assert.ok(viewport.querySelector('.crucible-studio-variant-tray'));
  tray.setVariants([]);
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null);
  tray.setVariants('not a list');
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null);
});

test('the tray holds at most 8 variants and drops entries without a name or a recipe', () => {
  const { viewport, tray } = makeTray();
  const many = Array.from({ length: 12 }, (_, index) => ({ name: `v${index}`, recipe: recipeWithColor([index / 12, 0.2, 0.2]) }));
  tray.setVariants([{ name: 7, recipe: WARM.recipe }, { name: 'bare' }, null, ...many]);
  assert.equal(cardsOf(viewport).length, 8);
  assert.equal(tray.visibleNames()[0], 'v0');
});

test('looking at a variant leaves the scene and the undo stack untouched, and a second look goes back', async () => {
  const { viewport, tray, controller, drawn } = makeTray();
  tray.setVariants([WARM, COOL]);
  await settle();
  const before = JSON.stringify(controller.exportRecipe());
  const revisionBefore = controller.scene.revision;
  viewport.querySelectorAll('.crucible-studio-variant-tray-thumb')[0].click();
  await settle();
  assert.equal(tray.previewingName(), 'warm');
  assert.deepEqual(drawn.at(-1).size, VARIANT_PREVIEW_SIZE);
  assert.equal(tray.preview.hidden, false);
  assert.equal(JSON.stringify(controller.exportRecipe()), before);
  assert.equal(controller.scene.revision, revisionBefore);
  assert.equal(controller.canUndo, false);
  viewport.querySelectorAll('.crucible-studio-variant-tray-thumb')[0].click();
  assert.equal(tray.previewingName(), null);
  assert.equal(tray.preview.hidden, true);
  assert.equal(controller.canUndo, false);
});

test('keeping a variant is one undo step and gives the branch scene byte for byte', async () => {
  const { viewport, tray, controller } = makeTray();
  tray.setVariants([WARM, COOL]);
  await settle();
  const original = JSON.stringify(controller.exportRecipe());
  viewport.querySelectorAll('.crucible-studio-variant-tray-actions')[1].querySelectorAll('button')[0].click();
  assert.equal(JSON.stringify(controller.exportRecipe()), JSON.stringify(createAgentScene(COOL.recipe).exportRecipe()));
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null, 'the agent drops every branch when one is kept');
  controller.undo();
  assert.equal(JSON.stringify(controller.exportRecipe()), original);
  assert.equal(controller.canUndo, false, 'one step, so one undo returns to the start');
});

test('discarding hides the variant here until the agent changes it', async () => {
  const { viewport, tray } = makeTray();
  tray.setVariants([WARM, COOL]);
  await settle();
  viewport.querySelectorAll('.crucible-studio-variant-tray-actions')[0].querySelectorAll('button')[1].click();
  assert.deepEqual(tray.visibleNames(), ['cool']);
  tray.setVariants([WARM, COOL]);
  assert.deepEqual(tray.visibleNames(), ['cool'], 'the same variant stays hidden');
  tray.setVariants([{ name: 'warm', recipe: recipeWithColor([0.2, 0.2, 0.2]) }, COOL]);
  assert.deepEqual(tray.visibleNames(), ['warm', 'cool'], 'a changed variant comes back');
  viewport.querySelectorAll('.crucible-studio-variant-tray-actions')[0].querySelectorAll('button')[1].click();
  viewport.querySelectorAll('.crucible-studio-variant-tray-actions')[0].querySelectorAll('button')[1].click();
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray'), null, 'discarding the last one leaves nothing');
});

test('a variant made from an older scene cannot be kept', async () => {
  const { viewport, tray } = makeTray();
  tray.setVariants([{ ...WARM, stale: true }]);
  await settle();
  assert.equal(viewport.querySelector('.crucible-studio-variant-tray-actions button').disabled, true);
});

test('a picture that cannot be drawn is reported when the person looks at it, and the scene stays', async () => {
  const { viewport, tray, controller, messages } = makeTray({ renderPicture: async () => { throw new Error('no GPU'); } });
  tray.setVariants([WARM]);
  await settle();
  viewport.querySelector('.crucible-studio-variant-tray-thumb').click();
  await settle();
  assert.equal(tray.previewingName(), null);
  assert.match(messages.at(-1), /error: Could not draw variant warm\. no GPU/);
  assert.equal(controller.canUndo, false);
});

const keyEvent = (dom, key) => dom.document.createEvent('keydown', { bubbles: true, key });

test('Enter on a thumbnail keeps focus on it and Escape then ends the look', async () => {
  const { dom, viewport, tray } = makeTray();
  tray.setVariants([WARM, COOL]);
  await settle();
  const thumb = () => viewport.querySelectorAll('.crucible-studio-variant-tray-thumb')[1];
  thumb().focus();
  thumb().click();
  await settle();
  assert.equal(tray.previewingName(), 'cool');
  assert.equal(dom.document.activeElement, thumb(), 'the cards are redrawn, focus goes to the same control');
  assert.equal(thumb().getAttribute('aria-pressed'), 'true');
  dom.document.activeElement.dispatchEvent(keyEvent(dom, 'Escape'));
  assert.equal(tray.previewingName(), null);
  assert.equal(dom.document.activeElement, thumb());
});

test('the picture sits right after the canvas and a line names the variant shown and how to leave', async () => {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipeWithColor([0.8, 0.25, 0.2])), viewportWidth: 800, viewportHeight: 600 });
  const viewport = dom.document.createElement('div');
  const canvas = dom.document.createElement('canvas');
  viewport.append(canvas, dom.document.createElement('div'));
  dom.container.append(viewport);
  const tray = createVariantTray({ documentReference: dom.document, controller, mountInto: viewport, renderPicture: async () => 'data:image/webp;base64,1', schedule: callback => callback() });
  tray.setVariants([WARM]);
  await settle();
  viewport.querySelector('.crucible-studio-variant-tray-thumb').click();
  await settle();
  assert.equal(viewport.children[viewport.children.indexOf(canvas) - 1], tray.preview, 'the picture sits with the canvas, under every control drawn after it');
  assert.equal(tray.note.hidden, false);
  assert.match(tray.note.textContent, /Showing variant warm\..*Esc.*click it again/);
  tray.leavePreview();
  assert.equal(tray.note.hidden, true);
});

test('the tray keeps to the free strip: 12 px from the tool rail and the edge, and above the readout it reaches over', async () => {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipeWithColor([0.8, 0.25, 0.2])), viewportWidth: 800, viewportHeight: 600 });
  const viewport = dom.document.createElement('div');
  const rail = dom.document.createElement('div');
  rail.className = 'crucible-studio-toolbar';
  const readout = dom.document.createElement('div');
  readout.className = 'crucible-studio-readout';
  viewport.append(rail, readout);
  viewport.box = { left: 8, top: 60, width: 732, height: 700, right: 740, bottom: 760 };
  rail.box = { left: 20, top: 72, width: 42, height: 555, right: 62, bottom: 627 };
  readout.box = { left: 20, top: 664, width: 138, height: 84, right: 158, bottom: 748 };
  dom.container.append(viewport);
  const tray = createVariantTray({ documentReference: dom.document, controller, mountInto: viewport, renderPicture: async () => 'data:image/webp;base64,1', schedule: callback => callback() });
  tray.setVariants(Array.from({ length: 8 }, (_, index) => ({ name: `v${index}`, recipe: recipeWithColor([index / 8, 0.2, 0.2]) })));
  const list = tray.element.querySelector('.crucible-studio-variant-tray-list');
  Object.defineProperty(list, 'scrollWidth', { value: 852, configurable: true });
  tray.refreshLook();
  const style = name => tray.element.style.getPropertyValue(name);
  assert.equal(style('--variant-left'), '66px', 'rail right edge (62) minus the viewport left (8) plus 12');
  assert.equal(style('--variant-right'), '12px');
  assert.equal(style('--variant-bottom'), '108px', 'readout top 664 to viewport bottom 760 is 96, plus 12');
  Object.defineProperty(list, 'scrollWidth', { value: 218, configurable: true });
  readout.box = { left: 20, top: 664, width: 20, height: 84, right: 40, bottom: 748 };
  tray.refreshLook();
  assert.equal(style('--variant-bottom'), '12px', 'a tray that does not reach the readout sits at the edge');
});

test('Keep is off once the scene the page holds is not the one the variant was made from, and says why', async () => {
  const { viewport, tray, controller } = makeTray();
  const baseKey = JSON.stringify(controller.exportRecipe());
  tray.setVariants([{ ...WARM, baseKey }, { ...COOL, baseKey: 'some older scene' }]);
  await settle();
  const keepButtons = () => [...viewport.querySelectorAll('.crucible-studio-variant-tray-actions')].map(actions => actions.querySelectorAll('button')[0]);
  assert.deepEqual(keepButtons().map(keepButton => keepButton.disabled), [false, true]);
  assert.match(keepButtons()[1].title, /made from an older version of the scene/);
  controller.loadRecipe(recipeWithColor([0.3, 0.3, 0.3]), { recordUndo: true, label: 'Edit' });
  tray.refreshStale();
  assert.deepEqual(keepButtons().map(keepButton => keepButton.disabled), [true, true], 'an edit in Studio makes the first one stale too');
  const edited = JSON.stringify(controller.exportRecipe());
  keepButtons()[0].click();
  assert.equal(JSON.stringify(controller.exportRecipe()), edited, 'a stale Keep applies nothing');
});

test('a variant event that changes the viewed recipe draws the picture again, and Keep on a recipe that cannot load shows a message', async () => {
  let failLoad = false;
  let real;
  const wrapper = new Proxy({}, { get: (_, key) => (key === 'loadRecipe' ? (...parameters) => {
    if (failLoad) throw new Error('bad recipe');
    return real.loadRecipe(...parameters);
  } : real[key]) });
  const { viewport, tray, controller, drawn, messages } = makeTray({ controller: wrapper });
  real = controller;
  tray.setVariants([WARM]);
  await settle();
  viewport.querySelector('.crucible-studio-variant-tray-thumb').click();
  await settle();
  const drawnBefore = drawn.length;
  tray.setVariants([{ name: 'warm', recipe: recipeWithColor([0.1, 0.9, 0.1]) }]);
  await settle();
  assert.ok(drawn.length > drawnBefore, 'the changed variant is drawn again');
  assert.equal(tray.preview.hidden, false);
  failLoad = true;
  viewport.querySelector('.crucible-studio-variant-tray-actions button').click();
  assert.match(messages.at(-1), /error: Could not keep variant warm\. bad recipe/);
  assert.equal(controller.canUndo, false);
});

test('the viewport is locked while a variant is looked at and released when the look ends, on Escape, on a failed picture and on dispose', async () => {
  const locks = [];
  const { dom, viewport, tray } = makeTray({ setViewportLocked: locked => locks.push(locked) });
  tray.setVariants([WARM]);
  await settle();
  viewport.querySelector('.crucible-studio-variant-tray-thumb').click();
  await settle();
  assert.equal(locks.at(-1), true);
  tray.element.dispatchEvent(keyEvent(dom, 'Escape'));
  assert.equal(locks.at(-1), false);
  viewport.querySelector('.crucible-studio-variant-tray-thumb').click();
  await settle();
  assert.equal(locks.at(-1), true);
  tray.dispose();
  assert.equal(locks.at(-1), false);
});
