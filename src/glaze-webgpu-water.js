// The JavaScript half of the water tag on WebGPU (#4364): which batches draw the water look, the water body of the frame,
// opaque scene resolution for blended (refractive) water and contact foam, and the uniform block both read.
// A renderer loads this module only when a part has the water tag, so every other scene skips it.
import { WATER_FOAM_COLOR_DEFAULT, WATER_FOAM_VEIN_DEFAULTS, findWaterBody, waterRipplesUniform } from './water-body.js';
import { waterCausticsUniform } from './water-caustics.js';
import { ensureFloat32Buffer, ensureUint32Indices, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { skyVisibilityOf } from './glaze-webgpu-sky-visibility.js';
import { CLIP_BINDING } from './glaze-webgpu-clip-planes.js';
import { isLiveGeometry } from './live-geometry.js';
import { WATER_BINDING, WATER_SCENE_BINDING, WATER_UNIFORM_VEC4S, WATER_VOLUME_COUNT, waterShaderParts } from './glaze-webgpu-water-wgsl.js';

export { WATER_SCENE_BINDING, WATER_VOLUME_COUNT, waterShaderParts };

/** A batch is not touched by water (0), lies under the water body (1) or is the water (2). */
export const WATER_VARIANT = Object.freeze({ none: 0, body: 1, surface: 2 });

export const WATER_UNIFORM_BYTES = WATER_UNIFORM_VEC4S * 16;

const NO_RIPPLE_SOURCE = Object.freeze([10000, 0, 10000]);
const NO_RIPPLE_TIME = -1000;
const RAMP_COLOR_SLOTS = 5;
const NO_RAMP = Object.freeze({ colors: [], drivers: { height: 1, facing: 0, sun: 0 }, heightRange: [-1, 1], steps: 'hard' });
const CONTACT_FOAM_DEFAULT_COLOR = Object.freeze([0.92, 0.95, 0.97]);

// The vec4 slots of the uniform block, in the order of WaterUniforms in the WGSL.
const SLOT = Object.freeze({
  body: 0,
  absorption: 1,
  volumes: 2,
  volumeLevels: 2 + WATER_VOLUME_COUNT,
  ripples: 2 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  foamStyle: 3 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  foamColor: 4 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rampHead: 5 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rampWeights: 6 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rampHeightRange: 7 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rampCrest: 8 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rampColors: 9 + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  glintEdge: 9 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  glintSparkle: 10 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  glintLook: 11 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  rippleSource: 12 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  caustics: 13 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  contact: 14 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  contactColor: 15 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
  viewProjection: 16 + RAMP_COLOR_SLOTS + WATER_VOLUME_COUNT + WATER_VOLUME_COUNT / 4,
});

const WATER_SCENE_COPY_WGSL = `${FULLSCREEN_TRIANGLE_WGSL}
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  return textureLoad(sourceTexture, vec2<i32>(input.clipPosition.xy), 0);
}`;

export function isWaterPart(part) {
  return part?.material?.tag === 'water';
}

/** True when any water part uses blended (refractive) water, which reads the resolved opaque scene texture. */
export function hasBlendedWater(parts) {
  return Array.isArray(parts) && parts.some(part => isWaterPart(part) && part.material?.alphaMode === 'blend');
}

/** What distinguishes the materials of two water batches: the fields the water uniform block reads per batch. */
export function waterMaterialKey(material) {
  return JSON.stringify([
    material.ripples,
    material.foamEdge,
    material.foamWidth,
    material.foamColor,
    material.foamVeins,
    material.contactFoam,
    material.waterRamp,
    material.waterGlint,
    material.alphaMode === 'blend',
  ]);
}

/** The instance group of a water batch: instance records, visible indices, clip planes and water uniforms. */
export function createWaterInstanceLayout(device) {
  const stage = gpuShaderStageFlags();
  return device.createBindGroupLayout({
    label: 'glaze-webgpu-water-instance-layout',
    entries: [
      { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: CLIP_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: WATER_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

/** Extended instance group for refractive (blended) water surfaces, adding the resolved opaque scene texture at binding 6. */
export function createWaterSceneInstanceLayout(device) {
  const stage = gpuShaderStageFlags();
  return device.createBindGroupLayout({
    label: 'glaze-webgpu-water-scene-instance-layout',
    entries: [
      { binding: 0, visibility: stage.VERTEX | stage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: CLIP_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: WATER_BINDING, visibility: stage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: WATER_SCENE_BINDING, visibility: stage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
}

export function createWaterUniformBuffer(device, label) {
  return device.createBuffer({ label, size: WATER_UNIFORM_BYTES, usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST });
}

/** The two instance bind groups (all instances in order, and the visible ones) of a batch that reads `uniformBuffer`. */
export function createWaterBindGroups(device, layout, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, uniformBuffer, sceneView = null }) {
  const group = indicesBuffer => device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: instanceBuffer } },
      { binding: 1, resource: { buffer: indicesBuffer } },
      { binding: CLIP_BINDING, resource: { buffer: clipBuffer } },
      { binding: WATER_BINDING, resource: { buffer: uniformBuffer } },
      ...(sceneView ? [{ binding: WATER_SCENE_BINDING, resource: sceneView }] : []),
    ],
  });
  return { identity: group(identityIndicesBuffer), visible: group(visibleIndicesBuffer) };
}

/** The water body of the scene's water parts, the same one the WebGL2 renderer binds, or null when no flat water sets a level. */
export function findSceneWaterBody(parts) {
  return findWaterBody(parts.filter(isWaterPart));
}

function setVec4(out, slot, x = 0, y = 0, z = 0, w = 0) {
  const at = slot * 4;
  out[at] = x;
  out[at + 1] = y;
  out[at + 2] = z;
  out[at + 3] = w;
}

function packBody(out, body, refracts) {
  const volumes = body ? body.volumes : [];
  setVec4(out, SLOT.body, body?.level ?? 0, body?.turbidity ?? 0, body ? 1 : 0, volumes.length);
  setVec4(out, SLOT.caustics, ...waterCausticsUniform(body?.caustics));
  setVec4(out, SLOT.absorption, ...(body?.absorption ?? [0, 0, 0]), refracts ? 1 : 0);
  volumes.forEach((volume, index) => {
    setVec4(out, SLOT.volumes + index, volume.minimumX, volume.minimumZ, volume.maximumX, volume.maximumZ);
    out[SLOT.volumeLevels * 4 + index] = volume.level;
  });
}

function packMaterial(out, material) {
  setVec4(out, SLOT.ripples, ...waterRipplesUniform(material?.ripples));
  const veins = material?.foamVeins ?? WATER_FOAM_VEIN_DEFAULTS;
  setVec4(out, SLOT.foamStyle, material?.foamEdge === 'hard' ? 1 : 0, material?.foamWidth ?? 1, material?.foamVeins ? veins.amount : 0, veins.scale);
  setVec4(out, SLOT.foamColor, ...(material?.foamColor ?? WATER_FOAM_COLOR_DEFAULT));
  const ramp = material?.waterRamp ?? NO_RAMP;
  setVec4(out, SLOT.rampHead, ramp.colors.length, ramp.steps === 'soft' ? 1 : 0);
  setVec4(out, SLOT.rampWeights, ramp.drivers.height, ramp.drivers.facing, ramp.drivers.sun);
  setVec4(out, SLOT.rampHeightRange, ...ramp.heightRange);
  setVec4(out, SLOT.rampCrest, ...(ramp.crestTint?.color ?? [0, 0, 0]), ramp.crestTint?.strength ?? 0);
  for (let slot = 0; slot < RAMP_COLOR_SLOTS; slot++) {
    setVec4(out, SLOT.rampColors + slot, ...(ramp.colors[slot] ?? [0, 0, 0]));
  }
  const { edge, sparkle } = material?.waterGlint ?? {};
  setVec4(out, SLOT.glintEdge, edge?.threshold ?? 0, edge?.intensity ?? 0);
  setVec4(out, SLOT.glintSparkle, sparkle?.density ?? 0, sparkle?.size ?? 1, sparkle?.threshold ?? 1, sparkle?.intensity ?? 0);
  setVec4(out, SLOT.glintLook, sparkle?.shape === 'star' ? 1 : 0, sparkle?.twinkle ?? 0);
  const contact = material?.contactFoam;
  const contactActive = Boolean(contact?.rim);
  setVec4(out, SLOT.contact, contactActive ? contact.width : 0, contactActive ? contact.hardness : 0, contactActive ? contact.noise : 0, contactActive ? 1 : 0);
  const contactColor = contact?.color ?? CONTACT_FOAM_DEFAULT_COLOR;
  setVec4(out, SLOT.contactColor, contactColor[0], contactColor[1], contactColor[2], contact?.drift ?? 0);
}

/**
 * Fills `out` (WATER_UNIFORM_VEC4S vec4s) with the frame's water body, the water material of a batch (null for a batch that only
 * lies under the water), the ripple the frame drops and the frame viewProjection for refraction and contact foam.
 */
export function packWaterUniforms(out, { body, material = null, frame = {}, refracts = false, viewProjection = null }) {
  out.fill(0);
  packBody(out, body, refracts);
  packMaterial(out, material);
  setVec4(out, SLOT.rippleSource, ...(frame.waterRipple ?? NO_RIPPLE_SOURCE), frame.rippleTime ?? NO_RIPPLE_TIME);
  if (viewProjection) out.set(viewProjection, SLOT.viewProjection * 4);
}

// A seek can change the diagonal of every wave quad as well as its height.
export function uploadLiveWater(renderer, batch) {
  const geometry = batch.parts[0].geometry;
  if (!batch.water?.surface || !isLiveGeometry(geometry)) return false;
  const { queue } = renderer.device;
  const count = geometry.positions.length / 3;
  queue.writeBuffer(batch.positionBuffer, 0, ensureFloat32Buffer(geometry.positions, count, 3));
  queue.writeBuffer(batch.normalBuffer, 0, ensureFloat32Buffer(geometry.normals, count, 3));
  queue.writeBuffer(batch.indexBuffer, 0, ensureUint32Indices(geometry));
  queue.writeBuffer(batch.skyVisibilityBuffer, 0, skyVisibilityOf(geometry, count));
  return true;
}

export { skyVisibilityOf, attachSkyVisibility } from './glaze-webgpu-sky-visibility.js';

/** The water variant of a part's batch: the water itself, or a part that may lie under the water body. */
export function waterVariantOf(part) {
  return isWaterPart(part) ? WATER_VARIANT.surface : WATER_VARIANT.body;
}

/** What keeps two batches apart for the water: their variant, and for water the fields its uniform block reads. */
export function waterBatchKey(part) {
  return isWaterPart(part) ? waterMaterialKey(part.material) : WATER_VARIANT.body;
}

/**
 * The water state of a lit batch: its variant, the uniform block it reads and its two instance bind groups.
 * Refractive (blended) water surfaces bind the resolved opaque scene texture at binding 6.
 */
export function createBatchWater(renderer, variant, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, refractive = false }) {
  const { device } = renderer;
  let uniformBuffer = null;
  if (variant === WATER_VARIANT.surface) {
    uniformBuffer = createWaterUniformBuffer(device, 'glaze-webgpu-water-uniforms');
    renderer.gpuBuffers.push(uniformBuffer);
  } else {
    if (!renderer.waterBodyUniformBuffer) {
      renderer.waterBodyUniformBuffer = createWaterUniformBuffer(device, 'glaze-webgpu-water-body-uniforms');
      renderer.gpuBuffers.push(renderer.waterBodyUniformBuffer);
    }
    uniformBuffer = renderer.waterBodyUniformBuffer;
  }
  const usesScene = variant === WATER_VARIANT.surface && Boolean(refractive);
  const layout = usesScene
    ? (renderer.layouts.waterSceneInstanceBindGroupLayout ??= createWaterSceneInstanceLayout(device))
    : renderer.layouts.waterInstanceBindGroupLayout;
  const sceneView = usesScene ? (renderer.waterScene?.sceneView ?? renderer.whiteTexture.createView()) : null;
  const groups = createWaterBindGroups(device, layout, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, uniformBuffer, sceneView });
  return {
    variant,
    surface: variant === WATER_VARIANT.surface,
    refractive: usesScene,
    uniformBuffer,
    identity: groups.identity,
    visible: groups.visible,
  };
}

/** Rebuilds instance bind groups on refractive water surface batches to point at the current opaque scene view. */
export function refreshWaterSceneBindGroups(renderer, sceneView) {
  const layout = renderer.layouts.waterSceneInstanceBindGroupLayout;
  if (!layout) return;
  for (const batch of renderer.batches ?? []) {
    if (!batch.water?.refractive) continue;
    const groups = createWaterBindGroups(renderer.device, layout, {
      instanceBuffer: batch.instanceBuffer,
      identityIndicesBuffer: batch.identityIndicesBuffer,
      visibleIndicesBuffer: batch.visibleIndicesBuffer,
      clipBuffer: batch.clipBuffer,
      uniformBuffer: batch.water.uniformBuffer,
      sceneView,
    });
    batch.water.identity = groups.identity;
    batch.water.visible = groups.visible;
  }
}

/** Owns the resolved opaque scene texture read by blended (refractive) water and contact foam. */
export class WebGpuWaterScene {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    this.sceneTexture = null;
    this.sceneView = null;
    this.width = 0;
    this.height = 0;
    this.copyLayout = null;
    this.copyPipeline = null;
    this.copyBindGroup = null;
    this.copyFormat = null;
  }

  ensureTarget(width, height) {
    if (this.sceneTexture && this.width === width && this.height === height && this.format === this.renderer.colorFormat) {
      return false;
    }
    this.sceneTexture?.destroy?.();
    const usage = gpuTextureUsageFlags();
    this.format = this.renderer.colorFormat;
    this.sceneTexture = this.device.createTexture({
      label: 'glaze-webgpu-water-scene',
      size: [width, height, 1],
      format: this.format,
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | (usage.COPY_DST ?? 0x02),
    });
    this.sceneView = this.sceneTexture.createView();
    this.width = width;
    this.height = height;
    this.copyBindGroup = null;
    refreshWaterSceneBindGroups(this.renderer, this.sceneView);
    return true;
  }

  ensureCopyResources(targetFormat) {
    if (!this.copyLayout) {
      this.copyLayout = this.device.createBindGroupLayout({
        label: 'glaze-webgpu-water-scene-copy-layout',
        entries: [{ binding: 0, visibility: gpuShaderStageFlags().FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
      });
    }
    if (!this.copyPipeline || this.copyFormat !== targetFormat) {
      const module = this.device.createShaderModule({ label: 'glaze-webgpu-water-scene-copy', code: WATER_SCENE_COPY_WGSL });
      this.copyPipeline = this.device.createRenderPipeline({
        label: 'glaze-webgpu-water-scene-copy-pipeline',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.copyLayout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: targetFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      this.copyFormat = targetFormat;
    }
    if (!this.copyBindGroup) {
      this.copyBindGroup = this.device.createBindGroup({
        layout: this.copyLayout,
        entries: [{ binding: 0, resource: this.sceneView }],
      });
    }
  }

  /** Points the opaque pass at this scene texture (when no glass pass owns the first resolve) and keeps MSAA colour/depth. */
  prepareOpaquePass(colorAttachment, width, height, hasGlass) {
    this.ensureTarget(width, height);
    if (!hasGlass) {
      if (this.renderer.samples > 1) {
        colorAttachment.resolveTarget = this.sceneView;
        colorAttachment.storeOp = 'store';
      } else {
        colorAttachment.view = this.sceneView;
        colorAttachment.storeOp = 'store';
      }
    }
    return this;
  }

  /** Ends the opaque (or glass) pass and starts the continuation pass into `resolveTarget` so blended water can sample `sceneView`. */
  follow(opaquePass, encoder, { resolveTarget, keepDepth, frameBindGroup }) {
    opaquePass.end();
    const renderer = this.renderer;
    const depthStoreOp = keepDepth ? 'store' : 'discard';
    if (renderer.samples === 1) {
      this.ensureCopyResources(renderer.colorFormat);
      const copyPass = encoder.beginRenderPass({
        label: 'glaze-webgpu-water-scene-copy',
        colorAttachments: [{ view: resolveTarget, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      });
      copyPass.setPipeline(this.copyPipeline);
      copyPass.setBindGroup(0, this.copyBindGroup);
      copyPass.draw(3);
      copyPass.end();
      const pass = encoder.beginRenderPass({
        label: 'glaze-webgpu-water-blend-pass',
        colorAttachments: [{ view: resolveTarget, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: renderer.msaaDepthView, depthLoadOp: 'load', depthStoreOp },
      });
      if (frameBindGroup) pass.setBindGroup(0, frameBindGroup);
      return pass;
    }
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-water-blend-pass',
      colorAttachments: [{ view: renderer.msaaColorView, resolveTarget, loadOp: 'load', storeOp: 'discard' }],
      depthStencilAttachment: { view: renderer.msaaDepthView, depthLoadOp: 'load', depthStoreOp },
    });
    if (frameBindGroup) pass.setBindGroup(0, frameBindGroup);
    return pass;
  }

  dispose() {
    this.sceneTexture?.destroy?.();
    this.sceneTexture = null;
    this.sceneView = null;
    this.copyBindGroup = null;
  }
}

/**
 * Writes the water body of the scene (found each frame, as WebGL2 does, so a moved water sheet moves its level),
 * contact foam uniforms and `viewProjection` into every water batch uniform block.
 */
export function writeWaterUniforms(renderer, frame, { mirror = false } = {}) {
  const body = mirror ? null : findSceneWaterBody(renderer.sceneParts);
  const refracts = Boolean(body?.refractive) && !renderer.transparent && !renderer.benchmark && Boolean(renderer.hasBlendedWater);
  renderer.waterScratch ??= new Float32Array(WATER_UNIFORM_BYTES / 4);
  const scratch = renderer.waterScratch;
  for (const batch of renderer.batches) {
    if (!batch.water?.surface) continue;
    packWaterUniforms(scratch, { body, material: batch.parts[0].material, frame, refracts, viewProjection: renderer.viewProjection });
    renderer.device.queue.writeBuffer(batch.water.uniformBuffer, 0, scratch.buffer, 0, scratch.byteLength);
  }
  if (renderer.waterBodyUniformBuffer) {
    packWaterUniforms(scratch, { body, material: null, frame, refracts, viewProjection: renderer.viewProjection });
    renderer.device.queue.writeBuffer(renderer.waterBodyUniformBuffer, 0, scratch.buffer, 0, scratch.byteLength);
  }
}
