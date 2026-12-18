// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Relative pose of two views from putative matches in normalised coordinates.
//   Sampling   PROSAC (Chum and Matas, CVPR 2005): matches ordered by a quality score, minimal samples drawn from a
//              growing prefix of that order, the newest member always in the sample.
//   Scoring    MSAC (Torr and Zisserman, CVIU 2000): truncated quadratic cost on the squared Sampson error
//              (Hartley and Zisserman, 2nd ed., 11.4.3), with early abandon once the cost exceeds the worst kept model.
//   Models     five-point (Nister, PAMI 2004) solved by five-point.mjs.
//   Local      a model that would enter the list of hypotheses is first optimised with robust Gauss-Newton on the
//   optimum    essential manifold (the iteratively re-weighted local optimisation of Chum, Matas and Kittler, DAGM 2003,
//              with the decreasing threshold of Lebeda, Matas and Chum, BMVC 2012), then offered.
//   Output     the best few hypotheses at least minimumSeparation degrees apart in rotation (or 5 degrees in baseline
//              direction), each polished over all matches, each with its inlier mask and median triangulation angle.
import { rotationFromVector, multiply3, solveLinear, svd3, determinant3, transpose3 } from "./linalg.mjs";
import { fivePointFast } from "./five-point.mjs";
import { midpointTriangulate } from "./triangulate.mjs";

const skew = (v) => [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0];

export function essentialFromPose(rotation, translation) {
  const translationSkew = skew(translation);
  const essential = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      essential[i * 3 + j] = translationSkew[i * 3] * rotation[j] + translationSkew[i * 3 + 1] * rotation[3 + j] + translationSkew[i * 3 + 2] * rotation[6 + j];
    }
  }
  return essential;
}

// Squared Sampson distance of every match into out (n numbers).
export function sampsonDistances(essential, corr, n, out) {
  for (let i = 0; i < n; i++) {
    const x1 = corr[i * 4];
    const y1 = corr[i * 4 + 1];
    const x2 = corr[i * 4 + 2];
    const y2 = corr[i * 4 + 3];
    const a0 = essential[0] * x1 + essential[1] * y1 + essential[2];
    const a1 = essential[3] * x1 + essential[4] * y1 + essential[5];
    const a2 = essential[6] * x1 + essential[7] * y1 + essential[8];
    const num = x2 * a0 + y2 * a1 + a2;
    const b0 = essential[0] * x2 + essential[3] * y2 + essential[6];
    const b1 = essential[1] * x2 + essential[4] * y2 + essential[7];
    const den = a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1;
    out[i] = den > 0 ? (num * num) / den : Infinity;
  }
  return out;
}

// MSAC cost and inlier count; cost is Infinity when it passes abortAbove.
const scoreResult = { cost: 0, inliers: 0 };
function score(essential, corr, n, thresholdSquared, abortAbove) {
  let cost = 0;
  let inliers = 0;
  const e0 = essential[0];
  const e1 = essential[1];
  const e2 = essential[2];
  const e3 = essential[3];
  const e4 = essential[4];
  const e5 = essential[5];
  const e6 = essential[6];
  const e7 = essential[7];
  const e8 = essential[8];
  for (let i = 0; i < n; i++) {
    const x1 = corr[i * 4];
    const y1 = corr[i * 4 + 1];
    const x2 = corr[i * 4 + 2];
    const y2 = corr[i * 4 + 3];
    const a0 = e0 * x1 + e1 * y1 + e2;
    const a1 = e3 * x1 + e4 * y1 + e5;
    const num = x2 * a0 + y2 * a1 + e6 * x1 + e7 * y1 + e8;
    const b0 = e0 * x2 + e3 * y2 + e6;
    const b1 = e1 * x2 + e4 * y2 + e7;
    const den = a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1;
    const distance = (num * num) / den;
    if (distance < thresholdSquared) {
      cost += distance;
      inliers++;
    } else {
      cost += thresholdSquared;
      if (cost >= abortAbove) {
        scoreResult.cost = Infinity;
        scoreResult.inliers = 0;
        return scoreResult;
      }
    }
  }
  scoreResult.cost = cost;
  scoreResult.inliers = inliers;
  return scoreResult;
}

// The four poses (R, t) of an essential matrix as arrays; t is a unit vector, both signs, R proper rotations.
function poseCandidates(essential) {
  const { u, v } = svd3(essential);
  for (const matrix of [u, v]) {
    if (determinant3(matrix) < 0) {
      for (let row = 0; row < 3; row++) {
        matrix[row * 3 + 2] = -matrix[row * 3 + 2];
      }
    }
  }
  const w = [0, -1, 0, 1, 0, 0, 0, 0, 1];
  const vt = transpose3(v);
  const wt = transpose3(w);
  const rotations = [multiply3(multiply3(u, w), vt), multiply3(multiply3(u, wt), vt)];
  const direction = [u[2], u[5], u[8]];
  const candidates = [];
  for (const rotation of rotations) {
    candidates.push({ rotation, translation: direction }, { rotation, translation: direction.map((value) => -value) });
  }
  return candidates;
}

const triangulated = new Float64Array(6);

// Cheirality test over the first up to `limit` matches of the list: the pose with the most points in front of both
// views, with the median angle between the rays of those points. indices selects the matches (null: the first ones).
export function poseFromEssential(essential, corr, n, indices = null, limit = 80) {
  const total = indices ? Math.min(indices.length, limit) : Math.min(n, limit);
  let best = null;
  for (const candidate of poseCandidates(essential)) {
    let front = 0;
    for (let k = 0; k < total; k++) {
      const i = indices ? indices[k] : k;
      if (midpointTriangulate(candidate.rotation, candidate.translation, corr[i * 4], corr[i * 4 + 1], corr[i * 4 + 2], corr[i * 4 + 3], triangulated) && triangulated[3] > 0 && triangulated[4] > 0) {
        front++;
      }
    }
    if (!best || front > best.front) {
      best = { rotation: Float64Array.from(candidate.rotation), translation: Array.from(candidate.translation), front, total };
    }
  }
  return best;
}

// Median angle in degrees between the two rays of the matches in front of both views (the triangulation angle).
export function medianParallaxDegrees(rotation, translation, corr, n, mask = null) {
  const angles = [];
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) {
      continue;
    }
    if (midpointTriangulate(rotation, translation, corr[i * 4], corr[i * 4 + 1], corr[i * 4 + 2], corr[i * 4 + 3], triangulated) && triangulated[3] > 0 && triangulated[4] > 0) {
      angles.push((Math.acos(Math.min(1, triangulated[5])) * 180) / Math.PI);
    }
  }
  if (!angles.length) {
    return 0;
  }
  angles.sort((a, b) => a - b);
  return angles[angles.length >> 1];
}

const normalize = (v) => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / length, v[1] / length, v[2] / length];
};
const crossProduct = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// Robust Gauss-Newton on (R, t) of E = [t]x R: left rotation increment (three parameters) and a step of t in the two
// directions perpendicular to it, residual the signed Sampson distance, Tukey weights whose scale shrinks along the
// schedule (multiples of the threshold), Levenberg damping, a step kept only when the Tukey objective falls.
export function refinePose(rotation, translation, corr, n, threshold, schedule = [3, 2, 1.5, 1.25, 1, 1]) {
  let currentRotation = Float64Array.from(rotation);
  let t = normalize(translation);
  const unitAxes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(skew);
  const normal = new Float64Array(25);
  const gradient = new Float64Array(5);
  const dE = [0, 1, 2, 3, 4].map(() => new Float64Array(9));
  const da = new Float64Array(5 * 3);
  const dnum = new Float64Array(5);
  const ddenom = new Float64Array(5);
  const jacobian = new Float64Array(5);
  const objectiveAt = (essential, scaleSquared) => {
    let objective = 0;
    for (let i = 0; i < n; i++) {
      const x1 = corr[i * 4];
      const y1 = corr[i * 4 + 1];
      const x2 = corr[i * 4 + 2];
      const y2 = corr[i * 4 + 3];
      const a0 = essential[0] * x1 + essential[1] * y1 + essential[2];
      const a1 = essential[3] * x1 + essential[4] * y1 + essential[5];
      const num = x2 * a0 + y2 * a1 + essential[6] * x1 + essential[7] * y1 + essential[8];
      const b0 = essential[0] * x2 + essential[3] * y2 + essential[6];
      const b1 = essential[1] * x2 + essential[4] * y2 + essential[7];
      const distance = (num * num) / (a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1);
      const ratio = Math.max(1 - distance / scaleSquared, 0);
      objective += (scaleSquared / 6) * (1 - ratio ** 3);
    }
    return objective;
  };
  for (const multiplier of schedule) {
    const scaleSquared = (multiplier * threshold) ** 2;
    const essential = essentialFromPose(currentRotation, t);
    const st = skew(t);
    // dE for the three rotation increments and the two translation directions.
    for (let k = 0; k < 3; k++) {
      const product = multiply3(st, multiply3(unitAxes[k], currentRotation));
      dE[k].set(product);
    }
    const axis = Math.abs(t[0]) < Math.abs(t[1]) ? (Math.abs(t[0]) < Math.abs(t[2]) ? [1, 0, 0] : [0, 0, 1]) : (Math.abs(t[1]) < Math.abs(t[2]) ? [0, 1, 0] : [0, 0, 1]);
    const b1 = normalize(crossProduct(t, axis));
    const b2 = crossProduct(t, b1);
    dE[3].set(multiply3(skew(b1), currentRotation));
    dE[4].set(multiply3(skew(b2), currentRotation));
    normal.fill(0);
    gradient.fill(0);
    for (let i = 0; i < n; i++) {
      const x1 = corr[i * 4];
      const y1 = corr[i * 4 + 1];
      const x2 = corr[i * 4 + 2];
      const y2 = corr[i * 4 + 3];
      const a0 = essential[0] * x1 + essential[1] * y1 + essential[2];
      const a1 = essential[3] * x1 + essential[4] * y1 + essential[5];
      const a2 = essential[6] * x1 + essential[7] * y1 + essential[8];
      const num = x2 * a0 + y2 * a1 + a2;
      const b0 = essential[0] * x2 + essential[3] * y2 + essential[6];
      const bb1 = essential[1] * x2 + essential[4] * y2 + essential[7];
      const denom = a0 * a0 + a1 * a1 + b0 * b0 + bb1 * bb1;
      const distance = (num * num) / denom;
      if (!(distance < scaleSquared)) {
        continue;
      }
      const ratio = 1 - distance / scaleSquared;
      const weight = ratio * ratio;
      const root = Math.sqrt(denom);
      const residual = num / root;
      for (let parameter = 0; parameter < 5; parameter++) {
        const derivative = dE[parameter];
        const p0 = derivative[0] * x1 + derivative[1] * y1 + derivative[2];
        const p1 = derivative[3] * x1 + derivative[4] * y1 + derivative[5];
        const p2 = derivative[6] * x1 + derivative[7] * y1 + derivative[8];
        const q0 = derivative[0] * x2 + derivative[3] * y2 + derivative[6];
        const q1 = derivative[1] * x2 + derivative[4] * y2 + derivative[7];
        const dn = x2 * p0 + y2 * p1 + p2;
        const dd = 2 * (a0 * p0 + a1 * p1 + b0 * q0 + bb1 * q1);
        jacobian[parameter] = dn / root - (residual * dd) / (2 * denom);
      }
      for (let parameter = 0; parameter < 5; parameter++) {
        gradient[parameter] += weight * jacobian[parameter] * residual;
        for (let otherParameter = 0; otherParameter < 5; otherParameter++) {
          normal[parameter * 5 + otherParameter] += weight * jacobian[parameter] * jacobian[otherParameter];
        }
      }
    }
    const before = objectiveAt(essential, scaleSquared);
    let damping = 1e-6;
    for (let attempt = 0; attempt < 6; attempt++) {
      const damped = Float64Array.from(normal);
      for (let parameter = 0; parameter < 5; parameter++) {
        damped[parameter * 5 + parameter] += damping * (normal[parameter * 5 + parameter] + 1e-12);
      }
      const step = solveLinear(damped, gradient.map((value) => -value), 5);
      if (!step || !step.every(Number.isFinite)) {
        damping *= 10;
        continue;
      }
      const candidateR = multiply3(rotationFromVector([step[0], step[1], step[2]]), currentRotation);
      const candidateT = normalize([t[0] + step[3] * b1[0] + step[4] * b2[0], t[1] + step[3] * b1[1] + step[4] * b2[1], t[2] + step[3] * b1[2] + step[4] * b2[2]]);
      if (objectiveAt(essentialFromPose(candidateR, candidateT), scaleSquared) <= before) {
        currentRotation = Float64Array.from(candidateR);
        t = candidateT;
        break;
      }
      damping *= 10;
    }
  }
  return { rotation: currentRotation, translation: t };
}

export const rotationAngleDegrees = (a, b) => {
  const trace = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] + a[7] * b[7] + a[8] * b[8];
  return (Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * 180) / Math.PI;
};
const directionAngleDegrees = (a, b) => (Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

// corr: Float64Array of x1, y1, x2, y2 per match, normalised. scores: higher is better (PROSAC order), or null.
// threshold: inlier distance in normalised units (pixels / focal length). Returns
// { hypotheses: [{ rotation, translation, essential, cost, inlierCount, inliers, parallaxDegrees, cheirality }], iterations,
//   fivePointCalls } with the best first, or null when there are fewer than eight matches.
export function estimatePose(corr, count, scores, threshold, random, options = {}) {
  const { maxIterations = 1000, minimumIterations = 100, confidence = 0.999, hypothesisCount = 3, minimumSeparation = 2, localOptimisation = true, localSchedule = [3, 2, 1.5, 1.25], polishSchedule = [3, 2, 1.5, 1.25, 1, 1, 1] } = options;
  if (count < 8) {
    return null;
  }
  const thresholdSquared = threshold * threshold;
  const order = Array.from({ length: count }, (_, index) => index);
  if (scores) {
    order.sort((a, b) => scores[b] - scores[a] || a - b);
  }
  const sorted = new Float64Array(count * 4);
  order.forEach((original, rank) => sorted.set(corr.subarray(original * 4, original * 4 + 4), rank * 4));

  const list = [];
  let iterationsDone = 0;
  const solutions = new Float64Array(90);
  const sample = new Float64Array(20);
  const picked = new Int32Array(5);
  const worstCost = () => (list.length < hypothesisCount ? Infinity : list[list.length - 1].cost);
  const inlierIndices = (essential, limit) => {
    const indices = [];
    for (let i = 0; i < count && indices.length < limit; i++) {
      const fit = sampsonOne(essential, sorted, i);
      if (fit < 4 * thresholdSquared) {
        indices.push(i);
      }
    }
    return indices;
  };

  // Refine an essential matrix candidate to a pose, and offer it to the list of distinct hypotheses.
  const offer = (essential, optimise) => {
    let indices = inlierIndices(essential, 80);
    if (indices.length < 5) {
      indices = null;
    }
    const pose = poseFromEssential(essential, sorted, count, indices);
    if (!pose || pose.front < 0.5 * pose.total) {
      return false;
    }
    let { rotation, translation } = pose;
    let model = essential;
    if (optimise) {
      const refined = refinePose(rotation, translation, sorted, count, threshold, localSchedule);
      rotation = refined.rotation;
      translation = refined.translation;
      model = essentialFromPose(rotation, translation);
    }
    const fit = score(model, sorted, count, thresholdSquared, Infinity);
    const entry = { rotation, translation, essential: model, cost: fit.cost, inlierCount: fit.inliers };
    const twin = list.findIndex((other) => rotationAngleDegrees(other.rotation, rotation) < minimumSeparation && directionAngleDegrees(other.translation, translation) < 5);
    if (twin >= 0) {
      if (entry.cost < list[twin].cost) {
        list[twin] = entry;
      }
    } else if (list.length < hypothesisCount || entry.cost < list[list.length - 1].cost) {
      list.push(entry);
    } else {
      return false;
    }
    list.sort((a, b) => a.cost - b.cost);
    list.length = Math.min(list.length, hypothesisCount);
    return true;
  };

  // PROSAC schedule: T_n grows as C(n, 5) / C(N, 5) of the iteration budget.
  const sampleSize = 5;
  let growth = 5;
  let growthBudget = maxIterations;
  for (let i = 0; i < sampleSize; i++) {
    growthBudget *= (growth - i) / (count - i);
  }
  let growthStep = 1;
  let needed = maxIterations;
  for (let iteration = 1; iteration <= Math.min(Math.max(needed, minimumIterations), maxIterations); iteration++) {
    iterationsDone = iteration;
    if (growth < count && iteration > growthStep) {
      const next = (growthBudget * (growth + 1)) / (growth + 1 - sampleSize);
      growthStep += Math.ceil(next - growthBudget);
      growthBudget = next;
      growth++;
    }
    // Four distinct members of the first growth - 1 matches and the newest one.
    picked[4] = growth - 1;
    for (let k = 0; k < 4; k++) {
      let index;
      let again;
      do {
        index = Math.floor(random() * (growth - 1));
        again = false;
        for (let j = 0; j < k; j++) {
          again = again || picked[j] === index;
        }
      } while (again);
      picked[k] = index;
    }
    for (let k = 0; k < 5; k++) {
      sample.set(sorted.subarray(picked[k] * 4, picked[k] * 4 + 4), k * 4);
    }
    const solutionCount = fivePointFast(sample, solutions);
    let bestCost = Infinity;
    let bestSolution = -1;
    const ceiling = worstCost();
    for (let k = 0; k < solutionCount; k++) {
      const fit = score(solutions.subarray(k * 9, k * 9 + 9), sorted, count, thresholdSquared, Math.min(ceiling, bestCost));
      if (fit.cost < bestCost) {
        bestCost = fit.cost;
        bestSolution = k;
      }
    }
    if (bestSolution >= 0 && bestCost < ceiling) {
      const essential = Float64Array.from(solutions.subarray(bestSolution * 9, bestSolution * 9 + 9));
      offer(essential, localOptimisation);
      if (list.length) {
        const share = list[0].inlierCount / count;
        needed = share >= 1 ? 0 : Math.ceil(Math.log(1 - confidence) / Math.log(1 - share ** sampleSize));
      }
    }
  }
  if (!list.length) {
    return null;
  }
  // Final polish of every hypothesis over all matches, then rank again and drop twins.
  const finals = [];
  for (const entry of list) {
    const polished = refinePose(entry.rotation, entry.translation, sorted, count, threshold, polishSchedule);
    const model = essentialFromPose(polished.rotation, polished.translation);
    const fit = score(model, sorted, count, thresholdSquared, Infinity);
    const keepOriginal = fit.cost > entry.cost;
    const rotation = keepOriginal ? entry.rotation : polished.rotation;
    const translation = keepOriginal ? entry.translation : polished.translation;
    const essential = keepOriginal ? entry.essential : model;
    const cost = keepOriginal ? entry.cost : fit.cost;
    const inlierCount = keepOriginal ? entry.inlierCount : fit.inliers;
    if (finals.some((other) => rotationAngleDegrees(other.rotation, rotation) < minimumSeparation && directionAngleDegrees(other.translation, translation) < 5)) {
      continue;
    }
    finals.push({ rotation, translation, essential, cost, inlierCount });
  }
  finals.sort((a, b) => a.cost - b.cost);
  const distances = new Float64Array(count);
  const hypotheses = finals.map((entry) => {
    sampsonDistances(entry.essential, sorted, count, distances);
    const inliers = new Uint8Array(count);
    order.forEach((original, rank) => {
      inliers[original] = distances[rank] < thresholdSquared ? 1 : 0;
    });
    const sortedMask = new Uint8Array(count);
    for (let rank = 0; rank < count; rank++) {
      sortedMask[rank] = distances[rank] < thresholdSquared ? 1 : 0;
    }
    const indices = [];
    for (let rank = 0; rank < count && indices.length < 80; rank++) {
      if (sortedMask[rank]) {
        indices.push(rank);
      }
    }
    const pose = poseFromEssential(entry.essential, sorted, count, indices.length >= 5 ? indices : null);
    // The pose of the refined (R, t) may sit on the other cheirality branch only when the polish flipped it.
    const parallaxDegrees = medianParallaxDegrees(entry.rotation, entry.translation, sorted, count, sortedMask);
    return { rotation: entry.rotation, translation: entry.translation, essential: entry.essential, cost: entry.cost, inlierCount: entry.inlierCount, inliers, parallaxDegrees, cheirality: pose ? pose.front / pose.total : 0 };
  });
  return { hypotheses, iterations: iterationsDone };
}

function sampsonOne(essential, corr, i) {
  const x1 = corr[i * 4];
  const y1 = corr[i * 4 + 1];
  const x2 = corr[i * 4 + 2];
  const y2 = corr[i * 4 + 3];
  const a0 = essential[0] * x1 + essential[1] * y1 + essential[2];
  const a1 = essential[3] * x1 + essential[4] * y1 + essential[5];
  const num = x2 * a0 + y2 * a1 + essential[6] * x1 + essential[7] * y1 + essential[8];
  const b0 = essential[0] * x2 + essential[3] * y2 + essential[6];
  const b1 = essential[1] * x2 + essential[4] * y2 + essential[7];
  return (num * num) / (a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1);
}
