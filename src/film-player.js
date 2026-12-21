import { tuneViewerResolution, createGpuTimer } from './viewer-resolution.js';
import './site-chrome.js';
import './film-style.css';
import { createViewerRenderer } from './viewer-renderer.js';
import './explosion-shader.js';
import { readWholeNumberOption } from './query-number-option.js';
import { createFilmScenes, FILM_DURATION, sampleFilm } from './film.js';

const query = new URLSearchParams(window.location.search);
const exporting = query.get('export') === '1';
const width = readWholeNumberOption(query, 'width', 1280, 320, 7680);
const height = readWholeNumberOption(query, 'height', 720, 240, 4320);
const samples = readWholeNumberOption(query, 'samples', 4, 1, 8);
const memoryBudgetMiB = readWholeNumberOption(query, 'memory', 384, 64, 1024);
let canvas = document.querySelector('#film-canvas');
const stage = document.querySelector('.film-stage');
const slider = document.querySelector('#film-time');
const playButton = document.querySelector('#film-play');
const playLabel = document.querySelector('#play-label');
const playSymbol = document.querySelector('#play-symbol');
const clock = document.querySelector('#film-clock');
const title = document.querySelector('#film-title');
const titleText = document.querySelector('#title-text');
const subtitleText = document.querySelector('#subtitle-text');
const flash = document.querySelector('#film-flash');
const scenes = createFilmScenes();
slider.max = String(FILM_DURATION);
const score = exporting ? null : new Audio('./media/critical.mp4');
if (score) score.preload = 'none';
let viewerHandle = null;
let renderer = null;
let device = null;
let activeScene = null;
let switchingScene = null;
let switchSequence = 0;
let currentTime = 0;
let playing = false;
let animationFrame = 0;
let playbackOrigin = 0;
let scrubbing = false;
let resumeAfterScrub = false;
let seekFrame = 0;
let pendingSeek = null;
let audioSeekTarget = null;

if (exporting) {
  document.body.classList.add('export-mode');
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
}

function displayTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

function buildFrame(sample, scene) {
  return {
    ...sample.camera,
    time: sample.sceneTime,
    exposure: sample.exposure,
    monochrome: sample.monochrome,
    fade: sample.fade,
    cinematic: true,
    effects: sample.effects,
    explosionProgress: sample.explosionProgress,
    volumeExplosion: sample.scene === 'ignition',
    environment: scene.environment,
  };
}

function disposeViewer() {
  viewerHandle?.dispose();
  viewerHandle = null;
  renderer = null;
  device = null;
  activeScene = null;
}

function drawSample(sample, scene) {
  scene.animate?.(sample.sceneTime);
  if (scene.animate) renderer.updateParts(scene.parts);
  tuneViewerResolution(renderer, exporting);
  viewerHandle.draw(buildFrame(sample, scene));
  currentTime = sample.time;
  if (!scrubbing) slider.value = String(currentTime);
  slider.setAttribute('aria-valuetext', `${currentTime.toFixed(1)} of ${FILM_DURATION} seconds`);
  clock.value = `${displayTime(currentTime)} / ${displayTime(FILM_DURATION)}`;
  titleText.textContent = sample.title;
  subtitleText.textContent = sample.subtitle;
  title.style.opacity = String(sample.titleOpacity);
  flash.style.opacity = String(sample.flash);
  return sample;
}

function triggerRender(time) {
  const outcome = renderAt(time);
  if (outcome && typeof outcome.then === 'function') {
    outcome.catch(showError);
  }
}

async function openSceneAndDraw(sample, scene) {
  const token = ++switchSequence;
  switchingScene = sample.scene;
  disposeViewer();
  const parts = sample.scene === 'ignition'
    ? scene.parts.filter(part => !['fire', 'smoke'].includes(part.material.tag))
    : scene.parts;
  const rendererOptions = {
    createGpuTimer: exporting ? null : createGpuTimer,
    world: true,
    ground: scene.ground,
    environment: scene.environment,
    shadowBounds: scene.shadowBounds,
    pixelRatio: 1,
    samples,
    hdr: true,
    depth: true,
    memoryBudgetMiB,
  };
  let nextHandle;
  try {
    nextHandle = await createViewerRenderer({
      canvas,
      parts,
      rendererOptions,
      frame: buildFrame(sample, scene),
      feature: `Film scene (${sample.scene})`,
      onCanvasChange: nextCanvas => {
        canvas = nextCanvas;
      },
      onRebuilt: ({ renderer: rebuilt, device: nextDevice }) => {
        if (token !== switchSequence) return;
        renderer = rebuilt;
        device = nextDevice;
        drawSample(sampleFilm(currentTime, { aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight) }), scene);
      },
      onFailed: error => {
        if (token !== switchSequence) return;
        showError(error);
      },
    });
  } catch (error) {
    if (token === switchSequence) switchingScene = null;
    throw error;
  }
  if (token !== switchSequence) {
    nextHandle.dispose();
    return null;
  }
  viewerHandle = nextHandle;
  renderer = viewerHandle.renderer;
  device = viewerHandle.device;
  activeScene = sample.scene;
  switchingScene = null;
  return drawSample(sample, scene);
}

function renderAt(time) {
  const sample = sampleFilm(time, { aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight) });
  const scene = scenes[sample.scene];
  if (activeScene === sample.scene && viewerHandle && !switchingScene) {
    return drawSample(sample, scene);
  }
  return openSceneAndDraw(sample, scene);
}

function setPlaying(value) {
  playing = value;
  playLabel.textContent = playing ? 'Pause' : currentTime >= FILM_DURATION ? 'Play again' : 'Play film';
  playSymbol.textContent = playing ? 'Ⅱ' : '▶';
  playButton.setAttribute('aria-label', playing ? 'Pause film' : 'Play film');
  cancelAnimationFrame(animationFrame);
  animationFrame = 0;
  if (playing && !document.hidden) {
    if (currentTime >= FILM_DURATION) triggerRender(0);
    if (score) {
      audioSeekTarget = currentTime;
      score.currentTime = currentTime;
      score.play().catch(error => {
        if (!playing || error.name === 'AbortError') return;
        document.querySelector('.film-caption').textContent = '⚠ Score unavailable. The 3D film continues.';
      });
    }
    playbackOrigin = performance.now() - currentTime * 1000;
    animationFrame = requestAnimationFrame(advance);
  } else score?.pause();
}

function showError(error) {
  setPlaying(false);
  const notice = document.querySelector('#film-error');
  notice.textContent = `⚠ ${error.message}`;
  notice.hidden = false;
  window.__filmError = error.message;
}

function advance(timestamp) {
  if (!playing || scrubbing || document.hidden) return;
  try {
    if (audioSeekTarget !== null && score && !score.paused && score.readyState >= 2) {
      if (score.seeking || score.currentTime < audioSeekTarget - 0.1) {
        animationFrame = requestAnimationFrame(advance);
        return;
      }
      audioSeekTarget = null;
      playbackOrigin = timestamp - currentTime * 1000;
    }
    const seconds = score && !score.paused && score.readyState >= 2 && !score.seeking ? score.currentTime : (timestamp - playbackOrigin) / 1000;
    if (!switchingScene) triggerRender(Math.max(currentTime, seconds));
    if (currentTime >= FILM_DURATION) setPlaying(false);
    else animationFrame = requestAnimationFrame(advance);
  } catch (error) {
    showError(error);
  }
}

playButton.addEventListener('click', () => {
  if (scrubbing) finishScrub(false);
  setPlaying(!playing);
});
document.querySelector('#film-replay').addEventListener('click', () => {
  finishScrub(false);
  setPlaying(false);
  triggerRender(0);
  setPlaying(true);
});
function beginScrub() {
  if (scrubbing) return;
  resumeAfterScrub = playing;
  scrubbing = true;
  setPlaying(false);
}

function flushSeek() {
  cancelAnimationFrame(seekFrame);
  seekFrame = 0;
  if (pendingSeek === null) return;
  const destination = pendingSeek;
  pendingSeek = null;
  triggerRender(destination);
}

function finishScrub(resume = true) {
  if (!scrubbing) return;
  flushSeek();
  scrubbing = false;
  slider.value = String(currentTime);
  const shouldResume = resume && resumeAfterScrub;
  resumeAfterScrub = false;
  if (shouldResume) setPlaying(true);
}

slider.addEventListener('pointerdown', beginScrub);
slider.addEventListener('input', () => {
  const destination = Number(slider.value);
  beginScrub();
  pendingSeek = destination;
  if (!seekFrame) seekFrame = requestAnimationFrame(flushSeek);
});
slider.addEventListener('change', () => finishScrub());
window.addEventListener('pointerup', () => finishScrub());
window.addEventListener('pointercancel', () => finishScrub(false));
window.addEventListener('blur', () => finishScrub(false));
slider.addEventListener('blur', () => finishScrub(false));
slider.addEventListener('keydown', event => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) beginScrub();
});
slider.addEventListener('keyup', () => finishScrub());
document.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.target.closest('input, button, a')) return;
  event.preventDefault();
  setPlaying(!playing);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    finishScrub(false);
    setPlaying(false);
  }
});
window.addEventListener('resize', () => {
  if (!renderer || exporting) return;
  renderer.resize();
  triggerRender(currentTime);
});
window.addEventListener('pagehide', () => {
  switchSequence++;
  switchingScene = null;
  cancelAnimationFrame(seekFrame);
  seekFrame = 0;
  pendingSeek = null;
  scrubbing = false;
  setPlaying(false);
  disposeViewer();
});

window.__filmReady = false;
window.renderAt = renderAt;
window.__film = {
  scenes,
  get renderer() { return renderer; },
  get device() { return device; },
  sampleFilm,
  renderAt,
  duration: FILM_DURATION,
  score,
  get playing() { return playing; },
  get scrubbing() { return scrubbing; },
  get currentTime() { return currentTime; },
  exporting,
  options: { width, height, samples, memoryBudgetMiB },
};
try {
  // Playback waits for a click for every motion preference, including reduced motion.
  await renderAt(exporting ? 0 : 0.8);
  window.__filmReady = true;
} catch (error) {
  showError(error);
}
