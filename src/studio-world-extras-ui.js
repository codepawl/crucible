// Collapsible World Skybox (6 catalog faces) and Local Volumes UI mounted in Look > World.
// Face keys stay local so entry:studio keeps lazy skybox decoding/baking out of the initial bundle.
import { CATALOG_FILE_ID } from './look-catalog.js';
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import { createPropertyLine } from './studio-property-panel.js';
import { registerStudioStyle } from './studio-registry.js';

const SKYBOX_FACES = Object.freeze(['front', 'back', 'left', 'right', 'up', 'down']);
const MAXIMUM_LOCAL_VOLUMES = 8;

registerStudioStyle(`
.crucible-studio-world-extras {
  display: grid;
  gap: var(--studio-space-8);
  padding-block-start: var(--studio-space-8);
}
.crucible-studio-world-extras [hidden] {
  display: none;
}
.crucible-studio-world-card {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.crucible-studio-world-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  font-size: 11.5px;
  font-weight: 600;
}
`);

export function createCollapsibleSection({ documentReference, createElement, createIcon, id, title, iconName }) {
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
      dataset: { worldSectionToggle: id },
    },
    chevron,
    createIcon(documentReference, iconName),
    titleSpan,
  );
  const group = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-extras-group', dataset: { open: 'false', worldSection: id } },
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
  return { group, body, setOpen, titleSpan };
}

/**
 * Mounts collapsible Skybox and Local volumes sections inside the World panel.
 */
export function mountWorldExtrasPanel({
  documentReference,
  createElement,
  createIcon,
  container,
  controller,
  loadAgentSceneModules,
  catalogNames,
  selectedLightKey,
  announce,
  announceError,
}) {
  const root = createElement(documentReference, 'div', { className: 'crucible-studio-world-extras', dataset: { worldExtrasPanel: 'true' } });
  const skyboxSection = createCollapsibleSection({
    documentReference,
    createElement,
    createIcon,
    id: 'world-skybox',
    title: 'Skybox',
    iconName: 'looks',
  });
  const volumesSection = createCollapsibleSection({
    documentReference,
    createElement,
    createIcon,
    id: 'world-volumes',
    title: 'Local volumes',
    iconName: 'box',
  });

  const faceInputs = {};
  const datalistId = `crucible-skybox-catalog-${Math.random().toString(36).slice(2, 8)}`;
  const catalogList = createElement(documentReference, 'datalist', { id: datalistId });
  skyboxSection.body.append(catalogList);
  for (const face of SKYBOX_FACES) {
    const input = createElement(documentReference, 'input', {
      type: 'text',
      className: 'crucible-studio-input',
      placeholder: '64-hex catalog image ID',
      attributes: { list: datalistId, 'aria-label': `Skybox ${face}` },
      dataset: { skyboxFace: face },
    });
    faceInputs[face] = input;
    skyboxSection.body.append(createPropertyLine(documentReference, createElement, face, input));
  }
  const applySkyboxButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: 'Apply skybox',
    dataset: { skyboxApply: 'true' },
  });
  const clearSkyboxButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: 'Clear',
    dataset: { skyboxClear: 'true' },
  });
  skyboxSection.body.append(
    createElement(documentReference, 'div', { className: 'crucible-studio-pbr-actions' }, applySkyboxButton, clearSkyboxButton),
  );

  const volumeList = createElement(documentReference, 'div', { className: 'crucible-studio-collections-list' });
  const addBoxVolumeButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: '+ Box volume',
    dataset: { volumeAdd: 'box' },
  });
  const addSphereVolumeButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: '+ Sphere volume',
    dataset: { volumeAdd: 'sphere' },
  });
  volumesSection.body.append(
    volumeList,
    createElement(documentReference, 'div', { className: 'crucible-studio-pbr-actions' }, addBoxVolumeButton, addSphereVolumeButton),
  );

  root.append(skyboxSection.group, volumesSection.group);
  container?.append(root);

  async function applyEnvironmentPatch(environmentPatch, notice) {
    try {
      await loadAgentSceneModules?.({ environment: environmentPatch });
      controller.updateLook({ environment: environmentPatch });
      if (notice) announce(notice, undefined, 'success', { quiet: true });
      sync();
    } catch (error) {
      announceError(error?.message || 'Could not update world setting.');
    }
  }

  applySkyboxButton.addEventListener('click', () => {
    const skybox = {};
    for (const face of SKYBOX_FACES) {
      const value = String(faceInputs[face].value || '').trim().toLowerCase();
      if (!CATALOG_FILE_ID.test(value)) {
        announceError(`Skybox ${face} must be a 64-character hex catalog image ID.`);
        return;
      }
      skybox[face] = value;
    }
    void applyEnvironmentPatch({ skybox, hdri: null, sky: null, reflectionHdri: null }, 'Applied skybox');
  });

  clearSkyboxButton.addEventListener('click', () => {
    void applyEnvironmentPatch({ skybox: null }, 'Cleared skybox');
  });

  function addVolume(shape) {
    const recipe = controller.scene.exportRecipe();
    const current = Array.isArray(recipe.environment?.localVolumes) ? structuredClone(recipe.environment.localVolumes) : [];
    if (current.length >= MAXIMUM_LOCAL_VOLUMES) {
      announceError(`Scenes support at most ${MAXIMUM_LOCAL_VOLUMES} local volumes.`);
      return;
    }
    const nextVolume = shape === 'sphere'
      ? { shape: 'sphere', center: [0, 1, 0], radius: 2, density: 0.25, falloff: 0.5, scatter: 0.5, absorption: [0.85, 0.9, 0.96] }
      : { shape: 'box', center: [0, 1.25, 0], size: [4, 2.5, 4], density: 0.25, falloff: 0.5, scatter: 0.5, absorption: [0.85, 0.9, 0.96] };
    void applyEnvironmentPatch({ localVolumes: [...current, nextVolume] }, `Added ${shape} volume`);
  }

  addBoxVolumeButton.addEventListener('click', () => addVolume('box'));
  addSphereVolumeButton.addEventListener('click', () => addVolume('sphere'));

  function updateVolumeAt(index, patch) {
    const recipe = controller.scene.exportRecipe();
    const current = Array.isArray(recipe.environment?.localVolumes) ? structuredClone(recipe.environment.localVolumes) : [];
    if (!current[index]) return;
    current[index] = { ...current[index], ...patch };
    void applyEnvironmentPatch({ localVolumes: current });
  }

  function removeVolumeAt(index) {
    const recipe = controller.scene.exportRecipe();
    const current = Array.isArray(recipe.environment?.localVolumes) ? recipe.environment.localVolumes : [];
    const next = current.filter((_, itemIndex) => itemIndex !== index);
    void applyEnvironmentPatch({ localVolumes: next.length > 0 ? next : null }, 'Removed volume');
  }

  function sync() {
    const lightSelected = Boolean(selectedLightKey?.());
    root.hidden = lightSelected;
    if (lightSelected) {
      root.setAttribute('hidden', '');
      return;
    }
    root.removeAttribute('hidden');

    const namesMap = typeof catalogNames === 'function' ? catalogNames() : (catalogNames ?? {});
    const catalogOptions = Object.entries(namesMap)
      .filter(([id]) => CATALOG_FILE_ID.test(id))
      .map(([id, label]) => createElement(documentReference, 'option', { value: id, textContent: String(label || id.slice(0, 10)) }));
    catalogList.replaceChildren(...catalogOptions);

    const recipe = controller.scene.exportRecipe();
    const environment = recipe.environment ?? {};
    for (const face of SKYBOX_FACES) {
      faceInputs[face].value = environment.skybox?.[face] ?? '';
    }
    clearSkyboxButton.disabled = !environment.skybox;

    const volumes = Array.isArray(environment.localVolumes) ? environment.localVolumes : [];
    volumesSection.titleSpan.textContent = volumes.length > 0 ? `Local volumes (${volumes.length})` : 'Local volumes';
    volumeList.replaceChildren();
    if (volumes.length === 0) {
      volumeList.append(createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'No local volumes yet.' }));
      return;
    }
    volumes.forEach((volume, index) => {
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-inline-button',
        textContent: 'Remove',
        dataset: { volumeRemove: String(index) },
      });
      removeButton.addEventListener('click', () => removeVolumeAt(index));

      const densityInput = createElement(documentReference, 'input', {
        type: 'number',
        className: 'crucible-studio-input',
        min: '0',
        max: '100',
        step: '0.05',
        value: String(volume.density ?? 0.25),
        dataset: { volumeDensity: String(index) },
      });
      densityInput.addEventListener('change', () => updateVolumeAt(index, { density: Math.max(0, Math.min(100, Number(densityInput.value) || 0)) }));

      const falloffInput = createElement(documentReference, 'input', {
        type: 'number',
        className: 'crucible-studio-input',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(volume.falloff ?? 0.5),
        dataset: { volumeFalloff: String(index) },
      });
      falloffInput.addEventListener('change', () => updateVolumeAt(index, { falloff: Math.max(0, Math.min(1, Number(falloffInput.value) || 0)) }));

      const scatterInput = createElement(documentReference, 'input', {
        type: 'number',
        className: 'crucible-studio-input',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(typeof volume.scatter === 'number' ? volume.scatter : 0.5),
        dataset: { volumeScatter: String(index) },
      });
      scatterInput.addEventListener('change', () => updateVolumeAt(index, { scatter: Math.max(0, Math.min(1, Number(scatterInput.value) || 0)) }));

      const absorptionInput = createElement(documentReference, 'input', {
        type: 'color',
        className: 'crucible-studio-color',
        value: linearRgbToHex(volume.absorption ?? [0.85, 0.9, 0.96]),
        dataset: { volumeAbsorption: String(index) },
      });
      absorptionInput.addEventListener('input', () => updateVolumeAt(index, { absorption: hexToLinearRgb(absorptionInput.value) }));

      volumeList.append(
        createElement(
          documentReference,
          'div',
          { className: 'crucible-studio-world-card', dataset: { volumeCard: String(index) } },
          createElement(
            documentReference,
            'div',
            { className: 'crucible-studio-world-card-head' },
            createElement(documentReference, 'span', { textContent: `#${index + 1} ${volume.shape}` }),
            removeButton,
          ),
          createPropertyLine(documentReference, createElement, 'Density', densityInput),
          createPropertyLine(documentReference, createElement, 'Falloff', falloffInput),
          createPropertyLine(documentReference, createElement, 'Scatter', scatterInput),
          createPropertyLine(documentReference, createElement, 'Absorption', absorptionInput),
        ),
      );
    });
  }

  return Object.freeze({ element: root, sync, skyboxSection, volumesSection });
}
