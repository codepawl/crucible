// Exact nearest-neighbour matching of SIFT-style descriptors with Lowe's ratio test (Lowe, IJCV 2004, section 7.1): squared
// distances to the nearest and second nearest descriptor. One pass over the distance matrix gives both directions, since the ratio test is not symmetric.
import { DESCRIPTOR_LENGTH } from "./dog-features.mjs";

function squaredNorms(descriptors, count) {
  const norms = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    let sum = 0;
    for (let k = 0; k < DESCRIPTOR_LENGTH; k++) {
      const value = descriptors[index * DESCRIPTOR_LENGTH + k];
      sum += value * value;
    }
    norms[index] = sum;
  }
  return norms;
}

function makeBest(count) {
  return { first: new Float32Array(count).fill(Infinity), second: new Float32Array(count).fill(Infinity), index: new Int32Array(count).fill(-1) };
}

function offer(best, slot, distance, candidate) {
  if (distance < best.first[slot]) {
    best.second[slot] = best.first[slot];
    best.first[slot] = distance;
    best.index[slot] = candidate;
  } else if (distance < best.second[slot]) {
    best.second[slot] = distance;
  }
}

// Returns, for each direction, the two nearest squared distances and the nearest index of every descriptor.
export function nearestBothWays(firstDescriptors, firstCount, secondDescriptors, secondCount) {
  const firstFloats = Float32Array.from(firstDescriptors.subarray(0, firstCount * DESCRIPTOR_LENGTH));
  const secondFloats = Float32Array.from(secondDescriptors.subarray(0, secondCount * DESCRIPTOR_LENGTH));
  const firstNorms = squaredNorms(firstFloats, firstCount);
  const secondNorms = squaredNorms(secondFloats, secondCount);
  const forward = makeBest(firstCount);
  const backward = makeBest(secondCount);
  for (let row = 0; row < firstCount; row++) {
    const rowOffset = row * DESCRIPTOR_LENGTH;
    for (let column = 0; column < secondCount; column++) {
      const columnOffset = column * DESCRIPTOR_LENGTH;
      let dotProduct = 0;
      for (let k = 0; k < DESCRIPTOR_LENGTH; k++) {
        dotProduct += firstFloats[rowOffset + k] * secondFloats[columnOffset + k];
      }
      const distance = Math.max(firstNorms[row] + secondNorms[column] - 2 * dotProduct, 0);
      offer(forward, row, distance, column);
      offer(backward, column, distance, row);
    }
  }
  return { forward, backward };
}

// Ratio-test matches [query, train] from one direction, then one match per distinct pixel pair (SIFT puts one keypoint
// per orientation on a spot). pixelOf(view, index) gives the full-resolution pixel used for the duplicate check.
export function ratioMatches(best, ratio, queryPixel, trainPixel) {
  const matches = [];
  const seen = new Set();
  for (let query = 0; query < best.index.length; query++) {
    if (best.index[query] < 0 || !(Math.sqrt(best.first[query]) < ratio * Math.sqrt(best.second[query]))) {
      continue;
    }
    const train = best.index[query];
    const key = [...queryPixel(query), ...trainPixel(train)].map((value) => Math.round(value * 10)).join(",");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    matches.push([query, train]);
  }
  return matches;
}
