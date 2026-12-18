// Bundle adjustment of the three-photo solve, as a scipy least_squares solve would run it: camera 1 fixed,
// camera 2's translation length fixed (the two fix the similarity gauge), camera 2 and 3 poses and every track point
// free, Huber loss with a 2 px scale on each residual component. Levenberg-Marquardt on the normal equations, with the
// points eliminated by the Schur complement so only a 12 x 12 camera system is solved per step.
import { apply3, multiply3, norm, rotationFromVector, solveLinear } from "./linalg.mjs";

const CAMERA_PARAMETERS = 12;
const HUBER_SCALE = 2;

function project(intrinsics, rotation, translation, point) {
  const camera = apply3(rotation, point);
  const depth = camera[2] + translation[2];
  const cameraX = camera[0] + translation[0];
  const cameraY = camera[1] + translation[1];
  return [(intrinsics[0] * cameraX + intrinsics[1] * cameraY) / depth + intrinsics[2], (intrinsics[4] * cameraY) / depth + intrinsics[5], depth];
}

function robustCost(residual) {
  const squared = (residual / HUBER_SCALE) ** 2;
  return squared <= 1 ? squared : 2 * Math.sqrt(squared) - 1;
}

function huberWeight(residual) {
  const size = Math.abs(residual);
  return size <= HUBER_SCALE ? 1 : HUBER_SCALE / size;
}

function poseWithStep(rotation, translation, step, baseline) {
  const turned = multiply3(rotationFromVector([step[0], step[1], step[2]]), rotation);
  let moved = [translation[0] + step[3], translation[1] + step[4], translation[2] + step[5]];
  if (baseline) {
    const length = norm(moved);
    moved = moved.map((value) => (value / length) * baseline);
  }
  return { rotation: turned, translation: moved };
}

function totalCost(state, observations) {
  let cost = 0;
  for (const observation of observations) {
    const point = state.points[observation.track];
    const [x, y, depth] = project(observation.intrinsics, state.rotations[observation.view], state.translations[observation.view], point);
    if (!(depth > 0)) {
      cost += 2 * robustCost(1e3);
      continue;
    }
    cost += robustCost(x - observation.pixel[0]) + robustCost(y - observation.pixel[1]);
  }
  return cost;
}

// Numeric 2 x n Jacobian of one observation's pixel against a parameter block, by central differences.
function numericJacobian(evaluate, count, scale) {
  const columns = [];
  for (let parameter = 0; parameter < count; parameter++) {
    const step = new Array(count).fill(0);
    step[parameter] = scale;
    const plus = evaluate(step);
    step[parameter] = -scale;
    const minus = evaluate(step);
    columns.push([(plus[0] - minus[0]) / (2 * scale), (plus[1] - minus[1]) / (2 * scale)]);
  }
  return columns;
}

function invert3(matrix) {
  const inverse = [];
  for (let column = 0; column < 3; column++) {
    const unit = [0, 0, 0];
    unit[column] = 1;
    const solved = solveLinear(matrix, unit, 3);
    if (!solved) {
      return null;
    }
    inverse.push(solved);
  }
  return [0, 1, 2].flatMap((row) => [inverse[0][row], inverse[1][row], inverse[2][row]]);
}

function solveStep(state, observations, trackCount, damping, baseline) {
  const cameraMatrix = new Float64Array(CAMERA_PARAMETERS * CAMERA_PARAMETERS);
  const cameraGradient = new Float64Array(CAMERA_PARAMETERS);
  const pointMatrices = Array.from({ length: trackCount }, () => new Float64Array(9));
  const pointGradients = Array.from({ length: trackCount }, () => new Float64Array(3));
  const couplings = Array.from({ length: trackCount }, () => new Float64Array(CAMERA_PARAMETERS * 3));
  for (const observation of observations) {
    const { view, track, intrinsics, pixel } = observation;
    const rotation = state.rotations[view];
    const translation = state.translations[view];
    const point = state.points[track];
    const [x, y, depth] = project(intrinsics, rotation, translation, point);
    if (!(depth > 0)) {
      continue;
    }
    const residual = [x - pixel[0], y - pixel[1]];
    const weights = residual.map(huberWeight);
    const pointColumns = numericJacobian((step) => project(intrinsics, rotation, translation, [point[0] + step[0], point[1] + step[1], point[2] + step[2]]), 3, 1e-6 * Math.max(1, norm(point)));
    const cameraColumns = view === 0 ? [] : numericJacobian((step) => {
      const pose = poseWithStep(rotation, translation, step, view === 1 ? baseline : 0);
      return project(intrinsics, pose.rotation, pose.translation, point);
    }, 6, 1e-7);
    const offset = (view - 1) * 6;
    for (let component = 0; component < 2; component++) {
      const weight = weights[component];
      for (let first = 0; first < 3; first++) {
        pointGradients[track][first] += weight * pointColumns[first][component] * residual[component];
        for (let second = 0; second < 3; second++) {
          pointMatrices[track][first * 3 + second] += weight * pointColumns[first][component] * pointColumns[second][component];
        }
      }
      for (let first = 0; first < cameraColumns.length; first++) {
        const row = offset + first;
        cameraGradient[row] += weight * cameraColumns[first][component] * residual[component];
        for (let second = 0; second < cameraColumns.length; second++) {
          cameraMatrix[row * CAMERA_PARAMETERS + offset + second] += weight * cameraColumns[first][component] * cameraColumns[second][component];
        }
        for (let second = 0; second < 3; second++) {
          couplings[track][row * 3 + second] += weight * cameraColumns[first][component] * pointColumns[second][component];
        }
      }
    }
  }
  // Camera 2 moving along its own baseline is a free direction (its length is fixed): the additive floor keeps that
  // column solvable, and the normalisation in poseWithStep removes whatever step lands on it.
  let diagonalSum = 0;
  for (let index = 0; index < CAMERA_PARAMETERS; index++) {
    diagonalSum += cameraMatrix[index * CAMERA_PARAMETERS + index];
  }
  for (let index = 0; index < CAMERA_PARAMETERS; index++) {
    cameraMatrix[index * CAMERA_PARAMETERS + index] = cameraMatrix[index * CAMERA_PARAMETERS + index] * (1 + damping) + 1e-9 * diagonalSum;
  }
  const reduced = Float64Array.from(cameraMatrix);
  const reducedGradient = Float64Array.from(cameraGradient);
  const pointInverses = pointMatrices.map((matrix) => {
    const damped = Float64Array.from(matrix);
    for (let index = 0; index < 3; index++) {
      damped[index * 4] = damped[index * 4] * (1 + damping) + 1e-12;
    }
    return invert3(damped);
  });
  for (let track = 0; track < trackCount; track++) {
    const inverse = pointInverses[track];
    if (!inverse) {
      continue;
    }
    const coupling = couplings[track];
    const scaled = new Float64Array(CAMERA_PARAMETERS * 3);
    for (let row = 0; row < CAMERA_PARAMETERS; row++) {
      for (let column = 0; column < 3; column++) {
        scaled[row * 3 + column] = coupling[row * 3] * inverse[column] + coupling[row * 3 + 1] * inverse[3 + column] + coupling[row * 3 + 2] * inverse[6 + column];
      }
    }
    for (let row = 0; row < CAMERA_PARAMETERS; row++) {
      for (let column = 0; column < CAMERA_PARAMETERS; column++) {
        reduced[row * CAMERA_PARAMETERS + column] -= scaled[row * 3] * coupling[column * 3] + scaled[row * 3 + 1] * coupling[column * 3 + 1] + scaled[row * 3 + 2] * coupling[column * 3 + 2];
      }
      reducedGradient[row] -= scaled[row * 3] * pointGradients[track][0] + scaled[row * 3 + 1] * pointGradients[track][1] + scaled[row * 3 + 2] * pointGradients[track][2];
    }
  }
  const cameraStep = solveLinear(Array.from(reduced), Array.from(reducedGradient).map((value) => -value), CAMERA_PARAMETERS);
  if (!cameraStep) {
    return null;
  }
  const pointSteps = pointInverses.map((inverse, track) => {
    if (!inverse) {
      return [0, 0, 0];
    }
    const coupling = couplings[track];
    const right = [0, 1, 2].map((column) => {
      let sum = pointGradients[track][column];
      for (let row = 0; row < CAMERA_PARAMETERS; row++) {
        sum += coupling[row * 3 + column] * cameraStep[row];
      }
      return -sum;
    });
    return apply3(inverse, right);
  });
  return { cameraStep, pointSteps };
}

function applyStep(state, step, baseline) {
  const rotations = [state.rotations[0]];
  const translations = [state.translations[0]];
  for (const view of [1, 2]) {
    const pose = poseWithStep(state.rotations[view], state.translations[view], step.cameraStep.slice((view - 1) * 6, view * 6), view === 1 ? baseline : 0);
    rotations.push(pose.rotation);
    translations.push(pose.translation);
  }
  const points = state.points.map((point, track) => point.map((value, axis) => value + step.pointSteps[track][axis]));
  return { rotations, translations, points };
}

// solve: { intrinsics, keypoints, tracks (Map view -> keypoint), rotations, translations, points } in solve order.
export function bundleAdjust(solve, { maximumIterations = 100 } = {}) {
  const observations = [];
  solve.tracks.forEach((track, trackIndex) => {
    for (const [view, keypoint] of track) {
      observations.push({ view, track: trackIndex, intrinsics: solve.intrinsics[view], pixel: solve.keypoints[view][keypoint] });
    }
  });
  const baseline = norm(solve.translations[1]);
  let state = { rotations: solve.rotations.map((rotation) => Array.from(rotation)), translations: solve.translations.map((translation) => Array.from(translation)), points: solve.points.map((point) => [...point]) };
  let cost = totalCost(state, observations);
  const startCost = cost;
  let damping = 1e-3;
  let iteration = 0;
  let rejected = 0;
  for (; iteration < maximumIterations; iteration++) {
    const step = solveStep(state, observations, solve.tracks.length, damping, baseline);
    if (!step) {
      break;
    }
    const candidate = applyStep(state, step, baseline);
    const candidateCost = totalCost(candidate, observations);
    if (candidateCost < cost) {
      const relativeDrop = (cost - candidateCost) / cost;
      state = candidate;
      cost = candidateCost;
      damping = Math.max(damping / 3, 1e-9);
      if (relativeDrop < 1e-10) {
        break;
      }
    } else {
      rejected++;
      damping *= 4;
      if (damping > 1e8) {
        break;
      }
    }
  }
  return { ...state, startCost, cost, iterations: iteration, rejected };
}
