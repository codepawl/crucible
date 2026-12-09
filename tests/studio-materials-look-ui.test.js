import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { registerCatalogLook } from '../src/look-catalog.js';
import { MATERIAL_PATTERN_TYPES } from '../src/material-name-lists.js';
import { MATERIAL_PRESET_NAMES } from '../src/material-presets.js';
import { createStudio, createStudioController } from '../src/studio.js';
import { STUDIO_ICON_PATHS } from '../src/studio-icons.js';
import {
  MATERIAL_TEXTURE_MAP_SLOTS,
  buildMaterialReplaceOperations,
  buildProceduralPresetOperations,
  createMaterialPbrPanel,
  defaultLayerStack,
  defaultPatternForType,
  defaultWearConfig,
  materialHasAnyTextureMap,
  normalizeCatalogAssetId,
  readEmissiveMapId,
  readMaterialNormalScale,
  sanitizeMaterialRecord,
  writeMaterialNormalScale,
} from '../src/studio-material-slots.js';
import {
  LINE_ART_FIELD_DEFINITIONS,
  POST_STAGE_DEFINITIONS,
  activeCubeLutSelection,
  createPostStepsPanel,
  defaultLineArtConfig,
  normalizeCubeLutId,
} from '../src/studio-post-passes.js';
import { createPropertyPanel } from '../src/studio-property-panel.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const ASSET_A = 'a'.repeat(64);
const ASSET_B = 'b'.repeat(64);
const ASSET_C = 'c'.repeat(64);
const TINY_IMAGE = { width: 2, height: 2, data: new Uint8ClampedArray(2 * 2 * 4).fill(180) };

function registerTinyCubeLut(id) {
  const data = new Float32Array(2 * 2 * 2 * 3);
  for (let index = 0; index < 8; index += 1) {
    data[index * 3] = index & 1;
    data[index * 3 + 1] = (index >> 1) & 1;
    data[index * 3 + 2] = (index >> 2) & 1;
  }
  registerCatalogLook(id, { size: 2, data });
}

registerTinyCubeLut('teal-orange');
registerTinyCubeLut('noir');
registerTinyCubeLut(ASSET_C);

function makeElement(documentReference, tag, options = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (options.className) element.className = options.className;
  if (options.type) element.type = options.type;
  if (options.value !== undefined) element.value = options.value;
  if (options.min !== undefined) element.min = options.min;
  if (options.max !== undefined) element.max = options.max;
  if (options.step !== undefined) element.step = options.step;
  if (options.placeholder !== undefined) element.placeholder = options.placeholder;
  if (options.textContent !== undefined) element.textContent = options.textContent;
  if (options.title !== undefined) element.title = options.title;
  if (options.hidden !== undefined) element.hidden = options.hidden;
  if (options.dataset) Object.assign(element.dataset, options.dataset);
  if (options.attributes) {
    for (const [key, value] of Object.entries(options.attributes)) {
      element.setAttribute(key, value);
    }
  }
  element.append(...children);
  return element;
}

function makeIcon(documentReference, name) {
  const svg = documentReference.createElement('svg');
  svg.dataset.icon = name;
  svg.dataset.path = STUDIO_ICON_PATHS[name] ?? '';
  return svg;
}

function makeVectorRow(documentReference, label, onCommit, options = {}) {
  const axes = options.axisNames ?? ['x', 'y', 'z'];
  const inputs = axes.map(axis => {
    const input = makeElement(documentReference, 'input', {
      type: 'number',
      value: '0',
      attributes: { 'aria-label': `${options.accessibleTitle ?? label} ${axis.toUpperCase()}` },
    });
    input.addEventListener('change', () => {
      options.onGestureStart?.();
      onCommit(inputs.map(candidate => Number(candidate.value)));
      options.onGestureEnd?.();
    });
    return input;
  });
  const container = makeElement(
    documentReference,
    'div',
    { className: 'crucible-studio-field' },
    makeElement(documentReference, 'div', { className: 'crucible-studio-field-head' }, makeElement(documentReference, 'span', { textContent: label })),
    makeElement(documentReference, 'div', { className: 'crucible-studio-vector' }, ...inputs),
  );
  return {
    container,
    inputs,
    setValues(values) {
      inputs.forEach((input, index) => {
        input.value = String(values[index] ?? 0);
      });
    },
    setMixed(mixed) {
      container.dataset.mixed = mixed ? 'true' : 'false';
    },
    setDisabled(disabled) {
      inputs.forEach(input => {
        input.disabled = disabled;
      });
    },
  };
}

function makeSunPad(documentReference) {
  const element = makeElement(documentReference, 'div', { className: 'crucible-studio-sunpad' });
  return { element, setAngles() {}, setDisabled() {} };
}

function makeRecipe(extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{
      id: 'g_box',
      type: 'mesh',
      base: { type: 'box' },
      edits: [
        { op: 'uv_project', mode: 'cube' },
        { op: 'vertex_group', name: 'edge', measure: 'edge', angle: 45 },
        { op: 'vertex_group', name: 'bevel', measure: 'edge', angle: 45 },
        { op: 'vertex_group', name: 'cavity', measure: 'occlusion', rays: 8, seed: 3 },
      ],
    }],
    materials: [{ id: 'm_box', tag: 'surface', color: [0.6, 0.5, 0.4], roughness: 0.4, metallic: 0.1 }],
    nodes: [{ id: 'box', geometry: 'g_box', material: 'm_box' }],
    camera: { eye: [0, 2, 6], target: [0, 0, 0] },
    environment: {
      setup: 'studio',
      lightDirection: [-2, 5, 3],
      spotLights: [{ position: [2, 3, 2], direction: [-2, -3, -2], color: [1, 1, 1], intensity: 3 }],
    },
    ...extra,
  };
}

function makeController(extra = {}) {
  const sequenceFrames = new Map([
    [ASSET_A, TINY_IMAGE],
    [ASSET_B, TINY_IMAGE],
  ]);
  const scene = createAgentScene(makeRecipe(extra), {}, { sequenceFrames });
  const controller = createStudioController({ scene });
  controller.selectNode('box');
  return controller;
}

function findByAriaLabel(root, label) {
  const match = root.descendants().find(element => element.getAttribute?.('aria-label') === label);
  assert.ok(match, `Control with aria-label "${label}" exists`);
  return match;
}

function dispatch(documentReference, element, eventType) {
  element.dispatchEvent(documentReference.createEvent(eventType));
}

// ---------- Pure helper tests for studio-material-pbr-ui.js ----------

test('material PBR pure helpers validate, sanitize, and build replace operations cleanly', () => {
  assert.equal(materialHasAnyTextureMap(null), false);
  assert.equal(materialHasAnyTextureMap({ color: [1, 1, 1] }), false);
  assert.equal(materialHasAnyTextureMap({ colorMap: ASSET_A }), true);
  assert.equal(materialHasAnyTextureMap({ detailNormalMap: ASSET_A }), true);
  assert.equal(materialHasAnyTextureMap({ map: { sequence: { frames: [ASSET_A], fps: 1 } } }), true);

  assert.equal(readEmissiveMapId({}), '');
  assert.equal(readEmissiveMapId({ map: { sequence: { frames: [ASSET_A], fps: 1 } } }), ASSET_A);
  assert.equal(readEmissiveMapId({ pattern: { type: 'graph', graph: { emission: { image: ASSET_B } } } }), ASSET_B);

  assert.equal(normalizeCatalogAssetId(''), null);
  assert.equal(normalizeCatalogAssetId(null), null);
  assert.equal(normalizeCatalogAssetId(ASSET_A.toUpperCase()), ASSET_A);
  assert.throws(() => normalizeCatalogAssetId('not-a-hash', 'Normal map'), /64-character hex/);

  const sanitized = sanitizeMaterialRecord({
    id: 'm',
    alphaMode: 'opaque',
    alphaCutoff: 0.5,
    normalConvention: 'directx',
    heightScale: 0.1,
    detailNormalScale: [1, 1],
    uvScale: [2, 2],
  });
  assert.equal(sanitized.alphaCutoff, undefined);
  assert.equal(sanitized.normalConvention, undefined);
  assert.equal(sanitized.heightScale, undefined);
  assert.equal(sanitized.detailNormalScale, undefined);
  assert.equal(sanitized.uvScale, undefined);

  assert.equal(readMaterialNormalScale({ detailNormalScale: [2, 2] }), 2);
  assert.equal(readMaterialNormalScale({ detailNormalScale: 1.5 }), 1.5);
  assert.equal(readMaterialNormalScale({ pattern: { type: 'wood', bump: 0.7 } }), 0.7);
  assert.equal(readMaterialNormalScale({ heightScale: 0.04 }), 0.04);
  assert.equal(readMaterialNormalScale({}), 1);

  assert.deepEqual(writeMaterialNormalScale({ detailNormalMap: ASSET_A }, 1.8).detailNormalScale, [1.8, 1.8]);
  assert.equal(writeMaterialNormalScale({ pattern: { type: 'wood', bump: 0.5 } }, 2.2).pattern.bump, 2.2);
  assert.equal(writeMaterialNormalScale({ heightMap: ASSET_A }, 0.25).heightScale, 0.25);
  assert.deepEqual(writeMaterialNormalScale({ color: [1, 1, 1] }, 2), { color: [1, 1, 1] });

  assert.throws(() => buildMaterialReplaceOperations(makeRecipe(), [], material => material), /at least one material ID/);
  assert.throws(() => buildMaterialReplaceOperations(makeRecipe(), ['missing'], material => material), /Unknown material/);
  assert.throws(() => buildProceduralPresetOperations(makeRecipe(), ['m_box'], 'lava'), /Unknown procedural preset/);
  assert.throws(() => defaultPatternForType('checkerboard'), /Unknown pattern type/);

  assert.equal(defaultPatternForType('wood').type, 'wood');
  assert.equal(defaultWearConfig().mask, 'edge');
  assert.equal(defaultLayerStack().length, 2);
});

// ---------- DOM integration tests for studio-material-pbr-ui.js ----------

test('Material PBR UI edits presets, surface lobes, texture maps, UV transform, patterns, wear, and layer stacks', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const doc = dom.document;
  const controller = makeController();
  const messages = [];
  const errors = [];
  const groupState = new Map();
  const groups = {
    isOpen: (key, fallback) => groupState.get(key) ?? fallback,
    setOpen: (key, open) => groupState.set(key, open),
  };

  const panel = createMaterialPbrPanel({
    documentReference: doc,
    createElement: makeElement,
    createIcon: makeIcon,
    createVectorRow: makeVectorRow,
    controller,
    groups,
    announce: message => messages.push(message),
    announceError: message => errors.push(message),
  });
  panel.sync();

  // Collapsible groups start collapsed with leading Studio icons and toggle cleanly
  const groupButtons = panel.element.querySelectorAll('.crucible-studio-pbr-group-title');
  assert.equal(groupButtons.length, 4);
  for (const button of groupButtons) {
    assert.ok(button.querySelector('.crucible-studio-pbr-icon'), 'group header has a leading Studio icon');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
  }

  // Advanced PBR lobes start collapsed on default material, carry Studio icons, and auto-open when non-default values exist
  const lobeElements = panel.element.querySelectorAll('.crucible-studio-pbr-lobe');
  assert.equal(lobeElements.length, 4);
  for (const lobe of lobeElements) {
    assert.equal(lobe.dataset.open, 'false');
    assert.ok(lobe.querySelector('.crucible-studio-pbr-lobe-title .crucible-studio-pbr-icon'), 'lobe header has a leading Studio icon');
  }

  // 1. All 6 procedural presets
  for (const presetName of MATERIAL_PRESET_NAMES) {
    const chip = panel.element.descendants().find(element => element.dataset?.proceduralPreset === presetName);
    assert.ok(chip, `preset chip ${presetName}`);
    chip.click();
    assert.ok(messages.at(-1).includes('preset'));
    assert.equal(controller.undo(), true);
  }

  // 2. PBR lobes: transmission, IOR, thickness, dispersion, attenuation, subsurface, sheen, anisotropy, specular, iridescence, alphaMode/cutoff
  const setSlider = (label, value) => {
    const input = findByAriaLabel(panel.element, label);
    input.value = String(value);
    dispatch(doc, input, 'input');
  };
  const setNumber = (label, value) => {
    const input = findByAriaLabel(panel.element, label);
    input.value = String(value);
    dispatch(doc, input, 'change');
  };
  const setColour = (label, hex) => {
    const input = findByAriaLabel(panel.element, label);
    input.value = hex;
    dispatch(doc, input, 'input');
  };
  const setSelect = (label, value) => {
    const select = findByAriaLabel(panel.element, label);
    select.value = value;
    dispatch(doc, select, 'change');
  };
  const setText = (label, value) => {
    const input = findByAriaLabel(panel.element, label);
    input.value = value;
    dispatch(doc, input, 'change');
  };

  setSlider('Transmission', 0.8);
  assert.equal(controller.exportRecipe().materials[0].transmission, 0.8);
  setNumber('IOR', 1.45);
  assert.equal(controller.exportRecipe().materials[0].ior, 1.45);
  setNumber('Thickness', 0.5);
  assert.equal(controller.exportRecipe().materials[0].thickness, 0.5);
  setSlider('Dispersion', 1.2);
  assert.equal(controller.exportRecipe().materials[0].dispersion, 1.2);
  setColour('Attenuation color', '#ff8040');
  assert.ok(controller.exportRecipe().materials[0].attenuationColor[0] > 0.9);
  setNumber('Attenuation distance', 2.5);
  assert.equal(controller.exportRecipe().materials[0].attenuationDistance, 2.5);
  setNumber('Attenuation distance', '');
  assert.equal(controller.exportRecipe().materials[0].attenuationDistance, undefined);
  // Non-numeric input restores without crashing
  setNumber('IOR', 'abc');
  assert.equal(controller.exportRecipe().materials[0].ior, 1.45);

  setSlider('Subsurface weight', 0.6);
  assert.equal(controller.exportRecipe().materials[0].subsurface.weight, 0.6);
  setNumber('Subsurface scale', 0.12);
  assert.equal(controller.exportRecipe().materials[0].subsurface.scale, 0.12);
  const sssX = findByAriaLabel(panel.element, 'Subsurface radius X');
  sssX.value = '0.9';
  dispatch(doc, sssX, 'change');
  assert.equal(controller.exportRecipe().materials[0].subsurface.radius[0], 0.9);
  setSlider('Subsurface weight', 0);
  assert.equal(controller.exportRecipe().materials[0].subsurface, undefined);

  setColour('Sheen color', '#cccccc');
  setSlider('Sheen roughness', 0.4);
  setSlider('Anisotropy', 0.7);
  setSlider('Anisotropy rotation', 90);
  setSlider('Specular', 1.5);
  setSlider('Iridescence', 0.5);
  const afterLobes = controller.exportRecipe().materials[0];
  assert.equal(afterLobes.sheenRoughness, 0.4);
  assert.equal(afterLobes.anisotropy, 0.7);
  assert.ok(Math.abs(afterLobes.anisotropyRotation - Math.PI / 2) < 1e-6);
  assert.equal(afterLobes.specular, 1.5);
  assert.equal(afterLobes.iridescence, 0.5);

  setSelect('Alpha mode', 'mask');
  assert.equal(controller.exportRecipe().materials[0].alphaMode, 'mask');
  assert.equal(controller.exportRecipe().materials[0].alphaCutoff, 0.5);
  setSlider('Alpha cutoff', 0.3);
  assert.equal(controller.exportRecipe().materials[0].alphaCutoff, 0.3);
  setSelect('Alpha mode', 'opaque');
  assert.equal(controller.exportRecipe().materials[0].alphaMode, 'opaque');
  assert.equal(controller.exportRecipe().materials[0].alphaCutoff, undefined);

  // 3. Texture maps + normal convention + detail normal scale + UV transform + emissive map
  assert.equal(MATERIAL_TEXTURE_MAP_SLOTS.length, 8);
  setText('Normal map', ASSET_A);
  assert.equal(controller.exportRecipe().materials[0].normalMap, ASSET_A);
  setSelect('Normal convention', 'directx');
  assert.equal(controller.exportRecipe().materials[0].normalConvention, 'directx');

  setText('Roughness map', ASSET_A);
  setText('Metallic map', ASSET_A);
  setText('Occlusion map', ASSET_A);
  setText('Height map', ASSET_A);
  setText('Detail normal', ASSET_B);
  setSlider('Normal scale', 1.6);
  assert.deepEqual(controller.exportRecipe().materials[0].detailNormalScale, [1.6, 1.6]);

  const uvScaleX = findByAriaLabel(panel.element, 'UV repeat X');
  uvScaleX.value = '4';
  dispatch(doc, uvScaleX, 'change');
  assert.equal(controller.exportRecipe().materials[0].uvScale[0], 4);
  const uvOffsetX = findByAriaLabel(panel.element, 'UV offset X');
  uvOffsetX.value = '0.25';
  dispatch(doc, uvOffsetX, 'change');
  assert.equal(controller.exportRecipe().materials[0].uvOffset[0], 0.25);
  setSlider('UV rotation', 45);
  assert.equal(controller.exportRecipe().materials[0].uvRotation, 45);

  setText('Color map', ASSET_A);
  assert.equal(controller.exportRecipe().materials[0].colorMap, ASSET_A);
  setText('Emissive map', ASSET_B);
  assert.equal(controller.exportRecipe().materials[0].map.sequence.frames[0], ASSET_B);
  assert.equal(controller.exportRecipe().materials[0].colorMap, undefined);
  assert.ok(controller.exportRecipe().materials[0].emission > 0);
  setText('Emissive map', '');
  assert.equal(controller.exportRecipe().materials[0].map, undefined);

  // Invalid catalog asset ID announces an error
  const errorCountBefore = errors.length;
  setText('Normal map', 'bad-id');
  assert.equal(errors.length, errorCountBefore + 1);

  // Clear maps and verify UV transform gets cleaned up
  for (const label of ['Normal map', 'Roughness map', 'Metallic map', 'Occlusion map', 'Height map', 'Detail normal']) {
    setText(label, '');
  }
  assert.equal(controller.exportRecipe().materials[0].uvScale, undefined);

  // 4. Procedural patterns (all 11 types) + pattern settings
  for (const patternType of MATERIAL_PATTERN_TYPES) {
    setSelect('Procedural pattern', patternType);
    assert.equal(controller.exportRecipe().materials[0].pattern.type, patternType);
  }
  setNumber('Pattern tile size', 2.5);
  setNumber('Pattern count', 10);
  setSlider('Pattern bump', 1.4);
  setNumber('Pattern seed', 77);
  setSelect('Pattern axis', 'z');
  setSelect('Pattern mapping', 'uv');
  setSelect('Pattern resolution', '256');
  const pattern = controller.exportRecipe().materials[0].pattern;
  assert.equal(pattern.size, 2.5);
  assert.equal(pattern.count, 10);
  assert.equal(pattern.bump, 1.4);
  assert.equal(pattern.seed, 77);
  assert.equal(pattern.axis, 'z');
  assert.equal(pattern.mapping, 'uv');
  assert.equal(pattern.resolution, 256);
  setSelect('Procedural pattern', '');
  assert.equal(controller.exportRecipe().materials[0].pattern, undefined);

  // 5. Surface wear + dirt layer
  findByAriaLabel(panel.element, 'Surface wear').click();
  assert.equal(controller.exportRecipe().materials[0].wear.mask, 'edge');
  setText('Wear vertex group', 'bevel');
  assert.equal(controller.exportRecipe().materials[0].wear.mask, 'bevel');
  setSlider('Wear threshold', 0.7);
  setSlider('Wear softness', 0.15);
  assert.equal(controller.exportRecipe().materials[0].wear.threshold, 0.7);
  assert.equal(controller.exportRecipe().materials[0].wear.softness, 0.15);
  findByAriaLabel(panel.element, 'Wear dirt layer').click();
  assert.equal(controller.exportRecipe().materials[0].wear.dirt.mask, 'cavity');
  findByAriaLabel(panel.element, 'Wear dirt layer').click();
  assert.equal(controller.exportRecipe().materials[0].wear.dirt, undefined);
  // Empty wear group reports error cleanly
  const wearErrorsBefore = errors.length;
  setText('Wear vertex group', '   ');
  assert.equal(errors.length, wearErrorsBefore + 1);
  findByAriaLabel(panel.element, 'Surface wear').click();
  assert.equal(controller.exportRecipe().materials[0].wear, undefined);

  // 6. Height-blended layer stack (toggle on, edit layer type/mask/blend, add up to 4, remove, toggle off)
  findByAriaLabel(panel.element, 'Height-blended layer stack').click();
  assert.equal(controller.exportRecipe().materials[0].pattern.type, 'layers');
  assert.equal(controller.exportRecipe().materials[0].pattern.layers.length, 2);

  setSelect('Layer 1 pattern', 'marble');
  assert.equal(controller.exportRecipe().materials[0].pattern.layers[0].pattern.type, 'marble');
  setSlider('Layer 2 mask', 0.6);
  setSlider('Layer 2 height blend', 0.8);
  assert.equal(controller.exportRecipe().materials[0].pattern.layers[1].mask, 0.6);
  assert.equal(controller.exportRecipe().materials[0].pattern.layers[1].heightBlend, 0.8);

  const addButton = panel.element.descendants().find(element => element.dataset?.addMaterialLayer === 'true');
  addButton.click();
  addButton.click();
  assert.equal(controller.exportRecipe().materials[0].pattern.layers.length, 4);
  assert.equal(addButton.hidden, true);
  // Clicking add at max cap is a safe no-op
  addButton.click();
  assert.equal(controller.exportRecipe().materials[0].pattern.layers.length, 4);

  const removeLast = panel.element.descendants().find(element => element.dataset?.removeMaterialLayer === '3');
  removeLast.click();
  assert.equal(controller.exportRecipe().materials[0].pattern.layers.length, 3);

  findByAriaLabel(panel.element, 'Height-blended layer stack').click();
  assert.equal(controller.exportRecipe().materials[0].pattern, undefined);

  // Non-default PBR lobes open automatically unless manually collapsed
  controller.applyImportOperations([
    {
      type: 'add-material',
      material: {
        id: 'glassMat',
        tag: 'surface',
        color: [0.9, 0.95, 1],
        transmission: 0.9,
        subsurface: { weight: 0.4, scale: 0.1, radius: [1, 0.5, 0.5] },
        anisotropy: 0.6,
        alphaMode: 'mask',
        alphaCutoff: 0.4,
      },
    },
    { type: 'set-node', id: 'box', material: 'glassMat' },
  ]);
  panel.sync();
  for (const lobe of panel.element.querySelectorAll('.crucible-studio-pbr-lobe')) {
    assert.equal(lobe.dataset.open, 'true', `${lobe.dataset.pbrLobe} opens for non-default values`);
  }
  const transmissionLobe = panel.element.descendants().find(element => element.dataset?.pbrLobe === 'transmission');
  const transmissionLobeTitle = transmissionLobe.querySelector('.crucible-studio-pbr-lobe-title');
  transmissionLobeTitle.click();
  assert.equal(transmissionLobe.dataset.open, 'false');
  panel.sync();
  assert.equal(transmissionLobe.dataset.open, 'false', 'manual collapse is remembered across sync');
});

test('Material PBR UI works without external groups, handles empty selection, and reports preset failures', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const doc = dom.document;
  const controller = makeController();
  const errors = [];
  let activeIds = [];

  const panel = createMaterialPbrPanel({
    documentReference: doc,
    createElement: makeElement,
    createIcon: makeIcon,
    createVectorRow: makeVectorRow,
    controller,
    announceError: message => errors.push(message),
    getActiveMaterialIds: () => activeIds,
  });
  panel.sync();
  assert.equal(panel.element.hidden, true);

  // Clicking controls with empty activeIds is a no-op
  panel.element.descendants().find(element => element.dataset?.proceduralPreset === 'wood').click();
  findByAriaLabel(panel.element, 'Transmission').dispatchEvent(doc.createEvent('input'));
  assert.equal(errors.length, 0);

  // Toggling groups with internal map
  const firstGroupButton = panel.element.querySelector('.crucible-studio-pbr-group-title');
  firstGroupButton.click();
  assert.equal(firstGroupButton.getAttribute('aria-expanded'), 'true');

  // Unknown active material hides panel on sync and triggers error announcement on action
  activeIds = ['nonexistent'];
  panel.sync();
  assert.equal(panel.element.hidden, true);
  panel.element.descendants().find(element => element.dataset?.proceduralPreset === 'wood').click();
  assert.equal(errors.length, 1);

  // Default getActiveMaterialIds falls back to first material when no node is selected, and empty when no materials exist
  controller.selectNode(null);
  const fallbackPanel = createMaterialPbrPanel({
    documentReference: doc,
    createElement: makeElement,
    createIcon: makeIcon,
    createVectorRow: makeVectorRow,
    controller,
  });
  fallbackPanel.sync();
  assert.equal(fallbackPanel.element.hidden, false);
  // Exercise default announce & announceError callbacks on preset click and invalid input
  fallbackPanel.element.descendants().find(element => element.dataset?.proceduralPreset === 'wood').click();
  const fallbackNormalInput = findByAriaLabel(fallbackPanel.element, 'Normal map');
  fallbackNormalInput.value = 'bad-hash';
  dispatch(doc, fallbackNormalInput, 'change');

  // Empty materials list hits the empty fallback branch
  const emptyController = {
    selectedNodeId: null,
    exportRecipe: () => ({ nodes: [], materials: [] }),
  };
  const emptyPanel = createMaterialPbrPanel({
    documentReference: doc,
    createElement: makeElement,
    createIcon: makeIcon,
    createVectorRow: makeVectorRow,
    controller: emptyController,
  });
  emptyPanel.sync();
  assert.equal(emptyPanel.element.hidden, true);
});

// ---------- Post Steps (11 stages) & Line Art & LUT UI tests ----------

test('post steps pure helpers classify and validate .cube LUTs and default Line Art', () => {
  assert.equal(POST_STAGE_DEFINITIONS.length, 11);
  assert.equal(LINE_ART_FIELD_DEFINITIONS.length, 10);
  assert.deepEqual(activeCubeLutSelection({}), { choice: '', customId: '' });
  assert.deepEqual(activeCubeLutSelection({ look: 'warm' }), { choice: '', customId: '' });
  assert.deepEqual(activeCubeLutSelection({ look: 'teal-orange' }), { choice: 'teal-orange', customId: '' });
  assert.deepEqual(activeCubeLutSelection({ look: ASSET_C }), { choice: '__custom__', customId: ASSET_C });
  assert.equal(normalizeCubeLutId(''), null);
  assert.equal(normalizeCubeLutId(null), null);
  assert.equal(normalizeCubeLutId(ASSET_C.toUpperCase()), ASSET_C);
  assert.throws(() => normalizeCubeLutId('bad-lut'), /64 hexadecimal/);
  assert.equal(defaultLineArtConfig().width, 1.5);
});

test('Post Steps UI toggles and edits all 11 post stages, Line Art, and .cube LUTs in one undo step each', async testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const doc = dom.document;
  const controller = makeController();
  const announcements = [];
  const groupState = new Map();
  let failPrepare = false;

  const panel = createPostStepsPanel({
    documentReference: doc,
    controller,
    announce: message => announcements.push(message),
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow },
    groups: {
      isOpen: (key, fallback) => groupState.get(key) ?? fallback,
      setOpen: (key, open) => groupState.set(key, open),
    },
    prepareRecipe: async () => {
      if (failPrepare) throw new Error('module load failed');
    },
  });
  panel.sync();

  // .cube LUT selection: bundled, custom, invalid, clear, prepare failure
  const lutSelect = findByAriaLabel(panel.element, 'Cube LUT');
  const customLutInput = findByAriaLabel(panel.element, 'Custom cube LUT ID');
  lutSelect.value = 'noir';
  dispatch(doc, lutSelect, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().environment.look, 'noir');

  lutSelect.value = '__custom__';
  dispatch(doc, lutSelect, 'change');
  customLutInput.value = ASSET_C;
  dispatch(doc, customLutInput, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().environment.look, ASSET_C);

  customLutInput.value = 'not-hex';
  dispatch(doc, customLutInput, 'change');
  assert.match(announcements.at(-1), /64 hexadecimal/);

  failPrepare = true;
  lutSelect.value = 'teal-orange';
  dispatch(doc, lutSelect, 'change');
  await dom.settle();
  assert.match(announcements.at(-1), /module load failed/);
  failPrepare = false;

  lutSelect.value = '';
  dispatch(doc, lutSelect, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().environment.look, undefined);

  // Toggle every single one of the 11 post stages ON, expand/collapse, edit fields, undo, toggle OFF
  for (const stage of POST_STAGE_DEFINITIONS) {
    const card = panel.element.descendants().find(element => element.dataset?.postStage === stage.id);
    assert.ok(card, `card for ${stage.id}`);
    const openToggle = card.querySelector('.crucible-studio-post-card-toggle');
    openToggle.click();
    assert.equal(card.dataset.open, 'true');
    openToggle.click();
    assert.equal(card.dataset.open, 'false');

    const enableSwitch = findByAriaLabel(card, `Enable ${stage.label}`);
    enableSwitch.click();
    await dom.settle();
    panel.sync();
    assert.ok(controller.exportRecipe().effects[stage.id] !== undefined, `${stage.id} enabled in recipe`);
    assert.equal(card.dataset.active, 'true');
  }

  // Edit representative controls of every stage (slider, number, colour, toggle, select, vector)
  const setStageInput = (label, value, eventType) => {
    const control = findByAriaLabel(panel.element, label);
    control.value = String(value);
    dispatch(doc, control, eventType);
  };

  setStageInput('Color balance Lift R', 0.15, 'change');
  setStageInput('Color balance Gamma R', 1.2, 'change');
  setStageInput('Color balance Gain R', 1.1, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.colorBalance.lift[0], 0.15);

  setStageInput('Color correction Brightness', 0.2, 'input');
  setStageInput('Color correction Contrast', 0.1, 'input');
  setStageInput('Color correction Saturation', -0.2, 'input');
  setStageInput('Color correction Tint', '#ffd0a0', 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.colorCorrection.brightness, 0.2);

  setStageInput('Sun rays Intensity', 0.8, 'input');
  setStageInput('Sun rays Spread', 0.5, 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.sunRays.intensity, 0.8);

  setStageInput('Glare Streaks', 0.5, 'input');
  setStageInput('Glare Arms', 6, 'change');
  setStageInput('Glare Arms', 'bad', 'change');
  setStageInput('Glare Angle', 30, 'input');
  setStageInput('Glare Fog glow', 0.25, 'input');
  setStageInput('Glare Threshold', 1.5, 'change');
  setStageInput('Glare Size', 0.2, 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.glare.count, 6);

  setStageInput('Lens distortion Distortion', 0.2, 'input');
  setStageInput('Lens distortion Dispersion', 0.3, 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.lensDistortion.dispersion, 0.3);

  setStageInput('Stylize Sharpen', 0.6, 'input');
  setStageInput('Stylize Kuwahara', 2, 'change');
  setStageInput('Stylize Posterize', 16, 'change');
  setStageInput('Stylize Pixelate', 4, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.stylize.pixelate, 4);

  setStageInput('Composite Backdrop', '#204080', 'input');
  setStageInput('Composite Key mode', 'chroma', 'change');
  await dom.settle();
  panel.sync();
  setStageInput('Composite Chroma color', '#00ff00', 'input');
  setStageInput('Composite Tolerance', 0.4, 'input');
  setStageInput('Composite Softness', 0.2, 'input');
  setStageInput('Composite Key mode', 'luma', 'change');
  await dom.settle();
  panel.sync();
  setStageInput('Composite Luma low', 0.1, 'change');
  setStageInput('Composite Luma high', 0.8, 'change');
  findByAriaLabel(panel.element, 'Composite Invert key').click();
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.composite.key.luma.invert, true);
  setStageInput('Composite Key mode', 'none', 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.composite.key, undefined);

  setStageInput('Local tone map Strength', 0.7, 'input');
  setStageInput('Local tone map Highlights', 0.5, 'input');
  setStageInput('Local tone map Shadows', 0.4, 'input');
  setStageInput('Local tone map Detail', 1.2, 'input');
  setStageInput('Local tone map Blur radius', 0.12, 'input');
  setStageInput('Local tone map Midtone range', 2, 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.localToneMapping.strength, 0.7);

  setStageInput('Auto exposure Metering', 'centre-weighted', 'change');
  setStageInput('Auto exposure Target key', 0.22, 'input');
  setStageInput('Auto exposure Min exposure', 0.5, 'change');
  setStageInput('Auto exposure Max exposure', 6, 'change');
  setStageInput('Auto exposure Speed', 3, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.autoExposure.metering, 'centre-weighted');
  // Invalid min > max triggers refusal announcement cleanly
  setStageInput('Auto exposure Min exposure', 10, 'change');
  await dom.settle();
  assert.match(announcements.at(-1), /minimum/);

  setStageInput('Air distortion Centre X', 2, 'change');
  setStageInput('Air distortion Strength', 0.75, 'input');
  setStageInput('Air distortion Ring speed', 60, 'change');
  setStageInput('Air distortion Thickness', 2.5, 'change');
  setStageInput('Air distortion Shape', 'haze', 'change');
  await dom.settle();
  panel.sync();
  setStageInput('Air distortion Haze region', 'sphere', 'change');
  setStageInput('Air distortion Haze size X', 4, 'change');
  setStageInput('Air distortion Noise scale', 3, 'change');
  setStageInput('Air distortion Shape', 'ring', 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.distortion[0].shape, 'ring');

  setStageInput('Air flash Centre X', 1, 'change');
  setStageInput('Air flash Intensity', 8, 'change');
  setStageInput('Air flash Color', '#ffe080', 'input');
  setStageInput('Air flash Radius', 25, 'change');
  setStageInput('Air flash Attack', 0.1, 'change');
  setStageInput('Air flash Decay', 0.8, 'change');
  setStageInput('Air flash Ambient', 0.2, 'input');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.flash[0].intensity, 8);

  // Multi-source preservation on distortion and flash
  controller.updateLook({ effects: { flash: [controller.exportRecipe().effects.flash[0], { centre: [5, 0, 0], intensity: 2 }] } });
  panel.sync();
  setStageInput('Air flash Intensity', 12, 'change');
  await dom.settle();
  assert.equal(controller.exportRecipe().effects.flash.length, 2);
  assert.equal(controller.exportRecipe().effects.flash[0].intensity, 12);

  // Disable all 11 stages cleanly
  for (const stage of POST_STAGE_DEFINITIONS) {
    findByAriaLabel(panel.element, `Enable ${stage.label}`).click();
    await dom.settle();
    assert.equal(controller.exportRecipe().effects[stage.id], undefined, `${stage.id} disabled`);
  }

  // Line Art toggle ON, edit all 10 fields, toggle OFF
  findByAriaLabel(panel.element, 'Enable Line art').click();
  await dom.settle();
  panel.sync();
  assert.ok(controller.exportRecipe().environment.lines);
  setStageInput('Line art Width', 3, 'input');
  setStageInput('Line art Color', '#101010', 'input');
  findByAriaLabel(panel.element, 'Line art Boundaries').click();
  setStageInput('Line art Crease angle', 45, 'input');
  setStageInput('Line art Depth jump', 0.2, 'input');
  setStageInput('Line art Toon bands', 3, 'change');
  setStageInput('Line art Color mode', 'darken', 'change');
  await dom.settle();
  panel.sync();
  setStageInput('Line art Darken factor', 0.4, 'input');
  setStageInput('Line art Silhouette', 'front', 'change');
  setStageInput('Line art Convex lift', 0.5, 'input');
  await dom.settle();
  const lines = controller.exportRecipe().environment.lines;
  assert.equal(lines.width, 3);
  assert.equal(lines.boundaries, false);
  assert.equal(lines.creaseAngle, 45);
  assert.equal(lines.toon, 3);
  assert.equal(lines.colorMode, 'darken');
  assert.equal(lines.darkenFactor, 0.4);
  assert.equal(lines.silhouetteSide, 'front');
  assert.equal(lines.convexHighlight, 0.5);

  findByAriaLabel(panel.element, 'Enable Line art').click();
  await dom.settle();
  assert.equal(controller.exportRecipe().environment.lines, undefined);
});

test('Post Steps UI works without external groups or prepareRecipe', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const doc = dom.document;
  const controller = makeController();

  const panel = createPostStepsPanel({
    documentReference: doc,
    controller,
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow },
  });
  panel.sync();
  const sunRaysCard = panel.element.descendants().find(element => element.dataset?.postStage === 'sunRays');
  sunRaysCard.querySelector('.crucible-studio-post-card-toggle').click();
  assert.equal(sunRaysCard.dataset.open, 'true');
  findByAriaLabel(sunRaysCard, 'Enable Sun rays').click();
  assert.ok(controller.exportRecipe().effects.sunRays);
});

// ---------- Property Panel collapsible subgroups, textControl & auto-mounted Post Steps ----------

test('Studio property panel renders collapsible subgroups, textControl (clearable & mixed), and auto-mounts Post Steps in Effects', testContext => {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const doc = dom.document;
  const controller = makeController();
  const groupState = new Map();
  const groups = {
    isOpen: (key, fallback) => groupState.get(key) ?? fallback,
    setOpen: (key, open) => groupState.set(key, open),
  };

  // World panel: collapsible subgroups Physical sky, Sky clouds, Wetness and rain, Volume detail
  const worldPanel = createPropertyPanel({
    documentReference: doc,
    controller,
    announce: () => {},
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow, createSunPad: makeSunPad },
    resolveKey: () => 'world',
    groups,
  });
  worldPanel.sync();

  const subgroups = worldPanel.element.querySelectorAll('.crucible-studio-property-subgroup');
  assert.deepEqual(subgroups.map(element => element.dataset.subgroup), ['physicalSky', 'skyClouds', 'wetness', 'volumeDetail']);
  for (const subgroup of subgroups) {
    assert.equal(subgroup.dataset.open, 'false');
    subgroup.querySelector('.crucible-studio-property-subgroup-title').click();
    assert.equal(subgroup.dataset.open, 'true');
  }

  // Light panel: textControl for Light linking (`affects`) including clearable + mixed state
  const lightPanel = createPropertyPanel({
    documentReference: doc,
    controller: {
      viewportWidth: 800,
      viewportHeight: 600,
      describeSceneObject: key => ({ ...controller.describeSceneObject(key), mixedFields: new Set(['affects']) }),
      updateSceneLight: (key, patch) => controller.updateSceneLight(key, patch),
      beginUndoGroup: () => controller.beginUndoGroup(),
      endUndoGroup: () => controller.endUndoGroup(),
    },
    announce: () => {},
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow, createSunPad: makeSunPad },
    resolveKey: () => 'spot:0',
    groups,
  });
  lightPanel.sync();
  const affectsInput = findByAriaLabel(lightPanel.element, 'Affects nodes');
  assert.equal(affectsInput.dataset.mixed, 'true');
  assert.equal(affectsInput.placeholder, 'Mixed');
  affectsInput.value = 'box';
  dispatch(doc, affectsInput, 'change');
  assert.deepEqual(controller.exportRecipe().environment.spotLights[0].affects, ['box']);
  affectsInput.value = '   ';
  dispatch(doc, affectsInput, 'change');
  assert.equal(controller.exportRecipe().environment.spotLights[0].affects, undefined);

  // Full Studio mount verifies Effects tab auto-mounts Post Steps and Line Art panel
  const studioDom = installStudioDom();
  testContext.after(() => studioDom.uninstall());
  const studio = createStudio(studioDom.container, { recipe: makeRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => studio.dispose());
  studio.setWorkspace('look', 'effects');
  const postSteps = studioDom.container.descendants().find(element => element.dataset?.postStepsPanel === 'true');
  assert.ok(postSteps, 'Effects tab mounts the Post stages and Line Art panel');
  assert.equal(postSteps.querySelectorAll('.crucible-studio-post-card').length, 12, '11 post stages + Line art');
  for (const card of postSteps.querySelectorAll('.crucible-studio-post-card')) {
    assert.equal(card.dataset.open, 'false', `${card.dataset.postStage} starts collapsed when disabled`);
    assert.ok(card.querySelector('.crucible-studio-post-stage-icon'), `${card.dataset.postStage} header has a Studio icon`);
  }

  // Exercise textControl non-clearable (iesCustom), setMixed(false), null read, and preparation returning null
  const customSpotController = makeController();
  customSpotController.updateSceneLight('spot:0', { ies: { angles: [0, 45, 90], candela: [1, 0.5, 0] } });
  let preparedPatches = 0;
  const spotPanel = createPropertyPanel({
    documentReference: doc,
    controller: customSpotController,
    announce: () => {},
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow, createSunPad: makeSunPad },
    resolveKey: () => 'spot:0',
    groups,
    prepareRecipe: async () => {
      preparedPatches += 1;
    },
  });
  spotPanel.sync();
  const iesCustomInput = findByAriaLabel(spotPanel.element, 'Custom IES');
  assert.equal(iesCustomInput.value, '0:1, 45:0.5, 90:0');
  iesCustomInput.value = '0:1, 30:0.7, 90:0';
  dispatch(doc, iesCustomInput, 'change');
  assert.deepEqual(customSpotController.exportRecipe().environment.spotLights[0].ies.angles, [0, 30, 90]);
  const iesSelect = findByAriaLabel(spotPanel.element, 'IES profile');
  iesSelect.value = '';
  dispatch(doc, iesSelect, 'change');
  assert.equal(customSpotController.exportRecipe().environment.spotLights[0].ies, undefined);
  assert.equal(preparedPatches, 0, 'clearing IES does not invoke async preparation');

  // Composite gradient background (top/bottom) reads background.top cleanly and auto-opens enabled stage
  const gradController = makeController();
  gradController.updateLook({ effects: { composite: { background: { top: [0.1, 0.2, 0.3], bottom: [0, 0, 0] } } } });
  const gradPostPanel = createPostStepsPanel({
    documentReference: doc,
    controller: gradController,
    builders: { createElement: makeElement, createIcon: makeIcon, createVectorRow: makeVectorRow },
  });
  gradPostPanel.sync();
  assert.equal(gradPostPanel.element.descendants().find(element => element.dataset?.postStage === 'composite').dataset.open, 'true');
  assert.equal(gradPostPanel.element.descendants().find(element => element.dataset?.postStage === 'glare').dataset.open, 'false');
  assert.ok(findByAriaLabel(gradPostPanel.element, 'Composite Backdrop').value.startsWith('#'));

  // Stylize reads default 0 when unset on an enabled stylize stage without sharpen
  gradController.updateLook({ effects: { stylize: { kuwahara: 1 } } });
  gradPostPanel.sync();
  assert.equal(findByAriaLabel(gradPostPanel.element, 'Stylize Sharpen').value, '0');
});
