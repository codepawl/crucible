import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { PLAN_BACKDROP_PART_NAME, createPlanBackdrop, planBackdropFootprint } from '../src/studio-plan-backdrop.js';
import { mountPlanBackdropPanel } from '../src/studio-plan-backdrop-ui.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

function fakeDecoder(width, height, closed = []) {
  return async file => ({ image: { width, height, close: () => closed.push(file.name) }, width, height });
}

const planFile = (size = 1000, name = 'plan.png') => ({ name, size });

test('the footprint follows the stated width and the aspect, and swaps on an odd turn', () => {
  assert.deepEqual(planBackdropFootprint({ imageWidth: 1000, imageHeight: 500, widthMetres: 10, quarterTurns: 0 }), { x: 10, z: 5 });
  assert.deepEqual(planBackdropFootprint({ imageWidth: 1000, imageHeight: 500, widthMetres: 10, quarterTurns: 1 }), { x: 5, z: 10 });
  assert.deepEqual(planBackdropFootprint({ imageWidth: 1000, imageHeight: 500, widthMetres: 10, quarterTurns: 2 }), { x: 10, z: 5 });
});

test('the backdrop is one flat unlit quad with no shadows, at the stated size, above the floor', async () => {
  const backdrop = createPlanBackdrop({ decodeImage: fakeDecoder(1000, 500) });
  assert.deepEqual(backdrop.parts(), [], 'nothing is drawn before a picture is picked');
  await backdrop.setFile(planFile());
  const [part] = backdrop.parts();
  assert.equal(part.name, PLAN_BACKDROP_PART_NAME);
  assert.equal(part.material.tag, 'unlit');
  assert.equal(part.castShadow, false);
  assert.equal(part.receiveShadow, false);
  const xs = [0, 1, 2, 3].map(corner => part.geometry.positions[corner * 3]);
  const zs = [0, 1, 2, 3].map(corner => part.geometry.positions[corner * 3 + 2]);
  assert.equal(Math.max(...xs) - Math.min(...xs), 10, 'a 10 m wide picture spans 10 m');
  assert.equal(Math.max(...zs) - Math.min(...zs), 5, 'and its height follows the aspect');
  assert.ok(part.matrix[13] > 0.019 && part.matrix[13] < 0.0212, 'above the viewport floor and under the grid lines');
  assert.equal(backdrop.parts(), backdrop.parts(), 'parts are kept until something changes');
  backdrop.setWidth(20);
  assert.equal(Math.max(...[0, 1, 2, 3].map(corner => backdrop.parts()[0].geometry.positions[corner * 3])), 10, 'now 20 m wide, so a half width of 10');
});

test('rotating turns the picture a quarter and swaps the footprint, and four turns come back', async () => {
  const backdrop = createPlanBackdrop({ decodeImage: fakeDecoder(1000, 500) });
  await backdrop.setFile(planFile());
  const upright = [...backdrop.parts()[0].geometry.uvs];
  backdrop.rotate();
  const turned = backdrop.parts()[0];
  assert.deepEqual(backdrop.footprint, { x: 5, z: 10 });
  assert.notDeepEqual([...turned.geometry.uvs], upright);
  assert.deepEqual([...turned.geometry.uvs.slice(0, 2)], [0, 1], 'the top-left corner of the footprint now shows the old bottom-left of the picture');
  backdrop.rotate();
  backdrop.rotate();
  backdrop.rotate();
  assert.deepEqual([...backdrop.parts()[0].geometry.uvs], upright);
});

test('opacity is held between 0 and 1 and the width between its limits', async () => {
  const backdrop = createPlanBackdrop({ decodeImage: fakeDecoder(10, 10) });
  await backdrop.setFile(planFile());
  backdrop.setOpacity(4);
  assert.equal(backdrop.opacity, 1);
  backdrop.setOpacity(-2);
  assert.equal(backdrop.opacity, 0);
  assert.equal(backdrop.parts()[0].material.opacity, 0);
  backdrop.setWidth(0);
  assert.equal(backdrop.widthMetres, 0.1);
  backdrop.setWidth(99999);
  assert.equal(backdrop.widthMetres, 1000);
  assert.throws(() => backdrop.setWidth('wide'), /number of metres/);
});

test('hiding draws nothing and showing brings it back', async () => {
  const backdrop = createPlanBackdrop({ decodeImage: fakeDecoder(10, 10) });
  await backdrop.setFile(planFile());
  backdrop.setShown(false);
  assert.deepEqual(backdrop.parts(), []);
  backdrop.setShown(true);
  assert.equal(backdrop.parts().length, 1);
});

test('a picture over 16 MB or over 8192 px a side is refused with what to pick instead', async () => {
  const closed = [];
  const heavy = createPlanBackdrop({ decodeImage: fakeDecoder(100, 100, closed) });
  await assert.rejects(() => heavy.setFile(planFile(17 * 1024 * 1024)), /under 16 MB/);
  const wide = createPlanBackdrop({ decodeImage: fakeDecoder(8193, 100, closed) });
  await assert.rejects(() => wide.setFile(planFile(1000, 'wide.png')), /no larger than 8192 px/);
  assert.deepEqual(closed, ['wide.png'], 'the refused decode is released');
  assert.equal(wide.hasImage, false);
  assert.deepEqual(wide.parts(), []);
});

test('replacing, clearing and disposing release the texture', async () => {
  const closed = [];
  const backdrop = createPlanBackdrop({ decodeImage: fakeDecoder(10, 10, closed) });
  await backdrop.setFile(planFile(10, 'first.png'));
  await backdrop.setFile(planFile(10, 'second.png'));
  assert.deepEqual(closed, ['first.png']);
  backdrop.setWidth(30);
  backdrop.clear();
  assert.deepEqual(closed, ['first.png', 'second.png']);
  assert.equal(backdrop.widthMetres, 10, 'a removed backdrop forgets its width');
  await backdrop.setFile(planFile(10, 'third.png'));
  backdrop.dispose();
  assert.deepEqual(closed, ['first.png', 'second.png', 'third.png']);
});

test('the panel picks a file, rotates, removes, and nothing lands in the recipe', async testContext => {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene({ format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }], nodes: [{ id: 'box-1', geometry: 'box', material: 'clay' }], camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 } }) });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  const makeElement = (documentReference, tagName, properties = {}, ...children) => {
    const element = documentReference.createElement(tagName);
    for (const [key, value] of Object.entries(properties)) {
      if (key === 'attributes') Object.entries(value).forEach(([name, text]) => element.setAttribute(name, String(text)));
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else element[key] = value;
    }
    element.append(...children);
    return element;
  };
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const errors = [];
  let frames = 0;
  const closed = [];
  const panel = mountPlanBackdropPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: (documentReference, name) => { studioIconPath(name); return documentReference.createElement('span'); },
    container,
    requestFrame: () => { frames += 1; },
    announce: () => {},
    announceError: message => errors.push(message),
    decodeImage: fakeDecoder(400, 200, closed),
  });
  const recipeBefore = JSON.stringify(controller.scene.exportRecipe());
  const widthInput = byDataset(container, 'planBackdropWidth', 'true');
  assert.equal(widthInput.disabled, true, 'the controls wait for a picture');

  await panel.pick(planFile(100));
  assert.equal(panel.backdrop.hasImage, true);
  assert.equal(widthInput.disabled, false);
  assert.ok(frames > 0, 'the viewport is asked to redraw');
  widthInput.value = '8';
  dispatch(widthInput, 'change');
  assert.deepEqual(panel.backdrop.footprint, { x: 8, z: 4 });
  byDataset(container, 'planBackdropRotate', 'true').click();
  assert.deepEqual(panel.backdrop.footprint, { x: 4, z: 8 });
  assert.equal(JSON.stringify(controller.scene.exportRecipe()), recipeBefore, 'the backdrop is not in the recipe');

  await panel.pick(planFile(20 * 1024 * 1024));
  assert.match(errors.at(-1), /Pick a plan image under 16 MB/);
  byDataset(container, 'planBackdropRemove', 'true').click();
  assert.equal(panel.backdrop.hasImage, false);
  assert.deepEqual(closed, ['plan.png']);
});

test('a scene opened from a file says so in its load notice, so Studio can drop the backdrop, while an agent edit does not', testContext => {
  const recipe = { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'box', type: 'box' }], materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }], nodes: [{ id: 'box-1', geometry: 'box', material: 'clay' }], camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 } };
  const loads = [];
  const controller = createStudioController({ scene: createAgentScene(recipe), onChange: detail => { if (detail.kind === 'load') loads.push(detail.label); } });
  testContext.after(() => controller.dispose());
  controller.loadRecipe(recipe);
  controller.loadRecipe(recipe, { label: 'Agent edit' });
  assert.deepEqual(loads, ['Open scene', 'Agent edit']);
});
