import { layerPlan } from './glaze-webgpu-layer-plan.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { createWebGpuOpaqueShader } from './glaze-webgpu-shaders.js';
import { gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

function volume(batch) {
  return batch.glass && batch.parts[0].material.thickness > 0;
}

// Alternate depth attachments, far to near. Search and replay read the same sample index.
// An empty depth is zero, so subsequent searches stay empty without a CPU readback.
function layerSource(renderer, batch) {
  const multisample = renderer.samples > 1;
  const source = createWebGpuOpaqueShader({
    viewTransform: renderer.viewTransform, hasBaseMap: batch.hasBaseMap, detail: batch.hasDetail,
    cascades: renderer.cascadeShader, height: batch.hasHeight ? renderer.heightShader : null,
    compositeMode: batch.compositeMode, clip: renderer.clip.enabled,
    water: batch.water ? renderer.waterModule.waterShaderParts({ surface: batch.water.surface, cascaded: Boolean(renderer.cascadeShader) }) : null,
  }) + (batch.glass ? renderer.glassModule.refractiveShader(renderer.glassModule.GLASS_WGSL, volume(batch)) : '');
  const entry = batch.glass ? 'glassFragmentMain' : 'fragmentMain';
  const input = 'input: VertexOutput, @builtin(front_facing) frontFacing: bool';
  const signature = '@fragment\nfn ' + entry + '(' + input + ') -> @location(0) vec4<f32>';
  if (!source.includes(signature)) throw new Error('Depth layers need the ' + entry + ' fragment entry point.');
  const shade = source.replace(signature, 'fn shadeLayer(input: VertexOutput, frontFacing: bool) -> vec4<f32>');
  const sample = multisample ? ', @builtin(sample_index) sampleIndex: u32' : '';
  return shade + `
@group(3) @binding(3) var layerDepth: ${multisample ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
fn previous(position: vec4<f32>, index: u32) -> f32 {
  return textureLoad(layerDepth, vec2<i32>(position.xy), i32(index));
}
@fragment
fn findLayer(input: VertexOutput${sample}) -> @builtin(frag_depth) f32 {
  ${renderer.clip.enabled ? 'discardClipped(input.worldPosition);' : ''}
  if (input.clipPosition.z >= previous(input.clipPosition, ${multisample ? 'sampleIndex' : '0u'})) { discard; }
  return input.clipPosition.z;
}
override remaining: bool = false;
override throughGlass: bool = false;
@fragment
fn replayLayer(${input}${sample}) -> @location(0) vec4<f32> {
  let color = shadeLayer(input, frontFacing);
  let depth = previous(input.clipPosition, ${multisample ? 'sampleIndex' : '0u'});
  let z = input.clipPosition.z;
  if (!throughGlass && (depth == 0.0 || select(z != depth, z >= depth, remaining))) { discard; }
  return color;
}`;
}

function layerBlend(batch) {
  if (batch.glass) return undefined;
  const add = batch.alphaMode === 'add';
  const factor = { srcFactor: add ? 'src-alpha' : 'one', dstFactor: add ? 'one' : 'one-minus-src-alpha', operation: 'add' };
  return { color: factor, alpha: factor };
}

function pipelineSet(renderer, batch) {
  const { device, layouts, samples } = renderer;
  const visibility = gpuShaderStageFlags().FRAGMENT;
  const entries = batch.glass ? [
    { binding: 0, visibility, buffer: { type: 'uniform' } },
    { binding: 1, visibility, texture: { sampleType: 'float' } },
    { binding: 2, visibility, sampler: { type: 'filtering' } },
  ] : [];
  if (volume(batch)) {
    entries.push({ binding: 4, visibility, texture: { sampleType: 'depth', multisampled: true } },
      { binding: 5, visibility, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' } });
  }
  entries.push({ binding: 3, visibility, texture: { sampleType: 'depth', multisampled: samples > 1 } });
  const group = device.createBindGroupLayout({ entries });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [
    layouts.frameBindGroupLayout, batch.water ? layouts.waterInstanceBindGroupLayout : layouts.instanceBindGroupLayout,
    layouts.materialBindGroupLayout, group,
  ] });
  const module = device.createShaderModule({ label: 'glaze-depth-layers', code: layerSource(renderer, batch) });
  const buffers = [0, 1].map(shaderLocation => ({ arrayStride: 12, attributes: [{ shaderLocation, offset: 0, format: 'float32x3' }] }));
  if (batch.hasBaseMap) buffers.push({ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] });
  function pipeline(search, remaining = false) {
    return device.createRenderPipeline({
      label: search ? 'glaze-find-layer' : 'glaze-replay-layer', layout,
      vertex: { module, entryPoint: 'vertexMain', buffers },
      fragment: search ? { module, entryPoint: 'findLayer', targets: [] } : {
        module, entryPoint: 'replayLayer', constants: { remaining, throughGlass: Boolean(batch.throughGlass) },
        targets: [{ format: renderer.colorFormat, blend: layerBlend(batch) }],
      },
      primitive: { topology: 'triangle-list', frontFace: batch.frontFace, cullMode: batch.cullMode },
      depthStencil: { format: search ? 'depth32float' : renderer.depthFormat, depthWriteEnabled: search, depthCompare: search ? 'greater' : 'less' },
      multisample: { count: samples },
    });
  }
  const exit = volume(batch) ? device.createRenderPipeline({
    label: 'glaze-exit', layout: renderer.pipelines.opaqueLayout,
    vertex: { module, entryPoint: 'vertexMain', buffers },
    fragment: { module, entryPoint: 'exitSurface', targets: [{ format: 'rgba32float' }] },
    primitive: { topology: 'triangle-list', frontFace: batch.frontFace, cullMode: 'front' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  }) : null;
  return { group, exit, find: pipeline(true), replay: pipeline(false), get tail() { return this.last ??= pipeline(false, true); } };
}

export class WebGpuDepthLayers {
  constructor(renderer) {
    this.renderer = renderer;
    this.pipelines = new Map();
    this.targets = [];
  }

  dispose() {
    for (const target of this.targets) target.destroy();
    this.targets = [];
    this.exits?.dispose();
    this.exits = null;
    this.bindings = new WeakMap();
  }

  resize() {
    const { canvas: { width, height }, device, samples } = this.renderer;
    if (this.targets[0]?.width === width && this.targets[0]?.height === height && this.sourceDepth === this.renderer.msaaDepthView && this.batches === this.renderer.batches) return;
    this.sourceDepth = this.renderer.msaaDepthView;
    this.batches = this.renderer.batches;
    this.dispose();
    const usage = gpuTextureUsageFlags();
    for (let i = 0; i < 2; i++) {
      this.targets.push(device.createTexture({
        label: 'glaze-layer-depth', size: [width, height], format: 'depth32float', sampleCount: samples,
        usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
      }));
    }
    this.views = this.targets.map(target => target.createView());
  }

  prepare(batch, glass, encoder) {
    const renderer = this.renderer;
    const key = batch.blendPipelineKey + ':' + (batch.throughGlass ? 'light' : volume(batch) ? 'volume' : batch.glass ? 'glass' : batch.alphaMode);
    if (!this.pipelines.has(key)) this.pipelines.set(key, pipelineSet(renderer, batch));
    const pipelines = this.pipelines.get(key);
    const resources = [];
    if (batch.glass) {
      const state = glass.stateFor(batch);
      renderer.device.queue.writeBuffer(state.buffer, 0, renderer.glassModule.packGlassUniforms(glass.uniformScratch, batch.parts[0].material));
      resources.push({ buffer: state.buffer }, glass.sampleView, glass.sampler);
    }
    const extra = [];
    if (pipelines.exit) {
      this.exits ??= new renderer.glassModule.WebGpuGlassExits(renderer);
      extra.push({ binding: 4, resource: renderer.msaaDepthView },
        { binding: 5, resource: this.exits.draw(encoder, renderer, batch, pipelines.exit) });
    }
    if (!this.bindings.has(batch)) {
      this.bindings.set(batch, this.views.map(resource => renderer.device.createBindGroup({
        layout: pipelines.group,
        entries: [...resources.map((value, binding) => ({ binding, resource: value })), { binding: 3, resource }, ...extra],
      })));
    }
    return { batch, pipelines, groups: this.bindings.get(batch) };
  }

  record(encoder, destination, glass) {
    const renderer = this.renderer;
    const { batches, bound, reason } = layerPlan(renderer);
    if (reason) throw new RangeError(reason);
    this.resize();
    const order = batch => batch.glass ? 0 : batch.alphaMode === 'add' ? 2 : 1;
    const draws = batches.sort((a, b) => order(a) - order(b)).map(batch => this.prepare(batch, glass, encoder));
    const limit = Math.min(bound, renderer.frameFlush.mode === 'accurate' ? 256 : 4);
    this.drawCalls = 0;
    this.triangles = 0;
    const draw = (pass, stage, index, list = draws) => {
      for (const { batch, pipelines, groups, slot } of list) {
        if (Boolean(batch.throughGlass) !== (stage === 'light')) continue;
        const geometry = slot !== undefined && batch.frameRanges ? { ...batch, instanceOrder: [slot] } : batch;
        const count = slot === undefined ? batch.instanceCount : 1;
        pass.setPipeline(pipelines[stage === 'light' ? 'replay' : stage]);
        pass.setBindGroup(0, renderer.frameBindGroupFor(batch));
        pass.setBindGroup(1, batch.water?.identity ?? batch.identityInstanceBindGroup);
        pass.setBindGroup(2, batch.materialBindGroup);
        pass.setBindGroup(3, groups[index]);
        this.drawCalls += drawIndexedGeometry(pass, geometry, count, slot ?? 0, { withNormal: true, withUv: batch.hasBaseMap });
        this.triangles += batch.indexCount / 3 * count;
      }
    };
    const searchPass = (index, depthClearValue) => encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: this.views[index], depthLoadOp: 'clear', depthClearValue, depthStoreOp: 'store' },
    });
    const composite = last => encoder.beginRenderPass({
      colorAttachments: [{
        view: renderer.samples > 1 ? renderer.msaaColorView : destination,
        resolveTarget: last && renderer.samples > 1 ? destination : undefined,
        loadOp: 'load', storeOp: last && renderer.samples > 1 ? 'discard' : 'store',
      }],
      depthStencilAttachment: { view: renderer.msaaDepthView, depthReadOnly: true },
      timestampWrites: last && !renderer.hdr ? renderer.gpuTimer?.timestampWrites(false, true) : undefined,
    });
    searchPass(1, 1).end();
    for (let layer = 0; layer < limit; layer++) {
      const search = searchPass(layer % 2, 0);
      draw(search, 'find', 1 - layer % 2);
      search.end();
      glass?.generateMips?.(encoder);
      const pass = composite(false);
      draw(pass, 'replay', layer % 2);
      pass.end();
      // Resolve in a separate pass. A glass shader must never sample its own render target.
      if (glass && layer + 1 < bound) encoder.beginRenderPass({
        colorAttachments: [{ view: renderer.msaaColorView, resolveTarget: glass.sceneView, loadOp: 'load', storeOp: 'store' }],
      }).end();
    }
    if (bound > limit) glass?.generateMips?.(encoder);
    const last = composite(true);
    if (bound > limit) {
      renderer.depthReport.leftovers.push({ reason: 'unchecked', part: 'transparent layer limit', triangles: bound });
      // The unresolved foreground keeps the same back-to-front instance order as a
      // regular blend. Reuse the identity list so previous layer passes stay intact.
      const sorted = renderer.translucentOrder;
      const runs = sorted.sort(batches, renderer.view);
      const tail = [];
      let cursor = 0;
      for (let run = 0; run < runs; run++) {
        const entry = draws[sorted.runBatches[run]];
        for (let i = 0; i < sorted.runCounts[run]; i++) {
          tail.push({ ...entry, slot: sorted.instances[sorted.order[cursor++]] });
        }
      }
      draw(last, 'tail', (limit - 1) % 2, tail);
    }
    draw(last, 'light', 0);
    return last;
  }
}
