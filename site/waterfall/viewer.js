import '../../src/site-chrome.js';
import '../../src/site.css';
import './viewer.css';

const start = document.querySelector('#start');
const notice = document.querySelector('#notice');
const video = document.querySelector('video');
const canvas = document.querySelector('canvas');
const controls = document.querySelector('#controls');
let failed = false;

function fallback() {
  failed = true;
  controls.hidden = true;
  start.hidden = true;
  canvas.hidden = true;
  video.hidden = false;
  notice.textContent = 'The simulation needs a compatible WebGPU device. You can still play the video.';
}

async function launch() {
  if (!navigator.gpu) return fallback();
  video.pause();
  start.disabled = true;
  notice.textContent = 'Preparing the water simulation on your GPU...';
  try {
    const { run } = await import('./pond-gpu-view.mjs');
    await run(fallback);
    if (failed) return;
    video.pause();
    video.hidden = true;
    canvas.hidden = false;
    controls.hidden = false;
    start.hidden = true;
    notice.textContent = 'Drag to orbit. Double-click to reset the camera.';
  } catch {
    fallback();
  }
}

if (!navigator.gpu) fallback();
else if (new URLSearchParams(location.search).has('live')) launch();
else start.addEventListener('click', launch, { once: true });
