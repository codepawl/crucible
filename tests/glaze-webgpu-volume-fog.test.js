import assert from 'node:assert/strict';
import test from 'node:test';

import { createCascadedShadows } from '../src/cascaded-shadows.js';
import { fogSkyVisibility } from '../src/fog-sky-visibility.js';
import { createWebGpuGlazeRenderer, WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { createWebGpuSkyShader, FRAME_UNIFORM_OFFSETS } from '../src/glaze-webgpu-shaders.js';
import * as volumeFogModule from '../src/glaze-webgpu-volume-fog.js';
import {
  createMeshVolumeShader,
  createWebGpuVolumeShader,
  EXPLOSION_POST_WGSL,
  LOCAL_VOLUME_UNIFORM_FLOATS,
  VOLUME_UNIFORM_FLOATS,
} from '../src/glaze-webgpu-volume-fog-wgsl.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { floatToHalf, registerVolumeGrid } from '../src/volume-grid.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

function closedBoxGeometry() {
  const positions = new Float32Array([
    -0.5, 0, -0.5,
    0.5, 0, -0.5,
    0.5, 1, -0.5,
    -0.5, 1, -0.5,
    -0.5, 0, 0.5,
    0.5, 0, 0.5,
    0.5, 1, 0.5,
    -0.5, 1, 0.5,
  ]);
  const normals = new Float32Array(24);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return { positions, normals, indices };
}

function makePart(name = 'box', materialOverrides = {}) {
  return {
    name,
    geometry: closedBoxGeometry(),
    matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.7, 0.6, 0.5], roughness: 0.5, metallic: 0.1, ...materialOverrides },
  };
}

function makeTinyVolumeGrid() {
  const resolution = [4, 4, 4];
  const total = 64;
  const density = new Uint16Array(total).fill(floatToHalf(0.8));
  const temperature = new Uint16Array(total).fill(floatToHalf(0.7));
  const flame = new Uint16Array(total).fill(floatToHalf(0.6));
  const velocityX = new Uint16Array(total).fill(floatToHalf(0.2));
  const velocityY = new Uint16Array(total).fill(floatToHalf(1.0));
  const velocityZ = new Uint16Array(total).fill(floatToHalf(0.0));
  return {
    kind: 'volume-grid',
    resolution,
    size: [2, 2, 2],
    channels: { density, temperature, flame, velocityX, velocityY, velocityZ },
  };
}

function makeFogField() {
  const width = 4;
  const height = 4;
  const data = new Float32Array(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    data[index * 4] = 0.8;
    data[index * 4 + 1] = 2.0;
    data[index * 4 + 2] = 0.25;
    data[index * 4 + 3] = -0.15;
  }
  return { width, height, data };
}

async function createMockRenderer(parts, options, envOptions = {}) {
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const restore = () => {
    if (previousDescriptor) Object.defineProperty(globalThis, 'navigator', previousDescriptor);
    else delete globalThis.navigator;
  };
  const environment = createMockWebGpuEnvironment(envOptions);
  installMockNavigator(environment);
  resetSharedWebGpuDevice();
  try {
    const renderer = await createWebGpuGlazeRenderer(environment.canvas, parts, options);
    return { renderer, environment, restore };
  } catch (error) {
    restore();
    resetSharedWebGpuDevice();
    throw error;
  }
}

test('volume fog WGSL variants keep exact layout sizes and valid feature specialization', () => {
  assert.equal(VOLUME_UNIFORM_FLOATS, 224);
  assert.equal(LOCAL_VOLUME_UNIFORM_FLOATS, 584);

  const fogOnly = createWebGpuVolumeShader({
    multisampled: true,
    reversedDepth: true,
    hasVolumeFog: true,
    hasField: true,
    hasDetail: true,
    hasLights: true,
    hasSky: true,
    hasLocal: false,
  });
  assert.match(fogOnly, /fn applyVolumeFog/);
  assert.match(fogOnly, /fn fogLightChords/);
  assert.match(fogOnly, /fn flowedNoise/);
  assert.match(fogOnly, /fogSkyVisibility/);
  assert.doesNotMatch(fogOnly, /fn applyLocalVolumes/);
  assert.doesNotMatch(fogOnly, /\blet from\b/);

  const localGridCloud = createWebGpuVolumeShader({
    multisampled: false,
    reversedDepth: false,
    hasVolumeFog: false,
    hasLocal: true,
    localKind: 'grid',
    hasMotion: true,
    hasNoiseOctaves: true,
    hasGridDetail: true,
    isCloud: true,
    preBloom: true,
  });
  assert.match(localGridCloud, /fn applyLocalVolumes/);
  assert.match(localGridCloud, /fn localGridMotionPosition/);
  assert.match(localGridCloud, /cloudDetailWeight/);
  assert.doesNotMatch(localGridCloud, /fn localVolumeShapeProfile/);
  assert.doesNotMatch(localGridCloud, /fn applyVolumeFog/);

  const meshWgsl = createMeshVolumeShader({ multisampled: true, reversedDepth: true });
  assert.match(meshWgsl, /@builtin\(front_facing\)/);
  assert.match(meshWgsl, /texture_depth_multisampled_2d/);

  assert.match(EXPLOSION_POST_WGSL.functions, /fn applyVolumeExplosion/);
  assert.match(createWebGpuSkyShader({ reversedDepth: true }), /fieldSunRadius/);
});

test('non-volume scenes never allocate WebGpuVolumeFog resources', async () => {
  const { renderer, environment, restore } = await createMockRenderer([makePart()], { hdr: true, depth: true, ground: false });
  try {
    renderer.render({ eye: [0, 1.5, 4], target: [0, 0.5, 0] });
    assert.equal(renderer.volumeFog, null);
    assert.equal(environment.created.renderPasses.some(pass => pass.label?.includes('volume')), false);
  } finally {
    renderer.dispose();
    restore();
    resetSharedWebGpuDevice();
  }
});

test('volumeFog runs post-volume pass, mip chain, fog field, fogSkyVisibility and single sun shadow with cascades', async () => {
  const cascades = createCascadedShadows({ count: 2 });
  const { renderer, environment, restore } = await createMockRenderer(
    [makePart()],
    { hdr: true, depth: true, ground: false, shadowCascades: cascades, fogSkyVisibility },
  );
  try {
    const field = makeFogField();
    renderer.setFogField(field);
    renderer.render({
      eye: [0, 1.5, 4],
      target: [0, 0.5, 0],
      time: 1.0,
      environment: {
        pointLights: [{ position: [1, 1.5, 1], color: [1, 0.6, 0.3], intensity: 4, range: 6 }],
        volumeFog: {
          density: 0.12,
          minimum: [-4, 0, -4],
          maximum: [4, 4, 4],
          steps: 16,
          glow: 0.5,
          detailOctaves: 2,
          detailAmount: 0.5,
        },
      },
    });
    assert.ok(renderer.volumeFog);
    assert.equal(renderer.volumeShadowWanted, true);
    assert.ok(renderer.shadowMapSize > 1, 'cascaded scene must keep single sun shadow map while volumeFog is active');
    const labels = environment.created.renderPasses.map(pass => pass.label);
    assert.ok(labels.includes('glaze-webgpu-volume-mip-0'));
    assert.ok(labels.includes('glaze-webgpu-volume-post-pass'));
    const textureLabels = environment.created.textures.map(texture => texture.label);
    assert.ok(textureLabels.includes('glaze-webgpu-fog-field'));
    assert.ok(textureLabels.includes('glaze-webgpu-fog-sky-visibility'));
    assert.ok(textureLabels.includes('glaze-webgpu-volume-mip-chain'));
    assert.ok(textureLabels.includes('glaze-webgpu-volume-post-output'));

    renderer.setFogField(null);
    renderer.resize(320, 180);
    assert.equal(renderer.volumeFog.postOutputTexture, null);
  } finally {
    renderer.dispose();
    restore();
    resetSharedWebGpuDevice();
  }
});

test('volumeFog and localVolumes enforce WebGL2 validation errors', async () => {
  const { renderer, restore } = await createMockRenderer([makePart()], { hdr: true, depth: false, ground: false });
  try {
    assert.throws(
      () => renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], environment: { volumeFog: { density: 0.05 } } }),
      /Volume fog requires depth:true, active HDR and an opaque canvas/,
    );
    assert.throws(
      () => renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], environment: { localVolumes: [{ shape: 'box', center: [0, 1, 0], size: [2, 2, 2], density: 0.5 }] } }),
      /Local volumes require depth:true, active HDR and an opaque canvas/,
    );
  } finally {
    renderer.dispose();
    restore();
    resetSharedWebGpuDevice();
  }

  const { renderer: depthRenderer, restore: restoreDepth } = await createMockRenderer([makePart()], { hdr: true, depth: true, ground: false });
  try {
    assert.throws(
      () => depthRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], time: Infinity, environment: { volumeFog: { density: 0.05 } } }),
      /Volume time must be finite/,
    );
    assert.throws(
      () => depthRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], environment: { lightDirection: [0, 0, 0], volumeFog: { density: 0.05 } } }),
      /Volume light direction must have a finite nonzero length/,
    );
  } finally {
    depthRenderer.dispose();
    restoreDepth();
    resetSharedWebGpuDevice();
  }
});

test('localVolumes supports pre-bloom emissive grid + fire lights + velocity + emission mask + closed mesh pass', async () => {
  registerVolumeGrid('unit-test-fire-grid', makeTinyVolumeGrid());
  const parts = [
    makePart('emitter', { emission: 2.0, emissiveColor: [1, 0.4, 0.1] }),
    makePart('shell', { color: [0.5, 0.5, 0.5] }),
  ];
  const { renderer, environment, restore } = await createMockRenderer(parts, { hdr: true, depth: true, ground: false });
  try {
    renderer.render({
      eye: [0, 1.5, 4],
      target: [0, 0.5, 0],
      effects: { bloom: { strength: 0.3, threshold: 0.8, radius: 1 } },
      environment: {
        volumeShutter: 0.05,
        localVolumes: [
          {
            shape: 'grid',
            grid: 'unit-test-fire-grid',
            center: [0, 1, 0],
            size: [2, 2, 2],
            density: 1.2,
            emission: [1, 0.4, 0.1],
            emissionStrength: 1.5,
            temperatureScale: 2400,
            blackbodyIntensity: 0.8,
            castShadow: true,
            lightsScene: true,
            scatter: 0.5,
            blur: 0.4,
            steps: 16,
          },
          {
            shape: 'mesh',
            part: 'shell',
            fit: 'mesh',
            density: 0.8,
            absorption: [0.5, 0.7, 0.9],
            emission: [0.2, 0.5, 0.8],
            emissionStrength: 0.5,
          },
        ],
      },
    });
    const labels = environment.created.renderPasses.map(pass => pass.label);
    assert.ok(labels.includes('glaze-webgpu-pass-emission'), 'shadowing volume over emissive part must draw emission mask');
    assert.ok(labels.includes('glaze-webgpu-mesh-volume-pass'), 'closed mesh volume must record mesh pass');
    assert.ok(labels.includes('glaze-webgpu-local-volumes-prebloom'), 'emissive local volume with bloom must composite before bloom');
    assert.ok(labels.indexOf('glaze-webgpu-local-volumes-prebloom') < labels.indexOf('glaze-webgpu-bloom-pass-0'));
    assert.equal(renderer.lighting.pointCount, 1, 'lightsScene: true must inject fire point light');
    const textureLabels = environment.created.textures.map(texture => texture.label);
    assert.ok(textureLabels.includes('glaze-webgpu-local-grid'));
    assert.ok(textureLabels.includes('glaze-webgpu-local-velocity'));
    assert.ok(textureLabels.includes('glaze-webgpu-local-mesh-volumes'));
    const meshTex = environment.created.textures.find(texture => texture.label === 'glaze-webgpu-local-mesh-volumes');
    assert.equal(meshTex.format, 'rgba16float', 'without float32-blendable mesh target falls back to rgba16float');
  } finally {
    renderer.dispose();
    restore();
    resetSharedWebGpuDevice();
  }
});

test('localVolumes cloud field sets fieldSunRadius and volumeExplosion uses explosion post pipeline', async () => {
  const { renderer, environment, restore } = await createMockRenderer([makePart()], { hdr: true, depth: true, world: true, ground: false });
  try {
    renderer.render({
      eye: [0, 1.5, 4],
      target: [0, 1.5, -2],
      volumeExplosion: true,
      explosionProgress: 0.6,
      environment: {
        localVolumes: [{
          shape: 'grid',
          cloud: { layout: 'field', seed: 3, coverage: 0.5, resolution: 32 },
          center: [0, 2.5, -2],
          size: [6, 2, 6],
          density: 0.6,
          scatter: 0.8,
          steps: 16,
        }],
      },
    });
    assert.ok(renderer.frameUniformFloats[FRAME_UNIFORM_OFFSETS.ambientAndWorld + 3] > 0, 'cloud field must populate fieldSunRadius');
    const explosionPipelines = environment.created.pipelines.filter(pipeline => pipeline.label?.includes('post-explosion'));
    assert.equal(explosionPipelines.length, 1);
  } finally {
    renderer.dispose();
    restore();
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer direct constructor accepts explicit volumeFogModule and disposes cleanly', () => {
  const environment = createMockWebGpuEnvironment({ features: ['float32-blendable'] });
  const backend = {
    device: environment.device,
    gpu: 'mock-gpu',
    canvas: environment.canvas,
    format: 'bgra8unorm',
    context: environment.canvas.getContext('webgpu'),
    resize() {},
    dispose() {},
  };
  const renderer = new WebGPUGlazeRenderer(backend, [makePart()], { hdr: true, depth: true, ground: false }, { volumeFogModule });
  renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], volumeExplosion: true, explosionProgress: 0.5 });
  assert.ok(renderer.volumeFog);
  assert.equal(renderer.volumeFog.meshFormat, 'rg32float');
  const uniformBuffer = renderer.volumeFog.volumeUniformBuffer;
  renderer.dispose();
  assert.equal(uniformBuffer.destroyed, true);
});
