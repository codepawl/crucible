import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createMeshData } from '../src/mesh-data.js';
import { extractRender } from '../src/mesh-render.js';
import { addUvMap, bindMaterialUvMaps } from '../src/mesh-uv-maps.js';
import { createTextureMaps } from '../src/agent-texture-set.js';
import { chooseLevel } from '../src/render-culling.js';
import { createFragmentShader } from '../src/shaders.js';
import { addImpostorCode } from '../src/impostor-shader.js';

function quadMeshWithTwoUvMaps() {
  const base = createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    faceOffsets: new Uint32Array([0, 4]),
    cornerVertices: new Uint32Array([0, 1, 2, 3]),
    attributes: {
      corner: {
        uv: { data: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), size: 2 },
      },
    },
  });
  const withDetail = addUvMap(base, 'detail');
  // Second UV map is tiled 4x across U and 2x across V (and flipped on U).
  withDetail.attributes.corner['uvmap:detail'].data.set([4, 0, 0, 0, 0, 2, 4, 2]);
  return withDetail;
}

test('recipe mesh lods attach runtime part.lods for distance selection on rigid opaque parts (#4162)', () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'ball', type: 'mesh', base: { type: 'sphere', segments: 24, rings: 14 }, edits: [{ op: 'subdivide', levels: 1 }], lods: { levels: [0.5, 0.25] } }],
    materials: [
      { id: 'opaque', color: [0.6, 0.5, 0.4] },
      { id: 'glass', color: [0.5, 0.7, 0.9], alphaMode: 'blend', opacity: 0.4 },
    ],
    nodes: [
      { id: 'hero', geometry: 'ball', material: 'opaque', translation: [0, 1, 0] },
      { id: 'clear', geometry: 'ball', material: 'glass', translation: [3, 1, 0] },
    ],
  };
  const scene = createAgentScene(recipe);
  const hero = scene.parts.find(part => part.name === 'hero');
  const clear = scene.parts.find(part => part.name === 'clear');
  assert.ok(Array.isArray(hero.lods), 'opaque rigid part carries runtime lods');
  assert.equal(hero.lods.length, 3);
  assert.equal(hero.lods[0].geometry, hero.geometry);
  assert.equal(hero.lods[0].error, 0);
  assert.ok(hero.lods[1].geometry.indices.length < hero.lods[0].geometry.indices.length);
  assert.ok(hero.lods[2].geometry.indices.length < hero.lods[1].geometry.indices.length);
  assert.ok(hero.lods[1].error >= 0 && hero.lods[2].error >= hero.lods[1].error);
  assert.equal(clear.lods, undefined, 'blended part skips runtime lods so renderer culling stays valid');

  const errors = hero.lods.map(level => level.error);
  assert.equal(chooseLevel(errors, 1, 500, 1), 0, 'close view picks level 0');
  assert.ok(chooseLevel(errors, 1, 5, 1) > 0, 'far view picks a coarser LOD level');
});

test('extractRender exports named second UV maps into geometry.uvMaps and geometry.lightUvs (#4162)', () => {
  const mesh = quadMeshWithTwoUvMaps();
  const { geometry } = extractRender(mesh);
  assert.ok(geometry.uvs instanceof Float32Array);
  assert.ok(geometry.lightUvs instanceof Float32Array);
  assert.deepEqual(Object.keys(geometry.uvMaps).sort(), ['UVMap', 'detail']);
  assert.equal(geometry.lightUvs, geometry.uvMaps.detail);
  assert.deepEqual(Array.from(geometry.uvs), [0, 0, 1, 0, 1, 1, 0, 1]);
  assert.deepEqual(Array.from(geometry.lightUvs), [4, 0, 0, 0, 0, 2, 4, 2]);
  assert.throws(() => extractRender(mesh, { secondUvMap: 'missing' }), /no UV map named "missing"/);
});

test('bindMaterialUvMaps binds texture slots to UV channel 0 and 1 and rejects invalid maps (#4162)', () => {
  const mesh = quadMeshWithTwoUvMaps();
  const { geometry } = extractRender(mesh);
  const image = { width: 2, height: 2, data: new Uint8Array(16) };
  const material = {
    color: [1, 1, 1],
    map: { image, colorSpace: 'srgb' },
    occlusionMap: { image, colorSpace: 'linear' },
  };
  const bound = bindMaterialUvMaps(material, geometry, { map: 'UVMap', occlusionMap: 'detail' });
  assert.equal(bound.material.map.uvChannel, 0);
  assert.equal(bound.material.occlusionMap.uvChannel, 1);
  assert.equal(bound.geometry.lightUvs, geometry.uvMaps.detail);
  assert.equal(material.occlusionMap.uvChannel, undefined, 'source material is not mutated');

  const allSecond = bindMaterialUvMaps(material, geometry, 'detail');
  assert.equal(allSecond.material.map.uvChannel, 1);
  assert.equal(allSecond.material.occlusionMap.uvChannel, 1);

  assert.throws(() => bindMaterialUvMaps(material, geometry, { map: 'nope' }), /no UV map named "nope"/);
  assert.throws(() => bindMaterialUvMaps(material, geometry, { badSlot: 'detail' }), /unknown texture slot/);
});

test('createTextureMaps forwards optional uvChannel onto catalog texture descriptors (#4162)', () => {
  const id = 'a'.repeat(64);
  const pool = new Map([[id, { width: 2, height: 2, data: new Uint8Array(16) }]]);
  const maps = createTextureMaps('mat', { colorMap: id, occlusionMap: id, uvChannel: { occlusionMap: 1 } }, pool);
  assert.equal(maps.map.uvChannel, undefined);
  assert.equal(maps.occlusionMap.uvChannel, 1);
});

test('impostor fragment shader transform preserves UV channel 1 sampling for base and normal maps (#4162)', () => {
  const transformed = addImpostorCode(createFragmentShader(['baseMap', 'normalMap', 'alphaMode']));
  assert.ok(transformed.includes('textureGrad(baseMap, cardUV(mapUV(hasBaseMap))'), 'baseMap still respects mapUV(hasBaseMap)');
  assert.ok(transformed.includes('textureGrad(normalMap, cardUV(normalCoordinates'), 'normalMap still respects normalCoordinates');
});
