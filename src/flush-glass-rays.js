// Only replace a screen-space miss when the closest world hit lies outside
// the picture. Preserve accumulated film, light and glass for on-screen hits.
export const GLASS_RAYS_WGSL = `
@group(3) @binding(7) var<storage, read> rayTree: array<vec4<f32>>;
fn traceGlass(origin: vec3<f32>, direction: vec3<f32>) -> vec4<f32> {
  var nearest = 1e30;
  var color = vec4<f32>(0.0);
  let inverseRay = 1.0 / select(direction, vec3<f32>(1e-12), abs(direction) < vec3<f32>(1e-12));
  var index = 1u;
  let count = u32(rayTree[0].x);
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
    let c = rayTree[offset + 2u];
    let ab = b.xyz - a.xyz;
    let ac = c.xyz - a.xyz;
    let p = cross(direction, ac);
    let determinant = dot(ab, p);
    if (abs(determinant) < 1e-9) { continue; }
    let delta = origin - a.xyz;
    let u = dot(delta, p) / determinant;
    let q = cross(delta, ab);
    let v = dot(direction, q) / determinant;
    let t = dot(ac, q) / determinant;
    if (min(u, v) < 0.0 || u + v > 1.0 || t < 0.0001 || t >= nearest) { continue; }
    nearest = t;
    let n = normalize(cross(ab, ac)) * sign(determinant);
    let light = max(0.0, dot(n, normalize(frame.lightDirectionAndBias.xyz)));
    let diffuse = glassAmbientLight(n) + frame.keyColorAndFill.xyz * light / PI;
    color = vec4<f32>(glassDisplayed(leaf.rgb * diffuse + vec3<f32>(a.w, b.w, c.w)), 1.0);
  }
  if (color.w > 0.0) {
    let uv = projectRay(origin + direction * nearest).xy;
    if (all(uv >= vec2<f32>(0.0)) && all(uv < vec2<f32>(1.0))) { color.w = 0.0; }
  }
  return color;
}
`;

const RAYS = `
uniform highp sampler2D rayTree;
vec4 treeNode(int offset) {
  return texelFetch(rayTree, ivec2(offset & 1023, offset >> 10), 0);
}
vec4 traceGlass(vec3 origin, vec3 direction) {
  float nearest = 1e30;
  vec4 color = vec4(0.0);
  vec3 inverseRay = 1.0 / mix(direction, vec3(1e-12), lessThan(abs(direction), vec3(1e-12)));
  int index = 1;
  int count = int(treeNode(0).x);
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
    vec4 c = treeNode(offset + 2);
    vec3 ab = b.xyz - a.xyz;
    vec3 ac = c.xyz - a.xyz;
    vec3 p = cross(direction, ac);
    float det = dot(ab, p);
    if (abs(det) < 1e-9) continue;
    vec3 delta = origin - a.xyz;
    float u = dot(delta, p) / det;
    vec3 q = cross(delta, ab);
    float v = dot(direction, q) / det;
    float t = dot(ac, q) / det;
    if (min(u, v) < 0.0 || u + v > 1.0 || t < 0.0001 || t >= nearest) continue;
    nearest = t;
    vec3 n = normalize(cross(ab, ac)) * sign(det);
    float light = max(0.0, dot(n, normalize(lightDirection)));
    vec3 diffuse = ambientLight(n) + keyColor * light / PI;
    color = vec4(displayed(leaf.rgb * diffuse + vec3(a.w, b.w, c.w)), 1.0);
  }
  if (color.w > 0.0) {
    vec4 clip = viewProjection * vec4(origin + direction * nearest, 1.0);
    if (clip.w > 0.0 && all(lessThan(abs(clip.xy), vec2(clip.w)))) color.w = 0.0;
  }
  return color;
}
`;

export function traceGlassShader(source) {
  return source.replace('void main() {', RAYS + 'void main() {')
    .replace('vec3 depthHit =', 'vec4 outside = vec4(0.0); vec3 depthHit =')
    .replace(/depthHit = marchSceneDepth.*;/, '$&\n    if (depthHit.z < 0.75) outside = traceGlass(rayOrigin, rayDirection);')
    .replace(/vec3 behind = textureLod.*;/, '$&\n  if (outside.w > 0.0) behind = outside.rgb;');
}
