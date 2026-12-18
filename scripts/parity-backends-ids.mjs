// Compares the object ID images of the two Glaze renderers for `npm run parity:backends` (#4364). Both arrive as the raw
// RGBA8 bytes `gl.readPixels` gives, bottom row first. An ID must match exactly; a pixel on a silhouette (a pixel whose
// neighbour holds a different ID in either image) may differ, because the two rasterisers round a covered edge differently.

function identifierAt(bytes, offset) {
  return bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
}

function onSilhouette(bytes, width, height, x, y) {
  const own = identifierAt(bytes, (y * width + x) * 4);
  for (const [stepX, stepY] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const neighbourX = x + stepX;
    const neighbourY = y + stepY;
    if (neighbourX < 0 || neighbourY < 0 || neighbourX >= width || neighbourY >= height) continue;
    if (identifierAt(bytes, (neighbourY * width + neighbourX) * 4) !== own) return true;
  }
  return false;
}

/**
 * Counts the pixels whose ID differs, split into silhouette pixels (edge in either image) and interior ones, and lists the
 * IDs each image holds. A correct port has no interior mismatch and the same ID set.
 */
export function compareObjectIdImages(reference, candidate, width, height) {
  if (reference.length !== width * height * 4 || candidate.length !== reference.length) {
    throw new RangeError(`Object ID images must be ${width}x${height}x4 bytes; got ${reference.length} and ${candidate.length}.`);
  }
  let mismatches = 0;
  let silhouetteMismatches = 0;
  const interiorPairs = new Map();
  const referenceIds = new Set();
  const candidateIds = new Set();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const referenceId = identifierAt(reference, offset);
      const candidateId = identifierAt(candidate, offset);
      referenceIds.add(referenceId);
      candidateIds.add(candidateId);
      if (referenceId === candidateId) continue;
      mismatches += 1;
      if (onSilhouette(reference, width, height, x, y) || onSilhouette(candidate, width, height, x, y)) silhouetteMismatches += 1;
      else {
        const pair = `${referenceId}->${candidateId}`;
        const box = interiorPairs.get(pair) ?? { count: 0, x0: width, x1: 0, y0: height, y1: 0 };
        box.count += 1;
        box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
        interiorPairs.set(pair, box);
      }
    }
  }
  const sameIdSet = referenceIds.size === candidateIds.size && [...referenceIds].every(identifier => candidateIds.has(identifier));
  return { pixels: width * height, mismatches, silhouetteMismatches, interiorMismatches: mismatches - silhouetteMismatches, ids: referenceIds.size, sameIdSet, interiorPairs: [...interiorPairs].sort((first, second) => second[1].count - first[1].count).slice(0, 6).map(([pair, box]) => `${pair} x${box.count} at x ${box.x0}-${box.x1}, y ${box.y0}-${box.y1}`) };
}

/** One line for the console and the pull request. */
export function objectIdSummary(result) {
  return `${result.mismatches} of ${result.pixels} pixels differ (${result.silhouetteMismatches} on silhouettes, ${result.interiorMismatches} inside), ${result.ids} ids, same id set: ${result.sameIdSet}${result.interiorPairs.length ? `, interior webgl2->webgpu ${result.interiorPairs.join(' ')}` : ''}`;
}
