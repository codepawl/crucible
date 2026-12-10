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

function planeRecipe(bakeFrom, highStack = [], lowGeometry = { type: 'grid', segments: 1 }) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'high', type: 'mesh', base: { type: 'grid', segments: 32 }, stack: highStack }, { id: 'low', ...lowGeometry }],
    materials: [{ id: 'plain', color: [0.6, 0.6, 0.6] }, { id: 'baked', color: [0.6, 0.6, 0.6], bakeFrom }],
    nodes: [{ id: 'high', geometry: 'high', material: 'plain' }, { id: 'low', geometry: 'low', material: 'baked' }],
  };
}

const lowMaterial = recipe => createAgentScene(recipe).parts.find(candidate => candidate.name === 'low').material;

function redOf(map) {
  const values = [];
  for (let offset = 0; offset < map.data.length; offset += 4) values.push(map.data[offset]);
  return values;
}

test('the baked occlusion map is white on an open plane and darker at the bottom of a groove', () => {
  const bakeFrom = { geometry: 'high', maps: ['ao'], resolution: 32 };
  const open = redOf(lowMaterial(planeRecipe(bakeFrom)).occlusionMap.image);
  assert.ok(Math.min(...open) >= 250, `an open plane reads ${Math.min(...open)} at its darkest, where 255 is unoccluded`);
  const groove = [{ op: 'wave', height: -0.3, width: 0.08, narrowness: 5, cyclic: false, axes: 'x', start: [0, 0] }];
  const grooved = redOf(lowMaterial(planeRecipe(bakeFrom, groove)).occlusionMap.image);
  assert.ok(Math.min(...grooved) < 230, `the groove reads ${Math.min(...grooved)} at its darkest: the map is not darker inside it`);
});

test('a bake that reaches under 90 percent of the covered texels says how many found detail', () => {
  const bump = [{ op: 'wave', height: 0.2, width: 0.2, narrowness: 5, cyclic: false, axes: 'xy', start: [0, 0] }];
  const material = lowMaterial(planeRecipe({ geometry: 'high', resolution: 32, cage: 0.0001 }, bump));
  assert.match(material.bakedDetail.note ?? '', /Only \d+ of \d+ covered texels found detail/);
  assert.equal(lowMaterial(planeRecipe({ geometry: 'high', resolution: 32 }, bump)).bakedDetail.note, undefined);
});

test('baking from the geometry the node draws names that', () => {
  assert.throws(() => createAgentScene(planeRecipe({ geometry: 'low', resolution: 16 })), /already draws low/);
});

test('a map named twice is refused', () => {
  assert.throws(() => createAgentScene(planeRecipe({ geometry: 'high', maps: ['normal', 'normal'], resolution: 16 })), /listed twice/);
});

test('a high mesh of the low mesh\'s own shape says the shapes match', () => {
  assert.throws(() => createAgentScene(planeRecipe({ geometry: 'high', resolution: 16 })), /its shape matches the low mesh/);
});
