// The JavaScript half of the water tag on WebGPU (#4364): which batches draw the water look, the water body of the frame and the
// uniform block both read. The WGSL is src/glaze-webgpu-water-wgsl.js and the GLSL it follows is src/world-material-shader.js.
// A renderer loads this module only when a part has the water tag, so every other scene skips it.
import { WATER_FOAM_COLOR_DEFAULT, WATER_FOAM_VEIN_DEFAULTS, findWaterBody, waterRipplesUniform } from './water-body.js';
import { ensureFloat32Buffer, ensureUint32Indices, gpuBufferUsageFlags, gpuShaderStageFlags } from './glaze-webgpu-resources.js';
import { CLIP_BINDING } from './glaze-webgpu-clip-planes.js';
import { isLiveGeometry } from './live-geometry.js';
import { WATER_BINDING, WATER_UNIFORM_VEC4S, WATER_VOLUME_COUNT, waterShaderParts } from './glaze-webgpu-water-wgsl.js';

export { WATER_VOLUME_COUNT, waterShaderParts };

/** A batch is not touched by water (0), lies under the water body (1) or is the water (2). */
export const WATER_VARIANT = Object.freeze({ none: 0, body: 1, surface: 2 });

export const WATER_UNIFORM_BYTES = WATER_UNIFORM_VEC4S * 16;

const NO_RIPPLE_SOURCE = Object.freeze([10000, 0, 10000]);
const NO_RIPPLE_TIME = -1000;
const RAMP_COLOR_SLOTS = 5;
const NO_RAMP = Object.freeze({ colors: [], drivers: { height: 1, facing: 0, sun: 0 }, heightRange: [-1, 1], steps: 'hard' });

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
});

export function isWaterPart(part) {
  return part?.material?.tag === 'water';
}

/** What distinguishes the materials of two water batches: the fields the water uniform block reads per batch. */
export function waterMaterialKey(material) {
  return JSON.stringify([material.ripples, material.foamEdge, material.foamWidth, material.foamColor, material.foamVeins, material.waterRamp, material.waterGlint]);
}

/** The instance group of a water batch: the instance records and indices of every lit batch, plus the water uniforms. */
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

export function createWaterUniformBuffer(device, label) {
  return device.createBuffer({ label, size: WATER_UNIFORM_BYTES, usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST });
}

/** The two instance bind groups (all instances in order, and the visible ones) of a batch that reads `uniformBuffer`. */
export function createWaterBindGroups(device, layout, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, uniformBuffer }) {
  const group = indicesBuffer => device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: instanceBuffer } },
      { binding: 1, resource: { buffer: indicesBuffer } },
      { binding: CLIP_BINDING, resource: { buffer: clipBuffer } },
      { binding: WATER_BINDING, resource: { buffer: uniformBuffer } },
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

function packBody(out, body) {
  const volumes = body ? body.volumes : [];
  setVec4(out, SLOT.body, body?.level ?? 0, body?.turbidity ?? 0, body ? 1 : 0, volumes.length);
  setVec4(out, SLOT.absorption, ...(body?.absorption ?? [0, 0, 0]));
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
}

/**
 * Fills `out` (WATER_UNIFORM_VEC4S vec4s) with the frame's water body, the water material of a batch (null for a batch that only
 * lies under the water) and the ripple the frame drops. A frame with no water body sends zeros, so nothing is tinted.
 */
export function packWaterUniforms(out, { body, material = null, frame = {} }) {
  out.fill(0);
  packBody(out, body);
  packMaterial(out, material);
  setVec4(out, SLOT.rippleSource, ...(frame.waterRipple ?? NO_RIPPLE_SOURCE), frame.rippleTime ?? NO_RIPPLE_TIME);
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

/** The foam of a water surface reads one value per vertex: `geometry.skyVisibility`, or 1 (open sky, no foam) when the geometry has none. */
export function skyVisibilityOf(geometry, vertexCount) {
  const supplied = geometry.skyVisibility;
  if (supplied && supplied.length >= vertexCount) {
    return supplied instanceof Float32Array ? supplied : Float32Array.from(supplied);
  }
  return new Float32Array(vertexCount).fill(1);
}

// The renderer side: src/glaze-backend-webgpu.js calls these with itself, so the water code stays out of that file.

/** The water variant of a part's batch: the water itself, or a part that may lie under the water body. */
export function waterVariantOf(part) {
  return isWaterPart(part) ? WATER_VARIANT.surface : WATER_VARIANT.body;
}

/** What keeps two batches apart for the water: their variant, and for water the fields its uniform block reads. */
export function waterBatchKey(part) {
  return isWaterPart(part) ? waterMaterialKey(part.material) : WATER_VARIANT.body;
}

/**
 * Uploads the sky visibility of each level of a water batch (`levels` are the cached GPU geometries of `geometries`) once, as the
 * vertex stream after the UVs, and returns the bytes it added.
 */
export function attachSkyVisibility(renderer, geometries, levels, createBuffer) {
  let bytes = 0;
  geometries.forEach((geometry, index) => {
    if (levels[index].skyVisibilityBuffer) return;
    const skyVisibility = skyVisibilityOf(geometry, Math.floor(geometry.positions.length / 3));
    levels[index].skyVisibilityBuffer = createBuffer(renderer.device, skyVisibility, gpuBufferUsageFlags().VERTEX, 'glaze-webgpu-sky-visibility');
    renderer.gpuBuffers.push(levels[index].skyVisibilityBuffer);
    bytes += skyVisibility.byteLength;
  });
  return bytes;
}

/**
 * The water state of a lit batch: its variant, the uniform block it reads and its two instance bind groups (all instances, and
 * the visible ones). Each water batch has its own block; the batches under the water body share `renderer.waterBodyUniformBuffer`.
 */
export function createBatchWater(renderer, variant, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer }) {
  const { device } = renderer;
  let uniformBuffer = null;
  if (variant === WATER_VARIANT.surface) {
    uniformBuffer = createWaterUniformBuffer(device, 'glaze-webgpu-water-uniforms');
    renderer.gpuBuffers.push(uniformBuffer);
  } else {
    // The renderer clears waterBodyUniformBuffer when it rebuilds its batches and frees their buffers.
    if (!renderer.waterBodyUniformBuffer) {
      renderer.waterBodyUniformBuffer = createWaterUniformBuffer(device, 'glaze-webgpu-water-body-uniforms');
      renderer.gpuBuffers.push(renderer.waterBodyUniformBuffer);
    }
    uniformBuffer = renderer.waterBodyUniformBuffer;
  }
  const layout = renderer.layouts.waterInstanceBindGroupLayout;
  const groups = createWaterBindGroups(device, layout, { instanceBuffer, identityIndicesBuffer, visibleIndicesBuffer, clipBuffer, uniformBuffer });
  return { variant, surface: variant === WATER_VARIANT.surface, uniformBuffer, identity: groups.identity, visible: groups.visible };
}

/**
 * Writes the water body of the scene (found each frame, as the WebGL2 renderer does, so a moved water sheet moves its level) and
 * the ripple of this frame into the uniform block of every batch that is water or lies under it.
 */
export function writeWaterUniforms(renderer, frame) {
  const body = findSceneWaterBody(renderer.sceneParts);
  renderer.waterScratch ??= new Float32Array(WATER_UNIFORM_BYTES / 4);
  const scratch = renderer.waterScratch;
  for (const batch of renderer.batches) {
    if (!batch.water?.surface) continue;
    packWaterUniforms(scratch, { body, material: batch.parts[0].material, frame });
    renderer.device.queue.writeBuffer(batch.water.uniformBuffer, 0, scratch.buffer, 0, scratch.byteLength);
  }
  if (renderer.waterBodyUniformBuffer) {
    packWaterUniforms(scratch, { body, material: null, frame });
    renderer.device.queue.writeBuffer(renderer.waterBodyUniformBuffer, 0, scratch.buffer, 0, scratch.byteLength);
  }
}
