import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { mountMaterialExtrasPanel } from '../src/studio-material-extras-ui.js';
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
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }],
    nodes: [{ id: 'box-1', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

test('studio-material-extras-ui configures toon, retro, surfaceCover, and water controls', async testContext => {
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

  const panel = mountMaterialExtrasPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    activeMaterialIds: () => ['clay'],
    announce: () => {},
    announceError: message => errors.push(message),
  });
  panel.sync();
  assert.equal(panel.section.group.dataset.open, 'false');

  const currentMaterial = () => controller.exportRecipe().materials.find(candidate => candidate.id === 'clay');

  const toonInput = byDataset(panel.element, 'materialToon', 'true');
  toonInput.value = '4';
  dispatch(toonInput, 'change');
  await dom.settleUntil(() => currentMaterial().toon === 4);

  const toonEdgeSelect = byDataset(panel.element, 'materialToonEdge', 'true');
  toonEdgeSelect.value = '2';
  dispatch(toonEdgeSelect, 'change');
  await dom.settleUntil(() => currentMaterial().toonEdge === 2);

  const switches = allByAttribute(panel.element, 'role', 'switch');
  // order: toonRim, toonBase, retro, retroAffine, surfaceCover, water, caustics, waterGlint
  switches[2].click();
  await dom.settleUntil(() => Boolean(currentMaterial().retro));
  assert.deepEqual(currentMaterial().retro.vertexSnap, [160, 120]);

  switches[5].click();
  await dom.settleUntil(() => currentMaterial().tag === 'water');
  assert.equal(currentMaterial().waterPreset, 'lake');

  switches[6].click();
  await dom.settleUntil(() => Boolean(currentMaterial().caustics));

  switches[7].click();
  await dom.settleUntil(() => Boolean(currentMaterial().waterGlint));
  assert.equal(errors.length, 0);
});
