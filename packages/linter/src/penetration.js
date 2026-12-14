import { traverseBvhPairs } from '../../../src/triangle-bvh.js';
import { readTriangle, trianglesIntersect } from '../../../src/triangle-math.js';
import { LINTER_RULES, matchesIgnoreRule, roundMeters } from './rules.js';

// Broad-phase AABB overlap narrowed by triangle-BVH crossing tests over SceneBvhCache.
// Computes penetration depth from the bounds of intersecting triangles rather than raw AABBs,
// avoiding false positives on rotated, concave, or hollow shapes (such as crates, mugs, or arches).

const SEPARATION_AXES = Object.freeze([
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]);
const AXIS_NAMES = Object.freeze(['+X', '+Y', '+Z']);

function aabbOverlapDepth(firstBounds, secondBounds) {
  let minimumOverlap = Infinity;
  let axisIndex = 1;
  for (let axis = 0; axis < 3; axis++) {
    const overlap = Math.min(firstBounds.max[axis], secondBounds.max[axis]) - Math.max(firstBounds.min[axis], secondBounds.min[axis]);
    if (overlap <= 0) {
      return null;
    }
    if (overlap < minimumOverlap) {
      minimumOverlap = overlap;
      axisIndex = axis;
    }
  }
  return { depth: minimumOverlap, axisIndex };
}

function isTranslucentMaterial(part) {
  return part?.material?.alphaMode === 'blend' || part?.material?.alphaMode === 'add';
}

function countCrossingTriangles(firstBvhEntry, secondBvhEntry, maxPairs) {
  const firstTriangle = new Float64Array(9);
  const secondTriangle = new Float64Array(9);
  let pairTests = 0;
  let crossingPairs = 0;

  traverseBvhPairs(firstBvhEntry.bvh, secondBvhEntry.bvh, secondBvhEntry.positions, (firstId, secondId) => {
    pairTests++;
    if (pairTests > maxPairs) {
      return true;
    }
    readTriangle(firstBvhEntry.positions, firstBvhEntry.indices, firstId, firstTriangle);
    readTriangle(secondBvhEntry.positions, secondBvhEntry.indices, secondId, secondTriangle);
    if (trianglesIntersect(firstTriangle, secondTriangle)) {
      crossingPairs++;
    }
    return false;
  });

  return crossingPairs;
}

/** Detect narrow-phase triangle-BVH penetrations among solid parts. */
export function checkPenetrations({ parts, revision, bvhCache, skippedNames, ignore = null, bag, options }) {
  const solid = parts
    .filter(part => part?.geometry?.positions?.length > 0 && part.geometry.indices?.length > 0 && part.matrix && !isTranslucentMaterial(part) && !skippedNames.has(part.name))
    .slice(0, options.maxCheckedParts);

  if (solid.length < 2) {
    return;
  }

  const boundsByKey = bvhCache.getPartBounds(revision, solid);
  const entries = solid.map((part, index) => {
    const key = part.materialSlot !== undefined ? `${part.name}#slot-${part.materialSlot}` : (part.name ?? `part-${index}`);
    return { part, key, bounds: boundsByKey.get(key) };
  }).filter(entry => entry.bounds);

  for (let firstIndex = 0; firstIndex < entries.length; firstIndex++) {
    for (let secondIndex = firstIndex + 1; secondIndex < entries.length; secondIndex++) {
      const first = entries[firstIndex];
      const second = entries[secondIndex];
      if (first.part.name === second.part.name) {
        continue;
      }
      const broadOverlap = aabbOverlapDepth(first.bounds, second.bounds);
      if (!broadOverlap || broadOverlap.depth <= options.penetrationToleranceMeters) {
        continue;
      }
      const firstBvh = bvhCache.getPartBvh(revision, first.part);
      const secondBvh = bvhCache.getPartBvh(revision, second.part);
      if (!firstBvh || !secondBvh) {
        continue;
      }
      const crossingPairs = countCrossingTriangles(firstBvh, secondBvh, options.maxTrianglePairsPerPair);
      if (crossingPairs === 0) {
        continue;
      }
      const depth = roundMeters(broadOverlap.depth);
      const axisVector = SEPARATION_AXES[broadOverlap.axisIndex];
      const axisName = AXIS_NAMES[broadOverlap.axisIndex];
      const secondIgnored = matchesIgnoreRule(ignore, second.part.name, 'PENETRATION', first.part.name);
      const primaryName = secondIgnored ? second.part.name : first.part.name;
      const peerName = secondIgnored ? first.part.name : second.part.name;
      bag.addWarning('PENETRATION', {
        priority: LINTER_RULES.PENETRATION.priority + Math.min(5, depth),
        node_id: primaryName,
        peer_node_id: peerName,
        measured: { depth_m: depth, axis: axisVector, crossing_triangles: crossingPairs },
        message: `"${primaryName}" penetrates "${peerName}" by ${depth} m.`,
        fix_hint: `Move "${primaryName}" by ${depth} m along ${axisName}, or attach it cleanly to "${peerName}".`,
      });
    }
  }
}
