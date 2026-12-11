import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { studioIconPath } from '../src/studio-icons.js';
import { hasStudioTab, registeredStudioTabs } from '../src/studio-registry.js';
import '../src/studio-animation-pro-tab.js';
import {
  buildDefaultHumanoidArmature,
  computeGraphBounds,
  createAnimationProPanel,
  mirrorBoneName,
  mirrorTransformX,
  sampleFCurveAxis,
} from '../src/studio-animation-pro.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeAnimRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'boxGeo', type: 'box', bevel: 0 },
      { id: 'targetGeo', type: 'sphere', segments: 12, rings: 8 },
    ],
    materials: [{ id: 'paint', tag: 'surface', color: [0.7, 0.3, 0.2], roughness: 0.5, metallic: 0.1 }],
    nodes: [
      { id: 'hero', label: 'Hero', geometry: 'boxGeo', material: 'paint', translation: [0, 0.5, 0] },
      { id: 'goal', label: 'Goal', geometry: 'targetGeo', material: 'paint', translation: [2, 1, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
    motion: {
      duration: 2,
      loop: true,
      tracks: [
        {
          kind: 'node',
          id: 'hero',
          property: 'translation',
          interpolation: 'LINEAR',
          keyframes: [
            { time: 0, value: [0, 0.5, 0] },
            { time: 1, value: [1.5, 1.5, 0] },
            { time: 2, value: [0, 0.5, 0] },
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

function mountAnimPro(testContext, recipe = makeAnimRecipe()) {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const controller = createStudioController({
    scene: createAgentScene(recipe),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const panel = createAnimationProPanel({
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

test('animPro tab stub registers with exact metadata and lazy-loads on activation', async testContext => {
  assert.equal(hasStudioTab('animPro'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'animPro');
  assert.equal(tab.label, 'Anim Pro');
  assert.equal(tab.icon, 'proportional');
  assert.equal(tab.order, 44);
  assert.deepEqual(tab.workspaces.map(entry => entry.id), ['build', 'animate']);

  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(makeAnimRecipe()), viewportWidth: 800, viewportHeight: 600 });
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
  assert.match(stub.element.textContent, /Loading Anim Pro/);
  stub.sync();
  await stub.ensureLoaded();
  assert.ok(stub.element.querySelector('.crucible-studio-anim-pro'));
  stub.dispose();
});

test('Graph Editor renders SVG F-Curves, applies presets, adds cycle/noise modifiers, and fits frame', testContext => {
  const { panel, controller, announcements } = mountAnimPro(testContext);
  const svg = byLabel(panel.element, 'F-Curve Graph Canvas');
  assert.ok(svg.querySelectorAll('path').length >= 3, 'renders X/Y/Z curve paths');
  assert.ok(svg.querySelectorAll('.crucible-studio-anim-key-dot').length >= 9, 'renders keyframe dots');

  // Toggle X curve off and Frame Fit
  const toggleX = byLabel(panel.element, 'Toggle X curve');
  toggleX.click();
  assert.equal(toggleX.getAttribute('aria-pressed'), 'false');
  byLabel(panel.element, 'Frame Fit').click();

  // Apply Bezier preset -> creates CUBICSPLINE + tangent handles
  byLabel(panel.element, 'Preset Bezier').click();
  assert.equal(controller.exportRecipe().motion.tracks[0].interpolation, 'CUBICSPLINE');
  assert.ok(svg.querySelectorAll('.crucible-studio-anim-tangent-handle').length > 0, 'Bezier shows tangent handles');

  // Apply Bounce preset
  byLabel(panel.element, 'Preset Bounce').click();
  assert.equal(controller.exportRecipe().motion.tracks[0].keyframes[0].easing, 'easeOutBounce');

  // Add cycles and noise F-curve modifiers
  const modifierSelect = byLabel(panel.element, 'Graph F-Curve modifier type');
  modifierSelect.value = 'cycles';
  dispatch(modifierSelect, 'change');
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Modifier').click();
  modifierSelect.value = 'noise';
  dispatch(modifierSelect, 'change');
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Modifier').click();
  assert.equal(controller.exportRecipe().motion.tracks[0].modifiers.length, 2);

  // Remove modifier
  byLabel(panel.element, 'Remove cycles modifier 1').click();
  assert.equal(controller.exportRecipe().motion.tracks[0].modifiers.length, 1);
  assert.ok(announcements.some(text => text.includes('Applied Bounce')));

  // Pure helper assertions
  const track = controller.exportRecipe().motion.tracks[0];
  const sampled = sampleFCurveAxis(track, 1, 0, 2, 10);
  assert.equal(sampled.length, 11);
  const bounds = computeGraphBounds(track, [true, true, true], 2);
  assert.ok(bounds.valueMax > bounds.valueMin);
});

test('Dope Sheet & NLA manages strip offset, scale, repeat, blend mode, Mute, and Solo', testContext => {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const baseRecipe = {
    ...makeAnimRecipe(),
    motion: {
      ...makeAnimRecipe().motion,
      layers: [
        { clip: 0, weight: 1, strip: { start: 0, scale: 1, repeat: 1, blend: 'replace' } },
        { clip: 0, weight: 1, strip: { start: 1, scale: 1, repeat: 1, blend: 'replace' } },
      ],
    },
  };
  let mockRecipe = structuredClone(baseRecipe);
  const mockController = {
    selectedNodeId: 'hero',
    selectedObjectKey: null,
    motionTime: 0,
    exportRecipe: () => mockRecipe,
    setMotionTime: seconds => { mockController.motionTime = seconds; },
    applyImportOperations: operations => {
      for (const operation of operations) {
        if (operation.type === 'set-motion') {
          mockRecipe = { ...mockRecipe, motion: operation.motion };
        }
      }
      panel.sync();
    },
  };
  const panel = createAnimationProPanel({
    documentReference,
    controller: mockController,
    announce: () => {},
    builders: makeBuilders(documentReference),
  });
  documentReference.body.append(panel.element);
  panel.setSubTab('nla');
  testContext.after(() => {
    panel.dispose();
    dom.uninstall();
  });

  assert.equal(mockRecipe.motion.layers.length, 2);

  const offsetInput = byLabel(panel.element, 'Strip 1 offset');
  offsetInput.value = '0.5';
  dispatch(offsetInput, 'change');
  assert.equal(mockRecipe.motion.layers[0].strip.start, 0.5);

  const scaleInput = byLabel(panel.element, 'Strip 1 scale');
  scaleInput.value = '2';
  dispatch(scaleInput, 'change');
  assert.equal(mockRecipe.motion.layers[0].strip.scale, 2);

  const repeatInput = byLabel(panel.element, 'Strip 1 repeat');
  repeatInput.value = '3';
  dispatch(repeatInput, 'change');
  assert.equal(mockRecipe.motion.layers[0].strip.repeat, 3);

  const blendSelect = byLabel(panel.element, 'Strip 1 blend mode');
  blendSelect.value = 'Add';
  dispatch(blendSelect, 'change');
  assert.equal(mockRecipe.motion.layers[0].strip.blend, 'add');

  blendSelect.value = 'Multiply';
  dispatch(blendSelect, 'change');
  assert.equal(mockRecipe.motion.layers[0].weight, 0.5);

  // Mute strip 1
  byLabel(panel.element, 'Mute strip 1').click();
  assert.equal(mockRecipe.motion.layers[0].weight, 0);
  byLabel(panel.element, 'Mute strip 1').click();
  assert.equal(mockRecipe.motion.layers[0].weight, 0.5);

  // Solo strip 2 mutes strip 1
  byLabel(panel.element, 'Solo strip 2').click();
  assert.equal(mockRecipe.motion.layers[0].weight, 0);
  assert.equal(mockRecipe.motion.layers[1].weight, 1);

  // Jump to key in Dope Sheet
  byLabel(panel.element, 'Jump to hero translation at 1.00s').click();
  assert.ok(Math.abs(mockController.motionTime - 1) < 0.01);

  // Local NLA strip fallback on plain scene recipes
  const plain = mountAnimPro(testContext);
  plain.panel.setSubTab('nla');
  plain.panel.element.querySelectorAll('button').find(button => button.textContent === 'Add NLA Strip').click();
  assert.ok(byLabel(plain.panel.element, 'Strip 1 offset'));
});

test('Pose & Constraints edits bone Euler poses, mirrors/copies/resets poses, and manages constraints + IK', testContext => {
  const { panel, controller } = mountAnimPro(testContext);
  panel.setSubTab('pose');

  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Rig').click();
  assert.equal(controller.exportRecipe().armatures.length, 1);
  assert.ok(controller.exportRecipe().nodes.some(node => node.id === 'leftArm'));

  // Select leftArm bone
  const leftArmButton = panel.element.querySelectorAll('.crucible-studio-anim-bone-btn').find(button => button.textContent.trim() === 'leftArm');
  leftArmButton.click();

  const rotY = byLabel(panel.element, 'Pose Rotation Y');
  rotY.value = '45';
  dispatch(rotY, 'change');
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.id === 'leftArm' && track.property === 'rotation'));

  // Copy & Paste Pose
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Copy Pose').click();
  const rightArmButton = panel.element.querySelectorAll('.crucible-studio-anim-bone-btn').find(button => button.textContent.trim() === 'rightArm');
  rightArmButton.click();
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Paste Pose').click();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.id === 'rightArm' && track.property === 'rotation'));

  // Mirror X helper + button
  assert.equal(mirrorBoneName('leftArm'), 'rightArm');
  const mirrored = mirrorTransformX({ translation: [1, 2, 3], rotation: [0.1, 0.2, 0.3, 0.9] });
  assert.deepEqual(mirrored.translation, [-1, 2, 3]);
  assert.deepEqual(mirrored.rotation, [0.1, -0.2, -0.3, 0.9]);
  assert.equal(buildDefaultHumanoidArmature([]).bones.length, 7);

  // Reset Pose
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Reset Pose').click();

  // Add Copy Location constraint and IK solver
  const constraintSelect = byLabel(panel.element, 'Pose constraint type');
  constraintSelect.value = 'copy_location';
  dispatch(constraintSelect, 'change');
  const targetSelect = byLabel(panel.element, 'Pose constraint target');
  targetSelect.value = 'goal';
  dispatch(targetSelect, 'change');
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Constraint').click();
  assert.equal(controller.exportRecipe().motion.constraints.length, 1);

  const influenceSlider = byLabel(panel.element, 'Constraint 1 influence');
  influenceSlider.value = '0.5';
  dispatch(influenceSlider, 'change');
  assert.equal(controller.exportRecipe().motion.constraints[0].influence, 0.5);

  constraintSelect.value = 'ik';
  dispatch(constraintSelect, 'change');
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add Constraint').click();
  assert.equal(controller.exportRecipe().motion.ik.length, 1);
});

test('AI Motion & Pose Assist calls crucibleShell.agentContext.ask and falls back to announce', testContext => {
  const { panel, announcements } = mountAnimPro(testContext);
  const previousShell = globalThis.crucibleShell;
  testContext.after(() => { globalThis.crucibleShell = previousShell; });

  delete globalThis.crucibleShell;
  byLabel(panel.element, 'Generate walk cycle').click();
  assert.ok(announcements.some(text => text.includes('Generate walk cycle')));

  const asked = [];
  globalThis.crucibleShell = { agentContext: { ask: payload => asked.push(payload) } };
  byLabel(panel.element, 'Polish overshoot & easing').click();
  assert.equal(asked.length, 1);
  assert.match(asked[0].prompt, /overshoot/i);

  const promptInput = byLabel(panel.element, 'AI Motion Assist prompt');
  promptInput.value = 'Add snappy jump arc';
  byLabel(panel.element, 'Send motion prompt to AI').click();
  assert.equal(asked.length, 2);
  assert.equal(asked[1].prompt, 'Add snappy jump arc');
});

test('Anim Pro places subtabs first and renders multi-column Graph, Dope/NLA, and Pose layouts', async testContext => {
  const { registeredStudioStyles } = await import('../src/studio-registry.js');
  const { panel } = mountAnimPro(testContext);
  assert.equal(panel.element.firstElementChild.className, 'crucible-studio-anim-subtabs');
  assert.ok(panel.element.querySelector('.crucible-studio-anim-graph-layout'));
  assert.ok(panel.element.querySelector('.crucible-studio-anim-split'));
  assert.ok(panel.element.querySelector('.crucible-studio-anim-pose-layout'));
  assert.ok(panel.element.querySelector('.crucible-studio-anim-transform-grid'));

  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-anim-graph[\s\S]*max-block-size:\s*168px;/);
  assert.match(styles, /\.crucible-studio-anim-pro :is\(button, select, input\):focus-visible[\s\S]*outline-offset:\s*-2px;/);
});
