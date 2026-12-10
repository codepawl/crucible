// What the Studio viewport draws. It is display only: the recipe is never touched, so a choice is not saved and not
// undoable, and a saved still always draws the scene's own look. The viewport has four shading modes, and each workspace
// tab opens in its own default that the person can change freely inside it (the choice is kept per workspace).
import { agentEnvironmentMap } from './agent-look.js';
import { EFFECT_PRESETS } from './effects.js';
import { ProgramNotReady } from './gl-program.js';
import { lightingSetupFields } from './lighting-setups.js';
import { applyPartDisplay } from './part-display-draw.js';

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

// The studio setup at its own strength in place of the scene's sky, HDRI, lights and fog.
function plainEnvironmentOf(environment) {
  const plain = {
    ...environment,
    ...lightingSetupFields('studio'),
    setup: 'studio',
    hdri: undefined,
    sky: undefined,
    skybox: undefined,
    reflectionHdri: undefined,
    environmentIntensity: 1,
    environmentRotation: 0,
    fogDensity: 0,
    volumeFog: undefined,
    localVolumes: undefined,
    lines: undefined,
  };
  return { ...plain, map: agentEnvironmentMap(plain) };
}

function effectsWithoutLook(effects) {
  return effects?.exposure === undefined ? EFFECT_PRESETS.neutral : { ...EFFECT_PRESETS.neutral, exposure: effects.exposure };
}

/**
 * Chooses what one viewport frame draws. The scene hands out a fresh environment object on every read, so a changed
 * environment is rebuilt from it each frame; its lighting map is cached by setup, so a switch of mode stays instant.
 * Wireframe takes the same look as Solid: its backdrop and grid are the same, and no surface is drawn.
 */
export function chooseViewportLook({ shadingMode, drawingTheShot, environment, effects, scene }) {
  if (drawingTheShot || requireShadingMode(shadingMode) === 'rendered') {
    return { environment, effects, passScene: scene, shadowsVisible: true };
  }
  return {
    environment: plainEnvironmentOf(environment),
    effects: shadingMode === 'material' ? effectsWithoutLook(effects) : EFFECT_PRESETS.neutral,
    passScene: SCENE_WITHOUT_POST_PASSES,
    shadowsVisible: false,
  };
}

/**
 * Applies the viewport look to the renderer and returns what the frame still needs. shadowsHidden is a display switch on
 * the renderer: when true every surface is lit as if nothing shadowed it. No recipe field sets it.
 */
// True while the frame has a part that draws as wire or bounds: its edges draw in every shading mode, not only in Wireframe.
let partsDrawnAsEdges = false;

export function applyViewportLook(renderer, scene, shadingMode, drawingTheShot) {
  const look = chooseViewportLook({ shadingMode, drawingTheShot, environment: scene.environment, effects: scene.effects, scene });
  renderer.shadowsHidden = !look.shadowsVisible;
  applyPartDisplay(scene.parts, drawingTheShot ? 'render' : 'viewport');
  partsDrawnAsEdges = scene.parts.some(part => part.partDisplay);
  return look;
}

async function loadWireframeSupport() {
  const { drawSceneEdges } = await import('./wireframe-pass.js');
  return { drawSceneEdges };
}

/**
 * The shading state of one Studio: the mode of each workspace and the wireframe draw. Wireframe draws no surface: the
 * frame holds the backdrop and the grid, and the polygon edges are drawn over it afterwards (wireframe-pass.js, a lazy
 * chunk fetched the first time the mode is chosen). Until it is ready, and when it fails, the frame has no edges.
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
   * Draws one frame in a mode. `drawBase()` draws the frame itself; in Wireframe `drawEdges(support)` then draws the edges
   * over it with the loaded support. A renderer that cannot draw them keeps the plain frame from then on.
   */
  function drawFrame(mode, drawBase, drawEdges) {
    const result = drawBase();
    if ((mode !== 'wireframe' && !partsDrawnAsEdges) || wireframe.state === 'failed') {
      return result;
    }
    if (wireframe.state === 'idle') {
      startWireframeLoad();
    }
    if (wireframe.state === 'ready') {
      try {
        const { drawSceneEdges } = wireframe.support;
        const onlyDisplayParts = (renderer, parts, selected) => drawSceneEdges(renderer, parts.filter(part => part.partDisplay), selected);
        drawEdges(mode === 'wireframe' ? wireframe.support : { drawSceneEdges: onlyDisplayParts });
      } catch (error) {
        if (error instanceof ProgramNotReady) {
          throw error;
        }
        wireframe.state = 'failed';
      }
    }
    return result;
  }

  return { modeFor, select, drawFrame, wireframeState: () => wireframe.state };
}
