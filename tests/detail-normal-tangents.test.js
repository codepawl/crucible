// #4521: a material with normalMap, detailNormalMap and glTF tangents did not compile on WebGL2, because the detail code was
// declared below suppliedMappedNormal, which the tangents feature puts above mappedNormal and which holds the same normal fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFragmentShader, TANGENT_FEATURE } from '../src/shaders.js';
import { DETAIL_NORMAL_FEATURE } from '../src/detail-normal-shader.js';
import { loadAllAgentSceneModules } from '../src/agent-scene.js';
import { withDevServerPage } from './helpers/dev-server-browser.js';

await loadAllAgentSceneModules();

const FEATURE_SETS = Object.freeze({
  'normal map, detail and tangents': ['baseMap', 'normalMap', DETAIL_NORMAL_FEATURE, TANGENT_FEATURE],
  'detail and tangents without a normal map': ['baseMap', DETAIL_NORMAL_FEATURE, TANGENT_FEATURE],
  'normal map, detail, height map and tangents': ['baseMap', 'normalMap', 'heightMap', DETAIL_NORMAL_FEATURE, TANGENT_FEATURE],
  'normal map and detail without tangents': ['baseMap', 'normalMap', DETAIL_NORMAL_FEATURE],
});

const DECLARED_NAMES = Object.freeze([
  ['uniform vec2 detailNormalState;', 'detailNormalState'],
  ['vec3 applyDetailTangentNormal(vec3 baseNormal, bool hasPrimary) {', 'applyDetailTangentNormal('],
]);

test('the detail declarations come before the first use of their names, with and without tangents', () => {
  for (const [name, features] of Object.entries(FEATURE_SETS)) {
    const source = createFragmentShader(features);
    for (const [declaration, usedName] of DECLARED_NAMES) {
      const declaredAt = source.indexOf(declaration);
      assert.ok(declaredAt >= 0, `${name}: ${declaration} is missing`);
      assert.equal(source.slice(0, declaredAt).includes(usedName), false, `${name}: ${usedName} is used above its declaration`);
    }
  }
});

test('the supplied tangent frame blends the detail normal, and a shader without tangents keeps one blend', () => {
  const withTangents = createFragmentShader(FEATURE_SETS['normal map, detail and tangents']);
  assert.equal(withTangents.match(/applyDetailTangentNormal\(sampled, USES_NORMAL_MAP\)/g)?.length, 2);
  const withoutTangents = createFragmentShader(FEATURE_SETS['normal map and detail without tangents']);
  assert.equal(withoutTangents.match(/applyDetailTangentNormal\(sampled, USES_NORMAL_MAP\)/g)?.length, 1);
});

function compileInPage(page, featureSetNames) {
  return page.evaluate(async names => {
    await import('/src/detail-normal-shader.js');
    const { CrucibleRenderer, sphere } = await import('/src/index.js');
    const geometry = sphere(16, 8);
    const vertexCount = geometry.positions.length / 3;
    const tangents = new Float32Array(vertexCount * 4);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const x = geometry.normals[vertex * 3];
      const z = geometry.normals[vertex * 3 + 2];
      const length = Math.hypot(z, x) || 1;
      tangents.set([z / length, 0, -x / length, 1], vertex * 4);
    }
    const image = document.createElement('canvas');
    image.width = image.height = 8;
    const context2d = image.getContext('2d');
    context2d.fillStyle = 'rgb(160,128,230)';
    context2d.fillRect(0, 0, 8, 8);
    const map = { image, colorSpace: 'linear' };
    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const materials = {
      'normal map, detail and tangents': { normalMap: map, detailNormalMap: map },
      'detail and tangents without a normal map': { detailNormalMap: map },
    };
    const results = {};
    for (const name of names) {
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 90;
      const part = { name, geometry: { ...geometry, tangents }, material: { tag: 'gltf', color: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.5, ...materials[name] }, matrix: identity };
      try {
        const renderer = new CrucibleRenderer(canvas, [part], { ground: false, shadows: false, samples: 1, pixelRatio: 1 });
        renderer.render({ eye: [0, 0, 5], target: [0, 0, 0] });
        results[name] = { error: null, glError: renderer.context.getError() };
        renderer.dispose();
      } catch (error) {
        results[name] = { error: String(error.message).slice(0, 600) };
      }
    }
    return results;
  }, featureSetNames);
}

test('a real GPU compiles a detail normal map on geometry with glTF tangents', async context => {
  await withDevServerPage(context, async page => {
    const names = ['normal map, detail and tangents', 'detail and tangents without a normal map'];
    const results = await compileInPage(page, names);
    for (const name of names) {
      assert.equal(results[name].error, null, `${name}: ${results[name].error}`);
      assert.equal(results[name].glError, 0, `${name} raised a WebGL error`);
    }
  });
});
