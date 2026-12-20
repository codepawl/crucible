import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { heightShaderSource } from '../src/glaze-webgpu-height-wgsl.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { WEBGPU_WETNESS_SHADER } from '../src/glaze-webgpu-wetness-wgsl.js';
import { SOAKED_ROAD_ROUGHNESS_SCALE, WETNESS_CODE } from '../src/wetness-shader.js';

const glslSource = readFileSync(new URL('../src/shaders.js', import.meta.url), 'utf8');

function hashConstants(source) {
  return [...source.matchAll(/\b(\d{9,10})u\b/g)].map(match => match[1]);
}

test('a dry shader is the shader it was before wetness existed (#4363)', () => {
  for (const hasBaseMap of [false, true]) {
    const dry = createWebGpuOpaqueShader({ hasBaseMap });
    assert.equal(createWebGpuOpaqueShader({ hasBaseMap, wetness: null }), dry);
    assert.doesNotMatch(dry, /wetCellHash|wetPixelSize|wetCavity/);
  }
});

test('the wet shader reads the footprint before the unlit return and changes the surface where WebGL2 does (#4363)', () => {
  for (const options of [{ hasBaseMap: false }, { hasBaseMap: true }, { hasBaseMap: true, height: heightShaderSource() }]) {
    const wet = createWebGpuOpaqueShader({ ...options, wetness: WEBGPU_WETNESS_SHADER });
    const footprint = wet.indexOf('let wetPixelSize');
    const unlitReturn = wet.indexOf('if (tag > 9.5 && tag < 10.5)');
    const antiAliasing = wet.indexOf('let screenVariance', unlitReturn);
    const surface = wet.indexOf('var wetCavity = 1.0;');
    const reflectance = wet.indexOf('let baseReflectance', unlitReturn);
    const occlusion = wet.indexOf('occlusion *= wetCavity;');
    const reflected = wet.indexOf('var reflected = reflect(');
    assert.ok(footprint > 0 && footprint < unlitReturn, 'derivatives stay in uniform control flow');
    assert.ok(antiAliasing < surface && surface < reflectance, 'after the specular anti-aliasing, as the worldSurface slot');
    assert.ok(wet.indexOf('var occlusion = 1.0;') < occlusion && occlusion < reflected, 'the cavity multiplies the occlusion the maps set');
    assert.match(wet, /fn wetNoise\(position: vec3<f32>\) -> f32/);
    assert.match(wet, new RegExp(`roughness \\* ${SOAKED_ROAD_ROUGHNESS_SCALE.toFixed(2)}`));
  }
});

test('only a UV-mapped colour map gives the road its stone heights, read at the UV the colour is read at (#4363)', () => {
  const unmapped = WEBGPU_WETNESS_SHADER.surface({ hasBaseMap: false, height: null });
  assert.doesNotMatch(unmapped, /scannedRoad = 1\.0|baseMap/);
  const mapped = WEBGPU_WETNESS_SHADER.surface({ hasBaseMap: true, height: null });
  assert.match(mapped, /if \(hasBaseMapFlag && mapParameters\.box\.x <= 0\.0\)/);
  assert.match(mapped, /dot\(sampledBase\.rgb/);
  assert.match(mapped, /textureSampleLevel\(baseMap, baseSampler, input\.textureUv, 10\.0\)/);
  const relief = WEBGPU_WETNESS_SHADER.surface({ hasBaseMap: true, height: heightShaderSource() });
  assert.match(relief, /textureSampleLevel\(baseMap, baseSampler, shiftedUv, 10\.0\)/);
});

test('the WGSL keeps the WebGL2 noise hash and leaves water, fire and smoke dry (#4363)', () => {
  const glslHash = glslSource.slice(glslSource.indexOf('float wearCellHash'), glslSource.indexOf('float wearNoise'));
  assert.deepEqual(hashConstants(WEBGPU_WETNESS_SHADER.functions), hashConstants(glslHash));
  assert.match(WEBGPU_WETNESS_SHADER.functions, /vec3<i32>\(32768\)/);
  assert.match(WETNESS_CODE.worldSurface, /!TAG_WATER && !TAG_FIRE && !TAG_SMOKE/);
  const surface = WEBGPU_WETNESS_SHADER.surface({ hasBaseMap: false, height: null });
  assert.match(surface, /let wetSkipped = \(tag > 2\.5 && tag < 3\.5\) \|\| \(tag > 7\.5 && tag < 9\.5\);/);
  assert.match(surface, /let wetResponse = frame\.environmentBounce\.w;/);
});

test('the stone octaves and the footprint fades match the WebGL2 numbers (#4363)', () => {
  const numbers = source => [...source.matchAll(/\d+\.\d+/g)].map(match => Number(match[0]));
  const glslStones = WETNESS_CODE.declarations.slice(WETNESS_CODE.declarations.indexOf('float wetStone'), WETNESS_CODE.declarations.indexOf('float wetKeepOutDistance'));
  const wgslStones = WEBGPU_WETNESS_SHADER.functions.slice(WEBGPU_WETNESS_SHADER.functions.indexOf('fn wetStone'));
  assert.deepEqual(numbers(wgslStones), numbers(glslStones));
  const glslFades = WETNESS_CODE.worldSurface.match(/vec3 stoneFades = [^;]+;/)[0];
  const wgslFades = WEBGPU_WETNESS_SHADER.surface({ hasBaseMap: false, height: null }).match(/let stoneFades = [^;]+;/)[0];
  assert.deepEqual(numbers(wgslFades).filter(value => value < 0.1), numbers(glslFades).filter(value => value < 0.1));
});
