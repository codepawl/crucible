import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, loadPhysicsEngine } from '../src/agent-scene.js';

await loadPhysicsEngine({ buoyancy: true });

function seaRecipe(physics, oceanNode = { op: 'ocean', windSpeed: 0.5, size: 50, seed: 4 }) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'cube', type: 'box' },
      { id: 'sea', type: 'mesh', base: { type: 'grid', segments: 8 }, stack: [oceanNode] },
    ],
    materials: [{ id: 'paint', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'crate', geometry: 'cube', material: 'paint', translation: [0, 0.4, 0] }],
    physics,
  };
}

test('a recipe floats a crate on the sea of a mesh geometry and settles at half depth', () => {
  const scene = createAgentScene(seaRecipe({ duration: 10, ocean: { geometry: 'sea' }, bodies: [{ node: 'crate', density: 500, float: {} }] }));
  scene.sampleMotion(10);
  const settledHeight = scene.parts[0].matrix[13];
  assert.ok(Math.abs(settledHeight) < 0.03, `box centre ${settledHeight} sits at the waterline`);
});

test('the sea level and water density of the recipe move the waterline', () => {
  const physics = { duration: 10, ocean: { geometry: 'sea', level: 2 }, bodies: [{ node: 'crate', density: 500, float: {} }] };
  const scene = createAgentScene(seaRecipe(physics));
  scene.sampleMotion(10);
  assert.ok(Math.abs(scene.parts[0].matrix[13] - 2) < 0.03);
});

test('recipe physics rejects float without an ocean and an ocean without waves', () => {
  const body = { node: 'crate', float: {} };
  assert.throws(() => createAgentScene(seaRecipe({ duration: 2, bodies: [body] })), /physics\.ocean/);
  assert.throws(() => createAgentScene(seaRecipe({ duration: 2, ocean: { geometry: 'cube' }, bodies: [body] })), /physics\.ocean\.geometry.*ocean node/);
  assert.throws(() => createAgentScene(seaRecipe({ duration: 2, ocean: { geometry: 'sea', level: 'high' }, bodies: [body] })), /physics\.ocean\.level/);
  assert.throws(() => createAgentScene(seaRecipe({ duration: 2, ocean: { geometry: 'sea' }, bodies: [{ node: 'crate', type: 'fixed', float: {} }] })), /physics\.bodies\[0\]\.float/);
  assert.throws(() => createAgentScene(seaRecipe({ duration: 2, ocean: { geometry: 'sea' }, bodies: [{ node: 'crate', float: { drag: 'a lot' } }] })), /physics\.bodies\[0\]\.float\.drag must be a number/);
});

test('a half-dense crate settles halfway into a z-up plane laid flat on a raised node', () => {
  const recipe = seaRecipe({ duration: 10, ocean: { geometry: 'sea' }, bodies: [{ node: 'crate', density: 500, float: {} }] },
    { op: 'ocean', axis: 'z', windSpeed: 0.5, size: 50, seed: 4 });
  recipe.geometries[1].base = { type: 'plane', segments: 8 };
  recipe.nodes[0].translation = [0, 2.4, 0];
  recipe.nodes.push({ id: 'water', geometry: 'sea', material: 'paint', translation: [0, 2, 0], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  const scene = createAgentScene(recipe);
  scene.sampleMotion(10);
  assert.ok(Math.abs(scene.parts[0].matrix[13] - 2) < 0.03);
  recipe.nodes[1].rotation = [0, 0, 0, 1];
  assert.throws(() => createAgentScene(recipe), /physics\.ocean\.geometry.*rotate/i);
});
