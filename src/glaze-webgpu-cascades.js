import { gpuBufferUsageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { HARD_TAP_SPACING_LITERAL } from './cascade-filter.js';

// Cascaded sun shadows on the WebGPU renderer (#4362). The slices are fitted by the same CascadedShadows object the WebGL2
// renderer uses (src/cascaded-shadows.js: fitToCamera, planCascadeSplits, the texel snap and the hold margin), so both
// backends cut the camera frustum at the same depths. This file holds the slice depth targets, the per-slice caster passes
// and the WGSL port of CASCADE_DECLARATIONS.
// - The slices are layers of one depth32float array. WebGL2 counts texel rows from the bottom and WebGPU from the top, so
//   every fetch flips the row: the WGSL below works in the WebGL2 texel space and lands on the same texels.
// - The blocker search and the disc filter rotate per pixel by gl_FragCoord; the row flips here too, so each pixel gets the
//   rotation WebGL2 gives it and the penumbra noise matches.
// - Each slice draws its casters with the frame uniforms of that slice: a copy of the frame block whose lightProjection is the
//   slice matrix, so the existing shadow pipelines (opaque, mask, skinned, morphed) draw the slices unchanged.

export const CASCADE_UNIFORM_FLOATS = 88;

/** The WGSL the lit shader adds for cascades: frame bindings 8 and 9, and the filter functions. */
export function cascadeShaderSource() {
  return { bindings: CASCADE_BINDINGS_WGSL, functions: CASCADE_FUNCTIONS_WGSL };
}
const MATRIX_FLOATS = 16;
const MAXIMUM_LAYERS = 4;
const SPLITS_OFFSET = 64;
const TEXELS_OFFSET = 68;
const RANGES_OFFSET = 72;
const FRAME_OFFSET = 76;
const SOFTNESS_OFFSET = 80;
const VIEWPORT_OFFSET = 84;

export const CASCADE_BINDINGS_WGSL = `struct CascadeUniforms {
  matrices: array<mat4x4<f32>, 4>,
  splits: vec4<f32>,
  texels: vec4<f32>,
  ranges: vec4<f32>,
  forwardAndCount: vec4<f32>,
  softnessAndTintView: vec4<f32>,
  viewport: vec4<f32>,
};
@group(0) @binding(8) var cascadeShadowMap: texture_depth_2d_array;
@group(0) @binding(9) var<uniform> cascades: CascadeUniforms;
`;

export const CASCADE_FUNCTIONS_WGSL = `
fn cascadeVogel(index: i32, count: i32, rotation: f32) -> vec2<f32> {
  let angle = f32(index) * 2.399963 + rotation;
  return sqrt((f32(index) + 0.5) / f32(count)) * vec2<f32>(cos(angle), sin(angle));
}

fn cascadeRotation(fragmentPosition: vec2<f32>) -> f32 {
  let bottomUp = vec2<f32>(fragmentPosition.x, cascades.viewport.x - fragmentPosition.y);
  return 6.2831853 * fract(52.9829189 * fract(dot(bottomUp, vec2<f32>(0.06711056, 0.00583715))));
}

fn cascadeStoredDepth(layer: i32, texel: vec2<i32>, dimensions: vec2<i32>) -> f32 {
  let clamped = clamp(texel, vec2<i32>(0), dimensions - vec2<i32>(1));
  return textureLoad(cascadeShadowMap, vec2<i32>(clamped.x, dimensions.y - 1 - clamped.y), layer, 0);
}

fn cascadeTap(layer: i32, coordinates: vec2<f32>, receiverDepth: f32, dimensions: vec2<i32>) -> f32 {
  let pixel = coordinates * vec2<f32>(dimensions) - vec2<f32>(0.5);
  let origin = vec2<i32>(floor(pixel));
  let blend = fract(pixel);
  let lowerLeft = step(receiverDepth, cascadeStoredDepth(layer, origin, dimensions));
  let lowerRight = step(receiverDepth, cascadeStoredDepth(layer, origin + vec2<i32>(1, 0), dimensions));
  let upperLeft = step(receiverDepth, cascadeStoredDepth(layer, origin + vec2<i32>(0, 1), dimensions));
  let upperRight = step(receiverDepth, cascadeStoredDepth(layer, origin + vec2<i32>(1, 1), dimensions));
  return mix(mix(lowerLeft, lowerRight, blend.x), mix(upperLeft, upperRight, blend.x), blend.y);
}

fn cascadeSlopePerTexel(layer: i32, normal: vec3<f32>, lightDirection: vec3<f32>) -> vec2<f32> {
  let slopeScale = min(1.0 / max(dot(normal, lightDirection), 0.05), 4.0);
  let matrix = cascades.matrices[layer];
  let uAxis = normalize(vec3<f32>(matrix[0][0], matrix[1][0], matrix[2][0]));
  let vAxis = normalize(vec3<f32>(matrix[0][1], matrix[1][1], matrix[2][1]));
  return vec2<f32>(dot(uAxis, normal), dot(vAxis, normal)) * (cascades.texels[layer] * slopeScale / cascades.ranges[layer]);
}

fn cascadeSoftVisibility(layer: i32, projected: vec3<f32>, receiverDepth: f32, dimensions: vec2<i32>, normal: vec3<f32>, lightDirection: vec3<f32>, rotation: f32) -> f32 {
  let sunSoftness = cascades.softnessAndTintView.x;
  let texelWorld = cascades.texels[layer];
  let range = cascades.ranges[layer];
  let slopePerTexel = cascadeSlopePerTexel(layer, normal, lightDirection);
  let searchTexels = clamp(sunSoftness * 12.0 / texelWorld, 1.0, 48.0);
  let mapSize = vec2<f32>(dimensions);
  var gapSum = 0.0;
  var blockers = 0.0;
  for (var tap = 0; tap < 16; tap += 1) {
    let offsetTexels = cascadeVogel(tap, 16, rotation) * searchTexels;
    let tapDepth = receiverDepth + min(dot(offsetTexels, slopePerTexel), 0.0);
    let stored = cascadeStoredDepth(layer, vec2<i32>(floor(projected.xy * mapSize + offsetTexels)), dimensions);
    if (stored < tapDepth) {
      gapSum += tapDepth - stored;
      blockers += 1.0;
    }
  }
  let centerStored = cascadeStoredDepth(layer, vec2<i32>(floor(projected.xy * mapSize)), dimensions);
  if (centerStored < receiverDepth) {
    gapSum += receiverDepth - centerStored;
    blockers += 1.0;
  }
  if (blockers == 0.0) {
    return 1.0;
  }
  let penumbraTexels = clamp(sunSoftness * (gapSum / blockers) * range / texelWorld, 1.0, 48.0);
  var lit = 0.0;
  for (var tap = 0; tap < 24; tap += 1) {
    let offsetTexels = cascadeVogel(tap, 24, rotation) * penumbraTexels;
    let tapDepth = receiverDepth + min(dot(offsetTexels, slopePerTexel), 0.0);
    lit += cascadeTap(layer, projected.xy + offsetTexels / mapSize, tapDepth, dimensions);
  }
  return lit / 24.0;
}

fn cascadeLayerVisibility(layer: i32, worldPosition: vec3<f32>, normal: vec3<f32>, lightDirection: vec3<f32>, rotation: f32) -> f32 {
  let normalCosine = dot(normal, lightDirection);
  let shifted = worldPosition + normal * (cascades.texels[layer] * 1.5 * clamp(normalCosine, 0.25, 1.0));
  let projected = (cascades.matrices[layer] * vec4<f32>(shifted, 1.0)).xyz * 0.5 + vec3<f32>(0.5);
  if (projected.z > 1.0 || projected.z < 0.0 || any(projected.xy < vec2<f32>(0.0)) || any(projected.xy > vec2<f32>(1.0))) {
    return 1.0;
  }
  let bias = cascades.texels[layer] / cascades.ranges[layer] * (1.0 + 2.0 * (1.0 - normalCosine));
  let dimensions = vec2<i32>(textureDimensions(cascadeShadowMap, 0));
  if (cascades.softnessAndTintView.x > 0.0) {
    return cascadeSoftVisibility(layer, projected, projected.z - bias, dimensions, normal, lightDirection, rotation);
  }
  let texel = vec2<f32>(1.0) / vec2<f32>(dimensions);
  let slopePerTexel = cascadeSlopePerTexel(layer, normal, lightDirection);
  var visibility = 0.0;
  for (var row = -1; row <= 1; row += 1) {
    for (var column = -1; column <= 1; column += 1) {
      let offsetTexels = vec2<f32>(f32(column), f32(row)) * ${HARD_TAP_SPACING_LITERAL};
      let tapDepth = projected.z - bias + min(dot(offsetTexels, slopePerTexel), 0.0);
      visibility += cascadeTap(layer, projected.xy + offsetTexels * texel, tapDepth, dimensions);
    }
  }
  return visibility / 9.0;
}

fn cascadeVisibility(worldPosition: vec3<f32>, normal: vec3<f32>, fragmentPosition: vec2<f32>) -> f32 {
  let lightDirection = normalize(frame.lightDirectionAndBias.xyz);
  let rotation = cascadeRotation(fragmentPosition);
  let viewDepth = dot(worldPosition - frame.eyeAndExposure.xyz, cascades.forwardAndCount.xyz);
  let count = i32(cascades.forwardAndCount.w);
  for (var layer = 0; layer < 4; layer += 1) {
    if (layer >= count) {
      break;
    }
    let split = cascades.splits[layer];
    if (viewDepth >= split) {
      continue;
    }
    var visibility = cascadeLayerVisibility(layer, worldPosition, normal, lightDirection, rotation);
    let previousSplit = select(0.0, cascades.splits[max(layer - 1, 0)], layer > 0);
    let blendStart = split - (split - previousSplit) * 0.1;
    if (layer + 1 < count && viewDepth > blendStart) {
      visibility = mix(visibility, cascadeLayerVisibility(layer + 1, worldPosition, normal, lightDirection, rotation), smoothstep(blendStart, split, viewDepth));
    }
    return visibility;
  }
  return 1.0;
}

fn cascadeStoredTint(texel: vec2<i32>, dimensions: vec2<i32>) -> vec4<f32> {
  let clamped = clamp(texel, vec2<i32>(0), dimensions - vec2<i32>(1));
  return textureLoad(tintShadowMap, vec2<i32>(clamped.x, dimensions.y - 1 - clamped.y), 0);
}

fn cascadeTintTransmittance(worldPosition: vec3<f32>, normal: vec3<f32>, shadowBlind: bool, fragmentPosition: vec2<f32>) -> vec3<f32> {
  let sunSoftness = cascades.softnessAndTintView.x;
  if (sunSoftness <= 0.0) {
    return tintedShadowTransmittance(worldPosition, normal, shadowBlind);
  }
  if (shadowBlind || frame.environmentDiffuseFrame.w < 0.5) {
    return vec3<f32>(1.0);
  }
  let shadowPosition = frame.lightProjection * vec4<f32>(worldPosition, 1.0);
  let projected = shadowPosition.xyz / shadowPosition.w * 0.5 + vec3<f32>(0.5);
  if (projected.z > 1.0 || projected.z < 0.0 || any(projected.xy < vec2<f32>(0.0)) || any(projected.xy > vec2<f32>(1.0))) {
    return vec3<f32>(1.0);
  }
  let cosine = max(dot(normal, normalize(frame.lightDirectionAndBias.xyz)), 0.05);
  let receiver = projected.z - cascades.softnessAndTintView.w * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0);
  let dimensions = vec2<i32>(textureDimensions(tintShadowMap, 0));
  let mapSize = vec2<f32>(dimensions);
  let rotation = cascadeRotation(fragmentPosition);
  let minimumRadius = 1.5 / mapSize.x;
  let searchRadius = max(sunSoftness * 12.0 * cascades.softnessAndTintView.z, minimumRadius);
  var gapSum = 0.0;
  var blockers = 0.0;
  for (var tap = 0; tap < 12; tap += 1) {
    let coordinates = projected.xy + cascadeVogel(tap, 12, rotation) * searchRadius;
    let stored = cascadeStoredTint(vec2<i32>(coordinates * mapSize), dimensions).a;
    if (receiver > stored) {
      gapSum += receiver - stored;
      blockers += 1.0;
    }
  }
  if (blockers == 0.0) {
    return vec3<f32>(1.0);
  }
  let radius = clamp(sunSoftness * (gapSum / blockers) * cascades.softnessAndTintView.y * cascades.softnessAndTintView.z, minimumRadius, searchRadius);
  var passed = vec3<f32>(0.0);
  for (var tap = 0; tap < 16; tap += 1) {
    let coordinates = projected.xy + cascadeVogel(tap, 16, rotation) * radius;
    let stored = cascadeStoredTint(vec2<i32>(coordinates * mapSize), dimensions);
    passed += select(vec3<f32>(1.0), stored.rgb, receiver > stored.a);
  }
  return passed / 16.0;
}
`;

/**
 * The slice depth array, the per-slice uniform blocks and the caster passes of one WebGPU renderer. `cascades` is the
 * CascadedShadows object the scene passed as `shadowCascades`: it fits the slices, this class draws and binds them.
 */
export class WebGpuCascades {
  constructor(device, cascades, { frameUniformBytes, shadowFrameBindGroupLayout }) {
    this.device = device;
    this.cascades = cascades;
    this.frameUniformBytes = frameUniformBytes;
    this.shadowFrameBindGroupLayout = shadowFrameBindGroupLayout;
    this.uniformFloats = new Float32Array(CASCADE_UNIFORM_FLOATS);
    this.drawnMatrices = new Float32Array(MAXIMUM_LAYERS * MATRIX_FLOATS);
    this.drawCount = 0;
    this.texture = null;
    this.arrayView = null;
    this.layerViews = [];
    this.allocatedLayers = 0;
    this.uniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-cascade-uniforms',
      size: CASCADE_UNIFORM_FLOATS * 4,
      usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
    });
    this.layerBuffers = [];
    this.layerBindGroups = [];
    for (let layer = 0; layer < MAXIMUM_LAYERS; layer++) {
      const buffer = device.createBuffer({
        label: `glaze-webgpu-cascade-caster-uniforms-${layer}`,
        size: frameUniformBytes,
        usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST,
      });
      this.layerBuffers.push(buffer);
      this.layerBindGroups.push(device.createBindGroup({
        layout: shadowFrameBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer } }],
      }));
    }
    this.allocate(cascades.layerCount);
  }

  /** The array holds one layer per slice; a new array holds no depth, so every slice draws on the next update. */
  allocate(layerCount) {
    const usage = gpuTextureUsageFlags();
    const resolution = this.cascades.resolution;
    this.texture?.destroy?.();
    this.texture = this.device.createTexture({
      label: 'glaze-webgpu-cascade-shadow-maps',
      size: [resolution, resolution, layerCount],
      format: 'depth32float',
      usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING,
    });
    this.arrayView = this.texture.createView({ dimension: '2d-array', arrayLayerCount: layerCount });
    this.layerViews = Array.from({ length: layerCount }, (_, layer) => this.texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1 }));
    this.allocatedLayers = layerCount;
    this.drawCount = 0;
    this.drawnMatrices.fill(0);
  }

  /**
   * Fits the slices to the renderer's camera and returns the layers to redraw: every layer whose matrix moved, or all of
   * them when a caster or the light changed. `reallocated` is true when the array was replaced, so the frame bind group
   * must be rebuilt.
   */
  update(renderer, casterChanged) {
    this.cascades.fitToCamera(renderer);
    const layerCount = this.cascades.layerCount;
    let reallocated = false;
    if (this.allocatedLayers !== layerCount) {
      this.allocate(layerCount);
      reallocated = true;
    }
    const matrices = this.cascades.matrices;
    const moved = matrices.subarray(0, layerCount * MATRIX_FLOATS).some((value, index) => value !== this.drawnMatrices[index]);
    if (!moved && !casterChanged && this.drawCount > 0) return { layers: [], reallocated };
    this.drawCount += 1;
    const layers = [];
    for (let layer = 0; layer < layerCount; layer++) {
      const layerMatrix = matrices.subarray(layer * MATRIX_FLOATS, (layer + 1) * MATRIX_FLOATS);
      const drawnMatrix = this.drawnMatrices.subarray(layer * MATRIX_FLOATS, (layer + 1) * MATRIX_FLOATS);
      // A slice whose matrix did not change keeps its depth, because the casters it draws depend on that matrix alone.
      if (!casterChanged && this.drawCount > 1 && drawnMatrix.every((value, index) => value === layerMatrix[index])) continue;
      drawnMatrix.set(layerMatrix);
      layers.push(layer);
    }
    return { layers, reallocated };
  }

  /** Uploads the slice matrices, splits and softness the lit shader reads. `tintView` is the tint map's depth range, map units per metre and texel bias. */
  writeUniforms({ sunAngularRadius, tintView, viewportHeight }) {
    const floats = this.uniformFloats;
    const cascades = this.cascades;
    floats.set(cascades.matrices, 0);
    floats.set(cascades.splits, SPLITS_OFFSET);
    floats.set(cascades.texels, TEXELS_OFFSET);
    floats.set(cascades.ranges, RANGES_OFFSET);
    floats.set(cascades.forward, FRAME_OFFSET);
    floats[SOFTNESS_OFFSET] = sunAngularRadius > 0 ? Math.tan(sunAngularRadius) : 0;
    floats[SOFTNESS_OFFSET + 1] = tintView?.depthRange ?? 1;
    floats[SOFTNESS_OFFSET + 2] = tintView?.uvPerMetre ?? 1;
    floats[SOFTNESS_OFFSET + 3] = tintView?.biasPerSlope ?? 0;
    floats[VIEWPORT_OFFSET] = viewportHeight;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, floats.buffer, 0, floats.byteLength);
  }

  /**
   * Records one depth pass per layer in `layers`. `frameFloats` is the frame uniform block of this frame and
   * `lightProjectionOffset` the float offset of its lightProjection; `drawCasters(pass, view)` draws the opaque casters with
   * group 0 already set, and `view` is `layerView(layer)`. Returns the number of draw calls.
   */
  record(encoder, layers, { frameFloats, lightProjectionOffset, drawCasters, timestampWrites }) {
    const savedProjection = frameFloats.slice(lightProjectionOffset, lightProjectionOffset + MATRIX_FLOATS);
    let drawCalls = 0;
    layers.forEach((layer, index) => {
      frameFloats.set(this.cascades.matrices.subarray(layer * MATRIX_FLOATS, (layer + 1) * MATRIX_FLOATS), lightProjectionOffset);
      this.device.queue.writeBuffer(this.layerBuffers[layer], 0, frameFloats.buffer, 0, this.frameUniformBytes);
      const pass = encoder.beginRenderPass({
        label: `glaze-webgpu-cascade-shadow-pass-${layer}`,
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.layerViews[layer],
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
        timestampWrites: timestampWrites?.(index === 0, false),
      });
      pass.setBindGroup(0, this.layerBindGroups[layer]);
      drawCalls += drawCasters(pass, this.layerView(layer));
      pass.end();
    });
    frameFloats.set(savedProjection, lightProjectionOffset);
    return drawCalls;
  }

  /** What a caster draw needs to know of one slice: its light matrix, its map size and its pass slot (the layer number). */
  layerView(layer) {
    return { lightMatrix: this.cascades.matrices.subarray(layer * MATRIX_FLOATS, (layer + 1) * MATRIX_FLOATS), resolution: this.cascades.resolution, slot: layer };
  }

  /** Bytes of the slice depth array, for memoryReport. */
  byteLength() {
    return this.cascades.resolution * this.cascades.resolution * this.allocatedLayers * 4;
  }

  dispose() {
    this.texture?.destroy?.();
    this.uniformBuffer?.destroy?.();
    for (const buffer of this.layerBuffers) buffer?.destroy?.();
    this.texture = null;
    this.layerBuffers = [];
  }
}
