import './site-chrome.js';
import './style.css';
import { CrucibleRenderer, groundPart, studioFloorHeight } from './renderer.js';
import { createAdaptiveResolution, createGpuTimer } from './adaptive-quality.js';
import { attachOrbitControls, createOrbitController } from './site-controls.js';
import { loadSampleModel } from './model.js';
import { downloadGlb } from './export.js';
import { assemblyBounds, assemblyOffset, distanceToFill } from './assembly.js';
import { approachValue } from './preview-transition.js';

const canvas = document.querySelector('#viewport');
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
let renderer;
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
function microscopeFloor(visibleParts) {
  const floor = groundPart(studioFloorHeight(visibleParts));
  return { ...floor, material: { ...floor.material, color: [...MICROSCOPE_FLOOR_COLOR] } };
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
  if (renderer) renderer.projection[8] = mobile || state.exporting ? 0 : -CENTER_SHIFT_PIXELS / canvas.clientWidth;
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
  renderer.render(camera());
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

function initialize() {
  const visibleParts = state.layer === 'all' ? parts : parts.filter((part) => part.assembly?.layer === state.layer);
  renderer = new CrucibleRenderer(canvas, visibleParts, { hdr: true, samples: Number(renderParameters.get('samples') ?? 4), memoryBudgetMiB: Number(renderParameters.get('memory') ?? 256), pixelRatio: selectedPixelRatio, ground: microscopeFloor(visibleParts), createGpuTimer: isExport ? null : createGpuTimer, shadowBounds: { extent: 6, eye: [-3, 7, 4], target: [0, 1.5, 0] } });
  document.querySelector('#parts').textContent = `${visibleParts.length} parts, ${Math.round(renderer.triangles / 1000)}k triangles`;
  document.querySelector('#calls').textContent = `${renderer.batches.length} geometry draws`;
  invalidate();
  window.__studio = { parts, get renderer() { return renderer; }, state, camera, invalidate };
}

document.querySelector('#assembly').value = String(state.assembly * 100);
document.querySelector('#assembly-value').textContent = `${state.assembly * 100}%`;
document.querySelector('#assembly').setAttribute('aria-valuetext', state.assembly === 1 ? 'Fully exploded' : state.assembly === 0 ? 'Assembled' : `${state.assembly * 100}% exploded`);

try { initialize(); } catch (error) { notify(error.message, true); }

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
  renderer?.dispose();
  try { initialize(); } catch (error) { notify(error.message, true); }
}));

canvas.addEventListener('pointerdown', () => { userInteracting = true; });
for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(eventName, () => { userInteracting = false; });
attachOrbitControls(canvas, orbitController, {
  keyTarget: canvas,
  reducedMotion: reducedMotion.matches,
  onChange: () => {
    syncMainOrbit();
    invalidate();
  },
});
canvas.addEventListener('keydown', (event) => {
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
});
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
document.querySelector('#benchmark').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  const wasRotating = state.rotating;
  state.rotating = false;
  document.querySelector('#rotate').setAttribute('aria-pressed', 'false');
  const summary = document.querySelector('#benchmark-summary');
  document.querySelector('#benchmark-result').hidden = false;
  summary.textContent = '◷ Loading benchmark…';
  try {
    const { runBenchmark } = await import('./benchmark.js');
    const report = await runBenchmark(parts, (progress) => { summary.textContent = `◷ ${progress}`; });
    window.__benchmarkReport = report;
    summary.textContent = `✓ Measured on this browser\n${report.results.map((result) => `${result.name}: ${result.milliseconds === 0 ? '<0.013' : result.milliseconds.toFixed(3)} ms, ${result.calls} calls`).join('\n')}`;
  } catch (error) { summary.textContent = `⚠ Benchmark failed: ${error.message}`; }
  finally {
    button.disabled = false;
    state.rotating = wasRotating;
    document.querySelector('#rotate').setAttribute('aria-pressed', String(wasRotating));
    invalidate();
  }
});
document.querySelector('#dismiss-benchmark').addEventListener('click', () => { document.querySelector('#benchmark-result').hidden = true; });
new ResizeObserver(() => { renderer?.resize(); invalidate(); }).observe(canvas);
document.addEventListener('visibilitychange', () => { lastTime = performance.now(); invalidate(); });
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  cancelAnimationFrame(scheduledFrame);
  scheduledFrame = 0;
  renderer?.dispose();
  renderer = null;
  notify('Graphics context lost. Waiting for the browser to restore it.', true);
});
canvas.addEventListener('webglcontextrestored', () => {
  try { initialize(); notify('Graphics restored.'); } catch (error) { notify(error.message, true); }
});
