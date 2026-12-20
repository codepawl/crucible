// The fur guides stepped on the GPU. `stepFur` walks every guide point on the CPU; here one draw into a float texture
// does the same step. Strands never touch each other, so each texel solves its whole strand (every substep, the length
// and collider passes and the lift off the skin) and keeps its own point. The guides stay in a texture that the ribbon
// pass of hair-gpu.js reads, so a frame uploads only the posed surface. The sums are those of hair-dynamics.js,
// force-fields.js and keepGuidesOffSkin in hair-fur.js, in 32-bit floats.

import { FORCE_FIELD_LIMITS, FORCE_FIELD_TYPES, normalizeForceFields } from './force-fields.js';
import { STRAND_DYNAMICS_LIMITS, checkedRange, normalizeStrandOptions } from './hair-dynamics.js';
import { SKIN_PASSES, poseFur } from './hair-fur.js';
import { DATA_WIDTH, floatTexture, linkedProgram, packSurface, restoreState, savedState, textureHeight } from './hair-gpu-context.js';
import { packFurGuides } from './hair-gpu.js';

const REST_HEADER_TEXELS = 3;
const FLAT_SKIN_RADIUS = 0;
const TEXTURE_UNITS = [0, 1, 2, 3];
// pullTowardGoals in hair-dynamics.js: how fast stiffness pulls a point onto the groomed shape.
const STIFFNESS_RATE = 120;
// latticeValue in force-field-math.js.
const SEED_MIXER = 0x9e3779b1;
const FIELD_KINDS = Object.freeze({ wind: 0, turbulence: 1, vortex: 2, drag: 3, magnet: 4 });

const VERTEX_SHADER = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}
`;

function fragmentShader(points) {
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
#define POINTS ${points}
uniform sampler2D positionData;
uniform sampler2D velocityData;
uniform sampler2D restData;
uniform sampler2D surfaceData;
// The points of a strand, as a uniform so the driver keeps the loops over them as loops: with the constant it unrolled
// them, and the shader took six times as long to compile.
uniform int pointCount;
uniform int substeps;
uniform int iterations;
// Seconds a substep, the share of the speed damping keeps, the pull toward the groomed shape, the collider friction.
uniform vec4 motion;
// Gravity and, in w, the distance a strand keeps from a collider.
uniform vec4 gravity;
uniform float clearance;
uniform int fieldCount;
uniform int fieldKind[${FORCE_FIELD_LIMITS.maxFields}];
uniform vec4 fieldVector[${FORCE_FIELD_LIMITS.maxFields}];
uniform vec4 fieldPlace[${FORCE_FIELD_LIMITS.maxFields}];
uniform vec4 fieldShape[${FORCE_FIELD_LIMITS.maxFields}];
uniform uvec3 fieldSeed[${FORCE_FIELD_LIMITS.maxFields}];
uniform int fieldDriftWhole[${FORCE_FIELD_LIMITS.maxFields}];
uniform int colliderCount;
uniform vec4 colliderStart[${STRAND_DYNAMICS_LIMITS.maxColliders}];
uniform vec3 colliderEnd[${STRAND_DYNAMICS_LIMITS.maxColliders}];
layout(location = 0) out vec4 nextPosition;
layout(location = 1) out vec4 nextVelocity;

const int DATA_WIDTH = ${DATA_WIDTH};

vec3 current[POINTS];
vec3 velocity[POINTS];
vec3 previous[POINTS];
vec3 goal[POINTS];
float restLength[POINTS];
vec3 anchor;
vec3 skinNormal;
float skinRadius;

vec3 surfacePoint(float vertex) {
  int at = int(vertex + 0.5);
  return texelFetch(surfaceData, ivec2(at % DATA_WIDTH, at / DATA_WIDTH), 0).xyz;
}

// valueNoise in force-field-math.js, its three channels at once. The lattice cell goes through int to uint so a
// negative cell keeps its bits, and the whole cycles the field has drifted are added as an int to keep the fraction.
vec3 valueNoise(uvec3 seed, vec3 at, int drifted) {
  vec3 cell = floor(at);
  vec3 fraction = at - cell;
  fraction = fraction * fraction * (3.0 - 2.0 * fraction);
  ivec3 lowest = ivec3(cell) + drifted;
  vec3 total = vec3(0.0);
  for (int corner = 0; corner < 8; corner++) {
    ivec3 offset = ivec3(corner & 1, (corner >> 1) & 1, (corner >> 2) & 1);
    uvec3 lattice = uvec3(lowest + offset) * uvec3(73856093u, 19349663u, 83492791u);
    uvec3 hash = seed ^ (lattice.x ^ lattice.y ^ lattice.z);
    hash = (hash ^ (hash >> 16u)) * 0x7feb352du;
    hash = (hash ^ (hash >> 15u)) * 0x846ca68bu;
    hash = hash ^ (hash >> 16u);
    vec3 weights = mix(1.0 - fraction, fraction, vec3(offset));
    total += weights.x * weights.y * weights.z * (vec3(hash) / 4294967296.0 * 2.0 - 1.0);
  }
  return total;
}

// addFieldAcceleration in force-fields.js for wind (0), turbulence (1), vortex (2), drag (3) and magnet (4).
vec3 fieldAcceleration(vec3 point, vec3 speed, float substepsDone) {
  vec3 total = vec3(0.0);
  for (int field = 0; field < fieldCount; field++) {
    vec3 offset = point - fieldPlace[field].xyz;
    float away = length(offset);
    float radius = fieldShape[field].x;
    if (radius > 0.0 && away > radius) continue;
    float falloff = fieldPlace[field].w;
    float weight = fieldVector[field].w * (falloff > 0.0 ? pow(1.0 + away, -falloff) : 1.0);
    int kind = fieldKind[field];
    if (kind == 0) {
      total += fieldVector[field].xyz * weight;
    } else if (kind == 1) {
      float drift = fieldShape[field].z + substepsDone * fieldShape[field].w;
      total += weight * valueNoise(fieldSeed[field], point * fieldShape[field].y + drift, fieldDriftWhole[field]);
    } else if (kind == 2) {
      vec3 swirl = cross(fieldVector[field].xyz, offset);
      float swirlLength = length(swirl);
      if (swirlLength >= 1e-9) total += swirl / swirlLength * weight;
    } else if (kind == 3) {
      total -= speed * weight;
    } else if (away >= 1e-9) {
      total -= offset / away * weight;
    }
  }
  return total;
}

// projectLengths in hair-dynamics.js: both ends of a segment move (the root never does), or only the far end.
void projectLengths(bool childOnly) {
  for (int point = 1; point < pointCount; point++) {
    vec3 along = current[point] - current[point - 1];
    float size = length(along);
    if (size < 1e-12) continue;
    float error = (size - restLength[point]) / size;
    float parentShare = childOnly || point == 1 ? 0.0 : 0.5;
    current[point - 1] += along * (error * parentShare);
    current[point] -= along * (error * (1.0 - parentShare));
  }
}

// collide and pushOutOfCapsule in hair-dynamics.js: a ball is a capsule whose ends meet.
void collide() {
  float friction = motion.w;
  for (int point = 1; point < pointCount; point++) {
    vec3 place = current[point];
    for (int collider = 0; collider < colliderCount; collider++) {
      vec3 start = colliderStart[collider].xyz;
      vec3 axis = colliderEnd[collider] - start;
      float lengthSquared = dot(axis, axis);
      float fraction = lengthSquared > 0.0 ? clamp(dot(place - start, axis) / lengthSquared, 0.0, 1.0) : 0.0;
      vec3 centre = start + axis * fraction;
      vec3 offset = place - centre;
      float away = length(offset);
      float reach = colliderStart[collider].w + gravity.w;
      if (away >= reach) continue;
      vec3 normal = away > 1e-12 ? offset / away : vec3(0.0, 1.0, 0.0);
      place = centre + normal * reach;
      vec3 travel = place - previous[point];
      place -= (travel - dot(travel, normal) * normal) * friction;
    }
    current[point] = place;
  }
}

// liftOffSkin in hair-fur.js. The height above the ball is found without subtracting its radius from a distance, so
// nearly flat skin (a radius of hundreds of metres) keeps its digits in 32-bit floats.
bool liftOffSkin(inout vec3 point, out vec3 outward) {
  vec3 fromRoot = point - anchor;
  float height = dot(fromRoot, skinNormal);
  outward = skinNormal;
  if (skinRadius <= 0.0) {
    if (height >= clearance) return false;
    point += skinNormal * (clearance - height);
    return true;
  }
  float pastRadius = dot(fromRoot, fromRoot) + 2.0 * skinRadius * height;
  float fromCentre = sqrt(max(skinRadius * skinRadius + pastRadius, 0.0));
  float above = pastRadius / (fromCentre + skinRadius);
  if (above >= clearance) return false;
  if (fromCentre <= 1e-12) {
    point = anchor + skinNormal * clearance;
    return true;
  }
  outward = (fromRoot + skinNormal * skinRadius) / fromCentre;
  float grow = (clearance - above) / fromCentre;
  point += fromRoot * grow + skinNormal * (skinRadius * grow);
  return true;
}

// keepGuidesOffSkin in hair-fur.js.
void keepOffSkin() {
  for (int pass = 0; pass < ${SKIN_PASSES}; pass++) {
    bool lifted = false;
    for (int point = 1; point < pointCount; point++) {
      vec3 outward;
      if (!liftOffSkin(current[point], outward)) continue;
      lifted = true;
      velocity[point] -= min(0.0, dot(velocity[point], outward)) * outward;
    }
    if (!lifted) return;
    for (int point = 1; point < pointCount; point++) {
      vec3 along = current[point] - current[point - 1];
      float size = length(along);
      if (size >= 1e-12) current[point] = current[point - 1] + along * (restLength[point] / size);
    }
  }
}

// substep in hair-dynamics.js.
void substep(float substepsDone) {
  float seconds = motion.x;
  for (int point = 0; point < pointCount; point++) previous[point] = current[point];
  current[0] = goal[0];
  for (int point = 1; point < pointCount; point++) {
    vec3 acceleration = fieldAcceleration(current[point], velocity[point], substepsDone) + gravity.xyz;
    velocity[point] = velocity[point] * motion.y + acceleration * seconds;
    current[point] += velocity[point] * seconds;
  }
  if (motion.z > 0.0) {
    for (int point = 1; point < pointCount; point++) current[point] += (goal[point] - current[point]) * motion.z;
  }
  for (int iteration = 0; iteration < iterations; iteration++) {
    projectLengths(false);
    collide();
  }
  projectLengths(true);
  for (int point = 0; point < pointCount; point++) velocity[point] = (current[point] - previous[point]) / seconds;
}

void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  int guide = texel.y;
  vec4 corners = texelFetch(restData, ivec2(0, guide), 0);
  vec3 first = surfacePoint(corners.x);
  vec3 second = surfacePoint(corners.y);
  vec3 third = surfacePoint(corners.z);
  vec3 across = cross(second - first, third - first);
  // A triangle posed flat has no frame to carry the strand with: the strand stays where it was this step.
  if (length(across) < 1e-18) {
    nextPosition = texelFetch(positionData, texel, 0);
    nextVelocity = texelFetch(velocityData, texel, 0);
    return;
  }
  vec3 tangent = normalize(second - first);
  vec3 normal = normalize(across);
  mat3 faceAxes = mat3(tangent, cross(normal, tangent), normal);
  skinNormal = faceAxes * texelFetch(restData, ivec2(2, guide), 0).xyz;
  // The texel after the last point holds the skin normal under the root, which the ribbon pass turns children with.
  if (texel.x >= POINTS) {
    nextPosition = vec4(skinNormal, 0.0);
    nextVelocity = vec4(0.0);
    return;
  }
  vec3 weights = texelFetch(restData, ivec2(1, guide), 0).xyz;
  anchor = first * weights.x + second * weights.y + third * weights.z;
  skinRadius = corners.w;
  for (int point = 0; point < pointCount; point++) {
    vec4 rest = texelFetch(restData, ivec2(${REST_HEADER_TEXELS} + point, guide), 0);
    goal[point] = anchor + faceAxes * rest.xyz;
    restLength[point] = rest.w;
    current[point] = texelFetch(positionData, ivec2(point, guide), 0).xyz;
    velocity[point] = texelFetch(velocityData, ivec2(point, guide), 0).xyz;
  }
  for (int done = 0; done < substeps; done++) substep(float(done + 1));
  if (clearance >= 0.0) keepOffSkin();
  nextPosition = vec4(current[texel.x], 1.0);
  nextVelocity = vec4(velocity[texel.x], 0.0);
}
`;
}

/**
 * The fixed part of every guide as one float texture, a row a guide (4 numbers a texel): the 3 surface vertices of its
 * triangle and the radius of the skin ball (0 for flat skin); its place in the triangle; its skin normal in the frame
 * of the triangle; then every point of its groomed shape in that frame with the rest length of the segment that ends
 * there. Returns `{ data, width, height }`.
 */
export function packFurGuideRest(simulation) {
  if (!simulation?.fur || !simulation.state) throw new TypeError('packFurGuideRest needs the simulation that createFurSimulation returned.');
  const { fur, state } = simulation;
  const points = fur.pointsPerStrand;
  const width = REST_HEADER_TEXELS + points;
  const data = new Float32Array(width * fur.guideCount * 4);
  fur.guides.forEach((guide, index) => {
    const start = index * width * 4;
    for (let corner = 0; corner < 3; corner++) {
      data[start + corner] = fur.indices[guide.face * 3 + corner];
      data[start + 4 + corner] = guide.barycentric[corner];
      data[start + 8 + corner] = guide.skin.normal[corner];
    }
    data[start + 3] = Number.isFinite(guide.skin.radius) ? guide.skin.radius : FLAT_SKIN_RADIUS;
    for (let point = 0; point < points; point++) {
      const texel = start + (REST_HEADER_TEXELS + point) * 4;
      for (let axis = 0; axis < 3; axis++) data[texel + axis] = guide.local[point * 3 + axis];
      data[texel + 3] = state.restLengths[index * points + point];
    }
  });
  return { data, width, height: fur.guideCount };
}

function seedOf(field, channel) {
  return (Math.imul(field.seed ^ SEED_MIXER, 0x85ebca6b) ^ Math.imul(channel + 1, 0xc2b2ae35)) >>> 0;
}

/**
 * Force fields as the numbers the solver shader takes, for a step that starts at `time` with substeps of
 * `stepSeconds`: `kinds` (wind 0, turbulence 1, vortex 2, drag 3, magnet 4), `vectors` (direction or axis, strength),
 * `places` (position, falloff), `shapes` (radius, turbulence scale, the fraction of a cycle the turbulence has drifted
 * and how far it drifts a substep), `seeds` (the lattice seed of each axis) and `drifted` (the whole cycles drifted).
 * `fields` are normalized fields; the shaped types (harmonic, charge, lennardJones, guide, texture) only run in
 * `stepFur`.
 */
export function packFurFields(fields, time, stepSeconds) {
  const most = FORCE_FIELD_LIMITS.maxFields;
  const packed = { count: fields.length, kinds: new Int32Array(most), vectors: new Float32Array(most * 4), places: new Float32Array(most * 4), shapes: new Float32Array(most * 4), seeds: new Uint32Array(most * 3), drifted: new Int32Array(most) };
  fields.forEach((field, index) => {
    if (!FORCE_FIELD_TYPES.includes(field.type)) {
      throw new RangeError(`Fur force field ${index + 1} is a ${field.type} field, which the GPU solver does not run (it runs ${FORCE_FIELD_TYPES.join(', ')}); step this fur with stepFur instead.`);
    }
    packed.kinds[index] = FIELD_KINDS[field.type];
    packed.vectors.set(field.direction ?? field.axis ?? [0, 0, 0], index * 4);
    packed.vectors[index * 4 + 3] = field.strength;
    packed.places.set(field.position, index * 4);
    packed.places[index * 4 + 3] = field.falloff;
    packed.shapes[index * 4] = field.radius;
    if (field.type !== 'turbulence') return;
    const drift = time * field.rate;
    packed.drifted[index] = Math.floor(drift);
    packed.shapes.set([field.scale, drift - Math.floor(drift), field.rate * stepSeconds], index * 4 + 1);
    for (let channel = 0; channel < 3; channel++) packed.seeds[index * 3 + channel] = seedOf(field, channel);
  });
  return packed;
}

/**
 * Ball and capsule colliders as the numbers the solver shader takes: `starts` (the start of the axis and the radius)
 * and `ends` (a ball ends where it starts). `colliders` are normalized colliders; a mesh collider only runs in
 * `stepFur`.
 */
export function packFurColliders(colliders) {
  const most = STRAND_DYNAMICS_LIMITS.maxColliders;
  const packed = { count: colliders.length, starts: new Float32Array(most * 4), ends: new Float32Array(most * 3) };
  colliders.forEach((collider, index) => {
    if (collider.kind === 'mesh') throw new RangeError(`Fur collider ${index + 1} is a mesh, which the GPU solver does not run (it runs balls and capsules); step this fur with stepFur instead.`);
    packed.starts.set(collider.start ?? collider.center, index * 4);
    packed.starts[index * 4 + 3] = collider.radius;
    packed.ends.set(collider.end ?? collider.center, index * 3);
  });
  return packed;
}

// The guide velocities in the layout of packFurGuides: a row a guide, a texel a point, and one spare texel.
function packVelocities(simulation) {
  const { fur, state } = simulation;
  const points = fur.pointsPerStrand;
  const data = new Float32Array(fur.guideCount * (points + 1) * 4);
  for (let guide = 0; guide < fur.guideCount; guide++) {
    for (let point = 0; point < points; point++) {
      for (let axis = 0; axis < 3; axis++) data[(guide * (points + 1) + point) * 4 + axis] = state.velocities[(guide * points + point) * 3 + axis];
    }
  }
  return data;
}

function usableContext(renderer) {
  const context = renderer?.backend === 'webgl2' ? renderer.glContext : renderer?.context;
  if (typeof context?.drawBuffers !== 'function') throw new Error('The fur solver draws into float textures with WebGL2 and this renderer has no WebGL2 context; step the fur with stepFur instead.');
  return context;
}

/**
 * A solver that steps the guides of a fur on the GPU. `simulation` is what `createFurSimulation` returned, with its
 * gravity, damping, stiffness, friction, substeps and iterations; the guides start from where the simulation is, so it
 * may settle with `stepFur` first.
 *
 * Returns `{ simulation, step, read, textures, dispose }`. `step(renderer, dt, { positions, fields, colliders })` takes
 * what `stepFur` takes and does the same step on the GPU of the renderer: `positions` is the surface posed now, `fields`
 * may be wind, turbulence, vortex, drag and magnet, `colliders` balls and capsules. Pass the solver to the `update` of
 * `createFurRibbons` as `solver`, and the ribbons read the guides where they are. The guides of the simulation itself
 * stand still meanwhile: `read(renderer)` copies the guides and their speeds back into it (it waits for the GPU, so
 * keep it out of a frame) for `readFur`, a check or a save. Stepping the simulation with `stepFur` after that does not
 * reach the solver; make a new one to go back to the GPU. It needs WebGL2 and EXT_color_buffer_float.
 */
export function createFurSolver(simulation) {
  if (!simulation?.fur || !simulation.state) throw new TypeError('createFurSolver needs the simulation that createFurSimulation returned.');
  const { fur, state } = simulation;
  const points = fur.pointsPerStrand;
  const width = points + 1;
  let resources = null;
  let surfaceData = null;
  let surfaceStale = true;

  function target(context, guides, speeds) {
    const framebuffer = context.createFramebuffer();
    const textures = { guides: floatTexture(context, width, fur.guideCount, guides), speeds: floatTexture(context, width, fur.guideCount, speeds) };
    context.bindFramebuffer(context.FRAMEBUFFER, framebuffer);
    context.framebufferTexture2D(context.FRAMEBUFFER, context.COLOR_ATTACHMENT0, context.TEXTURE_2D, textures.guides, 0);
    context.framebufferTexture2D(context.FRAMEBUFFER, context.COLOR_ATTACHMENT1, context.TEXTURE_2D, textures.speeds, 0);
    context.drawBuffers([context.COLOR_ATTACHMENT0, context.COLOR_ATTACHMENT1]);
    if (context.checkFramebufferStatus(context.FRAMEBUFFER) !== context.FRAMEBUFFER_COMPLETE) throw new Error('The fur solver could not draw into its float textures on this GPU; step the fur with stepFur instead.');
    return { framebuffer, ...textures };
  }

  // Everything is made in the state the simulation is in now, so a fur that settled on the CPU carries on from there.
  function prepare(context) {
    if (!context.getExtension('EXT_color_buffer_float')) throw new Error('The fur solver draws into float textures, which need EXT_color_buffer_float, and this browser or GPU does not offer it; step the fur with stepFur instead.');
    const rest = packFurGuideRest(simulation);
    const program = linkedProgram(context, VERTEX_SHADER, fragmentShader(points), 'fur solver');
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[0]);
    const names = ['positionData', 'velocityData', 'restData', 'surfaceData', 'pointCount', 'substeps', 'iterations', 'motion', 'gravity', 'clearance', 'fieldCount', 'fieldKind', 'fieldVector', 'fieldPlace', 'fieldShape', 'fieldSeed', 'fieldDriftWhole', 'colliderCount', 'colliderStart', 'colliderEnd'];
    resources = {
      context,
      program,
      vertexArray: context.createVertexArray(),
      restTexture: floatTexture(context, rest.width, rest.height, rest.data),
      surfaceTexture: null,
      now: target(context, packFurGuides(simulation), packVelocities(simulation)),
      next: target(context, null, null),
      uniforms: Object.fromEntries(names.map(name => [name, context.getUniformLocation(program, name)])),
    };
  }

  function uploadSurface(context) {
    const surface = simulation.surfacePositions;
    const rows = textureHeight(surface.length / 3);
    surfaceData ??= new Float32Array(DATA_WIDTH * rows * 4);
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[3]);
    if (resources.surfaceTexture) {
      context.bindTexture(context.TEXTURE_2D, resources.surfaceTexture);
      context.texSubImage2D(context.TEXTURE_2D, 0, 0, 0, DATA_WIDTH, rows, context.RGBA, context.FLOAT, packSurface(surface, surfaceData));
    } else {
      resources.surfaceTexture = floatTexture(context, DATA_WIDTH, rows, packSurface(surface, surfaceData));
    }
    surfaceStale = false;
  }

  function setUniforms(context, stepSeconds, fields, colliders) {
    const { uniforms } = resources;
    const { options } = state;
    const pull = options.stiffness >= 1 ? 1 : 1 - Math.pow(1 - options.stiffness, stepSeconds * STIFFNESS_RATE);
    ['positionData', 'velocityData', 'restData', 'surfaceData'].forEach((name, index) => context.uniform1i(uniforms[name], TEXTURE_UNITS[index]));
    context.uniform1i(uniforms.pointCount, points);
    context.uniform1i(uniforms.substeps, options.substeps);
    context.uniform1i(uniforms.iterations, options.iterations);
    context.uniform4f(uniforms.motion, stepSeconds, Math.max(0, 1 - options.damping * stepSeconds), pull, options.friction);
    context.uniform4f(uniforms.gravity, options.gravity[0], options.gravity[1], options.gravity[2], options.strandRadius);
    context.uniform1f(uniforms.clearance, fur.settings.skinClearance ?? -1);
    context.uniform1i(uniforms.fieldCount, fields.count);
    context.uniform1iv(uniforms.fieldKind, fields.kinds);
    context.uniform4fv(uniforms.fieldVector, fields.vectors);
    context.uniform4fv(uniforms.fieldPlace, fields.places);
    context.uniform4fv(uniforms.fieldShape, fields.shapes);
    context.uniform3uiv(uniforms.fieldSeed, fields.seeds);
    context.uniform1iv(uniforms.fieldDriftWhole, fields.drifted);
    context.uniform1i(uniforms.colliderCount, colliders.count);
    context.uniform4fv(uniforms.colliderStart, colliders.starts);
    context.uniform3fv(uniforms.colliderEnd, colliders.ends);
  }

  function draw(context) {
    const { now, next } = resources;
    const bound = [now.guides, now.speeds, resources.restTexture, resources.surfaceTexture];
    bound.forEach((texture, index) => {
      context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[index]);
      context.bindTexture(context.TEXTURE_2D, texture);
    });
    context.bindFramebuffer(context.FRAMEBUFFER, next.framebuffer);
    context.viewport(0, 0, width, fur.guideCount);
    context.bindVertexArray(resources.vertexArray);
    context.drawArrays(context.TRIANGLES, 0, 3);
    resources.now = next;
    resources.next = now;
  }

  // Runs `work` on the context of the renderer with the textures made and the surface current, and puts the state back.
  function onContext(renderer, work) {
    const context = usableContext(renderer);
    if (resources && resources.context !== context) throw new Error('This fur solver belongs to another renderer; make one createFurSolver for each renderer.');
    const saved = savedState(context, TEXTURE_UNITS, { targets: true });
    try {
      if (!resources) prepare(context);
      if (surfaceStale) uploadSurface(context);
      return work(context);
    } finally {
      restoreState(context, saved);
    }
  }

  function step(renderer, dt, { positions, fields, colliders } = {}) {
    checkedRange(dt, 'Fur step dt (seconds)', 1e-6, STRAND_DYNAMICS_LIMITS.maxStepSeconds);
    const { options } = state;
    if (fields !== undefined) options.fields = normalizeForceFields(fields, 'Fur force fields');
    if (colliders !== undefined) options.colliders = normalizeStrandOptions({ colliders }).colliders;
    const stepSeconds = dt / options.substeps;
    const packedFields = packFurFields(options.fields, state.time, stepSeconds);
    const packedColliders = packFurColliders(options.colliders);
    onContext(renderer, context => {
      // The guides are seeded on the surface the simulation stood on, then the surface moves under them.
      if (positions !== undefined) {
        poseFur(simulation, positions, { goals: false });
        uploadSurface(context);
      }
      context.useProgram(resources.program);
      setUniforms(context, stepSeconds, packedFields, packedColliders);
      draw(context);
    });
    for (let count = 0; count < options.substeps; count++) state.time += stepSeconds;
    return simulation;
  }

  function textures(renderer) {
    return onContext(renderer, () => ({ guides: resources.now.guides, surface: resources.surfaceTexture }));
  }

  function readInto(context, attachment, out) {
    const texels = new Float32Array(points * fur.guideCount * 4);
    context.readBuffer(attachment);
    context.readPixels(0, 0, points, fur.guideCount, context.RGBA, context.FLOAT, texels);
    for (let index = 0; index < points * fur.guideCount; index++) {
      for (let axis = 0; axis < 3; axis++) out[index * 3 + axis] = texels[index * 4 + axis];
    }
  }

  function read(renderer) {
    if (!resources) return simulation;
    onContext(renderer, context => {
      context.bindFramebuffer(context.READ_FRAMEBUFFER, resources.now.framebuffer);
      readInto(context, context.COLOR_ATTACHMENT1, state.velocities);
      readInto(context, context.COLOR_ATTACHMENT0, state.positions);
    });
    // The groomed shape the CPU solver pulls toward is carried onto the pose only now.
    return poseFur(simulation, simulation.surfacePositions);
  }

  function dispose() {
    if (!resources) return;
    const { context } = resources;
    context.deleteProgram(resources.program);
    context.deleteVertexArray(resources.vertexArray);
    for (const { framebuffer, guides, speeds } of [resources.now, resources.next]) {
      context.deleteFramebuffer(framebuffer);
      context.deleteTexture(guides);
      context.deleteTexture(speeds);
    }
    for (const texture of [resources.restTexture, resources.surfaceTexture]) context.deleteTexture(texture);
    resources = null;
    surfaceStale = true;
  }

  return { simulation, step, read, textures, dispose };
}
