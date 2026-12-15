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

function clothRecipe(extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'grid', segments: 6 }, ...(extra.geometries ?? [])],
    materials: [{ id: 'fabric', color: [0.7, 0.2, 0.2], doubleSided: true }],
    nodes: [{ id: 'flag', geometry: 'sheet', material: 'fabric', translation: [0, 2, 0] }, ...(extra.nodes ?? [])],
    cloth: {
      duration: 1.5,
      wind: [0, 0, 5],
      sheets: [{ node: 'flag', pin: ['top'] }, ...(extra.sheets ?? [])],
    },
    ...(extra.motion ? { motion: extra.motion } : {}),
  };
}

function evaluateMorphPositions(part) {
  const result = Float32Array.from(part.geometry.positions);
  const targets = part.geometry.morphTargets ?? [];
  const weights = part.morph?.weights ?? part.geometry.morphTargetValues ?? [];
  for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
    const weight = weights[targetIndex] ?? 0;
    if (weight === 0) continue;
    const deltas = targets[targetIndex].positions;
    for (let coord = 0; coord < result.length; coord++) {
      result[coord] += weight * deltas[coord];
    }
  }
  return result;
}

function buildRestVertexMap(liveRest, bakedRest) {
  const map = new Int32Array(bakedRest.length / 3);
  for (let bakedVertex = 0; bakedVertex < map.length; bakedVertex++) {
    const bx = bakedRest[bakedVertex * 3];
    const by = bakedRest[bakedVertex * 3 + 1];
    const bz = bakedRest[bakedVertex * 3 + 2];
    let bestIndex = -1;
    let bestDist = Infinity;
    for (let liveVertex = 0; liveVertex < liveRest.length / 3; liveVertex++) {
      const dist = Math.hypot(
        liveRest[liveVertex * 3] - bx,
        liveRest[liveVertex * 3 + 1] - by,
        liveRest[liveVertex * 3 + 2] - bz,
      );
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = liveVertex;
      }
    }
    assert.ok(bestDist < 1e-5, `missing rest vertex match for baked vertex ${bakedVertex} (dist ${bestDist})`);
    map[bakedVertex] = bestIndex;
  }
  return map;
}

function maxMappedVertexDistance(livePositions, bakedPositions, vertexMap) {
  assert.equal(livePositions.length, bakedPositions.length);
  let worst = 0;
  for (let bakedVertex = 0; bakedVertex < vertexMap.length; bakedVertex++) {
    const liveVertex = vertexMap[bakedVertex];
    const distance = Math.hypot(
      livePositions[liveVertex * 3] - bakedPositions[bakedVertex * 3],
      livePositions[liveVertex * 3 + 1] - bakedPositions[bakedVertex * 3 + 1],
      livePositions[liveVertex * 3 + 2] - bakedPositions[bakedVertex * 3 + 2],
    );
    worst = Math.max(worst, distance);
  }
  return worst;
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

test('bake-sim-keys bakes a cloth sheet into mesh bakedMorphs + morph tracks matching live cloth', () => {
  const recipe = clothRecipe({
    nodes: [{ id: 'pole', geometry: 'sheet', material: 'fabric', translation: [-2, 0, 0] }],
    motion: {
      duration: 0.5,
      loop: false,
      tracks: [{
        kind: 'node',
        id: 'pole',
        property: 'rotation',
        interpolation: 'LINEAR',
        keyframes: [{ time: 0, value: [0, 0, 0, 1] }, { time: 0.5, value: [0, 0, 0, 1] }],
      }],
    },
  });
  const liveScene = createAgentScene(recipe);
  const bakedScene = createAgentScene(recipe);
  const checkpointRev = bakedScene.checkpoint();
  const report = applyWithReport(bakedScene, [{
    type: 'operator',
    name: 'bake-sim-keys',
    node: 'flag',
    end: 1.0,
    framesPerSecond: 30,
    tolerance: 0.002,
  }]);

  assert.match(report.results[0].changed, /baked cloth sheet flag/);
  const exported = bakedScene.exportRecipe();
  assert.equal(exported.cloth, undefined, 'last cloth sheet removed');
  const bakedGeom = exported.geometries.find(entry => entry.id === exported.nodes.find(node => node.id === 'flag').geometry);
  assert.equal(bakedGeom.type, 'mesh');
  assert.deepEqual(bakedGeom.base, { type: 'grid', segments: 6 });
  assert.ok(bakedGeom.bakedMorphs.length > 0);
  const morphTracks = exported.motion.tracks.filter(track => track.kind === 'morph');
  assert.equal(morphTracks.length, bakedGeom.bakedMorphs.length);
  assert.ok(morphTracks.every(track => track.property === 'weight' && track.interpolation === 'LINEAR'));
  assert.ok(exported.motion.tracks.some(track => track.id === 'pole' && track.property === 'rotation'), 'existing motion tracks preserved');

  liveScene.sampleMotion(0);
  bakedScene.sampleMotion(0);
  const vertexMap = buildRestVertexMap(
    liveScene.parts.find(part => part.name === 'flag').geometry.positions,
    bakedScene.parts.find(part => part.name === 'flag').geometry.positions,
  );
  for (const time of [0, 0.2, 0.5, 0.8, 1.0]) {
    liveScene.sampleMotion(time);
    bakedScene.sampleMotion(time);
    const livePos = liveScene.parts.find(part => part.name === 'flag').geometry.positions;
    const bakedPos = evaluateMorphPositions(bakedScene.parts.find(part => part.name === 'flag'));
    const error = maxMappedVertexDistance(livePos, bakedPos, vertexMap);
    assert.ok(error <= 0.0025, `cloth morph replay error at t=${time} was ${error}`);
  }

  bakedScene.restore(checkpointRev, { expectedRevision: bakedScene.inspect().revision });
  assert.ok(bakedScene.exportRecipe().cloth, 'restore brings back live cloth');
});

test('bake-sim-keys unshares shared cloth geometry and preserves rest pose before non-zero start', () => {
  const shared = clothRecipe({
    nodes: [{ id: 'flag-b', geometry: 'sheet', material: 'fabric', translation: [3, 2, 0] }],
    sheets: [{ node: 'flag-b', pin: ['top'] }],
  });
  const liveScene = createAgentScene(shared);
  const bakedScene = createAgentScene(shared);
  applyWithReport(bakedScene, [{
    type: 'operator',
    name: 'bake-sim-keys',
    node: 'flag',
    start: 0.4,
    end: 1.0,
    framesPerSecond: 10,
    tolerance: 0.003,
  }]);

  const exported = bakedScene.exportRecipe();
  assert.equal(exported.cloth.sheets.length, 1);
  assert.equal(exported.cloth.sheets[0].node, 'flag-b');
  const flagNode = exported.nodes.find(node => node.id === 'flag');
  const flagBNode = exported.nodes.find(node => node.id === 'flag-b');
  assert.equal(flagBNode.geometry, 'sheet');
  assert.notEqual(flagNode.geometry, 'sheet');

  // Rest pose holds for t < start (0.2 < 0.4), and active window matches live cloth.
  liveScene.sampleMotion(0);
  bakedScene.sampleMotion(0);
  const liveRest = liveScene.parts.find(part => part.name === 'flag').geometry.positions;
  const restAtZero = evaluateMorphPositions(bakedScene.parts.find(part => part.name === 'flag'));
  const vertexMap = buildRestVertexMap(liveRest, restAtZero);
  bakedScene.sampleMotion(0.2);
  const restBeforeStart = evaluateMorphPositions(bakedScene.parts.find(part => part.name === 'flag'));
  assert.deepEqual(Array.from(restBeforeStart), Array.from(restAtZero));

  for (const time of [0.4, 0.7, 1.0]) {
    liveScene.sampleMotion(time);
    bakedScene.sampleMotion(time);
    const livePos = liveScene.parts.find(part => part.name === 'flag').geometry.positions;
    const bakedPos = evaluateMorphPositions(bakedScene.parts.find(part => part.name === 'flag'));
    const error = maxMappedVertexDistance(livePos, bakedPos, vertexMap);
    assert.ok(error <= 0.004, `cloth replay error with start=0.4 at t=${time} was ${error}`);
  }
});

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

  // Also preserve emitter node when referenced by cloth.sheets[].pinTo, motion.constraints, or mirror stack.planeNode.
  const crossRefRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'speck', type: 'box', bevel: 0 },
      { id: 'sheet', type: 'grid', segments: 4 },
      { id: 'mirrored', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'mirror', axis: 'x', planeNode: 'fx' }] },
    ],
    materials: [{ id: 'glow', color: [1, 1, 1] }, { id: 'fabric', doubleSided: true }],
    nodes: [
      { id: 'fx', geometry: 'speck', material: 'glow' },
      { id: 'flag', geometry: 'sheet', material: 'fabric', translation: [0, 2, 0] },
      { id: 'follower', geometry: 'mirrored', material: 'glow', translation: [2, 0, 0] },
    ],
    cloth: { duration: 1, wind: [0, 0, 1], sheets: [{ node: 'flag', pin: ['top'], pinTo: { node: 'fx' } }] },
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
      const ops = [{ type: 'operator', name: 'bake-sim-keys', node: 'flag', end: 0.5, framesPerSecond: 6, tolerance: 0.01 }];
      const recipe = {
        format: 'crucible.scene', schemaVersion: 1,
        geometries: [{ id: 'sheet', type: 'grid', segments: 4 }],
        materials: [{ id: 'm', doubleSided: true }],
        nodes: [{ id: 'flag', geometry: 'sheet', material: 'm' }],
        cloth: { duration: 1, wind: [0, 0, 2], sheets: [{ node: 'flag', pin: ['top'] }] },
      };
      await loadAgentSceneModules(ops);
      await loadAgentSceneModules(recipe);
      const scene = createAgentScene(recipe);
      scene.apply(ops, { expectedRevision: scene.inspect().revision });
      console.log(JSON.stringify({ cloth: Boolean(scene.exportRecipe().cloth), tracks: scene.exportRecipe().motion.tracks.length }));
    `,
  ], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim());
  assert.equal(parsed.cloth, false);
  assert.ok(parsed.tracks > 0);
});
