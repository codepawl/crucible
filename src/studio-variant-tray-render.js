// One variant picture through Crucible's own renderer: the variant's recipe becomes a scene, a small renderer draws it from the
// person's current view, and the renderer is released at once. Pictures are bounded by the size the caller passes.
import { agentEnvironmentMap, fitAgentShadow, resolveAgentShadow } from './agent-look.js';
import { createAgentScene, loadAgentSceneModules } from './agent-scene.js';
import { CrucibleRenderer, studioFloorHeight } from './renderer.js';
import { studioDrawsFloor, viewportFloorPart } from './studio-viewport-aids.js';

const MAXIMUM_PICTURE_SIDE = 1280;

function boundedSize({ width, height }) {
  return { width: Math.min(MAXIMUM_PICTURE_SIDE, Math.max(1, Math.round(width))), height: Math.min(MAXIMUM_PICTURE_SIDE, Math.max(1, Math.round(height))) };
}

/** Resolves a data URL of `recipe` drawn at most `size` pixels, framed by `camera` (the viewport camera of the open scene). */
export async function renderVariantPicture(recipe, size, camera) {
  await loadAgentSceneModules();
  const scene = createAgentScene(recipe);
  const { width, height } = boundedSize(size);
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // The renderer sizes itself from the canvas's laid-out size, so the canvas sits in the page, unseen, while it draws.
  canvas.style.cssText = `position:fixed;inset:0 auto auto 0;inline-size:${width}px;block-size:${height}px;visibility:hidden;pointer-events:none`;
  globalThis.document.body.append(canvas);
  const environment = { ...scene.environment, map: agentEnvironmentMap(scene.environment) };
  const drawsFloor = studioDrawsFloor(scene.parts, scene.environment);
  const renderer = new CrucibleRenderer(canvas, scene.parts, {
    hdr: true,
    depth: Boolean(scene.environment.volumeFog?.density > 0 || scene.environment.localVolumes?.length),
    world: scene.environment.world,
    environment,
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), scene.environment.lightDirection),
    pixelRatio: 1,
    samples: 4,
    ground: drawsFloor && viewportFloorPart(studioFloorHeight(scene.parts)),
  });
  try {
    renderer.resize();
    renderer.render({ ...camera, environment, effects: scene.effects, exposure: scene.effects.exposure, time: 0, lines: scene.environment.lines });
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    renderer.dispose?.();
    canvas.remove();
  }
}
