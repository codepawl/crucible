import { tuneViewerResolution, createGpuTimer } from './viewer-resolution.js';
import './site-chrome.js';
import './motion-style.css';
import { createViewerRenderer } from './viewer-renderer.js';
import { createMotionScene, MOTION_DURATION } from './motion.js';
import { EFFECT_PRESETS } from './effects.js';
import { readWholeNumberOption } from './query-number-option.js';

const query = new URLSearchParams(location.search);
const exporting = query.get('export') === '1';
let canvas = document.querySelector('#motion-canvas');
const stage = document.querySelector('.motion-stage');
const slider = document.querySelector('#motion-time');
const playButton = document.querySelector('#motion-play');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const compactDrawerMedia = matchMedia('(max-width: 700px)');
const extraDrawer = document.querySelector('.motion-extra-drawer');
const syncDrawerOpen = () => { if (extraDrawer) extraDrawer.open = !compactDrawerMedia.matches; };
syncDrawerOpen();
compactDrawerMedia.addEventListener?.('change', syncDrawerOpen);
const scene = createMotionScene();
// Plain PBR descriptive labels use the standard surface shader on both backends.
for (const part of scene.parts) {
  if (part.material?.tag === 'mechanism' || part.material?.tag === 'light') {
    part.material.tag = 'surface';
  }
}
const state = { time: 0, playing: false, aspect: ['landscape', 'portrait', 'square'].includes(query.get('aspect')) ? query.get('aspect') : 'landscape' };
let viewerHandle = null;
let renderer = null;
let device = null;
let initializeToken = 0;
let canvasController = null;
let scheduledFrame = 0;
let playbackOrigin = 0;

function option(name, fallback, minimum, maximum) {
  return readWholeNumberOption(query, name, fallback, minimum, maximum);
}

if (exporting) {
  document.body.classList.add('export-mode');
  stage.style.width = `${option('width', 1280, 64, 4096)}px`;
  stage.style.height = `${option('height', 720, 64, 4096)}px`;
}
stage.dataset.aspect = state.aspect;
document.querySelector('#motion-aspect').value = state.aspect;

function showError(error) {
  setPlaying(false);
  const notice = document.querySelector('#motion-error');
  notice.textContent = `⚠ Animation could not render: ${error.message}. Reload the page to retry.`;
  notice.hidden = false;
  window.__motionError = error.message;
}

function framePayloadFor(sampledFrame) {
  const look = document.querySelector('#motion-look').value;
  return {
    ...sampledFrame.camera,
    time: sampledFrame.time,
    exposure: sampledFrame.exposure,
    effects: look === 'cinematic' ? sampledFrame.effects : EFFECT_PRESETS[look],
  };
}

function renderAt(time) {
  const frame = scene.sample(time, state.aspect);
  renderer.updateParts(scene.parts, { shadows: true });
  tuneViewerResolution(renderer, exporting);
  viewerHandle.draw(framePayloadFor(frame));
  state.time = frame.time;
  slider.value = String(state.time);
  slider.setAttribute('aria-valuetext', `${state.time.toFixed(1)} of ${MOTION_DURATION} seconds`);
  document.querySelector('#motion-clock').value = `${state.time.toFixed(1)} / ${MOTION_DURATION.toFixed(1)} s`;
  document.querySelector('#motion-shot').textContent = `Shot ${frame.shot + 1} of 3`;
  document.querySelector('#motion-stat').textContent = `${Math.round(renderer.triangles / 1000)}k triangles, ${renderer.batches.length} draws, ${Math.round(renderer.memoryPlan.estimatedBytes / 1048576)} MB estimated`;
  return frame;
}

function setPlaying(playing) {
  state.playing = playing && !document.hidden;
  cancelAnimationFrame(scheduledFrame);
  scheduledFrame = 0;
  playButton.textContent = state.playing ? 'Ⅱ Pause' : state.time >= MOTION_DURATION ? '▶ Play again' : '▶ Play';
  playButton.setAttribute('aria-label', state.playing ? 'Pause animation' : 'Play animation');
  if (state.playing) {
    if (state.time >= MOTION_DURATION) renderAt(0);
    playbackOrigin = performance.now() - state.time * 1000;
    scheduledFrame = requestAnimationFrame(advance);
  }
}

function advance(timestamp) {
  scheduledFrame = 0;
  if (!state.playing || document.hidden) return;
  try {
    renderAt((timestamp - playbackOrigin) / 1000);
    if (state.time >= MOTION_DURATION) setPlaying(false);
    else scheduledFrame = requestAnimationFrame(advance);
  } catch (error) { showError(error); }
}

async function initializeRenderer() {
  const token = ++initializeToken;
  viewerHandle?.dispose();
  viewerHandle = null;
  renderer = null;
  const initialSample = scene.sample(state.time, state.aspect);
  const nextHandle = await createViewerRenderer({
    canvas,
    parts: scene.parts,
    rendererOptions: {
      createGpuTimer: exporting ? null : createGpuTimer,
      ground: false,
      hdr: true,
      pixelRatio: exporting ? 1 : 1.25,
      samples: option('samples', 4, 1, 8),
      memoryBudgetMiB: option('memory', 256, 32, 1024),
    },
    frame: framePayloadFor(initialSample),
    feature: 'Motion viewer',
    onCanvasChange: nextCanvas => {
      canvas = nextCanvas;
      bindCanvas(canvas);
    },
    onRebuilt: ({ device: nextDevice, renderer: nextRenderer, canvas: nextCanvas }) => {
      if (token !== initializeToken) return;
      device = nextDevice;
      renderer = nextRenderer;
      canvas = nextCanvas;
      renderAt(state.time);
    },
    onFailed: error => {
      if (token === initializeToken) showError(error);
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
  renderAt(state.time);
}

playButton.addEventListener('click', () => { if (renderer) setPlaying(!state.playing); });
document.querySelector('#motion-look').addEventListener('change', () => { if (renderer) renderAt(state.time); });
document.querySelector('#motion-save').addEventListener('click', () => {
  if (!renderer) return;
  setPlaying(false);
  renderAt(state.time);
  canvas.toBlob(blob => {
    if (!blob) { showError(new Error('Image capture failed')); return; }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'crucible-clockwork.png'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
});
document.querySelector('#motion-replay').addEventListener('click', () => {
  if (!renderer) return;
  setPlaying(false);
  renderAt(0);
  if (!reducedMotion.matches) setPlaying(true);
});
slider.addEventListener('input', () => {
  if (!renderer) return;
  setPlaying(false);
  renderAt(Number(slider.value));
});
document.querySelector('#motion-aspect').addEventListener('change', event => {
  state.aspect = event.target.value;
  stage.dataset.aspect = state.aspect;
  if (renderer) {
    renderer.resize();
    renderAt(state.time);
  }
});
const resizeObserver = new ResizeObserver(() => {
  if (!renderer) return;
  renderer.resize();
  renderAt(state.time);
});

function bindCanvas(targetCanvas) {
  canvasController?.abort();
  resizeObserver.disconnect();
  const controller = new AbortController();
  const { signal } = controller;
  canvasController = controller;
  targetCanvas.addEventListener('keydown', event => {
    if (!renderer) return;
    if (event.code === 'Space') {
      event.preventDefault();
      setPlaying(!state.playing);
    } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      setPlaying(false);
      const time = event.key === 'Home' ? 0 : event.key === 'End' ? MOTION_DURATION : state.time + (event.key === 'ArrowRight' ? 0.25 : -0.25);
      renderAt(time);
    }
  }, { signal });
  targetCanvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    setPlaying(false);
    viewerHandle?.dispose();
    viewerHandle = null;
    renderer = null;
  }, { signal });
  targetCanvas.addEventListener('webglcontextrestored', () => {
    initializeRenderer().catch(showError);
  }, { signal });
  resizeObserver.observe(targetCanvas);
}

bindCanvas(canvas);
document.addEventListener('visibilitychange', () => { if (document.hidden) setPlaying(false); });
reducedMotion.addEventListener('change', event => { if (event.matches) setPlaying(false); });
window.addEventListener('pagehide', () => {
  setPlaying(false);
  resizeObserver.disconnect();
  viewerHandle?.dispose();
  viewerHandle = null;
  renderer = null;
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  initializeRenderer().then(() => resizeObserver.observe(canvas)).catch(showError);
});
window.__scene = {
  get renderer() { return renderer; },
  get device() { return device; },
  duration: MOTION_DURATION,
  parts: scene.parts,
  state,
  renderAt: time => { setPlaying(false); return renderAt(time); },
  pause: () => setPlaying(false),
};
window.__motion = { scene, state, get renderer() { return renderer; }, get device() { return device; }, renderAt };
try {
  await initializeRenderer();
  if (!exporting && !reducedMotion.matches) setPlaying(true);
} catch (error) { showError(error); }
