// Procedural vegetation for Crucible: branching trees, bushes, grass, Poisson-disk scattering
// on terrain and distance level of detail.
//
// Trees use a parametric recursive branching model (not space colonization): every branch
// generation is a handful of numbers per species, so a species is a small readable preset,
// the same seed always grows the same tree, and branch count and triangle cost are known
// before growing. Space colonization needs attractor clouds and many iterations for the
// same silhouette and is harder to budget.

import './world-material-shader.js';
import './leaf-transmission.js';
import { mat4, quat } from 'gl-matrix';
import {
  FULL_TURN, WORLD_UP, addLeafSurface, addScaled, addTube, addVectors, clamp, createFrame, createLeafFrame,
  atlasCellRect, createMeshBuilder, createRandom, crossProduct, lerp, lerpVectors, normalized, randomInRange, scaleVector,
  subtractVectors, valueNoise, vectorLength,
} from './vegetation-geometry.js';
import { coverageMean, createCrownSkyField, matchMeanVisibility, scaleVisibility, vertexCoverage } from './tree-sky.js';
import { TREE_LEVEL_GAINS } from './tree-level-gains.js';
import { crownBrightness, crownDepth, crownLightSettings, describeCrownShape, roundedCanopyNormal, roundedNormalSettings, tipTint } from './foliage-shading.js';
import { LEVEL_SETTINGS, SPECIES, TREE_LEVEL_DISTANCES } from './vegetation-species.js';
import { MAX_TREE_BRANCHES, MAX_TREE_LEAF_SITES, TREE_PRESETS, applyTreeGrowth, checkTreeGrowth, maximumBranchCount, mergeTreeGrowth } from './vegetation-presets.js';
import { barkTextureDescriptor, leafTextureDescriptor } from './vegetation-textures.js';
import { checkClumpOptions, checkGrassRadius, checkScatterOptions, checkSeed, checkTreeHeight } from './vegetation-options.js';
import { pixelErrorScale, selectBlendedLevels } from './vegetation-impostors.js';

export { prepareImpostors, getImpostor, bakeImpostorAtlas, blendLevels, pixelErrorScale } from './vegetation-impostors.js';
const DEFAULT_FADE_BAND = 0.06;

export { createMapleLeaf } from './maple-leaf.js';
export { SPECIES, TREE_PRESETS };
export { TREE_PARAMETERS, treeGrowthCapabilities } from './vegetation-presets.js';

const BARK_TILE_SIZE = 0.6;
const SCANNED_BARK_TILE_SIZE = 0.8;
const TREE_OPTION_KEYS = ['species', 'preset', 'tree', 'height', 'leaves', 'barkTextures', 'barkTileSize', 'leafTextures'];
const LEAF_TEXTURE_CHANNELS = ['color', 'normal', 'crown'];
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const GRASS_LEVEL_DISTANCES = [24];
const LEAF_COLOR_BASE = [0.85, 0.95, 0.8];
const LEAF_COLOR_TIP = [1.1, 1.05, 0.9];
const SCANNED_LEAF_TINT = [1.05, 1.08, 1];
const DEFAULT_MIX = { broadleaf: 3, birch: 1.5, conifer: 2, bush: 2.5 };

function rotateAroundUp(vector, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return [vector[0] * cosine + vector[2] * sine, vector[1], -vector[0] * sine + vector[2] * cosine];
}

function randomUnitOffset(random) {
  return [random() - 0.5, random() - 0.5, random() - 0.5];
}

function sampleBranch(branch, fraction) {
  const { points, radii } = branch;
  const scaled = clamp(fraction, 0, 1) * (points.length - 1);
  const index = Math.min(Math.floor(scaled), points.length - 2);
  const local = scaled - index;
  return {
    position: lerpVectors(points[index], points[index + 1], local),
    direction: normalized(subtractVectors(points[index + 1], points[index])),
    radius: lerp(radii[index], radii[index + 1], local),
  };
}

function lengthProfile(profile, progress) {
  if (profile === 'crown') return 0.62 + 0.38 * Math.sin(Math.PI * clamp(progress * 0.85 + 0.1, 0, 1));
  if (profile === 'cone') return 1 - 0.9 * progress;
  if (profile === 'umbrella') return 0.3 + 0.7 * progress;
  if (profile === 'spreading') return 1 - 0.5 * progress;
  if (profile === 'column') return 0.8 + 0.2 * Math.sin(Math.PI * progress);
  return 1;
}

// `vector` turned by `angle` radians around the unit `axis` (Rodrigues' formula).
function rotateAroundAxis(vector, axis, angle) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const along = axis[0] * vector[0] + axis[1] * vector[1] + axis[2] * vector[2];
  const across = crossProduct(axis, vector);
  return [0, 1, 2].map(index => vector[index] * cosine + across[index] * sine + axis[index] * along * (1 - cosine));
}

function createChildSlots(spec, random) {
  const slots = [];
  if (spec.whorls) {
    for (let whorl = 0; whorl < spec.whorls; whorl++) {
      const fraction = lerp(spec.start, spec.end, spec.whorls > 1 ? whorl / (spec.whorls - 1) : 0);
      const count = Math.round(randomInRange(random, spec.perWhorl));
      for (let member = 0; member < count; member++) {
        slots.push({ fraction, azimuth: member / count * FULL_TURN + whorl * 0.9 + (random() - 0.5) * 0.5 });
      }
    }
    return slots;
  }
  const count = Math.round(randomInRange(random, spec.count));
  for (let index = 0; index < count; index++) {
    slots.push({ fraction: lerp(spec.start, spec.end, (index + random() * 0.5) / count), azimuth: index * 2.399963 + random() * 0.5 });
  }
  return slots;
}

// The direction a child leaves its parent at `sample`: `angle` radians away from the parent, turned by the slot's azimuth.
function sproutDirection(sample, slot, angle) {
  const frame = createFrame(sample.direction);
  const axis = addVectors(scaleVector(frame.first, Math.cos(slot.azimuth)), scaleVector(frame.second, Math.sin(slot.azimuth)));
  return normalized(addVectors(scaleVector(sample.direction, Math.cos(angle)), scaleVector(axis, Math.sin(angle))));
}

// The rings of one branch: `parameters.segments` steps that wander by `gnarl`, bend by `tropism` and taper to `tipRadius`.
// A grown preset may add `twist` (radians over the branch, turning it around where it started) and `growthDirection`.
function walkBranch(origin, direction, length, radius, parameters, random) {
  const points = [origin];
  const radii = [radius];
  const stepLength = length / parameters.segments;
  const pull = parameters.growthDirection ? scaleVector(parameters.growthDirection, parameters.tropism) : [0, parameters.tropism, 0];
  let current = direction;
  for (let step = 1; step <= parameters.segments; step++) {
    const wander = scaleVector(randomUnitOffset(random), parameters.gnarl * 2);
    current = normalized(addVectors(addVectors(current, wander), pull));
    if (parameters.twist) current = normalized(rotateAroundAxis(current, direction, parameters.twist / parameters.segments));
    points.push(addScaled(points[step - 1], current, stepLength));
    radii.push(radius * lerp(1, parameters.tipRadius, step / parameters.segments));
  }
  return { points, radii, length };
}


/**
 * A crown envelope (Weber and Penn 1995, 4.6): the widest radius the crown may reach at each height, as fractions of the tree
 * height. It starts at `base`, widens to `width` at `peak` (a fraction of the space above base) and narrows to the top, the
 * two halves bent by `powerLow` and `powerHigh`.
 */
function insideEnvelope(point, envelope, height) {
  const ratio = (point[1] / height - envelope.base) / (1 - envelope.base);
  if (ratio < 0 || ratio > 1) return false;
  const shape = ratio < envelope.peak
    ? (ratio / envelope.peak) ** envelope.powerLow
    : ((1 - ratio) / (1 - envelope.peak)) ** envelope.powerHigh;
  return Math.hypot(point[0], point[2]) <= envelope.width * height * shape;
}

const ENVELOPE_CROSSING_STEPS = 8;
// A branch whose first ring is already outside the envelope keeps only this share of its first step, as a stub.
const OUTSIDE_STUB_SHARE = 0.15;

function lerpPoint(from, to, amount) {
  return from.map((value, axis) => lerp(value, to[axis], amount));
}

// A walked branch cut where it leaves the envelope: the rings inside it, then one ring on the boundary, found by bisection.
// Without an envelope it is returned as it is.
function pruneToEnvelope(branch, envelope, height) {
  if (!envelope) return branch;
  const { points, radii } = branch;
  const firstOutside = points.findIndex((point, index) => index > 0 && !insideEnvelope(point, envelope, height));
  if (firstOutside < 0) return branch;
  const insideRings = firstOutside - 1;
  const lastInside = points[insideRings];
  let amount = OUTSIDE_STUB_SHARE;
  if (insideEnvelope(lastInside, envelope, height)) {
    let near = 0;
    let far = 1;
    for (let step = 0; step < ENVELOPE_CROSSING_STEPS; step++) {
      const middle = (near + far) / 2;
      if (insideEnvelope(lerpPoint(lastInside, points[firstOutside], middle), envelope, height)) near = middle;
      else far = middle;
    }
    amount = near;
  }
  const ringCount = insideRings + 1;
  const keptPoints = [...points.slice(0, ringCount), lerpPoint(lastInside, points[firstOutside], amount)];
  const keptRadii = [...radii.slice(0, ringCount), lerp(radii[insideRings], radii[firstOutside], amount)];
  return { ...branch, points: keptPoints, radii: keptRadii, length: branch.length * (insideRings + amount) / (points.length - 1) };
}

/**
 * The twigs a bare tree shows past its last branch level (#2826), one generation per entry of `preset.bareTwigs`. They
 * draw from their own random stream, so growing them leaves the leafy tree, its leaf sites and its crown exactly as they were.
 */
function growTwigs(skeleton, preset, seed, generations = preset.bareTwigs) {
  const random = createRandom(seed * 6151 + 29);
  const lastLevel = preset.levels.length - 1;
  const twigs = [];
  let parents = skeleton.branches.filter(branch => branch.level === lastLevel);
  generations.forEach((generation, generationIndex) => {
    const grown = [];
    for (const parent of parents) {
      for (const slot of createChildSlots(generation, random)) {
        const sample = sampleBranch(parent, slot.fraction);
        const direction = sproutDirection(sample, slot, randomInRange(random, generation.angle));
        const length = parent.length * randomInRange(random, generation.lengthRatio);
        const walked = walkBranch(sample.position, direction, length, sample.radius * generation.radiusRatio, generation, random);
        grown.push({ ...pruneToEnvelope({ level: lastLevel + 1 + generationIndex, ...walked }, preset.envelope, skeleton.height), parent });
      }
    }
    twigs.push(...grown);
    parents = grown;
  });
  return twigs;
}

// How deep the bark of a bare tree goes at each level of detail: every twig up close, the first twig generation at
// level 1, and at the far levels one branch level more than the leafy tree, whose crown clumps no longer hide the limbs.
function bareBranchLimit(levelIndex, lastLevel) {
  if (levelIndex === 0) return Infinity;
  if (levelIndex === 1) return lastLevel + 1;
  return lastLevel - 1;
}

/**
 * `bareParts(levelIndex)` for a species with `bareTwigs`: the bark of that level with the twigs, the part a renderer
 * draws for a leafless tree in place of the level's parts. Built on first use and kept, so a leafy scene pays nothing.
 */
function createBareParts(skeleton, preset, seed, bark, materials, shadowTrunks) {
  const lastLevel = preset.levels.length - 1;
  const built = [];
  let twigs = null;
  return (levelIndex) => {
    if (!Number.isInteger(levelIndex) || levelIndex < 0 || levelIndex >= LEVEL_SETTINGS.length) {
      throw new RangeError(`bareParts needs a level index from 0 to ${LEVEL_SETTINGS.length - 1}; got ${levelIndex}.`);
    }
    if (!built[levelIndex]) {
      twigs ??= growTwigs(skeleton, preset, seed);
      const setting = { ...LEVEL_SETTINGS[levelIndex], maximumBranchLevel: bareBranchLimit(levelIndex, lastLevel) };
      // Three-sided twigs keep a bare tree near the triangles of the same tree in leaf.
      const twigSides = { ...preset, sides: [...preset.sides, ...preset.bareTwigs.map(() => 3)] };
      const geometry = buildBark({ branches: [...skeleton.branches, ...twigs] }, twigSides, setting, bark);
      built[levelIndex] = Object.freeze([
        { role: 'bark', geometry, material: materials.bark, tintable: false, shadowLods: [{ geometry, error: 0 }, ...shadowTrunks] },
      ]);
    }
    return built[levelIndex];
  };
}

// Crown candidates are thinned later, so they may run past the site limit by this factor before the tree stops.
const CROWN_CANDIDATE_HEADROOM = 4;
// A tree with no tree options has no limit of its own; this one only stops a runaway grower.
const DEFAULT_LEAF_SITE_HEADROOM = 10;

/**
 * Every tree is held to a leaf site limit where its sites are made, so a preset or option mix that would grow millions of
 * leaves stops with an error before it allocates them, not after.
 */
function treeLeafSiteLimit(preset) {
  return preset.leafSiteLimit ?? MAX_TREE_LEAF_SITES * DEFAULT_LEAF_SITE_HEADROOM;
}

function tooManyLeafSites(limit) {
  return new RangeError(`A grown tree may carry at most ${limit} leaf sites; lower tree.leafCount, tree.branches, tree.levels or the height.`);
}

/**
 * The twig generations a crowned tree carries its leaves on (#3057): the preset's own list when `leaf.placement.twigs` has one
 * (birch, aspen), else `bareTwigs`, the twigs a bare oak or ash shows, so a leafy and a bare crown match. `tree.leafCount` scales
 * the twigs per parent (`twigScale`) and `tree.leafStart` sets where they begin (`twigStart`).
 */
function leafTwigGenerations(preset) {
  const { twigs, twigScale = 1, twigStart } = preset.leaf.placement;
  return (twigs ?? preset.bareTwigs).map(generation => ({
    ...generation,
    count: generation.count.map(count => Math.max(1, Math.round(count * twigScale))),
    ...(twigStart === undefined ? {} : { start: Math.min(twigStart, generation.end - 0.05) }),
  }));
}

/** Grows the leaf twigs, after checking that their count stays inside the leaf site limit, so a huge tree fails before it allocates. */
function growLeafTwigs(branches, height, preset, seed) {
  const generations = leafTwigGenerations(preset);
  const limit = treeLeafSiteLimit(preset);
  const lastLevel = preset.levels.length - 1;
  let generationSize = branches.filter(branch => branch.level === lastLevel).length;
  let twigCount = 0;
  for (const generation of generations) {
    generationSize *= generation.count[1];
    twigCount += generationSize;
    if (twigCount > limit * CROWN_CANDIDATE_HEADROOM) throw tooManyLeafSites(limit);
  }
  return growTwigs({ branches, height }, preset, seed, generations);
}

// A twig carries its leaf site at its tip, so no bare stick shows past the card.
// How far a leaf may point below the horizontal unless the placement lets it hang (`droop`, a birch): a card hung straight down from a
// low limb reached the ground.
const DEFAULT_LEAF_DROOP = 0.3;

/**
 * The leaf sites of a tree preset that sets `leaf.placement` (#3041, #3057): on its twig generations, on a random stream of their
 * own, kept more often the nearer they sit to the crown's outside (`interiorKeep` is the share kept at its centre; the crown is
 * fitted by an ellipsoid, so a tall or flat crown thins at its real edge). A site points along its twig, turned outward by
 * `outwardTilt` and up by `upTilt` (negative hangs, as a birch does).
 */
function placeCrownLeafSites(branches, height, preset, seed) {
  const random = createRandom(seed * 6151 + 53);
  const { interiorKeep, outwardTilt, upTilt, droop = DEFAULT_LEAF_DROOP } = preset.leaf.placement;
  const limit = treeLeafSiteLimit(preset);
  const twigs = growLeafTwigs(branches, height, preset, seed);
  const candidates = [];
  for (const twig of twigs) candidates.push({ ...sampleBranch(twig, 1), twig });
  const center = scaleVector(candidates.reduce((sum, sample) => addVectors(sum, sample.position), [0, 0, 0]), 1 / candidates.length);
  const extent = [0, 1, 2].map(axis => Math.max(...candidates.map(sample => Math.abs(sample.position[axis] - center[axis])), 0.1));
  const leafSites = [];
  const leafTwigs = new Set();
  for (const sample of candidates) {
    const offset = subtractVectors(sample.position, center);
    const outside = clamp(vectorLength(offset.map((value, axis) => value / extent[axis])), 0, 1);
    if (random() > interiorKeep + (1 - interiorKeep) * outside * outside * (3 - 2 * outside)) continue;
    const pointing = normalized(addVectors(
      addVectors(scaleVector(normalized(offset), outwardTilt), scaleVector(WORLD_UP, upTilt)),
      addVectors(sample.direction, scaleVector(randomUnitOffset(random), 0.25)),
    ));
    const direction = limitDroop(pointing, droop);
    leafSites.push({ position: sample.position, direction, scale: 0.8 + random() * 0.45, roll: (random() - 0.5) * 0.8 });
    for (let twig = sample.twig; twig && !leafTwigs.has(twig); twig = twig.parent) leafTwigs.add(twig);
  }
  if (leafSites.length > limit) throw tooManyLeafSites(limit);
  // Only a twig that carries a leaf, or leads to one, is drawn: the rest would end in a bare stick (#3057).
  return { leafSites, leafTwigs: twigs.filter(twig => leafTwigs.has(twig)) };
}

/** `direction` with its downward slope held to `droop` (0.3 lets a leaf point 17 degrees below the horizontal), turned toward the horizontal. */
function limitDroop(direction, droop) {
  if (direction[1] >= -droop) return direction;
  const flat = Math.hypot(direction[0], direction[2]);
  const scale = flat > 1e-6 ? Math.sqrt(1 - droop * droop) / flat : 0;
  return [direction[0] * scale, -droop, direction[2] * scale];
}

/**
 * The leaf sites of a preset whose `leaf.placement` has a `depth` (the pine, #3041): on the last `depth` branch levels, kept more
 * often the nearer they sit to the crown's outside, and turned up and outward like the leaves of a real crown.
 */
function placeBranchLevelLeafSites(branches, preset, random) {
  const spec = preset.leaf;
  const { depth, interiorKeep, outwardTilt, upTilt } = spec.placement;
  const firstLevel = preset.levels.length - depth;
  const limit = treeLeafSiteLimit(preset);
  const candidates = [];
  for (const branch of branches) {
    if (branch.level < firstLevel || branch.level < 1) continue;
    const count = Math.max(2, Math.round(branch.length * spec.sitesPerMeter));
    if (candidates.length + count > limit * CROWN_CANDIDATE_HEADROOM) throw tooManyLeafSites(limit);
    for (let index = 0; index < count; index++) {
      candidates.push(sampleBranch(branch, lerp(spec.start, 1, index / (count - 1))));
    }
  }
  const center = scaleVector(candidates.reduce((sum, sample) => addVectors(sum, sample.position), [0, 0, 0]), 1 / candidates.length);
  const distances = candidates.map(sample => vectorLength(subtractVectors(sample.position, center)));
  const reach = [...distances].sort((first, second) => first - second)[Math.floor(distances.length * 0.9)] || 1;
  const leafSites = [];
  candidates.forEach((sample, index) => {
    const outside = clamp(distances[index] / reach, 0, 1);
    if (random() > interiorKeep + (1 - interiorKeep) * outside * outside * (3 - 2 * outside)) return;
    const outward = normalized(subtractVectors(sample.position, center));
    const direction = normalized(addVectors(
      addVectors(scaleVector(outward, outwardTilt), scaleVector(WORLD_UP, upTilt)),
      addVectors(scaleVector(sample.direction, 0.3), scaleVector(randomUnitOffset(random), 0.25)),
    ));
    leafSites.push({ position: sample.position, direction, scale: 0.8 + random() * 0.45, roll: (random() - 0.5) * 0.8 });
  });
  if (leafSites.length > limit) throw tooManyLeafSites(limit);
  return leafSites;
}

function growSkeleton(preset, height, random, leafMode, seed) {
  const placeCrown = Boolean(preset.leaf.placement) && leafMode === 'cards';
  const lastLevel = preset.levels.length - 1;
  const branches = [];
  const leafSites = [];

  function addLeafSites(branch) {
    const spec = preset.leaf;
    const paired = preset.levels[branch.level].pairedLeaves;
    const count = Math.max(2, Math.round(branch.length * spec.sitesPerMeter));
    const limit = treeLeafSiteLimit(preset);
    if (leafSites.length + count * (paired ? 2 : 1) > limit) throw tooManyLeafSites(limit);
    for (let index = 0; index < count; index++) {
      const sample = sampleBranch(branch, lerp(spec.start, 1, index / (count - 1)));
      const sideAxis = normalized(crossProduct(sample.direction, WORLD_UP));
      const directions = paired
        ? [-1, 1].map(side => normalized(addVectors(scaleVector(sample.direction, 0.5), scaleVector(sideAxis, 0.85 * side))))
        : [normalized(addVectors(addVectors(sample.direction, scaleVector(WORLD_UP, spec.upBias)), scaleVector(randomUnitOffset(random), 0.9)))];
      for (const direction of directions) {
        leafSites.push({ position: sample.position, direction, scale: 0.8 + random() * 0.45, roll: (random() - 0.5) * 0.8 });
      }
    }
  }

  function spawnChildren(branch, spec, twist) {
    for (const slot of createChildSlots(spec, random)) {
      if (twist) slot.azimuth += twist * slot.fraction;
      const sample = sampleBranch(branch, slot.fraction);
      const drawnAngle = randomInRange(random, spec.angle);
      const progress = (slot.fraction - spec.start) / Math.max(spec.end - spec.start, 1e-6);
      // A preset with `angleTop` leans its branches from `angle` at the first slot to `angleTop` at the last: steep limbs high up.
      const angle = spec.angleTop === undefined ? drawnAngle : drawnAngle + (spec.angleTop - (spec.angle[0] + spec.angle[1]) / 2) * progress;
      const direction = sproutDirection(sample, slot, angle);
      growBranch({
        origin: sample.position,
        direction,
        length: branch.length * randomInRange(random, spec.lengthRatio) * lengthProfile(spec.profile, progress),
        radius: sample.radius * spec.radiusRatio,
        level: branch.level + 1,
      });
    }
  }

  // A stem split (Weber and Penn 1995, 4.2): the trunk ends in a fork of limbs that leave it at `angle` and spread round it, so a
  // broad crown has no central leader. Each limb is `lengthRatio` of the trunk long.
  function spawnSplitLimbs(trunk, { count, angle, lengthRatio, radiusRatio }) {
    const tip = sampleBranch(trunk, 1);
    const firstAzimuth = random() * FULL_TURN;
    for (let index = 0; index < count; index++) {
      const azimuth = firstAzimuth + index / count * FULL_TURN + (random() - 0.5) * 0.5;
      growBranch({
        origin: tip.position,
        direction: sproutDirection(tip, { azimuth }, angle * (0.85 + random() * 0.3)),
        length: trunk.length * lengthRatio * (0.85 + random() * 0.3),
        radius: tip.radius * radiusRatio,
        level: 1,
      });
    }
  }

  function growBranch({ origin, direction, length, radius, level }) {
    const parameters = preset.levels[level];
    const walked = { level, ...walkBranch(origin, direction, length, radius, parameters, random) };
    const branch = level > 0 ? pruneToEnvelope(walked, preset.envelope, height) : walked;
    branches.push(branch);
    if (parameters.children) spawnChildren(branch, parameters.children, parameters.twist);
    if (level === 0 && parameters.split) spawnSplitLimbs(branch, parameters.split);
    if (level === lastLevel && !placeCrown) addLeafSites(branch);
  }

  const trunkSettings = preset.levels[0];
  const leanAngle = random() * FULL_TURN;
  const lean = trunkSettings.lean ?? 0;
  growBranch({
    origin: [0, 0, 0],
    direction: normalized([Math.cos(leanAngle) * lean, 1, Math.sin(leanAngle) * lean]),
    length: height * (trunkSettings.lengthScale ?? 1),
    radius: height * preset.trunkRadiusRatio,
    level: 0,
  });
  const placed = !placeCrown ? { leafSites }
    : preset.leaf.placement.depth === undefined ? placeCrownLeafSites(branches, height, preset, seed)
      : { leafSites: placeBranchLevelLeafSites(branches, preset, random) };
  return { branches, height, leafSites: placed.leafSites, leafTwigs: placed.leafTwigs ?? [], crown: describeCrown(placed.leafSites) };
}

function describeCrown(leafSites) {
  return describeCrownShape(leafSites.map(site => site.position));
}

/** Every `stride`-th ring of a branch, and always its tip. */
function thinnedRings(points, radii, stride) {
  const kept = points.map((point, index) => index).filter(index => index % stride === 0 || index === points.length - 1);
  return { points: kept.map(index => points[index]), radii: kept.map(index => radii[index]) };
}

// A leaf twig is drawn as a three-sided stick from its base to its tip (#3057): it only has to hold its card, and a ring
// per step would put more triangles in the twigs than in the leaves.
const LEAF_TWIG_SIDES = 3;
const LEAF_TWIG_RING_STRIDE = 3;

function buildBark(skeleton, preset, setting, bark) {
  const lastLevel = preset.levels.length - 1;
  const maximumLevel = setting.maximumBranchLevel < 0 ? lastLevel + setting.maximumBranchLevel : setting.maximumBranchLevel;
  const builder = createMeshBuilder();
  for (const branch of skeleton.branches) {
    if (branch.level > maximumLevel) continue;
    const baseSides = preset.sides[Math.min(branch.level, preset.sides.length - 1)];
    const sides = Math.max(3, Math.round(baseSides * setting.sideScale));
    let { points, radii } = branch;
    if (setting.pointStride > 1) ({ points, radii } = thinnedRings(points, radii, setting.pointStride));
    if (branch.level === 0) {
      const direction = normalized(subtractVectors(points[1], points[0]));
      points = [addScaled(points[0], direction, -0.3), ...points];
      radii = [radii[0] * preset.rootFlare, ...radii];
    }
    addTube(builder, points, radii, sides, bark.tileSize, [1, 1, 1], { worldScaleUv: bark.scanned });
  }
  // Only the near level draws them: past it a leaf card is one quad, and a stick under it is under a pixel wide.
  for (const twig of setting.leafTwigs ? skeleton.leafTwigs ?? [] : []) {
    if (twig.level > maximumLevel) continue;
    const { points, radii } = thinnedRings(twig.points, twig.radii, LEAF_TWIG_RING_STRIDE);
    addTube(builder, points, radii, LEAF_TWIG_SIDES, bark.tileSize, [1, 1, 1], { worldScaleUv: bark.scanned });
  }
  return builder.build();
}

/**
 * The trunk alone with half the sides, for a shadow map whose texels are wider than any branch. `error` is the width of
 * the thickest branch it drops plus the corners it cuts from the trunk: detail thinner than that covers less than a
 * texel of the map, so a level is used only when one texel is at least this wide.
 */
function buildShadowTrunk(skeleton, preset, bark) {
  const trunkOnly = { sideScale: 0.5, maximumBranchLevel: 0 };
  const thickestBranchRadius = Math.max(0, ...skeleton.branches.filter(branch => branch.level > 0).map(branch => branch.radii[0]));
  const trunkRadius = skeleton.branches[0].radii[0] * preset.rootFlare;
  return { geometry: buildBark(skeleton, preset, trunkOnly, bark), error: 2 * thickestBranchRadius + 0.15 * trunkRadius };
}

// The trunk of the shadow level again with a third of its rings, which cuts a bend of the trunk by at most this many meters.
const THINNED_TRUNK_ERROR = 0.3;

function buildThinnedShadowTrunk(skeleton, preset, bark, trunk) {
  const thinned = { sideScale: 0.25, maximumBranchLevel: 0, pointStride: 3 };
  return { geometry: buildBark(skeleton, preset, thinned, bark), error: trunk.error + THINNED_TRUNK_ERROR };
}

function isTextureDescriptor(value) {
  return Boolean(value) && typeof value === 'object' && Boolean(value.image);
}

/**
 * Picks the scanned bark set for a species. `barkTextures` is either one set
 * (`{ color, normal, roughness }`) or an object keyed by species name; returns null for procedural bark.
 */
export function resolveBarkTextures(barkTextures, species) {
  if (!barkTextures) return null;
  const set = isTextureDescriptor(barkTextures.color) ? barkTextures : barkTextures[species];
  if (!set) return null;
  if (!isTextureDescriptor(set.color)) throw new TypeError(`Bark textures for ${species} need a color texture descriptor.`);
  for (const channel of ['normal', 'roughness']) {
    if (set[channel] !== undefined && !isTextureDescriptor(set[channel])) throw new TypeError(`Bark ${channel} must be a texture descriptor.`);
  }
  return set;
}

/**
 * Picks the scanned leaf cards for a species. `leafTextures` is one set (`{ color, normal, crown }`) or an object keyed
 * by species name, as `loadLeafTextures` returns; returns null for procedural leaves.
 */
export function resolveLeafTextures(leafTextures, species) {
  if (!leafTextures) return null;
  if (typeof leafTextures !== 'object' || Array.isArray(leafTextures)) throw new TypeError('leafTextures must be an object.');
  const isSingle = isTextureDescriptor(leafTextures.color) || LEAF_TEXTURE_CHANNELS.some(channel => channel in leafTextures);
  if (!isSingle) {
    for (const key of Object.keys(leafTextures)) {
      if (!Object.hasOwn(SPECIES, key)) throw new TypeError(`Unknown leafTextures species: ${key}.`);
    }
  }
  const set = isSingle ? leafTextures : leafTextures[species];
  if (!set) return null;
  if (!isTextureDescriptor(set.color)) throw new TypeError(`Leaf textures for ${species} need a color texture descriptor.`);
  for (const channel of ['normal', 'crown']) {
    if (set[channel] !== undefined && !isTextureDescriptor(set[channel])) throw new TypeError(`Leaf ${channel} must be a texture descriptor.`);
  }
  return set;
}

// A number in [0, 1) for an integer cell and a channel, the same on every machine and independent of the tree's random
// stream, so tinting the leaves moves none of them.
function cellHash(cell, channel, salt) {
  let hash = Math.imul(cell[0] | 0, 73856093) ^ Math.imul(cell[1] | 0, 19349663) ^ Math.imul(cell[2] | 0, 83492791) ^ Math.imul(channel + 1 + salt * 4, 2654435761);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822519);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489917);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

// Real crowns change green from clump to clump and turn darker and cooler inside, where only sky light filtered through
// other leaves reaches. The clump is a cell of the crown, the same cell the far level merges into one clump card, so every
// level of a tree carries the same tint and nothing shifts colour when the level changes (issue #2991).
const CLUMP_VALUE_SPREAD = 0.16;
// Within a clump the leaves still differ: a finer cell (a tenth of the crown radius) lightens or darkens a few leaves, a speckle
// of light and dark as in a photo. The spread is capped so no cell is a blotch, and the far level averages it with its clump.
const SPECKLE_CELL_DIVISOR = 9;
const SPECKLE_VALUE_SPREAD = 0.34;
const SPECKLE_WARMTH = 0.05;
const CLUMP_WARMTH = [0.04, 0.02, -0.04];
const INNER_COOLING = [-0.3, -0.08, 0.22];

function crownTint(skeleton, position, distanceFraction) {
  const cellSize = skeleton.crown.radius / 2.1;
  const cell = position.map(value => Math.floor(value / cellSize));
  const { tintSalt } = skeleton.crown;
  const value = 1 + (cellHash(cell, 0, tintSalt) - 0.5) * CLUMP_VALUE_SPREAD;
  const warmth = (cellHash(cell, 1, tintSalt) - 0.5) * 2;
  const speckleCell = position.map(coordinate => Math.floor(coordinate * SPECKLE_CELL_DIVISOR / skeleton.crown.radius));
  const speckle = 1 + (cellHash(speckleCell, 2, tintSalt) - 0.5) * SPECKLE_VALUE_SPREAD;
  const speckleWarmth = (cellHash(speckleCell, 3, tintSalt) - 0.5) * 2 * SPECKLE_WARMTH;
  const cooling = (1 - distanceFraction) ** 1.2;
  const tips = tipTint(distanceFraction);
  return [0, 1, 2].map(index => value * speckle * (1 + speckleWarmth * (index === 2 ? -1 : 1)) * (1 + CLUMP_WARMTH[index] * warmth) * (1 + INNER_COOLING[index] * cooling) * tips[index]);
}

function crownShading(skeleton, position, skyLift, light) {
  const { crown } = skeleton;
  const depth = crownDepth(crown, position);
  const heightFraction = clamp((position[1] - crown.center[1]) / crown.radius * 0.5 + 0.5, 0, 1);
  return {
    brightness: crownBrightness(light, depth, heightFraction),
    canopyNormal: roundedCanopyNormal(crown, position, skyLift),
    tint: crownTint(skeleton, position, depth),
  };
}

function addMeshLeaves(builder, skeleton, spec, site, scale, random) {
  const rounding = roundedNormalSettings(spec, 0.45);
  const { brightness, canopyNormal, tint } = crownShading(skeleton, site.position, rounding.skyLift, crownLightSettings(spec));
  for (let index = 0; index < spec.meshPerSite; index++) {
    const yaw = (index - (spec.meshPerSite - 1) / 2) * spec.meshSpread;
    const direction = normalized(addScaled(rotateAroundUp(site.direction, yaw), WORLD_UP, (random() - 0.5) * 0.5));
    const length = spec.meshLength * site.scale * scale;
    addLeafSurface(builder, {
      origin: site.position,
      frame: createLeafFrame(direction, site.roll + (random() - 0.5) * 0.6),
      length,
      width: spec.meshWidth * site.scale * scale,
      rows: spec.profile,
      droop: spec.droop,
      fold: spec.fold,
      canopyNormal,
      canopyBlend: rounding.blend,
      colorBase: LEAF_COLOR_BASE,
      colorTip: LEAF_COLOR_TIP,
      brightness: brightness * (0.9 + random() * 0.2) / 1.5,
      tint,
      // Mesh leaves export to GLB as vertex colours, which glTF keeps within [0, 1].
      colorCeiling: 1,
    });
  }
}

// A crown placement paints its twig texture as a 2 x 2 atlas of spray variants (#3057): each card draws one cell, picked by
// its variant index. A plain species and the pine's fanned placement draw the whole texture.
const FULL_TEXTURE_RECT = Object.freeze({ minU: 0, minV: 0, maxU: 1, maxV: 1 });
function cardUvRect(crowned, variantIndex) {
  return crowned ? atlasCellRect(variantIndex) : FULL_TEXTURE_RECT;
}

/** Whether a card draws a spray cell as two flat triangles: a twig crown (#3057), not a placement on branch levels (`depth`, the pine). */
function drawsSprayCards(spec) {
  return Boolean(spec.placement) && spec.placement.depth === undefined;
}

// `tipScale` (a far level, #3051) pulls a bigger card back along its direction so its tip stays where the tip of a card of that scale
// would be: the far card fills the crown inward and leaves its width alone.
function addCards(builder, skeleton, spec, site, scale, random, variantIndex = 0, { tipScale = scale, cardCount = spec.cardsPerSite } = {}) {
  const pullBack = spec.cardSize[1] * site.scale * (scale - tipScale);
  const origin = addScaled(site.position, site.direction, -pullBack);
  const rounding = roundedNormalSettings(spec, 0.55);
  const { brightness, canopyNormal, tint } = crownShading(skeleton, site.position, rounding.skyLift, crownLightSettings(spec));
  const firstRoll = (random() - 0.5) * 0.6;
  // A twig crown (#3057) draws each card as two flat triangles; a plain species keeps its three-row, drooping card.
  const crowned = drawsSprayCards(spec);
  // Crossed pairs turn each card a quarter turn from the last; the pine's placement (#3041) fans them a little around the same
  // upward, outward plate, so every card lies like a leaf and none stands edge-on.
  const fan = spec.placement?.cardFan;
  for (let index = 0; index < cardCount; index++) {
    const roll = fan === undefined
      ? firstRoll + index * (Math.PI / 2 + (random() - 0.5) * 0.5)
      : firstRoll + (index - (cardCount - 1) / 2) * fan;
    addLeafSurface(builder, {
      origin,
      frame: createLeafFrame(site.direction, roll),
      length: spec.cardSize[1] * site.scale * scale,
      width: spec.cardSize[0] * site.scale * scale,
      rows: crowned ? [[0, 1], [1, 1]] : [[0, 1], [0.5, 1], [1, 1]],
      backFaces: false,
      droop: crowned ? 0 : 0.12,
      uvRect: cardUvRect(crowned, variantIndex),
      canopyNormal,
      canopyBlend: rounding.blend,
      colorBase: LEAF_COLOR_BASE,
      colorTip: LEAF_COLOR_TIP,
      brightness: brightness * (0.9 + random() * 0.2),
      tint,
    });
  }
}

function addBlob(builder, center, radius, brightness = 1, tint = [1, 1, 1]) {
  const segments = 8;
  const rings = 5;
  const firstVertex = builder.vertexCount;
  for (let ring = 0; ring <= rings; ring++) {
    const polar = ring / rings * Math.PI;
    for (let segment = 0; segment <= segments; segment++) {
      const azimuth = (segment % segments) / segments * FULL_TURN;
      const direction = [Math.sin(polar) * Math.cos(azimuth), Math.cos(polar), Math.sin(polar) * Math.sin(azimuth)];
      const jitter = 1 + (valueNoise(direction[0] * 2 + center[0], direction[2] * 2 + center[2], 3) - 0.5) * 0.5;
      const position = [center[0] + direction[0] * radius * jitter, center[1] + direction[1] * radius * 0.8 * jitter, center[2] + direction[2] * radius * jitter];
      const color = scaleVector(LEAF_COLOR_BASE, brightness).map((channel, index) => Math.min(1, channel * tint[index]));
      builder.addVertex(position, direction, segment / segments, ring / rings, color);
    }
  }
  const ringSize = segments + 1;
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const current = firstVertex + ring * ringSize + segment;
      builder.addTriangle(current, current + 1, current + ringSize);
      builder.addTriangle(current + ringSize, current + 1, current + ringSize + 1);
    }
  }
}

function addCrownClumps(builder, skeleton, spec, mode, random, widthScale = 1) {
  const cellSize = skeleton.crown.radius / 2.1;
  const cells = new Map();
  for (const site of skeleton.leafSites) {
    const key = site.position.map(value => Math.floor(value / cellSize)).join(',');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(site);
  }
  // Two cards of a clump lie about flat and the third stands along the vertical. Each clump rolls its standing card by the
  // golden angle from the last, so the standing cards of a crown face every way evenly and the crown looks as bright from every
  // side (issue #432). Unrolled, they all faced one world direction, and the far levels were three times darker from one side.
  let clumpIndex = 0;
  for (const sites of cells.values()) {
    const center = scaleVector(sites.reduce((sum, site) => addVectors(sum, site.position), [0, 0, 0]), 1 / sites.length);
    const yaw = clumpIndex * GOLDEN_ANGLE;
    clumpIndex++;
    const rounding = roundedNormalSettings(spec, 0);
    const shading = crownShading(skeleton, center, rounding.skyLift, crownLightSettings(spec));
    // The card stands for every leaf of its cell, so it takes their mean tint; the centre alone sits deeper and reads cooler.
    const tint = [0, 1, 2].map(index => sites.reduce((sum, site) => sum + crownShading(skeleton, site.position, rounding.skyLift, crownLightSettings(spec)).tint[index], 0) / sites.length);
    const radius = cellSize * (0.55 + 0.1 * Math.min(sites.length, 5)) * widthScale * (spec.clumpScale ?? 1);
    if (mode === 'mesh') {
      addBlob(builder, center, radius, shading.brightness / 1.5, tint);
      continue;
    }
    for (let card = 0; card < 3; card++) {
      const direction = card === 2 ? WORLD_UP : [Math.cos(card * 1.9 + center[0]), 0.15, Math.sin(card * 1.9 + center[2])];
      addLeafSurface(builder, {
        origin: addScaled(center, normalized(direction), -radius),
        frame: createLeafFrame(normalized(direction), card === 2 ? yaw : 0),
        length: radius * 2,
        width: radius * 2,
        rows: [[0, 1], [1, 1]],
        backFaces: false,
        canopyNormal: shading.canopyNormal,
        // Their own normals: blended toward the crown's, a sun behind the tree left the far levels near black (issue #432).
        canopyBlend: spec.clumpCanopyBlend ?? 0,
        colorBase: LEAF_COLOR_BASE,
        colorTip: LEAF_COLOR_TIP,
        brightness: shading.brightness,
        tint,
      });
    }
  }
}

function frondSegmentCount(setting) {
  if (setting.leafKeep >= 0.8) return 8;
  if (setting.leafKeep >= 0.25) return 5;
  if (setting.leafKeep >= 0.12) return 3;
  return 2;
}

// Curved V-folded frond ribbons along each palm frond rachis (#3051): replaces sparse perpendicular leaf cards with full pinnate fronds.
function addFrondRibbons(builder, skeleton, spec, segments, random) {
  for (const branch of skeleton.branches) {
    if (branch.level !== 1) continue;
    const frondWidth = branch.length * (spec.frondWidthRatio ?? 0.46);
    const roll = (random() - 0.5) * 0.32;
    const ringIndices = [];
    for (let step = 0; step <= segments; step++) {
      const progress = step / segments;
      const sample = sampleBranch(branch, progress);
      const frame = createLeafFrame(sample.direction, roll);
      const { brightness, canopyNormal, tint } = crownShading(skeleton, sample.position, roundedNormalSettings(spec, 0).skyLift, crownLightSettings(spec));
      const halfWidth = frondWidth * 0.5 * (0.85 + 0.15 * Math.sin(Math.PI * progress));
      const stepBrightness = brightness * lerp(0.78, 1.12, progress);
      const row = [-1, 0, 1].map((column) => {
        const position = column === 0
          ? sample.position
          : addScaled(addScaled(sample.position, frame.right, column * halfWidth), frame.normal, -0.24 * halfWidth);
        const ridgeNormal = normalized(addScaled(frame.normal, frame.right, column * 0.45));
        const shading = normalized(addVectors(scaleVector(ridgeNormal, 0.65), scaleVector(canopyNormal, 0.35)));
        const vertexColor = lerpVectors(LEAF_COLOR_BASE, LEAF_COLOR_TIP, progress).map((channel, index) => channel * stepBrightness * tint[index]);
        return builder.addVertex(position, shading, (column + 1) / 2, 1 - progress, vertexColor);
      });
      ringIndices.push(row);
    }
    for (let step = 0; step < segments; step++) {
      for (let column = 0; column < 2; column++) {
        const a = ringIndices[step][column];
        const b = ringIndices[step][column + 1];
        const belowLeft = ringIndices[step + 1][column];
        const belowRight = ringIndices[step + 1][column + 1];
        builder.addTriangle(a, b, belowLeft);
        builder.addTriangle(b, belowRight, belowLeft);
      }
    }
  }
}

/**
 * Whether a far level draws crown clumps. Leaf cards keep their own card at the far levels (#3051); a tree of mesh leaves and a
 * bush, whose small crown is made of clumps, still merge their leaves into clumps there.
 */
function drawsCrownClumps(setting, preset, mode) {
  return Boolean(setting.clumps) && (mode === 'mesh' || Boolean(preset.leaf.farClumps));
}

/**
 * The sites a far level draws a card on (#3051): the same share of the sites in every cell of the crown, carried across sparse
 * gap cells so isolated edge cells do not inflate into blocky plates while dense lobes and the crown centre keep their share.
 */
function pickFarSites(skeleton, keep) {
  const cellSize = skeleton.crown.radius / 2.1;
  const cells = new Map();
  for (const site of skeleton.leafSites) {
    const key = site.position.map(value => Math.floor(value / cellSize)).join(',');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(site);
  }
  const picked = [];
  let carry = 0.5;
  for (const sites of cells.values()) {
    const exact = sites.length * keep + carry;
    const count = Math.floor(exact);
    carry = exact - count;
    for (let index = 0; index < count; index++) picked.push(sites[Math.floor((index + 0.5) * sites.length / count)]);
  }
  return picked;
}

function buildFoliage(skeleton, preset, mode, levelSetting, random, levelIndex) {
  if (preset.leaf.frondRibbon && mode === 'cards') {
    const builder = createMeshBuilder({ withColors: true });
    addFrondRibbons(builder, skeleton, preset.leaf, frondSegmentCount(levelSetting), random);
    return builder.build();
  }
  // A species may tune a far level (#3051).
  const setting = { ...levelSetting, ...preset.leaf.farCards?.[levelIndex] };
  const builder = createMeshBuilder({ withColors: true });
  if (setting.leafKeep === 0 || drawsCrownClumps(setting, preset, mode)) {
    addCrownClumps(builder, skeleton, preset.leaf, mode, random, setting.clumps?.crownScale);
    return builder.build();
  }
  if (setting.tipScale !== undefined && mode === 'cards') {
    // A twig-crown tree (`farPair`) keeps its fanned pair, which lies like a leaf plate, at half the share of sites. Every other species
    // gets one card to a site: far away a crossed pair reads as a plus sign. The share of sites doubles with it, so the leaf area stays
    // that of level 1 either way.
    const fannedPair = Boolean(preset.leaf.farPair);
    const cardCount = fannedPair ? preset.leaf.cardsPerSite : 1;
    const keep = Math.min(1, fannedPair ? setting.leafKeep : setting.leafKeep * preset.leaf.cardsPerSite);
    pickFarSites(skeleton, keep).forEach((site, index) => {
      addCards(builder, skeleton, preset.leaf, site, setting.leafScale, random, index, { tipScale: setting.tipScale, cardCount });
    });
    return builder.build();
  }
  const stride = Math.round(1 / setting.leafKeep);
  skeleton.leafSites.forEach((site, index) => {
    if (index % stride !== 0) return;
    if (mode === 'mesh') addMeshLeaves(builder, skeleton, preset.leaf, site, setting.leafScale, random);
    else addCards(builder, skeleton, preset.leaf, site, setting.leafScale, random, Math.floor(index / stride));
  });
  return builder.build();
}

function createBarkMaterial(preset, scannedTextures) {
  if (!scannedTextures) {
    return { color: preset.bark.tint, roughness: 0.95, metallic: 0, emission: 0, map: barkTextureDescriptor(preset.bark.texture) };
  }
  const material = { color: [1, 1, 1], roughness: 1, metallic: 0, emission: 0, map: scannedTextures.color };
  if (scannedTextures.normal) material.normalMap = scannedTextures.normal;
  if (scannedTextures.roughness) material.metallicRoughnessMap = scannedTextures.roughness;
  return material;
}

// Thinner leaf layers for a shadow map whose texels are wider than a leaf. Each keeps the covered area of the layer above it
// (fewer leaves, each larger), draws with the same material as the tree, and `error` is how far a leaf may sit from where
// the full layer has one: about the spacing of the leaves it replaces.
const SHADOW_FOLIAGE_SETTINGS = [
  { leafKeep: 0.34, leafScale: 1.7, error: 1 },
  { leafKeep: 0.125, leafScale: 2.8, error: 2 },
];

function buildShadowFoliage(skeleton, preset, mode, seed, firstSetting) {
  return SHADOW_FOLIAGE_SETTINGS.slice(firstSetting).map((setting, index) => ({
    geometry: buildFoliage(skeleton, preset, mode, setting, createRandom(seed * 104729 + 50 + firstSetting + index)),
    error: setting.error,
  }));
}

function createMaterials(preset, mode, scannedBark, scannedLeaves) {
  const bark = createBarkMaterial(preset, scannedBark);
  if (mode === 'mesh') {
    const foliage = { tag: 'foliage', color: scaleVector(preset.leaf.foliageColor, 1.5), roughness: 0.8, metallic: 0, emission: 0 };
    return { bark, foliage, crown: foliage };
  }
  const cardMaterial = (texture) => ({
    tag: 'foliage', color: preset.leaf.tint, roughness: 0.85, metallic: 0, emission: 0,
    map: leafTextureDescriptor(texture, preset.leaf.color), alphaMode: 'mask', alphaCutoff: 0.5, doubleSided: true,
  });
  if (!scannedLeaves) return { bark, foliage: cardMaterial(preset.leaf.texture), crown: cardMaterial('clump') };
  // Scanned cards keep their own colour; the vertex colours still shade the crown from its centre outward.
  const scannedCard = (map, normalMap) => ({
    tag: 'foliage', color: SCANNED_LEAF_TINT, roughness: 0.75, metallic: 0, emission: 0,
    map, ...(normalMap ? { normalMap, normalScale: [0.7, 0.7] } : {}), alphaMode: 'mask', alphaCutoff: 0.5, doubleSided: true,
  });
  return {
    bark,
    foliage: scannedCard(scannedLeaves.color, scannedLeaves.normal),
    crown: scannedLeaves.crown ? scannedCard(scannedLeaves.crown) : cardMaterial('clump'),
  };
}

// Every level describes the same crown, so every level reads one sky visibility field, measured on the leaves of level 0.
// `skyVisibility` is worked out the first time something reads it (the renderer, when it uploads the geometry), so a
// tree that is only measured or exported costs nothing extra, and a forest of distinct trees pays for the ones drawn.
// A level's mean is taken over the leaf its vertices stand for, not over the vertices, because a clump has few vertices for a lot of leaf.

function bakeCrownSkyVisibility(levels, species, clumpLevels) {
  const foliageOf = level => level.parts[1].geometry;
  const coverageOf = geometry => vertexCoverage(geometry.positions, geometry.indices);
  let field = null;
  for (const [levelIndex, level] of levels.entries()) {
    const part = level.parts[1];
    const { geometry } = part;
    if (geometry.positions.length === 0) continue;
    // The gains were fitted to crown clumps; a level of leaf cards is area-matched to level 1 and needs none.
    const gain = clumpLevels[levelIndex] ? TREE_LEVEL_GAINS[species]?.[levelIndex] : undefined;
    if (gain) {
      const colorGain = gain.color * leafAreaCorrection(geometry, foliageOf(levels[0]), gain.area, TREE_LEVEL_GAINS[species].areaExponent);
      if (part.material.map) geometry.colors = geometry.colors.map(channel => channel * colorGain);
      else part.material = { ...part.material, color: part.material.color.map(channel => Math.min(1, channel * colorGain)) };
    }
    let skyVisibility = null;
    Object.defineProperty(geometry, 'skyVisibility', {
      enumerable: true,
      configurable: true,
      get() {
        field ??= createCrownSkyField(foliageOf(levels[0]).positions);
        if (!skyVisibility) {
          skyVisibility = field.visibilityOf(geometry.positions);
          if (levelIndex > 0) {
            const levelZero = foliageOf(levels[0]);
            const targetMean = coverageMean(levelZero.skyVisibility, coverageOf(levelZero));
            skyVisibility = matchMeanVisibility(skyVisibility, targetMean, coverageOf(geometry));
            if (gain) skyVisibility = scaleVisibility(skyVisibility, gain.sky);
          }
        }
        return skyVisibility;
      },
    });
  }
}

// A tree whose lower level carries more leaf area against level 0 than the species usually does draws that level darker (its
// clumps overlap and shade each other more), so the colour gain grows with the area ratio (issue #432). `meanLogArea` is the
// species' usual log area ratio for that level, and the exponent how strongly the brightness follows it.
function leafAreaCorrection(geometry, levelZero, meanLogArea, exponent) {
  if (meanLogArea === undefined || !exponent) return 1;
  const leafArea = foliage => vertexCoverage(foliage.positions, foliage.indices).reduce((sum, share) => sum + share, 0);
  return Math.exp(exponent * (Math.log(leafArea(geometry) / leafArea(levelZero)) - meanLogArea));
}

function boundsOf(geometries) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const geometry of geometries) {
    for (let offset = 0; offset < geometry.positions.length; offset++) {
      const axis = offset % 3;
      minimum[axis] = Math.min(minimum[axis], geometry.positions[offset]);
      maximum[axis] = Math.max(maximum[axis], geometry.positions[offset]);
    }
  }
  return { minimum, maximum };
}

function describeLevel(parts) {
  return { parts, triangles: parts.reduce((total, part) => total + part.geometry.indices.length / 3, 0) };
}

function growthError(path, value, expected) {
  throw new RangeError(`${path} must be ${expected}; got ${JSON.stringify(value)}.`);
}

/**
 * The species a tree grows as and the preset its skeleton follows. A named preset (`TREE_PRESETS`) or `tree` growth
 * overrides give a new preset built on the species; with neither the species preset is used as it is.
 */
export function resolveTreePreset({ species, preset, tree } = {}) {
  const named = preset === undefined ? null : TREE_PRESETS[preset];
  if (preset !== undefined && !named) throw new RangeError(`Unknown tree preset: ${preset}; use one of ${Object.keys(TREE_PRESETS).join(', ')}.`);
  if (named && species !== undefined && species !== named.species) {
    throw new RangeError(`Tree preset ${preset} grows as ${named.species}; drop species ${species} or pick a preset of that species.`);
  }
  const baseSpecies = named ? named.species : species;
  const base = SPECIES[baseSpecies];
  if (!base) throw new RangeError(`Unknown tree species: ${baseSpecies}`);
  const presetLevels = named?.tree.levels ?? base.levels.length - 1;
  const overrides = mergeTreeGrowth(named?.tree ?? {}, tree === undefined ? {} : checkTreeGrowth(tree, presetLevels, growthError));
  if (Object.keys(overrides).length === 0 && !named?.height && !named?.leaf) return { species: baseSpecies, preset: base };
  const grown = applyTreeGrowth(base, overrides, named?.height, named?.leaf, named?.habit);
  const branches = maximumBranchCount(grown.levels);
  if (branches > MAX_TREE_BRANCHES) {
    throw new RangeError(`This tree could grow ${branches} branches, above the limit of ${MAX_TREE_BRANCHES}; lower tree.branches or tree.levels.`);
  }
  return { species: baseSpecies, preset: grown };
}

/**
 * Grows one tree. `speciesOrOptions` is a species name ('broadleaf', 'birch', 'conifer', 'palm',
 * 'bush') or `{ species, preset, tree, height, leaves, barkTextures, barkTileSize, leafTextures }`, where `preset` names
 * one of `TREE_PRESETS` (oak, ash, aspen, birch, pine, palm, bush) and `tree` holds growth overrides (`TREE_PARAMETERS`). Returns three levels of detail; each level lists the
 * parts (`bark`, `foliage`) with their geometry and material, in local meters with the trunk at the origin. A broadleaf also
 * has `bareParts(levelIndex)`, the parts to draw at that level once it has shed its leaves: the bark with fine twigs.
 */
export function createTree(speciesOrOptions = 'broadleaf', seed = 1) {
  let options;
  if (typeof speciesOrOptions === 'string') {
    options = { species: speciesOrOptions };
  } else {
    if (!speciesOrOptions || typeof speciesOrOptions !== 'object' || Array.isArray(speciesOrOptions)) {
      throw new TypeError('createTree needs a species name or options object.');
    }
    for (const key of Object.keys(speciesOrOptions)) {
      if (!TREE_OPTION_KEYS.includes(key)) throw new TypeError(`Unknown createTree option: ${key}.`);
    }
    options = { ...speciesOrOptions };
  }
  const { species, preset } = resolveTreePreset(options);
  const leaves = options.leaves ?? 'cards';
  if (!['cards', 'mesh'].includes(leaves)) throw new RangeError('Leaves must be cards, mesh.');
  if (!Number.isFinite(seed)) throw new TypeError('Tree seed must be a finite number.');
  const random = createRandom(seed * 7919 + 17);
  const height = options.height ?? randomInRange(random, preset.height);
  checkTreeHeight(height);
  const skeleton = growSkeleton(preset, height, random, leaves, seed);
  const scannedBark = resolveBarkTextures(options.barkTextures, species);
  const bark = { scanned: Boolean(scannedBark), tileSize: options.barkTileSize ?? (scannedBark ? SCANNED_BARK_TILE_SIZE : BARK_TILE_SIZE) };
  const scannedLeaves = leaves === 'cards' ? resolveLeafTextures(options.leafTextures, species) : null;
  const materials = createMaterials(preset, leaves, scannedBark, scannedLeaves);
  const shadowTrunk = buildShadowTrunk(skeleton, preset, bark);
  const thinnedShadowTrunk = buildThinnedShadowTrunk(skeleton, preset, bark, shadowTrunk);
  const clumpLevels = LEVEL_SETTINGS.map(setting => setting.leafKeep === 0 || drawsCrownClumps(setting, preset, leaves));
  const levels = LEVEL_SETTINGS.map((setting, levelIndex) => {
    const levelRandom = createRandom(seed * 104729 + levelIndex);
    const foliageMaterial = clumpLevels[levelIndex] ? materials.crown : materials.foliage;
    const barkSetting = preset.leaf.frondRibbon && leaves === 'cards' ? { ...setting, maximumBranchLevel: 0 } : setting;
    const barkGeometry = buildBark(skeleton, preset, barkSetting, bark);
    const foliageGeometry = buildFoliage(skeleton, preset, leaves, setting, levelRandom, levelIndex);
    // Level 0 can drop to either thinner layer and level 1 to the second; the crown clumps of level 2 are thin enough.
    const shadowFoliage = clumpLevels[levelIndex] ? [] : buildShadowFoliage(skeleton, preset, leaves, seed, levelIndex);
    return describeLevel([
      { role: 'bark', geometry: barkGeometry, material: materials.bark, tintable: false, shadowLods: [{ geometry: barkGeometry, error: 0 }, shadowTrunk, thinnedShadowTrunk] },
      {
        role: 'foliage', geometry: foliageGeometry, material: foliageMaterial, tintable: true,
        ...(shadowFoliage.length ? { shadowLods: [{ geometry: foliageGeometry, error: 0 }, ...shadowFoliage] } : {}),
      },
    ]);
  });
  bakeCrownSkyVisibility(levels, species, clumpLevels);
  const bareParts = preset.bareTwigs ? createBareParts(skeleton, preset, seed, bark, materials, [shadowTrunk, thinnedShadowTrunk]) : null;
  return {
    kind: 'tree', species, ...(options.preset === undefined ? {} : { preset: options.preset }), seed, height, leaves, levels, materials,
    ...(bareParts ? { bareParts } : {}),
    distances: TREE_LEVEL_DISTANCES,
    bounds: boundsOf(levels[0].parts.map(part => part.geometry)),
  };
}

function grassMaterial(style, color) {
  if (style === 'cards') {
    return { tag: 'grass', color: [1, 1, 1], roughness: 0.9, metallic: 0, emission: 0, map: leafTextureDescriptor('grass', [80, 128, 40]), alphaMode: 'mask', alphaCutoff: 0.5, doubleSided: true };
  }
  return { tag: 'grass', color, roughness: 0.9, metallic: 0, emission: 0 };
}

function buildGrassBlades(random, blades, height, radius, widthScale) {
  const builder = createMeshBuilder({ withColors: true });
  for (let blade = 0; blade < blades; blade++) {
    const azimuth = random() * FULL_TURN;
    const distance = Math.sqrt(random()) * radius;
    const lean = 0.2 + random() * 0.4;
    addLeafSurface(builder, {
      origin: [Math.cos(azimuth) * distance, 0, Math.sin(azimuth) * distance],
      frame: createLeafFrame(normalized([Math.cos(azimuth) * lean, 1, Math.sin(azimuth) * lean]), random() * FULL_TURN),
      length: height * (0.6 + random() * 0.6),
      width: 0.04 * widthScale * (0.8 + random() * 0.5),
      rows: [[0, 1], [0.35, 0.85], [0.7, 0.5], [1, 0]],
      droop: 0.3 + random() * 0.4,
      canopyNormal: WORLD_UP,
      canopyBlend: 0.55,
      colorBase: [0.43, 0.5, 0.39],
      colorTip: [1, 1, 0.78],
    });
  }
  return builder.build();
}

function buildGrassCards(random, height, radius) {
  const builder = createMeshBuilder({ withColors: true });
  const startAngle = random() * Math.PI;
  for (let card = 0; card < 3; card++) {
    const angle = startAngle + card * Math.PI / 3;
    const right = [Math.cos(angle), 0, Math.sin(angle)];
    addLeafSurface(builder, {
      origin: [0, 0, 0],
      frame: { forward: WORLD_UP, right, normal: crossProduct(right, WORLD_UP) },
      length: height * (0.9 + random() * 0.2),
      width: radius * 2.4,
      rows: [[0, 1], [0.5, 1], [1, 1]],
      backFaces: false,
      droop: 0.1,
      canopyNormal: WORLD_UP,
      canopyBlend: 0.6,
      colorBase: [0.6, 0.65, 0.55],
      colorTip: [1, 1, 0.95],
    });
  }
  return builder.build();
}

/**
 * A tuft of grass. `style: 'blades'` (default) is real curved blade geometry with the swaying `grass` tag;
 * `'cards'` is three crossed alpha-masked cards. Level 1 has half the blades, wider.
 */
export function createGrassClump({ blades = 16, height = 0.45, radius = 0.13, style = 'blades', color = [0.23, 0.39, 0.07], seed = 1 } = {}) {
  if (!['blades', 'cards'].includes(style)) throw new RangeError('Grass style must be blades or cards.');
  checkClumpOptions('Grass blade', blades, 2048, height);
  checkGrassRadius(radius);
  checkSeed('createGrassClump', seed);
  const random = createRandom(seed * 6271 + 5);
  const material = grassMaterial(style, color);
  const geometries = style === 'cards'
    ? [buildGrassCards(random, height, radius), buildGrassCards(random, height, radius)]
    : [buildGrassBlades(random, blades, height, radius, 1), buildGrassBlades(random, Math.max(3, Math.round(blades / 2)), height, radius, 1.7)];
  const levels = geometries.map(geometry => describeLevel([{ role: 'grass', geometry, material, tintable: true }]));
  return { kind: 'grass', species: 'grass', seed, height, levels, materials: { grass: material }, distances: GRASS_LEVEL_DISTANCES, bounds: boundsOf(geometries) };
}

function buildFlowerPatch(random, flowers, height, petalColor) {
  const builder = createMeshBuilder({ withColors: true });
  const stemColor = [0.16, 0.3, 0.07];
  for (let flower = 0; flower < flowers; flower++) {
    const azimuth = random() * FULL_TURN;
    const distance = Math.sqrt(random()) * 0.14;
    const base = [Math.cos(azimuth) * distance, 0, Math.sin(azimuth) * distance];
    const stemHeight = height * (0.7 + random() * 0.5);
    const lean = [(random() - 0.5) * 0.12, 0, (random() - 0.5) * 0.12];
    const top = addVectors(addVectors(base, [0, stemHeight, 0]), lean);
    const middle = addVectors(lerpVectors(base, top, 0.5), scaleVector(lean, 0.6));
    addTube(builder, [base, middle, top], [0.005, 0.0045, 0.004], 3, 0.3, stemColor);
    const petals = 6;
    for (let petal = 0; petal < petals; petal++) {
      const angle = petal / petals * FULL_TURN;
      const forward = normalized([Math.cos(angle), 0.3, Math.sin(angle)]);
      addLeafSurface(builder, {
        origin: top, frame: createLeafFrame(forward, 0), length: 0.055, width: 0.04,
        rows: [[0, 0.5], [0.5, 1], [1, 0.5]], canopyNormal: WORLD_UP, canopyBlend: 0.5, colorBase: petalColor, colorTip: petalColor,
      });
    }
    addBlob(builder, addScaled(top, WORLD_UP, 0.004), 0.014);
  }
  return builder.build();
}

/** A patch of small flowers on thin stems; color lives in vertex colors, so one material serves every hue. */
export function createFlowerPatch({ flowers = 5, height = 0.4, color = [1, 0.85, 0.3], seed = 1 } = {}) {
  checkClumpOptions('Flower', flowers, 256, height);
  checkSeed('createFlowerPatch', seed);
  const random = createRandom(seed * 3571 + 11);
  const geometry = buildFlowerPatch(random, flowers, height, color);
  const material = { color: [1, 1, 1], roughness: 0.8, metallic: 0, emission: 0 };
  return { kind: 'flowers', species: 'flowers', seed, height, levels: [describeLevel([{ role: 'flowers', geometry, material, tintable: false }])], materials: { flowers: material }, distances: [], bounds: boundsOf([geometry]) };
}

const FLOWER_COLORS = [[0.95, 0.8, 0.25], [0.8, 0.35, 0.55], [0.9, 0.9, 0.85], [0.45, 0.4, 0.85]];

function createVariant(species, variantSeed, variantIndex, leaves, barkTextures, leafTextures, growth) {
  if (species === 'grass') return createGrassClump({ seed: variantSeed, height: 0.38 + 0.12 * (variantIndex % 3) });
  if (species === 'flowers') return createFlowerPatch({ seed: variantSeed, color: FLOWER_COLORS[variantIndex % FLOWER_COLORS.length] });
  return createTree({ species, leaves, barkTextures, leafTextures, ...growth }, variantSeed);
}

function poissonDiskPoints(area, radius, random, accept) {
  const cellSize = radius / Math.SQRT2;
  const columns = Math.ceil((area.maxX - area.minX) / cellSize) + 1;
  const rows = Math.ceil((area.maxZ - area.minZ) / cellSize) + 1;
  const grid = new Int32Array(columns * rows).fill(-1);
  const points = [];
  const cellOf = point => [Math.floor((point[0] - area.minX) / cellSize), Math.floor((point[1] - area.minZ) / cellSize)];
  const isFree = (point) => {
    if (point[0] < area.minX || point[0] > area.maxX || point[1] < area.minZ || point[1] > area.maxZ) return false;
    const [column, row] = cellOf(point);
    for (let rowOffset = -2; rowOffset <= 2; rowOffset++) {
      for (let columnOffset = -2; columnOffset <= 2; columnOffset++) {
        const neighborColumn = column + columnOffset;
        const neighborRow = row + rowOffset;
        if (neighborColumn < 0 || neighborRow < 0 || neighborColumn >= columns || neighborRow >= rows) continue;
        const neighbor = grid[neighborRow * columns + neighborColumn];
        if (neighbor >= 0 && Math.hypot(points[neighbor][0] - point[0], points[neighbor][1] - point[1]) < radius) return false;
      }
    }
    return accept(point);
  };
  const insert = (point) => {
    const [column, row] = cellOf(point);
    grid[row * columns + column] = points.length;
    points.push(point);
  };
  // Restarts let the fill cross regions that exclusion has cut off from the first dart.
  for (let restart = 0; restart < 24; restart++) {
    const start = [lerp(area.minX, area.maxX, random()), lerp(area.minZ, area.maxZ, random())];
    if (!isFree(start)) continue;
    const active = [points.length];
    insert(start);
    while (active.length) {
      const activeIndex = Math.floor(random() * active.length);
      const origin = points[active[activeIndex]];
      let placed = false;
      for (let attempt = 0; attempt < 24 && !placed; attempt++) {
        const angle = random() * FULL_TURN;
        const distance = radius * (1 + random());
        const candidate = [origin[0] + Math.cos(angle) * distance, origin[1] + Math.sin(angle) * distance];
        if (!isFree(candidate)) continue;
        active.push(points.length);
        insert(candidate);
        placed = true;
      }
      if (!placed) active.splice(activeIndex, 1);
    }
  }
  return points;
}

function slopeDegrees(terrainHeight, x, z) {
  const step = 0.6;
  const slopeX = (terrainHeight(x + step, z) - terrainHeight(x - step, z)) / (2 * step);
  const slopeZ = (terrainHeight(x, z + step) - terrainHeight(x, z - step)) / (2 * step);
  return Math.atan(Math.hypot(slopeX, slopeZ)) * 180 / Math.PI;
}

function chooseSpecies(speciesNames, weights, x, z, seed, random) {
  const scores = speciesNames.map((name, index) => weights[name] * (0.15 + valueNoise(x / 22, z / 22, seed + index * 17)) ** 2);
  let pick = random() * scores.reduce((total, score) => total + score, 0);
  for (let index = 0; index < scores.length; index++) {
    pick -= scores[index];
    if (pick <= 0) return speciesNames[index];
  }
  return speciesNames[speciesNames.length - 1];
}

function instanceMatrix(position, yaw, scale) {
  return mat4.fromRotationTranslationScale(mat4.create(), quat.setAxisAngle(quat.create(), WORLD_UP, yaw), position, [scale, scale, scale]);
}

function instanceParts(instance, levelIndex, label) {
  if (!instance.partsByLevel[levelIndex]) {
    instance.partsByLevel[levelIndex] = instance.variant.levels[levelIndex].parts.map((part) => ({
      name: `${label} ${part.role}`,
      geometry: part.geometry,
      shadowLods: part.shadowLods,
      matrix: instance.matrix,
      material: part.tintable ? { ...part.material, color: part.material.color.map((channel, axis) => Math.min(1, channel * instance.tint[axis])) } : part.material,
    }));
  }
  return instance.partsByLevel[levelIndex];
}

/**
 * Scatters vegetation with Poisson-disk spacing. `area` is `{ minX, maxX, minZ, maxZ }`, `density` is
 * instances per square meter, `slopeLimit` is degrees, `exclusion(x, z)` returns true to keep a spot clear
 * `barkTextures` and `leafTextures` (one set or one per species) swap procedural bark and leaf cards for scanned textures, and `mix` weighs species ('broadleaf', 'birch', 'conifer', 'palm', 'bush', 'grass', 'flowers').
 * `growth` (`{ preset, tree }`, as createTree takes them) grows every tree of the mix from that preset; give a one-species mix for it.
 * A few variants per species are shared by every instance, so the renderer batches them as instances.
 * Returns `{ instances, parts, variants, counts }`; `parts` shows every instance at full detail.
 */
export function scatterVegetation({
  area, density = 0.012, terrainHeight = () => 0, slopeLimit = 32, exclusion = () => false, seed = 1,
  mix = DEFAULT_MIX, variants = 3, leaves = 'cards', scale = [0.8, 1.25], spacing, barkTextures, leafTextures, growth,
} = {}) {
  if (!area || ![area.minX, area.maxX, area.minZ, area.maxZ].every(Number.isFinite) || area.maxX <= area.minX || area.maxZ <= area.minZ) {
    throw new TypeError('Scatter area needs finite minX < maxX and minZ < maxZ.');
  }
  if (typeof terrainHeight !== 'function') throw new TypeError('scatterVegetation terrainHeight must be a function.');
  if (typeof exclusion !== 'function') throw new TypeError('scatterVegetation exclusion must be a function.');
  checkScatterOptions({ area, density, spacing, variants, scale, mix });
  checkSeed('scatterVegetation', seed);
  const random = createRandom(seed);
  const speciesNames = Object.keys(mix).filter(name => mix[name] > 0);
  const accept = ([x, z]) => slopeDegrees(terrainHeight, x, z) <= slopeLimit && !exclusion(x, z);
  const points = poissonDiskPoints(area, spacing ?? Math.sqrt(0.6 / density), random, accept);
  const variantsBySpecies = {};
  const counts = {};
  const instances = points.map(([x, z], index) => {
    const species = chooseSpecies(speciesNames, mix, x, z, seed, random);
    if (!variantsBySpecies[species]) {
      variantsBySpecies[species] = Array.from({ length: variants }, (_, variantIndex) => createVariant(species, seed * 131 + variantIndex * 977 + species.length, variantIndex, leaves, barkTextures, leafTextures, growth));
    }
    const variant = variantsBySpecies[species][Math.floor(random() * variants)];
    const size = randomInRange(random, scale);
    const yaw = random() * FULL_TURN;
    const position = [x, terrainHeight(x, z) - 0.04, z];
    counts[species] = (counts[species] ?? 0) + 1;
    const tint = [0.88 + random() * 0.24, 0.9 + random() * 0.2, 0.85 + random() * 0.25];
    return { index, species, variant, position, yaw, scale: size, tint, matrix: instanceMatrix(position, yaw, size), level: 0, partsByLevel: [] };
  });
  const parts = instances.flatMap(instance => instanceParts(instance, 0, `${instance.species} ${instance.index}`));
  return { instances, parts, variants: variantsBySpecies, counts };
}

/** Dense meadow: grass clumps with a few flowers, scattered with the same rules as `scatterVegetation`. */
export function createGrassField(options = {}) {
  return scatterVegetation({ density: 2.5, mix: { grass: 1, flowers: 0.06 }, variants: 4, slopeLimit: 40, scale: [0.8, 1.4], ...options });
}

function nextLevel(currentLevel, distance, thresholds, hysteresis, cullDistance) {
  const lastLevel = thresholds.length;
  let level = currentLevel < 0 ? lastLevel : currentLevel;
  while (level < lastLevel && distance > thresholds[level] * (1 + hysteresis)) level++;
  while (level > 0 && distance < thresholds[level - 1] * (1 - hysteresis)) level--;
  const cullFactor = currentLevel < 0 ? 1 - hysteresis : 1 + hysteresis;
  return distance > cullDistance * cullFactor ? -1 : level;
}

/**
 * Picks a level of detail per instance from its distance to `eye`. A level changes only after the
 * distance passes its threshold by `hysteresis` (a fraction), so instances at a boundary do not flicker.
 * `fade` (a fraction, such as 0.06) cross-fades neighbouring levels with a dither; `impostors` (`true` or `{ from }`) draws the baked card from level `from` (default 3) on. Either one picks the level from the distance alone, with no hysteresis.
 * Returns `{ parts, changed, levelCounts, culled, triangles }` (`culled` counts instances past `cullDistance`); rebuild or update the renderer when `changed` is true.
 */
export function selectLevels(instances, eye, { distanceScale = 1, hysteresis = 0.12, cullDistance = Infinity, fade = 0, impostors = false, pixelError = null } = {}) {
  if (!eye || eye.length < 3 || !Number.isFinite(eye[0]) || !Number.isFinite(eye[1]) || !Number.isFinite(eye[2])) {
    throw new TypeError('selectLevels eye must be [x, y, z].');
  }
  if (typeof distanceScale !== 'number' || !Number.isFinite(distanceScale) || distanceScale <= 0) {
    throw new RangeError('selectLevels distanceScale must be > 0.');
  }
  if (typeof cullDistance !== 'number' || Number.isNaN(cullDistance) || cullDistance <= 0) {
    throw new RangeError('selectLevels cullDistance must be > 0.');
  }
  if (typeof hysteresis !== 'number' || !Number.isFinite(hysteresis) || hysteresis < 0 || hysteresis >= 1) {
    throw new RangeError('selectLevels hysteresis must be in [0, 1).');
  }
  if (fade > 0 || impostors) return selectBlendedLevels(instances, eye, { distanceScale, fade: fade || DEFAULT_FADE_BAND, cullDistance, impostors, pixelError });
  const parts = [];
  const levelCounts = [];
  let changed = false;
  let culled = 0;
  let triangles = 0;
  const pixelScale = pixelError ? pixelErrorScale(pixelError) : 1;
  for (const instance of instances) {
    const distance = Math.hypot(eye[0] - instance.position[0], eye[1] - instance.position[1], eye[2] - instance.position[2]);
    const thresholds = instance.variant.distances.map(threshold => threshold * distanceScale * pixelScale * (pixelError ? instance.scale : 1));
    const level = nextLevel(instance.level, distance, thresholds, hysteresis, cullDistance);
    if (level !== instance.level) changed = true;
    instance.level = level;
    if (level < 0) {
      culled++;
      continue;
    }
    levelCounts[level] = (levelCounts[level] ?? 0) + 1;
    parts.push(...instanceParts(instance, level, `${instance.species} ${instance.index}`));
    triangles += instance.variant.levels[level].triangles;
  }
  return { parts, changed, levelCounts: Array.from(levelCounts, count => count ?? 0), culled, triangles };
}

/** The level of detail for one distance, without hysteresis: a pure function of the distance, or -1 past cullDistance. */
export function levelForDistance(distance, variant, { distanceScale = 1, cullDistance = Infinity } = {}) {
  return nextLevel(-1, distance, variant.distances.map(threshold => threshold * distanceScale), 0, cullDistance);
}

/** Renderer parts for one tree (or clump) placed by `matrix`, at a level of detail. */
export function vegetationParts(variant, matrix, levelIndex = 0, name = variant.species) {
  return variant.levels[levelIndex].parts.map(part => ({ name: `${name} ${part.role}`, geometry: part.geometry, shadowLods: part.shadowLods, matrix, material: part.material }));
}
