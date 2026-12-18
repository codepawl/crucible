// Three-photo camera solve from matched features, up to the poses:
// essential matrix per pair, the strongest pair first, PnP for the third photo, tracks and their reprojection.
import { bundleAdjust } from "./bundle-adjust.mjs";
import { placeAlongPair, placeFromTwoPairs } from "./third-camera.mjs";
import { apply3, seededRandom } from "./linalg.mjs";
import { essentialRansac, pnpRansac, projectionMatrix, recoverPose, triangulateHomogeneous } from "./two-view.mjs";

const PAIRS = [[0, 1], [0, 2], [1, 2]];

function normalize(intrinsics, [x, y]) {
  const normalizedY = (y - intrinsics[5]) / intrinsics[4];
  return [(x - intrinsics[2] - intrinsics[1] * normalizedY) / intrinsics[0], normalizedY];
}

function verifyPair(input, first, second, matches, random) {
  const correspondences = new Float64Array(matches.length * 4);
  matches.forEach(([firstIndex, secondIndex], row) => {
    correspondences.set([...normalize(input.intrinsics[first], input.keypoints[first][firstIndex]), ...normalize(input.intrinsics[second], input.keypoints[second][secondIndex])], row * 4);
  });
  const fit = essentialRansac(correspondences, 1.5 / input.intrinsics[first][0], random);
  if (!fit) {
    throw new Error(`photos ${first + 1} and ${second + 1}: no essential matrix from ${matches.length} matches`);
  }
  const kept = matches.filter((_, index) => fit.inliers[index]);
  const keptCorrespondences = correspondences.filter((_, index) => fit.inliers[Math.floor(index / 4)]);
  return { matches: kept, essential: fit.essential, correspondences: keptCorrespondences, ratioCount: matches.length };
}

function buildTracks(pairMatches) {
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
  for (const [[first, second], verified] of pairMatches) {
    for (const [firstIndex, secondIndex] of verified.matches) {
      parent.set(find(key(first, firstIndex)), find(key(second, secondIndex)));
    }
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

// Photo 3 from its pair with photo 1 and the object centre, when too few points are seen in all three photos.
function placeFromPair(view, startPoints, onObject, pair, intrinsics, maskCentre) {
  const pose = recoverPose(pair.essential, pair.correspondences);
  const inside = startPoints.filter((_, index) => onObject[index]);
  const cloud = inside.length >= 5 ? inside : startPoints;
  const centre = [0, 1, 2].map((axis) => median(cloud.map((point) => point[axis])));
  const rotated = apply3(pose.rotation, centre);
  const centreMiss = (length) => {
    const camera = rotated.map((value, axis) => value + length * pose.translation[axis]);
    if (camera[2] <= 0) {
      return Infinity;
    }
    return Math.hypot((intrinsics[0] * camera[0] + intrinsics[1] * camera[1]) / camera[2] + intrinsics[2] - maskCentre[0], (intrinsics[4] * camera[1]) / camera[2] + intrinsics[5] - maskCentre[1]);
  };
  let bestLength = 0.01;
  for (let step = 0; step < 2000; step++) {
    const length = 0.01 * 10000 ** (step / 1999);
    if (centreMiss(length) < centreMiss(bestLength)) {
      bestLength = length;
    }
  }
  return { rotation: pose.rotation, translation: pose.translation.map((value) => value * bestLength), centreMiss: centreMiss(bestLength) };
}

// input: { intrinsics: [3][9], keypoints: [3][[x, y]], matches: { "0-1": [[i, j]], "0-2", "1-2" },
//          onMask?: [3][bool per keypoint], maskCentres?: [3][2] }.
export function solveCameras(input, { seed = 0, adjust = true, firstInliers = 8, refineInliers = 3, thirdFromPairs = true } = {}) {
  const random = seededRandom(seed);
  const log = [];
  const verifiedByPair = new Map();
  for (const [first, second] of PAIRS) {
    verifiedByPair.set(`${first}-${second}`, verifyPair(input, first, second, input.matches[`${first}-${second}`], random));
  }
  const inlierCount = (first, second) => verifiedByPair.get(`${Math.min(first, second)}-${Math.max(first, second)}`).matches.length;
  const weakest = PAIRS.reduce((best, pair) => (inlierCount(...pair) < inlierCount(...best) ? pair : best));
  const root = [0, 1, 2].find((view) => !weakest.includes(view));
  const others = [...weakest].sort((first, second) => inlierCount(root, second) - inlierCount(root, first));
  const order = [root, ...others];
  log.push(`pairs ${PAIRS.map((pair) => `${pair.join("-")} ${verifiedByPair.get(pair.join("-")).ratioCount}/${inlierCount(...pair)}`).join(", ")}; order ${order.join(",")}`);

  // Everything below works in solve order: view v here is photo order[v].
  const intrinsics = order.map((view) => input.intrinsics[view]);
  const keypoints = order.map((view) => input.keypoints[view]);
  const onMask = input.onMask ? order.map((view) => input.onMask[view]) : null;
  // As the Python solve: when the order changed, match and verify again in the new direction, because the ratio
  // test is not symmetric. A dump with only one direction per pair falls back to flipping the first verification.
  const pairMatches = new Map();
  const reordered = order.some((view, index) => view !== index);
  for (const [first, second] of PAIRS) {
    const originalFirst = order[first];
    const originalSecond = order[second];
    const directed = input.matches[`${originalFirst}-${originalSecond}`];
    if (reordered && directed) {
      const solveInput = { intrinsics, keypoints };
      pairMatches.set([first, second], verifyPair(solveInput, first, second, directed, random));
      continue;
    }
    const verified = verifiedByPair.get(`${Math.min(originalFirst, originalSecond)}-${Math.max(originalFirst, originalSecond)}`);
    if (originalFirst < originalSecond) {
      pairMatches.set([first, second], verified);
      continue;
    }
    const essential = Float64Array.from([0, 3, 6, 1, 4, 7, 2, 5, 8].map((index) => verified.essential[index]));
    const correspondences = new Float64Array(verified.correspondences.length);
    for (let index = 0; index < correspondences.length; index += 4) {
      correspondences.set([verified.correspondences[index + 2], verified.correspondences[index + 3], verified.correspondences[index], verified.correspondences[index + 1]], index);
    }
    pairMatches.set([first, second], { ...verified, essential, correspondences, matches: verified.matches.map(([firstIndex, secondIndex]) => [secondIndex, firstIndex]) });
  }
  const pairAt = (first, second) => [...pairMatches].find(([pair]) => pair[0] === first && pair[1] === second)[1];
  if (reordered) {
    log.push(`re-verified ${PAIRS.map((pair) => `${pair.join("-")} ${pairAt(...pair).ratioCount}/${pairAt(...pair).matches.length}`).join(", ")}`);
  }
  let tracks = buildTracks(pairMatches);

  const start = recoverPose(pairAt(0, 1).essential, pairAt(0, 1).correspondences);
  const rotations = [Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), start.rotation, null];
  const translations = [[0, 0, 0], start.translation, null];
  const projections = () => rotations.map((rotation, view) => (rotation ? projectionMatrix(intrinsics[view], rotation, translations[view]) : null));
  const triangulate = (track, views) => {
    const matrices = projections();
    const point = triangulateHomogeneous(views.map((view) => matrices[view]), views.map((view) => keypoints[view][track.get(view)]));
    return [point[0] / point[3], point[1] / point[3], point[2] / point[3]];
  };
  const startTracks = tracks.filter((track) => track.has(0) && track.has(1));
  const startPoints = startTracks.map((track) => triangulate(track, [0, 1]));
  const withThird = startTracks.map((track, index) => [startPoints[index], track]).filter(([, track]) => track.has(2));
  let placed = null;
  if (withThird.length >= 12) {
    const fit = pnpRansac(intrinsics[2], withThird.map(([point]) => point), withThird.map(([, track]) => keypoints[2][track.get(2)]), random);
    const inliers = fit ? fit.inliers.filter(Boolean).length : 0;
    log.push(`PnP correspondences ${withThird.length} inliers ${inliers}`);
    if (inliers >= 10) {
      placed = fit;
    }
  }
  if (!placed) {
    const startOnObject = startTracks.map((track) => !onMask || [0, 1].every((view) => onMask[view][track.get(view)]));
    placed = placeFromPair(2, startPoints, startOnObject, pairAt(0, 2), intrinsics[2], input.maskCentres ? input.maskCentres[order[2]] : [intrinsics[2][2], intrinsics[2][5]]);
    log.push(`photo 3 placed from its pair with photo 1 and the object centre, centre miss ${placed.centreMiss.toFixed(1)} px`);
  }
  rotations[2] = placed.rotation;
  translations[2] = placed.translation;

  // Truth-free pick between placements of photo 3: the one more tracks agree with, within 2 px in every photo.
  const agreeingTracks = () => tracks.filter((track) => {
    const point = triangulate(track, [...track.keys()]);
    return [...track].every(([view, keypoint]) => pixelReprojection(intrinsics[view], rotations[view], translations[view], point, keypoints[view][keypoint]) < 2);
  }).length;
  if (thirdFromPairs) {
    const hypotheses = [["placed", placed], ["from pairs", placeFromTwoPairs(pairAt(0, 2), pairAt(1, 2), rotations[1], translations[1])]];
    if (withThird.length >= 3) {
      hypotheses.push(["along pair", placeAlongPair(pairAt(0, 2), withThird.map(([point]) => point), withThird.map(([, track]) => keypoints[2][track.get(2)]), intrinsics[2])]);
    }
    let best = null;
    const counts = [];
    for (const [name, pose] of hypotheses) {
      if (!pose) {
        continue;
      }
      rotations[2] = pose.rotation;
      translations[2] = pose.translation;
      const agreeing = agreeingTracks();
      counts.push(`${name} ${agreeing}`);
      if (!best || agreeing > best.agreeing) {
        best = { name, pose, agreeing };
      }
    }
    rotations[2] = best.pose.rotation;
    translations[2] = best.pose.translation;
    log.push(`photo 3 tracks agreeing: ${counts.join(", ")}; kept ${best.name}`);
  }

  const refined = refineCameras(input, { order, rotations, translations }, { tracks: adjust ? tracks : [], firstInliers, refineInliers, log });
  if (!adjust) {
    refined.tracks = tracks;
  }
  return { order, ...refined, log };
}

// Bundle adjustment from given poses (solve order), then the quality numbers of the result.
function refineCameras(input, pose, { tracks = [], firstInliers = 8, refineInliers = 3, log = [] } = {}) {
  const { order } = pose;
  const intrinsics = order.map((view) => input.intrinsics[view]);
  const keypoints = order.map((view) => input.keypoints[view]);
  const rotations = pose.rotations.map((rotation) => Array.from(rotation));
  const translations = pose.translations.map((translation) => Array.from(translation));
  const triangulate = (track) => {
    const views = [...track.keys()];
    const point = triangulateHomogeneous(views.map((view) => projectionMatrix(intrinsics[view], rotations[view], translations[view])), views.map((view) => keypoints[view][track.get(view)]));
    return [point[0] / point[3], point[1] / point[3], point[2] / point[3]];
  };
  let points = tracks.map(triangulate);
  // One adjustment on the tracks the current poses fit within limit px in every photo: gross mismatches are left out
  // instead of pulling a weakly held camera, which Huber weights alone do not stop.
  const adjustWithin = (limit, label) => {
    const kept = tracks.map((track, index) => [...track].every(([view, keypoint]) => pixelReprojection(intrinsics[view], rotations[view], translations[view], points[index], keypoints[view][keypoint]) < limit));
    const keptTracks = tracks.filter((_, index) => kept[index]);
    const adjusted = bundleAdjust({ intrinsics, keypoints, tracks: keptTracks, rotations, translations, points: points.filter((_, index) => kept[index]) });
    rotations.splice(0, 3, ...adjusted.rotations);
    translations.splice(0, 3, ...adjusted.translations);
    points = tracks.map(triangulate);
    log.push(`${label} adjustment on ${keptTracks.length} of ${tracks.length} tracks within ${limit} px, cost ${adjusted.startCost.toFixed(0)} -> ${adjusted.cost.toFixed(0)} in ${adjusted.iterations} steps`);
  };
  const adjustAll = () => {
    adjustWithin(firstInliers, "first");
    if (refineInliers > 0) {
      adjustWithin(refineInliers, "second");
    }
  };
  if (tracks.length) {
    adjustAll();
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
  // A start with the wrong one of the four essential-matrix poses leaves many points behind a camera, a failure no
  // reprojection error shows: consensusPose leaves such runs out.
  const inFront = points.filter((point, index) => [...tracks[index].keys()].every((view) => apply3(rotations[view], point)[2] + translations[view][2] > 0)).length;
  const inFrontShare = tracks.length ? inFront / tracks.length : 0;
  log.push(`tracks ${tracks.length}, seen in 3 views ${tracks.filter((track) => track.size === 3).length}, three-view median ${threeViewMedian.toFixed(2)} px, in front of every camera ${(inFrontShare * 100).toFixed(1)}%`);
  return { inFrontShare, rotations: rotations.map((rotation) => Array.from(rotation)), translations: translations.map((translation) => Array.from(translation)), tracks, points, trackErrors: errors, threeViewMedian };
}
