import { MINIMUM_BLUR_LEVEL } from './transmission-blur.js';
import { GLASS_RAYS_WGSL } from './flush-glass-rays.js';
import {
  MATERIAL_MAP_NORMAL_WGSL, MATERIAL_MAP_OCCLUSION_WGSL, MATERIAL_MAP_ROUGHNESS_WGSL, MATERIAL_MAP_SAMPLES_WGSL,
  SECOND_UV_SAMPLES_WGSL, normalUvWgsl,
} from './glaze-webgpu-material-map-wgsl.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { gpuTextureUsageFlags } from './glaze-webgpu-resources.js';
import { MARCH_STEPS, REFINE_STEPS, MARCH_REACH_PER_THICKNESS } from './glass-depth-march.js';
import { BACK_REACH_PER_THICKNESS } from './glass-back-face.js';
import { BODY_REACH_PER_THICKNESS, SCENE_REACH_PER_THICKNESS, SPHERE_SLAB_BLEND_BAND } from './glass-ball-lens.js';

// The exit texture holds one slice per instance. A nested shell cannot claim another shell's
// exit, even if the two front faces share a draw. UVs here start at the top left.
const OPTICS = `
@group(3) @binding(4) var solidDepth: texture_depth_multisampled_2d;
@group(3) @binding(5) var glassExits: texture_2d_array<f32>;

@fragment
fn exitSurface(input: VertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(normalize(input.worldNormal), input.clipPosition.z);
}

fn projectRay(point: vec3<f32>) -> vec3<f32> {
  let clip = frame.viewProjection * vec4<f32>(point, 1.0);
  if (clip.w <= 0.0) { return vec3<f32>(-1.0); }
  return clip.xyz / clip.w * vec3<f32>(0.5, -0.5, 0.5) + vec3<f32>(0.5);
}

fn sampleDepth(uv: vec2<f32>, slice: i32) -> f32 {
  let pixel = vec2<i32>(uv * vec2<f32>(textureDimensions(solidDepth)));
  if (slice < 0) { return textureLoad(solidDepth, pixel, 0); }
  return textureLoad(glassExits, pixel, slice, 0).w;
}

fn foregroundOccluder(previousDepth: f32, currentDepth: f32, storedDepth: f32) -> bool {
  let nearestDepth = min(previousDepth, currentDepth);
  let tolerance = max(abs(previousDepth - currentDepth) * 2.0, (1.0 - nearestDepth) * 0.04);
  return storedDepth < nearestDepth - tolerance;
}

// Same quadratic spacing and bisection as marchDepthTexture in glass-depth-march.js.
// Skip foreground occluders when marching solidDepth (slice < 0) so objects in front
// of the refracted ray never hijack the background lookup.
// Return uv, hit status (0 off screen, 0.5 miss, 1 hit), and travelled distance.
fn march(origin: vec3<f32>, direction: vec3<f32>, reach: f32, slice: i32) -> vec4<f32> {
  var last = vec4<f32>(0.0);
  var previousDistance = 0.0;
  let originPoint = projectRay(origin);
  var hasPrevious = originPoint.z >= 0.0;
  var previousDepth = originPoint.z;
  for (var i = 1; i <= ${MARCH_STEPS}; i++) {
    let t = f32(i) / ${MARCH_STEPS}.0;
    var end = reach * t * t;
    let point = projectRay(origin + direction * end);
    if (any(point.xy < vec2<f32>(0.0)) || any(point.xy >= vec2<f32>(1.0))) { break; }
    let stored = sampleDepth(point.xy, slice);
    let behind = point.z > stored;
    if (behind) {
      if (slice < 0 && hasPrevious && foregroundOccluder(previousDepth, point.z, stored)) {
        previousDistance = end;
        previousDepth = point.z;
        continue;
      }
      var start = previousDistance;
      var hit = point.xy;
      var hitDepth = point.z;
      var hitStored = stored;
      for (var j = 0; j < ${REFINE_STEPS}; j++) {
        let mid = (start + end) * 0.5;
        let samplePoint = projectRay(origin + direction * mid);
        let midStored = sampleDepth(samplePoint.xy, slice);
        if (samplePoint.z > midStored) {
          end = mid;
          hit = samplePoint.xy;
          hitDepth = samplePoint.z;
          hitStored = midStored;
        } else {
          start = mid;
        }
      }
      if (slice < 0 && hasPrevious && foregroundOccluder(previousDepth, hitDepth, hitStored)) {
        previousDistance = end;
        previousDepth = point.z;
        continue;
      }
      return vec4<f32>(hit, 1.0, end);
    }
    previousDistance = end;
    previousDepth = point.z;
    hasPrevious = true;
    last = vec4<f32>(point.xy, 0.5, end);
  }
  return last;
}

override directBall: bool = false;
fn transmittedUv(input: VertexOutput, normal: vec3<f32>, view: vec3<f32>, thickness: f32, ior: f32, blur: f32, volumeTint: ptr<function, vec3<f32>>, outside: ptr<function, vec4<f32>>) -> vec2<f32> {
  let size = vec2<f32>(textureDimensions(solidDepth));
  let screen = input.clipPosition.xy / size;
  let position = input.worldPosition;
  let curvature = length(fwidth(position)) / max(length(fwidth(normal)), 0.00001);
  if (thickness <= 0.0) { return screen; }
  let slice = i32(input.instanceId);
  var inside = refract(-view, normal, 1.0 / ior);
  if (dot(inside, inside) < 0.5) { inside = -view; }
  let back = march(position, inside, thickness * ${BACK_REACH_PER_THICKNESS}, slice);
  var origin = position + back.w * inside;
  var direction = vec3<f32>(0.0);
  if (back.z > 0.75) {
    let outward = textureLoad(glassExits, vec2<i32>(back.xy * size), slice, 0).xyz;
    if (dot(outward, outward) > 0.5) { direction = refract(inside, -normalize(outward), ior); }
  }
  // A missing exit (an open sheet or a ray outside the viewport) uses the same curved
  // lens to flat slab transition as the liquid shader.
  if (dot(direction, direction) < 0.5) {
    let radius = clamp(curvature, thickness * 0.5, thickness * 1000.0);
    let cosine = max(-dot(inside, normal), 0.001);
    let chord = 2.0 * radius * cosine;
    let slab = thickness / cosine;
    var weight = smoothstep(1.0, 1.0 + ${SPHERE_SLAB_BLEND_BAND}, chord / slab);
    if (textureLoad(glassExits, vec2<i32>(input.clipPosition.xy), slice, 0).w < 1.0) {
      let reach = thickness * ${BODY_REACH_PER_THICKNESS}.0;
      let body = march(position, -normal, reach, slice);
      weight = max(weight, 1.0 - smoothstep(0.15, 0.30, radius / select(reach, body.w, body.z > 0.75)));
    }
    var curved = refract(inside, -normalize(inside * chord + normal * radius), ior);
    var flat = refract(inside, normal, ior);
    if (dot(curved, curved) < 0.5) { curved = inside; }
    if (dot(flat, flat) < 0.5) { flat = inside; }
    origin = position + inside * mix(chord, slab, weight);
    direction = mix(curved, flat, weight);
  }
  direction = normalize(direction);
  let primary = directBall && blur < ${MINIMUM_BLUR_LEVEL} && rayTree[2].z > 0.0 && frame.hdrAndEnvironment.y > 0.5;
  var hit = vec4<f32>(0.0);
  if (!primary) { hit = march(origin, direction, thickness * ${MARCH_REACH_PER_THICKNESS}.0, -1); }
  if (hit.z < 0.75) {
    let result = traceGlass(origin, direction, primary);
    *outside = result;
    if (result.w < 0.0) { return result.xy; }
  }
  if (hit.z > 0.25) { return hit.xy; }
  let projected = projectRay(origin + direction * thickness * ${SCENE_REACH_PER_THICKNESS});
  return select(projected.xy, screen, projected.z < 0.0);
}
`;

function texturedGlass(source, secondUv) {
  const samples = secondUv ? SECOND_UV_SAMPLES_WGSL : MATERIAL_MAP_SAMPLES_WGSL;
  return source
    .replace('  let instance =', samples + '  let instance =')
    .replace('  let facing =', '  let geometricNormal = normal;\n' + normalUvWgsl(MATERIAL_MAP_NORMAL_WGSL, secondUv) +
      '  var occlusion = 1.0;\n' + MATERIAL_MAP_OCCLUSION_WGSL + '  let facing =')
    .replace('let color = instance.colorAndMetallic.rgb;', 'let color = instance.colorAndMetallic.rgb * select(vec3<f32>(1.0), sampledBase.rgb, instance.emissiveAndBaseMap.w > 0.5);')
    .replace('let roughness = clamp(instance', 'var roughness = clamp(instance')
    .replace('let metallic = instance.colorAndMetallic.w;', 'var metallic = instance.colorAndMetallic.w;\n' + MATERIAL_MAP_ROUGHNESS_WGSL)
    .replace('coverage * (glassAmbientLight(normal)', 'coverage * (occlusion * glassAmbientLight(normal)')
    .replace('surfaceLight += instance.emissiveAndBaseMap.rgb', 'surfaceLight += select(vec3<f32>(1.0), emissiveSample.rgb, mapParameters.flags.w > 0.5) * instance.emissiveAndBaseMap.rgb');
}

// Under memory pressure use the actual shell rather than a screen-size
// back-face image per instance. The same BVH serves secondary rays.
function compactOptics(source) {
  return source.replace(/@group\(3\) @binding\(5\).*;/, '')
    .replace('return textureLoad(glassExits, pixel, slice, 0).w;', 'return 1.0;')
    .replace(/  let back = march[\s\S]*?  \/\/ A missing exit/, `  let sphere = rayTree[3];
  var origin = position;
  var direction = vec3<f32>(0.0);
  if (directBall && rayTree[2].w > 0.0) {
    let path = throughVolumes(position, view, normal, i32(glass.extra.x) + i32(input.instanceId));
    origin = path.origin;
    direction = path.direction;
    *volumeTint = path.tint;
  } else if (sphere.w > 0.0) {
    let delta = position - sphere.xyz;
    let along = dot(delta, view);
    let height = sqrt(max(0.0, along * along + sphere.w * sphere.w - dot(delta, delta)));
    let entry = delta + (height - along) * view;
    inside = refract(-view, normalize(entry), 1.0 / ior);
    let exitPoint = entry - 2.0 * dot(entry, inside) * inside;
    *volumeTint = pow(clamp(glass.tint.rgb, vec3<f32>(0.001), vec3<f32>(1.0)), vec3<f32>(length(exitPoint - entry) / glass.state.w));
    origin = sphere.xyz + exitPoint;
    direction = refract(inside, -normalize(exitPoint), ior);
  } else {
    let shell = u32(glass.extra.x) + input.instanceId;
    let back = closestGlassHit(position, inside, false, shell, false);
    if (back.x > 0.0) {
      origin += back.w * inside;
      let i = u32(back.x);
      let ab = rayTree[i + 1u].xyz - rayTree[i].xyz;
      let ac = rayTree[i + 2u].xyz - rayTree[i].xyz;
      let face = normalize(cross(ab, ac));
      direction = refract(inside, faceForward(face, inside, face), ior);
    }
  }
  // A missing exit`)
    .replace(/    if \(textureLoad\(glassExits[\s\S]*?    }\n/, '');
}

function reversedOptics(source) {
  return source
    .replace('let clip = frame.viewProjection * vec4<f32>(point, 1.0);', 'let clip = frame.viewProjection * vec4<f32>(point - frame.eyeAndExposure.xyz, 1.0);')
    .replace('return clip.xyz / clip.w * vec3<f32>(0.5, -0.5, 0.5) + vec3<f32>(0.5);', 'return vec3<f32>(clip.x / clip.w * 0.5 + 0.5, clip.y / clip.w * -0.5 + 0.5, clip.z / clip.w);')
    .replace('let behind = point.z > stored;', 'let behind = point.z < stored;')
    .replace('if (samplePoint.z > midStored) {', 'if (samplePoint.z < midStored) {')
    .replace(
      `fn foregroundOccluder(previousDepth: f32, currentDepth: f32, storedDepth: f32) -> bool {
  let nearestDepth = min(previousDepth, currentDepth);
  let tolerance = max(abs(previousDepth - currentDepth) * 2.0, (1.0 - nearestDepth) * 0.04);
  return storedDepth < nearestDepth - tolerance;
}`,
      `fn foregroundOccluder(previousDepth: f32, currentDepth: f32, storedDepth: f32) -> bool {
  let nearestDepth = max(previousDepth, currentDepth);
  let tolerance = max(abs(previousDepth - currentDepth) * 2.0, nearestDepth * 0.04);
  return storedDepth > nearestDepth + tolerance;
}`,
    )
    .replace('return 1.0;', 'return 0.0;')
    .replace('textureLoad(glassExits, vec2<i32>(input.clipPosition.xy), slice, 0).w < 1.0', 'textureLoad(glassExits, vec2<i32>(input.clipPosition.xy), slice, 0).w > 0.0');
}

export function refractiveShader(source, volume, mapped, clipped, compact = false, secondUv = false, reversedDepth = false) {
  let optics = compact ? compactOptics(OPTICS) : OPTICS;
  if (reversedDepth) optics = reversedOptics(optics);
  if (clipped) {
    const clip = '  discardClipped(input.worldPosition);\n';
    source = source.replace('  let instance =', clip + '  let instance =');
    optics = optics.replace('  return vec4<f32>(normalize(input.worldNormal)', clip + '  return vec4<f32>(normalize(input.worldNormal)');
  }
  if (mapped) source = texturedGlass(source, secondUv);
  const thickness = volume ? `glass.state.z * (length(instance.modelMatrix[0].xyz) + length(instance.modelMatrix[1].xyz) + length(instance.modelMatrix[2].xyz)) / 3.0` : '0.0';
  const uv = volume ? 'transmittedUv(input, normal, viewDirection, thickness, indexOfRefraction, blur, &volumeTint, &outside)' : 'input.clipPosition.xy / sceneSize';
  return (volume ? optics + GLASS_RAYS_WGSL : '') + source.replace(/  let thickness = glass.state.z;[\s\S]+?  let absorption =/, `  let thickness = ${thickness};
  var volumeTint = vec3<f32>(-1.0);
  var outside = vec4<f32>(0.0);
  let blur = log2(max(sceneSize.x, sceneSize.y)) * roughness * roughness * clamp((indexOfRefraction - 1.0) * 2.0, 0.0, 1.0);
  let uv = clamp(${uv}, vec2<f32>(0.001), vec2<f32>(0.999));
  let behind = select(textureSampleLevel(glassSceneColor, glassSceneSampler, uv, blur).rgb, outside.rgb, outside.w > 0.0);
  let absorption =`).replace('let transmittance = color * absorption;', 'let transmittance = color * select(absorption, volumeTint, volumeTint.x >= 0.0);');
}

export class WebGpuGlassExits {
  constructor(renderer) {
    const { device, canvas: { width, height } } = renderer;
    this.device = device;
    this.size = [width, height];
    const usage = gpuTextureUsageFlags();
    this.depth = device.createTexture({ size: this.size, format: 'depth32float', usage: usage.RENDER_ATTACHMENT });
    this.depthView = this.depth.createView();
    this.targets = new Map();
  }

  draw(encoder, renderer, batch, pipeline) {
    let target = this.targets.get(batch);
    if (!target) {
      const usage = gpuTextureUsageFlags();
      const texture = this.device.createTexture({
        size: [...this.size, batch.instanceCount], format: 'rgba32float', usage: usage.TEXTURE_BINDING | usage.RENDER_ATTACHMENT,
      });
      const slices = batch.parts.map((_, baseArrayLayer) => texture.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 }));
      target = { texture, slices, view: texture.createView({ dimension: '2d-array' }) };
      this.targets.set(batch, target);
    }
    const reversed = Boolean(renderer.reversedDepth);
    for (const [index, view] of target.slices.entries()) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view, loadOp: 'clear', clearValue: reversed ? [0, 0, 0, 0] : [0, 0, 0, 1], storeOp: 'store' }],
        depthStencilAttachment: { view: this.depthView, depthLoadOp: 'clear', depthClearValue: reversed ? 0 : 1, depthStoreOp: 'discard' },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, batch.probeData ? renderer.probeFrameBindGroups.get(batch.probeData) : renderer.frameBindGroup);
      pass.setBindGroup(1, batch.identityInstanceBindGroup);
      pass.setBindGroup(2, batch.materialBindGroup);
      drawIndexedGeometry(pass, batch, 1, index, litVertexStreams(batch));
      pass.end();
    }
    return target.view;
  }

  dispose() {
    this.depth.destroy();
    for (const target of this.targets.values()) target.texture.destroy();
  }
}

export function glassMipChain(device, texture, sampler) {
  if (texture.mipLevelCount === 1) return null;
  const module = device.createShaderModule({ code: FULLSCREEN_TRIANGLE_WGSL + `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment
fn downsample(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  return textureSampleLevel(source, linearSampler, input.textureCoordinate, 0.0);
}` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto', vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'downsample', targets: [{ format: texture.format }] },
  });
  const levels = Array.from({ length: texture.mipLevelCount }, (_, baseMipLevel) => texture.createView({ baseMipLevel, mipLevelCount: 1 }));
  const groups = levels.slice(0, -1).map(resource => device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource }, { binding: 1, resource: sampler }],
  }));
  return encoder => {
    for (const [index, group] of groups.entries()) {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: levels[index + 1], loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
  };
}
