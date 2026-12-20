import { wearUniformValues } from './material-wear.js';
import { createBufferWithData, gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

// A batch shares one wear material. Its four vectors follow the clip planes at group 1, binding 2.
export function wearBlock(wear) {
  if (!wear) return null;
  const { metal, dirt, shape, dirtShape } = wearUniformValues(wear);
  return [...metal, ...dirt, ...shape, ...dirtShape, 0, 0];
}

export function attachWearMasks(renderer, geometries, levels) {
  let bytes = 0;
  for (const [index, geometry] of geometries.entries()) {
    const level = levels[index];
    if (level.wearBuffer) continue;
    const masks = geometry.surfaceMasks instanceof Float32Array ? geometry.surfaceMasks : Float32Array.from(geometry.surfaceMasks);
    level.wearBuffer = createBufferWithData(renderer.device, masks, gpuBufferUsageFlags().VERTEX, 'glaze-webgpu-wear');
    renderer.gpuBuffers.push(level.wearBuffer);
    bytes += masks.byteLength;
  }
  return bytes;
}

export const WEAR_FIELDS_WGSL = `
  wearMetal: vec4<f32>,
  wearDirt: vec4<f32>,
  wearShape: vec4<f32>,
  wearDirtShape: vec4<f32>,`;

// Split the packed levels before interpolation, as the WebGL2 vertex shader does.
export const WEAR_VERTEX_WGSL = `
  let maskBits = max(surfaceMask - 2.0, 0.0);
  let wearLevel = floor(maskBits / 2048.0);
  output.vertexWear = vec2<f32>(wearLevel, maskBits - wearLevel * 2048.0) / 2047.0;`;

export const WEAR_SURFACE_WGSL = `
  let shape = clip.wearShape;
  let wearBreak = 0.65 * wetNoise(input.worldPosition * 48.0) + 0.35 * wetNoise(input.worldPosition * 110.0 + 17.0);
  let worn = smoothstep(shape.y - shape.z, shape.y + shape.z, input.vertexWear.x * (0.55 + 0.9 * wearBreak));
  color = mix(color, clip.wearMetal.rgb * (0.8 + 0.4 * wearBreak), worn);
  metallic = mix(metallic, clip.wearMetal.w, worn);
  roughness = mix(roughness, shape.x * (0.75 + 0.5 * wearBreak), worn);
  var coatKept = 1.0 - worn;
  if (shape.w > 0.5) {
    let dirt = clip.wearDirtShape;
    let dirtBreak = 0.65 * wetNoise(input.worldPosition * 30.0 + 5.0) + 0.35 * wetNoise(input.worldPosition * 75.0 + 31.0);
    let dirty = smoothstep(dirt.x - dirt.y, dirt.x + dirt.y, input.vertexWear.y * (0.7 + 0.6 * dirtBreak));
    color = mix(color, mix(color * 0.35, clip.wearDirt.rgb, 0.6), dirty);
    metallic *= 1.0 - dirty;
    roughness = mix(roughness, max(roughness, clip.wearDirt.w), dirty);
    coatKept *= 1.0 - dirty;
  }
  roughness = clamp(roughness, 0.075, 1.0);
`;
