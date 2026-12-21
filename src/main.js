import './site-chrome.js';
import './style.css';
import { mat4 } from 'gl-matrix';
import { createViewerRenderer } from './viewer-renderer.js';
import { geometryBoundingSphere } from './render-culling.js';
import { createAdaptiveResolution, createGpuTimer } from './adaptive-quality.js';
import { attachOrbitControls, createOrbitController } from './site-controls.js';
import { loadSampleModel } from './model.js';
import { downloadGlb } from './export.js';
import { assemblyBounds, assemblyOffset, distanceToFill } from './assembly.js';
import { approachValue } from './preview-transition.js';

let canvas = document.querySelector('#viewport');
const renderParameters = new URLSearchParams(location.search);
const isExport = renderParameters.get('export') === '1';
// Live viewing lowers the resolution when frames run long. An export keeps full quality, so it has none.
const adaptiveResolution = isExport ? null : createAdaptiveResolution({ exporting: false });
let selectedPixelRatio = isExport ? 1 : 1.5;
const parts = await loadSampleModel(new URL('sample-model.glb', document.baseURI));
// Close enough that the four objectives and their labels read at the default zoom.
const DEFAULT_DISTANCE = 9.2;
const ORBIT_SPEED = 0.007;
const orbitController = createOrbitController({
  yaw: 0.48,
  pitch: 0.18,
  distance: DEFAULT_DISTANCE,
  target: [0, 1.8, 0],
  minPitch: -0.15,
  maxPitch: 1.1,
  minDistance: 3.5,
  maxDistance: 11,
  boundsMin: [-4, 0.2, -4],
  boundsMax: [4, 6, 4],
  orbitSpeed: ORBIT_SPEED,
  panSpeed: 0.0016,
  zoomSpeed: 0.001,
  moveSpeed: 0.6,
});
const state = { azimuth: 0.48, elevation: 0.18, distance: DEFAULT_DISTANCE, exposure: 1.3, inspection: false, rotating: false, assembly: Math.max(0, Math.min(1, Number(new URLSearchParams(location.search).get('explosion')) || 0)), layer: 'all' };
state.look = 'studio';
state.targetHeight = 1.8;
state.touring = false;
state.assemblyTarget = state.assembly;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const looks = {
  studio: { lightDirection: [-2, 5, 6], temperature: 0, contrast: 1.02 },
  warm: { lightDirection: [-5, 3, 2], temperature: 0.14, contrast: 1.06 },
  cool: { lightDirection: [4, 5, 3], temperature: -0.14, contrast: 1.05 },
};
let tourOrigin = 0;
let viewerHandle = null;
let renderer = null;
let device = null;
let initializeToken = 0;
let canvasController = null;
let detachOrbitControls = null;
let scheduledFrame = 0;
let lastTime = 0;
let frameCount = 0;
let cpuTotal = 0;
let noticeTimer;
let userInteracting = false;

function syncMainOrbit() {
  const current = orbitController.state();
  state.azimuth = current.yaw;
  state.elevation = current.pitch;
  state.distance = current.distance;
  state.targetHeight = current.target[1];
}

function notify(message, failure = false) {
  const notice = document.querySelector('#notice');
  notice.textContent = `${failure ? '⚠' : '✓'} ${message}`;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  if (!failure) noticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
}

// The ambient is lifted so the dark parts read under the default studio light. The fill is cut to 0.3 because it is teal: it tinted every shaded
// metal face green-blue (measured as blue minus red, #2218), and the enamel and the dark metals are tinted to carry what is left.
const MICROSCOPE_AMBIENT = 1.3;
const MICROSCOPE_FILL = 0.3;
// The default studio floor is as dark as the backdrop, so the black stand sinks into it. This sample stands on a floor that is about twice as light
// (the floor shader scales its tone by the floor colour), which the stand and its shadow read against.
const MICROSCOPE_FLOOR_COLOR = [0.08, 0.1, 0.12];
function computeFloorHeight(visibleParts) {
  let bottom = Infinity;
  let top = -Infinity;
  for (const { geometry, matrix } of visibleParts) {
    if (!geometry?.positions?.length || !matrix) continue;
    const { minimum, maximum } = geometryBoundingSphere(geometry);
    let low = matrix[13];
    let spread = 0;
    for (let axis = 0; axis < 3; axis++) {
      const scale = matrix[1 + axis * 4];
      low += Math.min(scale * minimum[axis], scale * maximum[axis]);
      spread += Math.abs(scale) * (maximum[axis] - minimum[axis]);
    }
    bottom = Math.min(bottom, low);
    top = Math.max(top, low + spread);
  }
  const height = top - bottom;
  return 0.019 - bottom > height * 0.1 ? bottom + height * 0.02 : 0.019;
}
function microscopeFloor(visibleParts) {
  const height = computeFloorHeight(visibleParts);
  return {
    name: 'Studio floor',
    geometry: {
      positions: new Float32Array([-100, height, -100, -100, height, 100, 100, height, 100, 100, height, -100]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
    matrix: mat4.create(),
    material: { color: [...MICROSCOPE_FLOOR_COLOR], metallic: 0, roughness: 1, emission: 0, tag: 'floor' },
  };
}
// The settings panel covers the right 240 px and the title the left 340 px, so the model centres 50 px right of the canvas middle.
const CENTER_SHIFT_PIXELS = 100;

// The exploded pose is framed from its own bounds, so its parts fill most of the canvas whatever the layout.
const EXPLODED_BOUNDS = assemblyBounds(parts, 1);
const EXPLODED_CENTER_HEIGHT = (EXPLODED_BOUNDS.minimum[1] + EXPLODED_BOUNDS.maximum[1]) / 2;
const EXPLODED_SIZE = [Math.hypot(EXPLODED_BOUNDS.maximum[0] - EXPLODED_BOUNDS.minimum[0], EXPLODED_BOUNDS.maximum[2] - EXPLODED_BOUNDS.minimum[2]), EXPLODED_BOUNDS.maximum[1] - EXPLODED_BOUNDS.minimum[1]];
const EXPLODED_FILL = 0.8;
const VERTICAL_FIELD_OF_VIEW = Math.PI / 5.5;

function camera() {
  const mobile = canvas.clientWidth <= 700;
  const shiftX = mobile || state.exporting ? 0 : -CENTER_SHIFT_PIXELS / (2 * Math.max(1, canvas.clientWidth));
  const current = orbitController.state();
  const assembledDistance = current.distance * (mobile ? 1.05 : 1);
  const explodedDistance = distanceToFill(EXPLODED_SIZE, { verticalFov: VERTICAL_FIELD_OF_VIEW, aspect: canvas.clientWidth / canvas.clientHeight, fill: EXPLODED_FILL }) * (current.distance / DEFAULT_DISTANCE);
  const distance = assembledDistance + (explodedDistance - assembledDistance) * state.assembly;
  const assembledHeight = mobile ? 1.8 : current.target[1];
  const target = [current.target[0], assembledHeight + (EXPLODED_CENTER_HEIGHT - assembledHeight) * state.assembly, current.target[2]];
  // Looking down a little in the exploded view shows the flat mirror parts as discs instead of edge-on slivers.
  const elevation = current.pitch + state.assembly * 0.4;
  return {
    target,
    eye: [target[0] + Math.sin(current.yaw) * Math.cos(elevation) * distance, target[1] + Math.sin(elevation) * distance, target[2] + Math.cos(current.yaw) * Math.cos(elevation) * distance],
    fov: VERTICAL_FIELD_OF_VIEW * 180 / Math.PI,
    shift: [shiftX, 0],
    exposure: state.exposure,
    inspection: state.inspection,
    assemblyAmount: state.assembly,
    environment: { lightDirection: looks[state.look].lightDirection, ambientIntensity: MICROSCOPE_AMBIENT, fillIntensity: MICROSCOPE_FILL },
    effects: { contrast: looks[state.look].contrast, temperature: looks[state.look].temperature, saturation: 1.02, vignette: 0.08, bloom: { strength: 0.12, threshold: 1.15, radius: 1 } },
  };
}

function draw(time) {
  scheduledFrame = 0;
  if (!renderer || document.hidden) return;
  const deltaSeconds = Math.max(0, Math.min(0.05, (time - lastTime) / 1000));
  if (state.touring) {
    const progress = Math.min(1, (time - tourOrigin) / 8000);
    state.assembly = Math.sin(progress * Math.PI) ** 2;
    syncAssembly();
    if (progress === 1) stopTour();
  } else if (!state.exporting && state.assembly !== state.assemblyTarget) {
    state.assembly = approachValue(state.assembly, state.assemblyTarget, deltaSeconds);
  }
  const pose = orbitController.step(deltaSeconds || 0.016);
  if (pose.active) syncMainOrbit();
  if (state.rotating && !userInteracting) {
    orbitController.orbitBy(-(deltaSeconds * 0.16) / ORBIT_SPEED, 0);
    syncMainOrbit();
  }
  lastTime = time;
  if (!viewerHandle?.draw(camera())) return;
  cpuTotal += renderer.cpuMilliseconds;
  adaptResolution();
  frameCount++;
  document.querySelector('#cpu').textContent = `${(cpuTotal / frameCount).toFixed(2)} ms CPU`;
  if (frameCount > 60) { cpuTotal = renderer.cpuMilliseconds; frameCount = 1; }
  if (state.rotating || state.touring || state.assembly !== state.assemblyTarget || pose.active) invalidate();
}

function adaptResolution() {
  if (!adaptiveResolution) return;
  const previousRatio = renderer.pixelRatio;
  renderer.pixelRatio = selectedPixelRatio * adaptiveResolution.update(renderer.gpuMilliseconds ?? renderer.cpuMilliseconds);
  if (renderer.pixelRatio !== previousRatio) renderer.resize();
}

function invalidate() {
  if (!scheduledFrame && renderer && !document.hidden) scheduledFrame = requestAnimationFrame(draw);
}

async function initialize() {
  const token = ++initializeToken;
  viewerHandle?.dispose();
  viewerHandle = null;
  renderer = null;
  const visibleParts = state.layer === 'all' ? parts : parts.filter((part) => part.assembly?.layer === state.layer);
  const nextHandle = await createViewerRenderer({
    canvas,
    parts: visibleParts,
    rendererOptions: {
      hdr: true,
      samples: Number(renderParameters.get('samples') ?? 4),
      memoryBudgetMiB: Number(renderParameters.get('memory') ?? 256),
      pixelRatio: selectedPixelRatio,
      ground: microscopeFloor(visibleParts),
      createGpuTimer: isExport ? null : createGpuTimer,
      shadowBounds: { extent: 6, eye: [-3, 7, 4], target: [0, 1.5, 0] },
    },
    frame: camera(),
    feature: 'Object studio viewer',
    onCanvasChange: nextCanvas => {
      canvas = nextCanvas;
      bindCanvas(canvas);
    },
    onRebuilt: ({ device: nextDevice, renderer: nextRenderer, canvas: nextCanvas }) => {
      if (token !== initializeToken) return;
      device = nextDevice;
      renderer = nextRenderer;
      canvas = nextCanvas;
      document.querySelector('#parts').textContent = `${visibleParts.length} parts, ${Math.round(renderer.triangles / 1000)}k triangles`;
      document.querySelector('#calls').textContent = `${renderer.batches.length} geometry draws`;
      invalidate();
    },
    onFailed: error => {
      if (token === initializeToken) notify(error.message, true);
    },
  });
  if (token !== initializeToken) {
    nextHandle.dispose();
    return;
  }
  viewerHandle = nextHandle;
  renderer = nextHandle.renderer;
  device = nextHandle.device;
  canvas = nextHandle.canvas;
  document.querySelector('#parts').textContent = `${visibleParts.length} parts, ${Math.round(renderer.triangles / 1000)}k triangles`;
  document.querySelector('#calls').textContent = `${renderer.batches.length} geometry draws`;
  invalidate();
  window.__studio = { parts, get renderer() { return renderer; }, get device() { return device; }, state, camera, invalidate };
}

document.querySelector('#assembly').value = String(state.assembly * 100);
document.querySelector('#assembly-value').textContent = `${state.assembly * 100}%`;
document.querySelector('#assembly').setAttribute('aria-valuetext', state.assembly === 1 ? 'Fully exploded' : state.assembly === 0 ? 'Assembled' : `${state.assembly * 100}% exploded`);

const resizeObserver = new ResizeObserver(() => { renderer?.resize(); invalidate(); });

function bindCanvas(targetCanvas) {
  canvasController?.abort();
  detachOrbitControls?.dispose?.();
  resizeObserver.disconnect();
  userInteracting = false;
  const controller = new AbortController();
  const { signal } = controller;
  canvasController = controller;
  targetCanvas.addEventListener('pointerdown', () => { userInteracting = true; }, { signal });
  for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    targetCanvas.addEventListener(eventName, () => { userInteracting = false; }, { signal });
  }
  detachOrbitControls = attachOrbitControls(targetCanvas, orbitController, {
    keyTarget: targetCanvas,
    reducedMotion: reducedMotion.matches,
    onChange: () => {
      syncMainOrbit();
      invalidate();
    },
  });
  targetCanvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      orbitController.zoomBy(-330);
      syncMainOrbit();
      invalidate();
    } else if (event.key === '-') {
      event.preventDefault();
      orbitController.zoomBy(320);
      syncMainOrbit();
      invalidate();
    }
  }, { signal });
  targetCanvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    cancelAnimationFrame(scheduledFrame);
    scheduledFrame = 0;
    viewerHandle?.dispose();
    viewerHandle = null;
    renderer = null;
    notify('Graphics context lost. Waiting for the browser to restore it.', true);
  }, { signal });
  targetCanvas.addEventListener('webglcontextrestored', () => {
    initialize().then(() => notify('Graphics restored.')).catch(error => notify(error.message, true));
  }, { signal });
  resizeObserver.observe(targetCanvas);
}

bindCanvas(canvas);
try { await initialize(); } catch (error) { notify(error.message, true); }

document.querySelector('#assembly').addEventListener('input', (event) => {
  stopTour();
  state.assemblyTarget = Number(event.target.value) / 100;
  if (reducedMotion.matches) state.assembly = state.assemblyTarget;
  if (!scheduledFrame) lastTime = performance.now();
  document.querySelector('#assembly-value').textContent = `${event.target.value}%`;
  event.target.setAttribute('aria-valuetext', state.assemblyTarget === 0 ? 'Assembled' : state.assemblyTarget === 1 ? 'Fully exploded' : `${event.target.value}% exploded`);
  invalidate();
});

function syncAssembly() {
  state.assemblyTarget = state.assembly;
  const percent = Math.round(state.assembly * 100);
  document.querySelector('#assembly').value = String(percent);
  document.querySelector('#assembly-value').textContent = `${percent}%`;
  document.querySelector('#assembly').setAttribute('aria-valuetext', `${percent}% exploded`);
}
function stopTour() {
  if (state.touring) state.assemblyTarget = state.assembly;
  state.touring = false;
  document.querySelector('#assembly-tour').textContent = 'Play assembly';
}
document.querySelector('#assembly-tour').addEventListener('click', () => {
  if (state.touring) { stopTour(); return; }
  if (reducedMotion.matches) { state.assembly = state.assembly > 0.5 ? 0 : 1; syncAssembly(); invalidate(); return; }
  // A complete-model composition keeps all moving components in the frame.
  orbitController.setPreset({ yaw: 0.48, pitch: 0.18, distance: DEFAULT_DISTANCE, target: [0, 1.8, 0] }, { immediate: true });
  syncMainOrbit();
  state.touring = true;
  tourOrigin = performance.now();
  document.querySelector('#assembly-tour').textContent = 'Pause assembly';
  invalidate();
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
  stopTour();
  const views = { hero: [0.48, 0.18, DEFAULT_DISTANCE, 1.8, 0], eyepiece: [0.12, 0.12, 4.2, 3.0, 0], parts: [0.7, 0.34, 6.8, 1.8, 0.65] };
  const [azimuth, elevation, distance, targetHeight, assembly] = views[button.dataset.view];
  orbitController.setPreset({ yaw: azimuth, pitch: elevation, distance, target: [0, targetHeight, 0] }, { immediate: true });
  syncMainOrbit();
  Object.assign(state, { assembly, assemblyTarget: assembly });
  document.querySelectorAll('[data-view]').forEach(control => control.setAttribute('aria-pressed', String(control === button)));
  syncAssembly(); invalidate();
}));
document.querySelector('#look').addEventListener('change', event => { state.look = event.target.value; invalidate(); });
document.querySelector('#save-model').addEventListener('click', () => {
  if (!renderer) return;
  renderer.render(camera());
  canvas.toBlob(blob => {
    if (!blob) { notify('Image capture failed. Try again.', true); return; }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'crucible-sample-model.png'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopTour(); });
const controlsDrawer = document.querySelector('.controls-drawer');
if (controlsDrawer && matchMedia('(max-width: 700px)').matches) {
  controlsDrawer.open = false;
}
reducedMotion.addEventListener('change', event => {
  if (!event.matches) return;
  stopTour();
  state.rotating = false;
  state.assembly = state.assemblyTarget;
  document.querySelector('#rotate').setAttribute('aria-pressed', 'false');
  invalidate();
});
document.querySelectorAll('[data-layer]').forEach((button) => button.addEventListener('click', () => {
  state.layer = button.dataset.layer;
  document.querySelectorAll('[data-layer]').forEach((control) => control.setAttribute('aria-pressed', String(control === button)));
  initialize().catch(error => notify(error.message, true));
}));
document.querySelector('#reset').addEventListener('click', () => {
  stopTour();
  orbitController.reset({ immediate: reducedMotion.matches });
  syncMainOrbit();
  invalidate();
});
document.querySelector('#exposure').addEventListener('input', (event) => {
  state.exposure = Number(event.target.value);
  document.querySelector('#exposure-value').textContent = state.exposure.toFixed(1);
  invalidate();
});
document.querySelector('#rotate').addEventListener('click', (event) => {
  state.rotating = !state.rotating;
  event.currentTarget.setAttribute('aria-pressed', String(state.rotating));
  lastTime = performance.now();
  invalidate();
});
document.querySelector('#inspect').addEventListener('click', (event) => {
  state.inspection = !state.inspection;
  event.currentTarget.setAttribute('aria-pressed', String(state.inspection));
  invalidate();
});
document.querySelector('#quality').addEventListener('change', (event) => {
  if (!renderer) return;
  selectedPixelRatio = Number(event.target.value);
  renderer.pixelRatio = selectedPixelRatio * (adaptiveResolution?.scale ?? 1);
  renderer.resize();
  invalidate();
});
document.querySelector('#export').addEventListener('click', () => {
  try {
    const exported = parts.filter((part) => state.layer === 'all' || part.assembly?.layer === state.layer).map((part) => {
      const matrix = new Float32Array(part.matrix);
      const displacement = assemblyOffset(part, state.assembly);
      for (let axis = 0; axis < 3; axis++) matrix[12 + axis] += displacement[axis];
      return { ...part, matrix };
    });
    downloadGlb(exported);
    notify('GLB exported. Open it in Blender or another glTF viewer.');
  } catch (error) { notify(`Export failed: ${error.message}`, true); }
});
document.addEventListener('visibilitychange', () => { lastTime = performance.now(); invalidate(); });
