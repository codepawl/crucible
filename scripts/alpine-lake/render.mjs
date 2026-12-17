// Run from the repository root. Only the movie export needs Chrome and FFmpeg.
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { lowerOwnPriority } from '../machine-lock.mjs';
import { readJpegSize } from '../render-capture-size.mjs';

const directory = 'artifacts/alpine-lake';
const panorama = process.argv.includes('--moraine');
const summit = process.argv.includes('--summit');
const ultra = process.argv.includes('--4k');
if (summit && panorama) throw new Error('Choose either --summit or --moraine.');
const rock = process.argv.includes('--rock-8k');
if (rock && panorama) throw new Error('Choose either --rock-8k for 3D terrain or --moraine for the panorama.');
const mode = summit ? 'summit' : panorama ? 'moraine' : rock ? 'rock-8k' : 'lake';
const output = directory + '/' + mode + (ultra ? '-4k' : '');

const viewer = output + '.html';
function loadPlate(name) {
  const path = directory + '/' + name + '.jpg';
  const largeRock = name.endsWith('_8k');
  const limit = largeRock ? 64 : 16;
  if (!existsSync(path))
    throw new Error('Save ' + path + ' before rendering. See docs/alpine-lake.md for the local maps.');
  if (statSync(path).size > limit * 1000000) throw new Error('Use a JPEG under ' + limit + ' MB for ' + path);
  const bytes = readFileSync(path);
  if (largeRock || summit) {
    let dimensions;
    try {
      dimensions = readJpegSize(bytes);
    } catch (cause) {
      throw new Error('Supply a valid ' + (largeRock ? '8K' : '2K') + ' JPEG for ' + path, { cause });
    }
    const expected = largeRock ? 8192 : 2048;
    if (dimensions.width !== expected || dimensions.height !== expected) {
      throw new Error('Supply an image measuring ' + expected + ' by ' + expected + ' pixels for ' + path);
    }
  }
  return 'data:image/jpeg;base64,' + bytes.toString('base64');
}
const sources = summit
  ? ['rock_face_03_diff_8k', 'ganges_river_pebbles', 'american_walnut_veneer', 'rock_face_03_nor_gl_8k'].map(loadPlate)
  : panorama
    ? ['moraine', 'ganges_river_pebbles', 'american_walnut_veneer'].map(loadPlate)
    : rock
      ? ['rock_face_03_diff_8k', 'rock_face_03_nor_gl_8k'].map(loadPlate)
      : [];
const credit =
  'Moraine Lake panorama by Adam Bishop, https://commons.wikimedia.org/wiki/File:Moraine_Lake_panorama.jpg. Cropped, graded and reflected in animated water. Film under CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/ . Textures from Poly Haven (CC0).';

const bundle = await build({
  entryPoints: [summit ? 'scripts/alpine-lake/summit.js' : 'scripts/alpine-lake/lake.js'],
  bundle: true,
  write: false,
  minify: true,
});
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Alpine lake • Crucible</title>
<style>
body{margin:0;background:#071212;color:#dfede6;font:15px system-ui;display:grid;place-content:center;height:100vh}
canvas{width:min(100vw,140vh);display:block}
small{max-width:min(94vw,135vh);padding:0 12px;color:#a4bbb8}footer{display:flex;align-items:center;gap:16px;padding:14px}
input{flex:1;accent-color:#72c9b7}
button{color:inherit;background:#1a3938;border:0;padding:9px 16px;border-radius:6px;cursor:pointer}
</style>
<canvas width="${ultra ? 3840 : 1920}" height="${ultra ? 2160 : 1080}"></canvas>
<footer><button disabled>Pause</button><input disabled aria-label="Time" type=range min=0 max=24.999 step=.001 value=0><output>Loading…</output><button disabled>Fullscreen</button></footer>
<small role="alert"></small>
${panorama ? '<small>' + credit + '</small>' : ''}
<script>window.sources=${JSON.stringify(sources)};</script>
<script>${bundle.outputFiles[0].text}</script>
<script>
const [play,full]=document.querySelectorAll('button')
const slider=document.querySelector('input')
let running=true
let last=performance.now()
let clock=0
function paint(){
 window.draw(clock,true)
 slider.value=clock
 document.querySelector('output').textContent=clock.toFixed(1)+' / 25 s'
}
function show(now){
 if(running){
   clock=(clock+(now-last)/1000)%25
   paint()
 }
 last=now
 requestAnimationFrame(show)
}
play.onclick=()=>{
 running=!running
 play.textContent=running?'Pause':'Play'
}
slider.oninput=()=>{
 clock=+slider.value
 paint()
}
full.onclick=()=>document.querySelector('canvas').requestFullscreen()
if(location.hash!=='#export'){
 window.ready.then(()=>{
  play.disabled=false
  slider.disabled=false
  full.disabled=false
  last=performance.now()
  requestAnimationFrame(show)
 }).catch(error=>{
  document.querySelector('output').textContent='Load failed'
  document.querySelector('[role=alert]').textContent=error.message+' Check the images or use the default lake viewer.'
 })
}
</script></html>`;
mkdirSync(directory, { recursive: true });
writeFileSync(viewer, html);
console.log(viewer);

async function exportMovie(page) {
  const fps = 60;
  const encoder = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-c:v',
      'mjpeg',
      '-i',
      '-',
      '-vf',
      'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
      '-c:v',
      'libx264',
      '-threads',
      '6',
      '-preset',
      'fast',
      '-crf',
      '16',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-movflags',
      '+faststart',
      ...(panorama ? ['-metadata', 'comment=' + credit] : []),
      output + '.mp4',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  const finished = new Promise((resolve) => encoder.once('close', resolve));
  let failure;
  encoder.stdin.on('error', (error) => {
    failure = error;
  });
  encoder.on('error', (error) => {
    failure = error;
  });
  try {
    for (let i = 0; i < 25 * fps; i++) {
      if (failure) throw failure;
      const frame = await page.evaluate((time) => window.draw(time), i / fps);
      await new Promise((resolve, reject) =>
        encoder.stdin.write(Buffer.from(frame, 'base64'), (error) => (error ? reject(error) : resolve())),
      );
      if (i % fps === 0) console.log(i / fps, 's');
    }
  } finally {
    encoder.stdin.end();
    const code = await finished;
    if (code !== 0) throw failure ?? new Error('Could not encode the lake movie. Check FFmpeg and libx264.');
  }
}
if (process.argv.includes('--movie')) {
  lowerOwnPriority();
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu'] });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error(error.message));
    await page.goto(pathToFileURL(viewer).href + '#export');
    await page.evaluate(() => window.ready);
    await exportMovie(page);
  } finally {
    await browser.close();
  }
}
