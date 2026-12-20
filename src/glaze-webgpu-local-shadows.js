// Local light shadows on the WebGPU Glaze renderer (#4362): point lights (6 cube faces), spot lights (1 tile) and
// soft area lights (PCSS, 1 tile) share one 2048-wide depth32float atlas of 512x512 tiles, matching src/local-shadows.js,
// src/shaders.js and src/light-shapes.js.

import { MAX_POINT_LIGHTS, POINT_LIGHT_SHADOW_TILES, SHADOW_ATLAS_TILE_COUNT, shadowAtlasOverflowMessage } from './light-limits.js';
import { NO_SHADOW_TILE, SPOT_FACE } from './lighting.js';
import { SHADOW_ATLAS_WIDTH, SHADOW_TILE_SIZE, SHADOW_TILES_PER_ROW, tileViewport, writeShadowTile } from './local-shadows.js';
import { lightShapeSupport } from './shader-registry.js';
import { gpuBufferUsageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

export const LOCAL_SHADOW_ATLAS_BINDING = 11;
export const LOCAL_SHADOW_UNIFORM_BINDING = 12;

const MATRIX_FLOATS = 16;
const MATRICES_FLOATS = SHADOW_ATLAS_TILE_COUNT * MATRIX_FLOATS;
const TEXEL_ANGLES_OFFSET = MATRICES_FLOATS;
const POINT_TILES_OFFSET = TEXEL_ANGLES_OFFSET + SHADOW_ATLAS_TILE_COUNT;
const VIEWPORT_FLAGS_OFFSET = POINT_TILES_OFFSET + MAX_POINT_LIGHTS;
export const LOCAL_SHADOW_UNIFORM_FLOATS = VIEWPORT_FLAGS_OFFSET + 4;
export const LOCAL_SHADOW_UNIFORM_BYTES = LOCAL_SHADOW_UNIFORM_FLOATS * 4;

// WebGpuShadowLevels reserves slots 0..3 for the sun/cascades; local tiles draw level 0 like WebGL2 (resolution: null).
const LOCAL_SHADOW_LOD_SLOT = 4;
const ATLAS_NEAR = 0.05;
const ATLAS_FAR = 30;

export const LOCAL_SHADOW_BINDINGS_WGSL = `struct LocalShadowUniforms {
  matrices: array<mat4x4<f32>, ${SHADOW_ATLAS_TILE_COUNT}>,
  texelAngles: array<vec4<f32>, ${SHADOW_ATLAS_TILE_COUNT / 4}>,
  pointTiles: array<vec4<f32>, ${MAX_POINT_LIGHTS / 4}>,
  viewportAndFlags: vec4<f32>,
};
@group(0) @binding(${LOCAL_SHADOW_ATLAS_BINDING}) var localShadowAtlas: texture_depth_2d;
@group(0) @binding(${LOCAL_SHADOW_UNIFORM_BINDING}) var<uniform> localShadows: LocalShadowUniforms;
`;

// WebGPU renders each atlas tile top-down while WebGL2 counts tile rows from the bottom, so localShadowDepth flips Y
// inside the 512x512 tile and areaShadowNoise flips fragment Y to match gl_FragCoord.xy.
export const LOCAL_SHADOW_FUNCTIONS_WGSL = `
fn localShadowTexelAngle(tileIndex: i32) -> f32 {
  let index = u32(tileIndex);
  return localShadows.texelAngles[index >> 2u][index & 3u];
}

fn pointShadowTileAt(index: u32) -> f32 {
  return localShadows.pointTiles[index >> 2u][index & 3u];
}

fn localShadowDepth(tileIndex: i32, texel: vec2<i32>) -> f32 {
  let tileOrigin = vec2<i32>(tileIndex % ${SHADOW_TILES_PER_ROW}, tileIndex / ${SHADOW_TILES_PER_ROW}) * ${SHADOW_TILE_SIZE};
  let clamped = clamp(texel, vec2<i32>(0), vec2<i32>(${SHADOW_TILE_SIZE - 1}));
  return textureLoad(localShadowAtlas, vec2<i32>(tileOrigin.x + clamped.x, tileOrigin.y + (${SHADOW_TILE_SIZE - 1} - clamped.y)), 0);
}

fn pointShadowFace(fromLight: vec3<f32>) -> i32 {
  let magnitude = abs(fromLight);
  if (magnitude.x >= magnitude.y && magnitude.x >= magnitude.z) {
    return select(0, 1, fromLight.x < 0.0);
  }
  if (magnitude.y >= magnitude.z) {
    return select(2, 3, fromLight.y < 0.0);
  }
  return select(4, 5, fromLight.z < 0.0);
}

fn localShadowVisibility(tileIndex: i32, position: vec3<f32>, normal: vec3<f32>, lightDistance: f32) -> f32 {
  let shifted = position + normal * (lightDistance * localShadowTexelAngle(tileIndex) * 2.0);
  let clip = localShadows.matrices[tileIndex] * vec4<f32>(shifted, 1.0);
  if (clip.w <= 0.0) {
    return 1.0;
  }
  let projected = clip.xyz / clip.w * 0.5 + vec3<f32>(0.5);
  if (projected.z > 1.0 || any(projected.xy < vec2<f32>(0.0)) || any(projected.xy > vec2<f32>(1.0))) {
    return 1.0;
  }
  let pixel = projected.xy * ${SHADOW_TILE_SIZE}.0 - vec2<f32>(0.5);
  let corner = vec2<i32>(floor(pixel));
  let blend = fract(pixel);
  let receiverDepth = projected.z - 0.00002;
  let lowerLeft = step(receiverDepth, localShadowDepth(tileIndex, corner));
  let lowerRight = step(receiverDepth, localShadowDepth(tileIndex, corner + vec2<i32>(1, 0)));
  let upperLeft = step(receiverDepth, localShadowDepth(tileIndex, corner + vec2<i32>(0, 1)));
  let upperRight = step(receiverDepth, localShadowDepth(tileIndex, corner + vec2<i32>(1, 1)));
  return mix(mix(lowerLeft, lowerRight, blend.x), mix(upperLeft, upperRight, blend.x), blend.y);
}

fn areaShadowNoise(fragmentPosition: vec2<f32>) -> f32 {
  let bottomUp = vec2<f32>(fragmentPosition.x, localShadows.viewportAndFlags.x - fragmentPosition.y);
  return 6.2831853 * fract(52.9829189 * fract(dot(bottomUp, vec2<f32>(0.06711056, 0.00583715))));
}

fn areaShadowDisk(index: i32, count: i32, rotation: f32) -> vec2<f32> {
  let angle = f32(index) * 2.399963 + rotation;
  return sqrt((f32(index) + 0.5) / f32(count)) * vec2<f32>(cos(angle), sin(angle));
}

fn areaShadowLinearDepth(stored: f32) -> f32 {
  return 2.0 * ${ATLAS_NEAR.toFixed(2)} * ${ATLAS_FAR.toFixed(1)} / (${ATLAS_FAR.toFixed(1)} + ${ATLAS_NEAR.toFixed(2)} - (stored * 2.0 - 1.0) * (${ATLAS_FAR.toFixed(1)} - ${ATLAS_NEAR.toFixed(2)}));
}

fn softLocalShadow(tileIndex: i32, position: vec3<f32>, normal: vec3<f32>, lightDistance: f32, halfExtent: f32, fragmentPosition: vec2<f32>) -> f32 {
  let texelAngle = localShadowTexelAngle(tileIndex);
  let clip = localShadows.matrices[tileIndex] * vec4<f32>(position + normal * (lightDistance * texelAngle * 2.0), 1.0);
  if (clip.w <= 0.0) {
    return 1.0;
  }
  let projected = clip.xyz / clip.w * 0.5 + vec3<f32>(0.5);
  if (projected.z > 1.0 || any(projected.xy < vec2<f32>(0.0)) || any(projected.xy > vec2<f32>(1.0))) {
    return 1.0;
  }
  let pixel = projected.xy * ${SHADOW_TILE_SIZE}.0;
  let receiverDepth = projected.z - 0.00002;
  let rotation = areaShadowNoise(fragmentPosition);
  let texelSize = texelAngle * clip.w;
  let searchTexels = clamp(halfExtent * 2.0 / texelSize, 2.0, 20.0);
  var blockerSum = 0.0;
  var blockers = 0.0;
  for (var tap = 0; tap < 16; tap += 1) {
    let texel = vec2<i32>(floor(pixel + areaShadowDisk(tap, 16, rotation) * searchTexels));
    let stored = localShadowDepth(tileIndex, texel);
    if (stored < receiverDepth) {
      blockerSum += areaShadowLinearDepth(stored);
      blockers += 1.0;
    }
  }
  if (blockers == 0.0) {
    return 1.0;
  }
  let blockerDepth = blockerSum / blockers;
  let penumbraTexels = clamp(halfExtent * (clip.w - blockerDepth) / (blockerDepth * texelSize), 1.0, 24.0);
  var lit = 0.0;
  for (var tap = 0; tap < 32; tap += 1) {
    let texel = vec2<i32>(floor(pixel + areaShadowDisk(tap, 32, rotation) * penumbraTexels));
    lit += step(receiverDepth, localShadowDepth(tileIndex, texel));
  }
  return lit / 32.0;
}
`;

/**
 * Registers shadowed area lights into `lighting.shadowCasters` and `lighting.areaPositions[i].w` when the optional
 * `light-shapes.js` addon has not been imported yet. Matches `lightShapeSupport.update` in src/light-shapes.js.
 */
export function syncAreaLightShadowCasters(lighting, environment) {
  if (typeof lightShapeSupport.update === 'function') return;
  const areaLights = environment.areaLights ?? [];
  const spotLights = environment.spotLights ?? [];
  areaLights.forEach((light, index) => {
    if (light.castShadow !== undefined && typeof light.castShadow !== 'boolean') {
      throw new TypeError('Area light castShadow must be true or false');
    }
    lighting.areaPositions[index * 4 + 3] = NO_SHADOW_TILE;
    if (!light.castShadow) return;
    if (lighting.shadowCasters.length >= SHADOW_ATLAS_TILE_COUNT) {
      const pointTiles = lighting.shadowCasters.filter(caster => caster.face !== SPOT_FACE).length;
      throw new RangeError(shadowAtlasOverflowMessage({
        pointLights: Math.round(pointTiles / POINT_LIGHT_SHADOW_TILES),
        spotLights: spotLights.filter(entry => entry.castShadow).length,
        areaLights: areaLights.filter(entry => entry.castShadow).length,
      }));
    }
    lighting.areaPositions[index * 4 + 3] = lighting.shadowCasters.length;
    const direction = lighting.areaNormals.slice(index * 4, index * 4 + 3);
    lighting.shadowCasters.push({
      light: { position: light.position, direction, range: 0, angle: Math.PI / 2 - 0.01 },
      face: SPOT_FACE,
    });
  });
}

/**
 * Manages the 2048-wide local shadow depth atlas, per-tile caster uniform buffers and uniform uploads for one
 * WebGPU renderer. Allocates the atlas on demand so scenes without local shadows pay only a 1x1 fallback texture.
 */
export class WebGpuLocalShadows {
  constructor(device, { frameUniformBytes, shadowFrameBindGroupLayout }) {
    this.device = device;
    this.frameUniformBytes = frameUniformBytes;
    this.shadowFrameBindGroupLayout = shadowFrameBindGroupLayout;
    const bufferUsage = gpuBufferUsageFlags();
    const textureUsage = gpuTextureUsageFlags();
    this.uniformFloats = new Float32Array(LOCAL_SHADOW_UNIFORM_FLOATS);
    this.matrices = this.uniformFloats.subarray(0, MATRICES_FLOATS);
    this.texelAngles = this.uniformFloats.subarray(TEXEL_ANGLES_OFFSET, POINT_TILES_OFFSET);
    this.pointTiles = this.uniformFloats.subarray(POINT_TILES_OFFSET, VIEWPORT_FLAGS_OFFSET);
    this.viewportAndFlags = this.uniformFloats.subarray(VIEWPORT_FLAGS_OFFSET, LOCAL_SHADOW_UNIFORM_FLOATS);
    this.pointTiles.fill(NO_SHADOW_TILE);
    this.previousMatrices = new Float32Array(MATRICES_FLOATS);
    this.tileScratch = new Float32Array(MATRIX_FLOATS);
    this.tileCount = 0;
    this.active = false;
    this.atlasHeight = 0;
    this.atlasTexture = null;
    this.atlasTextureView = null;
    this.tileBuffers = [];
    this.tileBindGroups = [];
    this.fallbackTexture = device.createTexture({
      label: 'glaze-webgpu-local-shadow-fallback',
      size: [1, 1, 1],
      format: 'depth32float',
      usage: textureUsage.TEXTURE_BINDING | textureUsage.RENDER_ATTACHMENT,
    });
    this.fallbackView = this.fallbackTexture.createView();
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-local-shadow-uniforms',
      size: LOCAL_SHADOW_UNIFORM_BYTES,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
  }

  get atlasView() {
    return this.atlasTextureView ?? this.fallbackView;
  }

  allocateAtlas(tileCount) {
    const textureUsage = gpuTextureUsageFlags();
    this.atlasTexture?.destroy?.();
    this.atlasHeight = Math.ceil(tileCount / SHADOW_TILES_PER_ROW) * SHADOW_TILE_SIZE;
    this.atlasTexture = this.device.createTexture({
      label: 'glaze-webgpu-local-shadow-atlas',
      size: [SHADOW_ATLAS_WIDTH, this.atlasHeight, 1],
      format: 'depth32float',
      usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
    });
    this.atlasTextureView = this.atlasTexture.createView();
  }

  ensureTileResources(tile) {
    if (this.tileBindGroups[tile]) return this.tileBindGroups[tile];
    const buffer = this.device.createBuffer({
      label: `glaze-webgpu-local-shadow-tile-${tile}`,
      size: this.frameUniformBytes,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    const bindGroup = this.device.createBindGroup({
      layout: this.shadowFrameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer } }],
    });
    this.tileBuffers[tile] = buffer;
    this.tileBindGroups[tile] = bindGroup;
    return bindGroup;
  }

  /**
   * Computes each tile's light matrix and texel angle and reports whether the atlas needs to be redrawn or reallocated.
   */
  update(casters, casterChanged) {
    if (casters.length === 0) {
      this.active = false;
      if (casterChanged) this.tileCount = 0;
      return { redraw: false, reallocated: false };
    }
    this.active = true;
    for (let tile = 0; tile < casters.length; tile++) {
      this.texelAngles[tile] = writeShadowTile(casters[tile], this.tileScratch);
      this.matrices.set(this.tileScratch, tile * MATRIX_FLOATS);
    }
    const usedFloats = casters.length * MATRIX_FLOATS;
    const moved = casters.length !== this.tileCount
      || this.matrices.subarray(0, usedFloats).some((value, index) => value !== this.previousMatrices[index]);
    if (!moved && !casterChanged && this.atlasTexture) {
      return { redraw: false, reallocated: false };
    }
    this.previousMatrices.set(this.matrices.subarray(0, usedFloats));
    this.tileCount = casters.length;
    const neededHeight = Math.ceil(casters.length / SHADOW_TILES_PER_ROW) * SHADOW_TILE_SIZE;
    let reallocated = false;
    if (!this.atlasTexture || neededHeight > this.atlasHeight) {
      this.allocateAtlas(casters.length);
      reallocated = true;
    }
    return { redraw: true, reallocated };
  }

  /** Uploads local shadow matrices, texel angles, point shadow tiles and viewport height to the GPU uniform buffer. */
  writeUniforms(lighting, viewportHeight) {
    this.pointTiles.set(lighting.pointShadows);
    this.viewportAndFlags[0] = viewportHeight;
    this.viewportAndFlags[1] = this.active && this.atlasTexture ? 1 : 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformFloats.buffer, 0, LOCAL_SHADOW_UNIFORM_BYTES);
  }

  /** Records one depth pass clearing the atlas and drawing every active shadow tile into its 512x512 viewport. */
  record(encoder, casters, { frameFloats, lightProjectionOffset, drawCasters, timestampWrites }) {
    if (!this.atlasTexture || casters.length === 0) return 0;
    const savedProjection = frameFloats.slice(lightProjectionOffset, lightProjectionOffset + MATRIX_FLOATS);
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-local-shadow-pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.atlasTextureView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites,
    });
    let drawCalls = 0;
    for (let tile = 0; tile < casters.length; tile++) {
      const tileMatrix = this.matrices.subarray(tile * MATRIX_FLOATS, (tile + 1) * MATRIX_FLOATS);
      const bindGroup = this.ensureTileResources(tile);
      frameFloats.set(tileMatrix, lightProjectionOffset);
      this.device.queue.writeBuffer(this.tileBuffers[tile], 0, frameFloats.buffer, 0, this.frameUniformBytes);
      const [x, y, width, height] = tileViewport(tile);
      pass.setViewport(x, y, width, height, 0, 1);
      pass.setScissorRect?.(x, y, width, height);
      pass.setBindGroup(0, bindGroup);
      drawCalls += drawCasters(pass, { lightMatrix: tileMatrix, resolution: null, slot: LOCAL_SHADOW_LOD_SLOT });
    }
    pass.end();
    frameFloats.set(savedProjection, lightProjectionOffset);
    return drawCalls;
  }

  /** Bytes of the local shadow depth atlas, for memoryReport. */
  byteLength() {
    return this.atlasTexture ? SHADOW_ATLAS_WIDTH * this.atlasHeight * 4 : 0;
  }

  dispose() {
    this.atlasTexture?.destroy?.();
    this.fallbackTexture?.destroy?.();
    this.uniformBuffer?.destroy?.();
    for (const buffer of this.tileBuffers) buffer?.destroy?.();
    this.atlasTexture = null;
    this.atlasTextureView = null;
    this.fallbackTexture = null;
    this.tileBuffers = [];
    this.tileBindGroups = [];
  }
}

/** Updates local shadow tiles, rebuilds frame bind groups if the atlas grew, and uploads uniforms. */
export function prepareLocalShadows(renderer, height) {
  const { redraw, reallocated } = renderer.localShadows.update(renderer.lighting.shadowCasters, renderer.shadowsDirty);
  if (reallocated) renderer.rebuildFrameBindGroups();
  renderer.localShadows.writeUniforms(renderer.lighting, height);
  return redraw;
}

/** Records the local shadow atlas pass when needed and returns the number of draw calls recorded. */
export function recordLocalShadows(renderer, encoder, lightProjectionOffset, isFirstPass) {
  return renderer.localShadows.record(encoder, renderer.lighting.shadowCasters, {
    frameFloats: renderer.frameUniformFloats,
    lightProjectionOffset,
    drawCasters: (pass, view) => (renderer.localShadowBatches.length > 0 ? renderer.drawOpaqueCasters(pass, view, renderer.localShadowBatches) : 0),
    timestampWrites: renderer.gpuTimer?.timestampWrites(isFirstPass, false),
  });
}
