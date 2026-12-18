// The browser half of `npm run parity:backends` (#4359): builds one recipe into Glaze parts and draws it with the WebGL2
// renderer and, when the support check allows, with the WebGPU Glaze renderer. Vite serves this file to the headless Chrome
// that scripts/parity-backends.mjs starts; the page calls `window.parityRender` once per scene and backend.
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';
import { agentSceneModule } from '../src/agent-scene-modules.js';
import { fitAgentShadow, resolveAgentShadow } from '../src/agent-look.js';
import { agentLitEnvironment } from '../src/agent-lit-environment.js';
import { agentGroundPlacement, createAgentGround } from '../src/agent-ground.js';
import { clayPartsFor } from '../src/clay-look.js';
import { createGlazeRenderer } from '../src/glaze-webgpu.js';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { loadViewTransformForRendererOptions } from '../src/view-transform-loading.js';
import { registerCatalogEnvironment, registerCatalogLook } from '../src/look-catalog.js';
import { parseRadianceHdr } from '../src/hdri.js';
import { parseCube } from '../src/view-transform.js';
import { installRenderPasses } from '../src/render-passes.js';
import { applyParityTextures } from './parity-backends-textures.js';

const SAMPLES = 4;

// The HDRI and .cube files a recipe names, as { kind: 'environment', base64 } or { kind: 'look', text } by name: the page has no file access.
function registerLookData(lookData) {
  for (const [reference, entry] of Object.entries(lookData)) {
    if (entry.kind === 'environment') registerCatalogEnvironment(reference, parseRadianceHdr(Uint8Array.from(atob(entry.base64), character => character.charCodeAt(0))));
    else registerCatalogLook(reference, parseCube(entry.text));
  }
}

function buildScene(recipe, time) {
  const scene = createAgentScene(recipe);
  if (time > 0) scene.sampleMotion(time);
  scene.settleFlush?.();
  scene.settleBake?.();
  return scene;
}

function rendererOptionsFor(scene, parts, placement) {
  const hasBlendedWater = parts.some(part => part.material.tag === 'water' && part.material.alphaMode === 'blend');
  const cascadeCount = agentSceneModule('cascades').effectiveShadowCascades(scene.environment, fitAgentShadow(scene.shadow, scene.parts));
  return {
    ground: placement ? createAgentGround(placement) : false,
    hdr: true,
    compactColor: !hasBlendedWater,
    world: scene.environment.world,
    environment: agentLitEnvironment(parts, scene.environment, Boolean(placement)),
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, scene.parts), scene.environment.lightDirection),
    ...(cascadeCount > 0 ? { shadowCascades: agentSceneModule('cascades').createCascadedShadows({ count: cascadeCount }) } : {}),
    samples: SAMPLES,
    pixelRatio: 1,
    viewTransform: scene.environment.viewTransform,
  };
}

// The renderers read the exposure from `frame.exposure`; `effects.exposure` is only the recipe's record of it, and the support check counts it as a post effect.
function frameFor(scene, options, time) {
  const { exposure, ...effects } = scene.effects;
  return { ...scene.camera, environment: options.environment, effects, exposure, time, lines: scene.environment.lines };
}

function canvasPng(source, width, height) {
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  copy.getContext('2d').drawImage(source, 0, 0);
  return copy.toDataURL('image/png').split(',')[1];
}

/**
 * Draws one scene. `backend` is `webgl2` or `webgpu`. Always answers with the support verdict; the picture is there only when the backend drew it.
 */
async function parityRender({ recipe, lookData, backend, width, height, time, textures }) {
  await loadAllAgentSceneModules();
  registerLookData(lookData);
  const scene = buildScene(recipe, time);
  const surfaceParts = textures ? applyParityTextures(scene.parts, textures) : scene.parts;
  const parts = clayPartsFor(surfaceParts, Boolean(scene.environment.clay));
  const placement = agentGroundPlacement(scene.parts, scene.environment);
  const options = rendererOptionsFor(scene, parts, placement);
  const frame = frameFor(scene, options, time);
  const sceneVerdict = supportsWebGpuGlazeScene(parts, options);
  const frameVerdict = supportsWebGpuGlazeFrame(frame, options);
  const reasons = [...new Set([...sceneVerdict.reasons, ...frameVerdict.reasons])];
  const support = { supported: reasons.length === 0, reasons };
  if (backend === 'webgpu' && !support.supported) return { support, png: null };
  await loadViewTransformForRendererOptions(options);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  const renderer = await createGlazeRenderer(canvas, parts, { ...options, backend });
  try {
    renderer.render(frame);
    return { support, png: canvasPng(canvas, width, height), drawnBy: renderer.constructor.name };
  } finally {
    renderer.dispose?.();
    canvas.remove();
  }
}

// The raw object ID bytes of one backend, as base64: WebGL2 reads the pass target with gl.readPixels, WebGPU awaits readObjectIds (#4364).
async function parityObjectIds({ recipe, lookData, backend, width, height, time, textures }) {
  await loadAllAgentSceneModules();
  registerLookData(lookData);
  const scene = buildScene(recipe, time);
  const surfaceParts = textures ? applyParityTextures(scene.parts, textures) : scene.parts;
  const parts = clayPartsFor(surfaceParts, Boolean(scene.environment.clay));
  const options = rendererOptionsFor(scene, parts, agentGroundPlacement(scene.parts, scene.environment));
  const frame = frameFor(scene, options, time);
  await loadViewTransformForRendererOptions(options);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  const renderer = await createGlazeRenderer(canvas, parts, { ...options, backend });
  try {
    let bytes;
    if (backend === 'webgpu') {
      bytes = await renderer.readObjectIds(frame);
    } else {
      installRenderPasses(renderer);
      renderer.render({ ...frame, pass: 'objectId' });
      const gl = renderer.context;
      bytes = new Uint8Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.passSupport.framebuffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    return { base64: btoa(binary), drawnBy: renderer.constructor.name };
  } finally {
    renderer.dispose?.();
    canvas.remove();
  }
}

window.parityObjectIds = parityObjectIds;
window.parityRender = parityRender;
window.parityReady = true;
