import assert from 'node:assert/strict';
import test from 'node:test';

import * as webGl2Parallax from '../src/height-parallax-shader.js';
import {
  HEAD_ON_STEP_SHARE,
  HEIGHT_MAP_SAMPLER_BINDING,
  HEIGHT_MAP_TEXTURE_BINDING,
  HEIGHT_PARAMETER_OFFSET,
  MAXIMUM_PARALLAX_STEPS,
  MINIMUM_PARALLAX_VIEW_COSINE,
  PARALLAX_REFINE_STEPS,
  drawsHeightParallax,
  heightParallaxRefusal,
  packHeightParameters,
} from '../src/glaze-webgpu-height-map.js';
import { heightShaderSource } from '../src/glaze-webgpu-height-wgsl.js';
import { MATERIAL_MAP_PARAMETER_FLOATS, MATERIAL_MAP_PARAMETER_BINDING } from '../src/glaze-webgpu-material-maps.js';
import { heightMapOf, heightShaderFor, loadHeightModule, packMaterialParameters, uploadHeightMap } from '../src/glaze-webgpu-material-resources.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';

const linearMap = { image: { width: 4, height: 4 }, colorSpace: 'linear' };

test('the march constants equal the WebGL2 ones the relief is ported from (#4360)', () => {
  assert.equal(MAXIMUM_PARALLAX_STEPS, webGl2Parallax.MAXIMUM_PARALLAX_STEPS);
  assert.equal(MINIMUM_PARALLAX_VIEW_COSINE, webGl2Parallax.MINIMUM_PARALLAX_VIEW_COSINE);
  assert.equal(HEAD_ON_STEP_SHARE, webGl2Parallax.HEAD_ON_STEP_SHARE);
  assert.equal(PARALLAX_REFINE_STEPS, webGl2Parallax.PARALLAX_REFINE_STEPS);
});

test('the relief is drawn only for a heightMap with a heightScale above zero', () => {
  assert.equal(drawsHeightParallax({ heightMap: linearMap, heightScale: 0.05 }), true);
  assert.equal(drawsHeightParallax({ heightMap: linearMap }), false);
  assert.equal(drawsHeightParallax({ heightMap: linearMap, heightScale: 0 }), false);
  assert.equal(drawsHeightParallax({ heightScale: 0.05 }), false);
  assert.equal(heightParallaxRefusal({ heightMap: linearMap, heightScale: 0.05 }), null);
  assert.equal(heightParallaxRefusal({ color: [1, 1, 1] }), null);
});

test('the height block follows the map parameters and carries the depth, fade, steps and flag', () => {
  assert.ok(MATERIAL_MAP_PARAMETER_FLOATS >= HEIGHT_PARAMETER_OFFSET + 4);
  assert.deepEqual([...packHeightParameters({ heightMap: linearMap, heightScale: 0.05, heightFade: 30, heightSteps: 24 }, new Float32Array(16)).slice(12)], [Math.fround(0.05), 30, 24, 1]);
  assert.deepEqual([...packHeightParameters({}, new Float32Array(16)).slice(12)], [0, 12, 16, 0]);
});

test('the height textures sit after the map parameters in the material group', () => {
  assert.ok(HEIGHT_MAP_TEXTURE_BINDING > MATERIAL_MAP_PARAMETER_BINDING);
  assert.equal(HEIGHT_MAP_SAMPLER_BINDING, HEIGHT_MAP_TEXTURE_BINDING + 1);
});

test('the renderer needs the height module for a part with relief and loads it for no other', async () => {
  const relief = { material: { heightMap: linearMap, heightScale: 0.05 } };
  const plain = { material: { color: [1, 1, 1] } };
  assert.equal(loadHeightModule([plain]), null);
  const heightModule = await loadHeightModule([plain, relief]);
  assert.equal(typeof heightModule.heightShaderSource, 'function');
  assert.equal(heightShaderFor([plain], null), null);
  assert.throws(() => heightShaderFor([relief], null), /need the height module/);
  assert.match(heightShaderFor([relief], heightModule).functions, /parallaxUvShift/);
});

test('a missing height upload clears the relief flag and a drawn one keeps the texture', () => {
  const material = { heightMap: linearMap, heightScale: 0.05 };
  const withoutUpload = packMaterialParameters(material);
  assert.equal(withoutUpload[HEIGHT_PARAMETER_OFFSET + 3], 1);
  assert.equal(uploadHeightMap(material, () => null, withoutUpload), null);
  assert.equal(withoutUpload[HEIGHT_PARAMETER_OFFSET + 3], 0);
  const texture = { texture: {} };
  const kept = packMaterialParameters(material);
  assert.equal(uploadHeightMap(material, descriptor => (descriptor === linearMap ? texture : null), kept), texture);
  assert.equal(kept[HEIGHT_PARAMETER_OFFSET + 3], 1);
  assert.equal(heightMapOf(material), linearMap);
  assert.equal(heightMapOf({ heightMap: linearMap }), null);
});

test('only a shader built with the height source holds the parallax march', () => {
  const plain = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: true });
  assert.doesNotMatch(plain, /parallaxUvShift|heightMap/);
  const relief = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: true, height: heightShaderSource() });
  assert.match(relief, /fn parallaxUvShift/);
  assert.match(relief, /@binding\(11\) var heightMap/);
  assert.match(relief, /textureSampleGrad\(baseMap, baseSampler, shiftedUv/);
  assert.match(relief, /textureSampleGrad\(normalMap, normalSampler, shiftedUv/);
});
