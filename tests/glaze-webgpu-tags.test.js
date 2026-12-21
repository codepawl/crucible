import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { ASSEMBLY_INSTANCE_OFFSET, WEBGPU_INSTANCE_FLOATS, packWebGpuInstance } from '../src/glaze-webgpu-resources.js';
import { FRAME_UNIFORM_OFFSETS, createWebGpuOpaqueShader, createWebGpuShadowShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeFrame, supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { HAIR_TAG_CODE, isValidAssembly, isValidRetro, retroKeyOf, retroModeOf } from '../src/glaze-webgpu-tags.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const geometry = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
};
const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]);
const part = (material = {}, extra = {}) => ({
  name: 'card',
  geometry,
  matrix: identity,
  material: { color: [0.8, 0.4, 0.2], roughness: 0.4, ...material },
  ...extra,
});
const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };

async function withMockRenderer(callback) {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    await callback(mock);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
}

test('support check allows armor, hair, fire, smoke, retro, inspection, explosionProgress and assembly (#4363)', () => {
  for (const tag of ['armor', 'hair', 'fire', 'smoke']) {
    assert.deepEqual(supportsWebGpuGlazeScene([part({ tag })]).reasons, [], tag);
  }
  assert.equal(supportsWebGpuGlazeScene([part({ tag: 'glitter' })]).supported, false);
  assert.deepEqual(supportsWebGpuGlazeScene([part({ retro: { vertexSnap: [160, 120] } })]).reasons, []);
  assert.deepEqual(supportsWebGpuGlazeScene([part({ retro: { affineUV: true } })]).reasons, []);
  assert.deepEqual(supportsWebGpuGlazeScene([part({ retro: { vertexSnap: [320, 240], affineUV: true } })]).reasons, []);
  assert.equal(supportsWebGpuGlazeScene([part({ retro: { vertexSnap: [8, 8] } })]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([part({ retro: {} })]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([part({ retro: { affineUV: false } })]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([part({ retro: { bogus: 1 } })]).supported, false);

  assert.deepEqual(supportsWebGpuGlazeScene([part({}, { assembly: { offset: [0, 1, 0], detailOffset: [0, 0.5, 0] } })]).reasons, []);
  assert.equal(supportsWebGpuGlazeScene([part({}, { assembly: { offset: [NaN, 0, 0] } })]).supported, false);
  assert.deepEqual(supportsWebGpuGlazeScene([part({}, { assembly: { offset: [0, 1, 0] }, lods: [{ geometry, error: 0 }, { geometry, error: 0.2 }] })]).reasons, []);
  assert.deepEqual(supportsWebGpuGlazeScene([part({}, { assembly: { offset: [0, 1, 0] }, shadowLods: [{ geometry, error: 0 }, { geometry, error: 0.2 }] })]).reasons, []);

  assert.deepEqual(supportsWebGpuGlazeFrame({
    ...frame,
    armorColor: [0.2, 0.4, 0.7],
    armorSurface: [0.9, 0.25],
    inspection: true,
    explosionProgress: 0.4,
    assemblyAmount: 0.6,
  }).reasons, []);
});

test('retro and assembly helpers validate and pack instance records cleanly (#4363)', () => {
  assert.equal(isValidRetro({ vertexSnap: [160, 120] }), true);
  assert.equal(isValidRetro({ affineUV: true }), true);
  assert.equal(isValidRetro(null), false);
  assert.equal(isValidAssembly({ offset: [1, 2, 3] }), true);
  assert.equal(isValidAssembly({ detailOffset: [1, 2] }), false);
  assert.equal(retroModeOf({ retro: { vertexSnap: [160, 120] } }), 1);
  assert.equal(retroModeOf({ retro: { affineUV: true } }), 2);
  assert.equal(retroKeyOf({ retro: { vertexSnap: [160, 120], affineUV: true } }), '160x120:1');

  const data = new Float32Array(WEBGPU_INSTANCE_FLOATS);
  const changed = packWebGpuInstance(data, 0, part(
    { tag: 'hair', retro: { vertexSnap: [160, 120], affineUV: true } },
    { assembly: { offset: [1, 2, 3], detailOffset: [4, 5, 6] } },
  ), false);
  assert.equal(changed, true);
  assert.equal(data[34], HAIR_TAG_CODE);
  assert.deepEqual(Array.from(data.slice(ASSEMBLY_INSTANCE_OFFSET, ASSEMBLY_INSTANCE_OFFSET + 8)), [1, 2, 3, 160, 4, 5, 6, 120]);
});

test('shaders emit armor, inspection, fire, smoke, hair, retro and assembly WGSL (#4363)', () => {
  const plain = createWebGpuOpaqueShader({});
  assert.match(plain, /frame\.armorColorAndInspection\.xyz/);
  assert.match(plain, /frame\.armorSurfaceAndDeform\.x/);
  assert.match(plain, /if \(frame\.armorColorAndInspection\.w > 0\.5\)/);
  assert.match(plain, /instance\.assemblyOffset\.xyz \* assemblyAmount/);
  assert.match(plain, /mix\(frame\.explosionCenter\.xyz, assembledWorld\.xyz/);
  assert.doesNotMatch(plain, /fn hairRadiance/);
  assert.doesNotMatch(plain, /retroSnap/);

  const hair = createWebGpuOpaqueShader({ hair: true });
  assert.match(hair, /fn hairRadiance/);
  assert.match(hair, /fn strandSpecular/);

  const retroAffine = createWebGpuOpaqueShader({ retro: 2, hasBaseMap: true });
  assert.match(retroAffine, /@location\(3\) @interpolate\(linear\) textureUv: vec2<f32>/);
  assert.match(retroAffine, /retroSnap/);

  const shadow = createWebGpuShadowShader({});
  assert.match(shadow, /instance\.assemblyOffset\.xyz \* assemblyAmount/);
});

test('WebGPUGlazeRenderer uploads armor/inspection/explosion/assembly uniforms and redraws shadows when assemblyAmount changes (#4363)', async () => {
  await withMockRenderer(async (mock) => {
    const assembled = part({ tag: 'armor' }, { assembly: { offset: [0, 1.5, 0], detailOffset: [0, 0.5, 0] } });
    const hairPart = part({ tag: 'hair' });
    const retroPart = part({ retro: { vertexSnap: [160, 120], affineUV: true } });
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [assembled, hairPart, retroPart], {
      ground: false,
      environment: { explosionCenter: [1, 2, 3] },
    });

    renderer.render({
      ...frame,
      armorColor: [0.1, 0.2, 0.3],
      armorSurface: [0.95, 0.2],
      inspection: true,
      explosionProgress: 0.5,
      assemblyAmount: 0,
    });
    const floats = renderer.frameUniformFloats;
    assert.deepEqual(Array.from(floats.slice(FRAME_UNIFORM_OFFSETS.armorColorAndInspection, FRAME_UNIFORM_OFFSETS.armorColorAndInspection + 4)).map(v => Math.round(v * 100) / 100), [0.1, 0.2, 0.3, 1]);
    assert.deepEqual(Array.from(floats.slice(FRAME_UNIFORM_OFFSETS.armorSurfaceAndDeform, FRAME_UNIFORM_OFFSETS.armorSurfaceAndDeform + 4)).map(v => Math.round(v * 100) / 100), [0.95, 0.2, 0.5, 0]);
    assert.deepEqual(Array.from(floats.slice(FRAME_UNIFORM_OFFSETS.explosionCenter, FRAME_UNIFORM_OFFSETS.explosionCenter + 3)), [1, 2, 3]);

    const shadowPasses = () => mock.created.renderPasses.filter(pass => pass.label === 'glaze-webgpu-shadow-pass');
    assert.equal(shadowPasses().length, 1);

    // Unchanged assemblyAmount reuses the shadow map.
    renderer.render({ ...frame, assemblyAmount: 0 });
    assert.equal(shadowPasses().length, 1);

    // Changing assemblyAmount invalidates and redraws the shadow map.
    renderer.render({ ...frame, assemblyAmount: 0.75 });
    assert.equal(shadowPasses().length, 2);
    assert.equal(floats[FRAME_UNIFORM_OFFSETS.armorSurfaceAndDeform + 3], 0.75);

    // Changing retro on a part throws like WebGL2.
    assert.throws(() => renderer.updateParts([assembled, hairPart, part({ retro: { vertexSnap: [320, 240] } })]), /Retro changes require a new renderer/);

    renderer.dispose();
  });
});

test('WebGPUGlazeRenderer applies assembly offset to lods and shadowLods selection (#4363)', async () => {
  await withMockRenderer(async (mock) => {
    const coarse = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const fine = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const lods = [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0.1 }];
    const assembledLod = part({}, {
      geometry: fine,
      assembly: { offset: [0, 0, -40], detailOffset: [0, 0, -20] },
      lods,
      shadowLods: lods,
    });
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [assembledLod], {
      ground: false,
      culling: true,
      lodPixelError: 1,
    });
    // At assemblyAmount 0 the part is close to the camera and draws the fine level (2 triangles).
    renderer.render({ ...frame, assemblyAmount: 0 });
    assert.equal(renderer.stats.trianglesDrawn, 2);
    // At assemblyAmount 1 the assembly offset shifts the part far away so LOD 1 (1 triangle) is chosen.
    renderer.render({ ...frame, assemblyAmount: 1 });
    assert.equal(renderer.stats.trianglesDrawn, 1);
    renderer.dispose();
  });
});
