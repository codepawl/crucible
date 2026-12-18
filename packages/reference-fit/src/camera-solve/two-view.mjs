// Follows OpenCV (modules/calib3d/src/five-point.cpp and modules/calib3d/src/usac), Apache License 2.0. See THIRD_PARTY_NOTICES.md.
// Two-view geometry: essential matrix RANSAC (as OpenCV's findEssentialMat), pose recovery (as recoverPose),
// triangulation and PnP RANSAC with a Gauss-Newton refinement.
import { fivePointEssentials } from "./five-point.mjs";
import {
  apply3, cross, determinant3, dot, multiply, multiply3, nearestRotation, norm, realRoots, rotationFromVector, smallestRightVectors,
  solveLinear, svd3, transpose3,
} from "./linalg.mjs";

// Squared Sampson distance of one correspondence (normalized coordinates) to an essential matrix.
export function sampsonError(essential, x1, y1, x2, y2) {
  const ex1 = essential[0] * x1 + essential[1] * y1 + essential[2];
  const ey1 = essential[3] * x1 + essential[4] * y1 + essential[5];
  const ez1 = essential[6] * x1 + essential[7] * y1 + essential[8];
  const etx2 = essential[0] * x2 + essential[3] * y2 + essential[6];
  const ety2 = essential[1] * x2 + essential[4] * y2 + essential[7];
  const algebraic = x2 * ex1 + y2 * ey1 + ez1;
  return (algebraic * algebraic) / (ex1 * ex1 + ey1 * ey1 + etx2 * etx2 + ety2 * ety2);
}

// The Sampson distance with its sign kept, so least squares sees a smooth residual through zero.
function signedSampson(essential, x1, y1, x2, y2) {
  const ex1 = essential[0] * x1 + essential[1] * y1 + essential[2];
  const ey1 = essential[3] * x1 + essential[4] * y1 + essential[5];
  const ez1 = essential[6] * x1 + essential[7] * y1 + essential[8];
  const etx2 = essential[0] * x2 + essential[3] * y2 + essential[6];
  const ety2 = essential[1] * x2 + essential[4] * y2 + essential[7];
  return (x2 * ex1 + y2 * ey1 + ez1) / Math.sqrt(ex1 * ex1 + ey1 * ey1 + etx2 * etx2 + ety2 * ety2);
}

function updateIterations(confidence, outlierRatio, modelPoints, maximum) {
  const numerator = Math.log(Math.max(1 - confidence, Number.MIN_VALUE));
  const inlierPower = 1 - (1 - outlierRatio) ** modelPoints;
  if (inlierPower < Number.MIN_VALUE) {
    return 0;
  }
  const denominator = Math.log(inlierPower);
  return denominator >= 0 || -numerator >= maximum * -denominator ? maximum : Math.round(numerator / denominator);
}

function distinctSample(count, size, random) {
  const picked = [];
  while (picked.length < size) {
    const index = Math.floor(random() * count);
    if (!picked.includes(index)) {
      picked.push(index);
    }
  }
  return picked;
}

// correspondences: Float64Array [x1, y1, x2, y2] per match, normalized coordinates.
export function essentialRansac(correspondences, threshold, random, { confidence = 0.9999, maximumIterations = 1000, refineRounds = 3 } = {}) {
  const count = correspondences.length / 4;
  if (count < 5) {
    return null;
  }
  const squaredThreshold = threshold * threshold;
  let best = null;
  let bestCount = 4;
  let iterations = maximumIterations;
  const at = (index) => correspondences.subarray(index * 4, index * 4 + 4);
  for (let iteration = 0; iteration < iterations; iteration++) {
    const sample = distinctSample(count, 5, random).map(at);
    for (const essential of fivePointEssentials(sample)) {
      let inlierCount = 0;
      for (let index = 0; index < count; index++) {
        const base = index * 4;
        if (sampsonError(essential, correspondences[base], correspondences[base + 1], correspondences[base + 2], correspondences[base + 3]) <= squaredThreshold) {
          inlierCount++;
        }
      }
      if (inlierCount > bestCount) {
        bestCount = inlierCount;
        best = essential;
        iterations = updateIterations(confidence, (count - inlierCount) / count, 5, iterations);
      }
    }
  }
  if (!best) {
    return null;
  }
  const inliersOf = (essential) => {
    const inliers = new Uint8Array(count);
    for (let index = 0; index < count; index++) {
      const base = index * 4;
      inliers[index] = sampsonError(essential, correspondences[base], correspondences[base + 1], correspondences[base + 2], correspondences[base + 3]) <= squaredThreshold ? 1 : 0;
    }
    return inliers;
  };
  let inliers = inliersOf(best);
  for (let round = 0; round < refineRounds; round++) {
    const kept = correspondences.filter((_, index) => inliers[Math.floor(index / 4)]);
    const start = recoverPose(best, kept);
    const refined = refineRelativePose(start.rotation, start.translation, kept);
    best = essentialFromPose(refined.rotation, refined.translation);
    inliers = inliersOf(best);
  }
  return { essential: best, inliers };
}

function essentialFromPose(rotation, translation) {
  const [x, y, z] = translation;
  return multiply3(Float64Array.from([0, -z, y, z, 0, -x, -y, x, 0]), rotation);
}


// Gauss-Newton on the signed Sampson distances of the inliers over rotation (3) and translation direction (2).
function refineRelativePose(rotation, translation, correspondences, iterations = 15) {
  const count = correspondences.length / 4;
  let currentRotation = rotation;
  let currentTranslation = [...translation];
  const residuals = (candidateRotation, candidateTranslation) => {
    const essential = essentialFromPose(candidateRotation, candidateTranslation);
    const values = new Float64Array(count);
    for (let index = 0; index < count; index++) {
      const base = index * 4;
      values[index] = signedSampson(essential, correspondences[base], correspondences[base + 1], correspondences[base + 2], correspondences[base + 3]);
    }
    return values;
  };
  const step = 1e-7;
  for (let iteration = 0; iteration < iterations; iteration++) {
    // Tangent basis of the unit translation.
    const helper = Math.abs(currentTranslation[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const firstTangent = cross(currentTranslation, helper);
    const firstLength = norm(firstTangent);
    const tangents = [firstTangent.map((value) => value / firstLength)];
    tangents.push(cross(currentTranslation, tangents[0]));
    const moved = (delta) => {
      const nextRotation = multiply3(rotationFromVector(delta.slice(0, 3)), currentRotation);
      const shifted = currentTranslation.map((value, axis) => value + delta[3] * tangents[0][axis] + delta[4] * tangents[1][axis]);
      const length = norm(shifted);
      return [nextRotation, shifted.map((value) => value / length)];
    };
    const base = residuals(currentRotation, currentTranslation);
    const jacobian = [];
    for (let parameter = 0; parameter < 5; parameter++) {
      const delta = [0, 0, 0, 0, 0];
      delta[parameter] = step;
      const nudged = residuals(...moved(delta));
      jacobian.push(nudged.map((value, index) => (value - base[index]) / step));
    }
    const normal = new Float64Array(25);
    const gradient = new Float64Array(5);
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        let sum = 0;
        for (let k = 0; k < count; k++) {
          sum += jacobian[i][k] * jacobian[j][k];
        }
        normal[i * 5 + j] = sum * (i === j ? 1.0001 : 1);
      }
      let sum = 0;
      for (let k = 0; k < count; k++) {
        sum += jacobian[i][k] * base[k];
      }
      gradient[i] = -sum;
    }
    const update = solveLinear(normal, gradient, 5);
    if (!update) {
      break;
    }
    const [nextRotation, nextTranslation] = moved(Array.from(update));
    const before = base.reduce((sum, value) => sum + value * value, 0);
    const after = residuals(nextRotation, nextTranslation).reduce((sum, value) => sum + value * value, 0);
    if (!(after < before)) {
      break;
    }
    currentRotation = nextRotation;
    currentTranslation = nextTranslation;
  }
  return { rotation: currentRotation, translation: currentTranslation };
}

// Linear triangulation from 3 x 4 projection matrices (flat, row-major) and pixel or normalized observations.
export function triangulateHomogeneous(projections, observations) {
  const rows = new Float64Array(projections.length * 2 * 4);
  projections.forEach((projection, view) => {
    const [x, y] = observations[view];
    for (let k = 0; k < 4; k++) {
      rows[(view * 2) * 4 + k] = x * projection[8 + k] - projection[k];
      rows[(view * 2 + 1) * 4 + k] = y * projection[8 + k] - projection[4 + k];
    }
  });
  return smallestRightVectors(rows, projections.length * 2, 4, 1)[0];
}

export function projectionMatrix(intrinsics, rotation, translation) {
  const extrinsic = new Float64Array(12);
  for (let row = 0; row < 3; row++) {
    extrinsic.set([rotation[row * 3], rotation[row * 3 + 1], rotation[row * 3 + 2], translation[row]], row * 4);
  }
  return multiply(intrinsics, extrinsic, 3, 3, 4);
}

const IDENTITY = Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]);

// recoverPose: the rotation and unit translation of the second camera, picked by points in front of both cameras.
export function recoverPose(essential, correspondences) {
  const { u, v } = svd3(essential);
  const flip = (matrix) => {
    if (determinant3(matrix) < 0) {
      for (let index = 0; index < 9; index++) {
        matrix[index] = -matrix[index];
      }
    }
  };
  flip(u);
  flip(v);
  const w = Float64Array.from([0, 1, 0, -1, 0, 0, 0, 0, 1]);
  const vTransposed = transpose3(v);
  const first = multiply3(multiply3(u, w), vTransposed);
  const second = multiply3(multiply3(u, transpose3(w)), vTransposed);
  const direction = [u[2], u[5], u[8]];
  const candidates = [[first, direction], [second, direction], [first, direction.map((value) => -value)], [second, direction.map((value) => -value)]];
  const reference = projectionMatrix(IDENTITY, IDENTITY, [0, 0, 0]);
  const count = correspondences.length / 4;
  let best = null;
  let bestGood = -1;
  for (const [rotation, translation] of candidates) {
    const other = projectionMatrix(IDENTITY, rotation, translation);
    let good = 0;
    for (let index = 0; index < count; index++) {
      const base = index * 4;
      const point = triangulateHomogeneous([reference, other], [[correspondences[base], correspondences[base + 1]], [correspondences[base + 2], correspondences[base + 3]]]);
      if (!(point[2] * point[3] > 0)) {
        continue;
      }
      const euclidean = [point[0] / point[3], point[1] / point[3], point[2] / point[3]];
      if (!(euclidean[2] < 50)) {
        continue;
      }
      const moved = apply3(rotation, euclidean);
      const depth = moved[2] + translation[2];
      if (depth > 0 && depth < 50) {
        good++;
      }
    }
    if (good > bestGood) {
      bestGood = good;
      best = { rotation, translation };
    }
  }
  return best;
}

function reprojectionError(intrinsics, rotation, translation, point, pixel) {
  const camera = apply3(rotation, point);
  const z = camera[2] + translation[2];
  const projectedX = (intrinsics[0] * (camera[0] + translation[0]) + intrinsics[1] * (camera[1] + translation[1])) / z + intrinsics[2];
  const projectedY = (intrinsics[4] * (camera[1] + translation[1])) / z + intrinsics[5];
  return z > 0 ? Math.hypot(projectedX - pixel[0], projectedY - pixel[1]) : Infinity;
}

// Gauss-Newton on the reprojection error in pixels, rotation as a left-multiplied rotation vector.
function refinePose(intrinsics, rotation, translation, objectPoints, pixels, iterations = 10) {
  let currentRotation = rotation;
  let currentTranslation = [...translation];
  const residuals = (candidateRotation, candidateTranslation) => {
    const values = new Float64Array(objectPoints.length * 2);
    objectPoints.forEach((point, index) => {
      const camera = apply3(candidateRotation, point).map((value, axis) => value + candidateTranslation[axis]);
      values[index * 2] = (intrinsics[0] * camera[0] + intrinsics[1] * camera[1]) / camera[2] + intrinsics[2] - pixels[index][0];
      values[index * 2 + 1] = (intrinsics[4] * camera[1]) / camera[2] + intrinsics[5] - pixels[index][1];
    });
    return values;
  };
  const moved = (delta) => [multiply3(rotationFromVector(delta.slice(0, 3)), currentRotation), currentTranslation.map((value, axis) => value + delta[3 + axis])];
  const step = 1e-7;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const base = residuals(currentRotation, currentTranslation);
    const jacobian = [];
    for (let parameter = 0; parameter < 6; parameter++) {
      const delta = [0, 0, 0, 0, 0, 0];
      delta[parameter] = step;
      jacobian.push(residuals(...moved(delta)).map((value, index) => (value - base[index]) / step));
    }
    const normal = new Float64Array(36);
    const gradient = new Float64Array(6);
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6; j++) {
        let sum = 0;
        for (let k = 0; k < base.length; k++) {
          sum += jacobian[i][k] * jacobian[j][k];
        }
        normal[i * 6 + j] = sum * (i === j ? 1.0001 : 1);
      }
      let sum = 0;
      for (let k = 0; k < base.length; k++) {
        sum += jacobian[i][k] * base[k];
      }
      gradient[i] = -sum;
    }
    const update = solveLinear(normal, gradient, 6);
    if (!update) {
      break;
    }
    const [nextRotation, nextTranslation] = moved(Array.from(update));
    const before = base.reduce((sum, value) => sum + value * value, 0);
    const after = residuals(nextRotation, nextTranslation).reduce((sum, value) => sum + value * value, 0);
    if (!(after < before)) {
      break;
    }
    currentRotation = nextRotation;
    currentTranslation = nextTranslation;
  }
  return { rotation: currentRotation, translation: currentTranslation };
}

// Rotation and translation taking three or more world points onto camera-frame points (Kabsch).
function absoluteOrientation(worldPoints, cameraPoints) {
  const mean = (points) => [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
  const worldCentre = mean(worldPoints);
  const cameraCentre = mean(cameraPoints);
  const covariance = new Float64Array(9);
  worldPoints.forEach((point, index) => {
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        covariance[row * 3 + column] += (cameraPoints[index][row] - cameraCentre[row]) * (point[column] - worldCentre[column]);
      }
    }
  });
  const rotation = nearestRotation(covariance);
  const moved = apply3(rotation, worldCentre);
  return { rotation, translation: cameraCentre.map((value, axis) => value - moved[axis]) };
}

// Grunert's three-point pose (Haralick et al. 1994): distances along the three rays from a quartic, then the
// rigid motion onto them. Up to four poses.
export function perspectiveThreePoint(worldPoints, normalizedPoints) {
  const rays = normalizedPoints.map(([x, y]) => {
    const length = Math.hypot(x, y, 1);
    return [x / length, y / length, 1 / length];
  });
  const distance = (first, second) => Math.hypot(...first.map((value, axis) => value - second[axis]));
  const firstSide = distance(worldPoints[1], worldPoints[2]);
  const secondSide = distance(worldPoints[0], worldPoints[2]);
  const thirdSide = distance(worldPoints[0], worldPoints[1]);
  if (!(firstSide > 0 && secondSide > 0 && thirdSide > 0)) {
    return [];
  }
  const cosAlpha = dot(rays[1], rays[2]);
  const cosBeta = dot(rays[0], rays[2]);
  const cosGamma = dot(rays[0], rays[1]);
  const firstSideSquared = firstSide * firstSide;
  const secondSideSquared = secondSide * secondSide;
  const thirdSideSquared = thirdSide * thirdSide;
  const difference = (firstSideSquared - thirdSideSquared) / secondSideSquared;
  const sum = (firstSideSquared + thirdSideSquared) / secondSideSquared;
  const quartic = [
    (1 + difference) ** 2 - (4 * firstSideSquared / secondSideSquared) * cosGamma ** 2,
    4 * (-difference * (1 + difference) * cosBeta + (2 * firstSideSquared / secondSideSquared) * cosGamma ** 2 * cosBeta - (1 - sum) * cosAlpha * cosGamma),
    2 * (difference ** 2 - 1 + 2 * difference ** 2 * cosBeta ** 2 + 2 * ((secondSideSquared - thirdSideSquared) / secondSideSquared) * cosAlpha ** 2 - 4 * sum * cosAlpha * cosBeta * cosGamma + 2 * ((secondSideSquared - firstSideSquared) / secondSideSquared) * cosGamma ** 2),
    4 * (difference * (1 - difference) * cosBeta - (1 - sum) * cosAlpha * cosGamma + 2 * (thirdSideSquared / secondSideSquared) * cosAlpha ** 2 * cosBeta),
    (difference - 1) ** 2 - (4 * thirdSideSquared / secondSideSquared) * cosAlpha ** 2,
  ];
  const poses = [];
  for (const v of realRoots(quartic)) {
    const denominator = 2 * (cosGamma - v * cosAlpha);
    if (Math.abs(denominator) < 1e-12) {
      continue;
    }
    const u = ((-1 + difference) * v * v - 2 * difference * cosBeta * v + 1 + difference) / denominator;
    const squared = secondSideSquared / (1 + v * v - 2 * v * cosBeta);
    if (!(squared > 0) || u <= 0 || v <= 0) {
      continue;
    }
    const first = Math.sqrt(squared);
    const lengths = [first, u * first, v * first];
    const cameraPoints = rays.map((ray, index) => ray.map((value) => value * lengths[index]));
    poses.push(absoluteOrientation(worldPoints, cameraPoints));
  }
  return poses;
}

export function pnpRansac(intrinsics, objectPoints, pixels, random, { threshold = 3, maximumIterations = 5000, confidence = 0.99 } = {}) {
  const count = objectPoints.length;
  if (count < 6) {
    return null;
  }
  const normalized = pixels.map(([x, y]) => {
    const normalizedY = (y - intrinsics[5]) / intrinsics[4];
    return [(x - intrinsics[2] - intrinsics[1] * normalizedY) / intrinsics[0], normalizedY];
  });
  const inliersOf = (pose) => objectPoints.map((point, index) => reprojectionError(intrinsics, pose.rotation, pose.translation, point, pixels[index]) < threshold);
  let best = null;
  let bestCount = 5;
  let iterations = maximumIterations;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const sample = distinctSample(count, 3, random);
    for (const pose of perspectiveThreePoint(sample.map((index) => objectPoints[index]), sample.map((index) => normalized[index]))) {
      const inlierCount = inliersOf(pose).filter(Boolean).length;
      if (inlierCount > bestCount) {
        bestCount = inlierCount;
        best = pose;
        iterations = updateIterations(confidence, (count - inlierCount) / count, 3, iterations);
      }
    }
  }
  if (!best) {
    return null;
  }
  // Refine on the inliers and recount them until the set stops changing.
  let refined = best;
  let inliers = inliersOf(best);
  for (let round = 0; round < 10; round++) {
    const kept = (list) => list.filter((_, index) => inliers[index]);
    refined = refinePose(intrinsics, refined.rotation, refined.translation, kept(objectPoints), kept(pixels));
    const next = inliersOf(refined);
    const unchanged = next.every((value, index) => value === inliers[index]);
    inliers = next;
    if (unchanged) {
      break;
    }
  }
  return { ...refined, inliers };
}

export { cross };
