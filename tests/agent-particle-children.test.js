import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { bakeAgentParticles, normalizeAgentParticles } from '../src/agent-particles.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';
import { OPERATOR_CAPABILITIES } from '../src/agent-operators.js';

function baseParticleRecipe(systemOverrides = {}, extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }, ...(extra.geometries ?? [])],
    materials: [{ id: 'mat', color: [0.8, 0.4, 0.2] }, ...(extra.materials ?? [])],
    nodes: [{ id: 'emitter-node', parent: null, geometry: 'box', material: 'mat' }, ...(extra.nodes ?? [])],
    particles: {
      gravity: [0, 0, 0],
      systems: [{
        node: 'emitter-node',
        seed: 11,
        count: 4,
        lifetime: 2,
        speed: 2,
        size: 0.2,
        spread: 60,
        direction: [0, 1, 0],
        ...systemOverrides,
      }, ...(extra.systems ?? [])],
    },
    ...(extra.camera ? { camera: extra.camera } : {}),
    ...(extra.motion ? { motion: extra.motion } : {}),
  };
}

function particleVertices(recipe, time) {
  const scene = createAgentScene(recipe);
  scene.sampleMotion(time);
  return scene.parts.find(part => part.name === 'emitter-node').geometry.positions;
}

function itemCenter(positions, itemIndex, verticesPerItem) {
  const start = itemIndex * verticesPerItem * 3;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let vertex = 0; vertex < verticesPerItem; vertex++) {
    x += positions[start + vertex * 3];
    y += positions[start + vertex * 3 + 1];
    z += positions[start + vertex * 3 + 2];
  }
  return [x / verticesPerItem, y / verticesPerItem, z / verticesPerItem];
}

test('capabilities list emitter children, influence and bake-sim-keys', () => {
  assert.match(AGENT_SCENE_CAPABILITIES.particles.emitter, /children \{ mode simple\|interpolated/);
  assert.match(AGENT_SCENE_CAPABILITIES.particles.emitter, /influence \{ density, size, velocity/);
  assert.match(AGENT_SCENE_CAPABILITIES.particles.emitter, /stop \(an absolute time in seconds/);
  assert.ok(typeof OPERATOR_CAPABILITIES['bake-sim-keys'] === 'string');
  assert.match(OPERATOR_CAPABILITIES['bake-sim-keys'], /cloth sheet/);
});

test('simple emitter children scatter within radius and roundness deterministically', () => {
  const radius = 0.4;
  const roundness = 0.5;
  const recipe = baseParticleRecipe({
    children: { mode: 'simple', count: 3, radius, roundness, seed: 7 },
  });
  const sceneA = createAgentScene(recipe);
  const sceneB = createAgentScene(recipe);
  sceneA.sampleMotion(0.5);
  sceneA.sampleMotion(1.0);
  sceneA.sampleMotion(0.5);
  sceneB.sampleMotion(0.5);

  const posA = sceneA.parts[0].geometry.positions;
  const posB = sceneB.parts[0].geometry.positions;
  assert.deepEqual(Array.from(posA), Array.from(posB), 'same seed and time produce identical bytes even after seek');

  // 4 parents + 4 * 3 children = 16 boxes, 24 vertices each.
  assert.equal(posA.length / 3, 16 * 24);
  const parentCenters = Array.from({ length: 4 }, (_, parent) => itemCenter(posA, parent, 24));
  for (let parent = 0; parent < 4; parent++) {
    for (let child = 0; child < 3; child++) {
      const childCenter = itemCenter(posA, 4 + parent * 3 + child, 24);
      const dx = childCenter[0] - parentCenters[parent][0];
      const dy = childCenter[1] - parentCenters[parent][1];
      const dz = childCenter[2] - parentCenters[parent][2];
      const radial = Math.hypot(dx, dy / roundness, dz);
      assert.ok(radial <= radius + 1e-5, `child (${parent},${child}) exceeded scaled radius: ${radial}`);
    }
  }

  // Raising children.count keeps earlier children at identical coordinates.
  const more = baseParticleRecipe({
    children: { mode: 'simple', count: 5, radius, roundness, seed: 7 },
  });
  const posMore = particleVertices(more, 0.5);
  assert.equal(posMore.length / 3, 24 * 24);
  for (let parent = 0; parent < 4; parent++) {
    for (let child = 0; child < 3; child++) {
      assert.deepEqual(itemCenter(posMore, 4 + parent * 5 + child, 24), itemCenter(posA, 4 + parent * 3 + child, 24));
    }
  }
});

test('interpolated children blend alive parents and fall back to simple when fewer than 2 are alive', () => {
  const recipe = baseParticleRecipe({
    count: 5,
    size: [0.1, 0.5],
    emitter: { shape: 'box', halfExtents: [2, 0.1, 2] },
    children: { mode: 'interpolated', count: 4, neighbors: 3, seed: 19 },
  });
  const positions = particleVertices(recipe, 0.5);
  assert.equal(positions.length / 3, 25 * 24);
  const parentCenters = Array.from({ length: 5 }, (_, parent) => itemCenter(positions, parent, 24));
  const minBound = [0, 1, 2].map(axis => Math.min(...parentCenters.map(center => center[axis])));
  const maxBound = [0, 1, 2].map(axis => Math.max(...parentCenters.map(center => center[axis])));
  for (let item = 5; item < 25; item++) {
    const center = itemCenter(positions, item, 24);
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(center[axis] >= minBound[axis] - 1e-4 && center[axis] <= maxBound[axis] + 1e-4, `interpolated child outside parent bounds on axis ${axis}`);
    }
  }

  // Staggered rate with only 1 alive parent at t = 0.2 falls back to simple mode without throwing.
  const staggered = baseParticleRecipe({
    count: 2,
    rate: 1,
    start: 0,
    lifetime: 2,
    children: { mode: 'interpolated', count: 2, radius: 0.25, seed: 5 },
  });
  const earlyPositions = particleVertices(staggered, 0.2);
  assert.equal(earlyPositions.length / 3, 3 * 24);
});

test('children work with instances, billboard camera tracking, and opacity fade', () => {
  const recipe = baseParticleRecipe(
    {
      count: 3,
      instances: ['card-a', 'card-b'],
      orient: 'billboard',
      color: [[1, 0, 0], [0, 0, 1]],
      alpha: [1, 0.2],
      fade: 'opacity',
      children: { mode: 'simple', count: 2, radius: 0.3, seed: 3 },
    },
    {
      geometries: [{ id: 'card', type: 'plane' }],
      materials: [{ id: 'blend-mat', color: [1, 1, 1], alphaMode: 'blend' }],
      nodes: [
        { id: 'card-a', geometry: 'card', material: 'blend-mat', visible: false },
        { id: 'card-b', geometry: 'card', material: 'blend-mat', visible: false },
      ],
      camera: { eye: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0] },
      motion: {
        duration: 2,
        tracks: [{
          kind: 'camera',
          property: 'eye',
          interpolation: 'LINEAR',
          keyframes: [{ time: 0, value: [0, 1, 6] }, { time: 2, value: [6, 1, 0] }],
        }],
      },
    },
  );
  // Make the system node use blend-mat so fade: 'opacity' succeeds.
  recipe.nodes[0].material = 'blend-mat';
  const scene = createAgentScene(recipe);
  scene.sampleMotion(0);
  const geomAt0 = scene.parts.find(part => part.name === 'emitter-node').geometry;
  assert.ok(geomAt0.vertexOpacity instanceof Float32Array);
  assert.ok(geomAt0.normals.length > 0);
  const normalAt0 = Array.from(geomAt0.normals.slice(0, 3));

  scene.sampleMotion(2);
  const geomAt2 = scene.parts.find(part => part.name === 'emitter-node').geometry;
  const normalAt2 = Array.from(geomAt2.normals.slice(0, 3));
  assert.ok(Math.abs(normalAt0[2]) > 0.9, 'at t=0 camera is along +Z so billboard faces +Z');
  assert.ok(Math.abs(normalAt2[0]) > 0.9, 'at t=2 camera is along +X so billboard turns toward +X');
});

test('influence filters density deterministically, scales size, and handles zero survival cleanly', () => {
  const baseline = baseParticleRecipe({
    count: 6,
    children: { mode: 'simple', count: 2, radius: 0.2, seed: 4 },
  });
  const scaled = baseParticleRecipe({
    count: 6,
    children: { mode: 'simple', count: 2, radius: 0.2, seed: 4 },
    influence: { size: { add: [2.5, 0] }, velocity: { add: [0.5, 0] }, seed: 4 },
  });
  const basePos = particleVertices(baseline, 0.5);
  const scaledPos = particleVertices(scaled, 0.5);
  // Parent 0 box spans width 0.2 in baseline and 0.5 in scaled.
  const spanX = (positions, startVert, vertCount) => {
    let min = Infinity;
    let max = -Infinity;
    for (let vertex = startVert; vertex < startVert + vertCount; vertex++) {
      min = Math.min(min, positions[vertex * 3]);
      max = Math.max(max, positions[vertex * 3]);
    }
    return max - min;
  };
  assert.ok(Math.abs(spanX(scaledPos, 0, 24) - 2.5 * spanX(basePos, 0, 24)) < 1e-4);

  const thinned = baseParticleRecipe({
    count: 20,
    rate: 10,
    lifetime: 0.8,
    influence: { density: { texture: { type: 'fractal', scale: 1 } }, seed: 8 },
  });
  const scene = createAgentScene(thinned);
  scene.sampleMotion(0.5);
  const halfCount = scene.parts[0].geometry.positions.length / (24 * 3);
  assert.ok(halfCount > 0 && halfCount < 20);

  const wipedOut = baseParticleRecipe({
    count: 4,
    children: { mode: 'simple', count: 2, radius: 0.2, seed: 1 },
    influence: { density: { add: [0, 0] }, seed: 1 },
  });
  const wipedPos = particleVertices(wipedOut, 0.5);
  assert.ok(wipedPos.every(value => value === 0));
});

test('particle children and influence enforce schemas, budgets, and vertex caps in normalize and bake', () => {
  const recipe = baseParticleRecipe();
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, children: { count: 0 } }] }, recipe), /whole number of children per parent from 1 to 64/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, children: { count: 65 } }] }, recipe), /from 1 to 64/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, children: { count: 2, mode: 'cubic' } }] }, recipe), /simple, interpolated/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 1, children: { count: 2, mode: 'interpolated' } }] }, recipe), /at least 2 parents/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, children: { count: 2, neighbors: 5 } }] }, recipe), /from 2 to 4/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, children: { count: 2, bogus: true } }] }, recipe), /children\.bogus/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, influence: {} }] }, recipe), /at least one of density, size, velocity/);
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 4, influence: { size: 5 } }] }, recipe), /field expression/);

  // Budget (count + count * children.count) <= 4000 in both normalize and bake.
  assert.throws(() => normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 100, children: { count: 40 } }] }, recipe), /4000 particles/);
  assert.throws(() => normalizeAgentParticles({
    systems: [
      { node: 'emitter-node', count: 500, children: { count: 3 } },
      { node: 'emitter-2', count: 500, children: { count: 4 } },
    ],
  }, baseParticleRecipe({}, { nodes: [{ id: 'emitter-2', parent: null, geometry: 'box', material: 'mat' }] })), /add up to at most 4000/);

  const geometries = new Map([['box', { positions: new Float32Array(24 * 3), normals: new Float32Array(24 * 3), indices: new Uint32Array(36) }]]);
  assert.throws(() => bakeAgentParticles({
    systems: [{ node: 'emitter-node', type: 'emitter', seed: 1, count: 100, lifetime: 1, speed: 1, size: [0.1, 0.1], direction: [0, 1, 0], spread: 10, emitter: { shape: 'point', position: [0, 0, 0] }, orient: 'none', fade: 'darken', scale: 'constant', drag: 0, bounce: 0, friction: 0.5, gravityScale: 1, children: { count: 40, mode: 'simple', radius: 0.1, roundness: 1, neighbors: 3, seed: 1, clump: 0, clumpShape: 1, roughness: 0 } }],
  }, recipe, geometries), /4000 particles/);

  // Vertex budget (100,000 vertices) catches heavy geometries multiplied by children.
  const heavyGeometries = new Map([['box', { positions: new Float32Array(50 * 3), normals: new Float32Array(50 * 3), indices: new Uint32Array(60) }]]);
  const heavyParticles = normalizeAgentParticles({ systems: [{ node: 'emitter-node', count: 500, children: { count: 4 } }] }, recipe);
  assert.throws(() => bakeAgentParticles(heavyParticles, recipe, heavyGeometries), /100000 vertices/);
});
