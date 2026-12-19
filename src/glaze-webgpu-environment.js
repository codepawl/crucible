import {
  ENVIRONMENT_LOOKUP_HEIGHT,
  ENVIRONMENT_LOOKUP_WIDTH,
} from './environment-shading.js';
import {
  ENVIRONMENT_BRDF_SIZE,
  ENVIRONMENT_IRRADIANCE_HEIGHT,
  ENVIRONMENT_IRRADIANCE_WIDTH,
  assertEnvironmentMap,
  computeIrradianceCoefficients,
  computeIrradianceGrid,
  environmentSpecularLayout,
} from './environment.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { EQUIRECTANGULAR_WGSL, FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';

const HALF_FLOAT_MAX = 65504;
const PREFILTER_SAMPLE_COUNT = 256;
const BRDF_SAMPLE_COUNT = 256;
const UNIFORM_STRIDE_BYTES = 256;

const FLOAT_CONVERSION_BUFFER = new ArrayBuffer(4);
const FLOAT32_VIEW = new Float32Array(FLOAT_CONVERSION_BUFFER);
const UINT32_VIEW = new Uint32Array(FLOAT_CONVERSION_BUFFER);

const DOWNSAMPLE_SHADER_WGSL = `${FULLSCREEN_TRIANGLE_WGSL}
@group(0) @binding(0) var sourceLevel: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let dimensions = vec2<f32>(textureDimensions(sourceLevel, 0));
  let offset = vec2<f32>(0.25) / max(dimensions, vec2<f32>(1.0));
  let topLeft = textureSampleLevel(sourceLevel, sourceSampler, input.textureCoordinate + vec2<f32>(-offset.x, -offset.y), 0.0).rgb;
  let topRight = textureSampleLevel(sourceLevel, sourceSampler, input.textureCoordinate + vec2<f32>(offset.x, -offset.y), 0.0).rgb;
  let bottomLeft = textureSampleLevel(sourceLevel, sourceSampler, input.textureCoordinate + vec2<f32>(-offset.x, offset.y), 0.0).rgb;
  let bottomRight = textureSampleLevel(sourceLevel, sourceSampler, input.textureCoordinate + vec2<f32>(offset.x, offset.y), 0.0).rgb;
  let average = (topLeft + topRight + bottomLeft + bottomRight) * 0.25;
  return vec4<f32>(min(average, vec3<f32>(${HALF_FLOAT_MAX}.0)), 1.0);
}
`;

const PREFILTER_SHADER_WGSL = `${FULLSCREEN_TRIANGLE_WGSL}
${EQUIRECTANGULAR_WGSL}
struct PrefilterUniforms {
  roughness: f32,
  sourceLevelOffset: f32,
  sourceWidth: f32,
  sourceHeight: f32,
};

@group(0) @binding(0) var sourceMap: texture_2d<f32>;
@group(0) @binding(1) var repeatSampler: sampler;
@group(0) @binding(2) var<uniform> params: PrefilterUniforms;

const PI: f32 = 3.14159265359;
const SAMPLE_COUNT: u32 = ${PREFILTER_SAMPLE_COUNT}u;

fn radicalInverse(bitsInput: u32) -> f32 {
  var bits = (bitsInput << 16u) | (bitsInput >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  if (params.roughness < 0.001) {
    let sampled = textureSampleLevel(sourceMap, repeatSampler, input.textureCoordinate, params.sourceLevelOffset).rgb;
    return vec4<f32>(min(sampled, vec3<f32>(65000.0)), 1.0);
  }
  let normal = directionFromEquirectangular(input.textureCoordinate);
  let helper = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(normal.y) < 0.999);
  let tangent = normalize(cross(helper, normal));
  let bitangent = cross(normal, tangent);
  let alphaSquared = pow(params.roughness, 4.0);
  let texelSolidAngle = 4.0 * PI / (params.sourceWidth * params.sourceHeight);
  var total = vec3<f32>(0.0);
  var totalWeight: f32 = 0.0;
  for (var index: u32 = 0u; index < SAMPLE_COUNT; index += 1u) {
    let firstRandom = f32(index) / f32(SAMPLE_COUNT);
    let secondRandom = radicalInverse(index);
    let cosineHalf = sqrt((1.0 - secondRandom) / (1.0 + (alphaSquared - 1.0) * secondRandom));
    let sineHalf = sqrt(max(1.0 - cosineHalf * cosineHalf, 0.0));
    let azimuth = 2.0 * PI * firstRandom;
    let halfway = tangent * (sineHalf * cos(azimuth)) + bitangent * (sineHalf * sin(azimuth)) + normal * cosineHalf;
    let light = reflect(-normal, halfway);
    let normalLight = dot(normal, light);
    if (normalLight <= 0.0) {
      continue;
    }
    let denominator = cosineHalf * cosineHalf * (alphaSquared - 1.0) + 1.0;
    let distribution = alphaSquared / (PI * denominator * denominator);
    let sampleSolidAngle = 1.0 / (f32(SAMPLE_COUNT) * distribution * 0.25 + 0.0001);
    let sourceLevel = max(0.5 * log2(sampleSolidAngle / texelSolidAngle) + 1.0, 0.0);
    total += textureSampleLevel(sourceMap, repeatSampler, equirectangularFromDirection(light), sourceLevel).rgb * normalLight;
    totalWeight += normalLight;
  }
  return vec4<f32>(min(total / max(totalWeight, 0.0001), vec3<f32>(65000.0)), 1.0);
}
`;

const BRDF_SHADER_WGSL = `${FULLSCREEN_TRIANGLE_WGSL}
const PI: f32 = 3.14159265359;
const SAMPLE_COUNT: u32 = ${BRDF_SAMPLE_COUNT}u;

fn radicalInverse(bitsInput: u32) -> f32 {
  var bits = (bitsInput << 16u) | (bitsInput >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let normalView = max(input.textureCoordinate.x, 0.001);
  let roughness = max(input.textureCoordinate.y, 0.02);
  let alpha = roughness * roughness;
  let alphaSquared = alpha * alpha;
  let visibilityBias = alpha * 0.5;
  let view = vec3<f32>(sqrt(1.0 - normalView * normalView), 0.0, normalView);
  var scale: f32 = 0.0;
  var offset: f32 = 0.0;
  for (var index: u32 = 0u; index < SAMPLE_COUNT; index += 1u) {
    let firstRandom = f32(index) / f32(SAMPLE_COUNT);
    let secondRandom = radicalInverse(index);
    let cosineHalf = sqrt((1.0 - secondRandom) / (1.0 + (alphaSquared - 1.0) * secondRandom));
    let sineHalf = sqrt(max(1.0 - cosineHalf * cosineHalf, 0.0));
    let azimuth = 2.0 * PI * firstRandom;
    let halfway = vec3<f32>(sineHalf * cos(azimuth), sineHalf * sin(azimuth), cosineHalf);
    let light = 2.0 * dot(view, halfway) * halfway - view;
    let normalLight = max(light.z, 0.0);
    let normalHalf = max(halfway.z, 0.0);
    let viewHalf = max(dot(view, halfway), 0.0);
    if (normalLight <= 0.0) {
      continue;
    }
    let geometry = (normalLight / (normalLight * (1.0 - visibilityBias) + visibilityBias))
      * (normalView / (normalView * (1.0 - visibilityBias) + visibilityBias));
    let visibility = geometry * viewHalf / max(normalHalf * normalView, 0.0001);
    let fresnelTerm = pow(1.0 - viewHalf, 5.0);
    scale += (1.0 - fresnelTerm) * visibility;
    offset += fresnelTerm * visibility;
  }
  return vec4<f32>(scale / f32(SAMPLE_COUNT), offset / f32(SAMPLE_COUNT), 0.0, 1.0);
}
`;

/** Converts a finite JS number (clamped to positive half-float range) to IEEE 754 binary16 bits. */
export function float32ToFloat16(value) {
  const clamped = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), HALF_FLOAT_MAX);
  FLOAT32_VIEW[0] = clamped;
  const bits = UINT32_VIEW[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  const mantissa = bits & 0x7fffff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    const subnormal = (mantissa | 0x800000) >>> (1 - exponent + 13);
    return sign | subnormal;
  }
  if (exponent >= 31) return sign | 0x7bff;
  return sign | (exponent << 10) | (mantissa >>> 13);
}

/** Packs RGB or RGBA Float32 equirectangular environment data into clamped RGBA float16 uint16 values. */
export function packRgbaFloat16(data, width, height, channels) {
  const pixelCount = width * height;
  const packed = new Uint16Array(pixelCount * 4);
  const oneHalf = 0x3c00;
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const sourceOffset = pixel * channels;
    const targetOffset = pixel * 4;
    packed[targetOffset] = float32ToFloat16(data[sourceOffset]);
    packed[targetOffset + 1] = float32ToFloat16(data[sourceOffset + 1]);
    packed[targetOffset + 2] = float32ToFloat16(data[sourceOffset + 2]);
    packed[targetOffset + 3] = oneHalf;
  }
  return packed;
}

function packIrradianceRowsHalfFloat(grid) {
  const paddedWidth = ENVIRONMENT_IRRADIANCE_WIDTH + 2;
  const packed = new Uint16Array(paddedWidth * ENVIRONMENT_IRRADIANCE_HEIGHT * 4);
  const oneHalf = 0x3c00;
  for (let row = 0; row < ENVIRONMENT_IRRADIANCE_HEIGHT; row++) {
    for (let paddedColumn = 0; paddedColumn < paddedWidth; paddedColumn++) {
      const column = (paddedColumn - 1 + ENVIRONMENT_IRRADIANCE_WIDTH) % ENVIRONMENT_IRRADIANCE_WIDTH;
      const sourceOffset = (row * ENVIRONMENT_IRRADIANCE_WIDTH + column) * 3;
      const targetOffset = (row * paddedWidth + paddedColumn) * 4;
      packed[targetOffset] = float32ToFloat16(grid[sourceOffset]);
      packed[targetOffset + 1] = float32ToFloat16(grid[sourceOffset + 1]);
      packed[targetOffset + 2] = float32ToFloat16(grid[sourceOffset + 2]);
      packed[targetOffset + 3] = oneHalf;
    }
  }
  return packed;
}

const cachedDevicePipelines = new WeakMap();

function getEnvironmentPipelines(device) {
  let cached = cachedDevicePipelines.get(device);
  if (cached) return cached;

  const stage = gpuShaderStageFlags();
  const downsampleLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-env-downsample-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const prefilterLayout = device.createBindGroupLayout({
    label: 'glaze-webgpu-env-prefilter-layout',
    entries: [
      { binding: 0, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: stage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });

  const downsampleModule = device.createShaderModule({ label: 'glaze-webgpu-env-downsample', code: DOWNSAMPLE_SHADER_WGSL });
  const prefilterModule = device.createShaderModule({ label: 'glaze-webgpu-env-prefilter', code: PREFILTER_SHADER_WGSL });
  const brdfModule = device.createShaderModule({ label: 'glaze-webgpu-env-brdf', code: BRDF_SHADER_WGSL });

  const downsamplePipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-env-downsample-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [downsampleLayout] }),
    vertex: { module: downsampleModule, entryPoint: 'vertexMain' },
    fragment: { module: downsampleModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  const prefilterPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-env-prefilter-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [prefilterLayout] }),
    vertex: { module: prefilterModule, entryPoint: 'vertexMain' },
    fragment: { module: prefilterModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  const brdfPipeline = device.createRenderPipeline({
    label: 'glaze-webgpu-env-brdf-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
    vertex: { module: brdfModule, entryPoint: 'vertexMain' },
    fragment: { module: brdfModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });

  const repeatSampler = device.createSampler({
    label: 'glaze-webgpu-env-repeat',
    addressModeU: 'repeat',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
  });
  const clampSampler = device.createSampler({
    label: 'glaze-webgpu-env-clamp',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
  });

  cached = {
    downsampleLayout,
    prefilterLayout,
    downsamplePipeline,
    prefilterPipeline,
    brdfPipeline,
    repeatSampler,
    clampSampler,
  };
  cachedDevicePipelines.set(device, cached);
  return cached;
}

/** Creates 1x1 dummy textures + filtering samplers used when a scene has no environment map. */
export function createFallbackWebGpuEnvironment(device) {
  const usage = gpuTextureUsageFlags();
  const blackPixel = new Uint16Array([0, 0, 0, 0x3c00]);
  const specularTexture = device.createTexture({
    label: 'glaze-webgpu-env-fallback-specular',
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  const brdfTexture = device.createTexture({
    label: 'glaze-webgpu-env-fallback-brdf',
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.COPY_DST,
  });
  device.queue.writeTexture({ texture: specularTexture }, blackPixel, { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  device.queue.writeTexture({ texture: brdfTexture }, blackPixel, { bytesPerRow: 8, rowsPerImage: 1 }, [1, 1, 1]);
  const pipelines = getEnvironmentPipelines(device);
  const specularView = specularTexture.createView();
  const brdfView = brdfTexture.createView();
  return {
    isFallback: true,
    specularTexture,
    brdfTexture,
    specularView,
    brdfView,
    zenithIrradiance: [0, 0, 0],
    repeatSampler: pipelines.repeatSampler,
    clampSampler: pipelines.clampSampler,
    levelCount: 1,
    bytes: 0,
    dispose() {
      specularTexture.destroy?.();
      brdfTexture.destroy?.();
    },
  };
}

function sampleZenithIrradiance(irradianceGrid) {
  const centerColumn = ENVIRONMENT_IRRADIANCE_WIDTH >> 1;
  const leftOffset = Math.max(0, centerColumn - 1) * 3;
  const rightOffset = centerColumn * 3;
  return [
    0.5 * (irradianceGrid[leftOffset] + irradianceGrid[rightOffset]),
    0.5 * (irradianceGrid[leftOffset + 1] + irradianceGrid[rightOffset + 1]),
    0.5 * (irradianceGrid[leftOffset + 2] + irradianceGrid[rightOffset + 2]),
  ];
}

/**
 * Prefilters an equirectangular HDR environment map into GGX mips, split-sum BRDF LUT, and irradiance grid on WebGPU.
 * `specularOnly` stops after the GGX mips, which is all a reflection probe reads (src/glaze-webgpu-probes.js): the lookup
 * table and the irradiance grid stay with the scene's own environment.
 */
export function createWebGpuEnvironmentResources(device, map, { specularOnly = false } = {}) {
  assertEnvironmentMap(map);
  const started = performance.now();
  const usage = gpuTextureUsageFlags();
  const buffers = gpuBufferUsageFlags();
  const layout = environmentSpecularLayout(map);
  const pipelines = getEnvironmentPipelines(device);
  const sourceLevelCount = Math.floor(Math.log2(Math.max(map.width, map.height))) + 1;

  const sourceTexture = device.createTexture({
    label: 'glaze-webgpu-env-source',
    size: [map.width, map.height, 1],
    mipLevelCount: sourceLevelCount,
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT | usage.COPY_DST,
  });
  const sourceHalfFloat = packRgbaFloat16(map.data, map.width, map.height, map.channels);
  device.queue.writeTexture(
    { texture: sourceTexture, mipLevel: 0 },
    sourceHalfFloat,
    { bytesPerRow: map.width * 8, rowsPerImage: map.height },
    [map.width, map.height, 1],
  );

  const specularTexture = device.createTexture({
    label: 'glaze-webgpu-env-specular',
    size: [layout.width, layout.height, 1],
    mipLevelCount: layout.levelCount,
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT,
  });
  const brdfTexture = specularOnly ? null : device.createTexture({
    label: 'glaze-webgpu-env-brdf',
    size: [ENVIRONMENT_LOOKUP_WIDTH, ENVIRONMENT_LOOKUP_HEIGHT, 1],
    format: 'rgba16float',
    usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT | usage.COPY_DST,
  });

  const uniformStride = Math.max(device.limits?.minUniformBufferOffsetAlignment ?? UNIFORM_STRIDE_BYTES, UNIFORM_STRIDE_BYTES);
  const uniformBuffer = device.createBuffer({
    label: 'glaze-webgpu-env-prefilter-uniforms',
    size: layout.levelCount * uniformStride,
    usage: buffers.UNIFORM | buffers.COPY_DST,
  });
  const uniformStaging = new Float32Array(layout.levelCount * (uniformStride / 4));
  for (let level = 0; level < layout.levelCount; level++) {
    const floatOffset = level * (uniformStride / 4);
    uniformStaging[floatOffset] = level / Math.max(1, layout.levelCount - 1);
    uniformStaging[floatOffset + 1] = Math.max(0, Math.log2(map.width / layout.levels[level].width));
    uniformStaging[floatOffset + 2] = map.width;
    uniformStaging[floatOffset + 3] = map.height;
  }
  device.queue.writeBuffer(uniformBuffer, 0, uniformStaging.buffer, 0, uniformStaging.byteLength);

  const encoder = device.createCommandEncoder({ label: 'glaze-webgpu-env-prefilter' });
  for (let level = 1; level < sourceLevelCount; level++) {
    const downsampleBindGroup = device.createBindGroup({
      layout: pipelines.downsampleLayout,
      entries: [
        { binding: 0, resource: sourceTexture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
        { binding: 1, resource: pipelines.clampSampler },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: `glaze-webgpu-env-downsample-${level}`,
      colorAttachments: [{
        view: sourceTexture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    pass.setPipeline(pipelines.downsamplePipeline);
    pass.setBindGroup(0, downsampleBindGroup);
    pass.draw(3);
    pass.end();
  }

  const fullSourceView = sourceTexture.createView();
  for (let level = 0; level < layout.levelCount; level++) {
    const prefilterBindGroup = device.createBindGroup({
      layout: pipelines.prefilterLayout,
      entries: [
        { binding: 0, resource: fullSourceView },
        { binding: 1, resource: pipelines.repeatSampler },
        { binding: 2, resource: { buffer: uniformBuffer, offset: level * uniformStride, size: 16 } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: `glaze-webgpu-env-prefilter-${level}`,
      colorAttachments: [{
        view: specularTexture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    pass.setPipeline(pipelines.prefilterPipeline);
    pass.setBindGroup(0, prefilterBindGroup);
    pass.draw(3);
    pass.end();
  }

  const brdfView = brdfTexture?.createView() ?? null;
  if (!specularOnly) {
    const brdfPass = encoder.beginRenderPass({
      label: 'glaze-webgpu-env-brdf-pass',
      colorAttachments: [{
        view: brdfView,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    brdfPass.setPipeline(pipelines.brdfPipeline);
    brdfPass.setViewport?.(0, 0, ENVIRONMENT_BRDF_SIZE, ENVIRONMENT_BRDF_SIZE, 0, 1);
    brdfPass.draw(3);
    brdfPass.end();
  }

  device.queue.submit([encoder.finish()]);
  sourceTexture.destroy?.();
  uniformBuffer.destroy?.();

  if (specularOnly) {
    return {
      isFallback: false,
      data: map.data,
      specularTexture,
      specularView: specularTexture.createView(),
      levelCount: layout.levelCount,
      bytes: layout.bytes - ENVIRONMENT_LOOKUP_WIDTH * ENVIRONMENT_LOOKUP_HEIGHT * 8,
      dispose() {
        specularTexture.destroy?.();
      },
    };
  }

  const irradianceSource = map.irradianceSource ?? map;
  const irradiance = computeIrradianceCoefficients(irradianceSource);
  const irradianceGrid = computeIrradianceGrid(irradianceSource);
  const paddedWidth = ENVIRONMENT_IRRADIANCE_WIDTH + 2;
  const irradianceHalfFloat = packIrradianceRowsHalfFloat(irradianceGrid);
  device.queue.writeTexture(
    { texture: brdfTexture, origin: [0, ENVIRONMENT_BRDF_SIZE, 0] },
    irradianceHalfFloat,
    { bytesPerRow: paddedWidth * 8, rowsPerImage: ENVIRONMENT_IRRADIANCE_HEIGHT },
    [paddedWidth, ENVIRONMENT_IRRADIANCE_HEIGHT, 1],
  );

  return {
    isFallback: false,
    data: map.data,
    irradianceSource: map.irradianceSource,
    specularTexture,
    brdfTexture,
    specularView: specularTexture.createView(),
    brdfView,
    repeatSampler: pipelines.repeatSampler,
    clampSampler: pipelines.clampSampler,
    levelCount: layout.levelCount,
    bytes: layout.bytes,
    irradiance,
    irradianceGrid,
    zenithIrradiance: sampleZenithIrradiance(irradianceGrid),
    prefilterMilliseconds: performance.now() - started,
    dispose() {
      specularTexture.destroy?.();
      brdfTexture.destroy?.();
    },
  };
}
