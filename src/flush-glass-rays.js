import { rayAxes, rayHelpers, rayTriangle, volumeShader } from './flush-volume-shader.js';

// A lone ball can trace straight to opaque geometry. A negative w returns
// its visible UV, positive w returns radiance for a hidden hit or the sky.
// Layered glass keeps the composited picture unless the hit is off screen.
export const GLASS_RAYS_WGSL = `
@group(3) @binding(7) var<storage, read> rayTree: array<vec4<f32>>;
${rayHelpers(true)}
fn closestGlassHit(origin: vec3<f32>, direction: vec3<f32>, shadow: bool, onlyShell: u32, outgoing: bool) -> vec4<f32> {
  var nearest = 1e30;
  var hit = vec4<f32>(0.0);
  let inverseRay = 1.0 / select(direction, vec3<f32>(1e-12), abs(direction) < vec3<f32>(1e-12));
  var index = 1u;
  var count = u32(select(rayTree[0].x, rayTree[2].z - 1.0, outgoing));
  if (onlyShell == 0xffffffffu) { count = u32(rayTree[u32(rayTree[2].w)].z) - 1u; }
  ${rayAxes(true)}
  while (index <= count) {
    let offset = index * 4u;
    let a = rayTree[offset];
    let b = rayTree[offset + 1u];
    let leaf = rayTree[offset + 3u];
    index++;
    if (leaf.w > 0.0) {
      let low = (a.xyz - origin) * inverseRay;
      let high = (b.xyz - origin) * inverseRay;
      let near = min(low, high);
      let far = max(low, high);
      if (max(max(near.x, near.y), max(near.z, 0.0)) > min(min(far.x, far.y), min(far.z, nearest))) {
        index = u32(leaf.w);
      }
      continue;
    }
    let thirdVertex = rayTree[offset + 2u];
    ${rayTriangle(true)}
    let medium = rayTree[u32(rayTree[1].y) + u32(-leaf.w) - 1u];
    if ((onlyShell > 0u && onlyShell != 0xffffffffu && u32(medium.x) != onlyShell) || (shadow && medium.x > 0.0)) { continue; }
    let clipId = rayTree[u32(rayTree[0].y) + 3u * (u32(-leaf.w) - 1u)].z;
    if (shadow && clipId < 0.0) { continue; }
    if (abs(clipId) > 1.0) {
      let start = u32(rayTree[1].x + abs(clipId) - 2.0);
      var clipped = false;
      for (var i = 1u; i <= u32(rayTree[start].x); i++) {
        let plane = rayTree[start + i];
        clipped = clipped || dot(plane.xyz, origin + direction * t) + plane.w < 0.0;
      }
      if (clipped) { continue; }
    }
    nearest = t;
    hit = vec4<f32>(f32(offset), u, v, t);
    if (shadow) { return hit; }
  }
  return hit;
}

${volumeShader(true)}
fn traceGlass(start: vec3<f32>, incident: vec3<f32>, primary: bool) -> vec4<f32> {
  var origin = start;
  var direction = incident;
  var radiance = vec3<f32>(0.0);
  var throughput = vec3<f32>(1.0);
  let sun = normalize(frame.lightDirectionAndBias.xyz);
  var iors: array<f32, 12>;
  iors[0] = 1.0;
  var level = 0u;
  let budget = u32(rayTree[0].w);
  for (var bounce = 0u; bounce < budget + 6u; bounce++) {
    let hit = closestGlassHit(origin, direction, false, 0u, primary && bounce == 0u);
    if (hit.x == 0.0) {
      if (bounce == 0u && !primary) { return vec4<f32>(0.0); }
      radiance += throughput * glassEnvironmentColor(direction, 0.0);
      break;
    }
    let point = origin + hit.w * direction;
    if (bounce == 0u) {
      let uvz = projectRay(point);
      let uv = uvz.xy;
      if (all(uv >= vec2<f32>(0.0)) && all(uv < vec2<f32>(1.0))) {
        if (!primary) { return vec4<f32>(0.0); }
        let depth = textureLoad(solidDepth, vec2<i32>(uv * vec2<f32>(textureDimensions(solidDepth))), 0);
        if (abs(depth - uvz.z) < 0.0001) { return vec4<f32>(uv, 0.0, -1.0); }
      }
    }
    let offset = u32(hit.x);
    let a = rayTree[offset];
    let b = rayTree[offset + 1u];
    let thirdVertex = rayTree[offset + 2u];
    let leaf = rayTree[offset + 3u];
    let info = u32(rayTree[0].y) + 3u * (u32(-leaf.w) - 1u);
    let surface = rayTree[info];
    let mapping = rayTree[info + 1u];
    var albedo = leaf.rgb;
    if (mapping.x > 0.0) {
      let coords = rayTree[info + 2u];
      let uv = mapping.zw * (1.0 - hit.y - hit.z) + coords.xy * hit.y + coords.zw * hit.z;
      let pixel = vec2<u32>(fract(uv) * mapping.xy);
      albedo *= rayTree[u32(rayTree[0].z + surface.w) + pixel.y * u32(mapping.x) + pixel.x].rgb;
    }
    let face = normalize(cross(b.xyz - a.xyz, thirdVertex.xyz - a.xyz));
    let n = faceForward(face, direction, face);
    let materialIndex = u32(-leaf.w) - 1u;
    let medium = rayTree[u32(rayTree[1].y) + materialIndex];
    if (medium.x > 0.0) {
      let enter = dot(face, direction) < 0.0;
      let next = select(max(1u, level) - 1u, level + 1u, enter);
      let targetIor = select(iors[next], medium.y, enter);
      let bent = refract(direction, n, iors[level] / targetIor);
      if (dot(bent, bent) < 0.5) {
        direction = reflect(direction, n);
      } else {
        if (medium.w > 0.0) {
          level = next;
          iors[level] = targetIor;
          direction = bent;
        }
        if (enter || medium.w <= 0.0) { throughput *= albedo * medium.z; }
      }
      origin = point + direction * rayBias(point);
      continue;
    }
    origin = point + n * rayBias(point);
    var light = max(dot(n, sun), 0.0);
    if (light > 0.0 && closestGlassHit(origin, sun, true, 0u, rayTree[2].z > 0.0).x > 0.0) { light = 0.0; }
    let diffuse = rayTree[u32(rayTree[1].z) + materialIndex].rgb + glassAmbientLight(n) + frame.keyColorAndFill.xyz * light / PI;
    radiance += throughput * (albedo * diffuse * (1.0 - surface.x) + vec3<f32>(a.w, b.w, thirdVertex.w));
    throughput *= albedo * surface.x * (1.0 - surface.y * surface.y);
    if (max(max(throughput.x, throughput.y), throughput.z) < 0.001) { break; }
    if (bounce + 1u >= budget) { break; }
    direction = reflect(direction, n);
  }
  return vec4<f32>(glassDisplayed(radiance), 1.0);
}
`;

const RAYS = `
uniform highp sampler2D rayTree;
vec4 treeNode(int offset) {
  return texelFetch(rayTree, ivec2(offset & 1023, offset >> 10), 0);
}
${rayHelpers(false)}
vec4 closestGlassHit(vec3 origin, vec3 direction, bool shadow, int onlyShell, bool outgoing) {
  float nearest = 1e30;
  vec4 hit = vec4(0.0);
  vec3 inverseRay = 1.0 / mix(direction, vec3(1e-12), lessThan(abs(direction), vec3(1e-12)));
  int index = 1;
  int count = outgoing ? int(treeNode(2).z) - 1 : int(treeNode(0).x);
  if (onlyShell == -1) { count = int(treeNode(int(treeNode(2).w)).z) - 1; }
  ${rayAxes(false)}
  while (index <= count) {
    int offset = index * 4;
    vec4 a = treeNode(offset);
    vec4 b = treeNode(offset + 1);
    vec4 leaf = treeNode(offset + 3);
    index++;
    if (leaf.w > 0.0) {
      vec3 low = (a.xyz - origin) * inverseRay;
      vec3 high = (b.xyz - origin) * inverseRay;
      vec3 nearHit = min(low, high);
      vec3 farHit = max(low, high);
      if (max(max(nearHit.x, nearHit.y), max(nearHit.z, 0.0)) > min(min(farHit.x, farHit.y), min(farHit.z, nearest))) {
        index = int(leaf.w);
      }
      continue;
    }
    vec4 thirdVertex = treeNode(offset + 2);
    ${rayTriangle(false)}
    vec4 medium = treeNode(int(treeNode(1).y) + int(-leaf.w) - 1);
    if ((onlyShell > 0 && int(medium.x) != onlyShell) || (shadow && medium.x > 0.0)) continue;
    float clipId = treeNode(int(treeNode(0).y) + 3 * (int(-leaf.w) - 1)).z;
    if (shadow && clipId < 0.0) continue;
    if (abs(clipId) > 1.0) {
      int start = int(treeNode(1).x + abs(clipId) - 2.0);
      bool clipped = false;
      for (int i = 1; i <= int(treeNode(start).x); i++) {
        vec4 plane = treeNode(start + i);
        clipped = clipped || dot(plane.xyz, origin + direction * t) + plane.w < 0.0;
      }
      if (clipped) continue;
    }
    nearest = t;
    hit = vec4(float(offset), u, v, t);
    if (shadow) { return hit; }
  }
  return hit;
}

vec4 traceGlass(vec3 start, vec3 incident, bool primary) {
  vec3 origin = start;
  vec3 direction = incident;
  vec3 radiance = vec3(0.0);
  vec3 throughput = vec3(1.0);
  vec3 sun = normalize(lightDirection);
  float iors[12];
  iors[0] = 1.0;
  int level = 0;
  int budget = int(treeNode(0).w);
  for (int bounce = 0; bounce < budget + 6; bounce++) {
    vec4 hit = closestGlassHit(origin, direction, false, 0, primary && bounce == 0);
    if (hit.x == 0.0) {
      if (bounce == 0 && !primary) { return vec4(0.0); }
      radiance += throughput * environmentColor(direction, 0.0);
      break;
    }
    vec3 point = origin + hit.w * direction;
    if (bounce == 0) {
      vec2 uv;
      float depth;
      if (marchProject(point, uv, depth) && all(lessThan(uv, vec2(1.0)))) {
        if (!primary) return vec4(0.0);
        float stored = texelFetch(sceneDepth, ivec2(uv * resolution), 0).r;
        if (abs(depth - stored) < 0.0001) return vec4(uv, 0.0, -1.0);
      }
    }
    int offset = int(hit.x);
    vec4 a = treeNode(offset);
    vec4 b = treeNode(offset + 1);
    vec4 thirdVertex = treeNode(offset + 2);
    vec4 leaf = treeNode(offset + 3);
    int info = int(treeNode(0).y) + 3 * (int(-leaf.w) - 1);
    vec4 surface = treeNode(info);
    vec4 mapping = treeNode(info + 1);
    vec3 albedo = leaf.rgb;
    if (mapping.x > 0.0) {
      vec4 coords = treeNode(info + 2);
      vec2 uv = mapping.zw * (1.0 - hit.y - hit.z) + coords.xy * hit.y + coords.zw * hit.z;
      ivec2 pixel = ivec2(fract(uv) * mapping.xy);
      albedo *= treeNode(int(treeNode(0).z + surface.w) + pixel.y * int(mapping.x) + pixel.x).rgb;
    }
    vec3 face = normalize(cross(b.xyz - a.xyz, thirdVertex.xyz - a.xyz));
    vec3 n = faceforward(face, direction, face);
    int materialIndex = int(-leaf.w) - 1;
    vec4 medium = treeNode(int(treeNode(1).y) + materialIndex);
    if (medium.x > 0.0) {
      bool enter = dot(face, direction) < 0.0;
      int next = enter ? level + 1 : max(0, level - 1);
      float targetIor = enter ? medium.y : iors[next];
      vec3 bent = refract(direction, n, iors[level] / targetIor);
      if (dot(bent, bent) < 0.5) {
        direction = reflect(direction, n);
      } else {
        if (medium.w > 0.0) {
          level = next;
          iors[level] = targetIor;
          direction = bent;
        }
        if (enter || medium.w <= 0.0) throughput *= albedo * medium.z;
      }
      origin = point + direction * rayBias(point);
      continue;
    }
    origin = point + n * rayBias(point);
    float light = max(dot(n, sun), 0.0);
    if (light > 0.0 && closestGlassHit(origin, sun, true, 0, treeNode(2).z > 0.0).x > 0.0) { light = 0.0; }
    vec3 diffuse = treeNode(int(treeNode(1).z) + materialIndex).rgb + ambientLight(n) + keyColor * light / PI;
    radiance += throughput * (albedo * diffuse * (1.0 - surface.x) + vec3(a.w, b.w, thirdVertex.w));
    throughput *= albedo * surface.x * (1.0 - surface.y * surface.y);
    if (max(max(throughput.x, throughput.y), throughput.z) < 0.001) { break; }
    if (bounce + 1 >= budget) break;
    direction = reflect(direction, n);
  }
  return vec4(displayed(radiance), 1.0);
}
`;

export function glassWorkShader(wgsl) {
  const source = wgsl ? GLASS_RAYS_WGSL.split('struct GlassPath')[0].replace('@group(3) @binding(7)', '@group(0) @binding(0)')
    : RAYS.split('vec4 traceGlass(')[0];
  return source + volumeShader(wgsl, true);
}

export function traceGlassShader(source, volumes = false) {
  const code = volumes ? RAYS + volumeShader(false) : RAYS;
  return source.replace('void main() {', code + 'void main() {')
    .replace('vec3 depthHit =', 'vec3 volumeTint = vec3(-1.0); vec4 outside = vec4(0.0); vec3 depthHit =')
    .replace('    samplePosition = rayOrigin', `    if (glassBackEnabled < -0.5 && glassMediumContinues < 0.5) {
      vec4 sphere = treeNode(3);
      ${volumes ? `if (glassBackEnabled < -2.5) {
        GlassPath path = throughVolumes(worldPosition, viewDirection, normal, int(glassBackFirst + instanceEmission.w));
        rayOrigin = path.origin;
        rayDirection = path.direction;
        volumeTint = path.tint;
      } else ` : ''}if (sphere.w > 0.0) {
        vec3 delta = worldPosition - sphere.xyz;
        float along = dot(delta, viewDirection);
        float height = sqrt(max(0.0, along * along + sphere.w * sphere.w - dot(delta, delta)));
        vec3 entry = delta + (height - along) * viewDirection;
        vec3 inside = refract(-viewDirection, normalize(entry), 1.0 / indexOfRefraction);
        vec3 exitPoint = entry - 2.0 * dot(entry, inside) * inside;
        volumeTint = pow(clamp(glassTint, vec3(0.001), vec3(1.0)), vec3(length(exitPoint - entry) / glassState.w));
        rayOrigin = sphere.xyz + exitPoint;
        rayDirection = refract(inside, -normalize(exitPoint), indexOfRefraction);
      } else {
        int shell = int(glassBackFirst + instanceEmission.w);
        vec4 back = closestGlassHit(worldPosition, bent, false, shell, false);
        if (back.x > 0.0) {
          int i = int(back.x);
          vec3 ab = treeNode(i + 1).xyz - treeNode(i).xyz;
          vec3 ac = treeNode(i + 2).xyz - treeNode(i).xyz;
          vec3 face = normalize(cross(ab, ac));
          vec3 direction = refract(bent, faceforward(face, bent, face), indexOfRefraction);
          if (dot(direction, direction) > 0.5) {
            rayOrigin = worldPosition + bent * back.w;
            rayDirection = direction;
          }
        }
      }
    }
    samplePosition = rayOrigin`)
    .replace(/depthHit = marchSceneDepth.*;/, `bool primary = glassBackEnabled < -1.5 && glassBackEnabled > -3.5 && treeNode(2).z > 0.0 && environmentEnabled > 0.5;
    if (!primary) $&
    if (depthHit.z < 0.75) {
      outside = traceGlass(rayOrigin, rayDirection, primary);
      if (outside.w < 0.0) depthHit = vec3(outside.xy, 1.0);
    }`)
    .replace('vec3 transmittance =', 'if (volumeTint.x >= 0.0) absorption = volumeTint;\n  vec3 transmittance =')
    .replace(/vec3 behind = textureLod.*;/, '$&\n  if (outside.w > 0.0) behind = outside.rgb;');
}
