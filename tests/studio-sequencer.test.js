import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { studioIconPath } from '../src/studio-icons.js';
import { hasStudioTab, registeredStudioTabs } from '../src/studio-registry.js';
import '../src/studio-sequencer-tab.js';
import {
  createSequencerPanel,
  reorderShots,
  splitShotAtTime,
} from '../src/studio-sequencer.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeSequencerRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'boxGeo', type: 'box', bevel: 0 }],
    materials: [{ id: 'paint', tag: 'surface', color: [0.7, 0.3, 0.2], roughness: 0.5, metallic: 0.1 }],
    nodes: [{ id: 'hero', label: 'Hero', geometry: 'boxGeo', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    motion: {
      duration: 6,
      loop: true,
      tracks: [
        {
          kind: 'node',
          id: 'hero',
          property: 'translation',
          keyframes: [
            { time: 0, value: [0, 0.5, 0] },
            { time: 6, value: [2, 0.5, 0] },
          ],
        },
      ],
    },
  };
}

function makeBuilders(documentReference) {
  return {
    createElement(doc, tagName, options = {}, ...children) {
      const element = doc.createElement(tagName);
      for (const [key, value] of Object.entries(options)) {
        if (key === 'attributes') {
          for (const [attr, attrValue] of Object.entries(value)) {
            element.setAttribute(attr, attrValue);
          }
        } else if (key === 'dataset') {
          Object.assign(element.dataset, value);
        } else {
          element[key] = value;
        }
      }
      element.append(...children);
      return element;
    },
    createIcon(doc, iconName) {
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'crucible-studio-icon');
      svg.setAttribute('aria-hidden', 'true');
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', studioIconPath(iconName));
      svg.append(path);
      return svg;
    },
  };
}

function mountSequencer(testContext, recipe = makeSequencerRecipe()) {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const controller = createStudioController({
    scene: createAgentScene(recipe),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const panel = createSequencerPanel({
    documentReference,
    controller,
    announce: message => announcements.push(String(message)),
    builders: makeBuilders(documentReference),
  });
  documentReference.body.append(panel.element);
  panel.sync();
  testContext.after(() => {
    panel.dispose();
    controller.dispose();
    dom.uninstall();
  });
  return { dom, documentReference, controller, panel, announcements };
}

test('sequencer tab stub registers with exact metadata and lazy-loads on activation', async testContext => {
  assert.equal(hasStudioTab('sequencer'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'sequencer');
  assert.equal(tab.label, 'Sequencer');
  assert.equal(tab.icon, 'film');
  assert.equal(tab.order, 48);
  assert.deepEqual(tab.workspaces.map(entry => entry.id), ['look', 'animate']);

  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(makeSequencerRecipe()), viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });

  const stub = tab.createPanel({
    documentReference: dom.document,
    controller,
    announce: () => {},
    builders: makeBuilders(dom.document),
  });
  assert.match(stub.element.textContent, /Loading Sequencer/);
  stub.sync();
  await stub.ensureLoaded();
  assert.ok(stub.element.querySelector('.crucible-studio-seq'));
  stub.dispose();
});

test('V1 Shots, V2 Overlays, A1 Audio Cues, Split, Trim, Reorder, and Transitions update recipe timeline', testContext => {
  const { panel, controller } = mountSequencer(testContext);

  // Add Shot from Camera
  const addShotButton = panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Shot');
  addShotButton.click();
  assert.equal(controller.exportRecipe().timeline.shots.length, 1);
  assert.equal(controller.exportRecipe().timeline.shots[0].name, 'shot-1');

  // Scrub playhead to 0.8s and Split at Playhead
  const playhead = byLabel(panel.element, 'Sequencer playhead');
  playhead.value = '0.8';
  dispatch(playhead, 'input');
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Split').click();
  const splitShots = controller.exportRecipe().timeline.shots;
  assert.equal(splitShots.length, 2);
  assert.ok(Math.abs(splitShots[0].duration - 0.8) < 0.01);
  assert.ok(Math.abs(splitShots[1].duration - 1.2) < 0.01);

  // Set Transition to Dip to Black
  const transitionSelect = byLabel(panel.element, 'Shot transition');
  transitionSelect.value = 'Dip to Black';
  dispatch(transitionSelect, 'change');
  assert.ok(controller.exportRecipe().timeline.shots[1].dip > 0);

  // Reorder Left
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Move Left').click();
  assert.equal(controller.exportRecipe().timeline.shots[0].name, 'shot-1-b');

  // Trim duration
  const durationInput = byLabel(panel.element, 'Shot duration');
  durationInput.value = '2.5';
  dispatch(durationInput, 'change');
  assert.equal(controller.exportRecipe().timeline.shots[0].duration, 2.5);

  // V2 Overlays + A1 Audio Cues + Beat Grid
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Overlay').click();
  assert.equal(panel.getOverlays().length, 1);
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Audio Cue').click();
  assert.equal(controller.exportRecipe().timeline.markers.length, 1);

  panel.element.querySelectorAll('button').find(button => button.textContent === 'Apply Beats').click();
  assert.equal(controller.exportRecipe().timeline.beatGrid.bpm, 120);

  // Pure helper assertions
  const split = splitShotAtTime([{ name: 'intro', duration: 2 }], 0.5);
  assert.equal(split.shots.length, 2);
  const reordered = reorderShots(split.shots, 1, -1);
  assert.equal(reordered[0].name, split.secondShotName);
});

test('Batch Export Shot Queue and AI Storyboard Assist work cleanly', testContext => {
  const { panel, announcements } = mountSequencer(testContext);
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Shot').click();
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Queue All').click();
  assert.deepEqual(panel.getQueuedShots(), ['shot-1']);

  panel.element.querySelectorAll('button').find(button => button.textContent === 'Export Queue').click();
  assert.ok(announcements.some(text => text.includes('Batch export queued: shot-1')));

  panel.element.querySelectorAll('button').find(button => button.textContent === 'Clear').click();
  assert.deepEqual(panel.getQueuedShots(), []);

  const previousShell = globalThis.crucibleShell;
  testContext.after(() => { globalThis.crucibleShell = previousShell; });

  delete globalThis.crucibleShell;
  byLabel(panel.element, 'Auto-cut dynamic sequence').click();
  assert.ok(announcements.some(text => text.includes('Auto-cut dynamic sequence')));

  const asked = [];
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  byLabel(panel.element, 'Tighten pacing for 30s reel').click();
  assert.equal(asked.length, 1);
  assert.match(asked[0].prompt, /30s reel/i);
});
