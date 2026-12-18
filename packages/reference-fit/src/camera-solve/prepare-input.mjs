// Camera-solve input from three grayscale photos, masks and intrinsics: difference-of-Gaussians features capped at 4000,
// exact ratio matching in both directions (CPU by default, or a GPU matcher passed as nearest). Runs in Node and browsers.
import { nearestBothWays, ratioMatches } from "./match.mjs";
import { detectDog } from "./dog-features.mjs";
import { describeBuffer, isByteImage } from "../typed-arrays.mjs";

const PHOTO_COUNT = 3;
const MINIMUM_PHOTO_SIZE = 64;

function assertImage(image, label, { isMask }) {
  const hasSize = image && Number.isInteger(image.width) && Number.isInteger(image.height) && image.width > 0 && image.height > 0;
  if (!hasSize) {
    throw new Error(`${label} must be { width, height, data } with whole-number sizes above 0; got ${JSON.stringify(image && { width: image.width, height: image.height })}.`);
  }
  if (!isByteImage(image.data) || image.data.length !== image.width * image.height) {
    throw new Error(`${label}.data must be a Uint8Array of width * height = ${image.width * image.height} bytes (one gray byte per pixel); got ${describeBuffer(image.data)} of length ${image.data?.length}.`);
  }
  if (isMask && !image.data.some((value) => value > 0)) {
    throw new Error(`${label} has no pixel above 0; paint the object with 1 (or 255) so its centre can place the third photo.`);
  }
}

function assertIntrinsics(matrix, label) {
  const isMatrix = (Array.isArray(matrix) || ArrayBuffer.isView(matrix)) && matrix.length === 9 && [...matrix].every(Number.isFinite);
  if (!isMatrix) {
    throw new Error(`${label} must be 9 finite numbers, the row-major 3 x 3 matrix [fx, skew, cx, 0, fy, cy, 0, 0, 1]; got ${JSON.stringify(matrix)}.`);
  }
  if (matrix[0] <= 0 || matrix[4] <= 0) {
    throw new Error(`${label} needs focal lengths above 0 in pixels at the photo's full size (intrinsics[0] and intrinsics[4]); got ${matrix[0]} and ${matrix[4]}.`);
  }
}

/** Checks the three photos, masks and intrinsics and returns the intrinsics as one 3 x 3 matrix (9 numbers) per photo. */
export function assertSolveInputs(photos, masks, intrinsics) {
  if (!Array.isArray(photos) || photos.length !== PHOTO_COUNT) {
    throw new Error(`photos must be an array of exactly ${PHOTO_COUNT} grayscale images { width, height, data }; got ${Array.isArray(photos) ? photos.length : typeof photos}.`);
  }
  if (!Array.isArray(masks) || masks.length !== PHOTO_COUNT) {
    throw new Error(`masks must be an array of exactly ${PHOTO_COUNT} object masks { width, height, data }, one per photo; got ${Array.isArray(masks) ? masks.length : typeof masks}.`);
  }
  photos.forEach((photo, index) => assertImage(photo, `photos[${index}]`, { isMask: false }));
  masks.forEach((mask, index) => assertImage(mask, `masks[${index}]`, { isMask: true }));
  photos.forEach((photo, index) => {
    if (photo.width !== photos[0].width || photo.height !== photos[0].height) {
      throw new Error(`All photos need the same size: photos[${index}] is ${photo.width} x ${photo.height} and photos[0] is ${photos[0].width} x ${photos[0].height}. Resize them to one size and scale the intrinsics to match.`);
    }
    if (masks[index].width !== photo.width || masks[index].height !== photo.height) {
      throw new Error(`masks[${index}] is ${masks[index].width} x ${masks[index].height} but photos[${index}] is ${photo.width} x ${photo.height}; pass a mask the same size as its photo.`);
    }
  });
  if (Math.min(photos[0].width, photos[0].height) < MINIMUM_PHOTO_SIZE) {
    throw new Error(`Photos must be at least ${MINIMUM_PHOTO_SIZE} px on each side to find features; got ${photos[0].width} x ${photos[0].height}.`);
  }
  const isPerPhoto = Array.isArray(intrinsics) && intrinsics.length === PHOTO_COUNT && intrinsics.every((entry) => Array.isArray(entry) || ArrayBuffer.isView(entry));
  const perPhoto = isPerPhoto ? intrinsics : [intrinsics, intrinsics, intrinsics];
  perPhoto.forEach((matrix, index) => assertIntrinsics(matrix, isPerPhoto ? `intrinsics[${index}]` : "intrinsics"));
  return perPhoto.map((matrix) => Array.from(matrix));
}

// Photos with a long side of at least this many pixels are scanned from their native size with a finer first blur; smaller
// ones from a doubled first octave (the detector's own default).
const LARGE_PHOTO_SIDE = 1600;
const LARGE_PHOTO_DETECTOR_OPTIONS = { firstOctave: "native", baseSigma: 0.8 };

// 1 - nearest / second nearest distance of every match of one direction: higher is a more distinctive match.
function ratioQualities(best, matches) {
  return matches.map(([query]) => 1 - Math.sqrt(best.first[query]) / Math.sqrt(best.second[query]));
}

/**
 * Detects and matches the features of three photos. options.detectorOptions overrides what the photo size picks
 * (see detectDog). Returns { intrinsics, keypoints, matches, matchScores, onMask, maskCentres, featureCounts }, the input of
 * solveCameras.
 */
export async function prepareInput(photos, masks, intrinsics, { maximumFeatures = 4000, contrastThreshold = 0.01, edgeThreshold = 20, nearest = nearestBothWays, detect = async (gray, options) => detectDog(gray, options), detectorOptions = null, timings = {} } = {}) {
  const perPhotoIntrinsics = assertSolveInputs(photos, masks, intrinsics);
  const isLarge = Math.max(photos[0].width, photos[0].height) >= LARGE_PHOTO_SIDE;
  const chosenDetectorOptions = detectorOptions ?? (isLarge ? LARGE_PHOTO_DETECTOR_OPTIONS : {});
  let started = performance.now();
  const features = await Promise.all(photos.map((photo) => detect(photo, { maximumFeatures, contrastThreshold, edgeThreshold, ...chosenDetectorOptions })));
  timings.features = performance.now() - started;
  const keypoints = features.map((found) => found.keypoints.map((keypoint) => [keypoint.x, keypoint.y]));
  started = performance.now();
  const matches = {};
  const matchScores = {};
  for (const [first, second] of [[0, 1], [0, 2], [1, 2]]) {
    const found = await nearest(features[first].descriptors, keypoints[first].length, features[second].descriptors, keypoints[second].length);
    matches[`${first}-${second}`] = ratioMatches(found.forward, 0.8, (index) => keypoints[first][index], (index) => keypoints[second][index]);
    matches[`${second}-${first}`] = ratioMatches(found.backward, 0.8, (index) => keypoints[second][index], (index) => keypoints[first][index]);
    matchScores[`${first}-${second}`] = ratioQualities(found.forward, matches[`${first}-${second}`]);
    matchScores[`${second}-${first}`] = ratioQualities(found.backward, matches[`${second}-${first}`]);
  }
  timings.match = performance.now() - started;
  const onMask = keypoints.map((points, view) => points.map(([x, y]) => masks[view].data[Math.min(Math.trunc(y), masks[view].height - 1) * masks[view].width + Math.min(Math.trunc(x), masks[view].width - 1)] > 0));
  const maskCentres = masks.map((mask) => {
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let index = 0; index < mask.data.length; index++) {
      if (mask.data[index]) {
        sumX += index % mask.width;
        sumY += Math.floor(index / mask.width);
        count++;
      }
    }
    return [sumX / count, sumY / count];
  });
  return { intrinsics: perPhotoIntrinsics, keypoints, matches, matchScores, onMask, maskCentres, featureCounts: keypoints.map((points) => points.length) };
}
