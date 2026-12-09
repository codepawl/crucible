import './support/load-agent-scene-modules.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, loadPhysicsEngine } from '../src/agent-scene.js';
import { EXPLOSION_GRID_BOX, EXPLOSION_GRID_DETAIL, EXPLOSION_GRID_FPS, EXPLOSION_GRID_RESOLUTION, explosionGridBytes, setExplosionBakeStore } from '../src/explosion-grids.js';
import { bakeGasSim } from '../src/gas-sim.js';
import { decodeVolumeGrid, floatToHalf } from '../src/volume-grid.js';
import { findCoplanarOverlaps } from '../src/coplanar-overlap.js';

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

test('a sparks object overrides count, speed and lifetime, and the sparks stay a pure function of the seed', () => {
  const { recipe } = applyBlast(blast({ sparks: { count: 300, speed: [1, 5], lifetime: 1 } }));
  const [sparks] = recipe.particles.systems;
  assert.equal(sparks.type, 'sparks');
  assert.equal(sparks.count, 300);
  assert.deepEqual(sparks.speed, [1, 5]);
  assert.deepEqual(sparks.lifetime, [1, 1]);
  assert.equal(JSON.stringify(applyBlast(blast({ seed: 5 })).recipe), JSON.stringify(applyBlast(blast({ seed: 5 })).recipe));
  const plain = applyBlast(blast({ sparks: false })).recipe.particles.systems[0];
  assert.equal(plain.type, 'emitter');
  assert.equal(plain.count, 700);
});

test('bad sparks and motionBlur values name the field and a valid value', () => {
  const cases = [
    [blast({ sparks: 'yes' }), /sparks.*streaks, specks, none/],
    [blast({ sparks: 3 }), /sparks.*plain object/],
    [blast({ sparks: { count: 0 } }), /sparks\.count.*1 to 2000/],
    [blast({ sparks: { count: 1.5 } }), /sparks\.count/],
    [blast({ sparks: { count: 5000 } }), /sparks\.count/],
    [blast({ sparks: { speed: 500 } }), /sparks\.speed.*0 to 100/],
    [blast({ sparks: { speed: [5, 1] } }), /sparks\.speed.*smaller number first/],
    [blast({ sparks: { lifetime: 0 } }), /sparks\.lifetime.*0\.05 to 5/],
    [blast({ sparks: { color: 1 } }), /sparks\.color/],
    [blast({ motionBlur: 'on' }), /motionBlur.*true.*false/],
  ];
  for (const [operation, pattern] of cases) assert.throws(() => applyBlast(operation), pattern, JSON.stringify(operation));
});

test('the fireball emits by a cooled flame remap, 1300 K to 1900 K, at every size and fuel (#1735, #2289)', () => {
  for (const extra of [{ size: 2.5 }, { size: 10 }, { fuel: 'oily' }]) {
    const volume = applyBlast(blast(extra)).recipe.environment.localVolumes[0];
    assert.deepEqual(volume.flameTemperature, { ignition: 1.3, maximum: 1.9 });
    assert.equal(volume.temperatureScale, 1000);
  }
});

test('the blast dust and rubble sampled at a later time are ranked against a box floor, so no coplanar pair is left (#2054)', () => {
  const recipe = setRecipe();
  delete recipe.physics;
  recipe.nodes = [{ id: 'floor', geometry: 'slab', material: 'stone', translation: [0, -0.05, 0], scale: [6, 0.1, 6] }];
  const { scene } = applyBlast(blast({ start: 0.5, seed: 7, fuel: 'oily', shake: 0.4 }), recipe);
  scene.sampleMotion(1.2);
  const blastParts = scene.parts.filter(part => part.name.startsWith('blast-'));
  assert.ok(blastParts.some(part => part.name === 'blast-dust'), 'the sampled dust part exists');
  const pairs = findCoplanarOverlaps(scene.parts).overlaps.map(overlap => [overlap.first?.name ?? overlap.larger?.name, overlap.second?.name ?? overlap.smaller?.name]);
  assert.deepEqual(pairs, []);
});

test('the blast dust is a translucent round puff that never fades to black, so it cannot end as an opaque cube (#2304)', () => {
  const { recipe } = applyBlast(blast({ seed: 7 }));
  const dustNode = recipe.nodes.find(node => node.id === 'blast-dust');
  const dustGeometry = recipe.geometries.find(geometry => geometry.id === dustNode.geometry);
  const dustMaterial = recipe.materials.find(material => material.id === dustNode.material);
  const dustSystem = recipe.particles.systems.find(system => system.node === 'blast-dust');
  assert.equal(dustGeometry.type, 'sphere', 'dust is drawn as round puffs, not boxes');
  assert.ok(dustMaterial.opacity > 0 && dustMaterial.opacity < 1, `dust opacity ${dustMaterial.opacity} lets the floor show through`);
  assert.equal(dustMaterial.alphaMode, 'blend');
  assert.equal(dustMaterial.tag, 'unlit', 'a lit puff shows a specular or Fresnel rim that outlines each sphere as a glassy bubble');
  assert.ok(dustMaterial.color[0] > dustMaterial.color[2], 'dust is warm brown, never blue-grey');
  assert.ok(dustMaterial.opacity <= 0.4 && dustMaterial.softEdge > 0, `dust opacity ${dustMaterial.opacity} with softEdge ${dustMaterial.softEdge} fades each puff to nothing at its silhouette, so overlapping puffs blend into one haze with no outlines`);
  assert.ok(dustSystem.emitter.position[1] > 0, 'the dust starts above the floor so no puff is cut flat where it meets it');
  assert.equal(dustSystem.alpha, undefined, 'the renderer has no per-vertex alpha, so a dust alpha fade would darken each puff to black');
});

test('the rubble and sparks keep their box pieces while the dust gets its own geometry (#2304)', () => {
  const { recipe } = applyBlast(blast({ seed: 7, sparks: 'specks' }));
  const geometryOf = nodeId => recipe.geometries.find(geometry => geometry.id === recipe.nodes.find(node => node.id === nodeId).geometry).type;
  assert.equal(geometryOf('blast-rubble'), 'box');
  assert.equal(geometryOf('blast-sparks'), 'box');
  assert.equal(geometryOf('blast-dust'), 'sphere');
});

test('the baked blast grids apply non-zero detail upres to smoke density while keeping empty cells empty (#1735)', () => {
  assert.ok(EXPLOSION_GRID_DETAIL > 0 && EXPLOSION_GRID_DETAIL <= 1);
  const { frames } = applyBlast(blast({ seed: 1, motionBlur: false })).recipe.environment.localVolumes[0];
  const detailed = decodeVolumeGrid(explosionGridBytes(frames[23]));
  const plain = bakeGasSim({
    resolution: EXPLOSION_GRID_RESOLUTION,
    cellSize: EXPLOSION_GRID_BOX / EXPLOSION_GRID_RESOLUTION,
    frames: 24,
    fps: EXPLOSION_GRID_FPS,
    seed: 1,
    turbulence: 1,
    vorticity: 40,
    detail: 0,
  }).frames[23];
  const detailedDensity = detailed.channels.density;
  let differed = 0;
  let filledEmpty = 0;
  for (let voxel = 0; voxel < plain.density.length; voxel++) {
    const plainValue = plain.density[voxel];
    const detailedValue = detailedDensity[voxel];
    if (plainValue === 0 && detailedValue !== 0) filledEmpty++;
    if (plainValue > 0.05 && Math.abs(detailedValue - floatToHalf(plainValue)) > 0) differed++;
  }
  assert.equal(filledEmpty, 0, 'detail upres never invents smoke in empty cells');
  assert.ok(differed > 100, `detail upres modulates smoke cells (${differed} changed)`);
});
