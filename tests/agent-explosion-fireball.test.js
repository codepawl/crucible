import './support/load-agent-scene-modules.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, loadPhysicsEngine } from '../src/agent-scene.js';
import { EXPLOSION_EMPTY_GRID, EXPLOSION_EMPTY_VELOCITY_GRID, explosionGridBytes, setExplosionBakeStore } from '../src/explosion-grids.js';

await loadPhysicsEngine();

const keptBakes = new Map();
setExplosionBakeStore({
  load: descriptor => keptBakes.get(JSON.stringify(descriptor)) ?? null,
  save: (descriptor, frames) => keptBakes.set(JSON.stringify(descriptor), frames),
});
after(() => setExplosionBakeStore(null));

function setRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'slab', type: 'box', bevel: 0 }, { id: 'round', type: 'cylinder' }],
    materials: [{ id: 'stone', color: [0.4, 0.4, 0.4] }, { id: 'wood', color: [0.5, 0.3, 0.15] }],
    nodes: [
      { id: 'ground', geometry: 'round', material: 'stone', translation: [0, -0.1, 0], scale: [9, 0.2, 9] },
      { id: 'crate', geometry: 'slab', material: 'wood', translation: [2.6, 0.5, -1.2] },
    ],
    camera: { eye: [13, 10, 13], target: [0, 1.5, 0], fov: 32 },
    physics: { duration: 3, bodies: [{ node: 'ground', type: 'fixed', shape: 'box' }] },
  };
}

const blast = (extra = {}) => ({ type: 'add-explosion', id: 'blast', center: [0, 0, 0], size: 6, ...extra });

function applyBlast(operation, recipe = setRecipe()) {
  const scene = createAgentScene(recipe);
  const result = scene.apply([operation], { expectedRevision: scene.inspect({}).revision });
  return { scene, result, recipe: scene.exportRecipe() };
}

test('the fireball is a gas-sim grid volume scaled to the blast size: box, density, emission and playback speed', () => {
  const small = applyBlast(blast({ size: 2.5 })).recipe.environment.localVolumes[0];
  const large = applyBlast(blast({ size: 10 })).recipe.environment.localVolumes[0];
  assert.deepEqual(small.size, [8, 8, 8]);
  assert.deepEqual(large.size, [32, 32, 32]);
  assert.equal(small.fps, 24);
  assert.ok(small.steps <= 32, 'a CPU preview look must fit its 30 s limit, so the march stays at one step per voxel');
  assert.equal(large.fps, 12);
  assert.equal(small.density / large.density, 4);
  assert.equal(small.emissionStrength / large.emissionStrength, 4);
  assert.equal(small.emissionStrength, 9.5, 'the reference-size emission that keeps the core from clipping to white and the edge soft like the Cycles frame (#1736)');
  assert.deepEqual(small.center, [0, 4, 0]);
  const oily = applyBlast(blast({ size: 2.5, fuel: 'oily' })).recipe.environment.localVolumes[0];
  assert.equal(oily.density, 1.5 * small.density);
  assert.notDeepEqual(oily.frames, small.frames);
  const raised = applyBlast(blast({ size: 2.5, center: [1, 2, 3], ground: 0 })).recipe.environment.localVolumes[0];
  assert.deepEqual(raised.center, [1, 6, 3]);
});

test('the grids the recipe names are baked from the name, byte for byte, and tied to the seed and the fuel', () => {
  const { frames } = applyBlast(blast({ seed: 1 })).recipe.environment.localVolumes[0];
  assert.equal(frames.length, 72);
  assert.equal(frames[0], 'explosion-dry-1-velocity_0000.67vg');
  const first = explosionGridBytes(frames[10]);
  const again = explosionGridBytes(frames[10]);
  assert.ok(first.length > 1000);
  assert.deepEqual(first, again);
  assert.notDeepEqual(first, explosionGridBytes('explosion-dry-5-velocity_0010.67vg'));
  assert.notDeepEqual(first, explosionGridBytes('explosion-oily-1-velocity_0010.67vg'));
  assert.equal(explosionGridBytes('explosion-dry-1-velocity_0072.67vg'), null);
  assert.equal(explosionGridBytes('explosion-dry-1-fast_0010.67vg'), null);
  assert.equal(explosionGridBytes('blast.67vg'), null);
  assert.ok(explosionGridBytes(EXPLOSION_EMPTY_GRID).length > 1000);
});

test('the wait before a blast is empty grid frames, bounded by the frame list', () => {
  const waited = applyBlast(blast({ size: 2.5, start: 2 })).recipe.environment.localVolumes[0];
  assert.equal(waited.frames.length, 72 + 48);
  assert.ok(waited.frames.slice(0, 48).every(name => name === EXPLOSION_EMPTY_VELOCITY_GRID));
  assert.throws(() => applyBlast(blast({ size: 2.5, start: 30 })), /start.*at most 18\.3 s.*512/);
});

test('a scene with a grid volume already refuses the blast and says how to make room', () => {
  const recipe = setRecipe();
  recipe.environment = { localVolumes: [{ shape: 'grid', grid: 'explosion-empty.67vg', center: [0, 1, 0], size: [2, 2, 2] }] };
  assert.throws(() => applyBlast(blast(), recipe), /grid volume.*set-environment/);
});
