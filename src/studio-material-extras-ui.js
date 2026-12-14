// Collapsible Material Stylized & Water UI (toon, retro, surfaceCover, water presets, caustics, waterGlint).
// Defaults stay local so entry:studio keeps heavy GLSL shader modules lazy until selected by a material.
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import { buildMaterialReplaceOperations } from './studio-material-pbr-ui.js';
import { createPropertyLine, createSwitchLine } from './studio-property-panel.js';
import { registerStudioStyle } from './studio-registry.js';

const MAX_TOON_STEPS = 8;
const TOON_RIM_DEFAULTS = Object.freeze({ color: Object.freeze([1, 1, 1]), strength: 1, power: 3 });
const TOON_BASE_DEFAULTS = Object.freeze({ color: Object.freeze([0.65, 0.82, 1]), strength: 0.5 });
const RETRO_SNAP_LIMITS = Object.freeze({ minimum: 16, maximum: 4096 });
const SURFACE_COVER_OUTPUTS = Object.freeze(['slope', 'normalY', 'height']);
const SURFACE_COVER_DEFAULTS = Object.freeze({ output: 'slope', edge: 0.5, softness: 0.1, color: Object.freeze([0.9, 0.92, 0.95]), roughness: 0.85 });
const WATER_PRESETS = Object.freeze({ lake: 'lake', sea: 'sea', river: 'river' });
const WATER_DEFAULT_PRESET = 'lake';
const WATER_MAXIMUM_ABSORPTION = 20;
const WATER_CAUSTICS_RANGES = Object.freeze({
  scale: Object.freeze({ minimum: 0.05, maximum: 50, default: 1.2 }),
  speed: Object.freeze({ minimum: 0, maximum: 10, default: 0.5 }),
  intensity: Object.freeze({ minimum: 0, maximum: 10, default: 2 }),
  depthFade: Object.freeze({ minimum: 0, maximum: 10, default: 0.35 }),
});

const TOON_EDGE_OPTIONS = Object.freeze([
  { id: '0', label: 'Soft' },
  { id: '1', label: 'Hard' },
  { id: '2', label: 'Bayer' },
]);

registerStudioStyle(`
.crucible-studio-material-extras {
  display: grid;
  gap: var(--studio-space-8);
  padding-block-start: var(--studio-space-8);
}
.crucible-studio-material-extras [hidden] {
  display: none;
}
`);

function createCollapsibleSection({ documentReference, createElement, createIcon, id, title, iconName }) {
  let open = false;
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-extras-body', hidden: true });
  const chevron = createIcon(documentReference, 'chevron');
  chevron.classList?.add('crucible-studio-chevron');
  const titleSpan = createElement(documentReference, 'span', { textContent: title });
  const button = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-extras-title',
      attributes: { 'aria-expanded': 'false' },
      dataset: { materialExtrasToggle: id },
    },
    chevron,
    createIcon(documentReference, iconName),
    titleSpan,
  );
  const group = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-extras-group', dataset: { open: 'false', materialExtrasSection: id } },
    button,
    body,
  );
  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    group.dataset.open = open ? 'true' : 'false';
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) body.removeAttribute('hidden');
    else body.setAttribute('hidden', '');
    body.hidden = !open;
  }
  button.addEventListener('click', () => setOpen(!open));
  return { group, body, setOpen };
}

/**
 * Mounts collapsible Stylized & water controls inside Material inspector.
 */
export function mountMaterialExtrasPanel({
  documentReference,
  createElement,
  createIcon,
  container,
  controller,
  loadAgentSceneModules,
  activeMaterialIds,
  announce,
  announceError,
}) {
  const root = createElement(documentReference, 'div', { className: 'crucible-studio-material-extras', dataset: { materialExtrasPanel: 'true' } });
  const section = createCollapsibleSection({
    documentReference,
    createElement,
    createIcon,
    id: 'stylized-water',
    title: 'Stylized & water',
    iconName: 'looks',
  });

  // Toon & Stylized
  const toonStepsInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: '0',
    max: String(MAX_TOON_STEPS),
    step: '1',
    value: '0',
    dataset: { materialToon: 'true' },
    attributes: { 'aria-label': 'Toon bands' },
  });
  const toonEdgeSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: TOON_EDGE_OPTIONS[0].id, dataset: { materialToonEdge: 'true' }, attributes: { 'aria-label': 'Toon edge' } },
    ...TOON_EDGE_OPTIONS.map(opt => createElement(documentReference, 'option', { value: opt.id, textContent: opt.label })),
  );
  const toonRimSwitch = createSwitchLine(documentReference, createElement, 'Toon rim');
  const toonBaseSwitch = createSwitchLine(documentReference, createElement, 'Toon shadow tint');

  const retroSwitch = createSwitchLine(documentReference, createElement, 'Retro vertex snap');
  const retroXInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: String(RETRO_SNAP_LIMITS.minimum),
    max: String(RETRO_SNAP_LIMITS.maximum),
    step: '16',
    value: '160',
    dataset: { materialRetroX: 'true' },
    attributes: { 'aria-label': 'Snap width' },
  });
  const retroYInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: String(RETRO_SNAP_LIMITS.minimum),
    max: String(RETRO_SNAP_LIMITS.maximum),
    step: '12',
    value: '120',
    dataset: { materialRetroY: 'true' },
    attributes: { 'aria-label': 'Snap height' },
  });
  const retroAffineSwitch = createSwitchLine(documentReference, createElement, 'Affine UV');
  const retroFields = createElement(
    documentReference,
    'div',
    { hidden: true },
    createPropertyLine(documentReference, createElement, 'Snap width', retroXInput),
    createPropertyLine(documentReference, createElement, 'Snap height', retroYInput),
    retroAffineSwitch.line,
  );

  const surfaceCoverSwitch = createSwitchLine(documentReference, createElement, 'Surface cover');
  const surfaceCoverOutputSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: SURFACE_COVER_OUTPUTS[0], dataset: { materialCoverOutput: 'true' }, attributes: { 'aria-label': 'Cover output' } },
    ...SURFACE_COVER_OUTPUTS.map(mode => createElement(documentReference, 'option', { value: mode, textContent: mode })),
  );
  const surfaceCoverEdgeInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: '0',
    max: '1',
    step: '0.05',
    value: String(SURFACE_COVER_DEFAULTS.edge),
    dataset: { materialCoverEdge: 'true' },
    attributes: { 'aria-label': 'Cover edge' },
  });
  const surfaceCoverColorInput = createElement(documentReference, 'input', {
    type: 'color',
    className: 'crucible-studio-color',
    value: linearRgbToHex(SURFACE_COVER_DEFAULTS.color),
    dataset: { materialCoverColor: 'true' },
    attributes: { 'aria-label': 'Cover colour' },
  });
  const surfaceCoverFields = createElement(
    documentReference,
    'div',
    { hidden: true },
    createPropertyLine(documentReference, createElement, 'Output', surfaceCoverOutputSelect),
    createPropertyLine(documentReference, createElement, 'Edge', surfaceCoverEdgeInput),
    createPropertyLine(documentReference, createElement, 'Cover colour', surfaceCoverColorInput),
  );

  // Water
  const waterSwitch = createSwitchLine(documentReference, createElement, 'Water shader');
  const waterPresetSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: WATER_DEFAULT_PRESET, dataset: { materialWaterPreset: 'true' }, attributes: { 'aria-label': 'Water preset' } },
    ...Object.keys(WATER_PRESETS).map(name => createElement(documentReference, 'option', { value: name, textContent: name })),
  );
  const turbidityInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: '0',
    max: String(WATER_MAXIMUM_ABSORPTION),
    step: '0.1',
    value: '0',
    dataset: { materialWaterTurbidity: 'true' },
    attributes: { 'aria-label': 'Turbidity' },
  });
  const causticsSwitch = createSwitchLine(documentReference, createElement, 'Caustics');
  const causticsIntensityInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: String(WATER_CAUSTICS_RANGES.intensity.minimum),
    max: String(WATER_CAUSTICS_RANGES.intensity.maximum),
    step: '0.1',
    value: String(WATER_CAUSTICS_RANGES.intensity.default),
    dataset: { materialCausticsIntensity: 'true' },
    attributes: { 'aria-label': 'Caustics intensity' },
  });
  const waterGlintSwitch = createSwitchLine(documentReference, createElement, 'Water glint');
  const waterFields = createElement(
    documentReference,
    'div',
    { hidden: true },
    createPropertyLine(documentReference, createElement, 'Preset', waterPresetSelect),
    createPropertyLine(documentReference, createElement, 'Turbidity', turbidityInput),
    causticsSwitch.line,
    createPropertyLine(documentReference, createElement, 'Caustics intensity', causticsIntensityInput),
    waterGlintSwitch.line,
  );

  section.body.append(
    createPropertyLine(documentReference, createElement, 'Toon bands', toonStepsInput),
    createPropertyLine(documentReference, createElement, 'Toon edge', toonEdgeSelect),
    toonRimSwitch.line,
    toonBaseSwitch.line,
    retroSwitch.line,
    retroFields,
    surfaceCoverSwitch.line,
    surfaceCoverFields,
    waterSwitch.line,
    waterFields,
  );
  root.append(section.group);
  container?.append(root);

  function setBoxVisible(element, visible) {
    element.hidden = !visible;
    if (visible) element.removeAttribute('hidden');
    else element.setAttribute('hidden', '');
  }

  async function replaceActiveMaterials(updater, notice) {
    const ids = activeMaterialIds();
    if (!Array.isArray(ids) || ids.length === 0) return;
    try {
      const recipe = controller.scene.exportRecipe();
      const operations = buildMaterialReplaceOperations(recipe, ids, updater);
      const updatedMaterials = operations.filter(op => op.type === 'add-material').map(op => op.material);
      await loadAgentSceneModules?.({ materials: updatedMaterials });
      controller.applyImportOperations(operations, { detail: { kind: 'material', materialId: ids[0] } });
      if (notice) announce(notice, undefined, 'success', { quiet: true });
      sync();
    } catch (error) {
      announceError(error?.message || 'Could not update material settings.');
      sync();
    }
  }

  toonStepsInput.addEventListener('change', () => {
    const steps = Math.max(0, Math.min(MAX_TOON_STEPS, Math.round(Number(toonStepsInput.value) || 0)));
    void replaceActiveMaterials(material => {
      if (steps <= 0) {
        delete material.toon;
        delete material.toonEdge;
        delete material.toonRim;
        delete material.toonBase;
      } else {
        material.toon = steps;
      }
      return material;
    });
  });

  toonEdgeSelect.addEventListener('change', () => {
    const edge = Number(toonEdgeSelect.value);
    void replaceActiveMaterials(material => {
      if (!(material.toon > 0)) material.toon = 3;
      material.toonEdge = edge;
      return material;
    });
  });

  const switchChecked = button => button.getAttribute('aria-checked') === 'true';
  const setSwitchChecked = (button, checked) => button.setAttribute('aria-checked', String(Boolean(checked)));

  toonRimSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(toonRimSwitch.button);
    void replaceActiveMaterials(material => {
      if (enabled) {
        if (!(material.toon > 0)) material.toon = 3;
        material.toonRim = { ...TOON_RIM_DEFAULTS };
      } else {
        delete material.toonRim;
      }
      return material;
    });
  });

  toonBaseSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(toonBaseSwitch.button);
    void replaceActiveMaterials(material => {
      if (enabled) {
        if (!(material.toon > 0)) material.toon = 3;
        material.toonBase = { ...TOON_BASE_DEFAULTS };
      } else {
        delete material.toonBase;
      }
      return material;
    });
  });

  function readRetroValue() {
    const clampSnap = raw => Math.max(RETRO_SNAP_LIMITS.minimum, Math.min(RETRO_SNAP_LIMITS.maximum, Math.round(Number(raw) || 160)));
    return {
      vertexSnap: [clampSnap(retroXInput.value), clampSnap(retroYInput.value)],
      affineUV: switchChecked(retroAffineSwitch.button),
    };
  }

  retroSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(retroSwitch.button);
    void replaceActiveMaterials(material => {
      if (enabled) material.retro = readRetroValue();
      else delete material.retro;
      return material;
    });
  });
  retroXInput.addEventListener('change', () => {
    if (switchChecked(retroSwitch.button)) void replaceActiveMaterials(material => ({ ...material, retro: readRetroValue() }));
  });
  retroYInput.addEventListener('change', () => {
    if (switchChecked(retroSwitch.button)) void replaceActiveMaterials(material => ({ ...material, retro: readRetroValue() }));
  });
  retroAffineSwitch.button.addEventListener('click', () => {
    if (switchChecked(retroSwitch.button)) {
      const clampSnap = raw => Math.max(RETRO_SNAP_LIMITS.minimum, Math.min(RETRO_SNAP_LIMITS.maximum, Math.round(Number(raw) || 160)));
      const nextAffine = !switchChecked(retroAffineSwitch.button);
      void replaceActiveMaterials(material => ({ ...material, retro: { vertexSnap: [clampSnap(retroXInput.value), clampSnap(retroYInput.value)], affineUV: nextAffine } }));
    }
  });

  function readSurfaceCoverValue() {
    const output = surfaceCoverOutputSelect.value;
    const edge = Math.max(0, Math.min(1, Number(surfaceCoverEdgeInput.value) || SURFACE_COVER_DEFAULTS.edge));
    return {
      output,
      edge,
      softness: SURFACE_COVER_DEFAULTS.softness,
      color: hexToLinearRgb(surfaceCoverColorInput.value),
      roughness: SURFACE_COVER_DEFAULTS.roughness,
      ...(output === 'height' ? { range: [0, 2] } : {}),
    };
  }

  surfaceCoverSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(surfaceCoverSwitch.button);
    void replaceActiveMaterials(material => {
      if (enabled) {
        material.tag = 'surface';
        delete material.waterPreset;
        delete material.turbidity;
        delete material.caustics;
        delete material.waterGlint;
        material.surfaceCover = readSurfaceCoverValue();
      } else {
        delete material.surfaceCover;
      }
      return material;
    });
  });
  surfaceCoverOutputSelect.addEventListener('change', () => {
    if (switchChecked(surfaceCoverSwitch.button)) void replaceActiveMaterials(material => ({ ...material, surfaceCover: readSurfaceCoverValue() }));
  });
  surfaceCoverEdgeInput.addEventListener('change', () => {
    if (switchChecked(surfaceCoverSwitch.button)) void replaceActiveMaterials(material => ({ ...material, surfaceCover: readSurfaceCoverValue() }));
  });
  surfaceCoverColorInput.addEventListener('input', () => {
    if (switchChecked(surfaceCoverSwitch.button)) void replaceActiveMaterials(material => ({ ...material, surfaceCover: readSurfaceCoverValue() }));
  });

  waterSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(waterSwitch.button);
    void replaceActiveMaterials(material => {
      if (enabled) {
        material.tag = 'water';
        delete material.surfaceCover;
        if (!material.waterPreset) material.waterPreset = WATER_DEFAULT_PRESET;
      } else {
        material.tag = 'surface';
        delete material.waterPreset;
        delete material.turbidity;
        delete material.caustics;
        delete material.waterGlint;
      }
      return material;
    });
  });
  waterPresetSelect.addEventListener('change', () => {
    void replaceActiveMaterials(material => ({ ...material, tag: 'water', waterPreset: waterPresetSelect.value }));
  });
  turbidityInput.addEventListener('change', () => {
    const turbidity = Math.max(0, Math.min(WATER_MAXIMUM_ABSORPTION, Number(turbidityInput.value) || 0));
    void replaceActiveMaterials(material => ({ ...material, tag: 'water', turbidity }));
  });
  causticsSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(causticsSwitch.button);
    void replaceActiveMaterials(material => {
      material.tag = 'water';
      if (enabled) {
        material.caustics = {
          scale: WATER_CAUSTICS_RANGES.scale.default,
          speed: WATER_CAUSTICS_RANGES.speed.default,
          intensity: Number(causticsIntensityInput.value) || WATER_CAUSTICS_RANGES.intensity.default,
          depthFade: WATER_CAUSTICS_RANGES.depthFade.default,
        };
      } else {
        delete material.caustics;
      }
      return material;
    });
  });
  causticsIntensityInput.addEventListener('change', () => {
    if (!switchChecked(causticsSwitch.button)) return;
    const intensity = Math.max(WATER_CAUSTICS_RANGES.intensity.minimum, Math.min(WATER_CAUSTICS_RANGES.intensity.maximum, Number(causticsIntensityInput.value) || WATER_CAUSTICS_RANGES.intensity.default));
    void replaceActiveMaterials(material => ({
      ...material,
      tag: 'water',
      caustics: { ...(material.caustics ?? {}), intensity },
    }));
  });
  waterGlintSwitch.button.addEventListener('click', () => {
    const enabled = !switchChecked(waterGlintSwitch.button);
    void replaceActiveMaterials(material => {
      material.tag = 'water';
      if (enabled) {
        material.waterGlint = {
          sparkle: { shape: 'star', density: 0.5, size: 1, threshold: 0.985, twinkle: 1, intensity: 1.5 },
        };
      } else {
        delete material.waterGlint;
      }
      return material;
    });
  });

  function sync() {
    const ids = activeMaterialIds();
    const recipe = controller.scene.exportRecipe();
    const material = ids.length > 0 ? recipe.materials.find(item => item.id === ids[0]) : null;
    if (!material) {
      root.hidden = true;
      root.setAttribute('hidden', '');
      return;
    }
    root.hidden = false;
    root.removeAttribute('hidden');

    toonStepsInput.value = String(material.toon ?? 0);
    toonEdgeSelect.value = String(material.toonEdge ?? 0);
    toonEdgeSelect.disabled = !(material.toon > 0);
    setSwitchChecked(toonRimSwitch.button, material.toonRim !== undefined);
    setSwitchChecked(toonBaseSwitch.button, material.toonBase !== undefined);

    const retroOn = material.retro !== undefined;
    setSwitchChecked(retroSwitch.button, retroOn);
    setBoxVisible(retroFields, retroOn);
    if (retroOn) {
      retroXInput.value = String(material.retro.vertexSnap?.[0] ?? 160);
      retroYInput.value = String(material.retro.vertexSnap?.[1] ?? 120);
      setSwitchChecked(retroAffineSwitch.button, material.retro.affineUV === true);
    }

    const coverOn = material.surfaceCover !== undefined;
    setSwitchChecked(surfaceCoverSwitch.button, coverOn);
    setBoxVisible(surfaceCoverFields, coverOn);
    if (coverOn) {
      surfaceCoverOutputSelect.value = material.surfaceCover.output ?? SURFACE_COVER_DEFAULTS.output;
      surfaceCoverEdgeInput.value = String(material.surfaceCover.edge ?? SURFACE_COVER_DEFAULTS.edge);
      surfaceCoverColorInput.value = linearRgbToHex(material.surfaceCover.color ?? SURFACE_COVER_DEFAULTS.color);
    }

    const waterOn = material.tag === 'water';
    setSwitchChecked(waterSwitch.button, waterOn);
    setBoxVisible(waterFields, waterOn);
    if (waterOn) {
      waterPresetSelect.value = material.waterPreset ?? WATER_DEFAULT_PRESET;
      turbidityInput.value = String(material.turbidity ?? 0);
      setSwitchChecked(causticsSwitch.button, material.caustics !== undefined);
      causticsIntensityInput.disabled = material.caustics === undefined;
      if (material.caustics?.intensity !== undefined) {
        causticsIntensityInput.value = String(material.caustics.intensity);
      }
      setSwitchChecked(waterGlintSwitch.button, material.waterGlint !== undefined);
    }
  }

  return Object.freeze({ element: root, sync, section });
}
