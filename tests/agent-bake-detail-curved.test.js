import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';

await loadAllAgentSceneModules();

const RESOLUTION = 64;
const FLAT_BLUE = [128, 128, 255];

function sphereRecipe(displaceStrength) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'sphere', segments: 96, rings: 48 }, stack: [{ op: 'displace', field: { noise: { scale: 9, seed: 3 } }, strength: displaceStrength }] },
      { id: 'low', type: 'sphere', segments: 48, rings: 24 },
    ],
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }, { id: 'baked', color: [0.6, 0.6, 0.6], bakeFrom: { geometry: 'high', resolution: RESOLUTION } }],
    nodes: [{ id: 'high', geometry: 'high', material: 'plain' }, { id: 'low', geometry: 'low', material: 'baked' }],
  };
}

function bakedNormalMap(displaceStrength) {
  const part = createAgentScene(sphereRecipe(displaceStrength)).parts.find(candidate => candidate.name === 'low');
  return part.material.normalMap.image;
}

function texelOf(map, column, row) {
  const offset = (row * map.width + column) * 4;
  return [map.data[offset], map.data[offset + 1], map.data[offset + 2]];
}

// How much neighbouring texels differ: faceted high normals make every texel a different face, smooth ones change gradually.
function meanNeighbourStep(map) {
  let total = 0;
  let pairs = 0;
  for (let row = 0; row < map.height; row++) {
    for (let column = 0; column + 1 < map.width; column++) {
      const here = texelOf(map, column, row);
      const next = texelOf(map, column + 1, row);
      total += Math.abs(here[0] - next[0]) + Math.abs(here[1] - next[1]);
      pairs++;
    }
  }
  return total / pairs;
}

test('a bumpy high sphere baked onto a curved low sphere gives a map that varies smoothly between texels', () => {
  const map = bakedNormalMap(0.07);
  assert.ok(meanNeighbourStep(map) < 30, `neighbouring texels differ by ${meanNeighbourStep(map).toFixed(1)} levels on average: the map carries the facets of the high mesh`);
});

test('a baked map has no texel left at flat blue inside the UV layout of a sphere', () => {
  const map = bakedNormalMap(0.07);
  let flatTexels = 0;
  for (let row = 0; row < map.height; row++) {
    for (let column = 0; column < map.width; column++) {
      const texel = texelOf(map, column, row);
      if (texel.every((value, channel) => value === FLAT_BLUE[channel])) flatTexels++;
    }
  }
  assert.ok(flatTexels <= map.width * map.height * 0.002, `${flatTexels} texels are unwritten flat blue: padding past the faces is missing`);
});

test('a high sphere of the low sphere\'s own shape bakes to a map within a few levels of flat blue', () => {
  const map = bakedNormalMap(0.003);
  let worst = 0;
  for (let row = 0; row < map.height; row++) {
    for (let column = 0; column < map.width; column++) {
      const texel = texelOf(map, column, row);
      worst = Math.max(worst, ...texel.map((value, channel) => Math.abs(value - FLAT_BLUE[channel])));
    }
  }
  assert.ok(worst <= 24, `worst texel is ${worst} levels from flat blue`);
});
