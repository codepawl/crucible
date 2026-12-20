import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mat4 } from 'gl-matrix';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import {
  DEFAULT_WIND_STRENGTH,
  FOLIAGE_TAG_CODE,
  GRASS_TAG_CODE,
  IMPOSTOR_TAG_CODE,
  canopyModeOf,
  foliageNoUvData,
  isValidLoop,
  isValidWindNumber,
  writeWindAndLoopUniforms,
} from '../src/glaze-webgpu-foliage.js';
import { WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  createWebGpuOpaqueShader,
  createWebGpuShadowShader,
  createWebGpuSkyShader,
  createWebGpuTintShadowShader,
} from '../src/glaze-webgpu-shaders.js';
import { createWebGpuObjectIdShader } from '../src/glaze-webgpu-object-id.js';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { applyWindHeading } from '../src/world-material-shader.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const quadGeometry = {
  positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};
const noUvGeometry = {
  positions: quadGeometry.positions,
  normals: quadGeometry.normals,
  indices: quadGeometry.indices,
};
const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const plainPart = (material = {}, extra = {}) => ({
  name: 'leaf',
  geometry: quadGeometry,
  matrix: identity,
  material: { color: [0.3, 0.55, 0.22], roughness: 0.7, ...material },
  ...extra,
});

async function withMockRenderer(parts, callback, options = {}) {
  const originalNavigator = globalThis.navigator;
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { hdr: false, ...options });
    try {
      await callback(renderer, mock);
    } finally {
      renderer.dispose();
    }
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true, writable: true });
  }
}

test('support check allows foliage, grass, impostor, windScale, frame.wind and frame.loop (#4363)', () => {
  for (const tag of ['foliage', 'grass', 'impostor']) {
    const verdict = supportsWebGpuGlazeScene([plainPart({ tag, windScale: 0.5 })]);
    assert.deepEqual(verdict, { supported: true, reasons: [], reason: null }, tag);
  }
  assert.equal(supportsWebGpuGlazeScene([plainPart({ tag: 'glitter' })]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([plainPart({ windScale: Number.NaN })]).supported, false);

  const baseFrame = { eye: [0, 1.5, 4], target: [0, 0.5, 0], fov: 45 };
  assert.deepEqual(supportsWebGpuGlazeFrame({ ...baseFrame, wind: 0.8, loop: { seconds: 6, effects: ['wind', 'water', 'sky'] } }), { supported: true, reasons: [], reason: null });
  assert.deepEqual(supportsWebGpuGlazeFrame({ ...baseFrame, wind: 0, loop: { seconds: 4 } }), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeFrame({ ...baseFrame, wind: Number.POSITIVE_INFINITY }).supported, false);
  assert.equal(supportsWebGpuGlazeFrame({ ...baseFrame, loop: { seconds: 0.1 } }).supported, false);
  assert.equal(supportsWebGpuGlazeFrame({ ...baseFrame, loop: { seconds: 4, effects: ['bogus'] } }).supported, false);
  assert.equal(isValidWindNumber(0.5), true);
  assert.equal(isValidWindNumber('0.5'), false);
  assert.equal(isValidLoop({ seconds: 4 }), true);
  assert.equal(isValidLoop('bad'), false);
});

test('foliage helpers pack windScale, impostor tag, (-1, -1) no-UV filler and loop uniforms (#4363)', () => {
  assert.equal(canopyModeOf({ tag: 'surface' }), 0);
  assert.equal(canopyModeOf({ tag: 'grass' }), 1);
  assert.equal(canopyModeOf({ tag: 'foliage' }), 2);
  assert.equal(canopyModeOf({ tag: 'impostor' }), 3);

  assert.equal(foliageNoUvData(quadGeometry, 4), null);
  const filled = foliageNoUvData(noUvGeometry, 4);
  assert.equal(filled.length, 8);
  assert.ok(filled.every(value => value === -1));

  const target = new Float32Array(WEBGPU_INSTANCE_FLOATS * 3);
  packWebGpuInstance(target, 0, plainPart({ tag: 'foliage', windScale: 0.4 }), false);
  packWebGpuInstance(target, 1, plainPart({ tag: 'grass' }), false);
  packWebGpuInstance(target, 2, plainPart({ tag: 'impostor', windScale: 1.5 }), true);
  assert.ok(Math.abs(target[27] - 0.4) < 1e-6);
  assert.equal(target[34], FOLIAGE_TAG_CODE);
  assert.equal(target[WEBGPU_INSTANCE_FLOATS + 27], 1);
  assert.equal(target[WEBGPU_INSTANCE_FLOATS + 34], GRASS_TAG_CODE);
  assert.ok(Math.abs(target[WEBGPU_INSTANCE_FLOATS * 2 + 27] - 1.5) < 1e-6);
  assert.equal(target[WEBGPU_INSTANCE_FLOATS * 2 + 34], IMPOSTOR_TAG_CODE);

  const floats = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeWindAndLoopUniforms(floats, FRAME_UNIFORM_OFFSETS, { wind: 0.9, loop: { seconds: 5, effects: ['wind', 'sky'] } }, { windHeading: 0.75 });
  assert.ok(Math.abs(floats[FRAME_UNIFORM_OFFSETS.windAndLoop] - 0.9) < 1e-6);
  assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 1], 5);
  assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 2], 0);
  assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 3], 5);
  assert.ok(Math.abs(floats[FRAME_UNIFORM_OFFSETS.explosionCenter + 3] - 0.75) < 1e-6);
});

test('shaders emit wind, leaf transmission, grass glow, impostor blending and sky loop WGSL (#4363)', () => {
  const sky = createWebGpuSkyShader();
  assert.match(sky, /fn loopedCloudCover\(/);
  assert.match(sky, /frame\.windAndLoop\.w > 0\.0/);

  const grass = createWebGpuOpaqueShader({ hasBaseMap: false, canopy: 1 });
  assert.match(grass, /fn grassWind\(/);
  assert.match(grass, /fn windOffset\(/);
  assert.match(grass, /@location\(2\) uv: vec2<f32>/);
  assert.match(grass, /@location\(3\) textureUv: vec2<f32>/);
  assert.match(grass, /vec3<f32>\(1\.1, 1\.25, 0\.55\)/);
  assert.doesNotMatch(grass, /fn leafTransmission\(/);
  assert.doesNotMatch(grass, /var world =/);

  const foliage = createWebGpuOpaqueShader({ hasBaseMap: true, canopy: 2, groundVisibility: true });
  assert.match(foliage, /fn leafTransmission\(/);
  assert.match(foliage, /\* 8\.0;/);
  assert.match(foliage, /\* 0\.08;/);
  assert.match(foliage, /max\(input\.groundSky, 0\.4\)/);
  assert.match(foliage, /if \(opacity > 1\.0\)/);
  assert.doesNotMatch(foliage, /!frontFacing\)/);

  const impostor = createWebGpuOpaqueShader({ hasBaseMap: true, canopy: 3 });
  assert.match(impostor, /fn impostorCard\(/);
  assert.match(impostor, /@location\(11\) cardViewBlend: vec4<f32>/);
  assert.match(impostor, /textureSampleGrad\(baseMap/);
  assert.match(impostor, /textureSampleGrad\(normalMap/);
  assert.match(impostor, /fn leafTransmission\(/);
  assert.doesNotMatch(impostor, /\* 8\.0;/);

  const swayShadow = createWebGpuShadowShader({ alphaMask: false, sway: true });
  assert.match(swayShadow, /fn windOffset\(/);
  assert.match(swayShadow, /@location\(2\) uv: vec2<f32>/);

  const impostorShadow = createWebGpuShadowShader({ alphaMask: true, impostor: true });
  assert.match(impostorShadow, /fn inverseColumn2\(/);
  assert.match(impostorShadow, /fn impostorCard\(/);
  assert.match(impostorShadow, /step\(vec2<f32>\(0\.5\), card\.viewBlend\.xy\)/);

  const tintImpostor = createWebGpuTintShadowShader({ impostor: true });
  assert.match(tintImpostor, /fn impostorCard\(/);

  const idSway = createWebGpuObjectIdShader({ sway: true });
  assert.match(idSway, /fn windOffset\(/);
  const idImpostor = createWebGpuObjectIdShader({ impostor: true });
  assert.match(idImpostor, /fn impostorCard\(/);
});

test('inverseColumn2 matches gl-matrix mat4.invert column 2 on ortho and perspective matrices (#4363)', () => {
  const determinant3 = (columnA, columnB, columnC) =>
    columnA[0] * (columnB[1] * columnC[2] - columnB[2] * columnC[1])
    + columnA[1] * (columnB[2] * columnC[0] - columnB[0] * columnC[2])
    + columnA[2] * (columnB[0] * columnC[1] - columnB[1] * columnC[0]);
  const inverseColumn2 = matrix => {
    const reduced = column => [matrix[column * 4], matrix[column * 4 + 1], matrix[column * 4 + 3]];
    const [reduced0, reduced1, reduced2, reduced3] = [reduced(0), reduced(1), reduced(2), reduced(3)];
    const cofactor = [
      determinant3(reduced1, reduced2, reduced3),
      -determinant3(reduced0, reduced2, reduced3),
      determinant3(reduced0, reduced1, reduced3),
      -determinant3(reduced0, reduced1, reduced2),
    ];
    const determinant = matrix[2] * cofactor[0] + matrix[6] * cofactor[1] + matrix[10] * cofactor[2] + matrix[14] * cofactor[3];
    return cofactor.map(value => value / determinant);
  };
  const view = mat4.lookAt(mat4.create(), [3, 5, 7], [0, 1, 0], [0, 1, 0]);
  for (const projection of [
    mat4.ortho(mat4.create(), -6, 6, -6, 6, 0.5, 40),
    mat4.perspective(mat4.create(), Math.PI / 4, 16 / 9, 0.2, 80),
  ]) {
    const combined = mat4.multiply(mat4.create(), projection, view);
    const inverted = mat4.invert(mat4.create(), combined);
    const got = inverseColumn2(combined);
    for (let row = 0; row < 4; row++) {
      assert.ok(Math.abs(got[row] - inverted[8 + row]) < 1e-5, `row ${row}: ${got[row]} vs ${inverted[8 + row]}`);
    }
  }
});

test('WebGPUGlazeRenderer draws foliage, UV-less grass and impostors and invalidates shadows on wind changes (#4363)', async () => {
  const parts = [
    plainPart({ tag: 'foliage', doubleSided: true, windScale: 0.6 }),
    plainPart({ tag: 'grass' }, { name: 'lawn', geometry: noUvGeometry }),
    plainPart({ tag: 'impostor', alphaMode: 'mask', alphaCutoff: 0.5 }, { name: 'tree-card' }),
  ];
  await withMockRenderer(parts, (renderer, mock) => {
    const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45, time: 0.5, wind: 0.7, loop: { seconds: 4 } };
    renderer.render(frame);
    const floats = renderer.frameUniformFloats;
    assert.ok(Math.abs(floats[FRAME_UNIFORM_OFFSETS.windAndLoop] - 0.7) < 1e-6);
    assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 1], 4);
    assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 2], 4);
    assert.equal(floats[FRAME_UNIFORM_OFFSETS.windAndLoop + 3], 4);
    assert.equal(renderer.shadowsDirty, false);

    // Changing time or wind marks shadows dirty for swaying shadow casters.
    const passesBefore = mock.created.renderPasses.length;
    renderer.render({ ...frame, time: 1.0 });
    assert.ok(mock.created.renderPasses.length > passesBefore);
    assert.equal(renderer.windState.time, 1.0);

    applyWindHeading(renderer, 0.5);
    assert.equal(renderer.windHeading, 0.5);
    assert.equal(renderer.shadowsDirty, true);
    renderer.render({ ...frame, time: 1.0, wind: undefined });
    assert.ok(Math.abs(renderer.frameUniformFloats[FRAME_UNIFORM_OFFSETS.windAndLoop] - DEFAULT_WIND_STRENGTH) < 1e-6);
    assert.ok(Math.abs(renderer.frameUniformFloats[FRAME_UNIFORM_OFFSETS.explosionCenter + 3] - 0.5) < 1e-6);
  });
});
