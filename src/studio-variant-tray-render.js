// One variant picture drawn the way the Studio viewport draws: the same shading mode, the same plain look, the same grid and floor,
// from the viewport camera. The variant's recipe becomes a scene on the side (scene state and undo are never touched), a small
// renderer draws one frame and is released at once. Pictures are bounded by the size the caller passes.
import { agentEnvironmentMap, fitAgentShadow, resolveAgentShadow } from './agent-look.js';
import { createAgentScene, loadAgentSceneModules } from './agent-scene.js';
import { CrucibleRenderer, studioFloorHeight } from './renderer.js';
import { shadingPartsFor } from './studio-shading-parts.js';
import { createGridPartsKeeper, floorForViewport, studioDrawsFloor, viewportClipPlanes, viewportFloorPart } from './studio-viewport-aids.js';
import { chooseViewportLook } from './studio-workspace-viewport.js';

const MAXIMUM_PICTURE_SIDE = 1280;
const GRID_BUTTON_SELECTOR = 'button[aria-label="Show or hide the grid"]';

function boundedSize({ width, height }) {
  return { width: Math.min(MAXIMUM_PICTURE_SIDE, Math.max(1, Math.round(width))), height: Math.min(MAXIMUM_PICTURE_SIDE, Math.max(1, Math.round(height))) };
}

/** What the viewport shows around the scene right now: its shading mode and whether it draws the grid. The Export workspace draws the saved shot. */
export function readViewportLook(root) {
  if (root?.dataset?.workspace === 'export') return { shadingMode: 'rendered', gridVisible: false };
  const shading = root?.querySelector?.('[data-shading][aria-pressed="true"]')?.dataset.shading ?? 'rendered';
  const gridButton = root?.querySelector?.(GRID_BUTTON_SELECTOR);
  return { shadingMode: shading, gridVisible: gridButton?.getAttribute('aria-pressed') !== 'false' };
}

/** Resolves a data URL of `recipe` drawn at most `size` pixels, framed by `camera` and dressed by `look` (`readViewportLook`, plus the optional `viewState` and `frameFit`). */
export async function renderVariantPicture(recipe, size, camera, look = { shadingMode: 'rendered', gridVisible: false }) {
  await loadAgentSceneModules();
  const scene = createAgentScene(recipe);
  const { width, height } = boundedSize(size);
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // The renderer sizes itself from the canvas's laid-out size, so the canvas sits in the page, unseen, while it draws.
  canvas.style.cssText = `position:fixed;inset:0 auto auto 0;inline-size:${width}px;block-size:${height}px;visibility:hidden;pointer-events:none`;
  globalThis.document.body.append(canvas);
  const shown = chooseViewportLook({ shadingMode: look.shadingMode, drawingTheShot: false, environment: scene.environment, effects: scene.effects, scene });
  const environment = { ...shown.environment, map: agentEnvironmentMap(shown.environment) };
  const sceneParts = shadingPartsFor(scene.parts, look.shadingMode, false, look.viewState, Boolean(scene.environment.clay));
  const gridParts = look.gridVisible ? createGridPartsKeeper().placedFor(camera, height) : [];
  const floor = studioDrawsFloor(scene.parts, scene.environment) ? viewportFloorPart(studioFloorHeight(scene.parts)) : null;
  // The renderer groups its parts when it is built, so the floor's visibility is settled before that, the way the viewport settles it each frame.
  floorForViewport(floor, camera, look.gridVisible, look.shadingMode !== 'rendered');
  const renderer = new CrucibleRenderer(canvas, [...sceneParts, ...gridParts], {
    hdr: true,
    depth: Boolean(scene.environment.volumeFog?.density > 0 || scene.environment.localVolumes?.length),
    world: environment.world,
    environment,
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), environment.lightDirection),
    pixelRatio: 1,
    samples: 4,
    ground: floor,
  });
  try {
    renderer.shadowsHidden = !shown.shadowsVisible;
    renderer.resize();
    renderer.render({ ...camera, frameFit: look.frameFit, ...viewportClipPlanes(camera), environment, effects: shown.effects, exposure: shown.effects.exposure, time: 0, lines: environment.lines });
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    renderer.dispose?.();
    // dispose() frees the renderer's buffers and programs but leaves the canvas's WebGL context alive until it is collected; a page that
    // draws many variants would hit the browser's context limit, so the context is released here (src/renderer.js is not touched).
    renderer.context?.getExtension?.('WEBGL_lose_context')?.loseContext();
    canvas.remove();
  }
}
