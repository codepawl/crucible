// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Camera pose from known 3D points seen in one view (normalised coordinates, world to camera): the P3P of Grunert
// (1841) in the form of Haralick, Lee, Ottenberg and Noelle (IJCV 1994), four possible poses from the real roots of a
// quartic, inside an MSAC loop (Torr and Zisserman, CVIU 2000) with Gauss-Newton refinement of the best model on its
// inliers (local optimisation of Chum, Matas and Kittler, DAGM 2003) and a final robust refinement.
import { multiply3, rotationFromVector, solveLinear } from "./linalg.mjs";
import { polynomialRealRoots } from "./small-eigen.mjs";

function multiplyPolynomials(first, second) {
  const result = new Array(first.length + second.length - 1).fill(0);
  for (let i = 0; i < first.length; i++) {
    for (let j = 0; j < second.length; j++) {
      result[i + j] += first[i] * second[j];
    }
  }
  return result;
}

function addPolynomials(first, second, scale = 1) {
  const result = new Array(Math.max(first.length, second.length)).fill(0);
  first.forEach((value, index) => {
    result[index] += value;
  });
  second.forEach((value, index) => {
    result[index] += scale * value;
  });
  return result;
}

const evaluate = (polynomial, x) => polynomial.reduceRight((sum, coefficient) => sum * x + coefficient, 0);

function frame(first, second, third) {
  const ex = [second[0] - first[0], second[1] - first[1], second[2] - first[2]];
  const exLength = Math.hypot(...ex);
  ex[0] /= exLength;
  ex[1] /= exLength;
  ex[2] /= exLength;
  const v = [third[0] - first[0], third[1] - first[1], third[2] - first[2]];
  let ez = [ex[1] * v[2] - ex[2] * v[1], ex[2] * v[0] - ex[0] * v[2], ex[0] * v[1] - ex[1] * v[0]];
  const ezLength = Math.hypot(...ez);
  if (!(ezLength > 1e-12)) {
    return null;
  }
  ez = ez.map((value) => value / ezLength);
  const ey = [ez[1] * ex[2] - ez[2] * ex[1], ez[2] * ex[0] - ez[0] * ex[2], ez[0] * ex[1] - ez[1] * ex[0]];
  return [ex, ey, ez];
}

// points: three world points, rays: three normalised image points [x, y]. Returns up to four { rotation, translation }.
export function p3p(points, rays) {
  const bearings = rays.map(([x, y]) => {
    const length = Math.hypot(x, y, 1);
    return [x / length, y / length, 1 / length];
  });
  const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
  const distance = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);
  const a2 = distance(points[1], points[2]) ** 2;
  const b2 = distance(points[0], points[2]) ** 2;
  const c2 = distance(points[0], points[1]) ** 2;
  if (!(c2 > 1e-18 && a2 > 1e-18 && b2 > 1e-18)) {
    return [];
  }
  const cosAlpha = dot(bearings[1], bearings[2]);
  const cosBeta = dot(bearings[0], bearings[2]);
  const cosGamma = dot(bearings[0], bearings[1]);
  const worldFrame = frame(points[0], points[1], points[2]);
  if (!worldFrame) {
    return [];
  }
  const gammaQuadratic = [1, -2 * cosGamma, 1];
  const linearTerm = [-2 * cosBeta, 2 * cosAlpha];
  const numerator = addPolynomials(gammaQuadratic.map((value) => ((b2 - a2) / c2) * value), [-1, 0, 1]);
  const linearTermSquared = multiplyPolynomials(linearTerm, linearTerm);
  let quartic = addPolynomials(linearTermSquared, multiplyPolynomials(numerator, numerator));
  quartic = addPolynomials(quartic, multiplyPolynomials(numerator, linearTerm), -2 * cosBeta);
  quartic = addPolynomials(quartic, multiplyPolynomials(gammaQuadratic, linearTermSquared), -b2 / c2);
  const roots = new Float64Array(4);
  const rootCount = polynomialRealRoots(quartic, 4, roots);
  const poses = [];
  for (let index = 0; index < rootCount; index++) {
    let u = roots[index];
    const slope = quartic.slice(1).map((coefficient, power) => coefficient * (power + 1));
    for (let step = 0; step < 3; step++) {
      const derivative = evaluate(slope, u);
      if (derivative !== 0) {
        u -= evaluate(quartic, u) / derivative;
      }
    }
    const base = evaluate(gammaQuadratic, u);
    const denominator = evaluate(linearTerm, u);
    if (!(base > 1e-12) || Math.abs(denominator) < 1e-12) {
      continue;
    }
    const v = evaluate(numerator, u) / denominator;
    const d1 = Math.sqrt(c2 / base);
    const depths = [d1, u * d1, v * d1];
    if (!(depths[1] > 0 && depths[2] > 0)) {
      continue;
    }
    const camera = bearings.map((bearing, k) => bearing.map((value) => value * depths[k]));
    const cameraFrame = frame(camera[0], camera[1], camera[2]);
    if (!cameraFrame) {
      continue;
    }
    // R maps the world frame axes to the camera frame axes: R = F_cam F_world^T (frames as rows here).
    const rotation = new Float64Array(9);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        rotation[i * 3 + j] = cameraFrame[0][i] * worldFrame[0][j] + cameraFrame[1][i] * worldFrame[1][j] + cameraFrame[2][i] * worldFrame[2][j];
      }
    }
    const translation = [0, 1, 2].map((i) => camera[0][i] - (rotation[i * 3] * points[0][0] + rotation[i * 3 + 1] * points[0][1] + rotation[i * 3 + 2] * points[0][2]));
    // Newton polish on the six reprojection equations of the three points (the weights are flat at this scale).
    const flatPoints = Float64Array.from(points.flat());
    const flatRays = Float64Array.from(rays.flat());
    const polished = refinePnp(rotation, translation, flatPoints, flatRays, 3, 1, [1e4, 1e4, 1e4, 1e4, 1e4, 1e4, 1e4, 1e4]);
    poses.push({ rotation: polished.rotation, translation: polished.translation });
  }
  return poses;
}

// Truncated quadratic cost of a pose over points (xyz triples) and observations (xy pairs, normalised).
function modelCost(rotation, translation, points, observations, count, thresholdSquared, abortAbove, inliers) {
  let cost = 0;
  let inlierCount = 0;
  for (let i = 0; i < count; i++) {
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const z = points[i * 3 + 2];
    const px = rotation[0] * x + rotation[1] * y + rotation[2] * z + translation[0];
    const py = rotation[3] * x + rotation[4] * y + rotation[5] * z + translation[1];
    const pz = rotation[6] * x + rotation[7] * y + rotation[8] * z + translation[2];
    let distance = Infinity;
    if (pz > 1e-9) {
      const du = px / pz - observations[i * 2];
      const dv = py / pz - observations[i * 2 + 1];
      distance = du * du + dv * dv;
    }
    if (distance < thresholdSquared) {
      cost += distance;
      inlierCount++;
      if (inliers) {
        inliers[i] = 1;
      }
    } else {
      cost += thresholdSquared;
      if (inliers) {
        inliers[i] = 0;
      }
    }
    if (cost >= abortAbove) {
      return { cost: Infinity, inlierCount: 0 };
    }
  }
  return { cost, inlierCount };
}

// Gauss-Newton with Levenberg damping on the reprojection error, Tukey weights shrinking to the threshold.
export function refinePnp(rotation, translation, points, observations, count, threshold, schedule = [3, 2, 1.5, 1.25, 1, 1]) {
  let currentRotation = Float64Array.from(rotation);
  let t = Array.from(translation);
  for (const multiplier of schedule) {
    const scaleSquared = (multiplier * threshold) ** 2;
    const normal = new Float64Array(36);
    const gradient = new Float64Array(6);
    let objective = 0;
    const jacobian = new Float64Array(12);
    const rotated = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const x = points[i * 3];
      const y = points[i * 3 + 1];
      const z = points[i * 3 + 2];
      rotated[0] = currentRotation[0] * x + currentRotation[1] * y + currentRotation[2] * z;
      rotated[1] = currentRotation[3] * x + currentRotation[4] * y + currentRotation[5] * z;
      rotated[2] = currentRotation[6] * x + currentRotation[7] * y + currentRotation[8] * z;
      const pz = rotated[2] + t[2];
      if (pz < 1e-9) {
        continue;
      }
      const px = rotated[0] + t[0];
      const py = rotated[1] + t[1];
      const du = px / pz - observations[i * 2];
      const dv = py / pz - observations[i * 2 + 1];
      const distance = du * du + dv * dv;
      if (distance >= scaleSquared) {
        objective += scaleSquared / 6;
        continue;
      }
      const ratio = 1 - distance / scaleSquared;
      objective += (scaleSquared / 6) * (1 - ratio ** 3);
      const weight = ratio * ratio;
      // d(px/pz, py/pz) / d(px, py, pz) then through p = exp(w) R X + t: dp/dw = -[R X]x, dp/dt = I.
      const iz = 1 / pz;
      const rx = rotated[0];
      const ry = rotated[1];
      const rz = rotated[2];
      const dpdw = [0, rz, -ry, -rz, 0, rx, ry, -rx, 0];
      for (let k = 0; k < 3; k++) {
        jacobian[k] = iz * (dpdw[k] - (px * iz) * dpdw[6 + k]);
        jacobian[6 + k] = iz * (dpdw[3 + k] - (py * iz) * dpdw[6 + k]);
      }
      jacobian[3] = iz;
      jacobian[4] = 0;
      jacobian[5] = -px * iz * iz;
      jacobian[9] = 0;
      jacobian[10] = iz;
      jacobian[11] = -py * iz * iz;
      // Rows: u residual uses jacobian[0..5], v residual uses jacobian[6..11].
      for (let a = 0; a < 6; a++) {
        gradient[a] += weight * (jacobian[a] * du + jacobian[6 + a] * dv);
        for (let b = 0; b < 6; b++) {
          normal[a * 6 + b] += weight * (jacobian[a] * jacobian[b] + jacobian[6 + a] * jacobian[6 + b]);
        }
      }
    }
    let damping = 1e-6;
    for (let attempt = 0; attempt < 6; attempt++) {
      const damped = Float64Array.from(normal);
      for (let a = 0; a < 6; a++) {
        damped[a * 6 + a] += damping * (normal[a * 6 + a] + 1e-12);
      }
      const step = solveLinear(damped, gradient.map((value) => -value), 6);
      if (!step || !step.every(Number.isFinite)) {
        damping *= 10;
        continue;
      }
      const candidateR = multiply3(rotationFromVector([step[0], step[1], step[2]]), currentRotation);
      const candidateT = [t[0] + step[3], t[1] + step[4], t[2] + step[5]];
      let candidateObjective = 0;
      for (let i = 0; i < count; i++) {
        const x = points[i * 3];
        const y = points[i * 3 + 1];
        const z = points[i * 3 + 2];
        const pz = candidateR[6] * x + candidateR[7] * y + candidateR[8] * z + candidateT[2];
        if (pz < 1e-9) {
          candidateObjective += scaleSquared / 6;
          continue;
        }
        const du = (candidateR[0] * x + candidateR[1] * y + candidateR[2] * z + candidateT[0]) / pz - observations[i * 2];
        const dv = (candidateR[3] * x + candidateR[4] * y + candidateR[5] * z + candidateT[1]) / pz - observations[i * 2 + 1];
        const distance = du * du + dv * dv;
        const ratio = Math.max(1 - distance / scaleSquared, 0);
        candidateObjective += (scaleSquared / 6) * (1 - ratio ** 3);
      }
      if (candidateObjective <= objective) {
        currentRotation = candidateR;
        t = candidateT;
        break;
      }
      damping *= 10;
    }
  }
  return { rotation: currentRotation, translation: t };
}

// points: Float64Array of xyz triples, observations: Float64Array of normalised xy pairs, threshold in normalised units.
// Returns { rotation, translation, inliers (Uint8Array), inlierCount, cost } or null.
export function pnpRansac(points, observations, count, threshold, random, { maxIterations = 500, confidence = 0.999 } = {}) {
  if (count < 4) {
    return null;
  }
  const thresholdSquared = threshold * threshold;
  const inliers = new Uint8Array(count);
  const candidateInliers = new Uint8Array(count);
  let best = null;
  const sample = new Array(3);
  const samplePoints = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const sampleRays = [[0, 0], [0, 0], [0, 0]];
  let needed = maxIterations;
  for (let iteration = 0; iteration < Math.min(needed, maxIterations); iteration++) {
    for (let k = 0; k < 3; k++) {
      let index;
      do {
        index = Math.floor(random() * count);
      } while (sample.slice(0, k).includes(index));
      sample[k] = index;
      samplePoints[k] = [points[index * 3], points[index * 3 + 1], points[index * 3 + 2]];
      sampleRays[k] = [observations[index * 2], observations[index * 2 + 1]];
    }
    for (const pose of p3p(samplePoints, sampleRays)) {
      const fit = modelCost(pose.rotation, pose.translation, points, observations, count, thresholdSquared, best ? best.cost : Infinity, candidateInliers);
      if (fit.cost < (best ? best.cost : Infinity)) {
        let model = { ...pose, cost: fit.cost, inlierCount: fit.inlierCount };
        inliers.set(candidateInliers);
        // Local optimisation on the inliers of the new best.
        const kept = [];
        for (let i = 0; i < count; i++) {
          if (inliers[i]) {
            kept.push(i);
          }
        }
        if (kept.length >= 6) {
          const subsetPoints = new Float64Array(kept.length * 3);
          const subsetObservations = new Float64Array(kept.length * 2);
          kept.forEach((index, row) => {
            subsetPoints.set(points.subarray(index * 3, index * 3 + 3), row * 3);
            subsetObservations.set(observations.subarray(index * 2, index * 2 + 2), row * 2);
          });
          const refined = refinePnp(model.rotation, model.translation, subsetPoints, subsetObservations, kept.length, threshold, [2, 1.5, 1]);
          const refinedFit = modelCost(refined.rotation, refined.translation, points, observations, count, thresholdSquared, Infinity, candidateInliers);
          if (refinedFit.cost < model.cost) {
            model = { ...refined, cost: refinedFit.cost, inlierCount: refinedFit.inlierCount };
            inliers.set(candidateInliers);
          }
        }
        best = { ...model, inliers: Uint8Array.from(inliers) };
        const share = best.inlierCount / count;
        needed = share >= 1 ? 0 : Math.ceil(Math.log(1 - confidence) / Math.log(1 - share ** 3));
      }
    }
  }
  if (!best) {
    return null;
  }
  // Final refinement on all points with robust weights.
  const refined = refinePnp(best.rotation, best.translation, points, observations, count, threshold);
  const fit = modelCost(refined.rotation, refined.translation, points, observations, count, thresholdSquared, Infinity, candidateInliers);
  if (fit.cost <= best.cost) {
    return { rotation: refined.rotation, translation: refined.translation, inliers: Uint8Array.from(candidateInliers), inlierCount: fit.inlierCount, cost: fit.cost };
  }
  return best;
}
