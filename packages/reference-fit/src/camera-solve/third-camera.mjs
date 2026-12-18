// Photo 3 from its two pairs alone, with no point seen in all three photos: its rotation is the chordal mean of the
// rotations the pairs with photo 1 and photo 2 give, and its centre is where the two baseline directions meet.
// PnP needs a dozen points seen three times and goes wrong when only about twenty are; the pairs have hundreds.
import { apply3, multiply3, nearestRotation, solveLinear, transpose3 } from "./linalg.mjs";
import { recoverPose } from "./two-view.mjs";

// Closest points of the rays origin + length * direction, as lengths along each ray.
function closestLengths(firstOrigin, firstDirection, secondOrigin, secondDirection) {
  const across = firstDirection;
  const back = secondDirection.map((value) => -value);
  const gap = secondOrigin.map((value, axis) => value - firstOrigin[axis]);
  const normal = [
    across[0] * across[0] + across[1] * across[1] + across[2] * across[2],
    across[0] * back[0] + across[1] * back[1] + across[2] * back[2],
    back[0] * back[0] + back[1] * back[1] + back[2] * back[2],
  ];
  const rightSide = [across[0] * gap[0] + across[1] * gap[1] + across[2] * gap[2], back[0] * gap[0] + back[1] * gap[1] + back[2] * gap[2]];
  return solveLinear([normal[0], normal[1], normal[1], normal[2]], rightSide, 2);
}

// firstPair: photo 1 to photo 3, secondPair: photo 2 to photo 3, each { essential, correspondences } in solve order.
// secondRotation, secondTranslation: photo 2's pose. Returns { rotation, translation } of photo 3, or null.
export function placeFromTwoPairs(firstPair, secondPair, secondRotation, secondTranslation) {
  const fromFirst = recoverPose(firstPair.essential, firstPair.correspondences);
  const fromSecond = recoverPose(secondPair.essential, secondPair.correspondences);
  const rotationViaFirst = Array.from(fromFirst.rotation);
  const rotationViaSecond = multiply3(fromSecond.rotation, secondRotation);
  const rotation = nearestRotation(rotationViaFirst.map((value, index) => value + rotationViaSecond[index]));
  const backTurn = transpose3(rotation);
  // Photo 3's centre minus photo 1's (the origin) points along -R3^T t13, and minus photo 2's along -R3^T t23.
  const firstDirection = apply3(backTurn, fromFirst.translation).map((value) => -value);
  const secondDirection = apply3(backTurn, fromSecond.translation).map((value) => -value);
  const secondCentre = apply3(transpose3(secondRotation), secondTranslation).map((value) => -value);
  const lengths = closestLengths([0, 0, 0], firstDirection, secondCentre, secondDirection);
  if (!lengths || lengths[0] <= 0 || lengths[1] <= 0) {
    return null;
  }
  const centre = [0, 1, 2].map((axis) => (lengths[0] * firstDirection[axis] + secondCentre[axis] + lengths[1] * secondDirection[axis]) / 2);
  const translation = apply3(rotation, centre).map((value) => -value);
  return { rotation, translation };
}

// Photo 3 on the ray its pair with photo 1 gives: rotation and baseline direction from that pair's essential matrix
// (well held by its many matches), and only the baseline length from the points seen in all three photos. One unknown
// against twenty points is safe where PnP's six unknowns are not.
export function placeAlongPair(pair, objectPoints, pixels, intrinsics) {
  const pose = recoverPose(pair.essential, pair.correspondences);
  const rotated = objectPoints.map((point) => apply3(pose.rotation, point));
  const truncatedCost = (length) => {
    let cost = 0;
    rotated.forEach((camera, index) => {
      const depth = camera[2] + length * pose.translation[2];
      if (depth <= 0) {
        cost += 100;
        return;
      }
      const cameraX = camera[0] + length * pose.translation[0];
      const cameraY = camera[1] + length * pose.translation[1];
      const x = (intrinsics[0] * cameraX + intrinsics[1] * cameraY) / depth + intrinsics[2];
      const y = (intrinsics[4] * cameraY) / depth + intrinsics[5];
      cost += Math.min(Math.hypot(x - pixels[index][0], y - pixels[index][1]), 10) ** 2;
    });
    return cost;
  };
  let bestLength = 0.01;
  let bestCost = truncatedCost(bestLength);
  for (let step = 1; step < 4000; step++) {
    const length = 0.01 * 10000 ** (step / 3999);
    const cost = truncatedCost(length);
    if (cost < bestCost) {
      bestCost = cost;
      bestLength = length;
    }
  }
  return { rotation: Array.from(pose.rotation), translation: pose.translation.map((value) => value * bestLength) };
}
