// Three-photo camera solve from matched features, up to the poses (Hartley and Zisserman, Multiple View Geometry, 2nd
// ed., for the geometry; the cited papers are named in the files this one calls).
//   1. Matches of both ratio-test directions are kept as one list per pair; those found in both directions (mutual)
//      rank first for PROSAC, together with matches on the object mask and with a good ratio (matchScores).
//   2. Only the two strongest pairs get a pose RANSAC, they share the root photo; the third pair is counted against
//      the poses composed from the other two.
//   3. The top hypotheses of the root pair each place the third photo (PnP on points triangulated from that pair and
//      matched in the third photo through either of the other pairs); the hypothesis the three photos agree with most
//      is kept, which is what separates two root-pair models with near-equal two-view support.
//   4. Tracks, n-view triangulation and a bundle adjustment (8 px then 3 px prefilter).
//   5. When a step throws, the next fallback runs (see solveCameras): the result says which one fired and whether it
//      should be trusted.
import { bundleAdjust } from "./bundle-adjust.mjs";
import { apply3, multiply3, nearestRotation, seededRandom, solveLinear, transpose3 } from "./linalg.mjs";
import { essentialFromPose, estimatePose, sampsonDistances } from "./pose-ransac.mjs";
import { pnpRansac } from "./pnp.mjs";
import { midpointTriangulate, triangulateNView } from "./triangulate.mjs";

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function normalize(intrinsics, [x, y]) {
  const normalizedY = (y - intrinsics[5]) / intrinsics[4];
  return [(x - intrinsics[2] - intrinsics[1] * normalizedY) / intrinsics[0], normalizedY];
}

function median(values) {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function pixelReprojection(intrinsics, rotation, translation, point, pixel) {
  const camera = apply3(rotation, point).map((value, axis) => value + translation[axis]);
  const x = (intrinsics[0] * camera[0] + intrinsics[1] * camera[1]) / camera[2] + intrinsics[2];
  const y = (intrinsics[4] * camera[1]) / camera[2] + intrinsics[5];
  return Math.hypot(x - pixel[0], y - pixel[1]);
}

// One pair of views (in solve order): the putative matches of both directions as normalised correspondences, those
// found in both directions ranked first.
function preparePair(input, views, scoreWeights) {
  const [first, second] = views;
  const forward = input.matches[`${first}-${second}`] ?? [];
  const backward = input.matches[`${second}-${first}`] ?? [];
  const forwardScores = input.matchScores?.[`${first}-${second}`];
  const backwardScores = input.matchScores?.[`${second}-${first}`];
  const key = (a, b) => a * 1e5 + b;
  const backwardSet = new Map(backward.map(([b, a], index) => [key(a, b), index]));
  const entries = [];
  const seen = new Set();
  forward.forEach(([a, b], index) => {
    const reverse = backwardSet.get(key(a, b));
    const mutual = reverse !== undefined;
    seen.add(key(a, b));
    entries.push({ a, b, mutual, quality: Math.max(forwardScores?.[index] ?? 0, mutual ? (backwardScores?.[reverse] ?? 0) : 0) });
  });
  backward.forEach(([b, a], index) => {
    if (!seen.has(key(a, b))) {
      entries.push({ a, b, mutual: false, quality: backwardScores?.[index] ?? 0 });
    }
  });
  const count = entries.length;
  const corr = new Float64Array(count * 4);
  const scores = new Float64Array(count);
  entries.forEach(({ a, b, mutual, quality }, row) => {
    corr.set([...normalize(input.intrinsics[first], input.keypoints[first][a]), ...normalize(input.intrinsics[second], input.keypoints[second][b])], row * 4);
    const onObject = input.onMask ? input.onMask[first][a] && input.onMask[second][b] : false;
    scores[row] = scoreWeights.ratio * quality + (onObject ? scoreWeights.mask : 0) + (mutual ? scoreWeights.mutual : 0);
  });
  return { views, entries, corr, scores, count };
}

function composedRelative(rotation1, translation1, rotation2, translation2) {
  const rotation = multiply3(rotation2, transpose3(rotation1));
  const turned = apply3(rotation, translation1);
  return { rotation, translation: translation2.map((value, axis) => value - turned[axis]) };
}

// Photo 3 for one hypothesis of the root pair: PnP on the pair's triangulated points seen again in photo 3.
function placeThird(pair01, hypothesis, third02, third12, intrinsicsThird, random, settings) {
  const triangulated = new Float64Array(6);
  const viaFirst = new Map(third02.entries.map(({ a, b }, row) => [a, row]));
  const viaSecond = new Map(third12.entries.map(({ a, b }, row) => [a, row]));
  const points = [];
  const observations = [];
  for (let row = 0; row < pair01.count; row++) {
    if (!hypothesis.inliers[row]) {
      continue;
    }
    const corr = pair01.corr;
    if (!midpointTriangulate(hypothesis.rotation, hypothesis.translation, corr[row * 4], corr[row * 4 + 1], corr[row * 4 + 2], corr[row * 4 + 3], triangulated) || triangulated[3] <= 0 || triangulated[4] <= 0) {
      continue;
    }
    const { a, b } = pair01.entries[row];
    const fromFirst = viaFirst.get(a);
    const fromSecond = viaSecond.get(b);
    let observation = null;
    if (fromFirst !== undefined && fromSecond !== undefined) {
      if (third02.entries[fromFirst].b !== third12.entries[fromSecond].b) {
        continue;
      }
      observation = [third02.corr[fromFirst * 4 + 2], third02.corr[fromFirst * 4 + 3]];
    } else if (fromFirst !== undefined) {
      observation = [third02.corr[fromFirst * 4 + 2], third02.corr[fromFirst * 4 + 3]];
    } else if (fromSecond !== undefined) {
      observation = [third12.corr[fromSecond * 4 + 2], third12.corr[fromSecond * 4 + 3]];
    }
    if (observation) {
      points.push(triangulated[0], triangulated[1], triangulated[2]);
      observations.push(observation[0], observation[1]);
    }
  }
  const count = points.length / 3;
  if (count < (settings.minimumCorrespondences ?? 8)) {
    return null;
  }
  const fit = pnpRansac(Float64Array.from(points), Float64Array.from(observations), count, settings.pnpPixels / intrinsicsThird[0], random);
  if (!fit) {
    return null;
  }
  const rotation = Array.from(fit.rotation);
  const translation = Array.from(fit.translation);
  // Agreement of all three pairs with the three cameras: matches within the threshold of the composed geometry.
  const threshold = (settings.pairPixels / intrinsicsThird[0]) ** 2;
  const distances = new Float64Array(Math.max(third02.count, third12.count));
  const count02 = countWithin(essentialFromPose(rotation, translation), third02, threshold, distances);
  const relative = composedRelative(hypothesis.rotation, hypothesis.translation, rotation, translation);
  const count12 = countWithin(essentialFromPose(relative.rotation, relative.translation), third12, threshold, distances);
  return { rotation, translation, pnpInliers: fit.inlierCount, pnpCorrespondences: count, count02, count12, agreement: hypothesis.inlierCount + count02 + count12 };
}

function countWithin(essential, pair, thresholdSquared, scratch) {
  sampsonDistances(essential, pair.corr, pair.count, scratch);
  let inside = 0;
  for (let row = 0; row < pair.count; row++) {
    if (scratch[row] < thresholdSquared) {
      inside++;
    }
  }
  return inside;
}

// Photo 3 from the pose of photo 3 against photo 1 and against photo 2 alone, with no point seen in all photos: the
// rotation is the chordal mean of the two pair rotations, the centre where the two baseline directions come closest.
function placeFromTwoPairs(poseFrom1, poseFrom2, rotation1, translation1) {
  const rotationViaFirst = poseFrom1.rotation;
  const rotationViaSecond = multiply3(poseFrom2.rotation, rotation1);
  const rotation = nearestRotation(Array.from(rotationViaFirst).map((value, index) => value + rotationViaSecond[index]));
  const back = transpose3(rotation);
  const firstDirection = apply3(back, poseFrom1.translation).map((value) => -value);
  const secondDirection = apply3(back, poseFrom2.translation).map((value) => -value);
  const secondCentre = apply3(transpose3(rotation1), translation1).map((value) => -value);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const negative = secondDirection.map((value) => -value);
  const gap = secondCentre;
  const lengths = solveLinear([dot(firstDirection, firstDirection), dot(firstDirection, negative), dot(firstDirection, negative), dot(negative, negative)], [dot(firstDirection, gap), dot(negative, gap)], 2);
  if (!lengths || lengths[0] <= 0 || lengths[1] <= 0) {
    return null;
  }
  const centre = [0, 1, 2].map((axis) => (lengths[0] * firstDirection[axis] + secondCentre[axis] + lengths[1] * secondDirection[axis]) / 2);
  return { rotation: Array.from(rotation), translation: apply3(rotation, centre).map((value) => -value) };
}

// Photo 3 from one pair alone. The pair's essential matrix gives the rotation and the direction of the baseline; the
// length comes from the points the pair shares with the root pair: each is triangulated in both frames, the ratio of
// its depth in the root pair's scale to its depth in the unit-baseline scale is the baseline length, and the median
// of the ratios resists the wrong matches. via "first" is the pair 0-2 (photo 3 against photo 1), via "second" the
// pair 1-2 (photo 3 against photo 2, composed with the root pair pose). Needs two shared points at least.
function placeAlongPair(via, pairRoot, hypothesis, pairThird, thirdFit, random) {
  const lookup = new Map(pairThird.entries.map(({ a }, row) => [a, row]));
  const rootPoint = new Float64Array(6);
  const thirdPoint = new Float64Array(6);
  const ratios = [];
  for (let row = 0; row < pairRoot.count; row++) {
    if (!hypothesis.inliers[row]) {
      continue;
    }
    const { a, b } = pairRoot.entries[row];
    const thirdRow = lookup.get(via === "first" ? a : b);
    if (thirdRow === undefined || !thirdFit.inliers[thirdRow]) {
      continue;
    }
    const rootCorr = pairRoot.corr.subarray(row * 4, row * 4 + 4);
    const thirdCorr = pairThird.corr.subarray(thirdRow * 4, thirdRow * 4 + 4);
    if (!midpointTriangulate(hypothesis.rotation, hypothesis.translation, rootCorr[0], rootCorr[1], rootCorr[2], rootCorr[3], rootPoint) || !midpointTriangulate(thirdFit.rotation, thirdFit.translation, thirdCorr[0], thirdCorr[1], thirdCorr[2], thirdCorr[3], thirdPoint)) {
      continue;
    }
    // Depth along the ray of the photo both pairs share: photo 1 for the pair 0-2, photo 2 for the pair 1-2.
    const depthRoot = via === "first" ? rootPoint[3] : rootPoint[4];
    const depthThird = thirdPoint[3];
    if (depthRoot > 0 && depthThird > 0) {
      ratios.push(depthRoot / depthThird);
    }
  }
  if (ratios.length < 2) {
    return null;
  }
  const length = median(ratios);
  if (via === "first") {
    return { rotation: Array.from(thirdFit.rotation), translation: Array.from(thirdFit.translation).map((value) => value * length), shared: ratios.length };
  }
  const rotation = multiply3(thirdFit.rotation, hypothesis.rotation);
  const turned = apply3(thirdFit.rotation, hypothesis.translation);
  return { rotation: Array.from(rotation), translation: turned.map((value, axis) => value + length * thirdFit.translation[axis]), shared: ratios.length };
}

// Last resort: photo 3 is not constrained by any match, so it is only a guess. Its rotation is the one a pair gives (or
// the rotation of photo 2) and its centre one baseline from photo 2 along the pair direction (or beyond photo 2 on the
// line through the first two); with a mask centre, it is turned about the optical centre so the middle of the points
// seen by the root pair lands on the mask centre of photo 3.
function placeRough(context, hypothesis, fit02, fit12, maskCentre) {
  const { intrinsics, pair01 } = context;
  const rotation1 = Array.from(hypothesis.rotation);
  const centre1 = apply3(transpose3(rotation1), hypothesis.translation).map((value) => -value);
  let rotation = rotation1;
  let centre = centre1.map((value) => 2 * value);
  if (fit02) {
    rotation = Array.from(fit02.rotation);
    centre = apply3(transpose3(rotation), fit02.translation).map((value) => -value);
  } else if (fit12) {
    rotation = multiply3(fit12.rotation, rotation1);
    centre = apply3(transpose3(rotation), apply3(fit12.rotation, hypothesis.translation).map((value, axis) => value + fit12.translation[axis])).map((value) => -value);
  }
  const point = new Float64Array(6);
  const middle = [0, 0, 0];
  const depths = [];
  for (let row = 0; row < pair01.count; row++) {
    if (hypothesis.inliers[row] && midpointTriangulate(hypothesis.rotation, hypothesis.translation, pair01.corr[row * 4], pair01.corr[row * 4 + 1], pair01.corr[row * 4 + 2], pair01.corr[row * 4 + 3], point) && point[3] > 0 && point[4] > 0) {
      depths.push(point.slice(0, 3));
    }
  }
  for (const axis of [0, 1, 2]) {
    middle[axis] = depths.length ? median(depths.map((entry) => entry[axis])) : 0;
  }
  if (maskCentre && depths.length) {
    const wanted = normalize(intrinsics[2], maskCentre);
    const direction = [wanted[0], wanted[1], 1];
    const seen = apply3(rotation, middle.map((value, axis) => value - centre[axis]));
    const alignment = rotationBetween(seen, direction);
    rotation = Array.from(multiply3(alignment, rotation));
  }
  return { rotation, translation: apply3(rotation, centre).map((value) => -value) };
}

// The smallest rotation taking direction `from` onto direction `to` (Rodrigues about their cross product).
function rotationBetween(from, to) {
  const lengthFrom = Math.hypot(...from);
  const lengthTo = Math.hypot(...to);
  const a = from.map((value) => value / lengthFrom);
  const b = to.map((value) => value / lengthTo);
  const axis = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const sine = Math.hypot(...axis);
  const cosine = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (sine < 1e-9) {
    return IDENTITY;
  }
  const unit = axis.map((value) => value / sine);
  const angle = Math.atan2(sine, cosine);
  const skew = [0, -unit[2], unit[1], unit[2], 0, -unit[0], -unit[1], unit[0], 0];
  const square = multiply3(skew, skew);
  return IDENTITY.map((value, index) => value + Math.sin(angle) * skew[index] + (1 - Math.cos(angle)) * square[index]);
}

function buildTracks(edges) {
  const parent = new Map();
  const find = (node) => {
    if (!parent.has(node)) {
      parent.set(node, node);
    }
    while (parent.get(node) !== node) {
      parent.set(node, parent.get(parent.get(node)));
      node = parent.get(node);
    }
    return node;
  };
  const key = (view, keypoint) => view * 1e7 + keypoint;
  for (const [firstView, firstKeypoint, secondView, secondKeypoint] of edges) {
    parent.set(find(key(firstView, firstKeypoint)), find(key(secondView, secondKeypoint)));
  }
  const groups = new Map();
  for (const node of [...parent.keys()]) {
    const root = find(node);
    if (!groups.has(root)) {
      groups.set(root, []);
    }
    groups.get(root).push(node);
  }
  const tracks = [];
  for (const nodes of groups.values()) {
    const views = nodes.map((node) => Math.floor(node / 1e7));
    if (nodes.length >= 2 && new Set(views).size === views.length) {
      tracks.push(new Map(nodes.map((node) => [Math.floor(node / 1e7), node % 1e7])));
    }
  }
  return tracks;
}

// Bundle adjustment from given poses on tracks the poses fit within firstInliers then refineInliers pixels in every
// photo, then the figures consensusPose reads (same definitions as solve-cameras.mjs).
function refineCameras(intrinsics, keypoints, startRotations, startTranslations, tracks, { firstInliers, refineInliers, adjust, log }) {
  const rotations = startRotations.map((rotation) => Array.from(rotation));
  const translations = startTranslations.map((translation) => Array.from(translation));
  const triangulate = (track) => {
    const views = [...track.keys()].map((view) => {
      const [x, y] = normalize(intrinsics[view], keypoints[view][track.get(view)]);
      return { rotation: rotations[view], translation: translations[view], x, y };
    });
    return triangulateNView(views) ?? [0, 0, 1];
  };
  let points = tracks.map(triangulate);
  const adjustWithin = (limit, label) => {
    const kept = tracks.map((track, index) => [...track].every(([view, keypoint]) => pixelReprojection(intrinsics[view], rotations[view], translations[view], points[index], keypoints[view][keypoint]) < limit));
    const keptTracks = tracks.filter((_, index) => kept[index]);
    const adjusted = bundleAdjust({ intrinsics, keypoints, tracks: keptTracks, rotations, translations, points: points.filter((_, index) => kept[index]) });
    rotations.splice(0, 3, ...adjusted.rotations);
    translations.splice(0, 3, ...adjusted.translations);
    points = tracks.map(triangulate);
    log.push(`${label} adjustment on ${keptTracks.length} of ${tracks.length} tracks within ${limit} px, cost ${adjusted.startCost.toFixed(0)} -> ${adjusted.cost.toFixed(0)} in ${adjusted.iterations} steps`);
  };
  if (adjust && tracks.length) {
    adjustWithin(firstInliers, "first");
    if (refineInliers > 0) {
      adjustWithin(refineInliers, "second");
    }
  }
  const threeViewErrors = [];
  const errors = tracks.map((track, index) => {
    const perView = [...track].map(([view, keypoint]) => pixelReprojection(intrinsics[view], rotations[view], translations[view], points[index], keypoints[view][keypoint]));
    if (track.size === 3) {
      threeViewErrors.push(...perView);
    }
    return Math.max(...perView);
  });
  const threeViewMedian = threeViewErrors.length ? median(threeViewErrors) : Infinity;
  const inFront = points.filter((point, index) => [...tracks[index].keys()].every((view) => apply3(rotations[view], point)[2] + translations[view][2] > 0)).length;
  const inFrontShare = tracks.length ? inFront / tracks.length : 0;
  log.push(`tracks ${tracks.length}, seen in 3 views ${tracks.filter((track) => track.size === 3).length}, three-view median ${threeViewMedian.toFixed(2)} px, in front of every camera ${(inFrontShare * 100).toFixed(1)}%`);
  return { inFrontShare, rotations: rotations.map((rotation) => Array.from(rotation)), translations: translations.map((translation) => Array.from(translation)), tracks, points, trackErrors: errors, threeViewMedian };
}

function orderContext(input, order, scoreWeights) {
  const intrinsics = order.map((view) => input.intrinsics[view]);
  const keypoints = order.map((view) => input.keypoints[view]);
  const inSolveOrder = { ...input, intrinsics, keypoints, onMask: input.onMask ? order.map((view) => input.onMask[view]) : null, matches: {}, matchScores: input.matchScores ? {} : undefined };
  for (const [first, second] of [[0, 1], [0, 2], [1, 2], [1, 0], [2, 0], [2, 1]]) {
    inSolveOrder.matches[`${first}-${second}`] = input.matches[`${order[first]}-${order[second]}`] ?? [];
    if (input.matchScores) {
      inSolveOrder.matchScores[`${first}-${second}`] = input.matchScores[`${order[first]}-${order[second]}`];
    }
  }
  return { order, intrinsics, keypoints, maskCentre: input.maskCentres ? input.maskCentres[order[2]] : null, pair01: preparePair(inSolveOrder, [0, 1], scoreWeights), pair02: preparePair(inSolveOrder, [0, 2], scoreWeights), pair12: preparePair(inSolveOrder, [1, 2], scoreWeights) };
}

// Root pair fit, top hypotheses carried through placement of the third photo, the best by three-pair agreement.
function placeOrder(context, random, { pairPixels, hypothesisCount, maxIterations, settings }) {
  const { order, intrinsics, pair01, pair02, pair12 } = context;
  const timing = {};
  const log = [];
  let started = performance.now();
  const fit01 = estimatePose(pair01.corr, pair01.count, pair01.scores, pairPixels / intrinsics[0][0], random, { hypothesisCount, maxIterations });
  timing.ransac01 = performance.now() - started;
  if (!fit01) {
    throw new Error(`photos ${order[0] + 1} and ${order[1] + 1}: no essential matrix from ${pair01.count} matches`);
  }
  started = performance.now();
  const fit02 = estimatePose(pair02.corr, pair02.count, pair02.scores, pairPixels / intrinsics[0][0], random, { hypothesisCount: 1, maxIterations });
  timing.ransac02 = performance.now() - started;
  log.push(`pairs 0-1 ${pair01.count}/${fit01.hypotheses[0].inlierCount}, 0-2 ${pair02.count}/${fit02 ? fit02.hypotheses[0].inlierCount : 0}, 1-2 ${pair12.count}/(composed); order ${order.join(",")}; hypotheses ${fit01.hypotheses.map((h) => `${h.inlierCount}@${h.parallaxDegrees.toFixed(1)}deg`).join(" ")}`);
  started = performance.now();
  let chosen = null;
  const placements = [];
  for (const hypothesis of fit01.hypotheses) {
    const placement = placeThird(pair01, hypothesis, pair02, pair12, intrinsics[2], random, settings);
    placements.push(placement);
    if (!placement) {
      continue;
    }
    if (!chosen || placement.agreement > chosen.key) {
      chosen = { hypothesis, placement, key: placement.agreement };
    }
  }
  log.push(`photo 3 candidates: ${placements.map((placement, index) => (placement ? `h${index} pnp ${placement.pnpInliers}/${placement.pnpCorrespondences} agree ${placement.agreement}` : `h${index} none`)).join(", ")}`);
  let rotation1;
  let translation1;
  let rotation2;
  let translation2;
  let fallbackUsed = null;
  if (chosen && chosen.placement.pnpInliers >= settings.minimumInliers) {
    rotation1 = Array.from(chosen.hypothesis.rotation);
    translation1 = chosen.hypothesis.translation;
    rotation2 = chosen.placement.rotation;
    translation2 = chosen.placement.translation;
  } else {
    const top = fit01.hypotheses[0];
    rotation1 = Array.from(top.rotation);
    translation1 = top.translation;
    chosen = { hypothesis: top, placement: null, key: -1 };
    const fit12 = estimatePose(pair12.corr, pair12.count, pair12.scores, pairPixels / intrinsics[1][0], random, { hypothesisCount: 1, maxIterations });
    let placed = fit02 && fit12 ? placeFromTwoPairs(fit02.hypotheses[0], fit12.hypotheses[0], rotation1, translation1) : null;
    if (settings.alongPair) {
      // Candidates: the two pairs met, and photo 3 along each pair alone with its length from the shared points. The
      // one most matches of the other two pairs agree with is kept.
      const candidates = [placed && { ...placed, how: "two pairs" }];
      if (fit02) {
        candidates.push(placeAlongPair("first", pair01, top, pair02, fit02.hypotheses[0], random));
        candidates[candidates.length - 1] &&= { ...candidates[candidates.length - 1], how: "along pair 0-2" };
      }
      if (fit12) {
        candidates.push(placeAlongPair("second", pair01, top, pair12, fit12.hypotheses[0], random));
        candidates[candidates.length - 1] &&= { ...candidates[candidates.length - 1], how: "along pair 1-2" };
      }
      const threshold = (settings.pairPixels / intrinsics[2][0]) ** 2;
      const scratch = new Float64Array(Math.max(pair02.count, pair12.count));
      let bestScore = -1;
      placed = null;
      for (const candidate of candidates) {
        if (!candidate) {
          continue;
        }
        const relative = composedRelative(rotation1, translation1, candidate.rotation, candidate.translation);
        const score = countWithin(essentialFromPose(candidate.rotation, candidate.translation), pair02, threshold, scratch) + countWithin(essentialFromPose(relative.rotation, relative.translation), pair12, threshold, scratch);
        log.push(`fallback candidate ${candidate.how}: agreement ${score}${candidate.shared ? `, ${candidate.shared} shared points` : ""}`);
        if (score > bestScore) {
          bestScore = score;
          placed = candidate;
        }
      }
      fallbackUsed = placed ? placed.how : null;
    } else if (placed) {
      fallbackUsed = "two pairs";
    }
    if (!placed && settings.rough) {
      placed = placeRough(context, top, fit02 && fit02.hypotheses[0], fit12 && fit12.hypotheses[0], context.maskCentre);
      fallbackUsed = "rough";
    }
    if (!placed) {
      throw new Error("photo 3 could not be placed: too few points seen in all photos and its pairs do not meet");
    }
    rotation2 = placed.rotation;
    translation2 = placed.translation;
    log.push(`photo 3 placed: ${fallbackUsed}`);
  }
  timing.third = performance.now() - started;
  return { context, chosen, rotation1, translation1, rotation2, translation2, agreement: chosen.key, log, timing, fallbackUsed };
}

// Tracks from the chosen poses, then the bundle adjustment.
function finishOrder(placed, { pairPixels, firstInliers, refineInliers, adjust }) {
  const { context, chosen, rotation1, translation1, rotation2, translation2 } = placed;
  const { order, intrinsics, keypoints, pair01, pair02, pair12 } = context;
  const log = [...placed.log];
  const timing = {};
  let started = performance.now();
  const relative = composedRelative(rotation1, translation1, rotation2, translation2);
  const thresholdSquared = (pairPixels / intrinsics[0][0]) ** 2;
  const distances = new Float64Array(Math.max(pair01.count, pair02.count, pair12.count));
  const edges = [];
  pair01.entries.forEach(({ a, b }, row) => {
    if (chosen.hypothesis.inliers[row]) {
      edges.push([0, a, 1, b]);
    }
  });
  let inside02 = 0;
  let inside12 = 0;
  sampsonDistances(essentialFromPose(rotation2, translation2), pair02.corr, pair02.count, distances);
  pair02.entries.forEach(({ a, b }, row) => {
    if (distances[row] < thresholdSquared) {
      edges.push([0, a, 2, b]);
      inside02++;
    }
  });
  sampsonDistances(essentialFromPose(relative.rotation, relative.translation), pair12.corr, pair12.count, distances);
  pair12.entries.forEach(({ a, b }, row) => {
    if (distances[row] < thresholdSquared) {
      edges.push([1, a, 2, b]);
      inside12++;
    }
  });
  log.push(`pairs 0-2 ${pair02.count}/${inside02}, 1-2 ${pair12.count}/${inside12} against the composed poses`);
  const tracks = buildTracks(edges);
  timing.tracks = performance.now() - started;

  started = performance.now();
  const refined = refineCameras(intrinsics, keypoints, [IDENTITY, rotation1, rotation2], [[0, 0, 0], translation1, translation2], tracks, { firstInliers, refineInliers, adjust, log });
  timing.adjust = performance.now() - started;
  return { order, ...refined, log, timing, fallbackUsed: placed.fallbackUsed };
}

function sumTimings(parts) {
  const total = {};
  for (const part of parts) {
    for (const [stage, value] of Object.entries(part)) {
      total[stage] = (total[stage] ?? 0) + value;
    }
  }
  return total;
}

// input: { intrinsics: [3][9], keypoints: [3][[x, y]], matches: { "0-1": [[i, j]], "1-0", ... }, onMask?, maskCentres?,
//          matchScores?: { "0-1": [quality per match, higher is better] } }.
// The root photo is the one both strongest pairs share; the strongest of those pairs is the root pair.
function solveOnce(input, options = {}) {
  const { alongPair = false, rough = false, minimumInliers = 8, minimumCorrespondences = 8, seed = 0, adjust = true, firstInliers = 8, refineInliers = 3, pairPixels = 1.5, pnpPixels = 2, hypotheses = 3, maxIterations = 1000, scoreWeights = { ratio: 1, mask: 1, mutual: 1 } } = options;
  const random = seededRandom(seed);
  let started = performance.now();
  const all = new Map();
  for (const [first, second] of [[0, 1], [0, 2], [1, 2]]) {
    all.set(`${first}-${second}`, preparePair(input, [first, second], scoreWeights));
  }
  const weakest = [...all.entries()].reduce((best, entry) => (entry[1].count < best[1].count ? entry : best))[0];
  const root = [0, 1, 2].find((view) => !weakest.split("-").map(Number).includes(view));
  const others = [0, 1, 2].filter((view) => view !== root).sort((first, second) => all.get([Math.min(root, second), Math.max(root, second)].join("-")).count - all.get([Math.min(root, first), Math.max(root, first)].join("-")).count);
  const placeSettings = { pairPixels, hypothesisCount: hypotheses, maxIterations, settings: { pairPixels, pnpPixels, alongPair, rough, minimumInliers, minimumCorrespondences } };
  const context = orderContext(input, [root, ...others], scoreWeights);
  const prepareMs = performance.now() - started;
  const placed = placeOrder(context, random, placeSettings);
  const finished = finishOrder(placed, { pairPixels, firstInliers, refineInliers, adjust });
  return { ...finished, timing: { prepare: prepareMs, ...sumTimings([placed.timing, finished.timing]) } };
}

const RELAXED = { alongPair: true, minimumInliers: 5, minimumCorrespondences: 4, pnpPixels: 3, pairPixels: 2.5, hypotheses: 5 };

// Fallback chain (options.fallbacks), each step only when the one before threw:
//   seed+1..4   the same solve with the next four seeds
//   along-pair  photo 3 from one pair's essential matrix, its baseline length from the points shared with the root pair
//   relaxed     along-pair with fewer minimum correspondences and inliers and wider thresholds
//   rough       the two solved cameras and a guessed third (result.rough is true)
// result.fallback names the step that produced the result ("none" when the first attempt did).
export function solveCameras(input, options = {}) {
  const { fallbacks = true, ...solveOptions } = options;
  if (!fallbacks) {
    return { ...solveOnce(input, solveOptions), fallback: "none" };
  }
  const seed = solveOptions.seed ?? 0;
  const failures = [];
  const attempt = (label, overrides) => {
    try {
      return { ...solveOnce(input, { ...solveOptions, ...overrides }), fallback: label };
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      return null;
    }
  };
  // A solve with no point tracked in all three photos does not fix the scale of photo 3: it counts as a miss, but is
  // kept as the answer when no later step does better.
  const weak = [];
  const accepted = (candidate) => {
    if (candidate && !Number.isFinite(candidate.threeViewMedian)) {
      weak.push(candidate);
      return null;
    }
    return candidate;
  };
  let result = accepted(attempt("none", {}));
  for (let retry = 1; !result && retry <= 4; retry++) {
    result = accepted(attempt(`seed+${retry}`, { seed: seed + retry }));
  }
  result ??= accepted(attempt("along-pair", { alongPair: true }));
  result ??= accepted(attempt("relaxed", RELAXED));
  result ??= weak[0] ?? attempt("rough", { ...RELAXED, rough: true });
  if (!result) {
    throw new Error(`no camera solve: ${failures.join("; ")}`);
  }
  // flagged: the caller should not trust photo 3 (a guess, or a fallback result the three photos disagree with).
  const flagged = result.fallbackUsed === "rough" || (result.fallback !== "none" && (!(result.threeViewMedian < 2) || result.inFrontShare < 0.95));
  return { ...result, rough: result.fallbackUsed === "rough", flagged, failures };
}
