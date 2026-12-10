import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { mountCollectionsPanel } from '../src/studio-collections-ui.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { byDataset, installStudioDom } from './support/studio-dom.mjs';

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
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }],
    nodes: [
      { id: 'hero', label: 'Hero', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] },
      { id: 'prop', label: 'Prop', geometry: 'box', material: 'clay', translation: [2, 0.5, 0] },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

test('studio-collections-ui creates, hides, assigns, and deletes collections cleanly', async testContext => {
  const dom = installStudioDom();
  const scene = createAgentScene(sampleRecipe());
  const controller = createStudioController({ scene });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });

  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const notices = [];
  const errors = [];

  const panel = mountCollectionsPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    selectedNodeIds: () => controller.selectedNodeIds,
    announce: message => notices.push(message),
    announceError: message => errors.push(message),
  });
  panel.sync();

  assert.equal(panel.element.dataset.open, 'false');
  byDataset(panel.element, 'collectionsToggle', 'true').click();
  assert.equal(panel.element.dataset.open, 'true');

  byDataset(panel.element, 'collectionAdd', 'true').click();
  assert.match(errors.at(-1), /Enter a collection name/);

  const nameInput = byDataset(panel.element, 'collectionNameInput', 'true');
  nameInput.value = 'Props';
  byDataset(panel.element, 'collectionAdd', 'true').click();
  await dom.settleUntil(() => (controller.exportRecipe().collections?.length ?? 0) === 1);
  assert.equal(controller.exportRecipe().collections[0].id, 'props');
  assert.match(notices.at(-1), /Added collection Props/);

  controller.selectNode('hero');
  panel.sync();
  byDataset(panel.element, 'collectionAssign', 'props').click();
  await dom.settleUntil(() => controller.exportRecipe().nodes.find(node => node.id === 'hero')?.collections?.includes('props'));

  byDataset(panel.element, 'collectionVisibility', 'props').click();
  await dom.settleUntil(() => controller.exportRecipe().collections[0].visible === false);
  byDataset(panel.element, 'collectionVisibility', 'props').click();
  await dom.settleUntil(() => controller.exportRecipe().collections[0].visible === true);

  byDataset(panel.element, 'collectionDelete', 'props').click();
  await dom.settleUntil(() => !controller.exportRecipe().collections);
  assert.equal(controller.exportRecipe().nodes.find(node => node.id === 'hero')?.collections, undefined);
});
