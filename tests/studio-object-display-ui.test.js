import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { mountObjectExtrasPanel } from '../src/studio-object-extras-ui.js';
import { setPartsDisplay } from '../src/part-display.js';
import { allByAttribute, byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeElement(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'attributes') Object.entries(value).forEach(([name, attributeValue]) => element.setAttribute(name, String(attributeValue)));
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else element[key] = value;
  }
  element.append(...children);
  return element;
}

function makeIcon(documentReference, iconName) {
  studioIconPath(iconName);
  return documentReference.createElement('span');
}

function sampleRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }],
    nodes: [
      { id: 'box-1', label: 'Box', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] },
      { id: 'box-2', label: 'Second', geometry: 'box', material: 'clay', translation: [2, 0.5, 0] },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

function mountPanel(testContext) {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(sampleRecipe()) });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const errors = [];
  const panel = mountObjectExtrasPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    selectedNodeIds: () => controller.selectedNodeIds,
    announce: () => {},
    announceError: message => errors.push(message),
  });
  const nodeOf = id => controller.exportRecipe().nodes.find(node => node.id === id);
  const selectableSwitch = () => allByAttribute(panel.renderSection.body, 'aria-label', 'Selectable')[0];
  const rendersSwitch = () => allByAttribute(panel.renderSection.body, 'aria-label', 'Show in renders')[0];
  const displaySelect = () => byDataset(panel.element, 'nodeDisplay', 'true');
  return { controller, panel, errors, nodeOf, selectableSwitch, rendersSwitch, displaySelect };
}

test('Display, Selectable and Show in renders set one part, each in one undo step', testContext => {
  const { controller, panel, errors, nodeOf, selectableSwitch, rendersSwitch, displaySelect } = mountPanel(testContext);
  controller.selectNode('box-1');
  panel.sync();
  assert.deepEqual([...displaySelect().children].map(option => option.textContent), ['Textured', 'Wire', 'Bounds']);
  assert.equal(displaySelect().value, 'solid');
  assert.equal(selectableSwitch().getAttribute('aria-checked'), 'true');
  assert.equal(rendersSwitch().getAttribute('aria-checked'), 'true');

  displaySelect().value = 'wire';
  dispatch(displaySelect(), 'change');
  assert.equal(nodeOf('box-1').properties.display, 'wire');
  selectableSwitch().click();
  assert.equal(nodeOf('box-1').properties.selectable, false);
  rendersSwitch().click();
  assert.equal(nodeOf('box-1').properties.render, false);
  assert.equal(selectableSwitch().getAttribute('aria-checked'), 'false');
  assert.equal(rendersSwitch().getAttribute('aria-checked'), 'false');

  assert.equal(controller.undo(), true);
  assert.equal(nodeOf('box-1').properties.render, undefined);
  assert.equal(nodeOf('box-1').properties.selectable, false);
  assert.equal(controller.undo(), true);
  assert.equal(nodeOf('box-1').properties.selectable, undefined);
  assert.equal(controller.undo(), true);
  assert.equal(nodeOf('box-1').properties, undefined);
  assert.equal(controller.redo(), true);
  assert.equal(nodeOf('box-1').properties.display, 'wire');
  assert.deepEqual(errors, []);
});

test('a multi-selection edits every part and shows a mixed state when parts differ', testContext => {
  const { controller, panel, nodeOf, selectableSwitch, displaySelect } = mountPanel(testContext);
  controller.selectNode('box-1');
  panel.sync();
  displaySelect().value = 'bounds';
  dispatch(displaySelect(), 'change');
  selectableSwitch().click();

  controller.selectNodes(['box-1', 'box-2']);
  panel.sync();
  assert.equal(displaySelect().dataset.mixed, 'true');
  assert.equal(selectableSwitch().getAttribute('aria-checked'), 'mixed');

  selectableSwitch().click();
  assert.equal(nodeOf('box-1').properties.selectable, undefined);
  assert.equal(nodeOf('box-2').properties, undefined);
  assert.equal(selectableSwitch().getAttribute('aria-checked'), 'true');

  displaySelect().value = 'wire';
  dispatch(displaySelect(), 'change');
  assert.equal(nodeOf('box-1').properties.display, 'wire');
  assert.equal(nodeOf('box-2').properties.display, 'wire');
  assert.equal(displaySelect().dataset.mixed, 'false');
  assert.equal(controller.undo(), true);
  assert.equal(nodeOf('box-1').properties.display, 'bounds');
  assert.equal(nodeOf('box-2').properties, undefined);
});

test('the recipe after a panel change equals what the set-display operator makes for the same input', testContext => {
  const { controller, panel, selectableSwitch, rendersSwitch, displaySelect } = mountPanel(testContext);
  controller.selectNodes(['box-1', 'box-2']);
  panel.sync();
  displaySelect().value = 'bounds';
  dispatch(displaySelect(), 'change');
  selectableSwitch().click();
  rendersSwitch().click();

  const reference = createAgentScene(sampleRecipe());
  setPartsDisplay(reference, { parts: ['box-1', 'box-2'], display: 'bounds' });
  setPartsDisplay(reference, { parts: ['box-1', 'box-2'], selectable: false });
  setPartsDisplay(reference, { parts: ['box-1', 'box-2'], render: false });
  assert.equal(JSON.stringify(controller.exportRecipe()), JSON.stringify(reference.exportRecipe()));
});

test('the controls are off with nothing selected and on again for one part', testContext => {
  const { controller, panel, nodeOf, selectableSwitch, displaySelect } = mountPanel(testContext);
  controller.selectNodes([]);
  panel.sync();
  assert.equal(displaySelect().disabled, true);
  assert.equal(selectableSwitch().disabled, true);
  controller.selectNode('box-2');
  panel.sync();
  assert.equal(displaySelect().disabled, false);
  selectableSwitch().click();
  assert.equal(nodeOf('box-2').properties.selectable, false);
});
