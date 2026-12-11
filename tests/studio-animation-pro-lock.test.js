// Issue 3963: the Anim Pro "Key Selected" button obeys a row lock, and the timeline mute button is a reachable, named button.
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { createAnimationProPanel } from '../src/studio-animation-pro.js';
import { timelineLocksFor } from '../src/studio-timeline-row-toggles.js';
import { byLabel, createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const recipe = () => ({
  format: 'crucible.scene', schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.7, 0.3, 0.2], roughness: 0.5, metallic: 0.1 }],
  nodes: [{ id: 'hero', label: 'Hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  motion: { duration: 2, loop: true, tracks: [{ kind: 'node', id: 'hero', property: 'translation', keyframes: [{ time: 0, value: [0, 0.5, 0] }, { time: 1, value: [1, 0.5, 0] }] }] },
});

function createElement(documentReference, tagName, options = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(options)) {
    if (key === 'attributes') {
      for (const [name, attributeValue] of Object.entries(value)) element.setAttribute(name, attributeValue);
    } else if (key === 'dataset') {
      Object.assign(element.dataset, value);
    } else {
      element[key] = value;
    }
  }
  element.append(...children);
  return element;
}

test('Key Selected on a locked part is refused with the lock sentence and the recipe stays as it was', testContext => {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipe()), viewportWidth: 800, viewportHeight: 600 });
  const announcements = [];
  const panel = createAnimationProPanel({
    documentReference: dom.document,
    controller,
    announce: message => announcements.push(message instanceof Error ? message.message : String(message)),
    builders: { createElement, createIcon: documentReference => documentReference.createElement('span') },
  });
  dom.document.body.append(panel.element);
  testContext.after(() => {
    panel.dispose();
    controller.dispose();
    dom.uninstall();
  });
  controller.selectNode('hero');
  controller.setMotionTime(0.5);
  panel.sync();
  timelineLocksFor(controller).toggleChannel({ kind: 'node', id: 'hero', property: 'translation' });
  const before = JSON.stringify(controller.exportRecipe());
  byLabel(panel.element, 'Key Selected').click();
  assert.equal(JSON.stringify(controller.exportRecipe()), before);
  assert.match(announcements.at(-1), /is locked/);
});

test('the mute button is a named button in the tab order with a tooltip name', testContext => {
  const dom = installStudioDom();
  dom.container.clientWidth = 0;
  const studio = createStudio(dom.container, { recipe: recipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  studio.controller.selectNode('hero');
  const mute = dom.container.querySelector('.crucible-studio-keyrow-mute');
  assert.ok(mute, 'the timeline has a mute button');
  assert.equal(mute.tagName, 'BUTTON');
  assert.equal(mute.disabled, false);
  assert.notEqual(mute.getAttribute('tabindex'), '-1');
  assert.match(mute.getAttribute('aria-label'), /^Mute /);
  assert.ok(mute.dataset.icon, 'the studio tooltip reads the name of an icon button');
});
