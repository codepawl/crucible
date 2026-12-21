import { replayStrips, stripBuffers, stripSearch } from './glaze-webgpu-depth-strips.js';
import { blockCapacity, depthBlock, gatherDepth } from './glaze-webgpu-depth-block.js';
import { layerBudget } from './flush-budget.js';
import { poseLayer } from './glaze-webgpu-layer-pose.js';
import { litVertexLayouts } from './glaze-webgpu-pipelines.js';
import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { WEBGPU_WETNESS_SHADER } from './glaze-webgpu-wetness-wgsl.js';
import { layerPlan } from './glaze-webgpu-layer-plan.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { glassBatchOpacity } from './glaze-webgpu-glass.js';
import { createWebGpuOpaqueShader } from './glaze-webgpu-shaders.js';
import { frameKindFor } from './glaze-webgpu-post-targets.js';
import { puddleShaderParts } from './glaze-webgpu-puddles.js';
import { gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

function volume(batch) {
  return batch.glass && batch.parts[0].material.thickness > 0;
}

function glassCovering(batch) {
  return Boolean(batch.glass && glassBatchOpacity(batch.parts[0].material) < 1);
}

// Alternate depth attachments, far to near. Search and replay read the same sample index.
// An empty depth is zero, so subsequent searches stay empty without a CPU readback.
function layerInputs(batch) {
  return {
    hasBaseMap: batch.hasBaseMap, lightMap: batch.hasLightMap, tangents: batch.hasTangents,
    vertexColors: batch.hasVertexColors, groundVisibility: batch.groundVisibility, groundDetail: batch.groundDetail,
    wear: Boolean(batch.wear), canopy: batch.canopy ?? 0,
    surfaceCover: Boolean(batch.surfaceCover), layers: batch.layers ?? null,
    irradianceGrid: Boolean(batch.hasIrradianceGrid),
  };
}

function layerSource(renderer, batch, block, rows, compact, frameKind) {
  const multisample = renderer.samples > 1;
  const reversed = Boolean(renderer.reversedDepth);
  const wetnessShader = frameKind.puddles
    ? puddleShaderParts({ hasMask: frameKind.puddleMask, hasWaterReflection: frameKind.waterReflect })
    : (renderer.lighting.wetness > 0 ? WEBGPU_WETNESS_SHADER : null);
  const waterMirror = frameKind.waterReflect
    ? renderer.waterReflectionModule.waterMirrorShaderParts({ waterReflect: true, mirrorClip: false, lightShading: renderer.shading === 'light' })
    : null;
  const source = createWebGpuOpaqueShader({
    ...layerInputs(batch), viewTransform: renderer.viewTransform, lightShading: renderer.shading === 'light', detail: batch.glass ? false : batch.hasDetail,
    wetness: wetnessShader,
    waterMirror,
    cascades: renderer.cascadeShader, height: batch.glass ? null : (batch.hasHeight ? renderer.heightShader : null),
    compositeMode: batch.compositeMode, clip: renderer.clip.enabled, reversedDepth: reversed, retro: batch.retro, hair: batch.hair,
    water: batch.water ? renderer.waterModule.waterShaderParts({ surface: batch.water.surface, cascaded: Boolean(renderer.cascadeShader) }) : null,
  }) + (batch.glass ? renderer.glassModule.refractiveShader(renderer.glassModule.GLASS_WGSL, volume(batch), batch.hasBaseMap, renderer.clip.enabled, compact, batch.hasLightMap, reversed) : '');
  const entry = batch.glass ? 'glassFragmentMain' : 'fragmentMain';
  const input = 'input: VertexOutput, @builtin(front_facing) frontFacing: bool';
  const signature = '@fragment\nfn ' + entry + '(' + input + ') -> @location(0) vec4<f32>';
  if (!source.includes(signature)) throw new Error('Depth layers need the ' + entry + ' fragment entry point.');
  const shade = source.replace(signature, 'fn shadeLayer(input: VertexOutput, frontFacing: bool) -> vec4<f32>');
  const sample = multisample ? ', @builtin(sample_index) sampleIndex: u32' : '';
  const search = rows ? stripSearch(renderer, rows) : `
${block ? gatherDepth(block.capacity, reversed) : ''}
@group(3) @binding(3) var layerDepth: ${multisample ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
fn previous(position: vec4<f32>, index: u32) -> f32 {
  return textureLoad(layerDepth, vec2<i32>(position.xy), i32(index));
}
@fragment
fn findLayer(input: VertexOutput${sample}) -> @builtin(frag_depth) f32 {
  ${renderer.clip.enabled ? 'discardClipped(input.worldPosition);' : ''}
  if (input.clipPosition.z ${reversed ? '<=' : '>='} previous(input.clipPosition, ${multisample ? 'sampleIndex' : '0u'})) { discard; }
  ${block ? `let pixel = u32(input.clipPosition.y) * textureDimensions(layerDepth).x + u32(input.clipPosition.x);
  gather(input.clipPosition.z, pixel * ${renderer.samples}u + ${multisample ? 'sampleIndex' : '0u'});` : ''}
  return input.clipPosition.z;
}`;
  // A direct glass draw still uses MSAA coverage, but shades once per pixel.
  const plain = batch.glass ? `
@fragment
fn directGlass(${input}) -> @location(0) vec4<f32> {
  return shadeLayer(input, frontFacing);
}
` : '';
  // Test opaque coverage per sample while resolving the nearest entrance
  // with a writable depth attachment. The original depth stays sampleable.
  const nearest = volume(batch) && compact ? `
struct NearestGlass { @location(0) color: vec4<f32>, @builtin(sample_mask) mask: u32 }
@fragment
fn nearestGlass(${input}) -> NearestGlass {
  let color = shadeLayer(input, frontFacing);
  var mask = 0u;
  for (var i = 0; i < ${renderer.samples}; i++) {
    if (input.clipPosition.z ${reversed ? '>' : '<'} textureLoad(solidDepth, vec2<i32>(input.clipPosition.xy), i)) {
      mask |= 1u << u32(i);
    }
  }
  return NearestGlass(color, mask);
}
` : '';
  return shade + plain + nearest + search + `
override remaining: bool = false;
override throughGlass: bool = false;
@fragment
fn replayLayer(${input}${sample}) -> @location(0) vec4<f32> {
  let color = shadeLayer(input, frontFacing);
  if (throughGlass) { return color; }
  let depth = previous(input.clipPosition, ${multisample ? 'sampleIndex' : '0u'});
  let z = input.clipPosition.z;
  if (!throughGlass && (depth == ${reversed ? '1.0' : '0.0'} || select(z != depth, z ${reversed ? '<=' : '>='} depth, remaining))) { discard; }
  return color;
}`;
}

function layerBlend(batch) {
  if (batch.glass) {
    if (!glassCovering(batch)) return undefined;
    const factor = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    return { color: factor, alpha: factor };
  }
  const add = batch.alphaMode === 'add';
  const factor = { srcFactor: add ? 'src-alpha' : 'one', dstFactor: add ? 'one' : 'one-minus-src-alpha', operation: 'add' };
  return { color: factor, alpha: factor };
}

function pipelineSet(renderer, batch, block, rows, compact, queued, frameKind) {
  const { device, layouts, samples } = renderer;
  const visibility = gpuShaderStageFlags().FRAGMENT;
  const entries = batch.glass ? [
    { binding: 0, visibility, buffer: { type: 'uniform' } },
    { binding: 1, visibility, texture: { sampleType: 'float' } },
    { binding: 2, visibility, sampler: { type: 'filtering' } },
  ] : [];
  if (volume(batch)) {
    entries.push({ binding: 7, visibility, buffer: { type: 'read-only-storage' } });
    entries.push({ binding: 4, visibility, texture: { sampleType: 'depth', multisampled: true } });
    if (!compact) entries.push({ binding: 5, visibility, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' } });
  }
  if (block) entries.push({ binding: 6, visibility, buffer: { type: 'storage' } });
  if (rows) {
    entries.push({ binding: 3, visibility, buffer: { type: 'read-only-storage' } });
    entries.push({ binding: 8, visibility, buffer: { type: 'storage' } });
  } else entries.push({ binding: 3, visibility, texture: { sampleType: 'depth', multisampled: samples > 1 } });
  if (queued) entries.push({ binding: 9, visibility, buffer: { type: 'read-only-storage' } });
  const group = device.createBindGroupLayout({ entries });
  const frameLayout = frameKind.kind === 'pmask'
    ? layouts.puddleMaskFrameLayout
    : frameKind.kind === 'wmir'
      ? layouts.waterMirrorFrameLayout
      : layouts.frameBindGroupLayout;
  const layout = device.createPipelineLayout({ bindGroupLayouts: [
    frameLayout, batch.water ? layouts.waterInstanceBindGroupLayout : layouts.instanceBindGroupLayout,
    batch.glass ? layouts.glassMaterialBindGroupLayout : (batch.litMaterialLayout ?? layouts.materialBindGroupLayout), group,
  ] });
  const code = layerSource(renderer, batch, block, rows, compact, frameKind);
  const module = device.createShaderModule({ label: 'glaze-depth-layers', code: queued ? renderer.glassModule.queuedGlass(code) : code });
  const buffers = litVertexLayouts({ ...layerInputs(batch), waterVariant: batch.water?.variant ?? 0 });
  const reversed = Boolean(renderer.reversedDepth);
  const nearer = reversed ? 'greater' : 'less';
  const farther = reversed ? 'less' : 'greater';
  function pipeline(search, remaining = false, direct = false, firstLayer = false, nearest = false) {
    return device.createRenderPipeline({
      label: search ? 'glaze-find-layer' : 'glaze-replay-layer', layout,
      vertex: { module, entryPoint: 'vertexMain', buffers },
      fragment: search ? { module, entryPoint: 'findLayer', constants: rows ? { firstLayer } : {}, targets: [] } : {
        module, entryPoint: nearest ? 'nearestGlass' : direct && batch.glass ? 'directGlass' : 'replayLayer',
        constants: direct && batch.glass ? { directBall: true } : { remaining, throughGlass: direct || Boolean(batch.throughGlass) },
        targets: [{ format: renderer.colorFormat, blend: nearest ? undefined : layerBlend(batch) }],
      },
      primitive: { topology: 'triangle-list', frontFace: batch.frontFace, cullMode: batch.cullMode },
      depthStencil: rows && search ? { format: renderer.depthFormat, depthWriteEnabled: false, depthCompare: 'always' } :
        { format: search ? 'depth32float' : renderer.depthFormat, depthWriteEnabled: search || nearest, depthCompare: search ? farther : nearer },
      multisample: { count: samples },
    });
  }
  const exit = volume(batch) && !compact ? device.createRenderPipeline({
    label: 'glaze-exit', layout: renderer.pipelines.opaqueLayout,
    vertex: { module, entryPoint: 'vertexMain', buffers },
    fragment: { module, entryPoint: 'exitSurface', targets: [{ format: 'rgba32float' }] },
    primitive: { topology: 'triangle-list', frontFace: batch.frontFace, cullMode: 'front' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: nearer },
  }) : null;
  return {
    group, exit, find: pipeline(true), replay: pipeline(false),
    first: rows ? pipeline(true, false, false, true) : null,
    get nearest() { return this.front ??= pipeline(false, false, true, false, true); },
    get direct() { return this.plain ??= pipeline(false, false, true); },
    get tail() { return this.last ??= pipeline(false, true); },
  };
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
    this.waveCamera?.destroy();
    this.waveBuffer?.destroy();
    this.waveBuffer = null;
    this.waveCamera = null;
    this.volumeDepth = null;
    this.rays?.destroy();
    this.rays = null;
    this.rayData = null;
    this.block?.buffer.destroy();
    this.block = null;
    this.exits?.dispose();
    this.exits = null;
    this.poses = new WeakMap();
    this.bindings = new WeakMap();
  }

  resize(useBlock, reservedBytes, direct, rows) {
    const { canvas, device, samples } = this.renderer;
    const { width, height } = direct ? { width: 1, height: 1 } : canvas;
    if (this.rows === rows && this.width === width && this.height === height && this.sourceDepth === this.renderer.msaaDepthView && this.batches === this.renderer.batches && this.useBlock === useBlock) return;
    this.sourceDepth = this.renderer.msaaDepthView;
    this.batches = this.renderer.batches;
    this.dispose();
    this.useBlock = useBlock;
    this.width = width;
    this.height = height;
    if (this.rows || rows) this.pipelines.clear();
    this.rows = rows;
    if (rows) {
      this.targets = stripBuffers(device, width * rows * samples * 4);
      this.views = this.targets.map(buffer => ({ buffer }));
      return;
    }
    if (useBlock) this.block = depthBlock(this.renderer, reservedBytes, useBlock);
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
    batch = poseLayer(this, encoder, batch);
    const frameKind = frameKindFor(renderer, batch, false);
    const frameTag = `${frameKind.kind}:${frameKind.puddles ? 1 : 0}:${frameKind.waterReflect ? 1 : 0}:`;
    const key = frameTag + (batch.groundDetail ? 'ground:' : '') + (renderer.lighting.wetness > 0 ? 'wet' : '') + (this.queued ? 'wave' : '') + (this.compact ? 'ray' : 'screen') + (this.rows ? this.width + 'x' + this.rows : '') + ':' + (this.block?.capacity ?? 0) + ':' + (glassCovering(batch) ? 'cover:' : '') + batch.blendPipelineKey + ':' + (batch.throughGlass ? 'light' : volume(batch) ? 'volume' : batch.glass ? 'glass' : batch.alphaMode);
    if (!this.pipelines.has(key)) this.pipelines.set(key, pipelineSet(renderer, batch, this.block, this.rows, this.compact, this.queued, frameKind));
    const pipelines = this.pipelines.get(key);
    const resources = [];
    if (batch.glass) {
      const state = glass.stateFor(batch);
      const uniforms = renderer.glassModule.packGlassUniforms(glass.uniformScratch, batch.parts[0].material);
      uniforms[8] = this.compact ? (renderer.rayShells?.get(batch.parts[0]) ?? 0) : 0;
      renderer.device.queue.writeBuffer(state.buffer, 0, uniforms);
      resources.push({ buffer: state.buffer }, glass.sampleView, glass.sampler);
    }
    const extra = [];
    if (this.queued) extra.push({ binding: 9, resource: { buffer: this.waveBuffer } });
    if (this.block) extra.push({ binding: 6, resource: { buffer: this.block.buffer } });
    if (volume(batch)) {
      extra.push({ binding: 7, resource: { buffer: this.rays } });
      extra.push({ binding: 4, resource: renderer.msaaDepthView });
      if (pipelines.exit) {
        this.exits ??= new renderer.glassModule.WebGpuGlassExits(renderer);
        extra.push({ binding: 5, resource: this.exits.draw(encoder, renderer, batch, pipelines.exit) });
      }
    }
    if (!this.bindings.has(batch)) {
      this.bindings.set(batch, this.views.map((resource, index) => renderer.device.createBindGroup({
        layout: pipelines.group,
        entries: [...resources.map((value, binding) => ({ binding, resource: value })), { binding: 3, resource }, ...extra,
          ...(this.rows ? [{ binding: 8, resource: this.views[1 - index] }] : [])],
      })));
    }
    return { batch, pipelines, groups: this.bindings.get(batch) };
  }

  record(encoder, destination, glass) {
    const renderer = this.renderer;
    const { batches, bound, bytes, reason, ordered, rows, compact, volumes } = layerPlan(renderer);
    if (reason) throw new RangeError(reason);
    const pixels = renderer.canvas.width * renderer.canvas.height * renderer.samples;
    const triangles = batches.reduce((sum, batch) => sum + batch.indexCount / 3 * batch.instanceCount, 0);
    const limit = ordered || rows ? bound : layerBudget(renderer.frameFlush.mode === 'accurate' || renderer.frameFlush.exactLayers, bound, pixels, triangles, batches.length);
    if (this.compact !== compact) {
      this.batches = null;
      this.compact = compact;
    }
    this.resize(ordered || rows ? 0 : blockCapacity(renderer, bytes, limit), bytes, ordered, rows);
    if (volumes && !this.volumeDepth) {
      const target = renderer.device.createTexture({
        label: 'glaze-volume-depth', size: [renderer.canvas.width, renderer.canvas.height],
        format: renderer.depthFormat, sampleCount: renderer.samples, usage: gpuTextureUsageFlags().RENDER_ATTACHMENT,
      });
      this.targets.push(target);
      this.volumeDepth = target.createView();
    }
    if (batches.some(volume)) {
      const usage = gpuBufferUsageFlags();
      const data = renderer.rayTree ?? new Float32Array(4);
      if (!this.rays || data.byteLength > this.rays.size) {
        this.rays?.destroy();
        this.rays = renderer.device.createBuffer({ size: data.byteLength, usage: usage.STORAGE | usage.COPY_DST });
        this.bindings = new WeakMap();
      }
      if (this.rayData !== data) renderer.device.queue.writeBuffer(this.rays, 0, data);
      else if (data[8] !== this.raySamples) {
        const first = data[6] * 4;
        renderer.device.queue.writeBuffer(this.rays, first * 4, data.subarray(first, data[2] * 4));
      }
      this.raySamples = data[8];
      this.rayData = data;
    }
    renderer.depthReport.layers = { bound, limit, block: this.block?.capacity ?? 1 };
    if (compact) renderer.depthReport.layers.rayExits = true;
    const work = volumes && renderer.glassModule.runGlassWork(this, encoder, bytes);
    if (Boolean(work) !== this.queued) this.bindings = new WeakMap();
    this.queued = Boolean(work);
    const order = batch => batch.glass ? 0 : batch.alphaMode === 'add' ? 2 : 1;
    const draws = batches.sort((a, b) => order(a) - order(b)).map(batch => this.prepare(batch, glass, encoder));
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
        pass.setBindGroup(2, batch.glassBindGroup ?? batch.litMaterialBindGroup ?? batch.materialBindGroup);
        pass.setBindGroup(3, groups[index]);
        this.drawCalls += drawIndexedGeometry(pass, geometry, count, slot ?? 0, litVertexStreams(batch));
        this.triangles += batch.indexCount / 3 * count;
      }
    };
    const searchPass = (index, depthClearValue) => encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: this.views[index], depthLoadOp: 'clear', depthClearValue, depthStoreOp: 'store' },
    });
    const reversed = Boolean(renderer.reversedDepth);
    const farDepth = reversed ? 0 : 1;
    const nearDepth = reversed ? 1 : 0;
    const composite = last => encoder.beginRenderPass({
      colorAttachments: [{
        view: renderer.samples > 1 ? renderer.msaaColorView : destination,
        resolveTarget: last && renderer.samples > 1 ? destination : undefined,
        loadOp: 'load', storeOp: last && renderer.samples > 1 ? 'discard' : 'store',
      }],
      depthStencilAttachment: volumes ?
        { view: this.volumeDepth, depthClearValue: farDepth, depthLoadOp: 'clear', depthStoreOp: 'discard' } :
        { view: renderer.msaaDepthView, depthReadOnly: true },
      timestampWrites: last && !renderer.hdr ? renderer.gpuTimer?.timestampWrites(false, true) : undefined,
    });
    if (rows) {
      renderer.depthReport.layers.rows = rows;
      return replayStrips(this, encoder, rows, limit, draw, composite, glass);
    }
    if (ordered) {
      renderer.depthReport.layers = { bound, limit, block: 0, ordered: ordered.length };
      if (compact) renderer.depthReport.layers.rayExits = true;
      glass?.generateMips?.(encoder);
      const pass = composite(true);
      if (volumes) {
        renderer.depthReport.layers.volumeSteps = renderer.rayTree[renderer.rayTree[11] * 4 + 3];
        const { eye, ...volumeInfo } = renderer.rayTree.volumeInfo;
        renderer.depthReport.layers.volumeInfo = volumeInfo;
        renderer.depthReport.layers.volumePasses = work?.passes ?? 0;
        draw(pass, 'nearest', 0);
        return pass;
      }
      const byBatch = new Map(draws.map(entry => [entry.batch, entry]));
      const list = ordered.map(({ batch, slot }) => ({ ...byBatch.get(batch), slot }));
      draw(pass, 'direct', 0, list);
      draw(pass, 'light', 0);
      return pass;
    }
    searchPass(1, farDepth).end();
    for (let layer = 0; layer < limit; layer++) {
      const slot = this.block ? layer % this.block.capacity : 0;
      if (this.block && !slot) encoder.clearBuffer(this.block.buffer);
      const search = searchPass(layer % 2, nearDepth);
      if (slot) this.block.extract(search, slot);
      else draw(search, 'find', 1 - layer % 2);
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
