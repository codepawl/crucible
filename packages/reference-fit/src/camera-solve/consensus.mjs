// Combines the poses of several RANSAC seeds into one, with no ground truth: the geodesic median of each camera's
// rotation (Weiszfeld on the rotation manifold) and the per-axis median of its centre, with every seed's scale set by
// its second camera's distance from the first. It removes the bad-seed tail that no reprojection score could find.
import { apply3, multiply3, nearestRotation, norm, rotationFromVector, transpose3 } from "./linalg.mjs";

function rotationLog(rotation) {
  const cosine = Math.min(Math.max((rotation[0] + rotation[4] + rotation[8] - 1) / 2, -1), 1);
  const angle = Math.acos(cosine);
  const axis = [rotation[7] - rotation[5], rotation[2] - rotation[6], rotation[3] - rotation[1]];
  if (angle < 1e-12) {
    return axis.map((value) => value / 2);
  }
  return axis.map((value) => (value * angle) / (2 * Math.sin(angle)));
}

function geodesicMedian(rotations) {
  let estimate = nearestRotation(rotations.reduce((sum, rotation) => sum.map((value, index) => value + rotation[index]), new Array(9).fill(0)));
  for (let iteration = 0; iteration < 30; iteration++) {
    const step = [0, 0, 0];
    let weightSum = 0;
    for (const rotation of rotations) {
      const offset = rotationLog(multiply3(transpose3(estimate), rotation));
      const weight = 1 / Math.max(norm(offset), 1e-9);
      offset.forEach((value, axis) => {
        step[axis] += value * weight;
      });
      weightSum += weight;
    }
    const update = step.map((value) => value / weightSum);
    estimate = multiply3(estimate, rotationFromVector(update));
    if (norm(update) < 1e-10) {
      break;
    }
  }
  return estimate;
}

function median(values) {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Seeds can pick a different solve order (which photo comes second). Lists a run's cameras in the given photo order and
// moves its frame to the first of them, so runs of different orders can be combined.
function inOrder(run, order) {
  const indexOfPhoto = new Map(run.order.map((photo, index) => [photo, index]));
  const picked = order.map((photo) => indexOfPhoto.get(photo));
  const rootRotation = run.rotations[picked[0]];
  const rootCentre = apply3(transpose3(rootRotation), run.translations[picked[0]]).map((value) => -value);
  const rotations = [];
  const translations = [];
  for (const index of picked) {
    const rotation = multiply3(run.rotations[index], transpose3(rootRotation));
    const centre = apply3(transpose3(run.rotations[index]), run.translations[index]).map((value, axis) => -value - rootCentre[axis]);
    const centreInRootFrame = apply3(rootRotation, centre);
    rotations.push(rotation);
    translations.push(apply3(rotation, centreInRootFrame).map((value) => -value));
  }
  return { ...run, order, rotations, translations };
}

function mostCommonOrder(runs) {
  const counts = new Map();
  for (const run of runs) {
    counts.set(run.order.join(), (counts.get(run.order.join()) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((first, second) => second[1] - first[1])[0];
  return runs.find((run) => run.order.join() === best).order;
}

// runs: solveCameras results of the same photos, in any solve order. A run is left out when fewer than minimumInFront of
// its points sit in front of every camera, or when its three-view reprojection median is above maximumMedianRatio times
// the median over all runs (in the measured runs every seed off by 8 degrees or more was, none within 1 degree). All are kept
// when none passes. Returns { order, rotations, translations, used, flagged }: flagged is true when most of the runs used
// were flagged by solveCameras (photo 3 was a guess or the photos disagree with it).
export function consensusPose(allRuns, { minimumInFront = 0.95, maximumMedianRatio = 2 } = {}) {
  const typicalMedian = median(allRuns.map((run) => run.threeViewMedian ?? 0));
  const healthy = allRuns.filter((run) => (run.inFrontShare ?? 1) >= minimumInFront && (run.threeViewMedian ?? 0) <= maximumMedianRatio * typicalMedian);
  const order = mostCommonOrder(healthy.length ? healthy : allRuns);
  const runs = (healthy.length ? healthy : allRuns).map((run) => inOrder(run, order));
  const centresPerRun = runs.map((run) => {
    const centres = run.rotations.map((rotation, camera) => apply3(transpose3(rotation), run.translations[camera]).map((value) => -value));
    const scale = norm(centres[1]);
    return centres.map((centre) => centre.map((value) => value / scale));
  });
  const rotations = [];
  const translations = [];
  for (let camera = 0; camera < order.length; camera++) {
    const rotation = geodesicMedian(runs.map((run) => run.rotations[camera]));
    const centre = [0, 1, 2].map((axis) => median(centresPerRun.map((centres) => centres[camera][axis])));
    rotations.push(Array.from(rotation));
    translations.push(apply3(rotation, centre).map((value) => -value));
  }
  const flagged = runs.filter((run) => run.flagged).length * 2 > runs.length;
  return { order, rotations, translations, used: runs.length, flagged };
}
