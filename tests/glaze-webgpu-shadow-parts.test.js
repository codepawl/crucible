import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGlazeRenderer } from '../src/glaze-webgpu.js';
import { createWebGpuGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { WebGpuShadowLevels, castsShadowByDefault, compositeModeOf, shadowPartKey, shadowStateOf } from '../src/glaze-webgpu-shadow-parts.js';
import { WEBGPU_INSTANCE_FLOATS } from '../src/glaze-webgpu-resources.js';
import { createEnvironmentMap } from '../src/environment.js';
import { createWebGpuOpaqueShader, FRAME_UNIFORM_FLOATS } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { resetSharedWebGpuDevice } from '../src/webgpu-device.js';
import { createMockWebGpuEnvironment, installMockNavigator } from './helpers/webgpu-mock.js';

const fine = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
};
const coarse = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
const at = x => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0.5, 0, 1]);
const part = (name, extra = {}) => ({ name, geometry: fine, matrix: at(0), material: { color: [0.8, 0.4, 0.2], roughness: 0.4 }, ...extra });
const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };
const FIXED_SHADOW = { target: [0, 0, 0], extent: 4 };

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

const passNamed = (mock, label) => mock.created.renderPasses.filter(pass => pass.label === label);

test('the composite mode of a part is 1 for a holdout, 2 for a shadow catcher, and a part cannot be both (#4362)', () => {
  assert.equal(compositeModeOf(part('plain')), 0);
  assert.equal(compositeModeOf(part('hole', { holdout: true })), 1);
  assert.equal(compositeModeOf(part('catcher', { shadowCatcher: true })), 2);
  assert.throws(() => compositeModeOf(part('both', { holdout: true, shadowCatcher: true })), /holdout or a shadow catcher, not both: both/);
  assert.notEqual(shadowStateOf(part('plain')), shadowStateOf(part('only', { shadowOnly: true })));
  assert.notEqual(shadowPartKey(part('a'), () => 0), shadowPartKey(part('b', { holdout: true }), () => 0));
});

test('a shadow catcher casts no shadow unless castShadow says so, as on WebGL2 (#4362)', () => {
  assert.equal(castsShadowByDefault(part('plain')), true);
  assert.equal(castsShadowByDefault(part('catcher', { shadowCatcher: true })), false);
  assert.equal(castsShadowByDefault(part('catcher', { shadowCatcher: true, castShadow: true })), true);
  assert.equal(castsShadowByDefault(part('hidden', { castShadow: false })), false);
});

test('the lit shader ends a holdout with nothing and a shadow catcher with black whose alpha is the shadow (#4362)', () => {
  const normal = createWebGpuOpaqueShader({});
  const holdout = createWebGpuOpaqueShader({ compositeMode: 1 });
  const catcher = createWebGpuOpaqueShader({ compositeMode: 2 });
  assert.doesNotMatch(normal, /1\.0 - visibility\);\n  return outputColor/);
  assert.match(holdout, /outputColor = vec4<f32>\(0\.0\);\n {2}return outputColor;/);
  assert.match(catcher, /outputColor = vec4<f32>\(0\.0, 0\.0, 0\.0, 1\.0 - visibility\);\n {2}return outputColor;/);
  // The catcher always reads the shadow map, because its alpha is the visibility.
  assert.match(catcher, /\|\| true\);\n {2}var visibility/);
  assert.doesNotMatch(holdout, /\|\| true\);\n {2}var visibility/);
});

test('the WebGPU support check draws holdouts, shadow catchers, shadow-only parts and shadowLods (#4362)', () => {
  const lods = [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0.01 }];
  for (const fields of [{ holdout: true }, { shadowCatcher: true }, { shadowOnly: true }, { shadowLods: lods }]) {
    assert.deepEqual(supportsWebGpuGlazeScene([part('a', fields)], {}).reasons, [], JSON.stringify(Object.keys(fields)));
  }
});

test('a shadow-only part draws in the shadow pass and not in the colour pass (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const parts = [part('seen'), part('unseen', { shadowOnly: true, matrix: at(2) })];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false });
    renderer.render(frame);
    assert.equal(passNamed(mock, 'glaze-webgpu-shadow-pass')[0].indexedDraws, 2);
    assert.equal(passNamed(mock, 'glaze-webgpu-opaque-pass')[0].indexedDraws, 1);
    assert.throws(() => renderer.updateParts([part('seen'), part('unseen', { matrix: at(2) })]), /shadowOnly changes require a new renderer: unseen/);
    renderer.dispose();
  });
});

test('holdouts and shadow catchers get their own lit pipeline, shader and batch (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const parts = [part('plain'), part('hole', { holdout: true }), part('catcher', { shadowCatcher: true }), part('catcher-two', { shadowCatcher: true, matrix: at(1) })];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false });
    renderer.render(frame);
    const lit = mock.created.pipelines.filter(pipeline => pipeline.label?.startsWith('glaze-webgpu-lit-'));
    assert.equal(lit.length, 3);
    assert.equal(new Set(lit.map(pipeline => pipeline.fragment.module.code)).size, 3);
    // The two catchers share a batch, so the plain part, the holdout and the catchers make three batches that all draw in colour.
    assert.equal(passNamed(mock, 'glaze-webgpu-opaque-pass')[0].indexedDraws, 3);
    // A catcher is not a caster: only the plain part and the holdout cast into the shadow map.
    assert.equal(passNamed(mock, 'glaze-webgpu-shadow-pass')[0].indexedDraws, 2);
    assert.throws(() => renderer.updateParts([part('plain'), part('hole'), part('catcher', { shadowCatcher: true }), part('catcher-two', { shadowCatcher: true })]), /holdout, shadowCatcher and shadowOnly changes require a new renderer: hole/);
    renderer.dispose();
  });
});

test('auto applies the dense sample cap again after a resize (#4571)', async () => {
  await withMockRenderer(async mock => {
    const { canvas } = mock;
    canvas.clientWidth = 1;
    canvas.clientHeight = 1;
    const parts = [part('two triangles')];
    const options = { samples: 4, denseSamples: 1, pixelRatio: 1, ground: false };
    const renderer = await createGlazeRenderer(canvas, parts, options);
    assert.equal(renderer.device, mock.device);
    for (const [side, samples] of [[1, 1], [2, 4], [3, 4], [1, 1]]) {
      canvas.clientWidth = side;
      canvas.clientHeight = side;
      const previous = renderer.pipelines;
      const changed = samples !== renderer.samples;
      renderer.resize(side, side);
      renderer.render(frame);
      assert.equal(renderer.samples, samples);
      assert.equal(renderer.pipelines !== previous, changed);
      assert.equal(Boolean(renderer.msaaColorTexture), samples > 1);
    }
    renderer.dispose();
    await assert.rejects(createWebGpuGlazeRenderer(canvas, parts, { denseSamples: 2 }), /denseSamples must be 1, 4 or null/);
  });
});

test('auto uses the same pixel error for the visible mesh and its shadow (#4571)', async () => {
  await withMockRenderer(async mock => {
    const levels = [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0.001 }];
    const parts = [part('tree', { lods: levels, shadowLods: levels })];
    for (const [lodPixelError, indices] of [[0, 6], [4, 3]]) {
      const options = { ground: false, shadowBounds: FIXED_SHADOW, lodPixelError };
      assert.equal(supportsWebGpuGlazeScene(parts, options).supported, true);
      const renderer = await createGlazeRenderer(mock.canvas, parts, options);
      assert.equal(renderer.device, mock.device);
      renderer.render(frame);
      for (const label of ['glaze-webgpu-opaque-pass', 'glaze-webgpu-shadow-pass']) {
        const draw = passNamed(mock, label).at(-1);
        assert.deepEqual(draw.drawRecords.map(record => record.indexCount), [indices], label);
      }
      renderer.dispose();
    }
  });
});

test('WebGPU rejects invalid pixel error values like WebGL2 (#4571)', async () => {
  await withMockRenderer(async mock => {
    for (const lodPixelError of [-1, NaN, null, '1']) {
      await assert.rejects(createWebGpuGlazeRenderer(mock.canvas, [part('tree')], { lodPixelError }), /lodPixelError must be a number of 0 or more pixels/);
    }
  });
});

test('shadowLods draw the shadow of each instance from the level its texel size allows (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const levels = error => [{ geometry: fine, error: 0 }, { geometry: coarse, error }];
    const options = { ground: false, shadowBounds: FIXED_SHADOW };
    const draws = async (error, positions) => {
      const parts = positions.map((x, index) => part(`tree-${index}`, { matrix: at(x), shadowLods: levels(error) }));
      const before = mock.created.renderPasses.length;
      const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, options);
      renderer.render(frame);
      const shadow = mock.created.renderPasses.slice(before).find(pass => pass.label === 'glaze-webgpu-shadow-pass');
      renderer.dispose();
      return shadow.drawRecords;
    };
    // An error far under one texel takes every instance to the coarse level, written as a range of the shadow index buffer.
    const coarseDraws = await draws(1e-9, [-1, 0, 1]);
    assert.deepEqual(coarseDraws.map(({ indexCount, instanceCount }) => [indexCount, instanceCount]), [[3, 3]]);
    // An error of a kilometre keeps level 0, so the whole batch draws as it is.
    assert.deepEqual((await draws(1000, [-1, 0, 1])).map(({ indexCount, instanceCount, firstInstance }) => [indexCount, instanceCount, firstInstance]), [[6, 3, 0]]);
    // An instance far outside the light's frustum writes nothing.
    assert.deepEqual((await draws(1e-9, [-1, 0, 500])).map(({ indexCount, instanceCount }) => [indexCount, instanceCount]), [[3, 2]]);
    assert.deepEqual(await draws(1e-9, [500]), []);
  });
});

test('every shadow pass of a frame writes its own range of the shadow index buffer (#4362)', () => {
  const writes = [];
  const device = {
    createBuffer: descriptor => ({ ...descriptor }),
    createBindGroup: descriptor => ({ ...descriptor }),
    queue: { writeBuffer: (buffer, offset, data, dataOffset, size) => writes.push({ offset, size }) },
  };
  const geometry = { indexCount: 3 };
  const part = { name: 'tree', geometry: fine, shadowLods: [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0 }] };
  const gpuBuffers = [];
  const levels = new WebGpuShadowLevels(device, { part, deformed: false, alphaMode: 'opaque', instanceCount: 2, instanceBuffer: {}, layout: {}, getGeometryGpu: () => geometry, gpuBuffers });
  assert.deepEqual(gpuBuffers, [levels.indexBuffer]);
  const instanceData = new Float32Array(2 * WEBGPU_INSTANCE_FLOATS);
  for (let index = 0; index < 2; index++) instanceData.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index, 0, 0, 1], index * WEBGPU_INSTANCE_FLOATS);
  const batch = { instanceCount: 2, instanceData, bounds: { center: [0, 0, 0], radius: 1 } };
  const pass = { setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed() {} };
  const orthographic = new Float32Array([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, -0.5, 0, 0, 0, 0, 1]);
  levels.draw(pass, batch, { lightMatrix: orthographic, resolution: 2048, slot: 0, culling: true, withUv: false });
  levels.draw(pass, batch, { lightMatrix: orthographic, resolution: 2048, slot: 1, culling: true, withUv: false });
  assert.deepEqual(writes.map(write => write.offset), [0, 8]);
});

test('shadowLods on a part that cannot take levels throw what WebGL2 throws (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const lods = [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0.01 }];
    const build = parts => createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false });
    await assert.rejects(build([part('glass', { shadowLods: lods, material: { alphaMode: 'blend', opacity: 0.5 } })]), /shadowLods need rigid or swaying, opaque parts without assembly motion: glass/);
    await assert.rejects(build([part('no-own-level', { shadowLods: [{ geometry: coarse, error: 0 }, { geometry: fine, error: 1 }] })]), /lods must list level 0/);
    await assert.rejects(build([part('backwards', { shadowLods: [{ geometry: fine, error: 0.5 }, { geometry: coarse, error: 0.1 }] })]), /lods errors must be finite and not decrease/);
  });
});

test('disposing the renderer destroys the shadow index buffer (#4362)', async () => {
  await withMockRenderer(async (mock) => {
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [part('tree', { shadowLods: [{ geometry: fine, error: 0 }, { geometry: coarse, error: 0.01 }] })], { ground: false });
    renderer.dispose();
    const index = mock.created.buffers.find(buffer => buffer.label === 'glaze-webgpu-shadow-lod-idx');
    assert.ok(index);
    assert.equal(index.destroyed, true);
  });
});

test('light shading uses a single sample and four padded RGB irradiance coefficients (#4571)', async () => {
  await withMockRenderer(async mock => {
    const map = createEnvironmentMap({ width: 8, height: 4, data: Float32Array.from({ length: 96 }, (_, index) => index / 96) });
    const renderer = await createGlazeRenderer(mock.canvas, [part('sample')], {
      shading: 'light', environment: { map }, ground: false, samples: 4, hdr: true,
    });
    assert.equal(renderer.device, mock.device);
    renderer.render({ ...frame, environment: { map } });
    assert.equal(renderer.samples, 1);
    assert.equal(renderer.frameUniformFloats.length, FRAME_UNIFORM_FLOATS + 16);
    const coefficients = renderer.activeEnvironment.irradiance;
    for (let index = 0; index < 4; index++) {
      const start = FRAME_UNIFORM_FLOATS + index * 4;
      const rgb = Array.from(coefficients.slice(index * 3, index * 3 + 3), Math.fround);
      assert.deepEqual(Array.from(renderer.frameUniformFloats.slice(start, start + 4)), [...rgb, 0]);
    }
    const pipeline = renderer.pipelines.litPipelines.values().next().value;
    assert.match(pipeline.fragment.module.code, /lightHalf/);
    assert.match(pipeline.fragment.module.code, /frame.firstOrder/);
    assert.doesNotMatch(createWebGpuOpaqueShader({}), /lightHalf|firstOrder/);
    renderer.dispose();
    await assert.rejects(createWebGpuGlazeRenderer(mock.canvas, [part('invalid')], { shading: 'flat' }), /shading.*full.*light/);
  });
});
