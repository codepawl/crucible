// What the Studio viewport draws. It is display only: the recipe is never touched, so a choice is not saved and not
// undoable, and a saved still always draws the scene's own look. The viewport has four shading modes, and each workspace
// tab opens in its own default that the person can change freely inside it (the choice is kept per workspace).
import { agentEnvironmentMap } from './agent-look.js';
import { EFFECT_PRESETS } from './effects.js';
import { ProgramNotReady } from './gl-program.js';
import { lightingSetupFields } from './lighting-setups.js';

/** The shading modes in the order of the switcher: edges only, plain surfaces, materials, the scene's full look. */
export const SHADING_MODES = Object.freeze([
  Object.freeze({ id: 'wireframe', label: 'Wireframe', icon: 'shadeWireframe' }),
  Object.freeze({ id: 'solid', label: 'Solid', icon: 'shadeSolid' }),
  Object.freeze({ id: 'material', label: 'Material', icon: 'shadeMaterial' }),
  Object.freeze({ id: 'rendered', label: 'Rendered', icon: 'shadeRendered' }),
]);

/**
 * The mode each workspace opens in. Build shapes objects, so it shows them plainly. Look is judged in the full look
 * (a look is the shadows, fog and effects), and so is Animate. Export draws the saved shot and keeps Rendered.
 */
export const WORKSPACE_DEFAULT_SHADING = Object.freeze({ build: 'solid', look: 'rendered', animate: 'rendered', export: 'rendered' });
const FALLBACK_SHADING = 'rendered';
const LOCKED_WORKSPACES = Object.freeze(new Set(['export']));

// Soft light: the studio setup at full strength washes pale materials out, so plain modes light it down until form reads.
const PLAIN_ENVIRONMENT_INTENSITY = 0.35;
const PLAIN_KEY_INTENSITY = 0.3;

// A stand-in for the scene's passes: the planner sees no pass, so none is applied while the view is not rendered.
const SCENE_WITHOUT_POST_PASSES = Object.freeze({ postPasses: Object.freeze([]), revision: 0 });

function requireShadingMode(mode) {
  if (!SHADING_MODES.some(candidate => candidate.id === mode)) {
    throw new RangeError(`Unknown viewport shading "${String(mode)}". Use one of ${SHADING_MODES.map(candidate => candidate.id).join(', ')}.`);
  }
  return mode;
}

/** True when a workspace keeps the full look and offers no other shading (Export draws the saved shot). */
export function workspaceShadingIsLocked(workspaceId) {
  return LOCKED_WORKSPACES.has(workspaceId);
}

function plainEnvironmentOf(environment) {
  const plain = {
    ...environment,
    ...lightingSetupFields('studio'),
    setup: 'studio',
    hdri: undefined,
    sky: undefined,
    skybox: undefined,
    reflectionHdri: undefined,
    environmentIntensity: PLAIN_ENVIRONMENT_INTENSITY,
    keyIntensity: PLAIN_KEY_INTENSITY,
    environmentRotation: 0,
    fogDensity: 0,
    volumeFog: undefined,
    localVolumes: undefined,
    lines: undefined,
  };
  return { ...plain, map: agentEnvironmentMap(plain) };
}

// Material keeps the scene's own environment light (sky, HDRI, setup) so surfaces show their materials, and drops what
// the look adds on top: fog, volumes and line art.
function materialEnvironmentOf(environment) {
  const material = { ...environment, fogDensity: 0, volumeFog: undefined, localVolumes: undefined, lines: undefined };
  return { ...material, map: agentEnvironmentMap(material) };
}

function effectsWithoutLook(effects) {
  return effects?.exposure === undefined ? EFFECT_PRESETS.neutral : { ...EFFECT_PRESETS.neutral, exposure: effects.exposure };
}

/**
 * Chooses what one viewport frame draws. The scene hands out a fresh environment object on every read, so a changed
 * environment is rebuilt from it each frame; its lighting map is cached by setup, so a switch of mode stays instant.
 * Wireframe lights like Solid: the edges are drawn over its surface.
 */
export function chooseViewportLook({ shadingMode, drawingTheShot, environment, effects, scene }) {
  if (drawingTheShot || requireShadingMode(shadingMode) === 'rendered') {
    return { environment, effects, passScene: scene, shadowsVisible: true };
  }
  const material = shadingMode === 'material';
  return {
    environment: material ? materialEnvironmentOf(environment) : plainEnvironmentOf(environment),
    effects: material ? effectsWithoutLook(effects) : EFFECT_PRESETS.neutral,
    passScene: SCENE_WITHOUT_POST_PASSES,
    shadowsVisible: false,
  };
}

/**
 * Applies the viewport look to the renderer and returns what the frame still needs. shadowsHidden is a display switch on
 * the renderer: when true every surface is lit as if nothing shadowed it. No recipe field sets it.
 */
export function applyViewportLook(renderer, scene, shadingMode, drawingTheShot) {
  const look = chooseViewportLook({ shadingMode, drawingTheShot, environment: scene.environment, effects: scene.effects, scene });
  renderer.shadowsHidden = !look.shadowsVisible;
  return look;
}

// The edges of the viewport are plain: the repair colours of the wireframe pass are for checking a mesh, not for looking at a scene.
const WIREFRAME_STYLE = Object.freeze({ faults: false });

async function loadWireframeSupport() {
  const [{ installRenderPasses }, { withWireframe }] = await Promise.all([import('./render-passes.js'), import('./wireframe-pass.js')]);
  return { installRenderPasses, withWireframe };
}

/**
 * The shading state of one Studio: the mode of each workspace and the wireframe draw. Wireframe is the wireframe render
 * pass (edges over the shaded surface, wireframe-pass.js), a lazy chunk fetched the first time it is chosen; until it
 * is ready, and on a renderer that cannot draw passes, the view draws Solid.
 */
export function createViewportShading({ requestFrame = () => {}, loadWireframe = loadWireframeSupport } = {}) {
  const chosenModes = new Map();
  const wireframe = { state: 'idle', support: null };

  function startWireframeLoad() {
    wireframe.state = 'loading';
    new Promise(resolve => resolve(loadWireframe()))
      .then(support => {
        wireframe.support = support;
        wireframe.state = 'ready';
      })
      .catch(() => {
        wireframe.state = 'failed';
      })
      .then(requestFrame);
  }

  function modeFor(workspaceId) {
    if (workspaceShadingIsLocked(workspaceId)) {
      return FALLBACK_SHADING;
    }
    return chosenModes.get(workspaceId) ?? WORKSPACE_DEFAULT_SHADING[workspaceId] ?? FALLBACK_SHADING;
  }

  function select(workspaceId, mode) {
    requireShadingMode(mode);
    if (workspaceShadingIsLocked(workspaceId)) {
      throw new RangeError(`The ${workspaceId} workspace draws the saved shot, so its shading stays Rendered. Switch to another workspace to change it.`);
    }
    chosenModes.set(workspaceId, mode);
    requestFrame();
    return mode;
  }

  /**
   * Draws one frame in a mode. `drawWith(extraFrameFields)` draws the frame with those fields added. Only Wireframe adds
   * any, and only once its code is loaded; a renderer that refuses the pass is drawn as Solid from then on.
   */
  function drawFrame(renderer, mode, drawWith) {
    if (mode !== 'wireframe' || wireframe.state === 'failed') {
      return drawWith({});
    }
    if (wireframe.state === 'idle') {
      startWireframeLoad();
    }
    if (wireframe.state !== 'ready') {
      return drawWith({});
    }
    try {
      wireframe.support.installRenderPasses(renderer);
      return wireframe.support.withWireframe(renderer, () => drawWith({ pass: 'wireframe' }), WIREFRAME_STYLE);
    } catch (error) {
      if (error instanceof ProgramNotReady) {
        throw error;
      }
      wireframe.state = 'failed';
      return drawWith({});
    }
  }

  return { modeFor, select, drawFrame, wireframeState: () => wireframe.state };
}
