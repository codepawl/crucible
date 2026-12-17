// Fur ribbons built on the GPU. `readFur`, `smoothStrands` and `buildStrandRibbons` walk every strand on the CPU and
// upload every vertex each frame; here a transform feedback pass does the same sums in a vertex shader and writes the
// ribbon vertices straight into the buffers the renderer already draws from. Each frame uploads only the simulated
// guide points and the posed surface vertices, so the shadow, depth and colour passes run unchanged. With the solver
// of hair-gpu-solver.js the guides never leave the GPU and nothing of the fur is uploaded.

import { furGuideSkinNormals, readFur } from './hair-fur.js';
import { checkedRange } from './hair-dynamics.js';
import { DATA_WIDTH, floatTexture, linkedProgram, packSurface, restoreState, savedState, textureHeight } from './hair-gpu-context.js';
import { buildStrandRibbons, normalizeRibbonOptions, smoothStrands } from './hair-ribbons.js';
import { markLiveGeometry } from './live-geometry.js';

const CHILD_HEADER_TEXELS = 5;
const FLAT_SKIN_RADIUS = 0;
const TEXTURE_UNITS = [0, 1, 2];

const VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D childData;
uniform sampler2D guideData;
uniform sampler2D surfaceData;
uniform int guideCount;
uniform int points;
uniform int subdivisions;
uniform int childTexels;
uniform int keptStrands;
uniform vec3 eye;
uniform float clump;
uniform float clearance;
uniform vec4 width;
out vec3 ribbonPosition;
out vec3 ribbonTangent;

const int DATA_WIDTH = ${DATA_WIDTH};

int strand;
bool isGuide;
int childBase;
vec3 root;
vec3 skinNormal;
float skinRadius;
mat3 faceAxes;
float lengthScale;
ivec3 guideIds;
vec3 guideWeights;
int guideTotal;
mat3 turns[3];
vec3 guideRoots[3];
vec3 cache[6];
int cacheBase;

vec4 childTexel(int index) {
  int at = childBase + index;
  return texelFetch(childData, ivec2(at % DATA_WIDTH, at / DATA_WIDTH), 0);
}

vec3 surfacePoint(float vertex) {
  int at = int(vertex + 0.5);
  return texelFetch(surfaceData, ivec2(at % DATA_WIDTH, at / DATA_WIDTH), 0).xyz;
}

vec3 guidePoint(int guide, int point) {
  return texelFetch(guideData, ivec2(point, guide), 0).xyz;
}

// The smallest rotation that takes one unit normal onto another (writeTurnBetween in hair-fur.js).
mat3 turnBetween(vec3 from, vec3 to) {
  float cosine = dot(from, to);
  if (cosine <= -0.999) return mat3(1.0);
  vec3 axis = cross(from, to);
  float share = 1.0 / (1.0 + cosine);
  return mat3(
    cosine + axis.x * axis.x * share, axis.y * axis.x * share + axis.z, axis.z * axis.x * share - axis.y,
    axis.x * axis.y * share - axis.z, cosine + axis.y * axis.y * share, axis.z * axis.y * share + axis.x,
    axis.x * axis.z * share + axis.y, axis.y * axis.z * share - axis.x, cosine + axis.z * axis.z * share);
}

void readChild() {
  vec4 corners = childTexel(0);
  vec4 weights = childTexel(1);
  vec4 ids = childTexel(2);
  vec3 first = surfacePoint(corners.x);
  vec3 second = surfacePoint(corners.y);
  vec3 third = surfacePoint(corners.z);
  vec3 tangent = normalize(second - first);
  vec3 normal = normalize(cross(second - first, third - first));
  faceAxes = mat3(tangent, cross(normal, tangent), normal);
  root = first * weights.x + second * weights.y + third * weights.z;
  skinRadius = weights.w;
  lengthScale = corners.w;
  skinNormal = faceAxes * childTexel(4).xyz;
  guideIds = ivec3(ids.xyz + 0.5);
  guideTotal = int(ids.w + 0.5);
  guideWeights = childTexel(3).xyz;
  for (int slot = 0; slot < 3; slot++) {
    guideRoots[slot] = guidePoint(guideIds[slot], 0);
    turns[slot] = turnBetween(guidePoint(guideIds[slot], points), skinNormal);
  }
}

// liftOffSkin in hair-fur.js. The height above the ball is found without subtracting its radius from a distance, so
// nearly flat skin (a radius of hundreds of metres) keeps its digits in 32-bit floats.
vec3 liftOffSkin(vec3 point) {
  vec3 fromRoot = point - root;
  float height = dot(fromRoot, skinNormal);
  if (skinRadius <= 0.0) return height < clearance ? point + skinNormal * (clearance - height) : point;
  float pastRadius = dot(fromRoot, fromRoot) + 2.0 * skinRadius * height;
  float fromCentre = sqrt(max(skinRadius * skinRadius + pastRadius, 0.0));
  float above = pastRadius / (fromCentre + skinRadius);
  if (above >= clearance) return point;
  if (fromCentre <= 1e-12) return root + skinNormal * clearance;
  float grow = (clearance - above) / fromCentre;
  return point + fromRoot * grow + skinNormal * (skinRadius * grow);
}

vec3 controlPoint(int point) {
  if (isGuide) return guidePoint(strand, point);
  float along = float(point) / float(points - 1);
  vec3 offset = vec3(0.0);
  for (int slot = 0; slot < guideTotal; slot++) {
    offset += guideWeights[slot] * (turns[slot] * (guidePoint(guideIds[slot], point) - guideRoots[slot]));
  }
  vec3 free = root + offset * lengthScale;
  vec3 result = free + (guidePoint(guideIds[0], point) - free) * (clump * along * along) + faceAxes * childTexel(${CHILD_HEADER_TEXELS} + point).xyz;
  return clearance >= 0.0 && point > 0 ? liftOffSkin(result) : result;
}

int segmentOf(int smoothIndex) {
  return min(smoothIndex / subdivisions, points - 2);
}

vec3 cachedPoint(int point) {
  return cache[clamp(point, 0, points - 1) - cacheBase];
}

// One point of the Catmull-Rom curve through the control points (smoothStrands in hair-ribbons.js).
vec3 smoothPoint(int smoothIndex) {
  int segment = segmentOf(smoothIndex);
  float t = float(smoothIndex - segment * subdivisions) / float(subdivisions);
  vec3 before = cachedPoint(segment - 1);
  vec3 start = cachedPoint(segment);
  vec3 end = cachedPoint(segment + 1);
  vec3 after = cachedPoint(segment + 2);
  return 0.5 * (2.0 * start + (end - before) * t + (2.0 * before - 5.0 * start + 4.0 * end - after) * t * t + (3.0 * start - before - 3.0 * end + after) * t * t * t);
}

void main() {
  int lastSmooth = (points - 1) * subdivisions;
  int verticesPerStrand = (lastSmooth + 1) * 2;
  strand = gl_VertexID / verticesPerStrand;
  int within = gl_VertexID - strand * verticesPerStrand;
  int smoothIndex = within / 2;
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
  // A strand thinned away keeps its vertices, all on one point, so its triangles cover nothing.
  if (strand >= keptStrands) {
    ribbonPosition = guidePoint(0, 0);
    ribbonTangent = vec3(0.0, 1.0, 0.0);
    return;
  }
  isGuide = strand < guideCount;
  if (!isGuide) {
    childBase = (strand - guideCount) * childTexels;
    readChild();
  }
  int before = max(smoothIndex - 1, 0);
  int after = min(smoothIndex + 1, lastSmooth);
  cacheBase = segmentOf(before) - 1;
  int cached = segmentOf(after) + 3 - cacheBase;
  for (int index = 0; index < cached; index++) {
    cache[index] = controlPoint(clamp(cacheBase + index, 0, points - 1));
  }
  vec3 point = smoothPoint(smoothIndex);
  vec3 tangent = smoothPoint(after) - smoothPoint(before);
  float tangentLength = length(tangent);
  if (tangentLength > 0.0) tangent /= tangentLength;
  vec3 toEye = eye - point;
  vec3 across = cross(tangent, toEye);
  float acrossLength = length(across);
  float along = float(smoothIndex) / float(lastSmooth);
  float halfWidth = (width.x + (width.y - width.x) * along) * 0.5 * width.z;
  halfWidth = max(halfWidth, 0.5 * width.w * length(toEye));
  across *= halfWidth / (acrossLength > 0.0 ? acrossLength : 1.0);
  ribbonPosition = point + across * (float(within - smoothIndex * 2) * 2.0 - 1.0);
  ribbonTangent = tangent;
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision lowp float;
void main() {}
`;

/**
 * The fixed part of every child strand as one float texture (4 numbers a texel, `texelsPerChild` texels a child, rows
 * of 2,048 texels): the 3 surface vertices of its triangle and its length scale; its place in the triangle and the
 * radius of the skin ball (0 for flat skin); its guides and how many; their weights; its skin normal in the frame of
 * the triangle; then its own coil and frizz offset for every point. Returns `{ data, width, height, texelsPerChild }`.
 */
export function packFurChildren(fur) {
  if (!fur || !Array.isArray(fur.children)) throw new TypeError('packFurChildren needs the fur that growFur returned.');
  const texelsPerChild = CHILD_HEADER_TEXELS + fur.pointsPerStrand;
  const height = textureHeight(fur.children.length * texelsPerChild);
  const data = new Float32Array(DATA_WIDTH * height * 4);
  fur.children.forEach((child, index) => {
    const start = index * texelsPerChild * 4;
    for (let corner = 0; corner < 3; corner++) {
      data[start + corner] = fur.indices[child.face * 3 + corner];
      data[start + 4 + corner] = child.barycentric[corner];
      data[start + 16 + corner] = child.skin.normal[corner];
    }
    data[start + 3] = child.scale;
    data[start + 7] = Number.isFinite(child.skin.radius) ? child.skin.radius : FLAT_SKIN_RADIUS;
    data[start + 11] = child.guides.length;
    for (let slot = 0; slot < child.guides.length; slot++) {
      data[start + 8 + slot] = child.guides[slot];
      data[start + 12 + slot] = child.weights[slot];
    }
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      for (let axis = 0; axis < 3; axis++) data[start + (CHILD_HEADER_TEXELS + point) * 4 + axis] = child.offsets[point * 3 + axis];
    }
  });
  return { data, width: DATA_WIDTH, height, texelsPerChild };
}

/**
 * The simulated guides as one float texture, a row a guide: its points now, then the skin normal under its root.
 * Writes into `out` (a Float32Array of guides x (points + 1) x 4) when given. This is all the fur uploads each frame,
 * besides the posed surface.
 */
export function packFurGuides(simulation, out) {
  const { fur, state } = simulation;
  const points = fur.pointsPerStrand;
  const rowLength = (points + 1) * 4;
  const data = out ?? new Float32Array(fur.guideCount * rowLength);
  const normals = furGuideSkinNormals(simulation);
  for (let guide = 0; guide < fur.guideCount; guide++) {
    for (let point = 0; point < points; point++) {
      for (let axis = 0; axis < 3; axis++) data[guide * rowLength + point * 4 + axis] = state.positions[(guide * points + point) * 3 + axis];
    }
    for (let axis = 0; axis < 3; axis++) data[guide * rowLength + points * 4 + axis] = normals[guide * 3 + axis];
  }
  return data;
}

// A sphere around the guides, grown by the longest strand: children and their offsets stay within that of a guide.
function boundsOf(simulation) {
  const { fur, state } = simulation;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < simulation.guidePoints * 3; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], state.positions[index + axis]);
      maximum[axis] = Math.max(maximum[axis], state.positions[index + axis]);
    }
  }
  const center = minimum.map((value, axis) => (value + maximum[axis]) / 2);
  return { center, radius: Math.hypot(...maximum.map((value, axis) => value - center[axis])) + fur.settings.length[1] };
}

// A sphere around the posed surface, grown by the longest strand twice: a guide reaches that far from its root and a
// child that far from its guides. This is the bound when the guides live on the GPU and the CPU copy is stale.
function boundsOfSurface(simulation) {
  const positions = simulation.surfacePositions;
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], positions[index + axis]);
      maximum[axis] = Math.max(maximum[axis], positions[index + axis]);
    }
  }
  const center = minimum.map((value, axis) => (value + maximum[axis]) / 2);
  return { center, radius: Math.hypot(...maximum.map((value, axis) => value - center[axis])) + 2 * simulation.fur.settings.length[1] };
}

function compiledProgram(context) {
  return linkedProgram(context, VERTEX_SHADER, FRAGMENT_SHADER, 'fur ribbon', program => context.transformFeedbackVaryings(program, ['ribbonPosition', 'ribbonTangent'], context.SEPARATE_ATTRIBS));
}

function checkedEye(eye) {
  if (!Array.isArray(eye) || eye.length !== 3 || !eye.every(Number.isFinite)) throw new RangeError('Fur ribbons need eye, the camera position [x, y, z]: ribbons turn to face it.');
  return eye;
}

/**
 * Fur ribbons that the GPU rebuilds each frame. `simulation` is what `createFurSimulation` returned. Options: the look
 * of `buildStrandRibbons` (`rootWidth`, `tipWidth`, `rootColor`, `tipColor`, `colorVariation`, `rootShade`),
 * `subdivisions` (1 to 8, default 2, the pieces `smoothStrands` cuts each segment into) and `eye` (where the camera
 * starts, default [0, 0, 1]).
 *
 * Returns `{ geometry, strandCount, update, dispose }`. Put `geometry` in a part with the `hair` material tag and
 * `doubleSided: true`, give the part to the renderer, then after every `stepFur` call
 * `update(renderer, part, { eye })` before rendering. `keep` (above 0 to 1, default 1) draws only that share of the
 * strands, the same ones each time and spread evenly over the skin, and `widen` (default 1 / keep) makes the kept
 * strands that much wider so the coat covers as much; `leastWidthAngle` (radians, default 0) is the narrowest a ribbon
 * may look from the eye, such as the angle of one pixel, which stops far fur from breaking into dots. `solver` is the
 * `createFurSolver` that steps this fur on the GPU: the ribbons then read its guides there and upload nothing.
 * `update` returns how many strands it kept. The arrays of `geometry` keep the fur at rest: the moving fur lives only
 * on the GPU.
 */
export function createFurRibbons(simulation, options = {}) {
  if (!simulation?.fur || !simulation.state) throw new TypeError('createFurRibbons needs the simulation that createFurSimulation returned.');
  const { fur } = simulation;
  const subdivisions = options.subdivisions ?? 2;
  const look = normalizeRibbonOptions(options);
  const smooth = smoothStrands(readFur(simulation), fur.strandCount, fur.pointsPerStrand, subdivisions);
  const geometry = buildStrandRibbons(smooth.points, fur.strandCount, smooth.pointsPerStrand, { ...look, eye: checkedEye(options.eye ?? [0, 0, 1]) });
  const verticesPerStrand = smooth.pointsPerStrand * 2;
  const guideRow = new Float32Array(fur.guideCount * (fur.pointsPerStrand + 1) * 4);
  let surfaceData = null;
  let resources = null;
  let lastKept = fur.strandCount;

  function prepare(context) {
    const children = packFurChildren(fur);
    const program = compiledProgram(context);
    const uniform = name => context.getUniformLocation(program, name);
    resources = {
      context,
      program,
      vertexArray: context.createVertexArray(),
      feedback: context.createTransformFeedback(),
      childTexture: floatTexture(context, children.width, children.height, children.data),
      guideTexture: floatTexture(context, fur.pointsPerStrand + 1, fur.guideCount, null),
      surfaceTexture: null,
      texelsPerChild: children.texelsPerChild,
      uniforms: Object.fromEntries(['childData', 'guideData', 'surfaceData', 'guideCount', 'points', 'subdivisions', 'childTexels', 'keptStrands', 'eye', 'clump', 'clearance', 'width'].map(name => [name, uniform(name)])),
    };
  }

  // The guides and the surface a solver on the GPU already holds: nothing is uploaded.
  function bindSolverInputs(context, textures) {
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[0]);
    context.bindTexture(context.TEXTURE_2D, resources.childTexture);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[1]);
    context.bindTexture(context.TEXTURE_2D, textures.guides);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[2]);
    context.bindTexture(context.TEXTURE_2D, textures.surface);
  }

  function uploadInputs(context) {
    const surface = simulation.surfacePositions;
    const rows = textureHeight(surface.length / 3);
    surfaceData ??= new Float32Array(DATA_WIDTH * rows * 4);
    context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[0]);
    context.bindTexture(context.TEXTURE_2D, resources.childTexture);
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[1]);
    context.bindTexture(context.TEXTURE_2D, resources.guideTexture);
    context.texSubImage2D(context.TEXTURE_2D, 0, 0, 0, fur.pointsPerStrand + 1, fur.guideCount, context.RGBA, context.FLOAT, packFurGuides(simulation, guideRow));
    context.activeTexture(context.TEXTURE0 + TEXTURE_UNITS[2]);
    if (resources.surfaceTexture) {
      context.bindTexture(context.TEXTURE_2D, resources.surfaceTexture);
      context.texSubImage2D(context.TEXTURE_2D, 0, 0, 0, DATA_WIDTH, rows, context.RGBA, context.FLOAT, packSurface(surface, surfaceData));
    } else {
      resources.surfaceTexture = floatTexture(context, DATA_WIDTH, rows, packSurface(surface, surfaceData));
    }
  }

  function setUniforms(context, eye, kept, widen, leastWidthAngle) {
    const { uniforms } = resources;
    context.uniform1i(uniforms.childData, TEXTURE_UNITS[0]);
    context.uniform1i(uniforms.guideData, TEXTURE_UNITS[1]);
    context.uniform1i(uniforms.surfaceData, TEXTURE_UNITS[2]);
    context.uniform1i(uniforms.guideCount, fur.guideCount);
    context.uniform1i(uniforms.points, fur.pointsPerStrand);
    context.uniform1i(uniforms.subdivisions, subdivisions);
    context.uniform1i(uniforms.childTexels, resources.texelsPerChild);
    context.uniform1i(uniforms.keptStrands, kept);
    context.uniform3f(uniforms.eye, eye[0], eye[1], eye[2]);
    context.uniform1f(uniforms.clump, fur.settings.clump);
    context.uniform1f(uniforms.clearance, fur.settings.skinClearance ?? -1);
    context.uniform4f(uniforms.width, look.rootWidth, look.tipWidth, widen, leastWidthAngle);
  }

  function writeRibbons(context, buffers, strands) {
    context.bindVertexArray(resources.vertexArray);
    context.bindBuffer(context.ARRAY_BUFFER, null);
    context.bindTransformFeedback(context.TRANSFORM_FEEDBACK, resources.feedback);
    context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 0, buffers.get('positions'));
    context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 1, buffers.get('normals'));
    context.enable(context.RASTERIZER_DISCARD);
    context.beginTransformFeedback(context.POINTS);
    context.drawArrays(context.POINTS, 0, strands * verticesPerStrand);
    context.endTransformFeedback();
    context.disable(context.RASTERIZER_DISCARD);
    context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 1, null);
    context.bindTransformFeedback(context.TRANSFORM_FEEDBACK, null);
  }

  function update(renderer, part, { eye, keep = 1, widen, leastWidthAngle = 0, solver } = {}) {
    checkedEye(eye);
    const share = checkedRange(keep, 'Fur keep (share of the strands drawn, above 0 to 1)', 1e-4, 1);
    const kept = Math.max(1, Math.min(fur.strandCount, Math.round(fur.strandCount * share)));
    const wider = checkedRange(widen ?? fur.strandCount / kept, 'Fur widen (times the ribbon width)', 0.01, 1000);
    const angle = checkedRange(leastWidthAngle, 'Fur leastWidthAngle (radians)', 0, 0.1);
    const buffers = renderer?.geometryBuffers?.get(geometry);
    if (!buffers) throw new Error(`Fur ribbons update a part the renderer already holds: put the geometry of createFurRibbons in a part and pass it to the renderer or replaceParts first${part?.name ? ` (${part.name})` : ''}.`);
    const context = renderer.context;
    if (typeof context?.transformFeedbackVaryings !== 'function') throw new Error('Fur ribbons are built with WebGL2 transform feedback and this renderer has no WebGL2 context; build them with readFur, smoothStrands and buildStrandRibbons instead.');
    if (resources && resources.context !== context) throw new Error('These fur ribbons belong to another renderer; make one createFurRibbons for each renderer.');
    if (solver !== undefined && solver?.simulation !== simulation) throw new Error('Fur ribbons take as solver the createFurSolver made for the same simulation.');
    const solved = solver?.textures(renderer);
    const state = savedState(context, TEXTURE_UNITS);
    try {
      if (!resources) prepare(context);
      if (solved) bindSolverInputs(context, solved);
      else uploadInputs(context);
      context.useProgram(resources.program);
      setUniforms(context, eye, kept, wider, angle);
      // Strands dropped since the last frame are written once more, so their vertices collapse.
      writeRibbons(context, buffers, Math.max(kept, lastKept));
    } finally {
      restoreState(context, state);
    }
    lastKept = kept;
    markLiveGeometry(geometry);
    const location = renderer.partLocations?.get(part);
    if (location?.batch) location.batch.bounds = solved ? boundsOfSurface(simulation) : boundsOf(simulation);
    renderer.shadowsDirty = true;
    return kept;
  }

  function dispose() {
    if (!resources) return;
    const { context } = resources;
    context.deleteProgram(resources.program);
    context.deleteVertexArray(resources.vertexArray);
    context.deleteTransformFeedback(resources.feedback);
    for (const texture of [resources.childTexture, resources.guideTexture, resources.surfaceTexture]) context.deleteTexture(texture);
    resources = null;
  }

  return { geometry, strandCount: fur.strandCount, update, dispose };
}

/**
 * The share of the strands worth drawing from `distance` (metres from the eye to the fur), when all of them are drawn
 * up to `fullDistance`: it falls with the distance to the power `falloff` and stops at `least` (default 0.1). The
 * default falloff of 1 keeps a widened ribbon as wide on screen as it was at `fullDistance`, so the coat does not turn
 * coarse; 2 follows the screen area the fur covers and shows as stringy locks. Pass the result as `keep` to the
 * `update` of `createFurRibbons`.
 */
export function furShareAtDistance(distance, fullDistance, { falloff = 1, least = 0.1 } = {}) {
  if (!(distance >= 0) || !(fullDistance > 0)) throw new RangeError(`furShareAtDistance takes a distance of 0 or more and a fullDistance above 0, in metres; found ${distance} and ${fullDistance}.`);
  const power = checkedRange(falloff, 'Fur falloff (power of the distance)', 0, 4);
  const floor = checkedRange(least, 'Fur least (smallest share kept, above 0 to 1)', 1e-4, 1);
  return Math.max(floor, Math.min(1, (fullDistance / Math.max(distance, 1e-9)) ** power));
}
