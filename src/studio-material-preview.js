// The preview at the top of the Material tab: the selected material on a sphere, drawn by a second small renderer under the scene's
// own environment and effects, so a person sees the material without hunting for its part. A burst of edits makes one picture, the
// renderer is released when the selection changes, the tab closes or the page is hidden, and nothing is drawn while it is hidden.
// This module loads with the first selected material; no shader, light or material default changes.
import { agentEnvironmentMap, fitAgentShadow, resolveAgentShadow } from './agent-look.js';
import { createAgentScene, loadAgentSceneModules } from './agent-scene.js';

export const MATERIAL_PREVIEW_SIZE = 96;
const MAXIMUM_PIXEL_RATIO = 2;
const RENDERER_RELEASE_MILLISECONDS = 10000;
const PREVIEW_SAMPLES = 4;
const PREVIEW_CAMERA = Object.freeze({ eye: [0, 0.6, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 30, near: 0.1, far: 20 });

const PREVIEW_STYLE_ID = 'crucible-studio-material-preview-style';
const PREVIEW_CSS = `
.crucible-studio-material-preview {
  position: relative;
  inline-size: ${MATERIAL_PREVIEW_SIZE}px;
  block-size: ${MATERIAL_PREVIEW_SIZE}px;
  border-radius: 8px;
  overflow: hidden;
}
.crucible-studio-material-preview[hidden] { display: none; }
.crucible-studio-material-preview img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
}
.crucible-studio-material-preview canvas {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: ${MATERIAL_PREVIEW_SIZE}px;
  block-size: ${MATERIAL_PREVIEW_SIZE}px;
  visibility: hidden;
  pointer-events: none;
}
`;

// Studio gathers its registered styles when it is built, and this module loads later, so it adds its own once.
function injectPreviewStyle(documentReference) {
  if (documentReference.getElementById(PREVIEW_STYLE_ID)) return;
  const style = documentReference.createElement('style');
  style.id = PREVIEW_STYLE_ID;
  style.textContent = PREVIEW_CSS;
  documentReference.head.append(style);
}

function sphereRecipe(material, recipe) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'material-preview-sphere', type: 'sphere' }],
    materials: [material],
    nodes: [{ id: 'material-preview', geometry: 'material-preview-sphere', material: material.id }],
    camera: PREVIEW_CAMERA,
    environment: recipe.environment ?? {},
    effects: recipe.effects ?? {},
  };
}

/**
 * Builds the preview. `element` goes at the top of the Material panel; `sync` follows the selection and every edit.
 * `getMaterial()` returns the selected material record or null; `createPreviewRenderer(canvas, parts, options)` builds the small renderer.
 */
export function createMaterialPreview({
  documentReference,
  createElement,
  controller,
  getMaterial,
  createPreviewRenderer,
  isVisible = () => true,
  prepare = patch => loadAgentSceneModules(patch),
  schedule = callback => setTimeout(callback, 16),
  cancel = handle => clearTimeout(handle),
}) {
  if (typeof createPreviewRenderer !== 'function') {
    throw new TypeError('createMaterialPreview needs createPreviewRenderer(canvas, parts, options), a function that builds the small renderer.');
  }
  injectPreviewStyle(documentReference);
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-material-preview', dataset: { materialPreview: 'true' }, hidden: true });
  let canvas = null;
  let image = null;
  let renderer = null;
  let rendererMaterialId = null;
  let drawnKey = null;
  let timer = null;
  let releaseTimer = null;
  let generation = 0;
  let unavailable = false;
  let lastMaterialId = null;
  let disposed = false;

  function dropRenderer() {
    renderer?.dispose?.();
    renderer = null;
    rendererMaterialId = null;
  }

  function clearPicture() {
    generation += 1;
    if (timer !== null) cancel(timer);
    timer = null;
    cancel(releaseTimer);
    dropRenderer();
    drawnKey = null;
    element.hidden = true;
    element.replaceChildren();
    canvas = null;
    image = null;
  }

  const pageShown = () => documentReference.visibilityState !== 'hidden' && isVisible();

  // A hidden page keeps no renderer: the next sync after it shows again draws a fresh picture.
  function releaseForHiddenPage() {
    generation += 1;
    if (timer !== null) cancel(timer);
    timer = null;
    cancel(releaseTimer);
    dropRenderer();
    drawnKey = null;
  }

  function onVisibilityChange() {
    if (documentReference.visibilityState === 'hidden') releaseForHiddenPage();
    else if (!disposed) api.sync();
  }

  documentReference.addEventListener?.('visibilitychange', onVisibilityChange);
  documentReference.defaultView?.addEventListener?.('pagehide', releaseForHiddenPage);

  function ensureElements() {
    if (canvas) return;
    canvas = createElement(documentReference, 'canvas', { attributes: { 'aria-hidden': 'true' } });
    image = createElement(documentReference, 'img', { alt: '', width: MATERIAL_PREVIEW_SIZE, height: MATERIAL_PREVIEW_SIZE, attributes: { decoding: 'async' } });
    element.append(image, canvas);
  }

  function ensureRenderer(scene, material) {
    if (renderer && rendererMaterialId !== material.id) dropRenderer();
    if (renderer) return renderer;
    const environment = scene.environment;
    renderer = createPreviewRenderer(canvas, scene.parts, {
      hdr: true,
      depth: false,
      world: environment.world,
      environment: { ...environment, map: agentEnvironmentMap(environment) },
      shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), environment.lightDirection),
      pixelRatio: Math.min(documentReference.defaultView?.devicePixelRatio ?? 1, MAXIMUM_PIXEL_RATIO),
      samples: PREVIEW_SAMPLES,
      ground: false,
    });
    rendererMaterialId = material.id;
    return renderer;
  }

  async function draw(material, key, ticket) {
    const recipe = controller.exportRecipe();
    await prepare({ materials: [material] });
    if (ticket !== generation || disposed || !pageShown()) return;
    const scene = createAgentScene(sphereRecipe(material, recipe));
    const isFirstFrame = !renderer;
    const activeRenderer = ensureRenderer(scene, material);
    if (!isFirstFrame) activeRenderer.replaceParts(scene.parts);
    // The renderer sizes itself from the canvas box, which is empty while the preview is hidden.
    element.hidden = false;
    activeRenderer.world = scene.environment.world;
    activeRenderer.environment = scene.environment;
    activeRenderer.shadowsDirty = true;
    activeRenderer.resize();
    const frame = {
      ...PREVIEW_CAMERA,
      environment: scene.environment,
      effects: scene.effects,
      exposure: scene.effects.exposure,
      time: 0,
      lines: scene.environment.lines,
    };
    activeRenderer.render(frame);
    image.src = canvas.toDataURL('image/webp', 0.85);
    drawnKey = key;
    releaseTimer = schedule(dropRenderer, RENDERER_RELEASE_MILLISECONDS);
  }

  function drawNow(material, key) {
    timer = null;
    if (disposed) return;
    const ticket = generation;
    draw(material, key, ticket).catch(() => {
      // A material the small renderer cannot draw keeps the panel without a picture; the controls still work.
      unavailable = true;
      clearPicture();
    });
  }

  const api = {
    element,
    /** Follows the selected material: nothing for none, one picture after a burst of edits, nothing while hidden. */
    sync() {
      const material = getMaterial();
      if (material && material.id !== lastMaterialId) unavailable = false;
      lastMaterialId = material?.id ?? null;
      if (disposed || unavailable || !material || !pageShown()) {
        if (!material || !pageShown()) clearPicture();
        return;
      }
      const recipe = controller.exportRecipe();
      const key = JSON.stringify([material, recipe.environment ?? null, recipe.effects ?? null]);
      if (key === drawnKey) return;
      if (rendererMaterialId !== null && rendererMaterialId !== material.id) dropRenderer();
      ensureElements();
      if (timer !== null) cancel(timer);
      cancel(releaseTimer);
      generation += 1;
      timer = schedule(() => drawNow(material, key));
    },
    dispose() {
      disposed = true;
      documentReference.removeEventListener?.('visibilitychange', onVisibilityChange);
      documentReference.defaultView?.removeEventListener?.('pagehide', releaseForHiddenPage);
      clearPicture();
    },
  };
  return api;
}
