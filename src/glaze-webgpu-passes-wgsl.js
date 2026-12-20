// WGSL splices for built-in render passes on WebGPU (#4364), mirroring src/shaders.js (raw passes 1..5) and
// src/lighting-pass-shader.js (lighting and auxiliary passes 6..21). Beauty shaders receive `pass: null` and compile
// with zero pass branches or bindings.
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';

export const PASS_FRAME_UNIFORM_BINDING = 13;
export const PASS_DELTAS_STORAGE_BINDING = 14;
export const PASS_BATCH_META_BINDING = 4;
export const PASS_BATCH_AOV_BINDING = 5;

// modeAndParams (4), currentViewProjection (16), previousViewProjection (16), volumeParams (4), volumeColor (4).
export const PASS_FRAME_UNIFORM_FLOATS = 44;

const PASS_FRAME_BINDINGS_WGSL = `struct PassFrameUniforms {
  modeAndParams: vec4<f32>,
  currentViewProjection: mat4x4<f32>,
  previousViewProjection: mat4x4<f32>,
  volumeParams: vec4<f32>,
  volumeColor: vec4<f32>,
};
@group(0) @binding(${PASS_FRAME_UNIFORM_BINDING}) var<uniform> passFrame: PassFrameUniforms;
@group(0) @binding(${PASS_DELTAS_STORAGE_BINDING}) var<storage, read> passDeltas: array<mat4x4<f32>>;
`;

const PASS_INSTANCE_BINDINGS_WGSL = `@group(1) @binding(${PASS_BATCH_META_BINDING}) var<storage, read> passBatchMeta: array<vec4<f32>>;
@group(1) @binding(${PASS_BATCH_AOV_BINDING}) var<storage, read> passBatchAov: array<vec4<f32>>;
`;

const PASS_CRYPTO_HASH_WGSL = `fn cryptoHash(id: f32) -> f32 {
  var hash = u32(id + 0.5) * 0x9e3779b9u;
  hash ^= hash >> 16u;
  hash *= 0x85ebca6bu;
  hash ^= hash >> 13u;
  return f32((hash % 255u) + 1u) / 255.0;
}
`;

// In objectId (5) and cryptomatte (17) passes, blended batches act as cutouts at half alpha (idPassBatch in src/renderer.js).
const ID_BLEND_CUTOUT_RAW = `      if (passFrame.modeAndParams.x > 4.5 && alphaMode < 2.5) {
        if (rawAlpha < 0.5) {
          discard;
        }
        alpha = 1.0;
      } else {
        alpha = rawAlpha;
      }`;

const ID_BLEND_CUTOUT_LIT = `      if (passFrame.modeAndParams.x > 16.5 && passFrame.modeAndParams.x < 17.5 && alphaMode < 2.5) {
        if (rawAlpha < 0.5) {
          discard;
        }
        alpha = 1.0;
      } else {
        alpha = rawAlpha;
      }`;

const RAW_PASS_BRANCH_WGSL = `  let passMode = passFrame.modeAndParams.x;
  if (passMode > 0.5) {
    if (passMode < 1.5) {
      return vec4<f32>(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
    }
    if (passMode < 2.5) {
      return vec4<f32>(normal * 0.5 + 0.5, 1.0);
    }
    if (passMode < 3.5) {
      return vec4<f32>(emission, 1.0);
    }
    if (passMode < 4.5) {
      let steps = floor(clamp(length(input.worldPosition - eye) / passFrame.modeAndParams.y, 0.0, 1.0) * 65535.0 + 0.5);
      let high = floor(steps / 256.0);
      return vec4<f32>(vec3<f32>(high, steps - high * 256.0, 0.0) / 255.0, 1.0);
    }
    let identifier = passBatchMeta[input.instanceId].x;
    let high = floor(identifier / 65536.0);
    let middle = floor((identifier - high * 65536.0) / 256.0);
    return vec4<f32>(vec3<f32>(identifier - high * 65536.0 - middle * 256.0, middle, high) / 255.0, 1.0);
  }
`;

const LIGHTING_SURFACE_WGSL = `  if (passFrame.modeAndParams.x > 20.5) {
    color = vec3<f32>(1.0);
    metallic = 0.0;
  }
`;

const SHADOW_PASS_NEEDS_VISIBILITY_WGSL = ' || (passFrame.modeAndParams.x > 7.5 && passFrame.modeAndParams.x < 8.5)';

const ENV_LIGHT_DECL_WGSL = '  var environmentLight = vec3<f32>(0.0);\n';

const ENV_LIGHT_IBL_WGSL = `    environmentLight = environmentLighting(
      normal,
      baseReflectance,
      reflected,
      color,
      metallic,
      roughness,
      grazingReflectance,
      occlusion,
      ambientIntensity,
      brdfLookup,
      directSpecularGain,
    ).radiance;
`;

const ENV_LIGHT_STUDIO_WGSL = `    let surroundingsDiffuse = color * (1.0 - metallic) * mix(vec3<f32>(0.16, 0.20, 0.22), vec3<f32>(0.19, 0.25, 0.30) * max(daylight, 0.08), worldMode) * (0.45 + 0.55 * max(normal.y, 0.0)) * occlusion * ambientIntensity;
    radiance += surroundingsDiffuse;
    environmentLight = surroundingsSpecular + surroundingsDiffuse;
`;

const LIT_PASS_WORLD_FINAL_WGSL = `  if (tag > 1.5 && tag < 2.5) {
    let floorContact = 1.0 - 0.45 * exp(-dot(input.worldPosition.xz, input.worldPosition.xz) * 1.4);
    radiance = vec3<f32>(0.034, 0.041, 0.046) * (0.4 + visibility * 0.6) * floorContact;
    let floorFog = 1.0 - exp(-length(input.worldPosition.xz) * 0.05);
    radiance = mix(radiance, vec3<f32>(0.018, 0.022, 0.026), floorFog);
  }
  let passMode = passFrame.modeAndParams.x;
  if (passMode > 5.5) {
    let passFloatOutput = passFrame.modeAndParams.z;
    let passMeta = passBatchMeta[input.instanceId];
    let passAov = passBatchAov[input.instanceId];
    let mist = 1.0 - exp(-max(length(input.worldPosition - eye) - frame.fillColor1.w, 0.0) * frame.fogAndFloor.w);
    let currentClip = passFrame.currentViewProjection * vec4<f32>(input.worldPosition, 1.0);
    let currentScreen = currentClip.xy / max(currentClip.w, 1e-6) * 0.5 + 0.5;
    let objectIdSlot = u32(passMeta.x + 0.5);
    let deltaSlot = select(0u, objectIdSlot, objectIdSlot < arrayLength(&passDeltas));
    let prevClip = passFrame.previousViewProjection * (passDeltas[deltaSlot] * vec4<f32>(input.worldPosition, 1.0));
    let prevScreen = select(currentScreen, prevClip.xy / prevClip.w * 0.5 + 0.5, prevClip.w > 0.0);
    let velocity = currentScreen - prevScreen;
    let uvCoord = max(input.textureUv, vec2<f32>(0.0));
    let hasAux = select(passMeta.z, passAov.w, passMode < 16.0);
    let auxSample = select(vec4<f32>(1.0), emissiveSample, hasAux > 0.5);
    let passReflectance = fresnel(max(dot(normal, viewDirection), 0.0), baseReflectance, grazingReflectance);
    var passValue = (radiance - blendSpecular - emission) * exposure;
    if (passMode < 6.5) {
      passValue = (radiance - blendSpecular - emission) * exposure;
    } else if (passMode < 7.5) {
      passValue = blendSpecular * exposure;
    } else if (passMode < 8.5) {
      passValue = vec3<f32>(visibility);
    } else if (passMode < 9.5) {
      passValue = vec3<f32>(occlusion);
    } else if (passMode < 10.5) {
      passValue = vec3<f32>(mist);
    } else if (passMode < 11.5) {
      passValue = select(clamp(input.worldPosition / passFrame.modeAndParams.y * 0.5 + 0.5, vec3<f32>(0.0), vec3<f32>(1.0)), input.worldPosition, passFloatOutput > 0.5);
    } else if (passMode < 12.5) {
      passValue = select(vec3<f32>(clamp(velocity * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0), vec3<f32>(velocity, 0.0), passFloatOutput > 0.5);
    } else if (passMode < 13.5) {
      passValue = select(vec3<f32>(clamp(fract(uvCoord), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0), vec3<f32>(uvCoord, 0.0), passFloatOutput > 0.5);
    } else if (passMode < 14.5) {
      passValue = (vec3<f32>(1.0) - passReflectance) * passMeta.w * auxSample.r * ((radiance - blendSpecular - emission) + color * ambientIntensity * 0.5) * exposure;
    } else if (passMode < 15.5) {
      passValue = passFrame.volumeColor.xyz * (1.0 - exp(-max(length(input.worldPosition - eye) - passFrame.volumeParams.x, 0.0) * passFrame.volumeParams.y)) * exposure;
    } else if (passMode < 16.5) {
      passValue = environmentLight * exposure;
    } else if (passMode < 17.5) {
      passValue = vec3<f32>(cryptoHash(passMeta.x), cryptoHash(passMeta.y), 1.0);
    } else if (passMode < 18.5) {
      passValue = passAov.xyz * auxSample.rgb;
    } else if (passMode < 19.5) {
      passValue = vec3<f32>(roughness);
    } else if (passMode < 20.5) {
      passValue = vec3<f32>(metallic);
    }
    return vec4<f32>(passValue, 1.0);
  }
`;

/** WGSL parts spliced into `createWebGpuOpaqueShader` for a `'raw'` (modes 1..5) or `'lit'` (modes 6..21) render pass. */
export function passShaderParts(passKind) {
  if (passKind === 'raw') {
    return {
      kind: 'raw',
      frameBindings: PASS_FRAME_BINDINGS_WGSL,
      instanceBindings: PASS_INSTANCE_BINDINGS_WGSL,
      helperFunctions: '',
      idBlendCutout: ID_BLEND_CUTOUT_RAW,
      rawBranch: RAW_PASS_BRANCH_WGSL,
      lightingSurface: '',
      shadowNeedsVisibility: '',
      envLightDecl: '',
      envLightIbl: '',
      envLightStudio: '',
      worldFinal: '',
    };
  }
  if (passKind === 'lit') {
    return {
      kind: 'lit',
      frameBindings: PASS_FRAME_BINDINGS_WGSL,
      instanceBindings: PASS_INSTANCE_BINDINGS_WGSL,
      helperFunctions: PASS_CRYPTO_HASH_WGSL,
      idBlendCutout: ID_BLEND_CUTOUT_LIT,
      rawBranch: '',
      lightingSurface: LIGHTING_SURFACE_WGSL,
      shadowNeedsVisibility: SHADOW_PASS_NEEDS_VISIBILITY_WGSL,
      envLightDecl: ENV_LIGHT_DECL_WGSL,
      envLightIbl: ENV_LIGHT_IBL_WGSL,
      envLightStudio: ENV_LIGHT_STUDIO_WGSL,
      worldFinal: LIT_PASS_WORLD_FINAL_WGSL,
    };
  }
  return null;
}

/** Byte-for-byte fullscreen copy from a render pass texture to the canvas swap chain, matching `passCopyFragment`. */
export const PASS_COPY_WGSL = `@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
${FULLSCREEN_TRIANGLE_WGSL}
@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let pixel = vec2<i32>(input.clipPosition.xy);
  return vec4<f32>(textureLoad(sourceTexture, pixel, 0).rgb, 1.0);
}`;
