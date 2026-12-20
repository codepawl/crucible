import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCascadedShadows } from '../src/cascaded-shadows.js';
import { CASCADE_UNIFORM_FLOATS, WebGpuCascades, cascadeShaderSource } from '../src/glaze-webgpu-cascades.js';
import { createEnvironmentMap } from '../src/environment.js';
import {
  createWebGpuEnvironmentBackgroundShader,
  createWebGpuOpaqueShader,
  createWebGpuPostShader,
  createWebGpuShadowShader,
  createWebGpuSkyShader,
  createWebGpuTintShadowShader,
  FRAME_UNIFORM_BYTES,
  FRAME_UNIFORM_OFFSETS,
  WEBGPU_INSTANCE_BYTES,
} from '../src/glaze-webgpu-shaders.js';
import { COAT_INSTANCE_OFFSET } from '../src/glaze-webgpu-surface-lobes.js';
import { SHEEN_INSTANCE_OFFSET } from '../src/glaze-webgpu-sheen.js';
import { LIGHT_LINK_INSTANCE_OFFSET } from '../src/glaze-webgpu-light-links.js';
import { SUBSURFACE_INSTANCE_OFFSET } from '../src/glaze-webgpu-subsurface.js';
import { createWebGpuEnvironmentResources, float32ToFloat16, packRgbaFloat16 } from '../src/glaze-webgpu-environment.js';
import { PROBE_BINDING, packProbeUniforms } from '../src/glaze-webgpu-probe-wgsl.js';
import { setFlushOrder } from '../src/depth-layer.js';
import { CASCADE_UNIFORM_BYTES, createPreferredGlazeBackend, createWebGpuGlazeRenderer, supportsWebGpuGlazeScene, WebGPUGlazeRenderer } from '../src/glaze-backend-webgpu.js';
import { createGlazeRenderer } from '../src/glaze-webgpu.js';
import { createSkinPose } from '../src/skinning.js';
import { createMorphPose } from '../src/morph.js';
import { VIEW_TRANSFORM_NAMES } from '../src/view-transform-names.js';
import { resetSharedWebGpuDevice, sharedWebGpuDevice } from '../src/webgpu-device.js';

function createMockWebGpuEnvironment({ features = [], timestampPairs = [] } = {}) {
  const created = {
    buffers: [],
    textures: [],
    querySets: [],
    queryResolves: 0,
    pipelines: [],
    renderPasses: [],
    submittedCommands: 0,
    unconfigured: 0,
    writeBuffers: [],
    writeTextures: [],
    textureCopies: [],
  };
  const featureSet = new Set(features);
  const device = {
    features: featureSet,
    limits: {
      maxStorageBuffersPerShaderStage: 16,
      maxStorageBufferBindingSize: 1 << 30,
      maxBufferSize: 1 << 30,
      minUniformBufferOffsetAlignment: 256,
    },
    lost: new Promise(() => {}),
    queue: {
      writeBuffer(buffer, offset, _data, _dataOffset, byteLength) {
        created.writeBuffers.push({ label: buffer.label, offset, byteLength });
      },
      writeTexture(destination, data, _layout, size) {
        created.writeTextures.push({ label: destination.texture.label, origin: destination.origin, size, length: data.length });
      },
      submit(commands) {
        created.submittedCommands += commands.length;
      },
    },
    createBuffer(descriptor) {
      const arrayBuffer = new ArrayBuffer(descriptor.size ?? 16);
      const buffer = {
        ...descriptor,
        destroyed: false,
        async mapAsync() {},
        getMappedRange(offset = 0, size = arrayBuffer.byteLength) {
          const view = new BigUint64Array(arrayBuffer);
          for (let index = 0; index < timestampPairs.length; index++) {
            const [start, end] = timestampPairs[index];
            view[index * 2] = BigInt(start);
            view[index * 2 + 1] = BigInt(end);
          }
          return arrayBuffer.slice(offset, offset + size);
        },
        unmap() {},
        destroy() { this.destroyed = true; },
      };
      created.buffers.push(buffer);
      return buffer;
    },
    createQuerySet(descriptor) {
      const querySet = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; } };
      created.querySets.push(querySet);
      return querySet;
    },
    createTexture(descriptor) {
      const texture = {
        ...descriptor,
        destroyed: false,
        destroy() { this.destroyed = true; },
        createView(viewDescriptor = {}) { return { textureLabel: descriptor.label, ...viewDescriptor }; },
      };
      created.textures.push(texture);
      return texture;
    },
    createSampler(descriptor) {
      return { ...descriptor };
    },
    createShaderModule(descriptor) {
      return { ...descriptor };
    },
    createBindGroupLayout(descriptor) {
      return { ...descriptor };
    },
    createBindGroup(descriptor) {
      return { ...descriptor };
    },
    createPipelineLayout(descriptor) {
      return { ...descriptor };
    },
    createRenderPipeline(descriptor) {
      const pipeline = { ...descriptor };
      created.pipelines.push(pipeline);
      return pipeline;
    },
    createCommandEncoder(descriptor) {
      return {
        label: descriptor?.label,
        beginRenderPass(passDescriptor) {
          const passRecord = {
            label: passDescriptor.label,
            resolveTarget: passDescriptor.colorAttachments?.[0]?.resolveTarget ?? null,
            colorView: passDescriptor.colorAttachments?.[0]?.view ?? null,
            depthStoreOp: passDescriptor.depthStencilAttachment?.depthStoreOp ?? null,
            timestampWrites: passDescriptor.timestampWrites ?? null,
            drawCalls: 0,
            indexedDraws: 0,
            drawRecords: [],
            viewports: [],
            frameBindGroups: [],
          };
          created.renderPasses.push(passRecord);
          return {
            setPipeline() {},
            setBindGroup(index, group) {
              if (index === 0) passRecord.frameBindGroups.push(group);
            },
            setVertexBuffer() {},
            setIndexBuffer() {},
            setViewport(x, y, width, height, minDepth, maxDepth) {
              passRecord.viewports.push({ x, y, width, height, minDepth, maxDepth });
            },
            draw(vertexCount) {
              passRecord.drawCalls += 1;
              passRecord.drawRecords.push({ kind: 'draw', vertexCount });
            },
            drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
              passRecord.indexedDraws += 1;
              passRecord.drawRecords.push({ kind: 'drawIndexed', indexCount, instanceCount, firstIndex, baseVertex, firstInstance });
            },
            end() {},
          };
        },
        resolveQuerySet() {
          created.queryResolves += 1;
        },
        copyBufferToBuffer() {},
        copyTextureToBuffer(source, destination) {
          created.textureCopies.push({ source: source.texture.label, buffer: destination.buffer.label, offset: destination.offset });
        },
        finish() {
          return { encoded: true };
        },
      };
    },
  };
  const adapter = {
    info: { vendor: 'nvidia', architecture: 'ampere' },
    features: featureSet,
    limits: device.limits,
    async requestDevice() {
      return device;
    },
  };
  const webgpuContext = {
    configure(config) {
      this.configured = config;
    },
    unconfigure() {
      created.unconfigured += 1;
    },
    getCurrentTexture() {
      return { createView() { return { swapView: true }; } };
    },
  };
  const canvas = {
    width: 640,
    height: 360,
    getContext(kind) {
      if (kind === 'webgpu') return webgpuContext;
      return null;
    },
  };
  return { adapter, device, canvas, webgpuContext, created };
}

test('WebGPU shaders cover shadow, sky, environment background, post FXAA, and all view transforms', () => {
  assert.equal(FRAME_UNIFORM_BYTES % 16, 0);
  assert.equal(WEBGPU_INSTANCE_BYTES, 272, '11 base vec4s, the coat and sheen lobes, the light linking vec4, two subsurface vec4s and the moss vec4');
  assert.ok(LIGHT_LINK_INSTANCE_OFFSET >= 52 && LIGHT_LINK_INSTANCE_OFFSET + 4 <= SUBSURFACE_INSTANCE_OFFSET, 'the light link mask sits after the sheen lobe and before the subsurface vec4s');
  const shadow = createWebGpuShadowShader();
  assert.match(shadow, /clipPosition\.z = 0\.5 \* \(clipPosition\.z \+ clipPosition\.w\)/);
  assert.match(shadow, /visibleIndices\[instanceIndex\]/);
  const maskShadow = createWebGpuShadowShader({ alphaMask: true });
  assert.match(maskShadow, /fn fragmentMaskMain/);
  const tintShadow = createWebGpuTintShadowShader();
  // WebGL2's tint shadow: what the caster lets through, blended toward white by its coverage (0 passes for blend casters, #4363).
  assert.match(tintShadow, /mix\(vec3<f32>\(1\.0\), passing, coverage\)/);
  assert.match(tintShadow, /dpdx\(input\.clipPosition\.z\)/);
  assert.match(tintShadow, /biasedDepth/);
  assert.match(tintShadow, /textureSampleCompareLevel/);
  const sky = createWebGpuSkyShader();
  assert.match(sky, /frame\.skyTopAndTime/);
  assert.match(sky, /frame\.hdrAndEnvironment\.x > 0\.5/);
  for (const name of VIEW_TRANSFORM_NAMES) {
    const shader = createWebGpuOpaqueShader({ viewTransform: name });
    assert.match(shader, /textureSampleCompareLevel/);
    assert.match(shader, /environmentIrradianceGrid/);
    assert.match(shader, /multipleScatterGain/);
    assert.match(shader, /blendedOutput/);
    assert.match(shader, /0\.5 - ndc\.y \* 0\.5/);
    const envBg = createWebGpuEnvironmentBackgroundShader({ viewTransform: name });
    assert.match(envBg, /environmentRadiance/);
    assert.match(envBg, /selectedViewTransform/);
    const post = createWebGpuPostShader({ viewTransform: name });
    assert.match(post, /selectedViewTransform/);
    assert.match(post, /pow\(mapped, vec3<f32>\(1\.0 \/ 2\.2\)\)/);
    assert.doesNotMatch(post, /undefined/, `${name} has a WGSL curve`);
  }
  assert.match(createWebGpuPostShader({ viewTransform: 'filmic' }), /filmicSamples/);
  assert.doesNotMatch(createWebGpuPostShader({ viewTransform: 'aces' }), /filmicSamples/);
  assert.throws(() => createWebGpuOpaqueShader({ viewTransform: 'unknown' }), RangeError);
  assert.throws(() => createWebGpuEnvironmentBackgroundShader({ viewTransform: 'unknown' }), RangeError);
  assert.throws(() => createWebGpuPostShader({ viewTransform: 'unknown' }), RangeError);

  const untexturedOpaque = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: false });
  assert.doesNotMatch(untexturedOpaque, /textureSample\(baseMap/);
  assert.doesNotMatch(untexturedOpaque, /textureUv/);
  assert.match(untexturedOpaque, /@location\(2\) @interpolate\(flat\) instanceId: u32/);
  assert.match(untexturedOpaque, /if \(shadowBlind \|\| frame\.lightCounts\.w == 0u\)/);
  assert.match(untexturedOpaque, /if \(fillIntensity > 0\.0\)/);
  assert.match(untexturedOpaque, /pointRadiiPacked\[index >> 2u\]\[index & 3u\]/);

  const deformedShadow = createWebGpuShadowShader({ deformed: true });
  assert.match(deformedShadow, /skinTransform\(vertexIndex\)/);
  assert.match(deformedShadow, /morphedPosition\(position, vertexIndex\)/);
  const deformedTint = createWebGpuTintShadowShader({ deformed: true });
  assert.match(deformedTint, /skinTransform\(vertexIndex\)/);
  const deformedOpaque = createWebGpuOpaqueShader({ viewTransform: 'aces', deformed: true });
  assert.match(deformedOpaque, /deformedLinearNormal\(deformation, morphedNormal\(normal, vertexIndex\)\)/);
  assert.doesNotMatch(untexturedOpaque, /boxPosition/);
});

test('the textured opaque shader box-maps pattern textures like the WebGL2 shader (#4360)', () => {
  const textured = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: true });
  assert.match(textured, /@location\(4\) @interpolate\(perspective, centroid\) boxPosition: vec3<f32>/);
  assert.match(textured, /output\.boxPosition = objectPosition \* vec3<f32>\(length\(instance\.modelMatrix\[0\]\.xyz\)/);
  assert.match(textured, /output\.boxNormal = deformedNormal;/);
  assert.match(textured, /if \(boxScale > 0\.0\) \{\n    sampledBase = sampleBox\(baseMap/);
  assert.match(textured, /mapped = boxMappedNormal\(normal, normalSample, normalSampleY, normalSampleZ/);
  assert.match(textured, /let occlusionSample = textureSample\(occlusionMap, occlusionSampler, input\.textureUv\)/, 'occlusion stays on UVs, as in WebGL2');
  const deformedTextured = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: true, deformed: true });
  assert.match(deformedTextured, /let objectPosition = morphedPosition\(position, vertexIndex\);/, 'box mapping reads the morphed rest position, not the skinned one');
});

test('the normal map specular fade scales the environment specular colour, so the diffuse term gets the faded energy back (#4360)', () => {
  const textured = createWebGpuOpaqueShader({ viewTransform: 'aces', hasBaseMap: true });
  assert.match(textured, /let specularColor = singleScatter \* directSpecularGain \* normalMapSpecularFade;/);
  assert.match(textured, /\(vec3<f32>\(1\.0\) - specularColor\)/, 'the diffuse term reads the faded specular colour, as WebGL2 specularWeight does');
  assert.doesNotMatch(textured, /ambient \* normalMapSpecularFade/, 'the fade applies once');
});

test('float16 packing clamps and encodes environment maps and prefilters IBL passes', () => {
  assert.equal(float32ToFloat16(0), 0);
  assert.equal(float32ToFloat16(1), 0x3c00);
  assert.equal(float32ToFloat16(-5), 0);
  assert.equal(float32ToFloat16(100000), 0x7bff);
  const packed = packRgbaFloat16(new Float32Array([1, 0, 0.5, 0, 2, 100000]), 2, 1, 3);
  assert.deepEqual(Array.from(packed), [0x3c00, 0, 0x3800, 0x3c00, 0, 0x4000, 0x7bff, 0x3c00]);

  const mock = createMockWebGpuEnvironment();
  const map = createEnvironmentMap({ width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(0.4), showBackground: true });
  const resources = createWebGpuEnvironmentResources(mock.device, map);
  assert.equal(resources.isFallback, false);
  assert.equal(resources.levelCount, 4);
  assert.ok(resources.irradiance.length === 27);
  assert.ok(resources.irradianceGrid.length === 64 * 32 * 3);
  // 3 downsample passes + 4 prefilter levels + 1 BRDF pass.
  assert.equal(mock.created.renderPasses.length, 8);
  const brdfPass = mock.created.renderPasses.at(-1);
  assert.equal(brdfPass.label, 'glaze-webgpu-env-brdf-pass');
  assert.deepEqual(brdfPass.viewports[0], { x: 0, y: 0, width: 128, height: 128, minDepth: 0, maxDepth: 1 });
  // Irradiance upload happens after queue submit to rows 128..159.
  const irradianceWrite = mock.created.writeTextures.find(write => write.origin?.[1] === 128);
  assert.ok(irradianceWrite);
  assert.deepEqual(irradianceWrite.size, [66, 32, 1]);
  resources.dispose();
  assert.equal(resources.specularTexture.destroyed, true);
  assert.equal(resources.brdfTexture.destroyed, true);
});

test('supportsWebGpuGlazeScene accepts Slice 4 HDR, IBL, alpha mask/blend/add, and LODs while rejecting unsupported passes', () => {
  const opaquePart = {
    geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) },
    matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.2, 0.2], roughness: 0.4, metallic: 0.1 },
  };
  const map = createEnvironmentMap({ width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(0.3), showBackground: true });
  assert.deepEqual(supportsWebGpuGlazeScene([opaquePart]), { supported: true, reasons: [], reason: null });
  assert.deepEqual(supportsWebGpuGlazeScene([
    opaquePart,
    { ...opaquePart, material: { ...opaquePart.material, alphaMode: 'mask', alphaCutoff: 0.4, doubleSided: true } },
    { ...opaquePart, material: { ...opaquePart.material, alphaMode: 'blend', opacity: 0.5 } },
  ], { hdr: true, environment: { map } }), { supported: true, reasons: [], reason: null });

  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, material: { ...opaquePart.material, alphaMode: 'add' } }]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, material: { ...opaquePart.material, alphaMode: 'screen' } }]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { depth: true }).supported, false);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { transparent: true }).supported, false);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { environment: { volumeFog: { density: 0.02 } } }).supported, false);
  const panel = { position: [0, 2, 0], direction: [0, -1, 0], width: 1, height: 1 };
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { environment: { areaLights: [panel] } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([opaquePart], { environment: { areaLights: [{ ...panel, castShadow: true }] } }).supported, false);
  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, skin: {}, morph: {} }]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, material: { ...opaquePart.material, tag: 'gltf' } }]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...opaquePart, crowd: {} }]).supported, false);
});

test('createPreferredGlazeBackend falls back to WebGL2 cleanly and enforces explicit WebGPU errors', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  try {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    const fakeGl = { marker: 'webgl2-ok' };
    const fakeCanvas = {
      getContext(kind) {
        return kind === 'webgl2' ? fakeGl : null;
      },
    };
    const autoBackend = await createPreferredGlazeBackend(fakeCanvas, { backend: 'auto' });
    assert.equal(autoBackend.name, 'webgl2');
    assert.equal(autoBackend.context, fakeGl);
    await assert.rejects(
      createPreferredGlazeBackend(fakeCanvas, { backend: 'webgpu' }),
      /navigator\.gpu/i,
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('the WebGPU renderer rejects a ranked update before replacing a part', () => {
  const ranked = {};
  const original = {};
  const renderer = { sceneParts: [original], fitParts: [original] };
  setFlushOrder(ranked, { indices: new Uint32Array([0, 1, 2]), ranges: [{ start: 0, count: 3, rank: 1 }] });
  assert.throws(() => new WebGPUGlazeRenderer({}, [ranked]), /WebGL2 renderer for ranked parts/);
  assert.throws(() => WebGPUGlazeRenderer.prototype.updateParts.call(renderer, [ranked]), /WebGL2 renderer for ranked parts/);
  assert.equal(renderer.sceneParts[0], original);
  assert.equal(renderer.fitParts[0], original);
});

test('WebGPUGlazeRenderer supports HDR post, HDRI IBL, alpha blend sorting, LOD culling, updateParts, and memoryReport', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        gpu: {
          async requestAdapter() { return mock.adapter; },
          getPreferredCanvasFormat() { return 'bgra8unorm'; },
        },
      },
      configurable: true,
    });
    const highGeo = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    };
    const lowGeo = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [
      {
        name: 'far-lod-box',
        geometry: highGeo,
        lods: [{ geometry: highGeo, level: 0, error: 0 }, { geometry: lowGeo, level: 1, error: 0.005 }],
        matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, -20, 1]),
        material: { color: [0.8, 0.4, 0.2], metallic: 0, roughness: 0.4 },
      },
      {
        name: 'behind-frustum',
        geometry: highGeo,
        lods: [{ geometry: highGeo, level: 0, error: 0 }, { geometry: lowGeo, level: 1, error: 0.005 }],
        matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 40, 1]),
        material: { color: [0.2, 0.6, 0.8], metallic: 0, roughness: 0.5 },
      },
      {
        name: 'glass-pane',
        geometry: lowGeo,
        matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, -2, 1]),
        material: { color: [0.9, 0.9, 0.95], roughness: 0.15, alphaMode: 'blend', opacity: 0.35 },
      },
    ];
    const map = createEnvironmentMap({ width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(0.3), showBackground: true });
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, {
      samples: 4,
      ground: false,
      hdr: true,
      environment: { map },
    });
    assert.ok(renderer instanceof WebGPUGlazeRenderer);
    assert.equal(renderer.device, mock.device);
    assert.equal(sharedWebGpuDevice().device, renderer.device);

    assert.equal(renderer.batches[0].levels.length, 2);
    const passCountBeforeRender = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 2, 5], target: [0, 0.5, 0], fov: 45, environment: { map } });
    const framePasses = mock.created.renderPasses.slice(passCountBeforeRender);
    assert.equal(framePasses.length, 4);
    assert.equal(framePasses[0].label, 'glaze-webgpu-shadow-pass');
    assert.equal(framePasses[0].indexedDraws, 1);
    assert.equal(framePasses[0].drawRecords[0].instanceCount, 2);
    assert.equal(framePasses[1].label, 'glaze-webgpu-tint-shadow-pass');
    assert.equal(framePasses[1].indexedDraws, 1);
    assert.equal(framePasses[1].drawRecords[0].instanceCount, 1);
    assert.equal(framePasses[2].label, 'glaze-webgpu-opaque-pass');
    assert.deepEqual(framePasses[2].resolveTarget, { textureLabel: 'glaze-webgpu-hdr-resolve' });
    // Environment background draw + coarse LOD draw (1 instance visible, behind-frustum culled) + sorted blend draw.
    assert.equal(framePasses[2].drawCalls, 1);
    assert.equal(framePasses[2].indexedDraws, 2);
    assert.equal(framePasses[2].drawRecords[1].instanceCount, 1);
    assert.equal(framePasses[2].drawRecords[1].indexCount, 3);
    assert.equal(framePasses[3].label, 'glaze-webgpu-post-pass');
    assert.equal(framePasses[3].drawCalls, 1);

    // Unchanged scene skips static shadow passes on frame 2; updateParts invalidates shadows for frame 3.
    const passCountBeforeStatic = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 2, 5], target: [0, 0.5, 0], fov: 45, environment: { map } });
    const staticPasses = mock.created.renderPasses.slice(passCountBeforeStatic);
    assert.deepEqual(staticPasses.map(pass => pass.label), ['glaze-webgpu-opaque-pass', 'glaze-webgpu-post-pass']);

    parts[0].matrix[13] = 2.0;
    const writesBeforeUpdate = mock.created.writeBuffers.length;
    renderer.updateParts(parts);
    const updateWrites = mock.created.writeBuffers.slice(writesBeforeUpdate);
    assert.ok(updateWrites.some(write => write.label === 'glaze-webgpu-instances'));
    const passCountAfterUpdate = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 2, 5], target: [0, 0.5, 0], fov: 45, environment: { map } });
    assert.equal(mock.created.renderPasses.slice(passCountAfterUpdate)[0].label, 'glaze-webgpu-shadow-pass');

    const memory = renderer.memoryReport();
    assert.ok(memory.geometryBytes > 0);
    assert.ok(memory.targetBytes > 0);
    assert.ok(memory.environmentBytes > 0);
    assert.equal(memory.totalBytes, memory.geometryBytes + memory.textureBytes + memory.targetBytes + memory.environmentBytes);

    renderer.resize(800, 600);
    assert.equal(renderer.targetWidth, 800);
    assert.equal(renderer.targetHeight, 600);

    renderer.dispose();
    assert.equal(mock.created.unconfigured, 1);
    assert.equal(sharedWebGpuDevice().device, mock.device);
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('the cascade lit shader reads the slice array and the soft tint filter (#4362)', () => {
  const plain = createWebGpuOpaqueShader({ viewTransform: 'aces' });
  assert.doesNotMatch(plain, /cascadeShadowMap/);
  assert.match(plain, /visibility = shadowVisibility\(input\.worldPosition/);
  const cascaded = createWebGpuOpaqueShader({ viewTransform: 'aces', cascades: cascadeShaderSource() });
  assert.match(cascaded, /@group\(0\) @binding\(8\) var cascadeShadowMap: texture_depth_2d_array;/);
  assert.match(cascaded, /@group\(0\) @binding\(9\) var<uniform> cascades: CascadeUniforms;/);
  assert.match(cascaded, /visibility = cascadeVisibility\(input\.worldPosition, normal, input\.clipPosition\.xy\)/);
  assert.match(cascaded, /cascadeTintTransmittance\(input\.worldPosition, normal, shadowBlind, input\.clipPosition\.xy\)/);
  // WebGL2 counts texel rows and gl_FragCoord.y from the bottom: the port flips both so the taps and the noise land the same.
  assert.match(cascaded, /dimensions\.y - 1 - clamped\.y/);
  assert.match(cascaded, /cascades\.viewport\.x - fragmentPosition\.y/);
});

function installMockNavigator(mock) {
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      gpu: {
        async requestAdapter() { return mock.adapter; },
        getPreferredCanvasFormat() { return 'bgra8unorm'; },
      },
    },
    configurable: true,
  });
}

test('WebGPUGlazeRenderer draws cascaded sun shadows into a layered depth array (#4362)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const box = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    };
    const parts = [{ name: 'post', geometry: box, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]), material: { color: [0.8, 0.4, 0.2], roughness: 0.4 } }];
    await assert.rejects(createWebGpuGlazeRenderer(mock.canvas, parts, { shadowCascades: { count: 3 } }), /createCascadedShadows/);
    // The renderer binds an empty cascade block of this size without loading the cascade module.
    assert.equal(CASCADE_UNIFORM_BYTES, CASCADE_UNIFORM_FLOATS * 4);
    assert.throws(() => new WebGPUGlazeRenderer({ device: mock.device }, parts, { shadowCascades: createCascadedShadows({ count: 2 }) }), /WebGPUGlazeRenderer\.create/);

    const shadowCascades = createCascadedShadows({ count: 3, resolution: 512 });
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { samples: 4, hdr: true, shadowCascades, environment: { sunAngularRadius: 0.02 } });
    const frame = { eye: [0, 2, 6], target: [0, 0.5, 0], fov: 45 };
    const before = mock.created.renderPasses.length;
    renderer.render(frame);
    const passes = mock.created.renderPasses.slice(before).map(pass => ({ label: pass.label, draws: pass.indexedDraws }));
    const layerCount = shadowCascades.layerCount;
    assert.ok(layerCount >= 1);
    // The sun map stays cleared and every slice draws the caster once on the first frame.
    assert.deepEqual(passes.slice(0, 1 + layerCount), [
      { label: 'glaze-webgpu-shadow-pass', draws: 0 },
      ...Array.from({ length: layerCount }, (_, layer) => ({ label: `glaze-webgpu-cascade-shadow-pass-${layer}`, draws: 1 })),
    ]);
    assert.equal(passes[1 + layerCount].label, 'glaze-webgpu-opaque-pass');
    assert.equal(renderer.shadowMapSize, 1);
    const array = mock.created.textures.find(texture => texture.label === 'glaze-webgpu-cascade-shadow-maps' && !texture.destroyed);
    assert.deepEqual(array.size, [512, 512, layerCount]);
    assert.equal(array.format, 'depth32float');
    const casterWrites = mock.created.writeBuffers.filter(write => write.label?.startsWith('glaze-webgpu-cascade-caster-uniforms-'));
    assert.equal(casterWrites.length, layerCount);
    const litPipeline = mock.created.pipelines.find(pipeline => pipeline.label?.startsWith('glaze-webgpu-lit-'));
    assert.match(litPipeline.fragment.module.code, /fn cascadeVisibility/);
    assert.ok(renderer.tintView.uvPerMetre > 0);

    // A still camera keeps every slice; the sun map and the slices are not drawn again.
    const still = mock.created.renderPasses.length;
    renderer.render(frame);
    assert.ok(mock.created.renderPasses.slice(still).every(pass => !/shadow/.test(pass.label)));

    // A moved caster redraws every slice.
    parts[0].matrix[12] = 0.5;
    renderer.updateParts(parts);
    const moved = mock.created.renderPasses.length;
    renderer.render(frame);
    const movedLabels = mock.created.renderPasses.slice(moved).map(pass => pass.label);
    assert.equal(movedLabels.filter(label => label.startsWith('glaze-webgpu-cascade-shadow-pass-')).length, shadowCascades.layerCount);

    const memory = renderer.memoryReport();
    assert.ok(memory.targetBytes >= 512 * 512 * shadowCascades.layerCount * 4);
    renderer.dispose();
    assert.ok(mock.created.textures.filter(texture => texture.label === 'glaze-webgpu-cascade-shadow-maps').every(texture => texture.destroyed));
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGpuCascades redraws only the slices whose fit moved and a new array after a count change (#4362)', () => {
  const mock = createMockWebGpuEnvironment();
  const fit = { resolution: 256, layerCount: 2, matrices: new Float32Array(64), fitToCamera() {} };
  const setSlice = (layer, value) => fit.matrices.fill(value, layer * 16, (layer + 1) * 16);
  setSlice(0, 1);
  setSlice(1, 2);
  const slices = new WebGpuCascades(mock.device, fit, { frameUniformBytes: 256, shadowFrameBindGroupLayout: {} });
  assert.deepEqual(slices.update({}, false), { layers: [0, 1], reallocated: false });
  assert.deepEqual(slices.update({}, false), { layers: [], reallocated: false });
  // The camera moved the far slice only: the near slice keeps its depth.
  setSlice(1, 3);
  assert.deepEqual(slices.update({}, false), { layers: [1], reallocated: false });
  // A moved caster redraws every slice even when no fit moved.
  assert.deepEqual(slices.update({}, true), { layers: [0, 1], reallocated: false });
  // A new slice count replaces the array, which holds no depth yet, so every slice draws and the bind group is rebuilt.
  const firstArray = slices.texture;
  fit.layerCount = 3;
  setSlice(2, 4);
  assert.deepEqual(slices.update({}, false), { layers: [0, 1, 2], reallocated: true });
  assert.equal(firstArray.destroyed, true);
  assert.deepEqual(slices.texture.size, [256, 256, 3]);
  assert.equal(slices.layerViews.length, 3);
  assert.equal(slices.byteLength(), 256 * 256 * 3 * 4);
  slices.dispose();
  assert.equal(slices.texture?.destroyed ?? true, true);
});

test('WebGPUGlazeRenderer supports skinned and morphed batches and createGlazeRenderer handles startup fallback', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        gpu: {
          async requestAdapter() { return mock.adapter; },
          getPreferredCanvasFormat() { return 'bgra8unorm'; },
        },
      },
      configurable: true,
    });
    const skin = createSkinPose(2);
    const morph = createMorphPose(1);
    morph.weights[0] = 0.5;
    const skinnedGeometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      skinIndices: new Uint16Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]),
      skinWeights: new Float32Array([0.75, 0.25, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]),
      morphTargets: [{ positions: new Float32Array([0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0]) }],
    };
    const parts = [{
      name: 'deformed-mesh',
      geometry: skinnedGeometry,
      matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      material: { color: [0.8, 0.5, 0.2], roughness: 0.5 },
      skin,
      morph,
    }];
    const renderer = await createGlazeRenderer(mock.canvas, parts, { backend: 'auto', ground: false, hdr: false });
    assert.ok(renderer instanceof WebGPUGlazeRenderer);
    assert.equal(renderer.batches[0].deformed, true);
    renderer.render({ eye: [0, 1, 3], target: [0, 0, 0], fov: 45 });

    skin.jointMatrices[12] = 0.4;
    morph.weights[0] = 0.9;
    const writesBefore = mock.created.writeBuffers.length;
    renderer.updateParts(parts);
    const writes = mock.created.writeBuffers.slice(writesBefore);
    assert.ok(writes.some(write => write.label === 'glaze-webgpu-skin-palette'));
    assert.ok(writes.some(write => write.label === 'glaze-webgpu-deform-uniform'));
    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));

    await assert.rejects(
      createGlazeRenderer(mock.canvas, [{ ...parts[0], crowd: {} }], { backend: 'webgpu' }),
      /webgl2/i,
    );
    await assert.rejects(
      createGlazeRenderer(mock.canvas, parts, { backend: 'vulkan' }),
      RangeError,
    );
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    await assert.rejects(
      createGlazeRenderer(mock.canvas, parts, { backend: 'webgpu' }),
      /webgl2/i,
    );
    // In auto mode without navigator.gpu, createGlazeRenderer routes to WebGL2 (CrucibleRenderer fails on mock without WebGL2 context).
    await assert.rejects(
      createGlazeRenderer(mock.canvas, parts, { backend: 'auto' }),
      /WebGL2/i,
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer supports compact HDR targets, GPU timestamps, and clean updateParts diffing', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({
    features: ['rg11b10ufloat-renderable', 'timestamp-query'],
    timestampPairs: [[1_000_000, 1_500_000], [2_000_000, 2_250_000]],
  });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        gpu: {
          async requestAdapter() { return mock.adapter; },
          getPreferredCanvasFormat() { return 'bgra8unorm'; },
        },
      },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{
      name: 'compact-box',
      geometry,
      matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      material: { color: [0.5, 0.7, 0.9], roughness: 0.4 },
    }];
    const compactRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, {
      ground: false,
      hdr: true,
      samples: 4,
      gpuTimestamps: true,
    });
    const floatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, {
      ground: false,
      hdr: true,
      samples: 4,
      compactColor: false,
    });
    assert.equal(compactRenderer.hdrColorFormat, 'rg11b10ufloat');
    assert.equal(floatRenderer.hdrColorFormat, 'rgba16float');
    assert.ok(compactRenderer.memoryReport().targetBytes < floatRenderer.memoryReport().targetBytes);
    assert.equal(compactRenderer.batches[0].hasBaseMap, false);

    compactRenderer.resetGpuTimer();
    const passCountBefore = mock.created.renderPasses.length;
    compactRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const firstRenderPasses = mock.created.renderPasses.slice(passCountBefore);
    assert.equal(firstRenderPasses[0].timestampWrites.beginningOfPassWriteIndex, 0);
    assert.equal(firstRenderPasses.at(-1).timestampWrites.endOfPassWriteIndex, 1);

    // Static updateParts with identical data skips instance buffer write and preserves static shadow state.
    const writesBeforeIdle = mock.created.writeBuffers.length;
    compactRenderer.updateParts(parts);
    const idleWrites = mock.created.writeBuffers.slice(writesBeforeIdle);
    assert.equal(idleWrites.some(write => write.label === 'glaze-webgpu-instances'), false);
    assert.equal(compactRenderer.shadowsDirty, false);

    // Passing fresh part objects updates batch.parts references and uploads changed transforms.
    const replacedParts = [{
      ...parts[0],
      matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]),
    }];
    compactRenderer.updateParts(replacedParts);
    assert.equal(compactRenderer.batches[0].parts[0], replacedParts[0]);
    assert.equal(compactRenderer.shadowsDirty, true);

    compactRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const gpuTimes = await compactRenderer.readGpuTimesMs();
    assert.deepEqual(gpuTimes, [0.5, 0.25]);
    assert.equal(mock.created.queryResolves, 1);

    compactRenderer.dispose();
    floatRenderer.dispose();
    assert.ok(mock.created.querySets.every(querySet => querySet.destroyed));
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer draws the bloom pyramid before the post pass and refuses post effects without hdr (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({ features: ['rg11b10ufloat-renderable'] });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'triangle', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true, samples: 4 });
    const before = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    assert.equal(renderer.bloomChain, null, 'a frame without bloom allocates no bloom targets');
    assert.equal(mock.created.renderPasses.slice(before).some(pass => pass.label.startsWith('glaze-webgpu-bloom')), false);

    const bloomBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { bloom: { strength: 0.12, threshold: 1, radius: 1 } } });
    const labels = mock.created.renderPasses.slice(bloomBefore).map(pass => pass.label);
    assert.ok(labels.filter(label => label.startsWith('glaze-webgpu-bloom-pass')).length >= 2);
    assert.equal(labels.at(-1), 'glaze-webgpu-post-pass');
    assert.equal(labels.at(-2).startsWith('glaze-webgpu-bloom-pass'), true);
    assert.ok(renderer.memoryReport().targetBytes > 0);

    const flatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.throws(() => flatRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { vignette: 0.2 } }), /hdr: true/);
    renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('the lit shader swaps in a reflection probe for the specular light only (#4363)', () => {
  const lit = createWebGpuOpaqueShader({ viewTransform: 'aces' });
  assert.match(lit, new RegExp(`@group\\(0\\) @binding\\(${PROBE_BINDING}\\) var<uniform> probe: ProbeUniforms;`));
  assert.match(lit, /reflected = probeSampleDirection\(reflected, input\.worldPosition\)/);
  assert.match(lit, /environmentRadiance\(reflected, roughness \* specularLevelMax\(\)\) \/ probeSurroundingsWeight\(daylight, worldMode\)/);
  assert.match(lit, /fn specularRotation\(\) -> vec2<f32> \{\s*return select\(frame\.environmentRotationAndBg\.xy, probe\.state\.yz, probeActive\(\)\)/);
  // The background shader reads the frame's own rotation and intensity: a probe never reaches it.
  assert.doesNotMatch(createWebGpuEnvironmentBackgroundShader({ viewTransform: 'aces' }), /probe/);
});

test('the diffuse irradiance of a surface facing straight up reads the grid column WebGL2 reads (#4363)', () => {
  const lit = createWebGpuOpaqueShader({ viewTransform: 'aces' });
  assert.match(lit, /let nearPole = abs\(mapped\.x\) \+ abs\(mapped\.z\) < 0\.00002;\s*let column = select\(coordinates\.x, 0\.5, nearPole\)/);
});

test('packProbeUniforms writes the state, the rotation and the floor of a probe, and zeros for none (#4363)', () => {
  const data = new Float32Array(8 * 4 * 3).fill(0.3);
  const plain = createEnvironmentMap({ width: 8, height: 4, data, rotation: 0.5 });
  const withFloor = { ...plain, parallax: [1, 2, 3, 0.25] };
  assert.deepEqual([...packProbeUniforms(plain, 4)], [1, Math.cos(0.5), Math.sin(0.5), 3, 0, 0, 0, 0].map(Math.fround));
  assert.deepEqual([...packProbeUniforms(withFloor, 4)], [2, Math.cos(0.5), Math.sin(0.5), 3, 1, 2, 3, 0.25].map(Math.fround));
  assert.deepEqual([...packProbeUniforms(null, 4)], new Array(8).fill(0));
});

test('WebGPUGlazeRenderer draws each reflection probe with its own prefiltered specular map (#4363)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const at = x => Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]);
    const roomMap = value => createEnvironmentMap({ width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(value) });
    const probeA = { ...roomMap(0.2), parallax: [0, 0.5, 0, 0] };
    const probeB = roomMap(0.6);
    const partWith = (name, x, environmentProbe) => ({ name, geometry, matrix: at(x), material: { color: [0.8, 0.8, 0.8], roughness: 0.3, metallic: 1, ...(environmentProbe ? { environmentProbe } : {}) } });
    const parts = [partWith('a1', 0, probeA), partWith('a2', 2, probeA), partWith('b', 4, probeB), partWith('plain', 6, null)];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { samples: 4, hdr: true, ground: false });

    // Two distinct probes, prefiltered for specular only: no second lookup table is built for them.
    assert.equal(renderer.probes.count, 2);
    assert.equal(mock.created.textures.filter(texture => texture.label === 'glaze-webgpu-env-specular').length, 2);
    assert.equal(mock.created.textures.filter(texture => texture.label === 'glaze-webgpu-env-brdf').length, 0);
    assert.deepEqual(renderer.batches.map(batch => batch.probeData), [probeA.data, probeB.data, null]);
    assert.equal(renderer.batches[0].parts.length, 2);

    const probeGroups = [probeA, probeB].map(probe => renderer.probeFrameBindGroups.get(probe.data));
    for (const group of probeGroups) {
      assert.equal(group.entries.find(entry => entry.binding === 3).resource.textureLabel, 'glaze-webgpu-env-specular');
      assert.equal(group.entries.find(entry => entry.binding === PROBE_BINDING).resource.buffer.label, 'glaze-webgpu-probe-uniforms');
    }
    assert.notEqual(probeGroups[0], probeGroups[1]);
    assert.equal(renderer.frameBindGroupFor(renderer.batches[2]), renderer.frameBindGroup);
    assert.equal(renderer.frameBindGroup.entries.find(entry => entry.binding === PROBE_BINDING).resource.buffer.label, 'glaze-webgpu-no-probe-uniforms');

    const before = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 2, 8], target: [3, 0, 0], fov: 45 });
    const opaque = mock.created.renderPasses.slice(before).find(pass => pass.label === 'glaze-webgpu-opaque-pass');
    assert.deepEqual(new Set(opaque.frameBindGroups), new Set([renderer.frameBindGroup, ...probeGroups]), 'each batch draws with its own probe, the plain one with the scene');
    assert.equal(opaque.frameBindGroups.at(-1), renderer.frameBindGroup);

    const litPipeline = mock.created.pipelines.find(pipeline => pipeline.label?.startsWith('glaze-webgpu-lit-'));
    assert.match(litPipeline.fragment.module.code, /probeSampleDirection/);
    assert.ok(renderer.memoryReport().environmentBytes >= renderer.probes.byteLength());

    // A probe is baked into its batch, as on WebGL2: a re-placed probe needs a new renderer.
    const replaced = [partWith('a1', 0, probeB), ...parts.slice(1)];
    assert.throws(() => renderer.updateParts(replaced), /Reflection probe changes require a new renderer: a1/);
    renderer.updateParts(parts);

    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
    assert.ok(mock.created.textures.filter(texture => texture.label === 'glaze-webgpu-env-specular').every(texture => texture.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('a scene with no reflection probe draws with a zero probe block and never builds a probe (#4363)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'plain', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.5, 0.5], roughness: 0.5 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { samples: 4, hdr: true, ground: false });
    assert.equal(renderer.probes, null);
    assert.equal(renderer.probeFrameBindGroups.size, 0);
    assert.equal(renderer.batches[0].probeData, null);
    const probed = [{ ...parts[0], material: { ...parts[0].material, environmentProbe: createEnvironmentMap({ width: 8, height: 4, data: new Float32Array(8 * 4 * 3) }) } }];
    assert.throws(() => new WebGPUGlazeRenderer({ device: mock.device }, probed, {}), /WebGPUGlazeRenderer\.create/);
    renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('a painted mesh and plain mesh with the same material select distinct lit modules (#4535)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const geometry = {
      positions: new Float32Array([-1, 0, -1, 1, 0, -1, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
    };
    const plain = { name: 'plain', geometry, material: { color: [1, 1, 1] }, matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) };
    const painted = { ...plain, name: 'painted', geometry: { ...geometry, colors: new Float32Array([0, 0, 0, 1, 1, 1, 0.5, 0.5, 0.5]) } };
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [plain, painted], { hdr: true, ground: false });
    renderer.render({ eye: [0, 3, 3], target: [0, 0, 0], fov: 45 });
    const colored = mock.created.pipelines.find(pipeline => pipeline.vertex?.module.code.includes('output.vertexTint'));
    assert.equal(colored.vertex.buffers.at(-1).attributes[0].shaderLocation, 8);
    assert.equal(renderer.batches.filter(batch => batch.colorBuffer).length, 1);
    assert.equal(mock.created.buffers.filter(buffer => buffer.label === 'glaze-webgpu-vertex-colors').length, 1);
    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer draws water with its own uniform block and the parts under it with a shared one (#4364)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const quad = {
      positions: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    };
    const at = y => Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1]);
    const water = { name: 'pond', geometry: quad, matrix: at(0), material: { tag: 'water', color: [0.02, 0.05, 0.08], roughness: 0.1, absorption: [0.4, 0.1, 0.05], turbidity: 0.3 } };
    const bed = { name: 'bed', geometry: quad, matrix: at(-1), material: { color: [0.5, 0.5, 0.5], roughness: 0.8 } };
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, [water, bed], { samples: 4, hdr: true, ground: false });

    const waterBatch = renderer.batches.find(batch => batch.parts[0] === water);
    const bedBatch = renderer.batches.find(batch => batch.parts[0] === bed);
    assert.equal(waterBatch.water.surface, true);
    assert.equal(bedBatch.water.surface, false);
    assert.equal(waterBatch.water.uniformBuffer.label, 'glaze-webgpu-water-uniforms');
    assert.equal(bedBatch.water.uniformBuffer, renderer.waterBodyUniformBuffer);
    assert.equal(waterBatch.castShadow, false, 'a water sheet casts no sun shadow unless asked, as on WebGL2');
    assert.ok(waterBatch.levels[0].skyVisibilityBuffer, 'the foam reads one sky visibility value per vertex');
    // Binding 2 is the clip plane block every lit batch binds, so the water uniforms take binding 3.
    assert.equal(waterBatch.water.identity.entries.find(entry => entry.binding === 3).resource.buffer, waterBatch.water.uniformBuffer);
    assert.equal(waterBatch.water.identity.entries.find(entry => entry.binding === 2).resource.buffer, waterBatch.clipBuffer);

    const writesBefore = mock.created.writeBuffers.length;
    renderer.render({ eye: [0, 2, 4], target: [0, 0, 0], fov: 45, rippleTime: 0.5, waterRipple: [0, 0, 0] });
    const waterWrites = mock.created.writeBuffers.slice(writesBefore).filter(write => write.label.startsWith('glaze-webgpu-water'));
    assert.deepEqual(waterWrites.map(write => write.label).sort(), ['glaze-webgpu-water-body-uniforms', 'glaze-webgpu-water-uniforms']);
    const waterPipeline = mock.created.pipelines.find(pipeline => pipeline.label?.endsWith(':w2'));
    assert.match(waterPipeline.vertex.module.code, /@location\(6\) skyVisibility: f32/);
    assert.equal(waterPipeline.vertex.buffers.at(-1).attributes[0].shaderLocation, 6);
    assert.ok(mock.created.pipelines.some(pipeline => pipeline.label?.endsWith(':w1')), 'the bed draws with the underwater variant');

    // A lone water part may change its look, since its block is packed from it each frame. A part that becomes or stops being water may not.
    renderer.updateParts([{ ...water, material: { ...water.material, foamWidth: 0.4 } }, bed]);
    assert.throws(() => renderer.updateParts([{ ...water, material: bed.material }, bed]), /Water changes require a new renderer: pond/);
    assert.throws(() => renderer.updateParts([water, { ...bed, material: water.material }]), /Water changes require a new renderer: bed/);
    renderer.updateParts([water, bed]);
    const dry = await createWebGpuGlazeRenderer(mock.canvas, [bed], { samples: 4, hdr: true, ground: false });
    assert.equal(dry.waterModule, null);
    assert.throws(() => dry.updateParts([{ ...bed, material: water.material }]), /Water changes require a new renderer: bed/);

    dry.dispose();
    renderer.dispose();
    assert.ok(mock.created.buffers.every(buffer => buffer.destroyed));
    assert.throws(() => new WebGPUGlazeRenderer({ device: mock.device }, [water], {}), /water module/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer blurs through the depth of field pass between the scene and bloom, and keeps the depth only for that frame (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({ features: ['rg11b10ufloat-renderable'] });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'triangle', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true, samples: 4 });
    const TEXTURE_BINDING = 0x04;
    assert.ok(mock.created.textures.find(texture => texture.label === 'glaze-webgpu-msaa-depth').usage & TEXTURE_BINDING, 'the depth can be bound for the blur pass');

    const sharpBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const sharp = mock.created.renderPasses.slice(sharpBefore);
    assert.equal(renderer.depthOfField, null, 'a frame without depth of field allocates nothing for it');
    assert.equal(sharp.some(pass => pass.label.startsWith('glaze-webgpu-depth-of-field')), false);
    assert.equal(sharp.find(pass => pass.label === 'glaze-webgpu-opaque-pass').depthStoreOp, 'discard');
    assert.equal(sharp.find(pass => pass.label === 'glaze-webgpu-opaque-pass').resolveTarget.textureLabel, 'glaze-webgpu-hdr-resolve');
    const sharpBytes = renderer.memoryReport().targetBytes;

    const blurBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { depthOfField: { blur: 0.6, focusDistance: 3 }, bloom: { strength: 0.12, threshold: 1, radius: 1 } } });
    const blurred = mock.created.renderPasses.slice(blurBefore);
    const labels = blurred.map(pass => pass.label);
    const sceneIndex = labels.indexOf('glaze-webgpu-opaque-pass');
    assert.equal(labels[sceneIndex + 1], 'glaze-webgpu-depth-of-field-pass', 'the blur follows the scene and precedes bloom');
    assert.equal(labels[sceneIndex + 2].startsWith('glaze-webgpu-bloom-pass'), true);
    assert.equal(labels.at(-1), 'glaze-webgpu-post-pass');
    assert.equal(blurred[sceneIndex].depthStoreOp, 'store');
    assert.equal(blurred[sceneIndex].resolveTarget.textureLabel, 'glaze-webgpu-depth-of-field-scene', 'the scene resolves into the texture the blur reads');
    assert.equal(blurred[sceneIndex + 1].colorView.textureLabel, 'glaze-webgpu-hdr-resolve', 'the blur writes where bloom and the post pass read');
    assert.equal(blurred[sceneIndex + 1].drawCalls, 1);
    assert.ok(renderer.memoryReport().targetBytes > sharpBytes, 'the blur target is counted');

    const afterBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const after = mock.created.renderPasses.slice(afterBefore);
    assert.equal(after.find(pass => pass.label === 'glaze-webgpu-opaque-pass').depthStoreOp, 'discard', 'a sharp frame discards the depth again');
    assert.equal(after.find(pass => pass.label === 'glaze-webgpu-opaque-pass').resolveTarget.textureLabel, 'glaze-webgpu-hdr-resolve');

    const scene = mock.created.textures.find(texture => texture.label === 'glaze-webgpu-depth-of-field-scene');
    renderer.dispose();
    assert.equal(scene.destroyed, true);

    const flatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.throws(() => flatRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { depthOfField: { blur: 0.6 } } }), /hdr: true/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer smears through the motion blur pass after the scene, after depth of field when both are on (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({ features: ['rg11b10ufloat-renderable'] });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'triangle', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true, samples: 4 });
    const frame = { eye: [0, 1, 4], target: [0, 0, 0], fov: 45 };
    const previousCamera = { eye: [0.3, 1, 4] };

    const passesOf = render => {
      const before = mock.created.renderPasses.length;
      render();
      return mock.created.renderPasses.slice(before);
    };

    const noPrevious = passesOf(() => renderer.render({ ...frame, effects: { motionBlur: { shutter: 0.2 } } }));
    assert.equal(noPrevious.some(pass => pass.label.startsWith('glaze-webgpu-motion-blur')), false, 'a shutter with no earlier camera does not blur');
    assert.equal(renderer.motionBlur, null, 'and allocates nothing');

    const blurred = passesOf(() => renderer.render({ ...frame, previousCamera, effects: { motionBlur: { shutter: 0.2 } } }));
    const labels = blurred.map(pass => pass.label);
    const sceneIndex = labels.indexOf('glaze-webgpu-opaque-pass');
    assert.equal(labels[sceneIndex + 1], 'glaze-webgpu-motion-blur-pass');
    assert.equal(labels.at(-1), 'glaze-webgpu-post-pass');
    assert.equal(blurred[sceneIndex].depthStoreOp, 'store');
    assert.equal(blurred[sceneIndex].resolveTarget.textureLabel, 'glaze-webgpu-motion-blur-scene');
    assert.equal(blurred[sceneIndex + 1].colorView.textureLabel, 'glaze-webgpu-hdr-resolve');

    const both = passesOf(() => renderer.render({ ...frame, previousCamera, effects: { motionBlur: { shutter: 0.2 }, depthOfField: { blur: 0.6, focusDistance: 3 } } }));
    const bothLabels = both.map(pass => pass.label);
    const bothScene = bothLabels.indexOf('glaze-webgpu-opaque-pass');
    assert.equal(bothLabels[bothScene + 1], 'glaze-webgpu-depth-of-field-pass');
    assert.equal(bothLabels[bothScene + 2], 'glaze-webgpu-motion-blur-pass');
    assert.equal(both[bothScene].resolveTarget.textureLabel, 'glaze-webgpu-depth-of-field-scene');
    assert.equal(both[bothScene + 1].colorView.textureLabel, 'glaze-webgpu-motion-blur-scene', 'the lens blur feeds the motion blur');
    assert.equal(both[bothScene + 2].colorView.textureLabel, 'glaze-webgpu-hdr-resolve');

    const sharp = passesOf(() => renderer.render(frame));
    assert.equal(sharp.find(pass => pass.label === 'glaze-webgpu-opaque-pass').depthStoreOp, 'discard', 'a sharp frame discards the depth again');

    const scene = mock.created.textures.find(texture => texture.label === 'glaze-webgpu-motion-blur-scene');
    renderer.dispose();
    assert.equal(scene.destroyed, true);

    const flatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.throws(() => flatRenderer.render({ ...frame, previousCamera, effects: { motionBlur: { shutter: 0.2 } } }), /hdr: true/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer meters the exposure after the blur and before the post pass, and forgets it when the effect goes off (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({ features: ['rg11b10ufloat-renderable'] });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'triangle', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true, samples: 4 });
    const plainBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    assert.equal(renderer.autoExposureMeter, undefined, 'a frame without the effect builds no meter');
    assert.equal(mock.created.renderPasses.slice(plainBefore).some(pass => pass.label.startsWith('glaze-webgpu-auto-exposure')), false);
    assert.equal(mock.created.textureCopies.length, 0);

    const meteredBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, time: 1, exposure: 1.2, effects: { autoExposure: { key: 0.2 } } });
    const labels = mock.created.renderPasses.slice(meteredBefore).map(pass => pass.label);
    assert.deepEqual(labels.slice(-3), ['glaze-webgpu-auto-exposure-meter-pass', 'glaze-webgpu-auto-exposure-adapt-pass', 'glaze-webgpu-post-pass']);
    assert.deepEqual(mock.created.textureCopies, [{ source: 'glaze-webgpu-auto-exposure-scale', buffer: 'glaze-webgpu-post-uniforms', offset: 64 }]);
    const chosen = await renderer.readAutoExposure();
    assert.equal(chosen.time, 1);
    assert.equal(renderer.autoExposure, chosen);

    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, time: 2 });
    assert.equal(await renderer.readAutoExposure(), null, 'a frame without the effect clears what the meter chose');
    const meter = renderer.autoExposureMeter;
    renderer.dispose();
    assert.ok(mock.created.textures.filter(texture => texture.label.startsWith('glaze-webgpu-auto-exposure')).every(texture => texture.destroyed));
    assert.equal(meter.uniformBuffer.destroyed, true);

    const flatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.throws(() => flatRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { autoExposure: {} } }), /hdr: true/);
    const hdrRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true });
    assert.throws(() => hdrRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { autoExposure: { key: 3 } } }), /effects\.autoExposure\.key must be between 0\.01 and 1/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer records the occlusion pass between the scene and bloom, and keeps the depth only for that frame (#4361)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment({ features: ['rg11b10ufloat-renderable'] });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = [{ name: 'triangle', geometry, matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: true, samples: 4 });

    const sharpBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const sharp = mock.created.renderPasses.slice(sharpBefore);
    assert.equal(renderer.ambientOcclusion, null, 'a frame without occlusion allocates nothing for it');
    assert.equal(sharp.some(pass => pass.label.startsWith('glaze-webgpu-ambient-occlusion')), false);
    assert.equal(sharp.find(pass => pass.label === 'glaze-webgpu-opaque-pass').depthStoreOp, 'discard');
    const sharpBytes = renderer.memoryReport().targetBytes;

    const occludedBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { ambientOcclusion: 0.8, ambientOcclusionRadius: 1, bloom: { strength: 0.12, threshold: 1, radius: 1 } } });
    const occluded = mock.created.renderPasses.slice(occludedBefore);
    const labels = occluded.map(pass => pass.label);
    const sceneIndex = labels.indexOf('glaze-webgpu-opaque-pass');
    assert.equal(labels[sceneIndex + 1], 'glaze-webgpu-ambient-occlusion-pass', 'occlusion follows the scene and precedes bloom');
    assert.equal(labels[sceneIndex + 2].startsWith('glaze-webgpu-bloom-pass'), true);
    assert.equal(labels.at(-1), 'glaze-webgpu-post-pass');
    assert.equal(occluded[sceneIndex].depthStoreOp, 'store');
    assert.equal(occluded[sceneIndex + 1].drawCalls, 1);
    assert.ok(renderer.memoryReport().targetBytes > sharpBytes, 'the occlusion target is counted');

    const afterBefore = mock.created.renderPasses.length;
    renderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45 });
    const after = mock.created.renderPasses.slice(afterBefore);
    assert.equal(after.find(pass => pass.label === 'glaze-webgpu-opaque-pass').depthStoreOp, 'discard', 'a frame without occlusion discards the depth again');

    const texture = mock.created.textures.find(candidate => candidate.label === 'glaze-webgpu-ambient-occlusion');
    renderer.dispose();
    assert.equal(texture.destroyed, true);

    const flatRenderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.throws(() => flatRenderer.render({ eye: [0, 1, 4], target: [0, 0, 0], fov: 45, effects: { ambientOcclusion: 0.5 } }), /hdr: true/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('WebGPUGlazeRenderer draws a part given as ground, as WebGL2 does, and the studio floor for true', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { async requestAdapter() { return mock.adapter; }, getPreferredCanvasFormat() { return 'bgra8unorm'; } } },
      configurable: true,
    });
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const parts = [{ name: 'triangle', geometry, matrix: identity, material: { color: [0.5, 0.7, 0.9], roughness: 0.4 } }];
    const fittedFloor = { name: 'Fitted floor', geometry, matrix: identity, material: { color: [0.3, 0.3, 0.3], roughness: 0.9 } };
    const given = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: fittedFloor, hdr: false });
    assert.equal(given.groundPart, fittedFloor);
    assert.equal(given.sceneParts.at(-1), fittedFloor, 'the given floor is drawn in place of the studio floor');
    const studio = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: true, hdr: false });
    assert.equal(studio.groundPart.name, 'Studio floor');
    const bare = await createWebGpuGlazeRenderer(mock.canvas, parts, { ground: false, hdr: false });
    assert.equal(bare.groundPart, null);
    assert.equal(bare.sceneParts.length, 1);
    for (const renderer of [given, studio, bare]) renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});

test('a wet frame draws with the wet pipeline and its response, and a dry frame goes back to the dry one (#4363)', async () => {
  const originalNavigator = globalThis.navigator;
  resetSharedWebGpuDevice();
  const mock = createMockWebGpuEnvironment();
  try {
    installMockNavigator(mock);
    const geometry = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
    };
    const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const parts = [{ name: 'road', geometry, matrix: identity, material: { color: [0.3, 0.3, 0.3], roughness: 0.8 } }];
    const renderer = await createWebGpuGlazeRenderer(mock.canvas, parts, { samples: 4, hdr: true, ground: false });
    const frame = { eye: [0, 2, 3], target: [0, 0, 0], fov: 45 };
    const wetnessSlot = FRAME_UNIFORM_OFFSETS.environmentBounce + 3;
    const litPipelines = () => mock.created.pipelines.filter(pipeline => pipeline.label?.startsWith('glaze-webgpu-lit-'));
    renderer.render(frame);
    assert.ok(litPipelines().length > 0);
    assert.ok(litPipelines().every(pipeline => !pipeline.label.endsWith(':wet') && !/wetCellHash/.test(pipeline.fragment.module.code)));
    assert.equal(renderer.frameUniformFloats[wetnessSlot], 0);
    renderer.render({ ...frame, environment: { wetness: 0.5 } });
    const wet = litPipelines().filter(pipeline => pipeline.label.endsWith(':wet'));
    assert.equal(wet.length, 1);
    assert.match(wet[0].fragment.module.code, /fn wetCellHash/);
    assert.equal(renderer.frameUniformFloats[wetnessSlot], 0.75, 'the response of wetness 0.5, as WebGL2 sets wetnessState.x');
    renderer.render({ ...frame, environment: { wetness: 0.5, fogStart: 80, fogUnlit: true } });
    assert.equal(renderer.frameUniformFloats[wetnessSlot], 0.75);
    assert.equal(renderer.frameUniformFloats[FRAME_UNIFORM_OFFSETS.fillColor1 + 3], 80);
    assert.equal(renderer.frameUniformFloats[FRAME_UNIFORM_OFFSETS.fillColor0 + 3], 1);
    const pipelineCount = mock.created.pipelines.length;
    renderer.render(frame);
    renderer.render({ ...frame, environment: { wetness: 0.5 } });
    assert.equal(mock.created.pipelines.length, pipelineCount, 'both variants stay cached');
    renderer.render(frame);
    assert.equal(renderer.frameUniformFloats[wetnessSlot], 0);
    renderer.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true });
    resetSharedWebGpuDevice();
  }
});
