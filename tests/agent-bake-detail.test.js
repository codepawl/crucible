import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';
import { bakedDetailMaps, bakedDetailView } from '../src/agent-bake-detail.js';
import { exportGlb } from '../src/export.js';
import { textureMapSignature } from '../src/texture-set-fields.js';

await loadAllAgentSceneModules();

const FLAT_BYTE = 128;

function recipeWith(bakeFrom, extraMaterial = {}, highId = 'high') {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'grid', segments: 32 }, stack: [{ op: 'wave', height: 3, width: 0.2, narrowness: 1 }] },
      { id: 'low', type: 'grid', segments: 1 },
    ],
    materials: [{ id: 'rock', color: [0.6, 0.6, 0.6], ...(bakeFrom ? { bakeFrom: { ...bakeFrom, geometry: bakeFrom.geometry ?? highId } } : {}), ...extraMaterial }],
    nodes: [{ id: 'high', geometry: 'high', material: 'plain' }, { id: 'low', geometry: 'low', material: 'rock' }],
    camera: { eye: [0, 3, 3], target: [0, 0, 0], fov: 45 },
  };
}

function build(bakeFrom, extraMaterial, highId) {
  const recipe = recipeWith(bakeFrom, extraMaterial, highId);
  recipe.materials.push({ id: 'plain', color: [0.5, 0.5, 0.5] });
  return createAgentScene(recipe);
}

const lowPart = scene => scene.parts.find(part => part.name === 'low');

function trianglePlane(z, withUvs = true) {
  const geometry = { positions: Float32Array.from([-1, -1, z, 1, -1, z, 1, 1, z, -1, -1, z, 1, 1, z, -1, 1, z]) };
  if (withUvs) geometry.uvs = Float32Array.from([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  return geometry;
}

function bumpyPlane() {
  const positions = [];
  for (let step = 0; step < 8; step++) {
    const left = -1 + step * 0.25;
    const tilt = step % 2 === 0 ? 0.15 : -0.15;
    positions.push(left, -1, 0.1, left + 0.25, -1, 0.1 + tilt, left + 0.25, 1, 0.1 + tilt, left, -1, 0.1, left + 0.25, 1, 0.1 + tilt, left, 1, 0.1);
  }
  return { positions: Float32Array.from(positions) };
}

function hasNonFlatPixel(map) {
  for (let offset = 0; offset < map.data.length; offset += 4) {
    if (Math.abs(map.data[offset] - FLAT_BYTE) > 1 || Math.abs(map.data[offset + 1] - FLAT_BYTE) > 1) return true;
  }
  return false;
}

test('a flat low plane under a bumpy high plane gets a non-flat normal map bound as the material normalMap', () => {
  const scene = build({ resolution: 32 });
  const { material } = lowPart(scene);
  assert.equal(material.normalMap.colorSpace, 'linear');
  assert.equal(material.normalMap.image.width, 32);
  assert.ok(hasNonFlatPixel(material.normalMap.image));
  assert.deepEqual({ ...material.bakedDetail, milliseconds: 0 }, { from: 'high', maps: ['normal'], resolution: 32, hitTexels: material.bakedDetail.hitTexels, coveredTexels: material.bakedDetail.coveredTexels, milliseconds: 0 });
  assert.ok(material.bakedDetail.hitTexels > 0);
  assert.equal(scene.parts.find(part => part.name === 'high').material.normalMap, undefined);
});

test('ao and curvature maps carry the high mesh detail and are bound or exposed', () => {
  const { material } = lowPart(build({ resolution: 16, maps: ['curvature', 'normal', 'ao'] }));
  assert.equal(material.occlusionMap.image.width, 16);
  assert.equal(material.curvatureMap.image.width, 16);
  assert.deepEqual(material.bakedDetail.maps, ['normal', 'ao', 'curvature']);
});

test('the scene material report names what was baked and at what resolution', () => {
  const scene = build({ resolution: 16 });
  assert.equal(lowPart(scene).material.bakeFrom.resolution, 16);
  assert.equal(lowPart(scene).material.bakeFrom.geometry, 'high');
});

test('a high mesh out of reach throws the out of reach message', () => {
  const bakeFrom = { geometry: 'far', maps: ['normal'], resolution: 16 };
  assert.throws(() => bakedDetailMaps(bakeFrom, trianglePlane(0), trianglePlane(5)), /found no detail.*out of reach of the low mesh/);
});

test('the bake is cached per pair of geometries and options, and deterministic', () => {
  const bakeFrom = { geometry: 'bumps', maps: ['normal', 'ao'], resolution: 16 };
  const low = trianglePlane(0);
  const high = bumpyPlane();
  const first = bakedDetailMaps(bakeFrom, low, high);
  assert.equal(bakedDetailMaps({ ...bakeFrom }, low, high), first);
  assert.notEqual(bakedDetailMaps({ ...bakeFrom, resolution: 8 }, low, high), first);
  const again = bakedDetailMaps(bakeFrom, trianglePlane(0), bumpyPlane());
  assert.notEqual(again, first);
  assert.deepEqual(again.normal.data, first.normal.data);
  assert.deepEqual(again.ao.data, first.ao.data);
});

test('a view is reused while the bake is the same, so parts keep their material', () => {
  const low = trianglePlane(0);
  const material = { bakeFrom: { geometry: 'bumps', maps: ['normal'], resolution: 16 }, color: [1, 1, 1] };
  const geometries = new Map([['bumps', bumpyPlane()]]);
  assert.equal(bakedDetailView(material, low, 'low', geometries), bakedDetailView(material, low, 'low', geometries));
});

test('a low mesh without UVs and an unknown high geometry each name the bakeFrom field', () => {
  const material = { bakeFrom: { geometry: 'bumps', maps: ['normal'], resolution: 16 } };
  const geometries = new Map([['bumps', bumpyPlane()]]);
  assert.throws(() => bakedDetailView(material, trianglePlane(0, false), 'low', geometries), /bakeFrom.*UVs.*low/);
  assert.throws(() => build({ resolution: 16 }, {}, 'missing'), /bakeFrom\.geometry.*missing.*id of a geometry in the recipe/);
});

test('bakeFrom is checked at the recipe boundary with errors that say what to pass', () => {
  assert.throws(() => build({ maps: ['normal', 'specular'] }), /bakeFrom\.maps/);
  assert.throws(() => build({ resolution: 4 }), /bakeFrom\.resolution/);
  assert.throws(() => build({ resolution: 1.5 }), /bakeFrom\.resolution/);
  assert.throws(() => build({ cage: -1 }), /bakeFrom\.cage/);
  assert.throws(() => build({ extra: 1 }), /bakeFrom\.extra/);
  assert.throws(() => build({ resolution: 16 }, { pattern: { type: 'noise' } }), /pattern or a baked detail/);
  assert.throws(() => build({ resolution: 16 }, { normalMap: 'a'.repeat(64) }), /normalMap.*bakeFrom already bakes the normal map/);
});

test('without bakeFrom a material builds as before', () => {
  const scene = build(null);
  const { material } = lowPart(scene);
  assert.equal(material.normalMap, undefined);
  assert.equal(material.bakedDetail, undefined);
  assert.equal(material.bakeFrom, undefined);
  assert.equal(textureMapSignature({ color: [1, 1, 1] }), '');
});

test('GLB export embeds the baked normal map', () => {
  const scene = build({ resolution: 16 });
  const glb = new Uint8Array(exportGlb(scene.parts, {}));
  const jsonLength = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const normalMaterial = json.materials.find(material => material.normalTexture);
  assert.ok(normalMaterial, 'a glTF material has a normalTexture');
  assert.ok(json.images.length >= 1);
});
