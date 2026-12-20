import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import {
  LOCAL_SHADOW_ATLAS_BINDING,
  LOCAL_SHADOW_UNIFORM_BINDING,
  LOCAL_SHADOW_UNIFORM_BYTES,
  LOCAL_SHADOW_UNIFORM_FLOATS,
  syncAreaLightShadowCasters,
} from '../src/glaze-webgpu-local-shadows.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { createLightingState, updateLightingState } from '../src/lighting.js';
import { SHADOW_ATLAS_WIDTH, SHADOW_TILE_SIZE } from '../src/local-shadows.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const box = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};
const part = {
  name: 'card',
  geometry: box,
  matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]),
  material: { color: [0.8, 0.4, 0.2], roughness: 0.4 },
};
const point = { position: [0, 3, 1], color: [1, 0.9, 0.8], intensity: 10, castShadow: true };
const spot = { position: [-1, 3, 2], direction: [0.2, -1, -0.5], angle: 0.6, color: [0.8, 0.9, 1], intensity: 14, castShadow: true };
const area = { position: [1, 3, 1], direction: [-0.3, -1, -0.3], up: [0, 0, 1], width: 2, height: 1, color: [1, 0.8, 0.6], intensity: 16, castShadow: true };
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

test('lit WGSL binds the local shadow atlas and calls the point, spot and soft area filters (#4362)', () => {
  const shader = createWebGpuOpaqueShader({});
  assert.match(shader, new RegExp(`@group\\(0\\) @binding\\(${LOCAL_SHADOW_ATLAS_BINDING}\\) var localShadowAtlas: texture_depth_2d;`));
  assert.match(shader, new RegExp(`@group\\(0\\) @binding\\(${LOCAL_SHADOW_UNIFORM_BINDING}\\) var<uniform> localShadows: LocalShadowUniforms;`));
  assert.match(shader, /fn pointShadowFace\(fromLight: vec3<f32>\) -> i32/);
  assert.match(shader, /fn localShadowVisibility\(/);
  assert.match(shader, /fn softLocalShadow\(/);
  assert.equal(LOCAL_SHADOW_UNIFORM_BYTES, LOCAL_SHADOW_UNIFORM_FLOATS * 4);
  assert.equal(LOCAL_SHADOW_UNIFORM_BYTES % 16, 0);
});

test('syncAreaLightShadowCasters assigns tiles and refuses non-boolean castShadow or atlas overflow (#4362)', () => {
  const environment = { pointLights: [point], spotLights: [spot], areaLights: [{ ...area, castShadow: false }, area] };
  const state = updateLightingState(createLightingState(), environment);
  syncAreaLightShadowCasters(state, environment);
  assert.equal(state.pointShadows[0], 0);
  assert.equal(state.spotParameters[2], 6);
  assert.equal(state.areaPositions[3], -1);
  assert.equal(state.areaPositions[7], 7);
  assert.equal(state.shadowCasters.length, 8);

  const badEnv = { areaLights: [{ ...area, castShadow: 'yes' }] };
  const badState = updateLightingState(createLightingState(), badEnv);
  assert.throws(() => syncAreaLightShadowCasters(badState, badEnv), /Area light castShadow must be true or false/);

  const fullEnv = { pointLights: [point, point, point, point], areaLights: [area] };
  const fullState = updateLightingState(createLightingState(), fullEnv);
  assert.throws(() => syncAreaLightShadowCasters(fullState, fullEnv), /atlas holds 24/);
});

test('WebGPUGlazeRenderer allocates, draws, caches and grows the local shadow atlas on demand (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part], { ground: false, environment: { spotLights: [spot] } });
    assert.equal(supportsWebGpuGlazeScene([part], { environment: { pointLights: [point], spotLights: [spot], areaLights: [area] } }).supported, true);

    renderer.render(frame);
    const localPasses = () => mock.created.renderPasses.filter(pass => pass.label === 'glaze-webgpu-local-shadow-pass');
    assert.equal(localPasses().length, 1);
    assert.deepEqual(localPasses()[0].viewports, [{ x: 0, y: 0, width: SHADOW_TILE_SIZE, height: SHADOW_TILE_SIZE, minDepth: 0, maxDepth: 1 }]);
    assert.equal(renderer.localShadows.atlasHeight, SHADOW_TILE_SIZE);
    assert.equal(renderer.localShadows.byteLength(), SHADOW_ATLAS_WIDTH * SHADOW_TILE_SIZE * 4);
    assert.equal(renderer.frameBindGroup.entries.find(entry => entry.binding === LOCAL_SHADOW_ATLAS_BINDING).resource.textureLabel, 'glaze-webgpu-local-shadow-atlas');

    // A second frame with unchanged casters and lights reuses the atlas without redrawing it.
    renderer.render(frame);
    assert.equal(localPasses().length, 1);

    // Adding a shadowed point light (6 tiles) and a shadowed area light (1 tile) grows the atlas to 2 rows (8 tiles).
    const allThree = { pointLights: [point], spotLights: [spot], areaLights: [area] };
    renderer.render({ ...frame, environment: allThree });
    assert.equal(localPasses().length, 2);
    assert.equal(localPasses()[1].viewports.length, 8);
    assert.deepEqual(localPasses()[1].viewports[7], { x: 3 * SHADOW_TILE_SIZE, y: SHADOW_TILE_SIZE, width: SHADOW_TILE_SIZE, height: SHADOW_TILE_SIZE, minDepth: 0, maxDepth: 1 });
    assert.equal(renderer.localShadows.atlasHeight, SHADOW_TILE_SIZE * 2);
    assert.equal(renderer.localShadows.viewportAndFlags[1], 1);

    // Turning shadows off skips the pass and clears the active flag; moving a caster while off forces a redraw when shadows return.
    renderer.render({ ...frame, environment: { spotLights: [{ ...spot, castShadow: false }] } });
    assert.equal(localPasses().length, 2);
    assert.equal(renderer.localShadows.viewportAndFlags[1], 0);

    part.matrix[12] = 0.5;
    renderer.updateParts([part]);
    renderer.render({ ...frame, environment: { spotLights: [{ ...spot, castShadow: false }] } });
    renderer.render({ ...frame, environment: allThree });
    assert.equal(localPasses().length, 3);

    const atlasTexture = renderer.localShadows.atlasTexture;
    renderer.dispose();
    assert.equal(atlasTexture.destroyed, true);
  });
});

test('a scene without local shadows allocates no atlas texture and reports zero local shadow bytes (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part], { ground: false });
    renderer.render(frame);
    assert.equal(renderer.localShadows.atlasTexture, null);
    assert.equal(renderer.localShadows.byteLength(), 0);
    assert.equal(mock.created.renderPasses.some(pass => pass.label === 'glaze-webgpu-local-shadow-pass'), false);
    renderer.dispose();
  });
});
