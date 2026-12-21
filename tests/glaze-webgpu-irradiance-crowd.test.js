import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IRRADIANCE_GRID_SAMPLER_BINDING,
  IRRADIANCE_GRID_TEXTURE_BINDING,
  IRRADIANCE_GRID_UNIFORM_BINDING,
  floatToSignedHalf,
  irradianceGridRefusal,
  isValidIrradianceGrid,
  packIrradianceGridHalfData,
  uploadWebGpuIrradianceGrid,
} from '../src/glaze-webgpu-irradiance-grid.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import { installCrowdShader } from '../src/shaders.js';
import { setCrowdFlushSampler } from '../src/flush-crowd.js';
import { uploadCrowdPoses } from '../src/glaze-webgpu-crowd-pose.js';

const TRIANGLE = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
};

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function makePart(material = {}, extra = {}) {
  return {
    name: 'mesh',
    geometry: TRIANGLE,
    matrix: Float32Array.from(IDENTITY),
    material: { color: [0.6, 0.5, 0.4], metallic: 0.1, roughness: 0.4, tag: 'surface', ...material },
    ...extra,
  };
}

function makeGrid(size = [2, 2, 2]) {
  const [nodesX, nodesY, nodesZ] = size;
  const data = new Float32Array(nodesX * nodesY * nodesZ * 16);
  data[0] = 0.5;
  data[1] = -0.25;
  data[12] = 0.8;
  return { size, origin: [-1, 0, -1], cellSize: 1.0, data };
}

test('floatToSignedHalf encodes signed IEEE 754 binary16 values accurately', () => {
  assert.equal(floatToSignedHalf(0), 0x0000);
  assert.equal(floatToSignedHalf(1), 0x3c00);
  assert.equal(floatToSignedHalf(-1), 0xbc00);
  assert.equal(floatToSignedHalf(0.5), 0x3800);
  assert.equal(floatToSignedHalf(-0.25), 0xb400);
  assert.equal(floatToSignedHalf(100000), 0x7bff);
  assert.equal(floatToSignedHalf(-100000), 0xfbff);
  assert.equal(floatToSignedHalf(Number.NaN), 0);

  const packed = packIrradianceGridHalfData(new Float32Array([1, -0.25, 0.5, -1]), 4);
  assert.deepEqual([...packed], [0x3c00, 0xb400, 0x3800, 0xbc00]);
});

test('irradianceGrid validates fields, enforces texture slot cap, caches 3D uploads and emits WGSL', () => {
  const grid = makeGrid([3, 2, 2]);
  assert.equal(isValidIrradianceGrid(grid), true);
  assert.equal(irradianceGridRefusal(makePart({ irradianceGrid: grid })), null);
  assert.equal(supportsWebGpuGlazeScene([makePart({ irradianceGrid: grid })]).supported, true);

  // Invalid grid shapes are refused with a permanent WebGPU limit tag.
  assert.match(supportsWebGpuGlazeScene([makePart({ irradianceGrid: {} })]).reason, /\(WebGPU limit\)$/);
  assert.match(irradianceGridRefusal(makePart({ irradianceGrid: { ...grid, cellSize: 0 } })), /cellSize/);
  assert.match(irradianceGridRefusal(makePart({ irradianceGrid: { ...grid, size: [600, 2, 2] } })), /irradianceGrid/);
  assert.match(irradianceGridRefusal(makePart({ irradianceGrid: { ...grid, data: new Float32Array(4) } })), /Float32Array/);

  // Texture slot limit: 5 base + height + detail + light + 2 layerMaps + 1 grid = 11 > 10.
  const linearMap = { image: { width: 4, height: 4 }, colorSpace: 'linear' };
  const srgbMap = { image: { width: 4, height: 4 }, colorSpace: 'srgb' };
  assert.match(
    irradianceGridRefusal(makePart({
      irradianceGrid: grid,
      heightMap: linearMap,
      heightScale: 0.05,
      detailNormalMap: linearMap,
      lightMap: srgbMap,
      layerMaps: { clearcoatTexture: linearMap, clearcoatRoughnessTexture: linearMap },
    })),
    /texture slots/,
  );

  // Cached 3D rgba16float upload reuses texture per grid object.
  const createdTextures = [];
  const writtenTextures = [];
  const fakeRenderer = {
    gpuTextures: [],
    gpuBuffers: [],
    device: {
      createTexture(descriptor) {
        const texture = { descriptor, createView: viewDescriptor => ({ viewDescriptor }) };
        createdTextures.push(texture);
        return texture;
      },
      createSampler: descriptor => ({ descriptor }),
      createBuffer: descriptor => ({ descriptor }),
      queue: {
        writeTexture(destination, data, layout, size) {
          writtenTextures.push({ destination, data, layout, size });
        },
        writeBuffer() {},
      },
    },
  };
  const first = uploadWebGpuIrradianceGrid(fakeRenderer, grid);
  const second = uploadWebGpuIrradianceGrid(fakeRenderer, grid);
  assert.equal(createdTextures.length, 1);
  assert.deepEqual(createdTextures[0].descriptor.size, [12, 2, 2]);
  assert.equal(createdTextures[0].descriptor.dimension, '3d');
  assert.equal(createdTextures[0].descriptor.format, 'rgba16float');
  assert.equal(writtenTextures[0].layout.bytesPerRow, 12 * 8);
  assert.equal(first.bytes, 3 * 2 * 2 * 16 * 2);
  assert.equal(second.bytes, 0);
  assert.equal(second.texture, first.texture);

  // WGSL bindings, sample function, occlusion and radiance hooks.
  const code = createWebGpuOpaqueShader({ hasBaseMap: false, irradianceGrid: true });
  assert.match(code, new RegExp(`@group\\(2\\) @binding\\(${IRRADIANCE_GRID_UNIFORM_BINDING}\\) var<uniform> irradianceGrid`));
  assert.match(code, new RegExp(`@group\\(2\\) @binding\\(${IRRADIANCE_GRID_TEXTURE_BINDING}\\) var irradianceGridTexture: texture_3d<f32>`));
  assert.match(code, new RegExp(`@group\\(2\\) @binding\\(${IRRADIANCE_GRID_SAMPLER_BINDING}\\) var irradianceGridSampler: sampler`));
  assert.match(code, /fn irradianceGridSample/);
  assert.match(code, /occlusion \*= min\(irradianceGridValue\.a, 1\.0\);/);
  assert.match(code, /radiance \+= color \* \(1\.0 - metallic\) \* irradianceGridValue\.rgb;/);
  assert.ok(code.indexOf('let irradianceGridValue') < code.indexOf('let envTerm = environmentLighting('), 'grid occlusion runs before environment lighting');
  assert.ok(litPipelineKey({ frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque', irradianceGrid: true }).includes(':irr'));
});

test('crowd parts draw on WebGPU without resolveCoplanar when a native transform or sampler is active', () => {
  const palette = new Float32Array(16);
  palette.set(IDENTITY);
  const crowdPart = makePart({}, { crowd: { data: palette } });

  // Native transform allows standard WebGPU scenes.
  installCrowdShader({ joint: 0, stride: 0, velocity: [0, 0, 1], spacing: [1, 0, 0] });
  assert.equal(supportsWebGpuGlazeScene([crowdPart]).supported, true);
  // Combining crowd with skin, morph or lods is refused with a permanent WebGPU limit tag.
  assert.match(supportsWebGpuGlazeScene([{ ...crowdPart, lods: [{ geometry: TRIANGLE, error: 2 }] }]).reason, /\(WebGPU limit\)$/);
  // Missing palette without sampler is refused with #4363.
  const emptyCrowd = makePart({}, { crowd: {} });
  assert.equal(supportsWebGpuGlazeScene([emptyCrowd]).supported, false);

  // Registered host sampler allows standard WebGPU scenes and uploads deformed pose buffers.
  setCrowdFlushSampler(emptyCrowd.crowd, part => Float32Array.from(part.geometry.positions, (value, index) => (index % 3 === 1 ? value + 2 : value)));
  try {
    assert.equal(supportsWebGpuGlazeScene([emptyCrowd]).supported, true);
    const writes = [];
    const batch = {
      parts: [emptyCrowd],
      positionBuffer: { id: 'pos' },
      normalBuffer: { id: 'norm' },
      castShadow: true,
      castsTintedShadow: false,
    };
    const fakeRenderer = {
      hasCrowd: true,
      batches: [batch],
      shadowsDirty: false,
      device: {
        queue: {
          writeBuffer(buffer, offset, data) {
            writes.push({ buffer, offset, data: Float32Array.from(data) });
          },
        },
      },
    };
    uploadCrowdPoses(fakeRenderer, { time: 0.5 });
    assert.equal(writes.length, 2);
    assert.equal(writes[0].buffer, batch.positionBuffer);
    assert.equal(writes[0].data[1], 2);
    assert.equal(writes[1].buffer, batch.normalBuffer);
    assert.equal(fakeRenderer.shadowsDirty, true);
  } finally {
    setCrowdFlushSampler(emptyCrowd.crowd, null);
  }
});
