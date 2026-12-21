// Shadow catchers, holdouts, shadow-only parts and shadowLods on the WebGPU Glaze renderer (#4362, #4363). The WebGL2 rules live in
// src/renderer.js (compositeModeOf, castsShadow, selectShadowInstances); this file holds the batch state so the renderer stays small.

import { CLIP_BINDING } from './glaze-webgpu-clip-planes.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { InstanceSelection, extractFrustumPlanes, selectInstances } from './render-culling.js';
import { ASSEMBLY_INSTANCE_OFFSET, WEBGPU_INSTANCE_FLOATS, alignBytes4, gpuBufferUsageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { createWebGpuTintShadowPipeline } from './glaze-webgpu-pipelines.js';

/** Most shadow passes one frame records: the sun map, or one pass for each of up to four cascade slices. */
const SHADOW_PASS_SLOTS = 4;

/** The shader's composite mode: 0 draws normally, 1 is a holdout (nothing, not even alpha), 2 is a shadow catcher (black, alpha is the shadow). */
export function compositeModeOf(part) {
  if (part.holdout === true && part.shadowCatcher === true) throw new Error(`A part is a holdout or a shadow catcher, not both: ${part.name}`);
  return part.holdout === true ? 1 : part.shadowCatcher === true ? 2 : 0;
}

/** What `updateParts` may not change on a part: its composite mode and whether it draws in colour. */
export function shadowStateOf(part) {
  return `${compositeModeOf(part)}${part.shadowOnly === true ? 1 : 0}`;
}

/** The part fields that split batches: composite mode, shadow-only and the geometries of the shadow levels. */
export function shadowPartKey(part, idFor) {
  const levels = part.shadowLods?.map(level => `${idFor(level.geometry)}:${level.error}`).join('|') ?? '';
  return `${shadowStateOf(part)}${levels}`;
}

/** Whether a part draws a shadow when `castShadow` is unset: a shadow catcher and additive light do not, as on WebGL2. */
export function castsShadowByDefault(part) {
  return part.castShadow ?? !(part.shadowCatcher === true || part.material?.alphaMode === 'add');
}

function validateShadowLods(part, deformed, alphaMode) {
  const levels = part.shadowLods;
  if (!Array.isArray(levels) || levels.length < 2 || levels[0].geometry !== part.geometry) {
    throw new TypeError(`lods must list level 0 (the own geometry of the part) and at least one coarser level: ${part.name}`);
  }
  levels.forEach((level, index) => {
    if (!level.geometry?.positions || !level.geometry.indices) throw new TypeError(`Every lods entry needs a geometry: ${part.name}`);
    if (!Number.isFinite(level.error) || level.error < 0 || (index > 0 && level.error < levels[index - 1].error)) {
      throw new RangeError(`lods errors must be finite and not decrease from level to level: ${part.name}`);
    }
  });
  if (deformed || (alphaMode !== 'opaque' && alphaMode !== 'mask')) {
    throw new RangeError(`shadowLods need rigid or swaying, opaque parts without assembly motion: ${part.name}`);
  }
}

/**
 * The shadow levels of one batch whose parts have `shadowLods`. Only they choose shadow levels: a batch with just `lods` casts from
 * level 0, as on WebGL2. Each shadow pass of a frame writes its own range of the index buffer, because every write lands before the
 * frame's commands run, so one shared range would hold only the last pass.
 */
export class WebGpuShadowLevels {
  constructor(device, { part, deformed, alphaMode, instanceCount, instanceBuffer, clipBuffer, layout, getGeometryGpu, gpuBuffers }) {
    validateShadowLods(part, deformed, alphaMode);
    this.geometries = part.shadowLods.map(level => getGeometryGpu(level.geometry));
    this.levelErrors = part.shadowLods.map(level => level.error);
    this.selection = new InstanceSelection(instanceCount, this.geometries.length);
    this.starts = new Uint32Array(this.geometries.length);
    this.indexData = new Uint32Array(instanceCount);
    this.frustumPlanes = new Float32Array(24);
    this.device = device;
    this.indexBuffer = device.createBuffer({
      label: 'glaze-webgpu-shadow-lod-idx',
      size: alignBytes4(instanceCount * SHADOW_PASS_SLOTS * 4),
      usage: gpuBufferUsageFlags().STORAGE | gpuBufferUsageFlags().COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: instanceBuffer } },
        { binding: 1, resource: { buffer: this.indexBuffer } },
        // The instance layout carries the batch's clip planes, so a coarse shadow level is clipped like level 0.
        { binding: CLIP_BINDING, resource: { buffer: clipBuffer } },
      ],
    });
    this.bytes = instanceCount * SHADOW_PASS_SLOTS * 4;
    gpuBuffers.push(this.indexBuffer);
  }

  /**
   * Draws `batch` into the shadow pass `slot`. An instance outside the light's frustum writes nothing. With an orthographic light
   * and a known map size the level follows the world size of one texel, so a tree far smaller than a texel uses its coarsest level.
   * Without culling the whole batch draws as it is. Returns the draw calls.
   */
  draw(pass, batch, { lightMatrix, resolution, slot, culling, pixelError, withUv, assemblyAmount = 0 }) {
    const options = { withNormal: false, withUv };
    const instanceCount = batch.instanceCount;
    if (!culling || slot >= SHADOW_PASS_SLOTS) return this.drawEverything(pass, batch, options);
    const planes = extractFrustumPlanes(lightMatrix, this.frustumPlanes);
    const isOrthographic = lightMatrix[3] === 0 && lightMatrix[7] === 0 && lightMatrix[11] === 0 && lightMatrix[15] === 1;
    const selectsLevels = Boolean(resolution) && isOrthographic;
    // Texels per world unit along the map's x axis; an orthographic matrix has depth 1 everywhere.
    const texelsPerUnit = selectsLevels ? Math.hypot(lightMatrix[0], lightMatrix[4], lightMatrix[8]) * resolution / 2 : 0;
    const selection = selectInstances(this.selection, {
      instanceData: batch.instanceData, instanceCount, stride: WEBGPU_INSTANCE_FLOATS, bounds: batch.bounds,
      levelErrors: selectsLevels ? this.levelErrors : [0], planes, viewProjection: lightMatrix, pixelsPerUnit: texelsPerUnit, pixelError,
      assemblyAmount, assemblyOffsetSlot: ASSEMBLY_INSTANCE_OFFSET, assemblyDetailSlot: ASSEMBLY_INSTANCE_OFFSET + 4,
    });
    if (selection.visibleCount === 0) return 0;
    if (selection.isEverything) return this.drawEverything(pass, batch, options);
    let written = 0;
    const rangeStart = slot * instanceCount;
    for (let level = 0; level < this.geometries.length; level++) {
      const count = selection.counts[level];
      this.starts[level] = rangeStart + written;
      if (count > 0) {
        this.indexData.set(selection.indices[level].subarray(0, count), written);
        written += count;
      }
    }
    this.device.queue.writeBuffer(this.indexBuffer, rangeStart * 4, this.indexData.buffer, 0, written * 4);
    pass.setBindGroup(1, this.bindGroup);
    let drawCalls = 0;
    for (let level = 0; level < this.geometries.length; level++) {
      const count = selection.counts[level];
      if (count === 0) continue;
      drawIndexedGeometry(pass, this.geometries[level], count, this.starts[level], options);
      drawCalls += 1;
    }
    return drawCalls;
  }

  drawEverything(pass, batch, options) {
    pass.setBindGroup(1, batch.identityInstanceBindGroup);
    drawIndexedGeometry(pass, batch, batch.instanceCount, 0, options);
    return 1;
  }
}

/** Allocates or resizes the sun depth shadow map and its comparison sampler on `renderer`. */
export function createSunShadowResources(renderer, mapSize) {
  const usage = gpuTextureUsageFlags();
  renderer.shadowTexture?.destroy?.();
  renderer.shadowTexture = renderer.device.createTexture({
    label: 'glaze-webgpu-shadow-map',
    size: [mapSize, mapSize, 1],
    format: 'depth32float',
    usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
  });
  renderer.shadowTextureView = renderer.shadowTexture.createView();
  renderer.shadowSampler ??= renderer.device.createSampler({
    compare: 'less-equal',
    magFilter: 'linear',
    minFilter: 'linear',
  });
}

/** Allocates the translucent tint shadow texture and pipeline on `renderer` when tinted casters exist. */
export function ensureTintShadowTargets(renderer, mapSize) {
  const usage = gpuTextureUsageFlags();
  let changed = false;
  if (!renderer.tintShadowTexture || renderer.tintShadowMapSize !== mapSize) {
    renderer.tintShadowTexture?.destroy?.();
    renderer.tintShadowTexture = renderer.device.createTexture({
      label: 'glaze-webgpu-tint-shadow-map',
      size: [mapSize, mapSize, 1],
      format: 'rgba16float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    renderer.tintShadowTextureView = renderer.tintShadowTexture.createView();
    renderer.tintShadowMapSize = mapSize;
    changed = true;
  }
  if (!renderer.tintShadowPipeline) {
    renderer.tintShadowPipeline = createWebGpuTintShadowPipeline(renderer.device, renderer.layouts, { deformed: false, clip: renderer.clip.enabled });
  }
  return changed;
}
