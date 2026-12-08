import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { SHADING_MODES, WORKSPACE_DEFAULT_SHADING, chooseViewportLook, createViewportShading, workspaceShadingIsLocked } from '../src/studio-workspace-viewport.js';

const RECIPE = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box' }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'overcast', lightDirection: [-2, 5, 3], fogDensity: 0.05, volumeFog: { density: 0.3 } },
  effects: { bloom: { strength: 1 }, vignette: 0.4 },
};

function frameInput(scene, shadingMode, drawingTheShot = false) {
  return { shadingMode, drawingTheShot, environment: scene.environment, effects: scene.effects, scene };
}

test('each workspace opens in its own mode and Export is locked to Rendered', () => {
  const shading = createViewportShading();
  assert.deepEqual(Object.fromEntries(['build', 'look', 'animate', 'export'].map(id => [id, shading.modeFor(id)])), { build: 'solid', look: 'rendered', animate: 'rendered', export: 'rendered' });
  assert.deepEqual(WORKSPACE_DEFAULT_SHADING, { build: 'solid', look: 'rendered', animate: 'rendered', export: 'rendered' });
  assert.equal(workspaceShadingIsLocked('export'), true);
  assert.throws(() => shading.select('export', 'solid'), /draws the saved shot/);
});

test('a choice is kept per workspace and an unknown mode says what to pass', () => {
  let frames = 0;
  const shading = createViewportShading({ requestFrame: () => { frames += 1; } });
  shading.select('build', 'material');
  shading.select('look', 'wireframe');
  assert.equal(shading.modeFor('build'), 'material');
  assert.equal(shading.modeFor('look'), 'wireframe');
  assert.equal(shading.modeFor('animate'), 'rendered');
  assert.equal(frames, 2);
  assert.throws(() => shading.select('build', 'toon'), /Use one of wireframe, solid, material, rendered/);
  assert.deepEqual(SHADING_MODES.map(mode => mode.id), ['wireframe', 'solid', 'material', 'rendered']);
});

test('Solid drops shadows, fog, effects and post passes and leaves the scene untouched', () => {
  const scene = createAgentScene(RECIPE);
  const revisionBefore = scene.revision;
  for (const mode of ['solid', 'wireframe']) {
    const plain = chooseViewportLook(frameInput(scene, mode));
    assert.equal(plain.shadowsVisible, false, mode);
    assert.equal(plain.environment.fogDensity, 0, mode);
    assert.equal(plain.environment.volumeFog, undefined, mode);
    assert.equal(plain.environment.setup, 'studio', mode);
    assert.equal(plain.effects.bloom.strength, 0, mode);
    assert.deepEqual(plain.passScene.postPasses, [], mode);
  }
  assert.equal(scene.environment.fogDensity, 0.05);
  assert.equal(scene.effects.bloom.strength, 1);
  assert.equal(scene.revision, revisionBefore);
});

test('Material lights the scene materials with the studio setup and drops shadows, fog, effects and passes', () => {
  const scene = createAgentScene(RECIPE);
  const material = chooseViewportLook(frameInput(scene, 'material'));
  assert.equal(material.shadowsVisible, false);
  assert.equal(material.environment.setup, 'studio');
  assert.equal(material.environment.environmentIntensity, 1);
  assert.equal(material.environment.fogDensity, 0);
  assert.equal(material.environment.volumeFog, undefined);
  assert.equal(material.effects.vignette, 0);
  assert.deepEqual(material.passScene.postPasses, []);
  assert.equal(scene.environment.setup, 'overcast');
});

test('Rendered keeps the full look', () => {
  const scene = createAgentScene(RECIPE);
  const input = frameInput(scene, 'rendered');
  const full = chooseViewportLook(input);
  assert.equal(full.shadowsVisible, true);
  assert.equal(full.environment, input.environment);
  assert.equal(full.effects, input.effects);
  assert.equal(full.passScene, scene);
});

test('a saved still keeps the full look in every mode', () => {
  const scene = createAgentScene(RECIPE);
  for (const mode of SHADING_MODES.map(candidate => candidate.id)) {
    const input = frameInput(scene, mode, true);
    const still = chooseViewportLook(input);
    assert.equal(still.shadowsVisible, true, mode);
    assert.equal(still.environment, input.environment, mode);
    assert.equal(still.effects, input.effects, mode);
  }
  assert.throws(() => chooseViewportLook(frameInput(scene, 'toon')), /Unknown viewport shading "toon"/);
});

test('Wireframe draws the plain frame, then its edges once the code is loaded, and a renderer that refuses keeps the plain frame', async () => {
  const calls = [];
  const renderer = {};
  const shading = createViewportShading({
    loadWireframe: async () => ({ drawSceneEdges: () => calls.push('edges') }),
  });
  const drawEdges = support => support.drawSceneEdges(renderer);
  shading.drawFrame('wireframe', () => calls.push('frame'), drawEdges);
  assert.deepEqual(calls, ['frame'], 'the first frame has no edges while the code loads');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shading.wireframeState(), 'ready');
  shading.drawFrame('wireframe', () => calls.push('frame'), drawEdges);
  assert.deepEqual(calls.slice(1), ['frame', 'edges']);
  shading.drawFrame('solid', () => calls.push('solid'), drawEdges);
  assert.equal(calls.at(-1), 'solid', 'other modes never draw edges');

  const refusing = createViewportShading({ loadWireframe: async () => ({ drawSceneEdges: () => { throw new Error('no context'); } }) });
  refusing.drawFrame('wireframe', () => {}, drawEdges);
  await new Promise(resolve => setImmediate(resolve));
  const refusedFrames = [];
  refusing.drawFrame('wireframe', () => refusedFrames.push('frame'), drawEdges);
  assert.equal(refusing.wireframeState(), 'failed');
  assert.deepEqual(refusedFrames, ['frame']);
});
