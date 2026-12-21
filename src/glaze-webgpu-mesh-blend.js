// Mesh blend on the WebGPU Glaze renderer (#4364): ports src/mesh-blend.js.
// Draws an opaque non-water/non-canopy part-ID guide via WebGpuRenderPasses and blends seams along the same
// 24-tap golden-angle spiral, depth reach and normal discontinuity checks as WebGL2.
import {
  MESH_BLEND_LIMITS,
  MESH_BLEND_MAXIMUM_PIXEL_RADIUS,
  MESH_BLEND_TAPS,
  blendRadiusTable,
  meshBlendSpiralTaps,
} from './mesh-blend-constants.js';
import { ensureWebGpuPassSupport, WEBGPU_RENDER_PASS_MODES } from './glaze-webgpu-passes.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { alignBytes4, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// inverseViewProjection (16), eyeAndPixelsPerMetre (4), orthoAndCount (4).
const UNIFORM_FLOATS = 24;
const TAPS = meshBlendSpiralTaps();
const WGSL_FLOAT = value => (Number.isInteger(value) ? `${value}.0` : String(Math.fround(value)));
const TAP_TABLE_WGSL = TAPS.map(tap => `vec3<f32>(${tap.map(WGSL_FLOAT).join(', ')})`).join(', ');
const TAP_TOTAL_WEIGHT_WGSL = WGSL_FLOAT(TAPS.reduce((sum, tap) => sum + tap[2], 0));

function isMeshBlendPartBatch(batch) {
  return !batch.shadowOnly
    && !(batch.inLiquidPass ?? batch.glass)
    && batch.blendMode === 'opaque'
    && !batch.water
    && !(batch.canopy >= 1);
}

/** WGSL seam-blend shader matching `blendFragment` in src/mesh-blend.js in bottom-up WebGL2 coordinates. */
export function createWebGpuMeshBlendShader({ multisampled, reversedDepth = false }) {
  return `struct BlendUniforms {
  inverseViewProjection: mat4x4<f32>,
  eyeAndPixelsPerMetre: vec4<f32>,
  orthoAndCount: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(2) var partTexture: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> radii: array<f32>;
@group(0) @binding(4) var<uniform> params: BlendUniforms;
${FULLSCREEN_TRIANGLE_WGSL}
const TAP_OFFSETS = array<vec3<f32>, ${MESH_BLEND_TAPS.count}>(${TAP_TABLE_WGSL});

fn gpuCoord(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> vec2<i32> {
  let clamped = clamp(glPixel, vec2<i32>(0), lastPixel);
  return vec2<i32>(clamped.x, lastPixel.y - clamped.y);
}

fn partAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> i32 {
  let bytes = vec4<i32>(textureLoad(partTexture, gpuCoord(glPixel, lastPixel), 0) * 255.0 + 0.5);
  return bytes.x + bytes.y * 256 + bytes.z * 65536;
}

fn radiusOf(part: i32) -> f32 {
  let count = i32(params.orthoAndCount.y);
  if (part > 0 && part < count) {
    return radii[part];
  }
  return 0.0;
}

fn depthAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> f32 {
  let coord = gpuCoord(glPixel, lastPixel);
${multisampled
    ? (reversedDepth
      ? `  var nearest = 0.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(sceneDepth); sampleIndex++) {
    nearest = max(nearest, textureLoad(sceneDepth, coord, i32(sampleIndex)));
  }
  return 1.0 - nearest;`
      : `  var nearest = 1.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(sceneDepth); sampleIndex++) {
    nearest = min(nearest, textureLoad(sceneDepth, coord, i32(sampleIndex)));
  }
  return nearest;`)
    : (reversedDepth ? '  return 1.0 - textureLoad(sceneDepth, coord, 0);' : '  return textureLoad(sceneDepth, coord, 0);')}
}

fn positionAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> vec3<f32> {
  let clamped = clamp(glPixel, vec2<i32>(0), lastPixel);
  let depth = depthAt(clamped, lastPixel);
  let ndc = vec4<f32>((vec2<f32>(clamped) + 0.5) / vec2<f32>(lastPixel + vec2<i32>(1)) * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  let world = params.inverseViewProjection * ndc;
  return world.xyz / world.w;
}

fn shorterStep(first: vec3<f32>, second: vec3<f32>) -> vec3<f32> {
  let firstLength = dot(first, first);
  let secondLength = dot(second, second);
  if (secondLength < 1e-14 || (firstLength >= 1e-14 && firstLength < secondLength)) {
    return first;
  }
  return second;
}

fn stepAlong(glPixel: vec2<i32>, delta: vec2<i32>, center: vec3<f32>, part: i32, lastPixel: vec2<i32>) -> vec3<f32> {
  let forward = positionAt(glPixel + delta, lastPixel) - center;
  let backward = center - positionAt(glPixel - delta, lastPixel);
  let forwardSame = partAt(glPixel + delta, lastPixel) == part;
  let backwardSame = partAt(glPixel - delta, lastPixel) == part;
  if (forwardSame != backwardSame) {
    return select(backward, forward, forwardSame);
  }
  return shorterStep(forward, backward);
}

fn normalAt(glPixel: vec2<i32>, center: vec3<f32>, part: i32, lastPixel: vec2<i32>) -> vec3<f32> {
  let raw = cross(stepAlong(glPixel, vec2<i32>(1, 0), center, part, lastPixel), stepAlong(glPixel, vec2<i32>(0, 1), center, part, lastPixel));
  let toEye = normalize(params.eyeAndPixelsPerMetre.xyz - center);
  if (dot(raw, raw) < 1e-20) {
    return toEye;
  }
  let normal = normalize(raw);
  return select(normal, -normal, dot(normal, toEye) < 0.0);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let size = vec2<i32>(textureDimensions(sourceTexture));
  let lastPixel = size - vec2<i32>(1);
  let glPixel = vec2<i32>(i32(input.clipPosition.x), lastPixel.y - i32(input.clipPosition.y));
  let source = textureLoad(sourceTexture, gpuCoord(glPixel, lastPixel), 0);
  let part = partAt(glPixel, lastPixel);
  if (part <= 0) {
    return source;
  }
  let radius = radiusOf(part);
  if (radius <= 0.0) {
    return source;
  }
  let center = positionAt(glPixel, lastPixel);
  let eye = params.eyeAndPixelsPerMetre.xyz;
  let pixelsPerMetre = params.eyeAndPixelsPerMetre.w;
  let orthographic = params.orthoAndCount.x;
  let denom = select(length(center - eye), 1.0, orthographic > 0.5);
  let pixelRadius = clamp(radius * pixelsPerMetre / max(denom, 1e-6), 1.0, ${MESH_BLEND_MAXIMUM_PIXEL_RADIUS}.0);
  let reach = radius * 3.0;
  var colorSum = vec3<f32>(0.0);
  var otherWeight = 0.0;
  var nearestTap = glPixel;
  var nearestPosition = center;
  var nearestPart = 0;
  var found = false;
  for (var index = 0; index < ${MESH_BLEND_TAPS.count}; index++) {
    let tapOffset = TAP_OFFSETS[index];
    let tap = glPixel + vec2<i32>(round(tapOffset.xy * pixelRadius));
    let tapPart = partAt(tap, lastPixel);
    if (tapPart <= 0 || tapPart == part || radiusOf(tapPart) > 0.0) {
      continue;
    }
    let tapPosition = positionAt(tap, lastPixel);
    if (distance(tapPosition, center) > reach) {
      continue;
    }
    if (!found) {
      nearestTap = tap;
      nearestPosition = tapPosition;
      nearestPart = tapPart;
    }
    found = true;
    colorSum += tapOffset.z * textureLoad(sourceTexture, gpuCoord(tap, lastPixel), 0).rgb;
    otherWeight += tapOffset.z;
  }
  if (!found) {
    return source;
  }
  let creased = smoothstep(0.05, 0.4, 1.0 - dot(normalAt(glPixel, center, part, lastPixel), normalAt(nearestTap, nearestPosition, nearestPart, lastPixel)));
  let amount = smoothstep(0.0, 0.5, otherWeight / ${TAP_TOTAL_WEIGHT_WGSL}) * creased;
  return vec4<f32>(mix(source.rgb, colorSum / otherWeight, amount), source.a);
}`;
}

function sameTable(first, second) {
  return first?.length === second.length && first.every((value, index) => value === second[index]);
}

/** Installs mesh blend on a WebGPUGlazeRenderer, matching `installMeshBlend` in src/mesh-blend.js. */
export function installWebGpuMeshBlend(renderer) {
  if (renderer.meshBlend) return renderer;
  const device = renderer.device;
  const stageFlags = gpuShaderStageFlags();
  const bufferUsage = gpuBufferUsageFlags();
  const textureUsage = gpuTextureUsageFlags();

  const uniformBuffer = device.createBuffer({
    label: 'glaze-webgpu-mesh-blend-uniforms',
    size: UNIFORM_FLOATS * 4,
    usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
  });
  const uniformFloats = new Float32Array(UNIFORM_FLOATS);
  const layouts = new Map();
  const pipelines = new Map();
  let partTexture = null;
  let partView = null;
  let partSize = { width: 0, height: 0 };
  let radiusBuffer = null;
  let radiusCapacity = 0;
  let cachedTable = null;

  function ensurePartTarget(width, height) {
    if (partTexture && partSize.width === width && partSize.height === height) return;
    partTexture?.destroy?.();
    partTexture = device.createTexture({
      label: 'glaze-webgpu-mesh-blend-parts',
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
    });
    partView = partTexture.createView();
    partSize = { width, height };
  }

  function ensureRadiusBuffer(table) {
    if (radiusBuffer && sameTable(cachedTable, table)) return;
    const needed = Math.max(4, table.length);
    if (!radiusBuffer || needed > radiusCapacity) {
      radiusBuffer?.destroy?.();
      radiusCapacity = needed;
      radiusBuffer = device.createBuffer({
        label: 'glaze-webgpu-mesh-blend-radii',
        size: alignBytes4(needed * 4),
        usage: bufferUsage.STORAGE | bufferUsage.COPY_DST,
      });
    }
    device.queue.writeBuffer(radiusBuffer, 0, table);
    cachedTable = Float32Array.from(table);
  }

  function pipelineFor(colorFormat, multisampled, reversedDepth) {
    const layoutKey = multisampled ? 'ms' : 'ss';
    let layout = layouts.get(layoutKey);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: `glaze-webgpu-mesh-blend-layout-${layoutKey}`,
        entries: [
          { binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
          { binding: 2, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 3, visibility: stageFlags.FRAGMENT, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
      layouts.set(layoutKey, layout);
    }
    const key = `${colorFormat}:${layoutKey}:${reversedDepth ? 1 : 0}`;
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      const module = device.createShaderModule({
        label: `glaze-webgpu-mesh-blend-${key}`,
        code: createWebGpuMeshBlendShader({ multisampled, reversedDepth }),
      });
      pipeline = device.createRenderPipeline({
        label: `glaze-webgpu-mesh-blend-pipeline-${key}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      pipelines.set(key, pipeline);
    }
    return { layout, pipeline };
  }

  function activeTable(rendererInUse, frame) {
    if (!frame || frame.pass !== undefined || frame.reflectionTarget || rendererInUse.benchmark) return null;
    const passes = ensureWebGpuPassSupport(rendererInUse);
    const table = blendRadiusTable(passes.objectParts(), rendererInUse.meshBlend.radii);
    return table.some(radius => radius > 0) ? table : null;
  }

  const stage = {
    name: 'Mesh blend',
    isActive(rendererInUse, frame) {
      return activeTable(rendererInUse, frame) !== null;
    },
    needsDepth(rendererInUse, frame) {
      return activeTable(rendererInUse, frame) !== null;
    },
    record(rendererInUse, { encoder, sourceView, targetView, width, height, colorFormat, frame, environment, pixelsPerUnit }) {
      const table = activeTable(rendererInUse, frame);
      if (!table) return { applied: false, drawCalls: 0 };
      const passes = ensureWebGpuPassSupport(rendererInUse);
      ensurePartTarget(width, height);
      ensureRadiusBuffer(table);
      const { drawCalls: idDraws } = passes.recordDraws(
        encoder,
        WEBGPU_RENDER_PASS_MODES.objectId,
        'objectId',
        { ...frame, pass: 'objectId' },
        environment,
        pixelsPerUnit,
        { colorView: partView, batchFilter: isMeshBlendPartBatch, preserveLastObjectId: true },
      );

      uniformFloats.fill(0);
      uniformFloats.set(rendererInUse.inverseViewProjection, 0);
      uniformFloats[16] = frame.eye[0];
      uniformFloats[17] = frame.eye[1];
      uniformFloats[18] = frame.eye[2];
      uniformFloats[19] = rendererInUse.projection[5] * height * 0.5;
      uniformFloats[20] = rendererInUse.projection[15] === 1 ? 1 : 0;
      uniformFloats[21] = table.length;
      device.queue.writeBuffer(uniformBuffer, 0, uniformFloats);

      const multisampled = rendererInUse.samples > 1;
      const { layout, pipeline } = pipelineFor(colorFormat, multisampled, rendererInUse.reversedDepth);
      const bindGroup = device.createBindGroup({
        label: 'glaze-webgpu-mesh-blend-bg',
        layout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: rendererInUse.msaaDepthView },
          { binding: 2, resource: partView },
          { binding: 3, resource: { buffer: radiusBuffer } },
          { binding: 4, resource: { buffer: uniformBuffer } },
        ],
      });
      const pass = encoder.beginRenderPass({
        label: 'glaze-webgpu-mesh-blend-pass',
        colorAttachments: [{ view: targetView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
      return { applied: true, drawCalls: idDraws + 1 };
    },
    releaseTargets() {
      partTexture?.destroy?.();
      partTexture = null;
      partView = null;
      partSize = { width: 0, height: 0 };
    },
    dispose() {
      stage.releaseTargets();
      uniformBuffer?.destroy?.();
      radiusBuffer?.destroy?.();
      radiusBuffer = null;
      radiusCapacity = 0;
      cachedTable = null;
    },
  };

  renderer.postStages ??= [];
  renderer.postStages.push(stage);
  renderer.meshBlend = { limits: MESH_BLEND_LIMITS, radii: new Map() };
  return renderer;
}
