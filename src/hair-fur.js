// Fur that stays on a moving, deforming surface. Guide strands grow from seeded points on the surface (density, length,
// comb, curl, frizz) and are simulated by hair-dynamics.js; child strands are never solved and copy their nearest guides'
// shapes. Every strand stores its points in the frame of the triangle it grows from, so when the surface moves, turns or
// is skinned, each root is carried with its triangle and stays on the surface exactly.

import { createStrandRoots } from './hair.js';
import { checkedRange, checkedWhole, simulateStrands, stepStrands, STRAND_DYNAMICS_LIMITS } from './hair-dynamics.js';
import { createGenerator } from './particles.js';
import { normalizeForceFields } from './force-fields.js';

export const FUR_LIMITS = Object.freeze({
  maxGuides: 1024,
  maxChildrenPerGuide: 64,
  maxStrands: 50000,
  minPoints: 3,
  maxPoints: 32,
  maxSurfaceVertices: 500000,
  neighbours: 3,
});

const TWO_PI = Math.PI * 2;
const ZERO_AREA = 1e-18;
const MINIMUM_LENGTH = 0.001;
// A root on flat or hollow skin keeps its strand above the plane of its triangle.
const FLAT_SKIN = Infinity;
const FLATTEST_SKIN_RADIUS = 1000;
// Lifting a point off the skin stretches its segment and restoring the length can sink it again: rounds of both settle
// it. Fur whose roots lean lies close to the skin and needs more of them than fur that stands up: 3 left it 1.6 mm
// inside flat skin under a hard wind, 12 leave it outside. A strand that touches nothing stops after the first round.
// The GPU solver runs the same number of rounds.
export const SKIN_PASSES = 12;
const MAXIMUM_COMB_LENGTH = 10;

function checkedVector(value, label) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw new RangeError(`${label} must be 3 finite numbers [x, y, z]; found ${JSON.stringify(value)}.`);
  }
  return value;
}

function checkedLength(value) {
  const pair = typeof value === 'number' ? [value, value] : value;
  if (!Array.isArray(pair) || pair.length !== 2) {
    throw new RangeError(`Fur length must be metres or [shortest, longest] metres; found ${JSON.stringify(value)}.`);
  }
  checkedRange(pair[0], 'Fur shortest length (m)', 0.001, 2);
  checkedRange(pair[1], 'Fur longest length (m)', pair[0], 2);
  return pair;
}

function checkedSurface(surface) {
  if (surface === null || typeof surface !== 'object') {
    throw new TypeError('Fur surface must be { positions, normals, indices } in world space, such as a part geometry.');
  }
  const { positions, normals, indices } = surface;
  const vertexCount = positions?.length / 3;
  if (!Number.isInteger(vertexCount) || vertexCount < 3 || vertexCount > FUR_LIMITS.maxSurfaceVertices) {
    throw new RangeError(`Fur surface positions must hold 3 to ${FUR_LIMITS.maxSurfaceVertices} vertices (3 numbers each); found ${positions?.length} numbers.`);
  }
  if (normals?.length !== positions.length) throw new RangeError('Fur surface normals must hold one [x, y, z] per vertex, as many numbers as positions.');
  if (!indices || indices.length < 3 || indices.length % 3 !== 0) throw new RangeError('Fur surface indices must list whole triangles (a multiple of 3, at least 3).');
  return surface;
}

/** Validate the growth options into bounded plain values. */
export function normalizeFurOptions(options = {}) {
  if (options === null || typeof options !== 'object') throw new TypeError('Fur options must be an object such as { guides: 200, children: 24 }.');
  const guides = checkedWhole(options.guides ?? 200, 'Fur guides', 1, FUR_LIMITS.maxGuides);
  const children = checkedWhole(options.children ?? 16, 'Fur children per guide', 0, FUR_LIMITS.maxChildrenPerGuide);
  if (guides * (children + 1) > FUR_LIMITS.maxStrands) {
    throw new RangeError(`Fur of ${guides} guides with ${children} children each is ${guides * (children + 1)} strands; the limit is ${FUR_LIMITS.maxStrands}. Lower guides or children to at most ${Math.floor(FUR_LIMITS.maxStrands / guides) - 1} children per guide.`);
  }
  return {
    guides,
    children,
    points: checkedWhole(options.points ?? 8, 'Fur points per strand', FUR_LIMITS.minPoints, FUR_LIMITS.maxPoints),
    length: checkedLength(options.length ?? [0.06, 0.09]),
    spread: checkedRange(options.spread ?? 0.15, 'Fur spread (random lean, 0 to 1)', 0, 1),
    comb: checkedVector(options.comb ?? [0, -1, 0], 'Fur comb direction'),
    combAmount: checkedRange(options.combAmount ?? 0.35, 'Fur combAmount (0 straight out to 1 lying flat along comb)', 0, 1),
    combRoot: checkedRange(options.combRoot ?? 0.5, 'Fur combRoot (0 leaves the skin straight out to 1 leaving it along comb)', 0, 1),
    curl: checkedRange(options.curl ?? 0, 'Fur curl radius (fraction of the strand length)', 0, 0.5),
    curlTurns: checkedRange(options.curlTurns ?? 2, 'Fur curlTurns', 0, 16),
    frizz: checkedRange(options.frizz ?? 0, 'Fur frizz (fraction of the strand length)', 0, 0.5),
    clump: checkedRange(options.clump ?? 0.4, 'Fur clump (0 to 1)', 0, 1),
    lengthVariation: checkedRange(options.lengthVariation ?? 0.25, 'Fur lengthVariation (0 to 1)', 0, 1),
    seed: checkedWhole(options.seed ?? 1, 'Fur seed', 0, 4294967295),
    skinClearance: options.skinClearance === null ? null : checkedRange(options.skinClearance ?? 0.0005, 'Fur skinClearance (metres above the skin, or null to let strands pass it)', 0, 0.05),
    density: options.density ?? null,
    lengthMap: options.lengthMap ?? null,
    combMap: options.combMap ?? null,
  };
}

// A painted map: one number from 0 to 1 per surface vertex, or null for none.
function checkedVertexMap(map, vertexCount, label) {
  if (map === null) return null;
  if ((!Array.isArray(map) && !ArrayBuffer.isView(map)) || map.length !== vertexCount) {
    throw new RangeError(`${label} must hold one number from 0 to 1 per surface vertex (${vertexCount}); found ${map?.length ?? typeof map}.`);
  }
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (!(map[vertex] >= 0 && map[vertex] <= 1)) throw new RangeError(`${label} at vertex ${vertex} must be from 0 to 1; found ${map[vertex]}.`);
  }
  return map;
}

// A painted flow: one vector per surface vertex (3 numbers each), or null for none.
function checkedVectorMap(map, vertexCount, label) {
  if (map === null) return null;
  if ((!Array.isArray(map) && !ArrayBuffer.isView(map)) || map.length !== vertexCount * 3) {
    throw new RangeError(`${label} must hold one direction [x, y, z] per surface vertex (${vertexCount * 3} numbers); found ${map?.length ?? typeof map}.`);
  }
  for (let index = 0; index < map.length; index++) {
    if (!(Math.abs(map[index]) <= MAXIMUM_COMB_LENGTH)) throw new RangeError(`${label} number ${index} must be from -${MAXIMUM_COMB_LENGTH} to ${MAXIMUM_COMB_LENGTH}; found ${map[index]}.`);
  }
  return map;
}

// Where the fur lies toward at a root and how flat: the comb map blended across the triangle when it has a direction
// there, else the one comb of the whole coat. The length of a painted direction scales combAmount, up to lying flat.
function combAt(settings, indices, face, barycentric) {
  if (settings.combMap !== null) {
    const painted = [0, 1, 2].map(axis => [0, 1, 2].reduce((sum, corner) => sum + barycentric[corner] * settings.combMap[indices[face * 3 + corner] * 3 + axis], 0));
    const length = Math.hypot(painted[0], painted[1], painted[2]);
    if (length > 1e-9) return { direction: painted.map(value => value / length), amount: Math.min(1, settings.combAmount * length) };
  }
  return { direction: unit(settings.comb), amount: settings.combAmount };
}

// The length map at a root, blended across its triangle. A strand never gets shorter than a millimetre.
function mappedLength(length, settings, indices, face, barycentric) {
  if (settings.lengthMap === null) return length;
  const scale = [0, 1, 2].reduce((sum, corner) => sum + barycentric[corner] * settings.lengthMap[indices[face * 3 + corner]], 0);
  return Math.max(length * scale, MINIMUM_LENGTH);
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return length > 1e-12 ? [vector[0] / length, vector[1] / length, vector[2] / length] : [0, 1, 0];
};

function vertexAt(positions, vertex) {
  return [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
}

// Orthonormal frame of a triangle: unit first edge, unit normal and their cross product, plus its corners. Null when degenerate.
function faceFrame(positions, indices, face) {
  const corners = [0, 1, 2].map(corner => vertexAt(positions, indices[face * 3 + corner]));
  const edge = corners[1].map((value, axis) => value - corners[0][axis]);
  const other = corners[2].map((value, axis) => value - corners[0][axis]);
  const normalVector = cross(edge, other);
  if (Math.hypot(...normalVector) < ZERO_AREA) return null;
  const tangent = unit(edge);
  const normal = unit(normalVector);
  return { corners, tangent, normal, bitangent: cross(normal, tangent) };
}

function anchorOf(frame, barycentric) {
  return [0, 1, 2].map(axis => frame.corners.reduce((sum, corner, index) => sum + barycentric[index] * corner[axis], 0));
}

function toLocal(frame, vector) {
  return [dot(vector, frame.tangent), dot(vector, frame.bitangent), dot(vector, frame.normal)];
}

function toWorld(frame, local, out, offset) {
  for (let axis = 0; axis < 3; axis++) out[offset + axis] = local[0] * frame.tangent[axis] + local[1] * frame.bitangent[axis] + local[2] * frame.normal[axis];
}

// The skin near a root as a ball that touches the surface there. Its radius comes from how fast the vertex normals turn
// along the edges of the root's triangle: the flattest edge gives the largest ball, so a strand never sinks into the
// real surface where it curves less, and flat or hollow skin gives FLAT_SKIN (a plane). Its normal is the smooth
// (interpolated vertex) normal at the root, kept in the frame of the triangle so it turns with the posed surface; the
// flat normal of the triangle would put the ball off centre by up to half an edge.
function skinOf(surface, frame, face, barycentric) {
  const { normals, indices } = surface;
  const smooth = [0, 0, 0];
  for (let corner = 0; corner < 3; corner++) {
    const vertex = indices[face * 3 + corner] * 3;
    for (let axis = 0; axis < 3; axis++) smooth[axis] += barycentric[corner] * normals[vertex + axis];
  }
  const length = Math.hypot(smooth[0], smooth[1], smooth[2]);
  const normal = length > 1e-9 && dot(smooth, frame.normal) > 0 ? toLocal(frame, smooth.map(value => value / length)) : [0, 0, 1];
  return { radius: skinRadiusOf(surface, face), normal };
}

function skinRadiusOf(surface, face) {
  const { positions, normals, indices } = surface;
  let curvature = Infinity;
  for (let corner = 0; corner < 3; corner++) {
    const from = indices[face * 3 + corner] * 3;
    const to = indices[face * 3 + (corner + 1) % 3] * 3;
    const edge = [positions[to] - positions[from], positions[to + 1] - positions[from + 1], positions[to + 2] - positions[from + 2]];
    const turn = [normals[to] - normals[from], normals[to + 1] - normals[from + 1], normals[to + 2] - normals[from + 2]];
    const lengthSquared = dot(edge, edge);
    if (lengthSquared > 1e-24) curvature = Math.min(curvature, dot(turn, edge) / lengthSquared);
  }
  return Number.isFinite(curvature) && curvature > 1 / FLATTEST_SKIN_RADIUS ? 1 / curvature : FLAT_SKIN;
}

// Move the point at `offset` out of the skin near a root (`anchor`, unit `normal`, ball `radius`) to `clearance` above
// it. Returns whether it moved; `outward` then holds the unit direction it left along.
function liftOffSkin(points, offset, anchor, normal, radius, clearance, outward) {
  if (radius === FLAT_SKIN) {
    const height = (points[offset] - anchor[0]) * normal[0] + (points[offset + 1] - anchor[1]) * normal[1] + (points[offset + 2] - anchor[2]) * normal[2];
    if (height >= clearance) return false;
    for (let axis = 0; axis < 3; axis++) {
      points[offset + axis] += normal[axis] * (clearance - height);
      outward[axis] = normal[axis];
    }
    return true;
  }
  for (let axis = 0; axis < 3; axis++) outward[axis] = points[offset + axis] - (anchor[axis] - normal[axis] * radius);
  const distance = Math.hypot(outward[0], outward[1], outward[2]);
  const reach = radius + clearance;
  if (distance >= reach) return false;
  for (let axis = 0; axis < 3; axis++) {
    outward[axis] = distance > 1e-12 ? outward[axis] / distance : normal[axis];
    points[offset + axis] = anchor[axis] - normal[axis] * radius + outward[axis] * reach;
  }
  return true;
}

// The smallest rotation that takes the unit normal `from` onto the unit normal `to`, as 9 numbers (rows) at `offset` of
// `out`: how a strand's shape is carried from one place on a curved skin to another. Opposite normals keep the shape.
function writeTurnBetween(from, to, out, offset) {
  const cosine = dot(from, to);
  const axis = cosine > -0.999 ? cross(from, to) : [0, 0, 0];
  const diagonal = cosine > -0.999 ? cosine : 1;
  const share = cosine > -0.999 ? 1 / (1 + cosine) : 0;
  out[offset] = diagonal + axis[0] * axis[0] * share;
  out[offset + 1] = axis[0] * axis[1] * share - axis[2];
  out[offset + 2] = axis[0] * axis[2] * share + axis[1];
  out[offset + 3] = axis[1] * axis[0] * share + axis[2];
  out[offset + 4] = diagonal + axis[1] * axis[1] * share;
  out[offset + 5] = axis[1] * axis[2] * share - axis[0];
  out[offset + 6] = axis[2] * axis[0] * share - axis[1];
  out[offset + 7] = axis[2] * axis[1] * share + axis[0];
  out[offset + 8] = diagonal + axis[2] * axis[2] * share;
}

// One strand's rest polyline: it leaves the root along its lean, bends toward the comb direction, coils around its own
// axis by `curl` and jitters by `frizz`, all growing from zero at the root.
function growStrand(root, direction, length, settings, random, { direction: comb, amount: combAmount }) {
  const side = unit(Math.abs(dot(direction, [0, 1, 0])) < 0.95 ? cross(direction, [0, 1, 0]) : cross(direction, [1, 0, 0]));
  const up = cross(side, direction);
  const phase = random() * TWO_PI;
  const wave = frizzWave(random);
  const segment = length / (settings.points - 1);
  const spine = [root.slice()];
  const alongSkin = comb.map((value, axis) => value - dot(comb, direction) * direction[axis]);
  // combRoot leans the root itself: without it a strand always leaves the skin straight out and only bends over higher up.
  // Where the skin faces along the comb there is no way to lean, and the strand leaves straight out.
  const leaned = direction.map((value, axis) => value * (1 - settings.combRoot) + alongSkin[axis] * settings.combRoot);
  let heading = settings.combRoot > 0 && Math.hypot(leaned[0], leaned[1], leaned[2]) > 1e-9 ? unit(leaned) : direction.slice();
  for (let index = 1; index < settings.points; index++) {
    const along = index / (settings.points - 1);
    heading = unit(heading.map((value, axis) => value + alongSkin[axis] * combAmount * 1.6 / (settings.points - 1) * (1 + along)));
    spine.push(spine[index - 1].map((value, axis) => value + heading[axis] * segment));
  }
  return spine.map((point, index) => {
    const along = index / (settings.points - 1);
    const angle = phase + settings.curlTurns * TWO_PI * along;
    const coil = settings.curl * length * Math.min(1, along * 3);
    const jitter = settings.frizz * length * along;
    const [waveSide, waveUp] = wave(along);
    return point.map((value, axis) => value
      + coil * (Math.cos(angle) * side[axis] + Math.sin(angle) * up[axis])
      + jitter * (waveSide * side[axis] + waveUp * up[axis]));
  });
}

// Frizz is a smooth wander, two seeded waves across the strand, so a strand kinks gently instead of zigzagging point to point.
function frizzWave(random) {
  const frequencies = [0.5 + random(), 0.5 + random()];
  const phases = [random() * TWO_PI, random() * TWO_PI];
  return along => [Math.sin(frequencies[0] * TWO_PI * along + phases[0]), Math.sin(frequencies[1] * TWO_PI * along + phases[1])];
}

// Store a polyline in its face's frame: one local [tangent, bitangent, normal] offset per point from the root anchor.
function localPolyline(frame, anchor, polyline) {
  const local = new Float64Array(polyline.length * 3);
  polyline.forEach((point, index) => local.set(toLocal(frame, point.map((value, axis) => value - anchor[axis])), index * 3));
  return local;
}

function nearestGuides(root, guideRoots, count) {
  const ranked = [];
  for (let guide = 0; guide < guideRoots.length / 3; guide++) {
    const distance = Math.hypot(root[0] - guideRoots[guide * 3], root[1] - guideRoots[guide * 3 + 1], root[2] - guideRoots[guide * 3 + 2]);
    ranked.push({ guide, distance });
  }
  ranked.sort((left, right) => left.distance - right.distance || left.guide - right.guide);
  const nearest = ranked.slice(0, count);
  if (nearest[0].distance < 1e-12) return nearest.map((entry, index) => ({ ...entry, weight: index === 0 ? 1 : 0 }));
  const raw = nearest.map(entry => 1 / (entry.distance * entry.distance));
  const total = raw.reduce((sum, value) => sum + value, 0);
  return nearest.map((entry, index) => ({ ...entry, weight: raw[index] / total }));
}

// The smooth skin normal at a root on the posed surface, into `out`.
function skinNormalIn(frame, skin, out) {
  toWorld(frame, skin.normal, out, 0);
  return out;
}

// The groomed shape itself starts outside the skin, so the simulation is never pulled into it.
function liftPolylineOffSkin(polyline, anchor, normal, radius, clearance) {
  const outward = [0, 0, 0];
  for (let index = 1; index < polyline.length; index++) liftOffSkin(polyline[index], 0, anchor, normal, radius, clearance, outward);
}

function growGuides(surface, settings) {
  const roots = createStrandRoots({ count: settings.guides, seed: settings.seed, spread: settings.spread, length: settings.length }, surface.positions, surface.normals, surface.indices, settings.density);
  if (roots.count === 0) throw new RangeError('Fur density left no guide on the surface; raise the density map or the guide count.');
  const guides = [];
  for (let guide = 0; guide < roots.count; guide++) {
    const random = createGenerator(settings.seed ^ 0x2545f491, guide);
    const root = Array.from(roots.roots.subarray(guide * 3, guide * 3 + 3));
    const direction = Array.from(roots.directions.subarray(guide * 3, guide * 3 + 3));
    const face = roots.faces[guide];
    const barycentric = Array.from(roots.barycentrics.subarray(guide * 3, guide * 3 + 3));
    const frame = faceFrame(surface.positions, surface.indices, face);
    const polyline = growStrand(root, direction, mappedLength(roots.lengths[guide], settings, surface.indices, face, barycentric), settings, random, combAt(settings, surface.indices, face, barycentric));
    const anchor = anchorOf(frame, barycentric);
    const skin = skinOf(surface, frame, face, barycentric);
    if (settings.skinClearance !== null) liftPolylineOffSkin(polyline, anchor, skinNormalIn(frame, skin, [0, 0, 0]), skin.radius, settings.skinClearance);
    guides.push({ face, barycentric, polyline, skin, local: localPolyline(frame, anchor, polyline) });
  }
  return guides;
}

function growChildren(surface, settings, guides) {
  if (settings.children === 0) return [];
  const count = guides.length * settings.children;
  const roots = createStrandRoots({ count, seed: (settings.seed + 0x9e3779b9) >>> 0, spread: 0, length: [1, 1] }, surface.positions, surface.normals, surface.indices, settings.density);
  const guideRoots = new Float64Array(guides.length * 3);
  guides.forEach((guide, index) => guideRoots.set(guide.polyline[0], index * 3));
  const children = [];
  for (let child = 0; child < roots.count; child++) {
    const random = createGenerator(settings.seed ^ 0x68e31da4, child);
    const face = roots.faces[child];
    const barycentric = Array.from(roots.barycentrics.subarray(child * 3, child * 3 + 3));
    const frame = faceFrame(surface.positions, surface.indices, face);
    const root = Array.from(roots.roots.subarray(child * 3, child * 3 + 3));
    const nearest = nearestGuides(root, guideRoots, Math.min(FUR_LIMITS.neighbours, guides.length));
    // Own variation, in the face frame so it turns with the surface: a coil and a frizz that grow from the root.
    const scale = 1 - settings.lengthVariation * random();
    const phase = random() * TWO_PI;
    const typicalLength = mappedLength((settings.length[0] + settings.length[1]) / 2, settings, surface.indices, face, barycentric);
    const wave = frizzWave(random);
    const offsets = new Float64Array(settings.points * 3);
    for (let index = 1; index < settings.points; index++) {
      const along = index / (settings.points - 1);
      const angle = phase + settings.curlTurns * TWO_PI * along;
      const coil = settings.curl * typicalLength * Math.min(1, along * 3) * 0.5;
      const jitter = settings.frizz * typicalLength * along;
      const [waveSide, waveUp] = wave(along);
      offsets[index * 3] = coil * Math.cos(angle) + jitter * waveSide;
      offsets[index * 3 + 1] = coil * Math.sin(angle) + jitter * waveUp;
    }
    children.push({
      face, barycentric, scale, offsets,
      skin: skinOf(surface, frame, face, barycentric),
      guides: Uint16Array.from(nearest, entry => entry.guide),
      weights: Float64Array.from(nearest, entry => entry.weight),
      restFrame: frame,
    });
  }
  return children;
}

/**
 * Grow fur on a surface in world space (`{ positions, normals, indices }`, as a part geometry has them). Options:
 * `guides` (1 to 1,024, default 200) simulated strands, `children` (0 to 64 a guide, default 16) unsolved strands
 * that copy their 3 nearest guides, `points` (3 to 32, default 8) per strand, `length` (metres or [shortest, longest],
 * default [0.06, 0.09]), `spread` (random lean, 0.15), `comb` (direction the fur lies toward, [0, -1, 0]) and
 * `combAmount` (0.35, how far a strand bends over on its way up) and `combRoot` (0.5, how far its root already leans
 * along the comb: 0 leaves the skin straight out, 1 leaves it along the skin), `curl` (coil radius as a fraction of the length, 0) and `curlTurns` (2), `frizz` (a smooth
 * random wander as a fraction of the length, 0), `clump` (0 to 1, children pulled onto their nearest guide toward the
 * tip, 0.4), `lengthVariation` (0.25) and `seed`. Two painted maps, one number from 0 to 1 per surface vertex, shape
 * the groom: `density` (0 leaves the skin bare) and `lengthMap` (scales the length, such as short fur on a face).
 * `combMap` paints the flow: one direction [x, y, z] per surface vertex that the fur lies toward there in place of
 * `comb`, its length (at most 10) scaling `combAmount` up to lying flat; a zero direction keeps `comb`.
 * `skinClearance` (metres, 0.0005) keeps every strand that far above the skin near its own root, which is read as a
 * ball from the vertex normals of the root's triangle (a plane where the skin is flat or hollow); it suits fur, and
 * `null` turns it off for long hair that hangs past the surface, which needs colliders instead. At most 50,000
 * strands. The same surface and options give the same bytes.
 */
export function growFur(surface, options = {}) {
  checkedSurface(surface);
  const settings = normalizeFurOptions(options);
  settings.density = checkedVertexMap(settings.density, surface.positions.length / 3, 'Fur density');
  settings.lengthMap = checkedVertexMap(settings.lengthMap, surface.positions.length / 3, 'Fur lengthMap');
  settings.combMap = checkedVectorMap(settings.combMap, surface.positions.length / 3, 'Fur combMap');
  const guides = growGuides(surface, settings);
  const children = growChildren(surface, settings, guides);
  return {
    settings,
    indices: surface.indices,
    guides,
    children,
    guideCount: guides.length,
    strandCount: guides.length + children.length,
    pointsPerStrand: settings.points,
  };
}

/** The guide rest polylines, root first, in the form `simulateStrands` takes. */
export function furGuidePolylines(fur) {
  return fur.guides.map(guide => guide.polyline.map(point => point.slice()));
}

function posedFrames(fur, positions) {
  const frames = new Map();
  return face => {
    if (!frames.has(face)) frames.set(face, faceFrame(positions, fur.indices, face));
    return frames.get(face);
  };
}

function checkedPose(fur, positions) {
  const expected = fur.restVertexCount;
  if (!positions || (expected !== undefined && positions.length !== expected * 3)) {
    throw new RangeError(`Posed surface positions must hold the same ${expected} vertices as the rest surface (3 numbers each); found ${positions?.length}.`);
  }
  return positions;
}

// Write every guide's groomed shape, carried onto its posed face, into a flat array (the goal shape of the simulation).
function carryGuides(fur, frameOf, out) {
  fur.guides.forEach((guide, index) => {
    const frame = frameOf(guide.face) ?? guide.restFrame;
    const anchor = anchorOf(frame, guide.barycentric);
    const start = index * fur.pointsPerStrand * 3;
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      toWorld(frame, guide.local.subarray(point * 3, point * 3 + 3), out, start + point * 3);
      for (let axis = 0; axis < 3; axis++) out[start + point * 3 + axis] += anchor[axis];
    }
  });
}

/**
 * Start simulating fur. `dynamics` takes the options of `simulateStrands` (gravity, damping, stiffness, fields such as
 * wind, colliders) except `rootMotion`: the surface itself moves the roots, through `stepFur`.
 */
export function createFurSimulation(fur, surface, dynamics = {}) {
  if (!fur || !Array.isArray(fur.guides)) throw new TypeError('createFurSimulation needs the fur that growFur returned.');
  checkedSurface(surface);
  if (dynamics.rootMotion !== undefined) throw new RangeError('Fur roots follow the surface; pass posed positions to stepFur instead of rootMotion.');
  fur.restVertexCount = surface.positions.length / 3;
  const restFrameOf = posedFrames(fur, surface.positions);
  fur.guides.forEach(guide => { guide.restFrame = restFrameOf(guide.face); });
  const state = simulateStrands(furGuidePolylines(fur), { ...dynamics, seconds: 0 });
  return { fur, state, frameOf: restFrameOf, surfacePositions: surface.positions, guidePoints: fur.guideCount * fur.pointsPerStrand };
}

/**
 * Put the fur on the surface as it is posed now, without stepping it: `positions` as `stepFur` takes them. The
 * frames of the triangles follow at once. With `goals: false` the groomed shape the solver pulls toward is left where
 * it was, which is for a solver that carries it itself (`createFurSolver`). Returns the simulation.
 */
export function poseFur(simulation, positions, { goals = true } = {}) {
  if (!simulation || !simulation.state) throw new TypeError('poseFur needs the simulation that createFurSimulation returned.');
  simulation.frameOf = posedFrames(simulation.fur, checkedPose(simulation.fur, positions));
  simulation.surfacePositions = positions;
  // The solver pins every root to its rest point and pulls the rest toward it: moving the rest moves the hair.
  if (goals) carryGuides(simulation.fur, simulation.frameOf, simulation.state.rest);
  return simulation;
}

/**
 * Advance the fur by `dt` seconds (above 0, at most 0.1). `positions` is the surface posed now (same vertices and
 * triangles as at growth, any rigid move, turn or skin deformation); leave it out when the surface has not moved.
 * `colliders` replaces the colliders at the new pose and `fields` the force fields (a gust is a wind whose strength
 * changes from step to step), in the forms of `simulateStrands`. Returns the simulation.
 */
export function stepFur(simulation, dt, { positions, colliders, fields } = {}) {
  if (!simulation || !simulation.state) throw new TypeError('stepFur needs the simulation that createFurSimulation returned.');
  checkedRange(dt, 'Fur step dt (seconds)', 1e-6, STRAND_DYNAMICS_LIMITS.maxStepSeconds);
  if (positions !== undefined) poseFur(simulation, positions);
  if (fields !== undefined) simulation.state.options.fields = normalizeForceFields(fields, 'Fur force fields');
  stepStrands(simulation.state, dt, colliders === undefined ? {} : { colliders });
  keepGuidesOffSkin(simulation);
  return simulation;
}

// After a step, lift every guide point out of the skin near its root, stop the speed that carried it in, and put the
// segment lengths back from root to tip.
function keepGuidesOffSkin(simulation) {
  const { fur, state } = simulation;
  const clearance = fur.settings.skinClearance;
  if (clearance === null) return;
  const { positions, velocities, restLengths, starts } = state;
  const outward = [0, 0, 0];
  const normal = [0, 0, 0];
  fur.guides.forEach((guide, index) => {
    const frame = simulation.frameOf(guide.face) ?? guide.restFrame;
    const anchor = anchorOf(frame, guide.barycentric);
    skinNormalIn(frame, guide.skin, normal);
    for (let pass = 0; pass < SKIN_PASSES; pass++) {
      let lifted = false;
      for (let point = starts[index] + 1; point < starts[index + 1]; point++) {
        if (!liftOffSkin(positions, point * 3, anchor, normal, guide.skin.radius, clearance, outward)) continue;
        lifted = true;
        const inward = Math.min(0, velocities[point * 3] * outward[0] + velocities[point * 3 + 1] * outward[1] + velocities[point * 3 + 2] * outward[2]);
        for (let axis = 0; axis < 3; axis++) velocities[point * 3 + axis] -= inward * outward[axis];
      }
      if (!lifted) return;
      restoreSegmentLengths(positions, restLengths, starts[index], starts[index + 1]);
    }
  });
}

// Root to tip: each point moves along its segment until the segment has its rest length again.
function restoreSegmentLengths(positions, restLengths, first, end) {
  for (let point = first + 1; point < end; point++) {
    const parent = (point - 1) * 3;
    const child = point * 3;
    const length = Math.hypot(positions[child] - positions[parent], positions[child + 1] - positions[parent + 1], positions[child + 2] - positions[parent + 2]);
    if (length < 1e-12) continue;
    const scale = restLengths[point] / length;
    for (let axis = 0; axis < 3; axis++) positions[child + axis] = positions[parent + axis] + (positions[child + axis] - positions[parent + axis]) * scale;
  }
}

/**
 * The smooth skin normal under every guide root on the surface as it is posed now: 3 numbers a guide, into `out` (a
 * Float32Array, made when not given). The GPU strand builder turns the shape of a guide onto its children with it.
 */
export function furGuideSkinNormals(simulation, out) {
  const { fur } = simulation;
  const result = out ?? new Float32Array(fur.guideCount * 3);
  fur.guides.forEach((guide, index) => toWorld(simulation.frameOf(guide.face) ?? guide.restFrame, guide.skin.normal, result, index * 3));
  return result;
}

/**
 * Every strand now, guides first and then children, as one Float32Array of strands x points x 3 (into `out` when
 * given). A child is its own root on the posed surface plus the weighted displacement of its guides from their roots,
 * each turned from its guide's skin normal onto the child's so the shape follows the curve of the skin, scaled by its
 * length, pulled onto its nearest guide by `clump` toward the tip, plus its own coil and frizz in the frame of its
 * face, and lifted out of the skin by `skinClearance`.
 */
export function readFur(simulation, out) {
  const { fur, state } = simulation;
  const points = fur.pointsPerStrand;
  const total = fur.strandCount * points * 3;
  const result = out ?? new Float32Array(total);
  if (result.length !== total) throw new RangeError(`out must hold ${total} numbers (strands times points times 3); found ${result.length}.`);
  const guides = state.positions;
  for (let index = 0; index < simulation.guidePoints * 3; index++) result[index] = guides[index];
  const offset = [0, 0, 0];
  const own = [0, 0, 0];
  const outward = [0, 0, 0];
  const normal = [0, 0, 0];
  const guideNormal = [0, 0, 0];
  const turns = new Float64Array(FUR_LIMITS.neighbours * 9);
  const clearance = fur.settings.skinClearance;
  fur.children.forEach((child, childIndex) => {
    const frame = simulation.frameOf(child.face) ?? child.restFrame;
    const root = anchorOf(frame, child.barycentric);
    const start = (fur.guideCount + childIndex) * points * 3;
    const parent = child.guides[0] * points * 3;
    skinNormalIn(frame, child.skin, normal);
    for (let slot = 0; slot < child.guides.length; slot++) {
      const guide = fur.guides[child.guides[slot]];
      writeTurnBetween(skinNormalIn(simulation.frameOf(guide.face) ?? guide.restFrame, guide.skin, guideNormal), normal, turns, slot * 9);
    }
    for (let point = 0; point < points; point++) {
      const along = point / (points - 1);
      const pull = fur.settings.clump * along * along;
      offset[0] = 0;
      offset[1] = 0;
      offset[2] = 0;
      for (let slot = 0; slot < child.guides.length; slot++) {
        const base = child.guides[slot] * points * 3;
        const x = guides[base + point * 3] - guides[base];
        const y = guides[base + point * 3 + 1] - guides[base + 1];
        const z = guides[base + point * 3 + 2] - guides[base + 2];
        for (let axis = 0; axis < 3; axis++) offset[axis] += child.weights[slot] * (turns[slot * 9 + axis * 3] * x + turns[slot * 9 + axis * 3 + 1] * y + turns[slot * 9 + axis * 3 + 2] * z);
      }
      toWorld(frame, child.offsets.subarray(point * 3, point * 3 + 3), own, 0);
      for (let axis = 0; axis < 3; axis++) {
        const free = root[axis] + offset[axis] * child.scale;
        const clumped = guides[parent + point * 3 + axis];
        result[start + point * 3 + axis] = free + (clumped - free) * pull + own[axis];
      }
      if (clearance !== null && point > 0) liftOffSkin(result, start + point * 3, root, normal, child.skin.radius, clearance, outward);
    }
  });
  return result;
}
