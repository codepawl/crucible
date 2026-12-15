// Progressive-disclosure PBR lobes, procedural presets, texture map slots, UV transform, and Procedural/Layers helper UI for Studio.
import { RECIPE_ALPHA_MODES } from './agent-scene-capabilities.js';
import { CATALOG_FILE_ID } from './look-catalog.js';
import { MATERIAL_LAYER_DEFAULTS } from './material-layers.js';
import { MATERIAL_MAPPINGS, MATERIAL_PATTERN_TYPES } from './material-name-lists.js';
import { MATERIAL_PRESET_NAMES, applyMaterialPreset } from './material-presets.js';
import { MATERIAL_LAYER_STACK_LIMITS } from './material-stack.js';
import { WEAR_DEFAULTS, WEAR_DIRT_DEFAULTS, WEAR_METAL_DEFAULTS } from './material-wear.js';
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import { choiceDisplayLabel, formatPropertyNumber } from './studio-properties.js';
import { registerStudioStyle } from './studio-registry.js';
import { createTextureSetControl } from './studio-texture-set-setup.js';
import { SUBSURFACE_DEFAULTS } from './subsurface-limits.js';
import { DETAIL_NORMAL_FIELDS, HEIGHT_PARALLAX_FIELDS, NORMAL_CONVENTIONS, TEXTURE_MAP_FIELDS, UV_TRANSFORM_FIELDS } from './texture-set-fields.js';

const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const PATTERN_AXES = Object.freeze(['x', 'y', 'z']);
const PATTERN_RESOLUTIONS = Object.freeze([256, 512, 1024]);

/** All texture map slots exposed in the collapsible Texture maps section. */
export const MATERIAL_TEXTURE_MAP_SLOTS = Object.freeze([
  Object.freeze({ id: 'colorMap', label: 'Color map' }),
  Object.freeze({ id: 'normalMap', label: 'Normal map' }),
  Object.freeze({ id: 'roughnessMap', label: 'Roughness map' }),
  Object.freeze({ id: 'metallicMap', label: 'Metallic map' }),
  Object.freeze({ id: 'occlusionMap', label: 'Occlusion map' }),
  Object.freeze({ id: 'heightMap', label: 'Height map' }),
  Object.freeze({ id: 'detailNormalMap', label: 'Detail normal' }),
  Object.freeze({ id: 'emissiveMap', label: 'Emissive map' }),
]);

/** Readable labels for the 6 procedural presets from src/material-presets.js. */
export const PROCEDURAL_PRESET_LABELS = Object.freeze({
  smoothPlastic: 'Smooth plastic',
  wood: 'Wood',
  grass: 'Grass',
  neon: 'Neon',
  glass: 'Glass',
  brick: 'Brick',
});

registerStudioStyle(`
.crucible-studio-material-pbr {
  display: grid;
  gap: var(--studio-space-8);
  padding-block-start: var(--studio-space-8);
}
.crucible-studio-material-pbr [hidden] {
  display: none;
}
.crucible-studio-pbr-group {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio button.crucible-studio-pbr-group-title {
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  align-items: center;
  justify-content: stretch;
  justify-items: start;
  gap: var(--studio-space-4);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.crucible-studio-pbr-group-title .crucible-studio-chevron,
.crucible-studio-pbr-lobe-title .crucible-studio-chevron {
  inline-size: 14px;
  block-size: 14px;
  transition: transform var(--studio-motion-quick) var(--studio-ease-out);
}
.crucible-studio-pbr-icon {
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-muted);
}
.crucible-studio-pbr-group[data-open="true"] .crucible-studio-pbr-group-title .crucible-studio-chevron,
.crucible-studio-pbr-lobe[data-open="true"] .crucible-studio-pbr-lobe-title .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-pbr-group-body,
.crucible-studio-pbr-lobe-body {
  display: grid;
  gap: var(--studio-space-4);
  padding-block-start: var(--studio-space-4);
}
.crucible-studio-pbr-lobe {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 2%, transparent);
}
.crucible-studio button.crucible-studio-pbr-lobe-title {
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  align-items: center;
  justify-content: stretch;
  justify-items: start;
  gap: var(--studio-space-4);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-muted);
  font-family: var(--studio-font-heading);
  font-size: 11.5px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.crucible-studio-pbr-subtitle {
  margin: var(--studio-space-8) 0 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-muted);
}
.crucible-studio-pbr-subtitle:first-child {
  margin-block-start: 0;
}
.crucible-studio-pbr-layer-list {
  display: grid;
  gap: var(--studio-space-8);
}
.crucible-studio-pbr-layer-card {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.crucible-studio-pbr-layer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--studio-text);
}
.crucible-studio-pbr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4);
}
`);

function stripTextureMapFields(material) {
  for (const field of [...TEXTURE_MAP_FIELDS, 'normalConvention', ...HEIGHT_PARALLAX_FIELDS, ...DETAIL_NORMAL_FIELDS, ...UV_TRANSFORM_FIELDS, 'map']) {
    delete material[field];
  }
}

function stripProceduralFields(material) {
  delete material.pattern;
  delete material.layers;
}

/** True when a material carries any catalog texture map or map sequence. */
export function materialHasAnyTextureMap(material) {
  if (!material || typeof material !== 'object') {
    return false;
  }
  return TEXTURE_MAP_FIELDS.some(field => material[field] !== undefined)
    || material.detailNormalMap !== undefined
    || material.map !== undefined;
}

/** Reads the active emissive map catalog ID from either a map sequence or a graph emission image. */
export function readEmissiveMapId(material) {
  if (typeof material?.map?.sequence?.frames?.[0] === 'string') {
    return material.map.sequence.frames[0];
  }
  if (typeof material?.pattern?.graph?.emission?.image === 'string') {
    return material.pattern.graph.emission.image;
  }
  return '';
}

/** Validates an optional 64-hex catalog asset ID; empty string returns null to clear. */
export function normalizeCatalogAssetId(rawText, label = 'Texture map') {
  const trimmed = String(rawText ?? '').trim().toLowerCase();
  if (trimmed === '') {
    return null;
  }
  if (!CATALOG_FILE_ID.test(trimmed)) {
    throw new RangeError(`${label} must be a 64-character hex catalog asset ID, or empty to clear.`);
  }
  return trimmed;
}

/** Removes fields that become invalid after an edit (such as alphaCutoff when alphaMode is not mask, or UVs without maps). */
export function sanitizeMaterialRecord(material) {
  const next = structuredClone(material);
  if (next.alphaMode !== 'mask') {
    delete next.alphaCutoff;
  }
  if (next.normalMap === undefined) {
    delete next.normalConvention;
  }
  if (next.heightMap === undefined) {
    for (const field of HEIGHT_PARALLAX_FIELDS) {
      delete next[field];
    }
  }
  if (next.detailNormalMap === undefined) {
    for (const field of DETAIL_NORMAL_FIELDS) {
      delete next[field];
    }
  }
  if (!materialHasAnyTextureMap(next)) {
    for (const field of UV_TRANSFORM_FIELDS) {
      delete next[field];
    }
  }
  return next;
}

/**
 * Builds replace operations (`remove-material` + `add-material`) for every distinct material in `materialIds`
 * so adding or removing optional PBR/map/pattern/wear/layer fields applies cleanly in one undo step.
 */
export function buildMaterialReplaceOperations(recipe, materialIds, updater) {
  if (!Array.isArray(materialIds) || materialIds.length === 0) {
    throw new TypeError('buildMaterialReplaceOperations requires at least one material ID.');
  }
  const byId = new Map(recipe.materials.map(material => [material.id, material]));
  const operations = [];
  for (const materialId of [...new Set(materialIds)]) {
    const existing = byId.get(materialId);
    if (!existing) {
      throw new RangeError(`Unknown material "${String(materialId)}".`);
    }
    const updated = sanitizeMaterialRecord(updater(structuredClone(existing)));
    updated.id = materialId;
    operations.push({ type: 'remove-material', id: materialId }, { type: 'add-material', material: updated });
  }
  return operations;
}

/** Builds one-undo-step operations to apply any of the 6 procedural presets from src/material-presets.js. */
export function buildProceduralPresetOperations(recipe, materialIds, presetName) {
  if (!MATERIAL_PRESET_NAMES.includes(presetName)) {
    throw new RangeError(`Unknown procedural preset "${String(presetName)}". Use one of ${MATERIAL_PRESET_NAMES.join(', ')}.`);
  }
  return buildMaterialReplaceOperations(recipe, materialIds, material => {
    const base = { id: material.id, tag: 'surface', preset: presetName };
    return applyMaterialPreset(base, (given, expected) => new RangeError(`Preset ${String(given)} must be ${expected}.`));
  });
}

/** Default procedural pattern object when picking one of the 11 MATERIAL_PATTERN_TYPES. */
export function defaultPatternForType(type) {
  if (!MATERIAL_PATTERN_TYPES.includes(type)) {
    throw new RangeError(`Unknown pattern type "${String(type)}". Use one of ${MATERIAL_PATTERN_TYPES.join(', ')}.`);
  }
  return { type, size: 1, count: 6, bump: 0.6, seed: 1, axis: 'y', resolution: 512, mapping: 'box' };
}

/** Default surface wear configuration matching src/material-wear.js. */
export function defaultWearConfig() {
  return {
    mask: 'edge',
    threshold: WEAR_DEFAULTS.threshold,
    softness: WEAR_DEFAULTS.softness,
    metal: {
      color: [...WEAR_METAL_DEFAULTS.color],
      metallic: WEAR_METAL_DEFAULTS.metallic,
      roughness: WEAR_METAL_DEFAULTS.roughness,
    },
  };
}

/** Default 2-layer height-blended stack matching src/material-stack.js. */
export function defaultLayerStack() {
  return [
    { pattern: { type: 'stone', size: 1, count: 6, bump: 0.6 } },
    { pattern: { type: 'rust', size: 1, count: 6, bump: 0.5 }, mask: 0.35, heightBlend: 0.5 },
  ];
}

/** Reads the active normal strength scalar from detailNormalScale, pattern.bump, or heightScale. */
export function readMaterialNormalScale(material) {
  if (Array.isArray(material?.detailNormalScale)) {
    return material.detailNormalScale[0];
  }
  if (typeof material?.detailNormalScale === 'number') {
    return material.detailNormalScale;
  }
  if (typeof material?.pattern?.bump === 'number') {
    return material.pattern.bump;
  }
  if (typeof material?.heightScale === 'number') {
    return material.heightScale;
  }
  return 1;
}

/** Applies a normal scale edit to whichever normal/relief source is active on `material`. */
export function writeMaterialNormalScale(material, scale) {
  if (material.detailNormalMap !== undefined) {
    material.detailNormalScale = [scale, scale];
  } else if (material.pattern !== undefined) {
    material.pattern = { ...material.pattern, bump: Math.min(4, Math.max(0, scale)) };
  } else if (material.heightMap !== undefined) {
    material.heightScale = Math.min(0.5, Math.max(0, scale));
  }
  return material;
}

function colorDiffers(value, fallback) {
  return Array.isArray(value) && value.some((component, index) => Math.abs(component - fallback[index]) > 1e-4);
}

function hasTransmissionValues(material) {
  return (material.transmission ?? MATERIAL_LAYER_DEFAULTS.transmission) !== MATERIAL_LAYER_DEFAULTS.transmission
    || (material.ior ?? MATERIAL_LAYER_DEFAULTS.ior) !== MATERIAL_LAYER_DEFAULTS.ior
    || (material.thickness ?? MATERIAL_LAYER_DEFAULTS.thickness) !== MATERIAL_LAYER_DEFAULTS.thickness
    || (material.dispersion ?? MATERIAL_LAYER_DEFAULTS.dispersion) !== MATERIAL_LAYER_DEFAULTS.dispersion
    || material.attenuationDistance !== undefined
    || colorDiffers(material.attenuationColor, MATERIAL_LAYER_DEFAULTS.attenuationColor);
}

function hasSubsurfaceValues(material) {
  return Boolean(material.subsurface && (material.subsurface.weight ?? 0) > 0);
}

function hasSheenAnisotropyValues(material) {
  return (material.sheenRoughness ?? MATERIAL_LAYER_DEFAULTS.sheenRoughness) !== MATERIAL_LAYER_DEFAULTS.sheenRoughness
    || colorDiffers(material.sheenColor, MATERIAL_LAYER_DEFAULTS.sheenColor)
    || (material.anisotropy ?? MATERIAL_LAYER_DEFAULTS.anisotropy) !== MATERIAL_LAYER_DEFAULTS.anisotropy
    || (material.anisotropyRotation ?? MATERIAL_LAYER_DEFAULTS.anisotropyRotation) !== MATERIAL_LAYER_DEFAULTS.anisotropyRotation
    || (material.specular ?? MATERIAL_LAYER_DEFAULTS.specular) !== MATERIAL_LAYER_DEFAULTS.specular
    || (material.iridescence ?? MATERIAL_LAYER_DEFAULTS.iridescence) !== MATERIAL_LAYER_DEFAULTS.iridescence;
}

function hasAlphaReliefValues(material) {
  return (material.alphaMode !== undefined && material.alphaMode !== 'opaque')
    || material.alphaCutoff !== undefined
    || material.detailNormalMap !== undefined
    || material.heightMap !== undefined
    || material.pattern !== undefined;
}

/**
 * Creates the progressive-disclosure Material PBR, Texture maps, and Procedural/Layers inspector panel.
 * Mounts inside Studio's Material tab and commits every change in one undo step via `controller.applyImportOperations`.
 */
export function createMaterialPbrPanel({
  documentReference,
  createElement,
  createIcon,
  createVectorRow,
  controller,
  groups = null,
  announce = () => {},
  announceError = announce,
  onAddTextureSet = null,
  onOpenBake = null,
  getActiveMaterialIds = () => {
    const recipe = controller.exportRecipe();
    const node = recipe.nodes.find(candidate => candidate.id === controller.selectedNodeId);
    if (node?.material) return [node.material];
    return recipe.materials[0] ? [recipe.materials[0].id] : [];
  },
}) {
  const openState = new Map();

  function isGroupOpen(groupId, defaultOpen = false) {
    if (groups) {
      return groups.isOpen(groupId, defaultOpen);
    }
    return openState.has(groupId) ? openState.get(groupId) : defaultOpen;
  }

  function setGroupOpen(groupId, open) {
    if (groups) {
      groups.setOpen(groupId, open);
    } else {
      openState.set(groupId, open);
    }
  }

  function activeMaterial() {
    const ids = getActiveMaterialIds();
    if (ids.length === 0) return null;
    return controller.exportRecipe().materials.find(material => material.id === ids[0]) ?? null;
  }

  function commitMaterialChange(updater) {
    const ids = getActiveMaterialIds();
    if (ids.length === 0) return false;
    try {
      const operations = buildMaterialReplaceOperations(controller.exportRecipe(), ids, updater);
      controller.applyImportOperations(operations, { detail: { kind: 'material', materialId: ids[0] } });
      sync();
      return true;
    } catch (error) {
      announceError(error.message);
      sync();
      return false;
    }
  }

  function buildLine(label, ...controls) {
    const head = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-prop-head' },
      createElement(documentReference, 'span', { className: 'crucible-studio-prop-label', textContent: label, title: label }),
    );
    return createElement(documentReference, 'div', { className: 'crucible-studio-prop' }, head, ...controls);
  }

  function buildCollapsibleSection({ key, titleClassName, bodyClassName, containerClassName, dataset, titleText, iconName, children }) {
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const sectionIcon = createIcon(documentReference, iconName);
    sectionIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-pbr-icon');
    const title = createElement(
      documentReference,
      'button',
      { type: 'button', className: titleClassName, attributes: { 'aria-expanded': 'false' } },
      chevron,
      sectionIcon,
      createElement(documentReference, 'span', { textContent: titleText }),
    );
    const body = createElement(documentReference, 'div', { className: bodyClassName, hidden: true }, ...children);
    const container = createElement(
      documentReference,
      'div',
      { className: containerClassName, dataset: { ...dataset, open: 'false' } },
      title,
      body,
    );
    function showOpen(open) {
      container.dataset.open = open ? 'true' : 'false';
      title.setAttribute('aria-expanded', open ? 'true' : 'false');
      body.hidden = !open;
    }
    showOpen(isGroupOpen(key));
    title.addEventListener('click', () => {
      const next = container.dataset.open !== 'true';
      setGroupOpen(key, next);
      showOpen(next);
    });
    return { container, showOpen };
  }

  function buildCollapsibleGroup(groupId, titleText, iconName, children) {
    return buildCollapsibleSection({
      key: `materialPbr.${groupId}`,
      titleClassName: 'crucible-studio-pbr-group-title',
      bodyClassName: 'crucible-studio-pbr-group-body',
      containerClassName: 'crucible-studio-pbr-group',
      dataset: { pbrGroup: groupId },
      titleText,
      iconName,
      children,
    }).container;
  }

  function buildLobeGroup(lobeId, titleText, iconName, hasNonDefault, children) {
    const key = `materialPbr.lobe.${lobeId}`;
    const section = buildCollapsibleSection({
      key,
      titleClassName: 'crucible-studio-pbr-lobe-title',
      bodyClassName: 'crucible-studio-pbr-lobe-body',
      containerClassName: 'crucible-studio-pbr-lobe',
      dataset: { pbrLobe: lobeId },
      titleText,
      iconName,
      children,
    });
    return {
      container: section.container,
      syncOpen: material => section.showOpen(isGroupOpen(key, hasNonDefault(material))),
    };
  }

  function makeSlider(label, { min, max, step, unit = '', accessibleName = label }, onCommit) {
    const output = createElement(documentReference, 'output');
    const input = createElement(documentReference, 'input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(min),
      attributes: { 'aria-label': accessibleName },
    });
    input.addEventListener('input', () => {
      const value = Number(input.value);
      output.textContent = formatPropertyNumber(value);
      onCommit(value);
    });
    const unitMark = createElement(documentReference, 'span', { className: 'crucible-studio-prop-unit', textContent: unit, attributes: { 'aria-hidden': 'true' } });
    const container = buildLine(label, input, output, unitMark);
    container.dataset.control = 'slider';
    return {
      container,
      setValue: value => {
        input.value = String(value);
        output.textContent = formatPropertyNumber(value);
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
    };
  }

  function makeNumber(label, { min, max, step, unit = '', clearable = false, integer = false, accessibleName = label }, onCommit) {
    const input = createElement(documentReference, 'input', {
      type: 'number',
      min: String(min),
      max: String(max),
      step: String(step),
      placeholder: clearable ? 'None' : '',
      attributes: { 'aria-label': accessibleName },
    });
    input.addEventListener('change', () => {
      if (input.value.trim() === '' && clearable) {
        onCommit(null);
        return;
      }
      const parsed = Number(input.value);
      if (input.value.trim() !== '' && Number.isFinite(parsed)) {
        onCommit(integer ? Math.round(parsed) : parsed);
      } else {
        sync();
      }
    });
    const unitMark = createElement(documentReference, 'span', { className: 'crucible-studio-prop-unit', textContent: unit, attributes: { 'aria-hidden': 'true' } });
    return {
      container: buildLine(label, input, unitMark),
      setValue: value => {
        input.value = value == null || !Number.isFinite(value) ? '' : formatPropertyNumber(value);
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
    };
  }

  function makeColour(label, accessibleName, onCommit) {
    const input = createElement(documentReference, 'input', {
      type: 'color',
      value: '#ffffff',
      attributes: { 'aria-label': accessibleName },
    });
    input.addEventListener('input', () => onCommit(hexToLinearRgb(input.value)));
    return {
      container: buildLine(label, input),
      setValue: value => {
        input.value = linearRgbToHex(value);
      },
    };
  }

  function makeToggle(label, accessibleName, onCommit) {
    const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-switch',
      attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': accessibleName },
    }, knob);
    button.addEventListener('click', () => onCommit(button.getAttribute('aria-checked') !== 'true'));
    return {
      container: buildLine(label, button),
      setValue: value => button.setAttribute('aria-checked', value ? 'true' : 'false'),
      setDisabled: disabled => {
        button.disabled = disabled;
        button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      },
    };
  }

  function makeSelect(label, choices, accessibleName, onCommit) {
    const select = createElement(documentReference, 'select', { attributes: { 'aria-label': accessibleName } });
    select.append(...choices.map(choice => createElement(documentReference, 'option', { value: choice.value, textContent: choice.label })));
    select.addEventListener('change', () => onCommit(select.value));
    return {
      container: buildLine(label, select),
      setValue: value => {
        select.value = value;
      },
      setDisabled: disabled => {
        select.disabled = disabled;
      },
    };
  }

  function makeText(label, { placeholder = '', accessibleName = label }, onCommit) {
    const input = createElement(documentReference, 'input', {
      type: 'text',
      placeholder,
      attributes: { 'aria-label': accessibleName },
    });
    input.addEventListener('change', () => onCommit(input.value));
    return {
      container: buildLine(label, input),
      setValue: value => {
        input.value = value;
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
    };
  }

  // 1. Procedural Presets (6 presets from src/material-presets.js)
  const proceduralPresetChips = MATERIAL_PRESET_NAMES.map(presetName => {
    const label = PROCEDURAL_PRESET_LABELS[presetName];
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: label,
      dataset: { proceduralPreset: presetName },
    });
    button.addEventListener('click', () => {
      const ids = getActiveMaterialIds();
      if (ids.length === 0) return;
      try {
        const operations = buildProceduralPresetOperations(controller.exportRecipe(), ids, presetName);
        controller.applyImportOperations(operations, { detail: { kind: 'material', materialId: ids[0] } });
        announce(`Applied ${label} preset`);
        sync();
      } catch (error) {
        announceError(error.message);
      }
    });
    return button;
  });
  const presetGroup = buildCollapsibleGroup('proceduralPresets', 'Procedural presets', 'look', [
    createElement(documentReference, 'div', { className: 'crucible-studio-chips', attributes: { role: 'group', 'aria-label': 'Procedural material presets' } }, ...proceduralPresetChips),
  ]);

  // 2. Surface Lobes (Transmission/IOR, Subsurface, Sheen, Anisotropy, Alpha, Normal scale)
  const transmissionSlider = makeSlider('Transmission', { min: 0, max: 1, step: 0.02 }, value => commitMaterialChange(material => ({ ...material, transmission: value })));
  const iorNumber = makeNumber('IOR', { min: 1, max: 2.5, step: 0.01 }, value => commitMaterialChange(material => ({ ...material, ior: value })));
  const thicknessNumber = makeNumber('Thickness', { min: 0, max: 1000, step: 0.05, unit: 'm' }, value => commitMaterialChange(material => ({ ...material, thickness: value })));
  const dispersionSlider = makeSlider('Dispersion', { min: 0, max: 10, step: 0.1 }, value => commitMaterialChange(material => ({ ...material, dispersion: value })));
  const attenuationColor = makeColour('Attenuation', 'Attenuation color', value => commitMaterialChange(material => ({ ...material, attenuationColor: value })));
  const attenuationDistance = makeNumber('Atten. dist.', { min: 0.001, max: 1000, step: 0.1, unit: 'm', clearable: true, accessibleName: 'Attenuation distance' }, value => commitMaterialChange(material => {
    if (value === null) {
      delete material.attenuationDistance;
    } else {
      material.attenuationDistance = value;
    }
    return material;
  }));

  const subsurfaceWeight = makeSlider('Weight', { min: 0, max: 1, step: 0.02, accessibleName: 'Subsurface weight' }, value => commitMaterialChange(material => {
    if (value <= 0) {
      delete material.subsurface;
      return material;
    }
    material.subsurface = { ...SUBSURFACE_DEFAULTS, radius: [...SUBSURFACE_DEFAULTS.radius], ...(material.subsurface ?? {}), weight: value };
    return material;
  }));
  const subsurfaceScale = makeNumber('Scale', { min: 0, max: 10, step: 0.01, unit: 'm', accessibleName: 'Subsurface scale' }, value => commitMaterialChange(material => ({
    ...material,
    subsurface: { ...material.subsurface, scale: value },
  })));
  const subsurfaceRadius = createVectorRow(documentReference, 'SSS radius', values => commitMaterialChange(material => ({
    ...material,
    subsurface: { ...material.subsurface, radius: values.map(component => Math.min(100, Math.max(0, component))) },
  })), { axisNames: ['x', 'y', 'z'], accessibleTitle: 'Subsurface radius' });

  const sheenColor = makeColour('Sheen color', 'Sheen color', value => commitMaterialChange(material => ({ ...material, sheenColor: value })));
  const sheenRoughness = makeSlider('Sheen rough', { min: 0, max: 1, step: 0.02, accessibleName: 'Sheen roughness' }, value => commitMaterialChange(material => ({ ...material, sheenRoughness: value })));

  const anisotropySlider = makeSlider('Anisotropy', { min: 0, max: 1, step: 0.02 }, value => commitMaterialChange(material => ({ ...material, anisotropy: value })));
  const anisotropyRotation = makeSlider('Aniso. angle', { min: -360, max: 360, step: 1, unit: '°', accessibleName: 'Anisotropy rotation' }, value => commitMaterialChange(material => ({ ...material, anisotropyRotation: value * DEGREES_TO_RADIANS })));

  const specularSlider = makeSlider('Specular', { min: 0, max: 4, step: 0.05 }, value => commitMaterialChange(material => ({ ...material, specular: value })));
  const iridescenceSlider = makeSlider('Iridescence', { min: 0, max: 1, step: 0.02 }, value => commitMaterialChange(material => ({ ...material, iridescence: value })));

  const alphaModeSelect = makeSelect('Alpha mode', RECIPE_ALPHA_MODES.map(mode => ({ value: mode, label: choiceDisplayLabel(mode) })), 'Alpha mode', value => commitMaterialChange(material => {
    material.alphaMode = value;
    if (value === 'mask' && material.alphaCutoff === undefined) {
      material.alphaCutoff = 0.5;
    }
    if (value !== 'mask') {
      delete material.alphaCutoff;
    }
    return material;
  }));
  const alphaCutoffSlider = makeSlider('Alpha cutoff', { min: 0, max: 1, step: 0.02 }, value => commitMaterialChange(material => ({ ...material, alphaMode: 'mask', alphaCutoff: value })));
  const normalScaleSlider = makeSlider('Normal scale', { min: 0, max: 4, step: 0.05 }, value => commitMaterialChange(material => writeMaterialNormalScale(material, value)));

  const transmissionLobe = buildLobeGroup('transmission', 'Transmission and glass', 'seeThrough', hasTransmissionValues, [
    transmissionSlider.container,
    iorNumber.container,
    thicknessNumber.container,
    dispersionSlider.container,
    attenuationColor.container,
    attenuationDistance.container,
  ]);
  const subsurfaceLobe = buildLobeGroup('subsurface', 'Subsurface', 'sun', hasSubsurfaceValues, [
    subsurfaceWeight.container,
    subsurfaceScale.container,
    subsurfaceRadius.container,
  ]);
  const sheenAnisotropyLobe = buildLobeGroup('sheenAnisotropy', 'Sheen and anisotropy', 'look', hasSheenAnisotropyValues, [
    sheenColor.container,
    sheenRoughness.container,
    anisotropySlider.container,
    anisotropyRotation.container,
    specularSlider.container,
    iridescenceSlider.container,
  ]);
  const alphaReliefLobe = buildLobeGroup('alphaRelief', 'Alpha and relief', 'globe', hasAlphaReliefValues, [
    alphaModeSelect.container,
    alphaCutoffSlider.container,
    normalScaleSlider.container,
  ]);
  const lobeGroups = [transmissionLobe, subsurfaceLobe, sheenAnisotropyLobe, alphaReliefLobe];

  const lobesGroup = buildCollapsibleGroup('surfaceLobes', 'PBR lobes', 'sun', lobeGroups.map(lobe => lobe.container));

  // 3. Texture maps & UV transform (collapsible)
  const mapInputs = MATERIAL_TEXTURE_MAP_SLOTS.map(slot => {
    const control = makeText(slot.label, { placeholder: '64-hex catalog ID', accessibleName: slot.label }, rawValue => {
      try {
        const assetId = normalizeCatalogAssetId(rawValue, slot.label);
        commitMaterialChange(material => {
          if (slot.id === 'emissiveMap') {
            if (assetId === null) {
              delete material.map;
            } else {
              stripProceduralFields(material);
              delete material.colorMap;
              material.map = { sequence: { frames: [assetId, assetId], fps: 1, loop: true } };
              if (!(material.emission > 0)) {
                material.emission = 1;
              }
            }
            return material;
          }
          if (assetId === null) {
            delete material[slot.id];
          } else {
            stripProceduralFields(material);
            if (slot.id === 'colorMap') {
              delete material.map;
            }
            material[slot.id] = assetId;
          }
          return material;
        });
      } catch (error) {
        announceError(error.message);
        sync();
      }
    });
    control.container.dataset.mapSlot = slot.id;
    return { slot, ...control };
  });

  const normalConventionSelect = makeSelect('Normal space', NORMAL_CONVENTIONS.map(name => ({ value: name, label: name === 'directx' ? 'DirectX' : 'OpenGL' })), 'Normal convention', value => commitMaterialChange(material => ({ ...material, normalConvention: value })));
  const uvScaleRow = createVectorRow(documentReference, 'UV repeat', values => commitMaterialChange(material => ({
    ...material,
    uvScale: values.map(component => Math.min(10000, Math.max(0.001, component))),
  })), { axisNames: ['x', 'y'], accessibleTitle: 'UV repeat' });
  const uvOffsetRow = createVectorRow(documentReference, 'UV offset', values => commitMaterialChange(material => ({
    ...material,
    uvOffset: values.map(component => Math.min(10000, Math.max(-10000, component))),
  })), { axisNames: ['x', 'y'], accessibleTitle: 'UV offset' });
  const uvRotationSlider = makeSlider('UV rotation', { min: -360, max: 360, step: 1, unit: '°' }, value => commitMaterialChange(material => ({ ...material, uvRotation: value })));

  const textureSetControl = onAddTextureSet ? createTextureSetControl({ documentReference, createElement, onFiles: onAddTextureSet }) : null;
  const bakeMapsButton = onOpenBake
    ? createElement(documentReference, 'button', {
      type: 'button',
      textContent: 'Bake maps…',
      dataset: { pbrAction: 'bake-maps' },
      attributes: { title: 'Bake AO, normal, curvature or lightmap onto the selected mesh material' },
    })
    : null;
  bakeMapsButton?.addEventListener('click', () => onOpenBake());
  const bakeMapsRow = bakeMapsButton
    ? createElement(documentReference, 'div', { className: 'crucible-studio-pbr-actions', dataset: { bakeMapsRow: 'true' } }, bakeMapsButton)
    : null;
  const textureMapsGroup = buildCollapsibleGroup('textureMaps', 'Texture maps', 'globe', [
    ...mapInputs.map(entry => entry.container),
    normalConventionSelect.container,
    createElement(documentReference, 'p', { className: 'crucible-studio-pbr-subtitle', textContent: 'UV transform' }),
    uvScaleRow.container,
    uvOffsetRow.container,
    uvRotationSlider.container,
    ...(textureSetControl ? [textureSetControl.container] : []),
    ...(bakeMapsRow ? [bakeMapsRow] : []),
  ]);

  // 4. Procedural & Layers (11 patterns + wear + height-blended layer stack)
  const patternChoices = [
    { value: '', label: 'None' },
    ...MATERIAL_PATTERN_TYPES.map(type => ({ value: type, label: choiceDisplayLabel(type) })),
  ];
  const patternTypeSelect = makeSelect('Pattern', patternChoices, 'Procedural pattern', value => commitMaterialChange(material => {
    if (value === '') {
      delete material.pattern;
      return material;
    }
    stripTextureMapFields(material);
    delete material.layers;
    material.pattern = defaultPatternForType(value);
    return material;
  }));
  const patternSizeNumber = makeNumber('Tile size', { min: 0.01, max: 100, step: 0.1, unit: 'm', accessibleName: 'Pattern tile size' }, value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, size: value },
  })));
  const patternCountNumber = makeNumber('Count', { min: 1, max: 64, step: 1, integer: true, accessibleName: 'Pattern count' }, value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, count: value },
  })));
  const patternBumpSlider = makeSlider('Bump', { min: 0, max: 4, step: 0.05, accessibleName: 'Pattern bump' }, value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, bump: value },
  })));
  const patternSeedNumber = makeNumber('Seed', { min: 0, max: 0x7fffffff, step: 1, integer: true, accessibleName: 'Pattern seed' }, value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, seed: value },
  })));
  const patternAxisSelect = makeSelect('Axis', PATTERN_AXES.map(axis => ({ value: axis, label: axis.toUpperCase() })), 'Pattern axis', value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, axis: value },
  })));
  const patternMappingSelect = makeSelect('Mapping', MATERIAL_MAPPINGS.map(mapping => ({ value: mapping, label: mapping.toUpperCase() })), 'Pattern mapping', value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, mapping: value },
  })));
  const patternResolutionSelect = makeSelect('Resolution', PATTERN_RESOLUTIONS.map(size => ({ value: String(size), label: `${size} px` })), 'Pattern resolution', value => commitMaterialChange(material => ({
    ...material,
    pattern: { ...material.pattern, resolution: Number(value) },
  })));

  // Wear controls
  const wearToggle = makeToggle('Surface wear', 'Surface wear', enabled => commitMaterialChange(material => {
    if (!enabled) {
      delete material.wear;
    } else {
      material.wear = defaultWearConfig();
    }
    return material;
  }));
  const wearMaskInput = makeText('Wear group', { placeholder: 'edge', accessibleName: 'Wear vertex group' }, value => commitMaterialChange(material => {
    const name = value.trim();
    if (!name) {
      throw new RangeError('Wear vertex group name cannot be empty.');
    }
    material.wear = { ...material.wear, mask: name };
    return material;
  }));
  const wearThresholdSlider = makeSlider('Wear level', { min: 0, max: 1, step: 0.02, accessibleName: 'Wear threshold' }, value => commitMaterialChange(material => ({
    ...material,
    wear: { ...material.wear, threshold: value },
  })));
  const wearSoftnessSlider = makeSlider('Wear fade', { min: 0.001, max: 0.5, step: 0.01, accessibleName: 'Wear softness' }, value => commitMaterialChange(material => ({
    ...material,
    wear: { ...material.wear, softness: value },
  })));
  const wearDirtToggle = makeToggle('Dirt layer', 'Wear dirt layer', enabled => commitMaterialChange(material => {
    const wear = { ...material.wear };
    if (!enabled) {
      delete wear.dirt;
    } else {
      wear.dirt = {
        mask: 'cavity',
        threshold: WEAR_DEFAULTS.threshold,
        softness: WEAR_DEFAULTS.softness,
        color: [...WEAR_DIRT_DEFAULTS.color],
        roughness: WEAR_DIRT_DEFAULTS.roughness,
      };
    }
    material.wear = wear;
    return material;
  }));

  function currentLayersOf(material) {
    return material.pattern?.type === 'layers' ? material.pattern.layers : null;
  }

  // Layer stack toggle & list
  const layerStackToggle = makeToggle('Layer stack', 'Height-blended layer stack', enabled => commitMaterialChange(material => {
    if (!enabled) {
      delete material.layers;
      delete material.pattern;
    } else {
      stripTextureMapFields(material);
      delete material.pattern;
      material.layers = defaultLayerStack();
    }
    return material;
  }));
  const layerListContainer = createElement(documentReference, 'div', { className: 'crucible-studio-pbr-layer-list', hidden: true });
  const addLayerButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add layer', dataset: { addMaterialLayer: 'true' }, hidden: true });
  addLayerButton.addEventListener('click', () => commitMaterialChange(material => {
    const current = [...currentLayersOf(material)];
    if (current.length >= MATERIAL_LAYER_STACK_LIMITS.maxLayers) {
      return material;
    }
    delete material.pattern;
    current.push({ pattern: { type: 'noise', size: 1, count: 6, bump: 0.4 }, mask: 0.4, heightBlend: 0.5 });
    material.layers = current;
    return material;
  }));

  function renderLayerStack(layers) {
    if (!layers) {
      layerListContainer.hidden = true;
      addLayerButton.hidden = true;
      layerListContainer.replaceChildren();
      return;
    }
    layerListContainer.hidden = false;
    addLayerButton.hidden = layers.length >= MATERIAL_LAYER_STACK_LIMITS.maxLayers;
    const cards = layers.map((layer, index) => {
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        dataset: { removeMaterialLayer: String(index) },
        hidden: layers.length <= MATERIAL_LAYER_STACK_LIMITS.minLayers,
      });
      removeButton.addEventListener('click', () => commitMaterialChange(material => {
        const nextLayers = currentLayersOf(material).filter((_, layerIndex) => layerIndex !== index);
        delete material.pattern;
        material.layers = nextLayers;
        return material;
      }));
      const head = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-pbr-layer-head' },
        createElement(documentReference, 'span', { textContent: index === 0 ? 'Base layer' : `Layer ${index + 1}` }),
        removeButton,
      );
      const layerTypeSelect = makeSelect('Type', MATERIAL_PATTERN_TYPES.map(type => ({ value: type, label: choiceDisplayLabel(type) })), `Layer ${index + 1} pattern`, nextType => commitMaterialChange(material => {
        const nextLayers = structuredClone(currentLayersOf(material));
        nextLayers[index] = { ...nextLayers[index], pattern: { ...nextLayers[index].pattern, type: nextType } };
        delete material.pattern;
        material.layers = nextLayers;
        return material;
      }));
      layerTypeSelect.setValue(layer.pattern.type);
      const cardChildren = [head, layerTypeSelect.container];
      if (index > 0) {
        const maskSlider = makeSlider('Mask', { min: 0, max: 1, step: 0.02, accessibleName: `Layer ${index + 1} mask` }, nextMask => commitMaterialChange(material => {
          const nextLayers = structuredClone(currentLayersOf(material));
          nextLayers[index] = { ...nextLayers[index], mask: nextMask };
          delete material.pattern;
          material.layers = nextLayers;
          return material;
        }));
        maskSlider.setValue(layer.mask);
        const blendSlider = makeSlider('Height blend', { min: 0, max: 1, step: 0.02, accessibleName: `Layer ${index + 1} height blend` }, nextBlend => commitMaterialChange(material => {
          const nextLayers = structuredClone(currentLayersOf(material));
          nextLayers[index] = { ...nextLayers[index], heightBlend: nextBlend };
          delete material.pattern;
          material.layers = nextLayers;
          return material;
        }));
        blendSlider.setValue(layer.heightBlend);
        cardChildren.push(maskSlider.container, blendSlider.container);
      }
      return createElement(documentReference, 'div', { className: 'crucible-studio-pbr-layer-card', dataset: { layerIndex: String(index) } }, ...cardChildren);
    });
    layerListContainer.replaceChildren(...cards);
  }

  const proceduralGroup = buildCollapsibleGroup('proceduralAndLayers', 'Procedural and layers', 'seeThrough', [
    patternTypeSelect.container,
    patternSizeNumber.container,
    patternCountNumber.container,
    patternBumpSlider.container,
    patternSeedNumber.container,
    patternAxisSelect.container,
    patternMappingSelect.container,
    patternResolutionSelect.container,
    createElement(documentReference, 'p', { className: 'crucible-studio-pbr-subtitle', textContent: 'Wear' }),
    wearToggle.container,
    wearMaskInput.container,
    wearThresholdSlider.container,
    wearSoftnessSlider.container,
    wearDirtToggle.container,
    createElement(documentReference, 'p', { className: 'crucible-studio-pbr-subtitle', textContent: 'Layer stack' }),
    layerStackToggle.container,
    layerListContainer,
    createElement(documentReference, 'div', { className: 'crucible-studio-pbr-actions' }, addLayerButton),
  ]);

  const element = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-material-pbr', dataset: { materialPbrPanel: 'true' } },
    presetGroup,
    lobesGroup,
    textureMapsGroup,
    proceduralGroup,
  );

  function sync() {
    const material = activeMaterial();
    element.hidden = !material;
    if (!material) {
      return;
    }

    for (const lobe of lobeGroups) {
      lobe.syncOpen(material);
    }

    // Surface lobes
    transmissionSlider.setValue(material.transmission ?? MATERIAL_LAYER_DEFAULTS.transmission);
    iorNumber.setValue(material.ior ?? MATERIAL_LAYER_DEFAULTS.ior);
    thicknessNumber.setValue(material.thickness ?? MATERIAL_LAYER_DEFAULTS.thickness);
    dispersionSlider.setValue(material.dispersion ?? MATERIAL_LAYER_DEFAULTS.dispersion);
    attenuationColor.setValue(material.attenuationColor ?? MATERIAL_LAYER_DEFAULTS.attenuationColor);
    attenuationDistance.setValue(material.attenuationDistance ?? null);

    const subsurface = material.subsurface ?? null;
    subsurfaceWeight.setValue(subsurface?.weight ?? SUBSURFACE_DEFAULTS.weight);
    subsurfaceScale.setValue(subsurface?.scale ?? SUBSURFACE_DEFAULTS.scale);
    subsurfaceScale.setDisabled(!subsurface);
    subsurfaceRadius.setValues(subsurface?.radius ?? SUBSURFACE_DEFAULTS.radius, 1000);
    subsurfaceRadius.setDisabled(!subsurface);

    sheenColor.setValue(material.sheenColor ?? MATERIAL_LAYER_DEFAULTS.sheenColor);
    sheenRoughness.setValue(material.sheenRoughness ?? MATERIAL_LAYER_DEFAULTS.sheenRoughness);
    anisotropySlider.setValue(material.anisotropy ?? MATERIAL_LAYER_DEFAULTS.anisotropy);
    anisotropyRotation.setValue((material.anisotropyRotation ?? MATERIAL_LAYER_DEFAULTS.anisotropyRotation) * RADIANS_TO_DEGREES);
    specularSlider.setValue(material.specular ?? MATERIAL_LAYER_DEFAULTS.specular);
    iridescenceSlider.setValue(material.iridescence ?? MATERIAL_LAYER_DEFAULTS.iridescence);

    const alphaMode = material.alphaMode;
    alphaModeSelect.setValue(alphaMode);
    alphaCutoffSlider.setValue(material.alphaCutoff ?? 0.5);
    alphaCutoffSlider.setDisabled(alphaMode !== 'mask');

    const hasNormalRelief = material.detailNormalMap !== undefined || material.pattern !== undefined || material.heightMap !== undefined;
    normalScaleSlider.setValue(readMaterialNormalScale(material));
    normalScaleSlider.setDisabled(!hasNormalRelief);

    // Texture maps & UV transform
    for (const entry of mapInputs) {
      const value = entry.slot.id === 'emissiveMap' ? readEmissiveMapId(material) : (material[entry.slot.id] ?? '');
      entry.setValue(value);
    }
    normalConventionSelect.setValue(material.normalConvention ?? 'opengl');
    normalConventionSelect.setDisabled(material.normalMap === undefined);
    const hasMaps = materialHasAnyTextureMap(material);
    uvScaleRow.setValues(material.uvScale ?? [1, 1], 1000);
    uvScaleRow.setDisabled(!hasMaps);
    uvOffsetRow.setValues(material.uvOffset ?? [0, 0], 1000);
    uvOffsetRow.setDisabled(!hasMaps);
    uvRotationSlider.setValue(material.uvRotation ?? 0);
    uvRotationSlider.setDisabled(!hasMaps);

    // Procedural pattern
    const presetPattern = material.pattern && MATERIAL_PATTERN_TYPES.includes(material.pattern.type) ? material.pattern : null;
    patternTypeSelect.setValue(presetPattern?.type ?? '');
    const hasPattern = presetPattern !== null;
    patternSizeNumber.setValue(presetPattern?.size ?? 1);
    patternSizeNumber.setDisabled(!hasPattern);
    patternCountNumber.setValue(presetPattern?.count ?? 6);
    patternCountNumber.setDisabled(!hasPattern);
    patternBumpSlider.setValue(presetPattern?.bump ?? 0.6);
    patternBumpSlider.setDisabled(!hasPattern);
    patternSeedNumber.setValue(presetPattern?.seed ?? 1);
    patternSeedNumber.setDisabled(!hasPattern);
    patternAxisSelect.setValue(presetPattern?.axis ?? 'y');
    patternAxisSelect.setDisabled(!hasPattern);
    patternMappingSelect.setValue(presetPattern?.mapping ?? 'box');
    patternMappingSelect.setDisabled(!hasPattern);
    patternResolutionSelect.setValue(String(presetPattern?.resolution ?? 512));
    patternResolutionSelect.setDisabled(!hasPattern);

    // Wear
    const wear = material.wear ?? null;
    wearToggle.setValue(Boolean(wear));
    wearMaskInput.setValue(wear?.mask ?? 'edge');
    wearMaskInput.setDisabled(!wear);
    wearThresholdSlider.setValue(wear?.threshold ?? WEAR_DEFAULTS.threshold);
    wearThresholdSlider.setDisabled(!wear);
    wearSoftnessSlider.setValue(wear?.softness ?? WEAR_DEFAULTS.softness);
    wearSoftnessSlider.setDisabled(!wear);
    wearDirtToggle.setValue(Boolean(wear?.dirt));
    wearDirtToggle.setDisabled(!wear);

    // Layer stack
    const layers = currentLayersOf(material);
    layerStackToggle.setValue(Boolean(layers));
    renderLayerStack(layers);
  }

  return { element, sync };
}
