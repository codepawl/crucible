// "Add texture set" in the material panel: a person picks or drops the image files of a downloaded texture set, and Studio
// puts each one on its material slot in one undo step. Files that say nothing about their map are listed, never guessed.
import { classifyTextureSet } from './texture-set-classify.js';

const FIELD_BY_KIND = Object.freeze({
  baseColor: 'colorMap',
  normal: 'normalMap',
  roughness: 'roughnessMap',
  metallic: 'metallicMap',
  ambientOcclusion: 'occlusionMap',
  height: 'heightMap',
});
const KIND_LABELS = Object.freeze({
  baseColor: 'base colour',
  normal: 'normal',
  roughness: 'roughness',
  metallic: 'metallic',
  ambientOcclusion: 'occlusion',
  height: 'height',
});
const SHOWN_SKIPPED_FILES = 3;
const STEP_LABEL = 'Add texture set';

function fileNameOf(file) {
  return String(file?.name || 'file').replace(/^.*[\\/]/, '');
}

function skippedSentence(skipped) {
  if (skipped.length === 0) return '';
  const shown = skipped.slice(0, SHOWN_SKIPPED_FILES).map(entry => `${entry.fileName} (${entry.reason})`);
  const hidden = skipped.length - shown.length;
  return ` Skipped ${shown.join('; ')}${hidden > 0 ? ` and ${hidden} more` : ''}.`;
}

/** The line a person reads after the set was handled: the maps that were set and the files that were skipped, with why. */
export function describeTextureSetResult({ assignedKinds, skipped }) {
  const skippedText = skippedSentence(skipped);
  if (assignedKinds.length === 0) {
    return `No map was set.${skippedText || ' Pick image files whose names end in a map word such as basecolor, normal, roughness, metallic, ao or height.'}`;
  }
  const names = assignedKinds.map(kind => KIND_LABELS[kind]).join(', ');
  return `Texture set: ${assignedKinds.length} ${assignedKinds.length === 1 ? 'map' : 'maps'} set (${names}).${skippedText}`;
}

/**
 * Puts every recognised map of `files` on the material of the selected object through the same path as a single Import, and
 * applies them as one undo step. Resolves with `{ assigned, skipped, message }`; a file that cannot be used is skipped with its reason.
 */
export async function addTextureSet(files, { catalog, controller, prepareRecipe }) {
  const picked = Array.from(files ?? []).filter(Boolean);
  const byName = new Map();
  for (const file of picked) byName.set(fileNameOf(file), file);
  const plan = classifyTextureSet([...byName.keys()]);
  const skipped = [...plan.unknown, ...plan.conflicts].map(({ fileName, reason }) => ({ fileName, reason }));
  const assigned = [];
  const plans = [];
  const { importFile } = await import('./studio-import.js');
  for (const [kind, fileName] of Object.entries(plan.assigned)) {
    try {
      await importFile(byName.get(fileName), { catalog, controller, prepareRecipe, mapSlot: FIELD_BY_KIND[kind], collectPlan: collected => plans.push(collected) });
      assigned.push(kind);
    } catch (error) {
      skipped.push({ fileName, reason: error.message });
    }
  }
  if (plans.length > 0) {
    const operations = plans.flatMap(collected => collected.operations);
    controller.changeAsStep(STEP_LABEL, () => controller.applyImportOperations(operations, plans[0].options));
  }
  return { assigned, skipped, message: describeTextureSetResult({ assignedKinds: assigned, skipped }) };
}

/**
 * The button, hidden file picker and drop target of the action. `onFiles` receives the picked or dropped files; the row is
 * unavailable while `setDisabled(true)` holds (no material selected, or no place to keep files).
 */
export function createTextureSetControl({ documentReference, createElement, onFiles }) {
  const input = createElement(documentReference, 'input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true, hidden: true });
  const button = createElement(documentReference, 'button', { type: 'button', textContent: 'Add texture set…', dataset: { textureSetAdd: 'true' }, attributes: { title: 'Pick or drop the image files of a texture set; each goes on its map slot by file name' } });
  const container = createElement(documentReference, 'div', { className: 'crucible-studio-pbr-actions', dataset: { textureSetRow: 'true' } }, button, input);
  button.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) await onFiles(files);
  });
  container.addEventListener('dragover', event => {
    if (button.disabled) return;
    event.preventDefault();
  });
  container.addEventListener('drop', async event => {
    event.preventDefault();
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!button.disabled && files.length > 0) await onFiles(files);
  });
  return {
    container,
    input,
    setDisabled(disabled) {
      button.disabled = disabled;
    },
  };
}
