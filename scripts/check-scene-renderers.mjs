// Run after build:lib on a GPU host with Chrome and ffmpeg. Each case uses the same MP4 path as an MCP job.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { createAgentRuntime } from './agent-runtime.mjs';

const root = 'artifacts/scene-qa';
await mkdir(root, { recursive: true });
const directory = await realpath(root);
const assets = join(directory, 'assets');
const jobs = join(directory, 'jobs');
await mkdir(assets, { recursive: true });
await mkdir(jobs, { recursive: true });
await loadAllAgentSceneModules();

const control = {
  format: 'crucible.scene', schemaVersion: 2,
  geometries: [{ id: 'body', type: 'box', bevel: 0, subdivisions: 4 }],
  materials: [{ id: 'paint', color: [0.12, 0.42, 0.8], roughness: 0.32, metallic: 0 }],
  nodes: [{ id: 'block', material: 'paint', geometry: 'body' }],
  camera: { eye: [1.8, 1.4, 2.8], target: [0, 0, 0], fov: 36 },
  environment: {
    world: true, lightDirection: [0.4, 1, 0.6], keyColor: [2.6, 2.46, 2.26],
    ambientIntensity: 0.28, fillIntensity: 0.26,
    skyTop: [0.025, 0.04, 0.06], skyBottom: [0.068, 0.09, 0.135],
  },
};
const glb = exportGlb(createAgentScene(control).parts);
await writeFile(join(assets, 'block.glb'), new Uint8Array(glb));
const placed = { ...control, materials: [], geometries: [], nodes: [{ id: 'model', asset: { name: 'block.glb' } }] };
const morph = structuredClone(control);
morph.geometries = [{ id: 'body', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 4 },
  shapeKeys: [{ name: 'lift', offsets: [{ select: { tag: 'top' }, offset: [0, 0.25, 0] }] }] }];
morph.motion = { duration: 1, tracks: [{ kind: 'morph', id: 'lift', property: 'weight',
  keyframes: [{ time: 0, value: 0 }, { time: 0.5, value: 1 }, { time: 1, value: 0 }] }] };
const specular = structuredClone(control);
specular.materials[0].specular = 0.4;
const anisotropy = structuredClone(control);
anisotropy.materials[0].anisotropy = 0.4;
const cases = { control, glb: placed, morph, specular, anisotropy };
const settings = { kind: 'video', width: 320, height: 180, fps: 12, duration: 1, encoder: 'cpu' };

async function waitForJob(runtime, jobId) {
  const deadline = performance.now() + 90000;
  while (performance.now() < deadline) {
    const status = await runtime.jobStatus({ jobId });
    if (status.state === 'completed') return runtime.jobResult({ jobId });
    if (['failed', 'cancelled', 'interrupted'].includes(status.state)) throw new Error(JSON.stringify(status.error ?? status.state));
    await delay(300);
  }
  throw new Error('The render job did not finish within 90 seconds.');
}

async function render(runtime, renderer, name, recipe) {
  const { sessionId, revision } = await runtime.create({ recipe: structuredClone(recipe) });
  const preview = await runtime.look({ sessionId, width: settings.width, height: settings.height });
  const input = recipe.motion ? { ...settings, motion: { start: 0 } } : settings;
  const { jobId } = await runtime.submitJob({ sessionId, expectedRevision: revision, settings: input });
  const { artifacts, metrics } = await waitForJob(runtime, jobId);
  const path = join(directory, name + '-' + renderer);
  await copyFile(artifacts[0].path, path + '.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path + '.mp4', '-vf', 'select=eq(n\\,6)', '-frames:v', '1', path + '.png']);
  await runtime.releaseJob({ jobId });
  await runtime.dispose({ sessionId });
  const result = { name, requested: renderer, settings: input, preview: preview.metadata.renderer,
    renderer: metrics.renderer, rendererFallback: metrics.rendererFallback ?? null,
    renderSeconds: metrics.renderSeconds, captureSeconds: metrics.captureSeconds, encoder: metrics.videoEncoder };
  console.log(JSON.stringify(result));
  return result;
}

const results = [];
for (const renderer of ['auto', 'webgl2']) {
  const runtime = createAgentRuntime({ backend: 'gpu', renderer, assets, jobs });
  try {
    for (const [name, recipe] of Object.entries(cases)) {
      results.push(await render(runtime, renderer, name, recipe));
      await writeFile(join(directory, 'metrics.json'), JSON.stringify(results, null, 2));
    }
  } finally {
    await runtime.close();
  }
}
for (const row of results) {
  const expected = row.requested === 'auto' && row.name !== 'anisotropy' ? 'webgpu' : 'webgl2';
  assert.equal(row.preview, expected, JSON.stringify(row));
  assert.equal(row.renderer, expected, JSON.stringify(row));
  assert.equal(row.encoder, 'libx264');
  if (row.name === 'anisotropy' && row.requested === 'auto') assert.match(row.rendererFallback, /anisotropy/);
  else assert.equal(row.rendererFallback, null);
}
