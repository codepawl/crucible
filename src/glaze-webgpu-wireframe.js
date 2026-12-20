// WebGPU wireframe edge overlay for `withWireframe` (#4364), matching `drawWireframe` in `src/wireframe-pass.js`.
// Draws screen-space edge quads over the diffuse pass target with a depth bias so edges win against their surface.
import { mat4 } from 'gl-matrix';
import { polygonMeshOf } from './agent-mesh.js';
import { MAXIMUM_WIREFRAME_SEGMENTS, WIREFRAME_KINDS, WIREFRAME_SEGMENT_STRIDE, meshWireframe } from './mesh-wireframe.js';

const DEPTH_BIAS = 2e-4;
const MAXIMUM_WIREFRAME_FRAME_SEGMENTS = 1_000_000;
const MAXIMUM_WIREFRAME_REPORTED_PARTS = 20;
const SEGMENT_STRIDE_BYTES = WIREFRAME_SEGMENT_STRIDE * 4;
const DYNAMIC_UNIFORM_STRIDE = 256;
const alignBytes4 = byteLength => Math.max(4, Math.ceil(byteLength / 4) * 4);
const bufferUsageFlags = () => globalThis.GPUBufferUsage ?? { VERTEX: 0x0020, UNIFORM: 0x0040, COPY_DST: 0x0008 };
const shaderStageFlags = () => globalThis.GPUShaderStage ?? { VERTEX: 0x1, FRAGMENT: 0x2 };

const WIREFRAME_WGSL = `struct FrameStyle {
  viewportAndBias: vec4<f32>,
  halfWidths0: vec4<f32>,
  halfWidths1: vec4<f32>,
  colors: array<vec4<f32>, 5>,
};
struct PartTransform {
  modelViewProjection: mat4x4<f32>,
};
@group(0) @binding(0) var<uniform> style: FrameStyle;
@group(0) @binding(1) var<uniform> partTransform: PartTransform;

struct WireVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) @interpolate(flat) edgeKind: u32,
};

@vertex
fn vertexMain(
  @location(0) endpointA: vec3<f32>,
  @location(1) endpointB: vec3<f32>,
  @location(2) kind: f32,
  @builtin(vertex_index) vertexIndex: u32,
) -> WireVertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let kindIndex = u32(clamp(kind + 0.5, 0.0, 4.0));
  let halfWidth = select(style.halfWidths0[kindIndex], style.halfWidths1.x, kindIndex == 4u);
  var clipA = partTransform.modelViewProjection * vec4<f32>(endpointA, 1.0);
  var clipB = partTransform.modelViewProjection * vec4<f32>(endpointB, 1.0);
  let nearW = 1e-4;
  var output: WireVertexOutput;
  output.edgeKind = kindIndex;
  if (clipA.w < nearW && clipB.w < nearW) {
    output.clipPosition = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return output;
  }
  if (clipA.w < nearW) {
    clipA = mix(clipA, clipB, (nearW - clipA.w) / (clipB.w - clipA.w));
  }
  if (clipB.w < nearW) {
    clipB = mix(clipB, clipA, (nearW - clipB.w) / (clipA.w - clipB.w));
  }
  let viewport = style.viewportAndBias.xy;
  let screenA = clipA.xy / clipA.w * viewport * 0.5;
  let screenB = clipB.xy / clipB.w * viewport * 0.5;
  let along = screenB - screenA;
  let direction = select(vec2<f32>(1.0, 0.0), normalize(along), length(along) > 1e-6);
  let side = vec2<f32>(-direction.y, direction.x);
  let corner = corners[vertexIndex];
  var clip = mix(clipA, clipB, corner.x);
  let offset = (side * corner.y + direction * (corner.x * 2.0 - 1.0)) * halfWidth / (viewport * 0.5);
  clip.x += offset.x * clip.w;
  clip.y += offset.y * clip.w;
  if (style.viewportAndBias.w > 0.5) {
    clip.z += style.viewportAndBias.z * clip.w;
  } else {
    clip.z = 0.5 * (clip.z - style.viewportAndBias.z * clip.w + clip.w);
  }
  output.clipPosition = clip;
  return output;
}

@fragment
fn fragmentMain(input: WireVertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(style.colors[input.edgeKind].rgb, 1.0);
}`;

const wireframeStates = new WeakMap();

function stateFor(renderer) {
  let state = wireframeStates.get(renderer);
  if (state) return state;
  const device = renderer.device;
  const stage = shaderStageFlags();
  const layout = device.createBindGroupLayout({
    label: 'glaze-webgpu-wireframe-layout',
    entries: [
      { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
    ],
  });
  const module = device.createShaderModule({ label: 'glaze-webgpu-wireframe', code: WIREFRAME_WGSL });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const styleBuffer = device.createBuffer({
    label: 'glaze-webgpu-wireframe-style',
    size: 32 * 4,
    usage: bufferUsageFlags().UNIFORM | bufferUsageFlags().COPY_DST,
  });
  state = { layout, module, pipelineLayout, styleBuffer, pipelines: new Map(), pendingBuffers: [] };
  wireframeStates.set(renderer, state);
  return state;
}

function pipelineFor(renderer, state, colorFormat, reversed) {
  const key = `${colorFormat}:${reversed ? 1 : 0}`;
  if (state.pipelines.has(key)) return state.pipelines.get(key);
  const pipeline = renderer.device.createRenderPipeline({
    label: 'glaze-webgpu-wireframe-pipeline',
    layout: state.pipelineLayout,
    vertex: {
      module: state.module,
      entryPoint: 'vertexMain',
      buffers: [{
        arrayStride: SEGMENT_STRIDE_BYTES,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32' },
        ],
      }],
    },
    fragment: { module: state.module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: reversed ? 'greater-equal' : 'less-equal' },
  });
  state.pipelines.set(key, pipeline);
  return pipeline;
}

function partIsHidden(part) {
  return part.visible === false || part.visibility?.visible === false || part.opacityScale?.value === 0;
}

function faultCounts(counts) {
  const { regular, ...faults } = counts;
  return faults;
}

/** Records the wireframe edge pass into `target` on `encoder` and returns the same report as `drawWireframe`. */
export function drawWebGpuWireframe(renderer, encoder, target, style) {
  const device = renderer.device;
  const state = stateFor(renderer);
  for (const buffer of state.pendingBuffers) buffer?.destroy?.();
  state.pendingBuffers = [];

  const reversed = Boolean(renderer.reversedDepth);
  const viewProjection = reversed ? renderer.rasterViewProjection : renderer.viewProjection;
  const colorFormat = target.float ? 'rgba16float' : 'rgba8unorm';
  const pipeline = pipelineFor(renderer, state, colorFormat, reversed);

  const styleFloats = new Float32Array(32);
  styleFloats[0] = target.width;
  styleFloats[1] = target.height;
  styleFloats[2] = DEPTH_BIAS;
  styleFloats[3] = reversed ? 1 : 0;
  styleFloats[4] = style.halfWidths[0];
  styleFloats[5] = style.halfWidths[1];
  styleFloats[6] = style.halfWidths[2];
  styleFloats[7] = style.halfWidths[3];
  styleFloats[8] = style.halfWidths[4];
  for (let kind = 0; kind < 5; kind++) {
    styleFloats[12 + kind * 4] = style.colors[kind * 3];
    styleFloats[12 + kind * 4 + 1] = style.colors[kind * 3 + 1];
    styleFloats[12 + kind * 4 + 2] = style.colors[kind * 3 + 2];
    styleFloats[12 + kind * 4 + 3] = 1;
  }
  device.queue.writeBuffer(state.styleBuffer, 0, styleFloats);

  const drawnParts = renderer.batches
    .filter(batch => !batch.shadowOnly && !(batch.inLiquidPass ?? batch.glass) && batch.blendMode === 'opaque')
    .flatMap(batch => batch.parts)
    .filter(part => !partIsHidden(part));

  const totals = Object.fromEntries(WIREFRAME_KINDS.map(name => [name, 0]));
  const faulty = [];
  const entriesByGeometry = new Map();
  const draws = [];
  let drawn = 0;
  let partsOmitted = 0;
  let partsSkipped = 0;
  let truncated = false;
  const usage = bufferUsageFlags();

  for (const part of drawnParts) {
    let entry = entriesByGeometry.get(part.geometry);
    if (!entry) {
      try {
        const wireframe = meshWireframe(polygonMeshOf(part.geometry), { maximumSegments: MAXIMUM_WIREFRAME_SEGMENTS });
        const buffer = wireframe.count > 0
          ? device.createBuffer({ label: 'glaze-webgpu-wireframe-segments', size: alignBytes4(wireframe.segments.byteLength), usage: usage.VERTEX | usage.COPY_DST })
          : null;
        if (buffer) {
          device.queue.writeBuffer(buffer, 0, wireframe.segments);
          state.pendingBuffers.push(buffer);
        }
        entry = { buffer, count: wireframe.count, counts: wireframe.counts, truncated: wireframe.truncated };
      } catch (error) {
        if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
        entry = { unreadable: true, count: 0 };
      }
      entriesByGeometry.set(part.geometry, entry);
    }
    if (entry.unreadable) {
      partsSkipped++;
      continue;
    }
    if (drawn + entry.count > MAXIMUM_WIREFRAME_FRAME_SEGMENTS) {
      partsOmitted++;
      continue;
    }
    drawn += entry.count;
    truncated ||= entry.truncated;
    for (const name of WIREFRAME_KINDS) totals[name] += entry.counts[name];
    const faults = faultCounts(entry.counts);
    if (Object.values(faults).some(count => count > 0)) faulty.push({ part: part.name, ...faults });
    if (entry.count > 0 && entry.buffer) draws.push({ part, entry });
  }

  if (draws.length > 0) {
    const transformBytes = draws.length * DYNAMIC_UNIFORM_STRIDE;
    const transformBuffer = device.createBuffer({
      label: 'glaze-webgpu-wireframe-transforms',
      size: transformBytes,
      usage: usage.UNIFORM | usage.COPY_DST,
    });
    const transformData = new Float32Array(transformBytes / 4);
    const modelViewProjection = mat4.create();
    const relativeModel = mat4.create();
    const eyeX = renderer.frameUniformFloats[48];
    const eyeY = renderer.frameUniformFloats[49];
    const eyeZ = renderer.frameUniformFloats[50];
    for (let index = 0; index < draws.length; index++) {
      const partMatrix = draws[index].part.matrix;
      if (reversed) {
        relativeModel.set(partMatrix);
        relativeModel[12] -= eyeX;
        relativeModel[13] -= eyeY;
        relativeModel[14] -= eyeZ;
        mat4.multiply(modelViewProjection, viewProjection, relativeModel);
      } else {
        mat4.multiply(modelViewProjection, viewProjection, partMatrix);
      }
      transformData.set(modelViewProjection, index * (DYNAMIC_UNIFORM_STRIDE / 4));
    }
    device.queue.writeBuffer(transformBuffer, 0, transformData);
    state.pendingBuffers.push(transformBuffer);

    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-wireframe-bind-group',
      layout: state.layout,
      entries: [
        { binding: 0, resource: { buffer: state.styleBuffer } },
        { binding: 1, resource: { buffer: transformBuffer, size: 64 } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-wireframe-pass',
      colorAttachments: [{ view: target.colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: target.depthView, depthLoadOp: 'load', depthStoreOp: 'discard' },
    });
    pass.setPipeline(pipeline);
    for (let index = 0; index < draws.length; index++) {
      pass.setBindGroup(0, bindGroup, [index * DYNAMIC_UNIFORM_STRIDE]);
      pass.setVertexBuffer(0, draws[index].entry.buffer);
      pass.draw(6, draws[index].entry.count);
    }
    pass.end();
  }

  const faultTotal = part => part.boundary + part.nonManifold + part.flipped + part.degenerate;
  faulty.sort((first, second) => faultTotal(second) - faultTotal(first));
  return {
    edges: totals,
    faultyParts: faulty.slice(0, MAXIMUM_WIREFRAME_REPORTED_PARTS),
    faultyPartsOmitted: Math.max(0, faulty.length - MAXIMUM_WIREFRAME_REPORTED_PARTS),
    partsOmitted,
    partsSkipped,
    truncated,
  };
}
