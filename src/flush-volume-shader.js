// Keep the edge tests and medium transitions identical on both backends.
// The shared bodies only use initialized locals and scalar control flow.
function shaderBody(body, wgsl) {
  if (!wgsl) return body;
  return body.replace(/\b(?:vec[234]|mat3|float|int|bool) (\w+) = /g, 'var $1 = ')
    .replace(/\bvec([234])\b/g, 'vec$1<f32>').replace(/\bmat3\b/g, 'mat3x3<f32>')
    .replace(/\bint\b/g, 'i32').replace(/\bfloat\b/g, 'f32');
}

// Shear onto the plane perpendicular to the dominant ray axis. Adjacent
// triangles evaluate the very same projected edge in opposite directions.
export function rayAxes(wgsl) {
  return shaderBody(`
  vec3 axisX = vec3(1.0, 0.0, 0.0);
  vec3 axisY = vec3(0.0, 1.0, 0.0);
  vec3 axisZ = vec3(0.0, 0.0, 1.0);
  if (abs(direction.x) > max(abs(direction.y), abs(direction.z))) {
    axisX = vec3(0.0, 1.0, 0.0);
    axisY = vec3(0.0, 0.0, 1.0);
    axisZ = vec3(1.0, 0.0, 0.0);
  } else if (abs(direction.y) > abs(direction.z)) {
    axisX = vec3(0.0, 0.0, 1.0);
    axisY = vec3(1.0, 0.0, 0.0);
    axisZ = vec3(0.0, 1.0, 0.0);
  }
  axisZ /= dot(axisZ, direction);
  axisX -= axisZ * dot(axisX, direction);
  axisY -= axisZ * dot(axisY, direction);`, wgsl);
}

export function rayTriangle(wgsl) {
  return shaderBody(`
    vec3 pa = a.xyz - origin;
    vec3 pb = b.xyz - origin;
    vec3 pc = thirdVertex.xyz - origin;
    vec2 p = vec2(dot(pa, axisX), dot(pa, axisY));
    vec2 q = vec2(dot(pb, axisX), dot(pb, axisY));
    vec2 r = vec2(dot(pc, axisX), dot(pc, axisY));
    float wa = q.x * r.y - q.y * r.x;
    float wb = r.x * p.y - r.y * p.x;
    float wc = p.x * q.y - p.y * q.x;
    if (min(wa, min(wb, wc)) < 0.0 && max(wa, max(wb, wc)) > 0.0) { continue; }
    float area = wa + wb + wc;
    if (area == 0.0) { continue; }
    float u = wb / area;
    float v = wc / area;
    float t = dot(wa * pa + wb * pb + wc * pc, axisZ) / area;
    if (t <= rayBias(origin) || t >= nearest) { continue; }`, wgsl);
}

export function rayHelpers(wgsl) {
  return wgsl ? `
fn treeNode(index: i32) -> vec4<f32> { return rayTree[u32(index)]; }
fn rayBias(point: vec3<f32>) -> f32 { return max(0.00001, length(point)) * 0.00000048; }
` : `
float rayBias(vec3 point) { return max(0.00001, length(point)) * 0.00000048; }
`;
}

export function volumeShader(wgsl) {
  const signature = wgsl ? `
struct GlassPath { origin: vec3<f32>, direction: vec3<f32>, tint: vec3<f32> }
fn throughVolumes(position: vec3<f32>, view: vec3<f32>, normal: vec3<f32>, shell: i32) -> GlassPath {
  var stack: array<i32, 25>;
` : `
struct GlassPath { vec3 origin; vec3 direction; vec3 tint; };
GlassPath throughVolumes(vec3 position, vec3 view, vec3 normal, int shell) {
  int stack[25];
`;
  return signature + shaderBody(`
  int base = int(treeNode(2).w);
  vec4 limits = treeNode(base);
  vec3 origin = position;
  vec3 direction = -view;
  vec3 tint = vec3(1.0);
  int level = 0;
  stack[0] = 0;
  for (int stepIndex = 0; stepIndex < int(limits.w); stepIndex++) {
    int body = 0;
    float travel = 1e30;
    vec3 face = normal;
    vec3 smoothNormal = normal;
    bool enteringMesh = stepIndex == 0 && treeNode(base + shell * 6 - 5).w == 0.0;
    vec4 hit = vec4(0.0);
    if (stepIndex == 0) {
      body = shell;
      travel = 0.0;
    }
    // At an MSAA edge the pixel centre can lie outside the raster triangle.
    // Recover the surface under that centre so an adjacent face cannot be
    // mistaken for an exit. Also use the posed normal at both interfaces.
    if (enteringMesh || (stepIndex > 0 && limits.z > limits.y)) {
      vec3 startPoint = origin;
      int restriction = -1;
      if (enteringMesh) {
        startPoint = ${wgsl ? 'frame.eyeAndExposure.xyz' : 'eye'};
        restriction = shell;
      }
      hit = closestGlassHit(startPoint, direction, false, ${wgsl ? 'u32(restriction)' : 'restriction'}, false);
    }
    if (hit.x > 0.0) {
      int node = int(hit.x);
      int triangle = int(-treeNode(node + 3).w) - 1;
      body = int(treeNode(int(treeNode(1).y) + triangle).x);
      travel = hit.w;
      if (body > 0) {
        int start = base + int(treeNode(base + body * 6).w) + 3 * triangle;
        vec3 a = treeNode(node).xyz;
        vec3 ab = treeNode(node + 1).xyz - a;
        vec3 ac = treeNode(node + 2).xyz - a;
        if (enteringMesh) {
          origin = a + hit.y * ab + hit.z * ac;
          travel = 0.0;
        }
        face = normalize(cross(ab, ac));
        vec3 blended = treeNode(start).xyz * (1.0 - hit.y - hit.z) +
          treeNode(start + 1).xyz * hit.y + treeNode(start + 2).xyz * hit.z;
        smoothNormal = face;
        if (dot(blended, blended) > 0.000001) { smoothNormal = normalize(blended); }
      }
    }
    for (int id = 1; id <= int(limits.x); id++) {
      if (stepIndex == 0 && id != shell) { continue; }
      int address = base + 1 + (id - 1) * 6;
      vec4 center = treeNode(address);
      if (center.w == 0.0) { continue; }
      mat3 inverseModel = mat3(treeNode(address + 1).xyz, treeNode(address + 2).xyz, treeNode(address + 3).xyz);
      vec3 local = inverseModel * (origin - center.xyz);
      vec3 ray = inverseModel * direction;
      float squared = dot(ray, ray);
      float middle = -dot(local, ray) / squared;
      vec3 closest = local + middle * ray;
      float height = 1.0 - dot(closest, closest);
      if (height < 0.0) { continue; }
      float halfChord = sqrt(height / squared);
      float distanceToHit = middle - halfChord;
      if (stepIndex > 0) {
        if (distanceToHit <= rayBias(origin)) { distanceToHit = middle + halfChord; }
        if (distanceToHit <= rayBias(origin) || distanceToHit >= travel) { continue; }
      }
      travel = distanceToHit;
      body = id;
      face = normalize(transpose(inverseModel) * (local + travel * ray));
      smoothNormal = face;
    }
    float fromIor = 1.0;
    if (level > 0) {
      vec4 medium = treeNode(base + stack[level] * 6 - 1);
      fromIor = medium.w;
      tint *= exp(medium.xyz * travel);
    }
    if (body == 0) {
      if (level > 0 && travel == 1e30) { tint = vec3(0.0); }
      return GlassPath(origin, direction, tint);
    }
    origin += direction * travel;
    // The most recently entered medium wins in an overlap. Remove the
    // actual exiting ID even when a different shell is still on top.
    int slot = level;
    while (slot > 0 && stack[slot] != body) { slot--; }
    float toIor = treeNode(base + body * 6 - 1).w;
    if (slot > 0) {
      toIor = fromIor;
      if (slot == level) {
        toIor = 1.0;
        if (level > 1) { toIor = treeNode(base + stack[level - 1] * 6 - 1).w; }
      }
    }
    if (dot(face, direction) > 0.0) { face = -face; }
    if (dot(smoothNormal, face) < 0.0) { smoothNormal = -smoothNormal; }
    if (dot(smoothNormal, direction) > 0.0) { smoothNormal = face; }
    vec3 bent = refract(direction, smoothNormal, fromIor / toIor);
    if (dot(bent, face) > 0.0) { bent = refract(direction, face, fromIor / toIor); }
    float bias = max(rayBias(origin), abs(travel) * 0.00000048);
    if (dot(bent, bent) < 0.5) {
      direction = reflect(direction, smoothNormal);
      if (dot(direction, face) <= 0.0) { direction = reflect(direction, face); }
      origin += face * bias;
      continue;
    }
    direction = normalize(bent);
    origin -= face * bias;
    if (slot == 0) {
      level++;
      stack[level] = body;
      if (stepIndex > 0) { tint *= treeNode(base + body * 6).xyz; }
    } else {
      for (int i = slot; i < level; i++) { stack[i] = stack[i + 1]; }
      level--;
      if (limits.x == 1.0 && treeNode(2).z == limits.z) { return GlassPath(origin, direction, tint); }
    }
  }
  return GlassPath(origin, direction, vec3(0.0));
}
`, wgsl);
}
