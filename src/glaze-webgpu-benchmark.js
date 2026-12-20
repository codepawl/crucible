// Benchmark mode on the WebGPU Glaze renderer (#4571): draws each part's base colour without shadows, lighting,
// environment prefiltering, clip planes or post effects, matching createBenchmarkVertexShader and benchmarkFragmentShader
// in src/shaders.js while keeping skinning and morphing active.
import { mat4 } from 'gl-matrix';
import { applyProjection } from './camera.js';
import { clearColourFor } from './clear-colour.js';
import { uploadCrowdPoses } from './glaze-webgpu-crowd-pose.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { FRAME_UNIFORM_OFFSETS, INSTANCE_STRUCT_WGSL, vertexDeformConfig } from './glaze-webgpu-shaders.js';

const POSITION_VERTEX_LAYOUT = {
  arrayStride: 12,
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
};

/** WGSL twin of createBenchmarkVertexShader + benchmarkFragmentShader in src/shaders.js. */
export function createWebGpuBenchmarkShader({ deformed = false } = {}) {
  const { deformHead, vertexIndexArg, worldExpr } = vertexDeformConfig(deformed);
  return `struct FrameUniforms { viewProjection: mat4x4<f32>, };
${INSTANCE_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<storage, read> instances: array<InstanceRecord>;
@group(1) @binding(1) var<storage, read> visibleIndices: array<u32>;
${deformHead}
struct BenchmarkVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) @interpolate(flat) color: vec3<f32>,
};

@vertex
fn vertexMain(
  @location(0) position: vec3<f32>,
  @builtin(instance_index) instanceIndex: u32,
${vertexIndexArg}) -> BenchmarkVertexOutput {
  let instance = instances[visibleIndices[instanceIndex]];
  ${worldExpr}
  var clipPosition = frame.viewProjection * world;
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);
  return BenchmarkVertexOutput(clipPosition, instance.colorAndMetallic.rgb);
}

@fragment
fn fragmentMain(input: BenchmarkVertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(input.color, 1.0);
}`;
}

export function getOrCreateWebGpuBenchmarkPipeline(
  device,
  pipelines,
  layouts,
  { frontFace, deformed = false, colorFormat, depthFormat, samples },
) {
  const key = `${frontFace}:${deformed ? 1 : 0}`;
  const cached = pipelines.benchmarkPipelines.get(key);
  if (cached) return { key, pipeline: cached };
  const moduleKey = deformed ? 'deformed' : 'static';
  let module = pipelines.benchmarkModules.get(moduleKey);
  if (!module) {
    module = device.createShaderModule({
      label: `glaze-webgpu-benchmark-${moduleKey}`,
      code: createWebGpuBenchmarkShader({ deformed }),
    });
    pipelines.benchmarkModules.set(moduleKey, module);
  }
  if (deformed && !pipelines.deformedOpaqueLayout) {
    pipelines.deformedOpaqueLayout = device.createPipelineLayout({
      bindGroupLayouts: [
        layouts.frameBindGroupLayout,
        layouts.instanceBindGroupLayout,
        layouts.materialBindGroupLayout,
        layouts.deformBindGroupLayout,
      ],
    });
  }
  const pipeline = device.createRenderPipeline({
    label: `glaze-webgpu-benchmark-${key}`,
    layout: deformed ? pipelines.deformedOpaqueLayout : pipelines.opaqueLayout,
    vertex: { module, entryPoint: 'vertexMain', buffers: [POSITION_VERTEX_LAYOUT] },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'back', frontFace },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    multisample: { count: samples },
  });
  pipelines.benchmarkPipelines.set(key, pipeline);
  return { key, pipeline };
}

/** Records a full benchmark frame directly to the swapchain (with MSAA when samples > 1), skipping shadows, IBL and post. */
export function recordWebGpuBenchmarkFrame(renderer, frame, width, height) {
  uploadCrowdPoses(renderer, frame);
  mat4.lookAt(renderer.view, frame.eye, frame.target ?? [0, 1.2, 0], frame.up ?? [0, 1, 0]);
  applyProjection(renderer.projection, renderer.withFittedNear({ projection: 'perspective', ...frame }), width / height, { world: renderer.world });
  mat4.multiply(renderer.viewProjection, renderer.projection, renderer.view);
  mat4.invert(renderer.inverseViewProjection, renderer.viewProjection);
  renderer.frameUniformFloats.set(renderer.viewProjection, FRAME_UNIFORM_OFFSETS.viewProjection);
  renderer.device.queue.writeBuffer(renderer.frameUniformBuffer, 0, renderer.frameUniformFloats.buffer, 0, 64);

  const clearColor = clearColourFor(renderer.background, renderer.transparent);
  const swapView = renderer.backend.context.getCurrentTexture().createView();
  const colorAttachment = renderer.samples > 1
    ? {
        view: renderer.msaaColorView,
        resolveTarget: swapView,
        clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
        loadOp: 'clear',
        storeOp: 'discard',
      }
    : {
        view: swapView,
        clearValue: { r: clearColor[0], g: clearColor[1], b: clearColor[2], a: clearColor[3] },
        loadOp: 'clear',
        storeOp: 'store',
      };

  const encoder = renderer.device.createCommandEncoder({ label: 'glaze-webgpu-benchmark-frame' });
  renderer.gpuTimer?.beginFrame();
  const pass = encoder.beginRenderPass({
    label: 'glaze-webgpu-benchmark-pass',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: {
      view: renderer.msaaDepthView,
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'discard',
    },
    timestampWrites: renderer.gpuTimer?.timestampWrites(true, true),
  });
  pass.setBindGroup(0, renderer.frameBindGroup);
  let activeKey = null;
  let drawCalls = 0;
  let trianglesDrawn = 0;
  for (const batch of renderer.batches) {
    const resolved = getOrCreateWebGpuBenchmarkPipeline(renderer.device, renderer.pipelines, renderer.layouts, {
      frontFace: batch.frontFace,
      deformed: batch.deformed,
      colorFormat: renderer.colorFormat,
      depthFormat: renderer.depthFormat,
      samples: renderer.samples,
    });
    if (resolved.key !== activeKey) {
      pass.setPipeline(resolved.pipeline);
      activeKey = resolved.key;
    }
    pass.setBindGroup(1, batch.identityInstanceBindGroup);
    pass.setBindGroup(2, batch.materialBindGroup);
    if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
    drawIndexedGeometry(pass, batch, batch.instanceCount, 0, { withNormal: false });
    drawCalls += 1;
    trianglesDrawn += (batch.indexCount / 3) * batch.instanceCount;
  }
  pass.end();
  renderer.device.queue.submit([encoder.finish()]);
  renderer.stats.drawCalls = drawCalls;
  renderer.stats.trianglesDrawn = trianglesDrawn;
}
