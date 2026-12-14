// The variant tray: the variants an agent forked with `scene_apply` `branch`, as small labelled pictures in the viewport. A person looks at
// one (a picture drawn over the viewport canvas and under its controls, scene and undo untouched), keeps one (one undo step, the same scene
// `scene_restore` `branch` keeps) or discards one (hides it on this page only; the agent still holds it). With no variants the tray is not in the page at all.
// A host that watches the agent hands the variants over with a `crucible-studio-variants` event on the Studio root:
// `new CustomEvent('crucible-studio-variants', { detail: { variants: [{ name, recipe, stale, baseKey }] } })`.
import { BRANCH_LIMITS } from './agent-branches.js';
import { readViewportLook, renderVariantPicture } from './studio-variant-tray-render.js';
import { registerStudioInstanceHook, registerStudioStyle } from './studio-registry.js';

export const VARIANTS_EVENT = 'crucible-studio-variants';
export const VARIANT_THUMBNAIL_SIZE = Object.freeze({ width: 192, height: 120 });
export const VARIANT_PREVIEW_SIZE = Object.freeze({ width: 960, height: 600 });
export const STALE_REASON = 'made from an older version of the scene';
const TRAY_CLASS = 'crucible-studio-variant-tray';
const PICTURE_DELAY_MILLISECONDS = 16;
const STALE_CHECK_DELAY_MILLISECONDS = 120;
const CLEARANCE_PIXELS = 12;
const OBSTACLE_SELECTORS = ['.crucible-studio-readout', '.crucible-studio-editor-drawer'];

registerStudioStyle(`
.${TRAY_CLASS} {
  position: absolute;
  inset-inline-start: var(--variant-left, calc(var(--studio-edge) * 2 + var(--studio-rail)));
  inset-inline-end: var(--variant-right, calc(var(--studio-edge) * 2 + var(--studio-rail)));
  inset-block-end: var(--variant-bottom, calc(var(--studio-edge) * 2 + 37px));
  margin-inline: auto;
  inline-size: var(--variant-width, fit-content);
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--studio-space-4);
  font-family: var(--studio-font);
  font-size: 12px;
  color: var(--studio-text);
}
.${TRAY_CLASS}-note { margin: 0; max-inline-size: 100%; text-align: center; }
.${TRAY_CLASS}-note[hidden] { display: none; }
.${TRAY_CLASS}-list {
  display: flex;
  gap: var(--studio-space-12);
  max-inline-size: 100%;
  min-inline-size: 0;
  padding: calc(var(--studio-space-8) - 1px);
  overflow: auto hidden;
  align-self: stretch;
  scrollbar-width: thin;
  scrollbar-color: var(--studio-scroll-thumb) transparent;
}
.${TRAY_CLASS}-list[data-fade-start="true"] { --variant-fade-start: 28px; }
.${TRAY_CLASS}-list[data-fade-end="true"] { --variant-fade-end: 28px; }
.${TRAY_CLASS}-list[data-fade-start="true"], .${TRAY_CLASS}-list[data-fade-end="true"] {
  mask-image: linear-gradient(to right, transparent 0, #000 var(--variant-fade-start, 0px), #000 calc(100% - var(--variant-fade-end, 0px)), transparent 100%);
}
.${TRAY_CLASS}-card { display: grid; gap: var(--studio-space-4); inline-size: 96px; flex: none; }
.crucible-studio button.${TRAY_CLASS}-thumb {
  display: grid; justify-items: stretch; gap: var(--studio-space-4); padding: 0; border: 0; min-block-size: 0; text-align: start; background: transparent;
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
/* Sits straight after the viewport canvas, so the toolbars, gizmo, readout and tool rail draw over it and stay usable. */
.${TRAY_CLASS}-preview { position: absolute; inset: 0; display: block; inline-size: 100%; block-size: 100%; object-fit: fill; pointer-events: none; }
.${TRAY_CLASS}-preview[hidden] { display: none; }
`);

function usableVariants(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(entry => typeof entry?.name === 'string' && entry.recipe && typeof entry.recipe === 'object')
    .slice(0, BRANCH_LIMITS.maximumBranches)
    .map(entry => ({ name: entry.name, recipe: entry.recipe, stale: entry.stale === true, baseKey: typeof entry.baseKey === 'string' ? entry.baseKey : null, key: JSON.stringify(entry.recipe) }));
}

function button(documentReference, label, onClick, attributes = {}) {
  const element = documentReference.createElement('button');
  element.type = 'button';
  element.textContent = label;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.addEventListener('click', onClick);
  return element;
}

function visibleBox(element) {
  const box = element?.getBoundingClientRect?.();
  return box && box.width > 0 && box.height > 0 ? box : null;
}

/**
 * Builds the tray for one Studio. `controller` is the Studio controller (`loadRecipe`, `exportRecipe`, `viewCamera`), `mountInto`
 * the viewport element, and `renderPicture(recipe, size, camera)` resolves a picture URL (Studio's own renderer by default).
 */
export function createVariantTray({ documentReference, controller, mountInto, announce = () => {}, announceError = () => {}, setViewportLocked = () => {}, renderPicture = renderVariantPicture, readLook = () => readViewportLook(mountInto.closest?.('.crucible-studio')), schedule = (callback, delay) => setTimeout(callback, delay) }) {
  const element = documentReference.createElement('div');
  element.className = `${TRAY_CLASS} crucible-studio-island`;
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Variants');
  const note = documentReference.createElement('p');
  note.className = `${TRAY_CLASS}-note`;
  note.hidden = true;
  const list = documentReference.createElement('div');
  list.className = `${TRAY_CLASS}-list`;
  element.append(note, list);
  const preview = documentReference.createElement('img');
  preview.className = `${TRAY_CLASS}-preview`;
  preview.alt = '';
  preview.hidden = true;
  let variants = [];
  const hidden = new Set();
  const pictures = new Map();
  const controls = new Map();
  let previewing = null;
  let previewKey = null;
  let drawing = false;
  let generation = 0;
  let lookKey = '';
  let sceneKey = null;
  let staleCheckQueued = false;
  let viewportLocked = false;

  const visible = () => variants.filter(variant => !hidden.has(variant.name));

  // The key of the scene this page holds, the same text the agent session compares a variant's base with.
  function readSceneKey() {
    sceneKey = visible().some(variant => variant.baseKey !== null) ? JSON.stringify(controller.exportRecipe()) : null;
  }

  function staleReason(variant) {
    return variant.stale || (variant.baseKey !== null && variant.baseKey !== sceneKey) ? STALE_REASON : null;
  }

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

  function updateNote() {
    const variant = variants.find(candidate => candidate.name === previewing);
    note.hidden = !variant;
    if (!variant) return;
    const reason = staleReason(variant);
    note.textContent = `Showing variant ${variant.name}.${reason ? ` Keep is off: it was ${reason}.` : ''} Press Esc or click it again to go back to the scene.`;
  }

  // Asks the host to lock or unlock the viewport only when that changes, so a Studio that never looked at a variant is never touched.
  function lockViewport(locked) {
    if (viewportLocked === locked) return;
    viewportLocked = locked;
    setViewportLocked(locked);
  }

  function stopPreview() {
    lockViewport(false);
    previewing = null;
    previewKey = null;
    preview.hidden = true;
    preview.removeAttribute('src');
    note.hidden = true;
  }

  async function showPreview(variant) {
    previewing = variant.name;
    previewKey = variant.key;
    preview.hidden = true;
    // Studio treats a locked viewport like the Export workspace: no overlay, no picks, drags, edit keys or orbit, until the look ends.
    lockViewport(true);
    render();
    try {
      const { look, aspect } = currentLook();
      const url = await renderPicture(variant.recipe, sizeFor(VARIANT_PREVIEW_SIZE.width, aspect), controller.viewCamera, look);
      if (previewing !== variant.name || previewKey !== variant.key) return;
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
    readSceneKey();
    const reason = staleReason(variant);
    if (reason) {
      updateStaleness();
      announceError(`Variant ${variant.name} was ${reason}, so it cannot be kept. Ask the agent to make it again.`);
      return;
    }
    try {
      controller.loadRecipe(variant.recipe, { recordUndo: true, label: `Keep variant ${variant.name}` });
    } catch (error) {
      announceError(`Could not keep variant ${variant.name}. ${error.message}`);
      return;
    }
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

  function applyKeepState(variant, keepButton) {
    const reason = staleReason(variant);
    keepButton.disabled = reason !== null;
    keepButton.title = reason ? `Off: this variant was ${reason}` : `Keep ${variant.name} (one undo step)`;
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
    const keepButton = button(documentReference, 'Keep', () => keep(variant));
    applyKeepState(variant, keepButton);
    const discardButton = button(documentReference, 'Discard', () => discard(variant), { title: `Hide ${variant.name} here` });
    const actions = documentReference.createElement('div');
    actions.className = `${TRAY_CLASS}-actions`;
    actions.append(keepButton, discardButton);
    card.append(thumb, actions);
    controls.set(variant.name, { thumb, keep: keepButton, discard: discardButton, variant });
    return card;
  }

  // Keep follows the scene the page holds now: an edit in Studio, another kept variant or an agent edit can all make a variant stale.
  function updateStaleness() {
    for (const { keep: keepButton, variant } of controls.values()) applyKeepState(variant, keepButton);
    updateNote();
  }

  function focusedControl() {
    const active = documentReference.activeElement;
    if (!active || !element.contains(active)) return null;
    for (const [name, group] of controls) for (const role of ['thumb', 'keep', 'discard']) if (group[role] === active) return { name, role };
    return null;
  }

  function restoreFocus(focused) {
    if (!focused) return;
    const group = controls.get(focused.name) ?? controls.values().next().value;
    (group?.[controls.has(focused.name) ? focused.role : 'thumb'])?.focus({ preventScroll: true });
  }

  function updateListCue() {
    const hiddenBefore = list.scrollLeft > 1;
    const hiddenAfter = list.scrollWidth - list.clientWidth - list.scrollLeft > 1;
    for (const [name, present] of [['fadeStart', hiddenBefore], ['fadeEnd', hiddenAfter]]) {
      if (present) list.dataset[name] = 'true';
      else delete list.dataset[name];
    }
  }

  // The free strip of the viewport: 12 px clear of the tool rail on the start side and of the edge on the other, and above the readout or the
  // dock by 12 wherever the tray reaches over them. A tray with more cards than the strip holds scrolls inside it.
  function placeTray() {
    const viewportBox = visibleBox(mountInto);
    if (!viewportBox) return;
    const railBox = visibleBox((mountInto.closest?.('.crucible-studio') ?? mountInto).querySelector('.crucible-studio-toolbar'));
    const left = railBox ? railBox.right - viewportBox.left + CLEARANCE_PIXELS : CLEARANCE_PIXELS;
    const available = Math.max(0, viewportBox.width - left - CLEARANCE_PIXELS);
    const plateWidth = Math.max(0, element.offsetWidth - list.clientWidth) || 0;
    const width = Math.min(list.scrollWidth + plateWidth, available);
    const trayLeft = viewportBox.left + left + (available - width) / 2;
    let bottom = CLEARANCE_PIXELS;
    for (const obstacle of OBSTACLE_SELECTORS.map(selector => mountInto.querySelector(selector))) {
      const box = visibleBox(obstacle);
      if (box && box.left < trayLeft + width + CLEARANCE_PIXELS && box.right > trayLeft - CLEARANCE_PIXELS) bottom = Math.max(bottom, viewportBox.bottom - box.top + CLEARANCE_PIXELS);
    }
    element.style.setProperty('--variant-left', `${left}px`);
    element.style.setProperty('--variant-right', `${CLEARANCE_PIXELS}px`);
    element.style.setProperty('--variant-width', `${width}px`);
    element.style.setProperty('--variant-bottom', `${bottom}px`);
  }

  function render() {
    const shown = visible();
    if (shown.length === 0) {
      element.remove();
      stopPreview();
      controls.clear();
      return;
    }
    const focused = focusedControl();
    const { key, aspect } = currentLook();
    lookKey = key;
    readSceneKey();
    element.style.setProperty('--variant-aspect', String(aspect));
    controls.clear();
    list.replaceChildren(...shown.map(makeCard));
    updateNote();
    if (!element.isConnected) mountInto.append(element);
    if (!preview.isConnected) {
      const canvas = mountInto.querySelector('canvas');
      // The canvas is not positioned, so a positioned picture right before it draws over it and under every control that comes after.
      if (canvas) canvas.before(preview);
      else mountInto.append(preview);
    }
    placeTray();
    updateListCue();
    restoreFocus(focused);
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

  /** Ends the look at a variant. Returns whether one was showing, so a caller knows the key was spent. */
  function leavePreview() {
    if (!previewing) return false;
    stopPreview();
    render();
    return true;
  }

  function onKeyDown(event) {
    if (event.key === 'Escape' && leavePreview()) event.stopPropagation();
  }
  element.addEventListener('keydown', onKeyDown);
  list.addEventListener('scroll', updateListCue, { passive: true });
  const ResizeObserverClass = documentReference.defaultView?.ResizeObserver;
  const resizeObserver = ResizeObserverClass ? new ResizeObserverClass(() => { if (element.isConnected) { placeTray(); updateListCue(); } }) : null;
  resizeObserver?.observe(mountInto);

  return {
    element,
    preview,
    note,
    leavePreview,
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
      const viewed = visible().find(variant => variant.name === previewing);
      if (previewing && !viewed) stopPreview();
      render();
      // Keep must never apply something other than the picture shown, so a viewed variant that changed is drawn again.
      if (viewed && viewed.key !== previewKey) showPreview(viewed);
    },
    /** Reads the scene the page holds now and turns Keep off for a variant made from another one. Cheap to call on every change. */
    refreshStale() {
      if (staleCheckQueued || !element.isConnected) return;
      staleCheckQueued = true;
      schedule(() => {
        staleCheckQueued = false;
        if (!element.isConnected) return;
        readSceneKey();
        updateStaleness();
      }, STALE_CHECK_DELAY_MILLISECONDS);
    },
    /** Draws again when the viewport's shading, grid or shape changed since the pictures were drawn. */
    refreshLook() {
      if (!element.isConnected) return;
      placeTray();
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
      lockViewport(false);
      resizeObserver?.disconnect();
      element.remove();
      preview.remove();
    },
  };
}

registerStudioInstanceHook(context => {
  const viewport = context.root?.querySelector?.('.crucible-studio-viewport');
  if (!viewport || typeof context.root?.addEventListener !== 'function') return {};
  const setViewportLookLock = locked => {
    if (locked) context.root.dataset.variantLook = 'true';
    else delete context.root.dataset.variantLook;
    context.requestFrame?.();
  };
  const tray = createVariantTray({ documentReference: context.root.ownerDocument, controller: context.controller, mountInto: viewport, announce: context.announce, announceError: context.announceError, setViewportLocked: setViewportLookLock });
  const onVariants = event => tray.setVariants(event.detail?.variants);
  context.root.addEventListener(VARIANTS_EVENT, onVariants);
  const onViewportLookMayHaveChanged = () => queueMicrotask(() => tray.refreshLook());
  context.root.addEventListener('click', onViewportLookMayHaveChanged);
  // Escape ends the look wherever focus is inside Studio; with no variant showing the key goes on to whatever else listens.
  const onEscape = event => {
    if (event.key === 'Escape' && tray.leavePreview()) event.stopPropagation();
  };
  context.root.addEventListener('keydown', onEscape);
  return {
    onChange: detail => {
      if (detail.kind === 'load' && !tray.visibleNames().length) tray.setVariants([]);
      tray.refreshStale();
    },
    dispose: () => {
      context.root.removeEventListener(VARIANTS_EVENT, onVariants);
      context.root.removeEventListener('click', onViewportLookMayHaveChanged);
      context.root.removeEventListener('keydown', onEscape);
      tray.dispose();
    },
  };
});
