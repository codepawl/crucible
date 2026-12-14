import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { mountObjectExtrasPanel } from '../src/studio-object-extras-ui.js';
import { allByAttribute, byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeElement(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'attributes') {
      Object.entries(value).forEach(([attr, attrValue]) => element.setAttribute(attr, String(attrValue)));
    } else if (key === 'dataset') {
      Object.assign(element.dataset, value);
    } else {
      element[key] = value;
    }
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
    geometries: [
      { id: 'box', type: 'box' },
      { id: 'sheet', type: 'plane', segments: 2 },
    ],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }],
    nodes: [
      { id: 'box-1', label: 'Box', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] },
      { id: 'card', label: 'Card', geometry: 'sheet', material: 'clay', translation: [2, 1, 0] },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

test('studio-object-extras-ui controls holdout, shadowCatcher, shadowOnly, decal, depthLayer, billboard, and relations', async testContext => {
  const dom = installStudioDom();
  const scene = createAgentScene(sampleRecipe());
  const controller = createStudioController({ scene });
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

  assert.equal(panel.renderSection.group.dataset.open, 'false');
  assert.equal(panel.relationsSection.group.dataset.open, 'false');

  controller.selectNode('box-1');
  panel.sync();
  const switches = allByAttribute(panel.renderSection.body, 'role', 'switch');
  // switches order: selectable, show in renders, holdout, shadowCatcher, shadowOnly, decal, billboard, billboard alwaysOnTop
  const boxNode = () => controller.exportRecipe().nodes.find(node => node.id === 'box-1');
  switches[2].click();
  assert.equal(boxNode().holdout, true);
  switches[3].click();
  assert.equal(boxNode().holdout, false);
  assert.equal(boxNode().shadowCatcher, true);
  switches[4].click();
  assert.equal(boxNode().shadowCatcher, false);
  assert.equal(boxNode().shadowOnly, true);
  switches[5].click();

  const depthSelect = byDataset(panel.element, 'nodeDepthLayer', 'true');
  depthSelect.value = '2';
  dispatch(depthSelect, 'change');

  assert.equal(boxNode().decal, true);
  assert.equal(boxNode().depthLayer, 2);

  const kindSelect = byDataset(panel.element, 'relationKind', 'true');
  const targetSelect = byDataset(panel.element, 'relationTarget', 'true');
  kindSelect.value = 'flush';
  dispatch(kindSelect, 'change');
  targetSelect.value = 'card';
  byDataset(panel.element, 'relationAdd', 'true').click();
  await dom.settleUntil(() => (boxNode().relations?.length ?? 0) === 1);
  assert.equal(boxNode().relations[0].kind, 'flush');

  kindSelect.value = 'level';
  dispatch(kindSelect, 'change');
  byDataset(panel.element, 'relationAdd', 'true').click();
  await dom.settleUntil(() => (boxNode().relations?.length ?? 0) === 2);
  assert.equal(boxNode().relations[1].kind, 'level');

  byDataset(panel.element, 'relationRemove', '0').click();
  await dom.settleUntil(() => (boxNode().relations?.length ?? 0) === 1);
  assert.equal(boxNode().relations[0].kind, 'level');

  controller.selectNode('card');
  panel.sync();
  switches[6].click();
  await dom.settleUntil(() => Boolean(controller.exportRecipe().nodes.find(node => node.id === 'card')?.billboard));
  const cardBillboard = controller.exportRecipe().nodes.find(node => node.id === 'card').billboard;
  assert.equal(cardBillboard.screenHeight, 0.08);

  switches[6].click();
  await dom.settleUntil(() => controller.exportRecipe().nodes.find(node => node.id === 'card')?.billboard === undefined);
  assert.equal(errors.length, 0);
});
