import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { registerSkyboxFace } from '../src/skybox.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { mountWorldExtrasPanel } from '../src/studio-world-extras-ui.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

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
    nodes: [{ id: 'box-1', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

test('studio-world-extras-ui controls skybox, localVolumes, and light selection hiding', async testContext => {
  const dom = installStudioDom();
  const scene = createAgentScene(sampleRecipe());
  const controller = createStudioController({ scene });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });

  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  let selectedLight = null;
  const errors = [];

  const panel = mountWorldExtrasPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    catalogNames: () => ({}),
    selectedLightKey: () => selectedLight,
    announce: () => {},
    announceError: message => errors.push(message),
  });
  panel.sync();

  assert.equal(panel.skyboxSection.group.dataset.open, 'false');
  assert.equal(panel.volumesSection.group.dataset.open, 'false');

  byDataset(panel.element, 'skyboxApply', 'true').click();
  assert.match(errors.at(-1), /64-character hex/);

  const hexId = 'a'.repeat(64);
  registerSkyboxFace(hexId, { width: 2, height: 2, data: new Uint8Array(16).fill(180) });
  for (const face of ['front', 'back', 'left', 'right', 'up', 'down']) {
    byDataset(panel.element, 'skyboxFace', face).value = hexId;
  }
  byDataset(panel.element, 'skyboxApply', 'true').click();
  await dom.settleUntil(() => Boolean(controller.exportRecipe().environment.skybox));
  assert.equal(controller.exportRecipe().environment.skybox.front, hexId);

  byDataset(panel.element, 'skyboxClear', 'true').click();
  await dom.settleUntil(() => !controller.exportRecipe().environment.skybox);

  byDataset(panel.element, 'volumeAdd', 'box').click();
  await dom.settleUntil(() => (controller.exportRecipe().environment.localVolumes?.length ?? 0) === 1);
  assert.equal(controller.exportRecipe().environment.localVolumes[0].shape, 'box');

  byDataset(panel.element, 'volumeAdd', 'sphere').click();
  await dom.settleUntil(() => (controller.exportRecipe().environment.localVolumes?.length ?? 0) === 2);
  assert.equal(controller.exportRecipe().environment.localVolumes[1].shape, 'sphere');

  const densityInput = byDataset(panel.element, 'volumeDensity', '0');
  densityInput.value = '0.8';
  dispatch(densityInput, 'change');
  await dom.settleUntil(() => controller.exportRecipe().environment.localVolumes[0].density === 0.8);

  byDataset(panel.element, 'volumeRemove', '0').click();
  await dom.settleUntil(() => (controller.exportRecipe().environment.localVolumes?.length ?? 0) === 1);

  selectedLight = 'point:0';
  panel.sync();
  assert.equal(panel.element.hidden, true);
});
