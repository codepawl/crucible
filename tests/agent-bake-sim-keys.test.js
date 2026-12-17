import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createAgentScene, describeApplication } from '../src/agent-scene.js';
import { normalizeBakedMorphs } from '../src/mesh-shape-keys.js';

function applyWithReport(scene, operations) {
  const before = scene.exportRecipe();
  scene.apply(operations, { expectedRevision: scene.inspect().revision });
  return describeApplication(before, scene.exportRecipe(), operations);
}

function emitterRecipe(systemOverrides = {}, extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'speck', type: 'box', bevel: 0 }, ...(extra.geometries ?? [])],
    materials: [{ id: 'glow', color: [0.9, 0.5, 0.1] }, ...(extra.materials ?? [])],
    nodes: [{ id: 'fx', geometry: 'speck', material: 'glow' }, ...(extra.nodes ?? [])],
    particles: {
      gravity: [0, -4, 0],
      systems: [{
        node: 'fx',
        seed: 7,
        count: 5,
        rate: 4,
        start: 0.2,
        lifetime: 0.6,
        speed: 3,
        size: 0.25,
        spread: 35,
        drag: 0.4,
        floor: 0,
        ...systemOverrides,
      }, ...(extra.systems ?? [])],
    },
    ...(extra.camera ? { camera: extra.camera } : {}),
    ...(extra.motion ? { motion: extra.motion } : {}),
    ...(extra.environment ? { environment: extra.environment } : {}),
  };
}

function partCentroid(positions, startVertex, vertexCount) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let vertex = startVertex; vertex < startVertex + vertexCount; vertex++) {
    x += positions[vertex * 3];
    y += positions[vertex * 3 + 1];
    z += positions[vertex * 3 + 2];
  }
  return [x / vertexCount, y / vertexCount, z / vertexCount];
}

function matrixTranslation(matrix) {
  return [matrix[12], matrix[13], matrix[14]];
}

function matrixScale(matrix) {
  return [
    Math.hypot(matrix[0], matrix[1], matrix[2]),
    Math.hypot(matrix[4], matrix[5], matrix[6]),
    Math.hypot(matrix[8], matrix[9], matrix[10]),
  ];
}

test('bake-sim-keys bakes emitter particles with children, influence, instances and visibility STEP tracks', () => {
  const recipe = emitterRecipe(
    {
      count: 4,
      rate: 4,
      start: 0.2,
      lifetime: 0.5,
      instances: ['tmpl-box', 'tmpl-plane'],
      orient: 'billboard',
      children: { mode: 'simple', count: 2, radius: 0.25, seed: 5 },
      influence: { size: { add: [1.5, 0] }, seed: 5 },
    },
    {
      geometries: [{ id: 'card', type: 'plane' }],
      nodes: [
        { id: 'tmpl-box', geometry: 'speck', material: 'glow', visible: false },
        { id: 'tmpl-plane', geometry: 'card', material: 'glow', visible: false },
      ],
      camera: { eye: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0] },
    },
  );
  const liveScene = createAgentScene(recipe);
  const bakedScene = createAgentScene(recipe);
  const checkpointRev = bakedScene.checkpoint();
  const report = applyWithReport(bakedScene, [{
    type: 'operator',
    name: 'bake-sim-keys',
    node: 'fx',
    end: 1.0,
    framesPerSecond: 10,
    tolerance: 0.001,
  }]);

  assert.match(report.results[0].changed, /keyframed nodes/);
  const exported = bakedScene.exportRecipe();
  assert.equal(exported.particles, undefined);
  assert.equal(exported.nodes.some(node => node.id === 'fx'), false);
  const bakedNodes = exported.nodes.filter(node => node.id.startsWith('fx-p'));
  assert.equal(bakedNodes.length, 12, '4 parents + 8 children = 12 baked nodes');

  const visibleTracks = exported.motion.tracks.filter(track => track.property === 'visible');
  assert.equal(visibleTracks.length, 12);
  assert.ok(visibleTracks.every(track => track.interpolation === 'STEP'));

  // Before start (t = 0.0): every particle is unborn and marked invisible with MIN_SCALE >= 1e-4.
  bakedScene.sampleMotion(0);
  for (let index = 0; index < 12; index++) {
    const part = bakedScene.parts.find(entry => entry.name === `fx-p${index}`);
    assert.equal(part.visibility.visible, false);
    const scale = matrixScale(part.matrix);
    assert.ok(scale[0] >= 0.99e-4 && scale[1] >= 0.99e-4 && scale[2] >= 0.99e-4);
  }

  // At t = 0.6: parents born at 0.0..0.45 with lifetime 0.5: parent 0 (born 0.2, alive until 0.7) is alive!
  liveScene.sampleMotion(0.6);
  bakedScene.sampleMotion(0.6);
  const bakedParent0 = bakedScene.parts.find(entry => entry.name === 'fx-p0');
  const bakedParent1 = bakedScene.parts.find(entry => entry.name === 'fx-p1');
  assert.equal(bakedParent0.visibility.visible, true);
  assert.equal(bakedParent1.visibility.visible, true);

  // Verify live part vertex centroid of parent 0 matches baked fx-p0 translation closely.
  const livePart = liveScene.parts.find(entry => entry.name === 'fx');
  const p0Pos = matrixTranslation(bakedParent0.matrix);
  const p1Pos = matrixTranslation(bakedParent1.matrix);
  // Alive parents are written first in buildEmitterSetMesh; at t=0.6 particle 0 (born 0.2) and 1 (born 0.45) are alive.
  const firstTemplateVerts = livePart.geometry.positions.length > 0 ? bakedParent0.geometry.positions.length / 3 : 0;
  assert.ok(firstTemplateVerts > 0);
  const liveFirstPos = partCentroid(livePart.geometry.positions, 0, firstTemplateVerts);
  const posError = Math.hypot(liveFirstPos[0] - p0Pos[0], liveFirstPos[1] - p0Pos[1], liveFirstPos[2] - p0Pos[2]);
  assert.ok(posError < 0.01, `baked parent 0 translation ${p0Pos} vs live centroid ${liveFirstPos}`);
  assert.notDeepEqual(p0Pos, p1Pos);
});

test('bake-sim-keys keeps referenced emitter node hidden and enforces MAX_TRACKS, collisions and morph limits', () => {
  // Referenced node stays visible: false when referenced by another node parent.
  const refRecipe = emitterRecipe(
    { count: 2, start: 0 },
    { nodes: [{ id: 'marker', geometry: 'speck', material: 'glow', parent: 'fx' }] },
  );
  delete refRecipe.particles.systems[0].rate;
  const refScene = createAgentScene(refRecipe);
  applyWithReport(refScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5, framesPerSecond: 10, tolerance: 0.01 }]);
  const kept = refScene.exportRecipe().nodes.find(node => node.id === 'fx');
  assert.equal(kept.visible, false);

  // Also preserve emitter node when referenced by motion.constraints or mirror stack.planeNode.
  const crossRefRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'speck', type: 'box', bevel: 0 },
      { id: 'mirrored', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'mirror', axis: 'x', planeNode: 'fx' }] },
    ],
    materials: [{ id: 'glow', color: [1, 1, 1] }],
    nodes: [
      { id: 'fx', geometry: 'speck', material: 'glow' },
      { id: 'follower', geometry: 'mirrored', material: 'glow', translation: [2, 0, 0] },
    ],
    motion: { duration: 1, tracks: [], constraints: [{ type: 'track_to', node: 'follower', target: 'fx' }] },
    particles: { systems: [{ node: 'fx', seed: 1, count: 2, lifetime: 0.8, speed: 1, size: 0.1 }] },
  };
  const crossRefScene = createAgentScene(crossRefRecipe);
  applyWithReport(crossRefScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5, framesPerSecond: 10, tolerance: 0.01 }]);
  assert.equal(crossRefScene.exportRecipe().nodes.find(node => node.id === 'fx').visible, false);

  // Baked instances inherit systemNode.material rather than template node material.
  const matRecipe = emitterRecipe(
    { count: 2, instances: ['tmpl-other'] },
    {
      materials: [{ id: 'other-mat', color: [0, 0, 1] }],
      nodes: [{ id: 'tmpl-other', geometry: 'speck', material: 'other-mat', visible: false }],
    },
  );
  const matScene = createAgentScene(matRecipe);
  applyWithReport(matScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5, framesPerSecond: 10, tolerance: 0.01 }]);
  assert.ok(matScene.exportRecipe().nodes.filter(node => node.id.startsWith('fx-p')).every(node => node.material === 'glow'));

  // Emitter bake with non-zero start keeps particles hidden for t < start even if alive at start.
  const delayedRecipe = emitterRecipe({ count: 2, start: 0, lifetime: 1.0 });
  delete delayedRecipe.particles.systems[0].rate;
  const delayedScene = createAgentScene(delayedRecipe);
  applyWithReport(delayedScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', start: 0.4, end: 0.8, framesPerSecond: 10, tolerance: 0.01 }]);
  delayedScene.sampleMotion(0);
  assert.equal(delayedScene.parts.find(part => part.name === 'fx-p0').visibility.visible, false);
  delayedScene.sampleMotion(0.2);
  assert.equal(delayedScene.parts.find(part => part.name === 'fx-p0').visibility.visible, false);
  delayedScene.sampleMotion(0.4);
  assert.equal(delayedScene.parts.find(part => part.name === 'fx-p0').visibility.visible, true);

  // Upfront MAX_TRACKS (128) check rejects > 32 particles (33 * 4 = 132 > 128).
  const overTracks = createAgentScene(emitterRecipe({ count: 33 }));
  assert.throws(
    () => applyWithReport(overTracks, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5 }]),
    error => error instanceof RangeError && /128 scene motion tracks/.test(error.message),
  );

  // Node ID clash (`fx-p0` already exists).
  const clashing = createAgentScene(emitterRecipe({ count: 2 }, { nodes: [{ id: 'fx-p0', geometry: 'speck', material: 'glow' }] }));
  assert.throws(
    () => applyWithReport(clashing, [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5 }]),
    /fx-p0 already exists/,
  );

  // Non-emitter system and missing node fail cleanly.
  const beamScene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'card', type: 'plane' }],
    materials: [{ id: 'glow', color: [1, 1, 1] }],
    nodes: [
      { id: 'beam-node', geometry: 'card', material: 'glow' },
      { id: 'a', geometry: 'card', material: 'glow' },
      { id: 'b', geometry: 'card', material: 'glow', translation: [2, 0, 0] },
    ],
    particles: { systems: [{ type: 'beam', node: 'beam-node', from: 'a', to: 'b' }] },
  });
  assert.throws(() => applyWithReport(beamScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'beam-node' }]), /cannot be baked to keys/);
  assert.throws(() => applyWithReport(beamScene, [{ type: 'operator', name: 'bake-sim-keys', node: 'missing' }]), /existing node/);

  // bakedMorphs schema & validation checks.
  assert.throws(() => normalizeBakedMorphs('bad'), /array/);
  assert.throws(() => normalizeBakedMorphs([{ name: 'm0', deltas: [0, 0] }]), /flat array/);
  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{
      id: 'cube',
      type: 'mesh',
      base: { type: 'box', bevel: 0 },
      bakedMorphs: [{ name: 'm0', deltas: [0, 0, 0] }],
    }],
    materials: [{ id: 'm' }],
    nodes: [{ id: 'n', geometry: 'cube', material: 'm' }],
  }), /24 render vertices/);
  const collidingRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{
      id: 'cube',
      type: 'mesh',
      base: { type: 'box', bevel: 0 },
      shapeKeys: [{ name: 'dup', edits: [{ op: 'translate', offset: [0, 0.1, 0] }] }],
      bakedMorphs: [{ name: 'dup', deltas: new Array(24 * 3).fill(0) }],
    }],
    materials: [{ id: 'm' }],
    nodes: [{ id: 'n', geometry: 'cube', material: 'm' }],
  };
  assert.throws(() => createAgentScene(collidingRecipe), /used in both shapeKeys and bakedMorphs/);
});

test('loadAgentSceneModules detects and loads modules required by bake-sim-keys on demand', () => {
  const result = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `
      import { createAgentScene, loadAgentSceneModules } from './src/agent-scene.js';
      const ops = [{ type: 'operator', name: 'bake-sim-keys', node: 'fx', end: 0.5, framesPerSecond: 6, tolerance: 0.01 }];
      const recipe = {
        format: 'crucible.scene', schemaVersion: 1,
        geometries: [{ id: 'speck', type: 'box', bevel: 0 }],
        materials: [{ id: 'm' }],
        nodes: [{ id: 'fx', geometry: 'speck', material: 'm' }],
        particles: { systems: [{ node: 'fx', seed: 1, count: 2, lifetime: 0.8, speed: 1, size: 0.1 }] },
      };
      await loadAgentSceneModules(ops);
      await loadAgentSceneModules(recipe);
      const scene = createAgentScene(recipe);
      scene.apply(ops, { expectedRevision: scene.inspect().revision });
      console.log(JSON.stringify({ particles: Boolean(scene.exportRecipe().particles), tracks: scene.exportRecipe().motion.tracks.length }));
    `,
  ], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim());
  assert.equal(parsed.particles, false);
  assert.ok(parsed.tracks > 0);
});
