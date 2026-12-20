import { SOAKED_ROAD_ROUGHNESS_SCALE } from './wetness-shader.js';

// The WGSL of environment wetness, a port of the worldSurface slot of src/wetness-shader.js for the WebGPU opaque shader. Only a
// renderer drawing a wet frame compiles it (glaze-webgpu-pipelines.js keys the pipeline on it), so a dry scene builds the same shader
// as before. The frame carries the wetness response in environmentBounce.w (src/wetness.js wetnessResponse).
// Puddles stay on WebGL2 (#4363): standing water mirrors the scene through the planar wet mirror, which WebGPU does not draw, so
// the fill level is always 0 here and the standing-water half of the WebGL2 code (basin, shore, bed, ripples) is left out. With no
// standing water every term of that half leaves the colour, roughness and normal as they were.

const LUMINANCE = 'vec3<f32>(0.2126, 0.7152, 0.0722)';

// The noise of src/shaders.js (wearCellHash, wearNoise): an integer hash per lattice cell, so every GPU gives the same grain.
export const WEAR_NOISE_WGSL = `
fn wetCellHash(cell: vec3<f32>) -> f32 {
  let lattice = vec3<u32>(vec3<i32>(floor(cell)) + vec3<i32>(32768));
  var bits = (lattice.x * 1597334673u) ^ (lattice.y * 3812015801u) ^ (lattice.z * 2798796415u);
  bits = (bits ^ (bits >> 16u)) * 2246822519u;
  bits = (bits ^ (bits >> 13u)) * 3266489917u;
  bits = bits ^ (bits >> 16u);
  return f32(bits >> 8u) / 16777215.0;
}

fn wetNoise(position: vec3<f32>) -> f32 {
  let cell = floor(position);
  var blend = fract(position);
  blend = blend * blend * (3.0 - 2.0 * blend);
  let low = mix(
    mix(wetCellHash(cell), wetCellHash(cell + vec3<f32>(1.0, 0.0, 0.0)), blend.x),
    mix(wetCellHash(cell + vec3<f32>(0.0, 1.0, 0.0)), wetCellHash(cell + vec3<f32>(1.0, 1.0, 0.0)), blend.x),
    blend.y,
  );
  let high = mix(
    mix(wetCellHash(cell + vec3<f32>(0.0, 0.0, 1.0)), wetCellHash(cell + vec3<f32>(1.0, 0.0, 1.0)), blend.x),
    mix(wetCellHash(cell + vec3<f32>(0.0, 1.0, 1.0)), wetCellHash(cell + vec3<f32>(1.0, 1.0, 1.0)), blend.x),
    blend.y,
  );
  return mix(low, high, blend.z);
}

`;

const WETNESS_FUNCTIONS_WGSL = WEAR_NOISE_WGSL + `
// Road aggregate of three stone sizes on rotated lattices (wetStone in src/wetness-shader.js); heights centre on 0.5.
fn wetStone(position: vec3<f32>, fades: vec3<f32>) -> f32 {
  var height = 0.5;
  if (fades.x > 0.0) {
    height += 0.35 * (wetNoise(vec3<f32>(position.x * 0.8 - position.z * 0.6, position.y, position.x * 0.6 + position.z * 0.8) * 30.0) - 0.5) * fades.x;
  }
  if (fades.y > 0.0) {
    height += 0.45 * (wetNoise(vec3<f32>(position.x * 0.485 - position.z * 0.875, position.y, position.x * 0.875 + position.z * 0.485) * 70.0 + vec3<f32>(11.0)) - 0.5) * fades.y;
  }
  if (fades.z > 0.0) {
    height += 0.6 * (wetNoise(vec3<f32>(position.x * 0.96 + position.z * 0.28, position.y, position.z * 0.96 - position.x * 0.28) * 160.0 + vec3<f32>(23.0)) - 0.5) * fades.z;
  }
  return height;
}
`;

// The pixel footprint needs derivatives, which WGSL allows only before the unlit early return.
const WETNESS_FOOTPRINT_WGSL = `  let wetPixelSize = sqrt(length(dpdx(input.worldPosition)) * length(dpdy(input.worldPosition)));
`;

// A road with a UV colour map (not box mapped) takes its stone heights from the map's tone against its mean, as on WebGL2.
function stoneHeightWgsl({ hasBaseMap, height }) {
  const procedural = `stoneHeight = wetStone(input.worldPosition, stoneFades);
      stoneSlopeU = (wetStone(input.worldPosition + groundTangent * 0.003, stoneFades) - stoneHeight) / 0.003;
      stoneSlopeV = (wetStone(input.worldPosition + groundBitangent * 0.003, stoneFades) - stoneHeight) / 0.003;`;
  if (!hasBaseMap) return `    {
      ${procedural}
    }
`;
  const meanUv = height ? 'shiftedUv' : 'input.textureUv';
  return `    if (hasBaseMapFlag && mapParameters.box.x <= 0.0) {
      scannedRoad = 1.0;
      let scanTone = dot(sampledBase.rgb, ${LUMINANCE});
      let scanMeanTone = dot(textureSampleLevel(baseMap, baseSampler, ${meanUv}, 10.0).rgb, ${LUMINANCE});
      stoneHeight = clamp(0.5 + 0.8 * (scanTone / max(scanMeanTone, 0.0001) - 1.0), 0.0, 1.0);
    } else {
      ${procedural}
    }
`;
}

// The worldSurface slot of src/wetness-shader.js with no standing water: soaked porous surfaces darken and gloss, ground-facing
// rough ones show the road grit, and the porous road shades its own ambient light (wetCavity, multiplied into the occlusion).
function wetnessSurfaceWgsl(options) {
  return `  var wetCavity = 1.0;
  let wetResponse = frame.environmentBounce.w;
  let wetSkipped = (tag > 2.5 && tag < 3.5) || (tag > 7.5 && tag < 9.5);
  if (!wetSkipped && wetResponse > 0.0) {
    let wetSoak = wetResponse * wetResponse;
    let paintGuard = mix(1.0, 0.15, smoothstep(0.35, 0.65, max(color.r, max(color.g, color.b))));
    let wetPorosity = wetResponse * (1.0 - metallic) * mix(0.35, 1.0, roughness) * paintGuard;
    var wetGloss = wetSoak * (1.0 - metallic) * mix(0.5, 1.0, paintGuard);
    let gritGround = smoothstep(0.85, 0.92, geometricNormal.y) * smoothstep(0.55, 0.65, roughness) * smoothstep(0.5, 0.9, paintGuard) * (1.0 - metallic);
    let wetGroundFacing = smoothstep(0.85, 0.92, geometricNormal.y) * (1.0 - metallic);
    let stoneFades = vec3<f32>(1.0) - vec3<f32>(smoothstep(0.009, 0.03, wetPixelSize), smoothstep(0.0055, 0.016, wetPixelSize), smoothstep(0.0018, 0.0049, wetPixelSize));
    let grainFade = stoneFades.x;
    let wallGrainFade = 1.0 - smoothstep(0.006, 0.03, wetPixelSize);
    let wetGrit = wetResponse * sqrt(wetResponse);
    var scannedRoad = 0.0;
    var stoneHeight = 0.5;
    var stoneSlopeU = 0.0;
    var stoneSlopeV = 0.0;
    let groundTangent = normalize(cross(geometricNormal, select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(geometricNormal.y) < 0.99)));
    let groundBitangent = cross(geometricNormal, groundTangent);
${stoneHeightWgsl(options)}    let stoneTop = smoothstep(0.44, 0.60, stoneHeight);
    var wetGrain = 0.0;
    if (gritGround < 0.999) {
      wetGrain = 0.7 * (wetNoise(input.worldPosition * 38.0) - 0.5) * wallGrainFade;
    }
    let wetPosition = input.worldPosition;
    var wetPatch = 0.6 * (wetNoise(vec3<f32>(wetPosition.x * 0.9 + 4.1, 6.3, wetPosition.z * 0.9 - 2.7)) - 0.5) + 0.4 * (wetNoise(vec3<f32>(wetPosition.x * 5.5, 8.1, wetPosition.z * 5.5 + 13.0)) - 0.5);
    wetPatch *= (1.0 - smoothstep(0.05, 0.2, wetPixelSize)) * wetGroundFacing;
    let patchyPorosity = clamp(wetPorosity * (1.0 + 0.9 * wetPatch), 0.0, 1.0);
    wetGloss = clamp(wetGloss * (1.0 + 0.6 * wetPatch), 0.0, 1.0);
    color *= 1.0 - 0.6 * patchyPorosity;
    color *= 1.0 + 1.0 * (stoneHeight - 0.5) * wetGrit * gritGround * (1.0 - scannedRoad);
    let soakedRoughness = mix(roughness, roughness * ${SOAKED_ROAD_ROUGHNESS_SCALE.toFixed(2)}, wetGloss);
    let softRoughness = mix(roughness, mix(0.58, 0.46, wetSoak), wetGloss) + wetGrain * 0.14 * wetGloss;
    var stoneRoughness = soakedRoughness * mix(1.0, 0.72, stoneTop * wetGloss * grainFade);
    stoneRoughness = sqrt(stoneRoughness * stoneRoughness + ((1.0 - stoneFades.x) * 0.015 + (1.0 - stoneFades.y) * 0.02 + (1.0 - stoneFades.z) * 0.03) * wetGloss);
    roughness = clamp(mix(softRoughness, stoneRoughness, gritGround), 0.075, 1.0);
    let grazingShare = smoothstep(0.06, 0.4, dot(geometricNormal, viewDirection));
    let stoneTilt = clamp(vec2<f32>(stoneSlopeU, stoneSlopeV) * 0.003, vec2<f32>(-0.35), vec2<f32>(0.35)) * wetGrit * gritGround * mix(0.15, 1.0, grazingShare);
    roughness = sqrt(roughness * roughness + 0.045 * (1.0 - grazingShare) * gritGround * wetGloss);
    normal = normalize(normal - groundTangent * stoneTilt.x - groundBitangent * stoneTilt.y);
    let wetLuminance = dot(color, ${LUMINANCE});
    color = mix(vec3<f32>(wetLuminance), color, mix(1.0, 1.2, wetPorosity * gritGround));
    wetCavity = 1.0 - 0.4 * wetPorosity;
  }
`;
}

/**
 * The WGSL a wet frame splices into createWebGpuOpaqueShader: module functions, the footprint read before the early return, the
 * surface change after the specular anti-aliasing (where WebGL2 runs its worldSurface slot) and the cavity term of the occlusion.
 */
export const WEBGPU_WETNESS_SHADER = Object.freeze({
  functions: WETNESS_FUNCTIONS_WGSL,
  footprint: WETNESS_FOOTPRINT_WGSL,
  surface: wetnessSurfaceWgsl,
  occlusion: '  occlusion *= wetCavity;\n',
});
