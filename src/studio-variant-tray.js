// The variant tray: the variants an agent forked with `scene_apply` `branch`, as small labelled pictures in the viewport. A person looks at
// one (a picture over the viewport, scene and undo untouched), keeps one (one undo step, the same scene `scene_restore` `branch` keeps) or
// discards one (hides it on this page only; the agent still holds it). With no variants the tray is not in the page at all.
// A host that watches the agent hands the variants over with a `crucible-studio-variants` event on the Studio root:
// `new CustomEvent('crucible-studio-variants', { detail: { variants: [{ name, recipe, stale }] } })`.
import { BRANCH_LIMITS } from './agent-branches.js';
import { readViewportLook, renderVariantPicture } from './studio-variant-tray-render.js';
import { registerStudioInstanceHook, registerStudioStyle } from './studio-registry.js';

export const VARIANTS_EVENT = 'crucible-studio-variants';
export const VARIANT_THUMBNAIL_SIZE = Object.freeze({ width: 192, height: 120 });
export const VARIANT_PREVIEW_SIZE = Object.freeze({ width: 960, height: 600 });
const TRAY_CLASS = 'crucible-studio-variant-tray';
const PICTURE_DELAY_MILLISECONDS = 16;

registerStudioStyle(`
.${TRAY_CLASS} {
  position: absolute;
  inset-inline: 0;
  margin-inline: auto;
  inline-size: fit-content;
  inset-block-end: calc(var(--studio-edge) * 2 + 37px);
  z-index: 5;
  display: flex;
  gap: var(--studio-space-12);
  max-inline-size: calc(100% - (var(--studio-edge) * 2 + var(--studio-rail)) * 2);
  padding: calc(var(--studio-space-8) - 1px);
  overflow-x: auto;
  font-family: var(--studio-font);
  font-size: 12px;
  color: var(--studio-text);
}
.${TRAY_CLASS}-card { display: grid; gap: var(--studio-space-4); inline-size: 96px; flex: none; }
.crucible-studio button.${TRAY_CLASS}-thumb {
  display: grid; justify-items: stretch; gap: var(--studio-space-4); padding: 0; min-block-size: 0; text-align: start; background: transparent;
}
.${TRAY_CLASS}-picture {
  display: block; aspect-ratio: var(--variant-aspect, 8 / 5); overflow: hidden; border-radius: 8px;
  border: 1px dashed var(--studio-border); background: color-mix(in srgb, var(--studio-text) 4%, transparent);
}
.${TRAY_CLASS}-picture img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.${TRAY_CLASS}-picture:has(img:not([hidden])) { border-style: solid; border-color: transparent; }
.${TRAY_CLASS}-thumb[aria-pressed="true"] .${TRAY_CLASS}-picture { outline: 2px solid var(--studio-text); outline-offset: 1px; }
.${TRAY_CLASS}-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--studio-muted); }
.${TRAY_CLASS}-thumb[aria-pressed="true"] .${TRAY_CLASS}-name { color: var(--studio-text); font-weight: 600; }
.${TRAY_CLASS}-actions { display: flex; gap: var(--studio-space-4); }
.crucible-studio .${TRAY_CLASS}-actions button { flex: 1 1 0; min-inline-size: 0; min-block-size: 28px; padding-inline: var(--studio-space-4); }
.${TRAY_CLASS}-preview {
  position: absolute; inset: 0; z-index: 4; display: block; inline-size: 100%; block-size: 100%;
  object-fit: fill; pointer-events: none;
}
.${TRAY_CLASS}-preview[hidden] { display: none; }
`);

function usableVariants(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(entry => typeof entry?.name === 'string' && entry.recipe && typeof entry.recipe === 'object')
    .slice(0, BRANCH_LIMITS.maximumBranches)
    .map(entry => ({ name: entry.name, recipe: entry.recipe, stale: entry.stale === true, key: JSON.stringify(entry.recipe) }));
}

function button(documentReference, label, onClick, attributes = {}) {
  const element = documentReference.createElement('button');
  element.type = 'button';
  element.textContent = label;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.addEventListener('click', onClick);
  return element;
}

/**
 * Builds the tray for one Studio. `controller` is the Studio controller (`loadRecipe`, `exportRecipe`, `viewCamera`), `mountInto`
 * the viewport element, and `renderPicture(recipe, size, camera)` resolves a picture URL (Studio's own renderer by default).
 */
export function createVariantTray({ documentReference, controller, mountInto, announce = () => {}, announceError = () => {}, renderPicture = renderVariantPicture, readLook = () => readViewportLook(mountInto.closest?.('.crucible-studio')), schedule = (callback, delay) => setTimeout(callback, delay) }) {
  const element = documentReference.createElement('div');
  element.className = `${TRAY_CLASS} crucible-studio-island`;
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Variants');
  const preview = documentReference.createElement('img');
  preview.className = `${TRAY_CLASS}-preview`;
  preview.alt = '';
  preview.hidden = true;
  let variants = [];
  const hidden = new Set();
  const pictures = new Map();
  let previewing = null;
  let drawing = false;
  let generation = 0;
  let lookKey = '';

  const visible = () => variants.filter(variant => !hidden.has(variant.name));

  // Pictures are drawn the way the viewport draws now, at the viewport's shape, so the tray reads like the scene it sits on.
  function currentLook() {
    const bounds = mountInto.getBoundingClientRect?.();
    const aspect = bounds?.width > 0 && bounds?.height > 0 ? bounds.width / bounds.height : 8 / 5;
    const look = { ...readLook(), viewState: controller.viewState, frameFit: controller.viewFrameFit };
    return { look, aspect, key: `${look.shadingMode}|${look.gridVisible}|${aspect.toFixed(3)}` };
  }

  function sizeFor(maximumWidth, aspect) {
    return { width: maximumWidth, height: Math.max(1, Math.round(maximumWidth / aspect)) };
  }

  const pictureKey = variant => `${lookKey}\n${variant.key}`;

  function stopPreview() {
    previewing = null;
    preview.hidden = true;
    preview.removeAttribute('src');
  }

  async function showPreview(variant) {
    previewing = variant.name;
    render();
    try {
      const { look, aspect } = currentLook();
      const url = await renderPicture(variant.recipe, sizeFor(VARIANT_PREVIEW_SIZE.width, aspect), controller.viewCamera, look);
      if (previewing !== variant.name) return;
      preview.src = url;
      preview.alt = `Preview of variant ${variant.name}`;
      preview.hidden = false;
      announce(`Looking at variant ${variant.name}. Press Escape to go back to the scene.`, undefined, 'info', { quiet: true });
    } catch (error) {
      stopPreview();
      render();
      announceError(`Could not draw variant ${variant.name}. ${error.message}`);
    }
  }

  function toggleLook(variant) {
    if (previewing === variant.name) {
      stopPreview();
      render();
      return;
    }
    showPreview(variant);
  }

  function keep(variant) {
    controller.loadRecipe(variant.recipe, { recordUndo: true, label: `Keep variant ${variant.name}` });
    // The agent drops every branch when one is kept, so the tray does too.
    for (const other of variants) hidden.add(other.name);
    stopPreview();
    render();
    announce(`Kept variant ${variant.name}. Undo brings the scene back.`);
  }

  function discard(variant) {
    hidden.add(variant.name);
    if (previewing === variant.name) stopPreview();
    render();
    announce(`Hid variant ${variant.name} here. The agent still has it.`, undefined, 'info', { quiet: true });
  }

  function makeCard(variant) {
    const card = documentReference.createElement('div');
    card.className = `${TRAY_CLASS}-card`;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', `Variant ${variant.name}`);
    const image = documentReference.createElement('img');
    image.alt = '';
    const pictureUrl = pictures.get(pictureKey(variant));
    image.hidden = !pictureUrl;
    if (pictureUrl) image.src = pictureUrl;
    const picture = documentReference.createElement('span');
    picture.className = `${TRAY_CLASS}-picture`;
    picture.append(image);
    const name = documentReference.createElement('span');
    name.className = `${TRAY_CLASS}-name`;
    name.textContent = variant.name;
    const thumb = button(documentReference, '', () => toggleLook(variant), { 'aria-pressed': String(previewing === variant.name), 'aria-label': `Look at variant ${variant.name}`, title: `Look at ${variant.name}` });
    thumb.className = `${TRAY_CLASS}-thumb`;
    thumb.append(picture, name);
    const keepButton = button(documentReference, 'Keep', () => keep(variant), { title: variant.stale ? 'The scene changed since this variant was made' : `Keep ${variant.name} (one undo step)` });
    keepButton.disabled = variant.stale;
    const actions = documentReference.createElement('div');
    actions.className = `${TRAY_CLASS}-actions`;
    actions.append(keepButton, button(documentReference, 'Discard', () => discard(variant), { title: `Hide ${variant.name} here` }));
    card.append(thumb, actions);
    return card;
  }

  function render() {
    const shown = visible();
    if (shown.length === 0) {
      element.remove();
      stopPreview();
      return;
    }
    const { key, aspect } = currentLook();
    lookKey = key;
    element.style.setProperty('--variant-aspect', String(aspect));
    element.replaceChildren(...shown.map(makeCard));
    if (!element.isConnected) mountInto.append(element);
    if (!preview.isConnected) mountInto.append(preview);
    queueDrawing();
  }

  function queueDrawing() {
    if (drawing) return;
    const next = visible().find(variant => !pictures.has(pictureKey(variant)));
    if (!next) return;
    drawing = true;
    const startedIn = generation;
    schedule(async () => {
      try {
        const { look, aspect } = currentLook();
        const url = await renderPicture(next.recipe, sizeFor(VARIANT_THUMBNAIL_SIZE.width, aspect), controller.viewCamera, look);
        if (startedIn === generation) pictures.set(pictureKey(next), url);
      } catch {
        // A variant the renderer cannot draw keeps its empty slot; looking at it reports the reason.
        pictures.set(pictureKey(next), '');
      }
      drawing = false;
      if (startedIn === generation) render();
    }, PICTURE_DELAY_MILLISECONDS);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape' && previewing) {
      event.stopPropagation();
      stopPreview();
      render();
    }
  }
  element.addEventListener('keydown', onKeyDown);

  return {
    element,
    preview,
    /** Replaces the list. A variant the person discarded stays hidden while its name and recipe are unchanged. */
    setVariants(list) {
      const next = usableVariants(list);
      for (const name of [...hidden]) {
        const before = variants.find(variant => variant.name === name);
        const after = next.find(variant => variant.name === name);
        if (!after || before?.key !== after.key) hidden.delete(name);
      }
      variants = next;
      const keys = new Set(next.map(variant => variant.key));
      for (const key of [...pictures.keys()]) if (!keys.has(key.slice(key.indexOf('\n') + 1))) pictures.delete(key);
      if (previewing && !visible().some(variant => variant.name === previewing)) stopPreview();
      render();
    },
    /** Draws again when the viewport's shading, grid or shape changed since the pictures were drawn. */
    refreshLook() {
      if (!element.isConnected) return;
      const { key } = currentLook();
      if (key === lookKey) return;
      for (const picture of [...pictures.keys()]) if (!picture.startsWith(`${key}\n`)) pictures.delete(picture);
      const reopen = variants.find(variant => variant.name === previewing);
      render();
      if (reopen) showPreview(reopen);
    },
    visibleNames: () => visible().map(variant => variant.name),
    previewingName: () => previewing,
    dispose() {
      generation += 1;
      element.remove();
      preview.remove();
    },
  };
}

registerStudioInstanceHook(context => {
  const viewport = context.root.querySelector?.('.crucible-studio-viewport');
  if (!viewport) return {};
  const tray = createVariantTray({ documentReference: context.root.ownerDocument, controller: context.controller, mountInto: viewport, announce: context.announce, announceError: context.announceError });
  const onVariants = event => tray.setVariants(event.detail?.variants);
  context.root.addEventListener(VARIANTS_EVENT, onVariants);
  const onViewportLookMayHaveChanged = () => queueMicrotask(() => tray.refreshLook());
  context.root.addEventListener('click', onViewportLookMayHaveChanged);
  return {
    onChange: detail => {
      if (detail.kind === 'load' && !tray.visibleNames().length) tray.setVariants([]);
    },
    dispose: () => {
      context.root.removeEventListener(VARIANTS_EVENT, onVariants);
      context.root.removeEventListener('click', onViewportLookMayHaveChanged);
      tray.dispose();
    },
  };
});
