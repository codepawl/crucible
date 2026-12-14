// Child strands for simulated hair. A groom keeps a few guide strands that are simulated (hair-dynamics.js) and many
// child strands that are never solved: each child is bound to its nearest guides by distance weights plus a fixed
// offset, so following a moved guide set is one weighted sum per point. Every random draw comes from the seed and the
// child's own number, so the same input gives the same bytes and raising `count` only appends children.

import {
  checkedRange, checkedWhole, simulateStrands, stepStrands, STRAND_DYNAMICS_LIMITS,
} from './hair-dynamics.js';

export const STRAND_CHILD_LIMITS = Object.freeze({
  maxGuides: 1024,
  maxChildren: 50000,
  maxNeighbours: 8,
  maxBakedFloats: 8000000,
});

const TWO_PI = Math.PI * 2;

function seededRandom(seed, childIndex) {
  let state = (seed ^ Math.imul(childIndex + 1, 0x9e3779b1)) >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function readGuides(guides) {
  if (!Array.isArray(guides) || guides.length < 1 || guides.length > STRAND_CHILD_LIMITS.maxGuides) {
    throw new RangeError(`Guides must be a list of 1 to ${STRAND_CHILD_LIMITS.maxGuides} polylines (root point first, each point [x, y, z]); found ${Array.isArray(guides) ? guides.length : typeof guides}.`);
  }
  const pointCount = Array.isArray(guides[0]) ? guides[0].length : -1;
  if (pointCount < STRAND_DYNAMICS_LIMITS.minPointsPerStrand || pointCount > STRAND_DYNAMICS_LIMITS.maxPointsPerStrand) {
    throw new RangeError(`Guide 0 must have ${STRAND_DYNAMICS_LIMITS.minPointsPerStrand} to ${STRAND_DYNAMICS_LIMITS.maxPointsPerStrand} points (root first); found ${pointCount}.`);
  }
  const flat = new Float64Array(guides.length * pointCount * 3);
  guides.forEach((polyline, guide) => {
    if (!Array.isArray(polyline) || polyline.length !== pointCount) {
      throw new RangeError(`Guide ${guide} must have the same ${pointCount} points as guide 0 (children blend guides point by point); found ${Array.isArray(polyline) ? polyline.length : typeof polyline}.`);
    }
    polyline.forEach((point, index) => {
      if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
        throw new RangeError(`Guide ${guide} point ${index} must be 3 finite numbers [x, y, z].`);
      }
      flat.set(point, (guide * pointCount + index) * 3);
    });
  });
  return { flat, guideCount: guides.length, pointCount };
}

function normalizeGrowOptions(options, guideCount) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('Child strand options must be an object such as { count: 100, radius: 0.02 } or { roots: [[x, y, z], ...] }.');
  }
  const hasRoots = options.roots !== undefined;
  if (hasRoots === (options.count !== undefined)) {
    throw new RangeError('Pass exactly one of `count` (scatter that many children around the guides, with `radius`) or `roots` (a list of [x, y, z] child roots).');
  }
  const maxChildren = STRAND_CHILD_LIMITS.maxChildren;
  let roots = null;
  if (hasRoots) {
    if (!Array.isArray(options.roots) || options.roots.length < 1 || options.roots.length > maxChildren) {
      throw new RangeError(`Child roots must be a list of 1 to ${maxChildren} points [x, y, z]; found ${Array.isArray(options.roots) ? options.roots.length : typeof options.roots}.`);
    }
    roots = options.roots.map((root, index) => {
      if (!Array.isArray(root) || root.length !== 3 || !root.every(Number.isFinite)) {
        throw new RangeError(`Child root ${index} must be 3 finite numbers [x, y, z].`);
      }
      return root;
    });
  }
  return {
    roots,
    count: hasRoots ? roots.length : checkedWhole(options.count, 'Child count', 1, maxChildren),
    radius: checkedRange(options.radius ?? 0.02, 'Child radius (m)', 1e-6, 100),
    neighbours: checkedWhole(options.k ?? Math.min(3, guideCount), 'Child k (guides blended)', 1, Math.min(STRAND_CHILD_LIMITS.maxNeighbours, guideCount)),
    clump: checkedRange(options.clump ?? 0.5, 'Child clump', 0, 1),
    clumpPower: checkedRange(options.clumpPower ?? 1, 'Child clumpPower (profile exponent along the length)', 0.1, 8),
    roughness: checkedRange(options.roughness ?? 0, 'Child roughness (m)', 0, 10),
    lengthVariation: checkedRange(options.lengthVariation ?? 0, 'Child lengthVariation', 0, 1),
    seed: checkedWhole(options.seed ?? 1, 'Child seed', 0, 4294967295),
  };
}

function guideRootDirection(flat, guide, pointCount) {
  const base = guide * pointCount * 3;
  const direction = [flat[base + 3] - flat[base], flat[base + 4] - flat[base + 1], flat[base + 5] - flat[base + 2]];
  const length = Math.hypot(...direction) || 1;
  return direction.map(value => value / length);
}

function perpendicularAxes(normal) {
  const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const across = [
    normal[1] * helper[2] - normal[2] * helper[1],
    normal[2] * helper[0] - normal[0] * helper[2],
    normal[0] * helper[1] - normal[1] * helper[0],
  ];
  const acrossLength = Math.hypot(...across) || 1;
  const first = across.map(value => value / acrossLength);
  const second = [
    normal[1] * first[2] - normal[2] * first[1],
    normal[2] * first[0] - normal[0] * first[2],
    normal[0] * first[1] - normal[1] * first[0],
  ];
  return [first, second];
}

function scatterRoots(settings, guides) {
  const { flat, guideCount, pointCount } = guides;
  return Array.from({ length: settings.count }, (_, child) => {
    const random = seededRandom(settings.seed, child);
    const guide = child % guideCount;
    const [first, second] = perpendicularAxes(guideRootDirection(flat, guide, pointCount));
    const distance = settings.radius * Math.sqrt(random());
    const angle = random() * TWO_PI;
    const base = guide * pointCount * 3;
    return [0, 1, 2].map(axis => flat[base + axis] + distance * (Math.cos(angle) * first[axis] + Math.sin(angle) * second[axis]));
  });
}

function nearestGuides(root, guides, neighbours) {
  const { flat, guideCount, pointCount } = guides;
  const distances = [];
  for (let guide = 0; guide < guideCount; guide++) {
    const base = guide * pointCount * 3;
    distances.push({ guide, distance: Math.hypot(root[0] - flat[base], root[1] - flat[base + 1], root[2] - flat[base + 2]) });
  }
  distances.sort((left, right) => left.distance - right.distance || left.guide - right.guide);
  return distances.slice(0, neighbours);
}

function distanceWeights(nearest) {
  if (nearest[0].distance < 1e-12) return nearest.map((_, index) => (index === 0 ? 1 : 0));
  const raw = nearest.map(entry => 1 / (entry.distance * entry.distance));
  const total = raw.reduce((sum, value) => sum + value, 0);
  return raw.map(value => value / total);
}

function blendedPoint(flat, binding, child, index) {
  const { pointCount, neighbours } = binding;
  const out = [0, 0, 0];
  for (let slot = 0; slot < neighbours; slot++) {
    const weight = binding.weights[child * neighbours + slot];
    const base = (binding.guideIndex[child * neighbours + slot] * pointCount + index) * 3;
    out[0] += weight * flat[base];
    out[1] += weight * flat[base + 1];
    out[2] += weight * flat[base + 2];
  }
  return out;
}

/** The child's own shape: the guides' shape relative to their roots, carried onto the child's root, clumped, roughened and shortened. */
function restChildPoints(root, child, binding, guides, settings) {
  const { flat, pointCount } = guides;
  const random = seededRandom(settings.seed ^ 0x5bd1e995, child);
  const blendedRoot = blendedPoint(flat, binding, child, 0);
  const parentBase = binding.parent[child] * pointCount * 3;
  const lengthScale = 1 - settings.lengthVariation * random();
  const points = [];
  for (let index = 0; index < pointCount; index++) {
    const along = index / (pointCount - 1);
    const blended = blendedPoint(flat, binding, child, index);
    const pull = settings.clump * along ** settings.clumpPower;
    const point = [0, 1, 2].map(axis => {
      const shape = root[axis] + blended[axis] - blendedRoot[axis];
      const parentShape = flat[parentBase + index * 3 + axis];
      const jitter = (random() * 2 - 1) * settings.roughness * along;
      return shape + (parentShape - shape) * pull + jitter;
    });
    points.push(point.map((value, axis) => root[axis] + (value - root[axis]) * lengthScale));
  }
  return points;
}

function buildBinding(roots, guides, settings) {
  const childCount = roots.length;
  const { neighbours } = settings;
  const binding = {
    guideCount: guides.guideCount,
    pointCount: guides.pointCount,
    childCount,
    neighbours,
    guideIndex: new Uint16Array(childCount * neighbours),
    weights: new Float64Array(childCount * neighbours),
    parent: new Uint16Array(childCount),
    residual: new Float64Array(childCount * guides.pointCount * 3),
  };
  roots.forEach((root, child) => {
    const nearest = nearestGuides(root, guides, neighbours);
    const weights = distanceWeights(nearest);
    nearest.forEach((entry, slot) => {
      binding.guideIndex[child * neighbours + slot] = entry.guide;
      binding.weights[child * neighbours + slot] = weights[slot];
    });
    binding.parent[child] = nearest[0].guide;
  });
  return binding;
}

/**
 * Grow child strands around guide polylines (root first, all with the same 2 to 64 points) and bind them to the guides.
 * Pass `count` (scattered around the guides within `radius`, by `seed`) or `roots` (explicit [x, y, z] roots).
 * Options: `k` blended guides (1 to 8, default 3), `clump` (0 to 1, default 0.5: pull onto the nearest guide, none at
 * the root and `clump` at the tip, shaped by `clumpPower`), `roughness` (metres of seeded jitter, none at the root),
 * `lengthVariation` (0 to 1, shortens a child about its root) and `seed`. Returns `{ points, binding, childCount,
 * pointsPerStrand }`: `points` is a Float32Array of every child point (3 numbers each, child after child); hand `binding`
 * to `followGuideStrands` to move the children with the guides without solving them.
 */
export function growChildStrands(guideStrands, options) {
  const guides = readGuides(guideStrands);
  const settings = normalizeGrowOptions(options, guides.guideCount);
  const roots = settings.roots ?? scatterRoots(settings, guides);
  const binding = buildBinding(roots, guides, settings);
  const restPoints = new Float64Array(binding.residual.length);
  roots.forEach((root, child) => {
    restChildPoints(root, child, binding, guides, settings).forEach((point, index) => {
      const offset = (child * guides.pointCount + index) * 3;
      const blended = blendedPoint(guides.flat, binding, child, index);
      for (let axis = 0; axis < 3; axis++) {
        restPoints[offset + axis] = point[axis];
        binding.residual[offset + axis] = point[axis] - blended[axis];
      }
    });
  });
  return { points: Float32Array.from(restPoints), binding, childCount: roots.length, pointsPerStrand: guides.pointCount };
}

function flatGuidePositions(binding, guideState) {
  const expected = binding.guideCount * binding.pointCount * 3;
  const flat = guideState && guideState.positions ? guideState.positions : guideState;
  if (Array.isArray(flat)) {
    const joined = flat.flat(2);
    if (joined.length === expected) return joined;
  } else if (ArrayBuffer.isView(flat) && flat.length === expected) {
    return flat;
  }
  throw new RangeError(`Guide state must be the ${binding.guideCount} guide polylines of ${binding.pointCount} points (or a flat array or simulateStrands state of ${expected} numbers) the children were grown from.`);
}

/**
 * Move the children with a new guide state without solving anything: every child point is the weighted sum of its
 * guides' points plus the offset it was grown with. `guideState` is a `simulateStrands` state, its `positions`, a flat
 * array of the guide points or the polylines `readStrands` returns. Writes into `out` (a Float32Array of
 * `childCount * pointsPerStrand * 3`) when given, and returns it.
 */
export function followGuideStrands(binding, guideState, out) {
  const flat = flatGuidePositions(binding, guideState);
  const { pointCount, neighbours, childCount, guideIndex, weights, residual } = binding;
  const result = out ?? new Float32Array(childCount * pointCount * 3);
  if (result.length !== childCount * pointCount * 3) {
    throw new RangeError(`out must hold ${childCount * pointCount * 3} numbers (children times points times 3); found ${result.length}.`);
  }
  for (let child = 0; child < childCount; child++) {
    const slotBase = child * neighbours;
    for (let index = 0; index < pointCount; index++) {
      const offset = (child * pointCount + index) * 3;
      let x = residual[offset];
      let y = residual[offset + 1];
      let z = residual[offset + 2];
      for (let slot = 0; slot < neighbours; slot++) {
        const weight = weights[slotBase + slot];
        const base = (guideIndex[slotBase + slot] * pointCount + index) * 3;
        x += weight * flat[base];
        y += weight * flat[base + 1];
        z += weight * flat[base + 2];
      }
      result[offset] = x;
      result[offset + 1] = y;
      result[offset + 2] = z;
    }
  }
  return result;
}

/**
 * Simulate the guides, grow and bind the children, and store every frame. `guideStrands`, `childOptions` (see
 * `growChildStrands`), `dynamicsOptions` (see `simulateStrands`), then `{ frameCount, framesPerSecond }`. Returns
 * `{ data, frameCount, strandCount, guideCount, pointsPerStrand, framesPerSecond }`: `data` is one Float32Array of
 * frames x strands x points x 3, guides first and then children, frame 0 the input shape. The total may not pass
 * 8,000,000 numbers. Replaying a bake reads the same bytes.
 */
export function bakeStrandGroom(guideStrands, childOptions, dynamicsOptions = {}, { frameCount = 60, framesPerSecond = 30 } = {}) {
  checkedWhole(frameCount, 'Bake frameCount', 1, STRAND_DYNAMICS_LIMITS.maxBakeFrames);
  checkedRange(framesPerSecond, 'Bake framesPerSecond', 10, 240);
  const grown = growChildStrands(guideStrands, childOptions);
  const guideCount = guideStrands.length;
  const strandCount = guideCount + grown.childCount;
  const floatsPerFrame = strandCount * grown.pointsPerStrand * 3;
  if (floatsPerFrame * frameCount > STRAND_CHILD_LIMITS.maxBakedFloats) {
    const affordable = Math.floor(STRAND_CHILD_LIMITS.maxBakedFloats / floatsPerFrame);
    throw new RangeError(`Baking ${strandCount} strands of ${grown.pointsPerStrand} points for ${frameCount} frames is ${floatsPerFrame * frameCount} numbers; the limit is ${STRAND_CHILD_LIMITS.maxBakedFloats}. Lower frameCount to ${affordable} or fewer, or bake fewer children.`);
  }
  const state = simulateStrands(guideStrands, { ...dynamicsOptions, seconds: 0 });
  const data = new Float32Array(floatsPerFrame * frameCount);
  const guideFloats = guideCount * grown.pointsPerStrand * 3;
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame > 0) stepStrands(state, 1 / framesPerSecond);
    const frameStart = frame * floatsPerFrame;
    data.set(state.positions, frameStart);
    followGuideStrands(grown.binding, state, data.subarray(frameStart + guideFloats, frameStart + floatsPerFrame));
  }
  return { data, frameCount, strandCount, guideCount, pointsPerStrand: grown.pointsPerStrand, framesPerSecond };
}

/**
 * One frame of a bake as a Float32Array (strands x points x 3). A whole `frame` returns a view into the bake; a
 * fractional one (such as 2.5) interpolates the two frames around it linearly, point by point, into a new array.
 */
export function readBakedFrame(bake, frame) {
  if (!bake || !(bake.data instanceof Float32Array)) {
    throw new TypeError('readBakedFrame needs the object bakeStrandGroom returned.');
  }
  checkedRange(frame, `Baked frame (0 to ${bake.frameCount - 1})`, 0, bake.frameCount - 1);
  const floatsPerFrame = bake.strandCount * bake.pointsPerStrand * 3;
  const lower = Math.floor(frame);
  const blend = frame - lower;
  const first = bake.data.subarray(lower * floatsPerFrame, (lower + 1) * floatsPerFrame);
  if (blend === 0) return first;
  const second = bake.data.subarray((lower + 1) * floatsPerFrame, (lower + 2) * floatsPerFrame);
  const result = new Float32Array(floatsPerFrame);
  for (let index = 0; index < floatsPerFrame; index++) result[index] = first[index] + (second[index] - first[index]) * blend;
  return result;
}
