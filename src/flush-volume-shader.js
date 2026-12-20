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

export function rayTriangle(wgsl, winding = false) {
  return shaderBody(`
    vec3 pa = a.xyz - ${winding ? 'localOrigin' : 'origin'};
    vec3 pb = b.xyz - ${winding ? 'localOrigin' : 'origin'};
    vec3 pc = thirdVertex.xyz - ${winding ? 'localOrigin' : 'origin'};
    vec2 p = vec2(dot(pa, axisX), dot(pa, axisY));
    vec2 q = vec2(dot(pb, axisX), dot(pb, axisY));
    vec2 r = vec2(dot(pc, axisX), dot(pc, axisY));
    float wa = projectedEdge(q, r);
    float wb = projectedEdge(r, p);
    float wc = projectedEdge(p, q);
    if (min(wa, min(wb, wc)) < 0.0 && max(wa, max(wb, wc)) > 0.0) { continue; }
    float area = wa + wb + wc;
    if (area == 0.0) { continue; }
    float u = wb / area;
    float v = wc / area;
    float t = dot(wa * pa + wb * pb + wc * pc, axisZ) / area;
    if (t <= ${winding ? 'epsilon' : 'rayBias(origin) || t >= nearest'}) { continue; }`, wgsl);
}

export function rayHelpers(wgsl) {
  // A fused multiply-add can round opposite edge orders to the same
  // sign. Evaluate the same products in the same order on both triangles.
  const edge = shaderBody(`
  bool reverseEdge = a.x > b.x || (a.x == b.x && a.y > b.y);
  vec2 first = a;
  vec2 second = b;
  if (reverseEdge) {
    first = b;
    second = a;
  }
  float determinantValue = first.x * second.y - first.y * second.x;
  if (reverseEdge) { return -determinantValue; }
  return determinantValue;
}`, wgsl);
  return wgsl ? `
fn projectedEdge(a: vec2<f32>, b: vec2<f32>) -> f32 {${edge}
fn treeNode(index: i32) -> vec4<f32> { return rayTree[u32(index)]; }
fn rayBias(point: vec3<f32>) -> f32 { return max(0.00001, length(point)) * 0.00000048; }
` : `
float projectedEdge(vec2 a, vec2 b) {${edge}
float rayBias(vec3 point) { return max(0.00001, length(point)) * 0.00000048; }
`;
}

// Each active ray carries only three vectors and the current medium. At an
// event, classify the incident and transmitted sides by signed crossings.
// This handles overlaps and cavities without an array indexed by nesting depth.
export function volumeShader(wgsl, wave = false) {
  const signature = wgsl ? `
struct GlassPath { origin: vec3<f32>, direction: vec3<f32>, tint: vec3<f32> }
fn continueGlass(position: vec3<f32>, normal: vec3<f32>, shell: i32, startPoint: vec4<f32>, startRay: vec4<f32>, startLight: vec4<f32>) -> GlassPath {
` : `
struct GlassPath { vec3 origin; vec3 direction; vec3 tint; };
GlassPath continueGlass(vec3 position, vec3 normal, int shell, vec4 startPoint, vec4 startRay, vec4 startLight) {
`;
  const task = wgsl ? `
struct GlassWork { point: vec4<f32>, ray: vec4<f32>, light: vec4<f32> }
fn advanceGlass(work: GlassWork) -> GlassWork {
` : `
struct GlassWork { vec4 point; vec4 ray; vec4 light; };
GlassWork advanceGlass(GlassWork work) {
`;
  const finish = wave
    ? 'return GlassWork(vec4(origin, float(firstBody)), vec4(direction, float(medium)), vec4(tint, 2.0));'
    : 'return GlassPath(origin, direction, tint);';
  return (wave ? task : signature) + shaderBody(`
  int base = int(treeNode(2).w);
  vec4 limits = treeNode(base);
  vec4 control = treeNode(base + 1 + int(limits.x) * 6);
  ${wave ? `vec3 origin = work.point.xyz;
  vec3 direction = work.ray.xyz;
  vec3 tint = work.light.xyz;
  int medium = int(work.ray.w);
  int firstBody = int(work.point.w);
  vec3 normal = -direction;
  vec3 position = origin;
  int rounds = 1;` : `vec3 origin = startPoint.xyz;
  vec3 direction = startRay.xyz;
  vec3 tint = startLight.xyz;
  int medium = int(startRay.w);
  int firstBody = int(startPoint.w);
  int rounds = int(control.z + startLight.w);`}
  for (int roundIndex = 0; roundIndex < rounds; roundIndex++) {
  for (int stepIndex = 0; stepIndex < int(limits.w); stepIndex++) {
    bool initial = firstBody == 0;
    int body = 0;
    int beforeId = 0;
    int afterId = 0;
    float beforeRank = 0.0;
    float afterRank = 0.0;
    float hitRank = 0.0;
    float travel = 1e30;
    float epsilon = rayBias(origin);
    vec3 face = normal;
    vec3 smoothNormal = normal;
    vec3 point = position;
    vec3 reciprocal = 1.0 / (direction + vec3(1e-25));
    int cursor = int(control.x);
    while (cursor < int(control.y)) {
      vec4 low = treeNode(base + cursor);
      vec4 high = treeNode(base + cursor + 1);
      vec3 lowTime = (low.xyz - origin) * reciprocal;
      vec3 highTime = (high.xyz - origin) * reciprocal;
      vec3 entryTime = min(lowTime, highTime);
      vec3 exitTime = max(lowTime, highTime);
      float nearTime = max(max(entryTime.x, entryTime.y), max(entryTime.z, 0.0));
      float farTime = min(min(exitTime.x, exitTime.y), min(exitTime.z, travel));
      if (nearTime > farTime + epsilon) {
        cursor = int(high.w);
        continue;
      }
      cursor += 2;
      int id = int(low.w);
      if (id == 0) { continue; }
      int address = base + 1 + (id - 1) * 6;
      vec4 center = treeNode(address);
      vec4 columnX = treeNode(address + 1);
      vec4 columnY = treeNode(address + 2);
      vec4 columnZ = treeNode(address + 3);
      mat3 inverseModel = mat3(columnX.xyz, columnY.xyz, columnZ.xyz);
      vec3 localOrigin = inverseModel * (origin - center.xyz);
      vec3 localRay = inverseModel * direction;
      float distanceToHit = 1e30;
      int winding = 0;
      int crossing = 0;
      vec3 geometric = normal;
      vec3 shading = normal;
      if (center.w == 1.0) {
        float squared = dot(localRay, localRay);
        float middle = -dot(localOrigin, localRay) / squared;
        vec3 closest = localOrigin + middle * localRay;
        float height = 1.0 - dot(closest, closest);
        if (height <= 0.0) { continue; }
        float halfChord = sqrt(height / squared);
        distanceToHit = middle - halfChord;
        crossing = 1;
        if (distanceToHit <= epsilon) {
          distanceToHit = middle + halfChord;
          if (distanceToHit <= epsilon) { continue; }
          winding = 1;
          crossing = -1;
        }
        geometric = transpose(inverseModel) * (localOrigin + distanceToHit * localRay);
        shading = geometric;
      } else {
        vec3 inverseRay = 1.0 / (localRay + vec3(1e-25));
        ${rayAxes(false).replaceAll('direction', 'localRay')}
        int node = int(columnY.w);
        while (node < int(columnZ.w)) {
          vec4 minimumCorner = treeNode(base + node);
          vec4 maximumCorner = treeNode(base + node + 1);
          vec3 firstTime = (minimumCorner.xyz - localOrigin) * inverseRay;
          vec3 lastTime = (maximumCorner.xyz - localOrigin) * inverseRay;
          vec3 lower = min(firstTime, lastTime);
          vec3 upper = max(firstTime, lastTime);
          if (max(max(lower.x, lower.y), max(lower.z, 0.0)) > min(min(upper.x, upper.y), upper.z) + epsilon) {
            node = int(maximumCorner.w);
            continue;
          }
          node += 2;
          if (minimumCorner.w == 0.0) { continue; }
          int triangle = base + int(minimumCorner.w);
          vec4 a = treeNode(triangle);
          vec4 b = treeNode(triangle + 1);
          vec4 thirdVertex = treeNode(triangle + 2);
          ${rayTriangle(false, true)}
          // Give a shared edge to one triangle only (half-open edge test).
          if (wa == 0.0 && ((q.y > r.y || (q.y == r.y && q.x < r.x)) == (area > 0.0))) { continue; }
          if (wb == 0.0 && ((r.y > p.y || (r.y == p.y && r.x < p.x)) == (area > 0.0))) { continue; }
          if (wc == 0.0 && ((p.y > q.y || (p.y == q.y && p.x < q.x)) == (area > 0.0))) { continue; }
          int signChange = 1;
          if (area > 0.0) { signChange = -1; }
          winding -= signChange;
          if (t > distanceToHit + epsilon) { continue; }
          if (abs(t - distanceToHit) <= epsilon) {
            crossing += signChange;
            continue;
          }
          distanceToHit = t;
          crossing = signChange;
          geometric = transpose(inverseModel) * cross(b.xyz - a.xyz, thirdVertex.xyz - a.xyz);
          shading = transpose(inverseModel) * (treeNode(triangle + 3).xyz * (1.0 - u - v) +
            treeNode(triangle + 4).xyz * u + treeNode(triangle + 5).xyz * v);
        }
        if (distanceToHit == 1e30) { continue; }
        if (center.w < 0.0) {
          winding = 0;
          crossing = 0;
        }
      }
      // If a nearer event replaces the tentative one, all previously
      // examined solids still have their pre-event membership there.
      float rank = columnX.w;
      if (distanceToHit < travel - epsilon) {
        afterId = beforeId;
        afterRank = beforeRank;
        travel = distanceToHit;
        hitRank = 0.0;
      }
      bool coincident = abs(distanceToHit - travel) <= epsilon;
      if (coincident && rank > hitRank) {
        body = id;
        hitRank = rank;
        face = normalize(geometric);
        smoothNormal = face;
        if (dot(shading, shading) > 0.0) { smoothNormal = normalize(shading); }
        point = origin + direction * distanceToHit;
      }
      if (winding != 0 && rank > beforeRank) {
        beforeId = id;
        beforeRank = rank;
      }
      if (coincident) { winding += crossing; }
      if (winding != 0 && rank > afterRank) {
        afterId = id;
        afterRank = rank;
      }
    }
    ${wave ? '' : `if (initial && body != 0 && body != shell && travel <= length(position - origin) + epsilon * 4.0) { discard; }
    if (initial && body == 0) {
      body = shell;
      afterId = shell;
      point = position;
      travel = length(position - origin);
    }`}
    if (initial) { firstBody = body; }
    if (body == 0) { ${finish} }
    if (!initial && limits.y < treeNode(2).z) {
      vec4 obstacle = closestGlassHit(origin, direction, false, ${wgsl ? '0u' : '0'}, true);
      if (obstacle.x > 0.0 && obstacle.w < travel) {
        if (medium > 0) { tint *= exp(treeNode(base + medium * 6 - 1).xyz * obstacle.w); }
        ${finish}
      }
    }
    float fromIor = 1.0;
    if (medium > 0) {
      vec4 materialInfo = treeNode(base + medium * 6 - 1);
      fromIor = materialInfo.w;
      tint *= exp(materialInfo.xyz * travel);
    }
    float toIor = 1.0;
    if (afterId > 0) { toIor = treeNode(base + afterId * 6 - 1).w; }
    if (dot(face, direction) > 0.0) { face = -face; }
    if (dot(smoothNormal, face) < 0.0) { smoothNormal = -smoothNormal; }
    if (dot(smoothNormal, direction) > 0.0) { smoothNormal = face; }
    float bias = max(rayBias(point), travel * 0.00000048);
    vec3 bent = direction;
    if (fromIor != toIor) {
      bent = refract(direction, smoothNormal, fromIor / toIor);
      if (dot(bent, face) > 0.0) { bent = refract(direction, face, fromIor / toIor); }
    }
    if (dot(bent, bent) < 0.5) {
      direction = reflect(direction, smoothNormal);
      if (dot(direction, face) <= 0.0) { direction = reflect(direction, face); }
      origin = point + face * bias;
      continue;
    }
    vec4 surfaceCenter = treeNode(base + body * 6 - 5);
    if (surfaceCenter.w == 1.0 && medium == 0 && afterId == body && limits.y >= treeNode(2).z) {
      float radius = treeNode(base + body * 6 - 3).w;
      if (radius > 0.0) {
        // The sphere has the same angle at entry and exit. Reuse the
        // incident cosine so a near-tangent ray cannot become trapped
        // by a second, rounded evaluation of Snell's law.
        float incidentCosine = max(0.0, -dot(face, direction));
        float insideCosine = max(0.0, -dot(face, bent));
        vec3 exitNormal = normalize(face + 2.0 * insideCosine * bent);
        direction = normalize(toIor * bent + (incidentCosine - toIor * insideCosine) * exitNormal);
        origin = surfaceCenter.xyz + (radius + bias) * exitNormal;
        tint *= exp(treeNode(base + body * 6 - 1).xyz * (2.0 * radius * insideCosine));
        if (!initial) { tint *= treeNode(base + body * 6).xyz; }
        continue;
      }
    }
    if (surfaceCenter.w < 0.0) {
      vec4 sheet = treeNode(base + body * 6 - 1);
      float cosine = abs(dot(direction, smoothNormal));
      float ratio = fromIor / sheet.w;
      float transmitted = sqrt(max(0.000001, 1.0 - ratio * ratio * (1.0 - cosine * cosine)));
      float reflectance = pow(abs((1.0 - ratio) / (1.0 + ratio)), 2.0);
      tint *= exp(sheet.xyz * treeNode(base + body * 6).w / transmitted) / (1.0 + reflectance);
      if (!initial) { tint *= treeNode(base + body * 6).xyz * (1.0 - reflectance); }
    }
    direction = normalize(bent);
    origin = point - face * bias;
    if (!initial && afterId != 0 && afterId != medium && afterId == body) {
      tint *= treeNode(base + afterId * 6).xyz;
    }
    medium = afterId;
    if (limits.x == 1.0 && medium == 0 && treeNode(base + 1).w != 0.0) { ${finish} }
  }
  }
  ${wave ? 'return GlassWork(vec4(origin, float(firstBody)), vec4(direction, float(medium)), vec4(tint, min(work.light.w, 0.0) - 1.0));'
    : 'return GlassPath(origin, direction, vec3(0.0));'}
}
`, wgsl) + (wave ? '' : wgsl ? `
fn throughVolumes(position: vec3<f32>, view: vec3<f32>, normal: vec3<f32>, shell: i32) -> GlassPath {
  return continueGlass(position, normal, shell, vec4<f32>(frame.eyeAndExposure.xyz, 0.0), vec4<f32>(-view, 0.0), vec4<f32>(1.0, 1.0, 1.0, 0.0));
}
` : `
GlassPath throughVolumes(vec3 position, vec3 view, vec3 normal, int shell) {
  return continueGlass(position, normal, shell, vec4(eye, 0.0), vec4(-view, 0.0), vec4(1.0, 1.0, 1.0, 0.0));
}
`);
}
