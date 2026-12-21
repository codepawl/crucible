import { tuneViewerResolution, createGpuTimer } from './viewer-resolution.js';
import './site-chrome.js';
import './site.css';
import './showcase.css';
import './pointer-light.js';
import { createSharedTextures, loadGltf } from './gltf.js';
import { loadHdri } from './hdri.js';
import { loadViewTransformForRendererOptions } from './view-transform-loading.js';
import { resolveSceneFileCascades } from './cascaded-shadows.js';
import { mergePartLights, showcaseEnvironment, withSceneFileLights } from './dense-lods.js';
import { applyFileSceneMaterialOverridesWithReplacements, needsMaterialSnippetsForOverrides, needsWorldMaterialsForOverrides } from './file-scene-overrides.js';

// The mirror redraws every second lit frame while the camera moves: about 1.3 ms off the orbiting port frame
// (issue #504), and An saw no stutter in a side-by-side. A still camera keeps its picture either way.
const WATER_REFLECTION_OPTIONS = { updateEvery: 2 };
import { renderCommunity } from './community-showcase.js';
import { attachOrbitControls, createOrbitController, orbitFromCamera } from './site-controls.js';
import { resolveRequestedScene } from './showcase-scene-request.js';
import { createDownloadMeter, downloadBlob, downloadPackedModel, inWholeWorldOrder, readByteLength, readPartRanks } from './showcase-download.js';
import {
  BLOOM_RANGE,
  DEFAULT_SCENE_HOURS,
  LOOK_PRESETS,
  SCENE_VIEWPOINTS,
  VFX_TOGGLES,
  WEATHER_MODES,
  createAtmosphereState,
  fitViewpointToAspect,
  formatClockHour,
  resolveShowcaseAtmosphere,
} from './showcase-atmosphere.js';

// Each scene lives in public/showcase/<id>/scene.json: its GLB, sky, camera, renderer and frame options, and credits.
// Optional fields: "bounds" ({ min, max } the camera target stays inside), "minDistance" and "maxDistance".
// A world can load in stages (scripts/split-showcase-glb.mjs): "glb" is then the first part, the ground and the hero the opening
// camera frames, "glbRest" lists the other parts and "hdriPreview" is a small sky for the first frame. The page draws the first
// frame from those two, then streams the rest in and swaps in the full sky.
const SCENE_LABELS = {
  airport: 'Airport ramp',
  hydro: 'Hydroelectric dam',
  port: 'Container port',
  pagoda: 'Pagoda street',
  garden: 'Moon gate garden',
  tea: 'Tea by the window',
  hillside: 'Hillside lane',
  koi: 'Koi pond',
  kyoto: 'Kyoto lantern path',
};
// Use short labels when space is tight. Each button retains its full accessible name.
const SCENE_SHORT_LABELS = {
  airport: 'Airport',
  hydro: 'Dam',
  port: 'Port',
  pagoda: 'Pagoda',
  garden: 'Garden',
  tea: 'Tea',
  hillside: 'Lane',
  koi: 'Pond',
  kyoto: 'Forest',
};
const SCENE_GLOWS = {
  airport: '#ff6a2b',
  hydro: '#0ea5e9',
  port: '#f59e0b',
  pagoda: '#f59e0b',
  garden: '#f59e0b',
  tea: '#f59e0b',
  hillside: '#f59e0b',
  koi: '#f59e0b',
  kyoto: '#f59e0b',
};
const SCENE_IDS = ['airport', 'hydro', 'port', 'pagoda', 'garden', 'kyoto', 'tea', 'hillside', 'koi'];
const MIN_PITCH = 0.05;
const MAX_PITCH = 1.45;
const DEFAULT_MAX_DISTANCE_FACTOR = 3;
const DEFAULT_MIN_DISTANCE_FACTOR = 0.05;
const BOUNDS_MARGIN = 0.25;
const MAX_SAMPLED_VERTICES_PER_PART = 4000;
const KEY_MOVE_PER_SECOND = 0.6;

const SCENE_ICONS = {
  koi: '<path d="M2 12Q10 1 17 12Q10 23 2 12ZM17 12l5-5v10zM7 11h.2"/>',
  hillside: '<path d="M2 21h5v-5h5v-5h5V6h5M3 13 14 2"/>',
  tea: '<path d="M4 10h13v4a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zM17 10h2a3 3 0 0 1 0 6h-2M8 3v3m5-3v3"/>',
  garden: '<path d="M2 20h20M9 20a8 8 0 1 1 6 0M12 20v-9m0 5-3-3m3 1 3-3"/>',
  pagoda: '<path d="M2 20h20M4 15h16L12 9zM5 9h14l-7-5zM12 2v2M7 15v5m10-5v5"/>',
  kyoto: '<path d="M12 2v2M3 9l9-5 9 5H3Zm4 0v7h10V9m-5 0v7m-7 2h14m-9 0v4m4-4v4M7 22h10"/>',
  airport: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z"/>',
  hydro: '<path d="M2 16c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0M2 20c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0M4 12 6 4h12l2 8M10 4v8M14 4v8"/>',
  port: '<path d="M12 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/><path d="M12 22V8M5 12H2a10 10 0 0 0 20 0h-3M8 10h8"/>',
};
const WEATHER_ICONS = {
  clear: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4"/>',
  mist: '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2M9.6 4.6A2 2 0 1 1 11 8H2M12.6 19.4A2 2 0 1 0 14 16H2"/>',
  rain: '<path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2M16 14v6M8 14v6M12 16v6"/>',
};
const VFX_ICONS = {
  sunRays: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.2 2.2m9.8 9.8 2.2 2.2m0-14.2-2.2 2.2M7.1 16.9l-2.2 2.2"/>',
  glare: '<path d="m12 2 2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2L12 2Z"/>',
  puddles: '<path d="M2 10c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 16c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  grain: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4M3 12h18"/>',
  turntable: '<path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8"/><path d="M21 3v5h-5"/>',
};
const VIEWPOINT_ICONS = {
  overview: '<circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/>',
  walkin: '<circle cx="12" cy="10" r="3"/><path d="M12 2a8 8 0 0 0-8 8c0 5.4 7 11.5 7.3 11.8a1 1 0 0 0 1.4 0C13 21.5 20 15.4 20 10a8 8 0 0 0-8-8Z"/>',
  closeup: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
};
const SPINNER_ICON = '<svg class="status-icon spinner" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="3"/><path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>';
const WARNING_ICON = '<svg class="status-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v5M12 7.8v.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ERROR_ICON = '<svg class="status-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3 2.5 20h19L12 3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4.5M12 17.2v.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

let canvas = document.querySelector('#showcase-viewport');
const frame = document.querySelector('.showcase-frame');
const status = document.querySelector('#showcase-status');
const notice = document.querySelector('#showcase-notice');
const tabs = document.querySelector('#showcase-tabs');
const cameraToolbar = document.querySelector('#showcase-camera-toolbar');
const viewpointsGroup = document.querySelector('#showcase-viewpoints');
const resetButton = document.querySelector('#showcase-reset');
const atmosphereRoot = document.querySelector('#showcase-atmosphere');
const timeSlider = document.querySelector('#showcase-time');
const timeOutput = document.querySelector('#showcase-time-value');
const weatherGroup = document.querySelector('#showcase-weather');
const wetnessSlider = document.querySelector('#showcase-wetness');
const wetnessOutput = document.querySelector('#showcase-wetness-value');
const lookSelect = document.querySelector('#showcase-look');
const bloomSlider = document.querySelector('#showcase-bloom');
const bloomOutput = document.querySelector('#showcase-bloom-value');
const vfxGroup = document.querySelector('#showcase-vfx');
const atmosphereResetButton = document.querySelector('#showcase-atmosphere-reset');
const title = document.querySelector('#showcase-title');
const blurb = document.querySelector('#showcase-blurb');
const creditList = document.querySelector('#showcase-credits');
const orbitController = createOrbitController({
  minPitch: MIN_PITCH,
  maxPitch: MAX_PITCH,
  orbitSpeed: 0.005,
  panSpeed: 0.0016,
  zoomSpeed: 0.001,
  moveSpeed: KEY_MOVE_PER_SECOND,
});
const orbit = { yaw: 0, pitch: 0, distance: 1, target: [0, 0, 0] };
const limits = { minDistance: 0.1, maxDistance: 10, boundsMin: [-1, -1, -1], boundsMax: [1, 1, 1] };
const homeView = { yaw: 0, pitch: 0, distance: 1, target: [0, 0, 0] };
let viewerHandle = null;
let renderer = null;
let device = null;
let detachOrbitControls = null;
let activeReflectionSurface = null;
let activeReflectionOptions = WATER_REFLECTION_OPTIONS;
let detachActiveReflection = () => {};
let activePostPasses = null;
let activeRendererConfig = null;
let scene = null;
let currentId = null;
let loadingId = null;
let loadingRequest = 0;
let loadingAbort = null;
let disposeScene;
const sceneModules = {
  pagoda: () => import('./showcase-pagoda.js'),
  garden: () => import('./showcase-garden.js'),
  tea: () => import('./showcase-tea.js'),
  hillside: () => import('./showcase-hillside.js'),
  koi: () => import('./showcase-koi.js'),
};

let scheduledFrame = 0;
let lastFrameTimestamp = 0;
let baseEnvironment = null;
let baseEffects = {};
let baseMap = null;
let atmosphereState = createAtmosphereState('airport');
let atmosphereRequest = 0;
let continuousAnimation = false;
// Draws that build shader programs run through prepareFrame while this is above zero, so the loop holds its own draws.
let preparingFrames = 0;
// A cold driver can take tens of seconds to link a world's programs; prepareFrame waits that long in short timers, not in one blocked task.
const PREPARE_TIMEOUT_MILLISECONDS = 120000;
let sceneHasAnimatedWater = false;
let activeViewpoint = 'overview';
const reducedMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

function hasAnimatedWater(parts) {
  return parts.some(part => part.material?.tag === 'water' || Boolean(part.material?.snippet));
}

function shouldAnimateContinuously() {
  if (document.hidden) return false;
  if (continuousAnimation) return true;
  return (sceneHasAnimatedWater || scene?.animation) && !reducedMotionQuery?.matches;
}

function createIcon(pathMarkup) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('class', 'icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = pathMarkup;
  return icon;
}

function appendIconLabel(button, pathMarkup, labelText) {
  const label = document.createElement('span');
  label.textContent = labelText;
  if (pathMarkup) button.append(createIcon(pathMarkup), label);
  else button.append(label);
}

function syncSliderVars(slider, labelText) {
  if (!slider) return;
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
  slider.setAttribute('aria-valuetext', labelText);
}

function renderAtmosphereControls() {
  if (!atmosphereRoot) return;
  const clockLabel = atmosphereState.useSceneTime ? 'Scene default' : formatClockHour(atmosphereState.hour);
  timeSlider.value = String(atmosphereState.hour);
  timeOutput.textContent = clockLabel;
  syncSliderVars(timeSlider, clockLabel);

  const wetnessPercent = Math.round(atmosphereState.wetness * 100);
  const wetnessLabel = `${wetnessPercent}%`;
  wetnessSlider.value = String(wetnessPercent);
  wetnessOutput.textContent = wetnessLabel;
  syncSliderVars(wetnessSlider, wetnessLabel);

  const bloomPercent = Math.round(atmosphereState.bloom ?? BLOOM_RANGE.defaultPercent);
  const bloomLabel = `${bloomPercent}%`;
  bloomSlider.value = String(bloomPercent);
  bloomOutput.textContent = bloomLabel;
  syncSliderVars(bloomSlider, bloomLabel);

  for (const button of weatherGroup.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.weather === atmosphereState.weather));
  }
  for (const button of vfxGroup.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(Boolean(atmosphereState[button.dataset.vfx])));
  }
  lookSelect.value = atmosphereState.look;
}

async function applyAtmosphere() {
  if (!renderer || !scene || !baseEnvironment) return;
  const ticket = ++atmosphereRequest;
  const resolved = resolveShowcaseAtmosphere(baseEnvironment, baseMap, atmosphereState, baseEffects);
  if (resolved.needsPostStepsAddon && device?.backend === 'webgpu' && viewerHandle) {
    const switched = await viewerHandle.fallbackToWebGl2('post steps (sun rays or lens glare) require WebGL2 (#4361)');
    if (!switched || ticket !== atmosphereRequest || !renderer) return;
  }
  if (resolved.needsLookAddon) await import('./view-transform-shader.js');
  if (resolved.needsRainAddon) {
    const { installRain } = await import('./rain.js');
    if (ticket !== atmosphereRequest || !renderer) return;
    installRain(renderer);
  }
  if (resolved.needsCameraEffectsAddon) {
    const { installCameraEffects } = await import('./camera-effects.js');
    if (ticket !== atmosphereRequest || !renderer) return;
    installCameraEffects(renderer);
  }
  if (resolved.needsPostStepsAddon) {
    const { installPostSteps } = await import('./post-steps.js');
    if (ticket !== atmosphereRequest || !renderer) return;
    installPostSteps(renderer);
  }
  if (ticket !== atmosphereRequest || !renderer || !scene) return;
  continuousAnimation = resolved.needsAnimation;
  scene.frame = { ...scene.frame, environment: resolved.environment, effects: resolved.effects };
  // An effect can bring a program the driver has not built yet (rain, puddles), so its first frame is prepared, not drawn.
  if (preparingFrames > 0) {
    requestDraw();
    return;
  }
  await whilePreparing(prepareCurrentFrame);
}

function setupAtmosphereControls() {
  if (!atmosphereRoot) return;
  for (const mode of WEATHER_MODES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add('brand-button', 'sm', 'quiet');
    button.dataset.weather = mode;
    appendIconLabel(button, WEATHER_ICONS[mode], mode.charAt(0).toUpperCase() + mode.slice(1));
    button.addEventListener('click', () => {
      atmosphereState.weather = mode;
      if (mode === 'rain' && atmosphereState.wetness < 0.75) {
        atmosphereState.wetness = 0.75;
      } else if (mode === 'clear' && atmosphereState.wetness === 0.75 && !atmosphereState.puddles) {
        atmosphereState.wetness = 0;
      }
      renderAtmosphereControls();
      applyAtmosphere();
    });
    weatherGroup.append(button);
  }
  for (const toggle of VFX_TOGGLES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add('brand-button', 'sm', 'quiet');
    button.dataset.vfx = toggle.id;
    button.setAttribute('aria-pressed', 'false');
    appendIconLabel(button, VFX_ICONS[toggle.id], toggle.label);
    button.addEventListener('click', () => {
      const nextValue = !atmosphereState[toggle.id];
      atmosphereState[toggle.id] = nextValue;
      if (toggle.id === 'puddles' && nextValue && atmosphereState.wetness < 0.72) {
        atmosphereState.wetness = 0.72;
      }
      renderAtmosphereControls();
      applyAtmosphere();
    });
    vfxGroup.append(button);
  }
  for (const preset of LOOK_PRESETS) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    lookSelect.append(option);
  }
  timeSlider.addEventListener('input', () => {
    atmosphereState.useSceneTime = false;
    atmosphereState.hour = Number(timeSlider.value);
    renderAtmosphereControls();
    applyAtmosphere();
  });
  wetnessSlider.addEventListener('input', () => {
    atmosphereState.wetness = Number(wetnessSlider.value) / 100;
    renderAtmosphereControls();
    applyAtmosphere();
  });
  bloomSlider.addEventListener('input', () => {
    atmosphereState.bloom = Number(bloomSlider.value);
    renderAtmosphereControls();
    applyAtmosphere();
  });
  lookSelect.addEventListener('change', () => {
    atmosphereState.look = lookSelect.value;
    applyAtmosphere();
  });
  atmosphereResetButton.addEventListener('click', () => {
    atmosphereState = createAtmosphereState(currentId ?? 'airport', baseEffects);
    renderAtmosphereControls();
    applyAtmosphere();
  });
  for (const eventName of ['pointerdown', 'wheel']) {
    atmosphereRoot.addEventListener(eventName, event => event.stopPropagation());
  }
  renderAtmosphereControls();
}

function syncViewpointButtons() {
  if (!viewpointsGroup) return;
  for (const button of viewpointsGroup.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.viewpoint === activeViewpoint));
  }
}

function selectViewpoint(viewpointId) {
  const list = SCENE_VIEWPOINTS[currentId ?? 'airport'] ?? SCENE_VIEWPOINTS.airport;
  const preset = list.find(item => item.id === viewpointId);
  if (!preset || !renderer) return false;
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  if (atmosphereState.turntable) {
    atmosphereState.turntable = false;
    renderAtmosphereControls();
    applyAtmosphere();
  }
  activeViewpoint = preset.id;
  scene.detailView = !preset.useHome;
  syncViewpointButtons();
  if (preset.useHome) {
    orbitController.reset({ immediate: reducedMotion });
  } else {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const eye = fitViewpointToAspect(preset.eye, preset.target, aspect, preset.maximumPullback);
    orbitController.setPreset(orbitFromCamera(eye, preset.target), { immediate: reducedMotion });
  }
  syncOrbit();
  requestDraw();
  return true;
}

function syncToolbarFocus() {
  if (!cameraToolbar || 'focusGroup' in HTMLElement.prototype) return;
  const buttons = [...cameraToolbar.querySelectorAll('button')];
  const preferred = buttons.find(button => button.getAttribute('aria-pressed') === 'true') ?? buttons[0];
  for (const button of buttons) {
    button.tabIndex = button === preferred ? 0 : -1;
  }
}

function renderViewpoints(sceneId) {
  if (!viewpointsGroup) return;
  const list = SCENE_VIEWPOINTS[sceneId] ?? SCENE_VIEWPOINTS.airport;
  const buttons = list.map(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add('brand-button', 'sm', 'quiet');
    button.dataset.viewpoint = item.id;
    button.setAttribute('aria-pressed', String(item.id === activeViewpoint));
    appendIconLabel(button, VIEWPOINT_ICONS[item.id], item.label);
    button.addEventListener('click', () => selectViewpoint(item.id));
    return button;
  });
  viewpointsGroup.replaceChildren(...buttons);
  syncToolbarFocus();
}

function setupToolbarNavigation() {
  if (!cameraToolbar) return;
  for (const eventName of ['pointerdown', 'wheel']) {
    cameraToolbar.addEventListener(eventName, event => event.stopPropagation());
  }
  if ('focusGroup' in HTMLElement.prototype) return;
  cameraToolbar.addEventListener('keydown', event => {
    const buttons = [...cameraToolbar.querySelectorAll('button:not(:disabled)')];
    if (!buttons.length) return;
    const currentIndex = buttons.indexOf(document.activeElement);
    if (currentIndex === -1) return;
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % buttons.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1;
    }
    if (nextIndex === -1) return;
    event.preventDefault();
    for (const button of buttons) button.tabIndex = -1;
    buttons[nextIndex].tabIndex = 0;
    buttons[nextIndex].focus();
  });
}

function syncOrbit() {
  const current = orbitController.state();
  orbit.yaw = current.yaw;
  orbit.pitch = current.pitch;
  orbit.distance = current.distance;
  orbit.target = current.target;
}

function setLoadingState(id) {
  loadingId = id;
  frame.dataset.loading = id ? 'true' : 'false';
  for (const button of tabs.querySelectorAll('button')) {
    button.disabled = Boolean(id) && (button.dataset.scene === id || button.dataset.scene === currentId);
  }
}

function showStatus(kind, message) {
  status.hidden = false;
  status.dataset.kind = kind;
  status.innerHTML = kind === 'error' ? ERROR_ICON : SPINNER_ICON;
  const text = document.createElement('span');
  text.className = 'status-text';
  text.textContent = message;
  status.append(text);
}

// A notice stays up after the scene loads, unlike the loading chip, so a wrong link is still explained.
function showNotice(message) {
  notice.hidden = false;
  notice.innerHTML = WARNING_ICON;
  const text = document.createElement('span');
  text.textContent = message;
  notice.append(text);
}

// Real bytes fetched so far; the total appears once every file's size is known, so the figure never shrinks.
function showProgress(label, meter) {
  const { received, total } = meter.summary();
  const megabytes = bytes => (bytes / 1e6).toFixed(1);
  showStatus('loading', `${label}…  ${total ? `${megabytes(received)} of ${megabytes(total)} MB` : `${megabytes(received)} MB`}`);
}

// The part bounds, sampled so a scene with millions of vertices still opens quickly, plus a margin.
function boundsOfParts(parts) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const positions = part.geometry?.positions;
    const matrix = part.matrix;
    if (!positions || !matrix) continue;
    const vertexCount = positions.length / 3;
    const stride = Math.max(1, Math.floor(vertexCount / MAX_SAMPLED_VERTICES_PER_PART));
    for (let vertex = 0; vertex < vertexCount; vertex += stride) {
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      for (let axis = 0; axis < 3; axis++) {
        const value = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
        minimum[axis] = Math.min(minimum[axis], value);
        maximum[axis] = Math.max(maximum[axis], value);
      }
    }
  }
  return minimum.every(Number.isFinite) ? { min: minimum, max: maximum } : null;
}

// The limits follow the opening view, so working them out again once every part has loaded gives the same result as a one-piece load.
function applyLimits(description, parts, view = orbit) {
  const bounds = description.bounds ?? boundsOfParts(parts) ?? {
    min: view.target.map(value => value - view.distance),
    max: view.target.map(value => value + view.distance),
  };
  const margin = bounds.max.map((value, axis) => (value - bounds.min[axis]) * BOUNDS_MARGIN);
  limits.boundsMin = bounds.min.map((value, axis) => Math.min(value - margin[axis], view.target[axis]));
  limits.boundsMax = bounds.max.map((value, axis) => Math.max(value + margin[axis], view.target[axis]));
  limits.minDistance = description.minDistance ?? view.distance * DEFAULT_MIN_DISTANCE_FACTOR;
  limits.maxDistance = description.maxDistance ?? view.distance * DEFAULT_MAX_DISTANCE_FACTOR;
  orbitController.setLimits(limits);
  syncOrbit();
}

let canvasVisible = true;

function draw(timestamp = performance.now()) {
  scheduledFrame = 0;
  if (!renderer || !scene || document.hidden || !canvasVisible || preparingFrames > 0) return;
  const deltaSeconds = lastFrameTimestamp ? Math.min(0.1, Math.max(0.001, (timestamp - lastFrameTimestamp) / 1000)) : 0.016;
  lastFrameTimestamp = timestamp;
  if (atmosphereState.turntable && !orbitController.isTransitioning()) {
    orbitController.orbitBy(deltaSeconds * 28, 0);
  }
  const pose = orbitController.step(deltaSeconds);
  syncOrbit();
  if (scene.animation && !reducedMotionQuery?.matches) {
    const clip = scene.animation;
    clip.time = (clip.time + deltaSeconds) % clip.duration;
    clip.asset.applyAnimation(clip.time);
    clip.advance?.(clip.time);
    renderer.updateParts(clip.moving ?? clip.asset.parts);
  }
  tuneViewerResolution(renderer, false);
  viewerHandle?.draw({ ...cameraFrame(pose.eye), time: scene.clock ? scene.animation.time : timestamp / 1000, eye: pose.eye, target: pose.target });
  if ((pose.active || shouldAnimateContinuously()) && !document.hidden && canvasVisible) requestDraw();
}

// Linking a program blocks the page until the driver is done with it. prepareFrame draws the current view the same way,
// but waits for each program in short timers, so clicks, scrolling and the loading chip keep working while a world builds.
async function whilePreparing(task) {
  preparingFrames++;
  try {
    return await task();
  } finally {
    preparingFrames--;
    requestDraw();
  }
}

// Crop the portrait compositions on wide displays without exposing the edges of the sets.
function cameraFrame(eye) {
  const wide = currentId === 'kyoto' ? 76 : scene.landscape?.width;
  if (!wide) return scene.frame;
  if (currentId === 'tea' && scene.frame.effects.depthOfField) {
    scene.frame.effects.depthOfField.focusDistance = Math.hypot(eye[0], eye[1] - 0.064, eye[2] - 0.01);
  }
  const aspect = canvas.width / canvas.height;
  const fov = Math.min(scene.frame.fov, wide / Math.max(currentId === 'kyoto' ? 1 : 0.5, aspect));
  if (!scene.landscape) return { ...scene.frame, fov };
  const [x, y] = scene.frame.shift;
  const blend = Math.max(0, Math.min(1, (aspect - 0.85) / 0.85));
  const vertical = !scene.detailView ? y + blend * (scene.landscape.shift - y) : 0;
  return { ...scene.frame, fov, shift: [x, vertical] };
}

function prepareCurrentFrame() {
  const pose = orbitController.step(0);
  return renderer.prepareFrame({ ...cameraFrame(pose.eye), time: scene.clock ? scene.animation.time : performance.now() / 1000, eye: pose.eye, target: pose.target }, { timeoutMilliseconds: PREPARE_TIMEOUT_MILLISECONDS });
}

function requestDraw() {
  if (!scheduledFrame && !document.hidden && canvasVisible) scheduledFrame = requestAnimationFrame(draw);
}

const visibilityObserver = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(entries => {
    canvasVisible = entries.some(entry => entry.isIntersecting);
    if (canvasVisible && !document.hidden) {
      lastFrameTimestamp = 0;
      requestDraw();
    } else if (scheduledFrame) {
      cancelAnimationFrame(scheduledFrame);
      scheduledFrame = 0;
    }
  }, { threshold: 0.01 })
  : null;
if (canvas) visibilityObserver?.observe(canvas);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (scheduledFrame) {
      cancelAnimationFrame(scheduledFrame);
      scheduledFrame = 0;
    }
  } else if (canvasVisible) {
    lastFrameTimestamp = 0;
    requestDraw();
  }
});

function renderTabs() {
  for (const id of SCENE_IDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add('brand-button', 'sm', 'quiet');
    button.dataset.scene = id;
    appendIconLabel(button, SCENE_ICONS[id], SCENE_LABELS[id]);
    button.lastElementChild.className = 'scene-name';
    const shortName = document.createElement('span');
    shortName.className = 'scene-short-name';
    shortName.textContent = SCENE_SHORT_LABELS[id];
    button.append(shortName);
    button.setAttribute('aria-label', SCENE_LABELS[id]);
    button.addEventListener('click', () => selectScene(id));
    tabs.append(button);
  }
}

async function readDescription(id) {
  const response = await fetch(`/showcase/${id}/scene.json`);
  if (!response.ok) throw new Error(`scene ${id} is not available (${response.status})`);
  return response.json();
}

function showCredits(credits = []) {
  creditList.replaceChildren(...credits.map(credit => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = credit.source;
    link.textContent = credit.model;
    item.append(link, ` by ${credit.author}, ${credit.licence}`);
    return item;
  }));
}

function markPressedTab(id) {
  for (const button of tabs.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.scene === id));
}

async function applyShowcaseMaterials(parts, materials) {
  if (materials === undefined) return parts;
  const [worldMaterialShader, materialSnippet] = await Promise.all([
    needsWorldMaterialsForOverrides(materials, parts) ? import('./world-material-shader.js') : null,
    needsMaterialSnippetsForOverrides(materials) ? import('./material-snippet.js') : null,
  ]);
  return applyFileSceneMaterialOverridesWithReplacements(parts, materials, worldMaterialShader, materialSnippet?.normalizeMaterialSnippet ?? null).parts;
}

let activeWaterReflectionModule = null;

async function attachRendererFeatures(targetRenderer, targetDevice, request) {
  if (targetDevice.backend === 'webgl2') {
    const { installInstanceOcclusion } = await import('./render-occlusion.js');
    if (request !== loadingRequest || targetRenderer.disposed) return;
    installInstanceOcclusion(targetRenderer);
  }
  detachActiveReflection();
  if (activeReflectionSurface && activeWaterReflectionModule) {
    detachActiveReflection = activeWaterReflectionModule.attachWaterReflection(targetRenderer, activeReflectionSurface, activeReflectionOptions);
  } else {
    detachActiveReflection = () => {};
  }
  if (activePostPasses && targetRenderer.userPasses) {
    targetRenderer.userPasses.setAntialias('fxaa');
    targetRenderer.userPasses.set(activePostPasses);
  }
}

async function openShowcaseRenderer({ request, id, parts, rendererOptions, sampleFrame, forceFreshCanvas = false }) {
  const { createViewerRenderer } = await import('./viewer-renderer.js');
  const nextHandle = await createViewerRenderer({
    canvas,
    parts,
    rendererOptions,
    frame: sampleFrame,
    feature: `Showcase scene (${id})`,
    forceFreshCanvas,
    onCanvasChange: nextCanvas => {
      canvas = nextCanvas;
      bindCanvas(canvas);
    },
    onRebuilt: async ({ device: nextDevice, renderer: nextRenderer, canvas: nextCanvas }) => {
      if (request !== loadingRequest) return;
      device = nextDevice;
      renderer = nextRenderer;
      canvas = nextCanvas;
      await renderer.programsReady();
      if (request !== loadingRequest) return;
      await attachRendererFeatures(renderer, device, request);
      if (request !== loadingRequest) return;
      requestDraw();
    },
    onFailed: error => {
      if (request !== loadingRequest) return;
      showStatus('error', `Could not recover ${SCENE_LABELS[id]}: ${error.message}`);
    },
  });
  return nextHandle;
}

// Adds the other parts of a staged world once they have downloaded, then swaps the first frame's small sky for the full one.
async function finishWorld(world) {
  const { request, description, asset, sharedTextures, remainingDownloads, abort } = world;
  const isCurrent = () => request === loadingRequest;
  try {
    const [remainingModels, fullMap] = await remainingDownloads;
    if (!isCurrent()) return;
    showStatus('loading', `Preparing the rest of ${SCENE_LABELS[world.id]}…`);
    const files = [{ parts: asset.parts, ranks: world.ranks }];
    const lightsPerPart = [asset.lights ?? {}];
    let animation = null;
    for (const [index, model] of remainingModels.entries()) {
      const baseUrl = new URL('.', new URL(description.glbRest[index], location.href)).href;
      const remaining = await loadGltf(model, { baseUrl, sharedTextures, ...(description.gltfOptions ?? {}) });
      if (description.id === 'kyoto') {
        const { dressKyoto } = await import('./showcase-kyoto.js');
        dressKyoto(remaining.parts);
        const duration = remaining.animations[0]?.duration;
        if (duration > 0) animation = { asset: remaining, duration, time: 0 };
      }
      files.push({ parts: remaining.parts, ranks: await readPartRanks(model) });
      lightsPerPart.push(remaining.lights ?? {});
    }
    if (!isCurrent()) return;
    // The renderer adds textured parts through this opt-in addon, which stays out of the core bundle.
    await import('./replace-textured-parts.js');
    if (!isCurrent()) return;
    const allParts = await applyShowcaseMaterials(inWholeWorldOrder(files), description.materials);
    if (!isCurrent()) return;
    // The reflecting surface is found over the whole world, as in a one-piece load, so a part that arrives late can take the mirror.
    const waterReflection = description.waterReflection ? (activeWaterReflectionModule ??= await import('./water-reflection.js')) : null;
    if (!isCurrent()) return;
    const reflection = waterReflection ? waterReflection.applyWaterReflection(allParts) : { parts: allParts, surface: null };
    sceneHasAnimatedWater = hasAnimatedWater(reflection.parts);
    await whilePreparing(async () => {
      // The renderer was built with the first part's lights; the lights of every part replace them here, under the scene file's own.
      baseEnvironment = withSceneFileLights(mergePartLights(lightsPerPart), description.renderer?.environment);
      if (fullMap) baseMap = fullMap;
      activeReflectionSurface = reflection.surface;
      if (device?.backend === 'webgl2') {
        // The new parts bring water and instancing into the main program; linking it here keeps replaceParts from blocking on it.
        const { prepareParts } = await import('./program-preparation.js');
        if (!isCurrent()) return;
        await prepareParts(renderer, reflection.parts, { timeoutMilliseconds: PREPARE_TIMEOUT_MILLISECONDS });
        if (!isCurrent()) return;
        renderer.replaceParts(reflection.parts);
        detachActiveReflection();
        detachActiveReflection = waterReflection
          ? waterReflection.attachWaterReflection(renderer, reflection.surface, activeReflectionOptions)
          : () => {};
      } else if (activeRendererConfig) {
        const hasBlendedWater = reflection.parts.some(part => part.material.tag === 'water' && part.material.alphaMode === 'blend');
        const nextEnvironment = { ...baseEnvironment, ...(baseMap ? { map: baseMap } : {}) };
        const nextOptions = { ...activeRendererConfig.rendererOptions, compactColor: !hasBlendedWater, environment: nextEnvironment };
        const previousHandle = viewerHandle;
        const nextHandle = await openShowcaseRenderer({
          request,
          id: world.id,
          parts: reflection.parts,
          rendererOptions: nextOptions,
          sampleFrame: scene?.frame ?? null,
          forceFreshCanvas: true,
        });
        if (!isCurrent()) {
          nextHandle.dispose();
          return;
        }
        detachActiveReflection();
        detachActiveReflection = () => {};
        previousHandle?.dispose();
        viewerHandle = nextHandle;
        renderer = nextHandle.renderer;
        device = nextHandle.device;
        canvas = nextHandle.canvas;
        activeRendererConfig = { parts: reflection.parts, rendererOptions: nextOptions };
        await renderer.programsReady();
        if (!isCurrent()) return;
        await attachRendererFeatures(renderer, device, request);
        if (!isCurrent()) return;
      }
      applyLimits(description, allParts, homeView);
      await applyAtmosphere();
      if (isCurrent()) await prepareCurrentFrame();
    });
    if (!isCurrent()) return;
    scene.animation = animation;
    if (animation) requestDraw();
    window.__showcase.complete = true;
    status.hidden = true;
  } catch (error) {
    if (!isCurrent() || abort.signal.aborted) return;
    showStatus('error', `Could not finish loading ${SCENE_LABELS[world.id]}: ${error.message}`);
  }
}

// The old scene stays on screen and interactive until the new one is ready.
async function selectScene(id) {
  const request = ++loadingRequest;
  loadingAbort?.abort();
  const abort = new AbortController();
  loadingAbort = abort;
  document.documentElement.style.setProperty('--glow', SCENE_GLOWS[id]);
  setLoadingState(id);
  markPressedTab(id);
  let progressLabel = `Loading ${SCENE_LABELS[id]}`;
  delete status.dataset.phase;
  const meter = createDownloadMeter(() => { if (request === loadingRequest) showProgress(progressLabel, meter); });
  showProgress(progressLabel, meter);
  try {
    const description = await readDescription(id);
    const glbUrl = new URL(description.glb, location.href);
    const skyUrl = description.hdri ? new URL(description.hdri, location.href).href : null;
    const previewUrl = description.hdriPreview ? new URL(description.hdriPreview, location.href).href : null;
    const remainingUrls = (description.glbRest ?? []).map(path => new URL(path, location.href).href);
    const versions = new Map(Object.entries(description.assetVersions ?? {}).map(([path, version]) => [location.origin + path, version]));
    const download = (url, type) => downloadBlob(url, { meter, name: url, type, signal: abort.signal, version: versions.get(url) });
    const loadSky = async url => {
      const blob = await download(url, 'image/vnd.radiance');
      return loadHdri(url, { ...(description.hdriOptions ?? {}), fetchImplementation: async () => new Response(blob) });
    };
    const register = url => meter.register(url, versions.get(url)?.size);
    register(glbUrl.href);
    if (skyUrl) register(previewUrl ?? skyUrl);
    // Only unstamped files that load after the first frame need HEAD to establish the total early.
    const laterUrls = [...remainingUrls, ...(previewUrl ? [skyUrl] : [])];
    for (const url of laterUrls) {
      register(url);
      if (!versions.has(url)) readByteLength(url, abort.signal).then(total => meter.setTotal(url, total), () => {});
    }
    const pieces = description.gzipParts?.map(path => new URL(path, location.href).href);
    const irradianceUrl = description.irradiance && new URL(description.irradiance.url, location.href).href;
    for (const url of pieces ?? []) register(url);
    if (irradianceUrl) register(irradianceUrl);
    const [model, map, lighting, module, passes] = await Promise.all([
      pieces ? downloadPackedModel([glbUrl.href, ...pieces], download) : download(glbUrl.href, 'model/gltf-binary'),
      skyUrl ? loadSky(previewUrl ?? skyUrl) : null,
      irradianceUrl ? downloadPackedModel([irradianceUrl], download).then(blob => blob.arrayBuffer()) : null,
      sceneModules[id]?.(),
      description.postPasses ? Promise.all([import('./render-passes.js'), import('./user-pass.js'), import('./camera-effects.js')]) : null,
    ]);
    // The rest starts the moment the first part is in, so the link stays busy while the page decodes and draws it.
    const remainingDownloads = Promise.all([
      Promise.all(remainingUrls.map(url => download(url, 'model/gltf-binary'))),
      previewUrl ? loadSky(skyUrl) : null,
    ]);
    remainingDownloads.catch(() => {});
    const sharedTextures = createSharedTextures();
    const asset = await loadGltf(model, { baseUrl: new URL('.', glbUrl).href, sharedTextures, ...(description.gltfOptions ?? {}) });
    if (request !== loadingRequest) {
      asset.dispose();
      return;
    }
    // A queued frame can fire while the next scene waits for its programs.
    // Let draw() pause until both the renderer and its frame are ready.
    scene = null;
    detachActiveReflection();
    detachActiveReflection = () => {};
    viewerHandle?.dispose();
    viewerHandle = null;
    disposeScene?.();
    disposeScene = null;
    renderer = null;
    device = null;
    const rendererOptions = description.renderer ?? {};
    await loadViewTransformForRendererOptions(rendererOptions);
    if (request !== loadingRequest) return;
    // scene.json stores cascades as plain options; the renderer takes the cascade object built from them.
    const setup = module?.prepare(asset.parts, description, new Uint8Array(lighting));
    disposeScene = () => {
      setup?.dispose?.();
      asset.dispose();
    };
    const environment = showcaseEnvironment(asset.lights, rendererOptions.environment, setup?.map ?? map);
    if (environment.volumeFog || environment.localVolumes?.length) {
      await import('./fog-shader.js');
      if (request !== loadingRequest) return;
    }
    const shadowCascades = resolveSceneFileCascades(rendererOptions, environment, rendererOptions.shadowBounds);
    // A scene that sets waterReflection mirrors itself in its largest flat, smooth surface (water or a polished floor).
    if (description.environment?.groundCover !== undefined) console.warn('environment.groundCover is drawn only by render-media.mjs --scene file; this page ignores it.');
    if (description.reflectionHdri !== undefined) console.warn('reflectionHdri is drawn only by render-media.mjs --scene file; this page reflects the lighting HDRI.');
    if (id === 'kyoto') {
      const { dressKyoto } = await import('./showcase-kyoto.js');
      if (request !== loadingRequest) return;
      dressKyoto(asset.parts);
    }
    const stagedParts = await applyShowcaseMaterials(setup?.parts ?? asset.parts, description.materials);
    if (request !== loadingRequest) return;
    const waterReflection = description.waterReflection ? (activeWaterReflectionModule ??= await import('./water-reflection.js')) : null;
    if (request !== loadingRequest) return;
    const reflection = waterReflection ? waterReflection.applyWaterReflection(stagedParts) : { parts: stagedParts, surface: null };
    sceneHasAnimatedWater = hasAnimatedWater(reflection.parts);
    const hasBlendedWater = reflection.parts.some(part => part.material.tag === 'water' && part.material.alphaMode === 'blend');
    const passInstallers = passes
      ? [passes[2].installCameraEffects, passes[0].installRenderPasses, passes[1].installUserPasses]
      : undefined;
    const resolvedRendererOptions = {
      createGpuTimer,
      ground: false,
      hdr: true,
      depth: true,
      compactColor: !hasBlendedWater,
      samples: 4,
      memoryBudgetMiB: 384,
      ...rendererOptions,
      ...setup?.options,
      shadowCascades,
      environment,
      deferProgramLink: true,
      ...(passInstallers ? { passes: passInstallers } : {}),
    };
    const initialFrame = { exposure: description.exposure ?? 1, ...(description.frame ?? {}), eye: description.eye, target: description.target };
    activeReflectionSurface = reflection.surface;
    activeReflectionOptions = setup?.reflection ?? WATER_REFLECTION_OPTIONS;
    activePostPasses = description.postPasses ?? null;
    activeRendererConfig = { parts: reflection.parts, rendererOptions: resolvedRendererOptions };
    const nextHandle = await openShowcaseRenderer({
      request,
      id,
      parts: reflection.parts,
      rendererOptions: resolvedRendererOptions,
      sampleFrame: initialFrame,
    });
    if (request !== loadingRequest) {
      nextHandle.dispose();
      return;
    }
    viewerHandle = nextHandle;
    renderer = nextHandle.renderer;
    device = nextHandle.device;
    canvas = nextHandle.canvas;
    showStatus('loading', `Preparing ${SCENE_LABELS[id]}…`);
    await renderer.programsReady();
    if (request !== loadingRequest) return;
    await attachRendererFeatures(renderer, device, request);
    if (request !== loadingRequest) return;
    baseEffects = structuredClone(description.frame?.effects ?? {});
    scene = { frame: { exposure: description.exposure ?? 1, ...(description.frame ?? {}) } };
    const duration = asset.animations?.[0]?.duration;
    if (setup && duration > 0) {
      scene.landscape = description.landscape;
      scene.clock = true;
      scene.animation = { asset, duration, time: 0, advance: setup.advance, moving: setup.moving };
    }
    const initialPose = orbitFromCamera(description.eye, description.target);
    orbitController.setLimits({ minPitch: description.minPitch ?? MIN_PITCH, minDistance: 0.0001, maxDistance: 1e6, boundsMin: null, boundsMax: null });
    orbitController.setHome(initialPose, { apply: true, immediate: true });
    syncOrbit();
    applyLimits(description, asset.parts, initialPose);
    Object.assign(homeView, orbitController.home());
    currentId = id;
    baseEnvironment = environment;
    baseMap = setup?.map ?? map;
    atmosphereState = createAtmosphereState(id, baseEffects);
    if (atmosphereState.hour === undefined) atmosphereState.hour = DEFAULT_SCENE_HOURS[id] ?? 16;
    const initialAtmosphere = resolveShowcaseAtmosphere(baseEnvironment, baseMap, atmosphereState, baseEffects);
    if (!passes && initialAtmosphere.needsCameraEffectsAddon) {
      const { installCameraEffects } = await import('./camera-effects.js');
      if (request !== loadingRequest) return;
      installCameraEffects(renderer);
    }
    if (initialAtmosphere.needsPostStepsAddon && device.backend === 'webgl2') {
      const { installPostSteps } = await import('./post-steps.js');
      if (request !== loadingRequest) return;
      installPostSteps(renderer);
    }
    activeViewpoint = 'overview';
    continuousAnimation = false;
    renderViewpoints(id);
    renderAtmosphereControls();
    const nextUrlQuery = new URLSearchParams(location.search);
    nextUrlQuery.set('scene', id);
    history.replaceState(null, '', `?${nextUrlQuery.toString()}${location.hash}`);
    title.textContent = description.title;
    blurb.textContent = description.blurb;
    showCredits(description.credits);
    const staged = remainingUrls.length > 0 || previewUrl !== null;
    window.__showcase = {
      get renderer() { return renderer; },
      get device() { return device; },
      scene,
      orbit,
      draw,
      limits,
      complete: !staged,
      setAtmosphere(patch) {
        Object.assign(atmosphereState, patch);
        renderAtmosphereControls();
        return applyAtmosphere();
      },
      setViewpoint(viewpointId) {
        return selectViewpoint(viewpointId);
      },
    };
    await whilePreparing(prepareCurrentFrame);
    if (request !== loadingRequest) return;
    setLoadingState(null);
    if (!staged) {
      status.hidden = true;
      if (scene.animation) requestDraw();
      return;
    }
    progressLabel = `Loading the rest of ${SCENE_LABELS[id]}`;
    status.dataset.phase = 'rest';
    showProgress(progressLabel, meter);
    finishWorld({ id, request, description, asset, sharedTextures, ranks: await readPartRanks(model), remainingDownloads, abort });
  } catch (error) {
    if (request !== loadingRequest) return;
    markPressedTab(currentId);
    setLoadingState(null);
    showStatus('error', `Could not open ${SCENE_LABELS[id]}: ${error.message}`);
  }
}

function bindCanvas(targetCanvas) {
  detachOrbitControls?.dispose?.();
  visibilityObserver?.disconnect();
  if (targetCanvas) visibilityObserver?.observe(targetCanvas);
  detachOrbitControls = attachOrbitControls(targetCanvas, orbitController, {
    keyTarget: targetCanvas,
    onInteract: kind => {
      if (atmosphereState.turntable) {
        atmosphereState.turntable = false;
        renderAtmosphereControls();
        applyAtmosphere();
      }
      if (kind === 'reset' && scene) scene.detailView = false;
      const nextViewpoint = kind === 'reset' ? 'overview' : null;
      if (activeViewpoint !== nextViewpoint) {
        activeViewpoint = nextViewpoint;
        syncViewpointButtons();
      }
    },
    onChange: () => {
      syncOrbit();
      requestDraw();
    },
  });
}

bindCanvas(canvas);

resetButton.addEventListener('click', () => selectViewpoint('overview'));
window.addEventListener('resize', () => {
  renderer?.resize();
  requestDraw();
});
document.addEventListener('visibilitychange', () => {
  if (shouldAnimateContinuously()) {
    lastFrameTimestamp = 0;
    requestDraw();
  }
});

renderTabs();
renderViewpoints('airport');
setupToolbarNavigation();
setupAtmosphereControls();
const requestedScene = resolveRequestedScene(new URLSearchParams(location.search).get('scene'), SCENE_IDS);
if (requestedScene.notice) showNotice(requestedScene.notice);
selectScene(requestedScene.id);

renderCommunity({ grid: document.querySelector('#community-grid'), emailLink: document.querySelector('#community-email'), emptyState: document.querySelector('#community-empty') });
