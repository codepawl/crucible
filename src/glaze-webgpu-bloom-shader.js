// The WGSL twin of `bloomPyramidFragment` in src/bloom-pyramid.js (#4361): the same 13-tap downsample with the same
// threshold, Karis weights, tent upsample and mix weights, so a scene blooms the same on WebGPU and WebGL2.
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';

export const BLOOM_PASS_MODES = Object.freeze({ extract: 0, downsample: 1, upsample: 2 });
// texelSize (2), threshold, passMode, mixWeight, then padding up to 32 bytes.
export const BLOOM_PASS_UNIFORM_FLOATS = 8;

export function createWebGpuBloomShader() {
  return `@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
struct BloomPass {
  texelSize: vec2<f32>,
  threshold: f32,
  passMode: f32,
  mixWeight: f32,
};
@group(0) @binding(2) var<uniform> bloomPass: BloomPass;
${FULLSCREEN_TRIANGLE_WGSL}
fn sampleTap(uv: vec2<f32>, offset: vec2<f32>) -> vec3<f32> {
  var color = textureSampleLevel(sourceTexture, sourceSampler, uv + offset * bloomPass.texelSize, 0.0).rgb;
  if (bloomPass.passMode < 0.5) {
    let peak = max(color.r, max(color.g, color.b));
    color = color * (max(peak - bloomPass.threshold, 0.0) / max(peak, 0.00001));
  }
  return color;
}

fn karisWeight(color: vec3<f32>) -> f32 {
  let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
  return 1.0 / (1.0 + max(luma - 2.0, 0.0) * 0.25);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let uv = input.textureCoordinate;
  if (bloomPass.passMode > 1.5) {
    let tent = sampleTap(uv, vec2<f32>(-1.0, 1.0)) + sampleTap(uv, vec2<f32>(1.0, 1.0))
      + sampleTap(uv, vec2<f32>(-1.0, -1.0)) + sampleTap(uv, vec2<f32>(1.0, -1.0))
      + (sampleTap(uv, vec2<f32>(0.0, 1.0)) + sampleTap(uv, vec2<f32>(-1.0, 0.0)) + sampleTap(uv, vec2<f32>(1.0, 0.0)) + sampleTap(uv, vec2<f32>(0.0, -1.0))) * 2.0
      + sampleTap(uv, vec2<f32>(0.0, 0.0)) * 4.0;
    return vec4<f32>(tent * 0.0625, bloomPass.mixWeight);
  }
  let northWest = sampleTap(uv, vec2<f32>(-2.0, 2.0));
  let north = sampleTap(uv, vec2<f32>(0.0, 2.0));
  let northEast = sampleTap(uv, vec2<f32>(2.0, 2.0));
  let innerNorthWest = sampleTap(uv, vec2<f32>(-1.0, 1.0));
  let innerNorthEast = sampleTap(uv, vec2<f32>(1.0, 1.0));
  let west = sampleTap(uv, vec2<f32>(-2.0, 0.0));
  let center = sampleTap(uv, vec2<f32>(0.0, 0.0));
  let east = sampleTap(uv, vec2<f32>(2.0, 0.0));
  let innerSouthWest = sampleTap(uv, vec2<f32>(-1.0, -1.0));
  let innerSouthEast = sampleTap(uv, vec2<f32>(1.0, -1.0));
  let southWest = sampleTap(uv, vec2<f32>(-2.0, -2.0));
  let south = sampleTap(uv, vec2<f32>(0.0, -2.0));
  let southEast = sampleTap(uv, vec2<f32>(2.0, -2.0));
  let centerBox = (innerNorthWest + innerNorthEast + innerSouthWest + innerSouthEast) * 0.25;
  let topLeftBox = (northWest + north + west + center) * 0.25;
  let topRightBox = (north + northEast + center + east) * 0.25;
  let bottomLeftBox = (west + center + southWest + south) * 0.25;
  let bottomRightBox = (center + east + south + southEast) * 0.25;
  if (bloomPass.passMode < 0.5) {
    let weightCenter = 0.5 * karisWeight(centerBox);
    let weightTopLeft = 0.125 * karisWeight(topLeftBox);
    let weightTopRight = 0.125 * karisWeight(topRightBox);
    let weightBottomLeft = 0.125 * karisWeight(bottomLeftBox);
    let weightBottomRight = 0.125 * karisWeight(bottomRightBox);
    let weightSum = weightCenter + weightTopLeft + weightTopRight + weightBottomLeft + weightBottomRight;
    let weighted = centerBox * weightCenter + topLeftBox * weightTopLeft + topRightBox * weightTopRight
      + bottomLeftBox * weightBottomLeft + bottomRightBox * weightBottomRight;
    return vec4<f32>(weighted / max(weightSum, 0.00001), 1.0);
  }
  let averaged = centerBox * 0.5 + (topLeftBox + topRightBox + bottomLeftBox + bottomRightBox) * 0.125;
  return vec4<f32>(averaged, 1.0);
}`;
}
