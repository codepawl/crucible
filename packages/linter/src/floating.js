import { LINTER_RULES, roundMeters } from './rules.js';

// Downward raycast floating detection over SceneBvhCache with low-false-positive contact guards.
// Parts at scene ground level, animated/simulated/cloud/translucent parts, or parts laterally/vertically
// touching another solid part (wall-mounted, ceiling-hung, or resting on legs) are treated as supported.

const PROBE_FRACTIONS = Object.freeze([0.15, 0.5, 0.85]);

function aabbGap(firstBounds, secondBounds) {
  let squared = 0;
  for (let axis = 0; axis < 3; axis++) {
    const gap = Math.max(0, firstBounds.min[axis] - secondBounds.max[axis], secondBounds.min[axis] - firstBounds.max[axis]);
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

function hasAdjacentContact(candidateIndex, entries, contactTolerance) {
  const candidate = entries[candidateIndex];
  for (let otherIndex = 0; otherIndex < entries.length; otherIndex++) {
    if (otherIndex === candidateIndex) {
      continue;
    }
    const other = entries[otherIndex];
    if (other.part.name === candidate.part.name) {
      continue;
    }
    if (aabbGap(candidate.bounds, other.bounds) <= contactTolerance) {
      return true;
    }
  }
  return false;
}

function probeDownwardGap({ entry, revision, parts, bvhCache, floatingTolerance }) {
  const { min, max } = entry.bounds;
  const startY = min[1] + Math.min(0.01, (max[1] - min[1]) * 0.25);
  const ignored = new Set([entry.part.name]);
  let nearestGap = Infinity;
  let nearestSupport = null;

  for (const fractionX of PROBE_FRACTIONS) {
    const probeX = min[0] + (max[0] - min[0]) * fractionX;
    for (const fractionZ of PROBE_FRACTIONS) {
      const probeZ = min[2] + (max[2] - min[2]) * fractionZ;
      const result = bvhCache.raycast(revision, parts, [probeX, startY, probeZ], [0, -1, 0], {
        ignorePartNames: ignored,
      });
      if (!result.hit) {
        continue;
      }
      const gap = result.distance - (startY - min[1]);
      if (gap <= floatingTolerance) {
        return { supported: true, gap: Math.max(0, gap), supportName: result.partName };
      }
      if (gap < nearestGap) {
        nearestGap = gap;
        nearestSupport = result.partName;
      }
    }
  }
  return { supported: false, gap: nearestGap, supportName: nearestSupport };
}

/**
 * Detect solid parts floating above both the scene ground plane and any neighbouring support surface. With `ground`
 * false (environment.ground false) the lowest point is no floor: a part floats only when a part below it is out of reach.
 */
export function checkFloatingParts({ parts, revision, bvhCache, floatingExemptNames, bag, options, ground = true }) {
  const solid = parts
    .filter(part => part?.geometry?.positions?.length > 0 && part.geometry.indices?.length > 0 && part.matrix && !['blend', 'add'].includes(part.material?.alphaMode))
    .slice(0, options.maxCheckedParts);

  const uniqueNames = new Set(solid.map(part => part.name));
  if (uniqueNames.size < 2) {
    return;
  }

  const boundsByKey = bvhCache.getPartBounds(revision, solid);
  const entries = solid.map((part, index) => {
    const key = part.materialSlot !== undefined ? `${part.name}#slot-${part.materialSlot}` : (part.name ?? `part-${index}`);
    return { part, key, bounds: boundsByKey.get(key) };
  }).filter(entry => entry.bounds);

  if (entries.length < 2) {
    return;
  }

  const groundY = Math.min(...entries.map(entry => entry.bounds.min[1]));

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (floatingExemptNames.has(entry.part.name)) {
      continue;
    }
    const heightAboveGround = entry.bounds.min[1] - groundY;
    if (heightAboveGround <= options.floatingToleranceMeters) {
      continue;
    }
    if (hasAdjacentContact(index, entries, options.contactToleranceMeters)) {
      continue;
    }
    const probe = probeDownwardGap({
      entry,
      revision,
      parts: solid,
      bvhCache,
      floatingTolerance: options.floatingToleranceMeters,
    });
    if (probe.supported || (!ground && !probe.supportName)) {
      continue;
    }
    const reportedGap = Number.isFinite(probe.gap) ? probe.gap : heightAboveGround;
    const roundedGap = roundMeters(reportedGap);
    const supportHint = probe.supportName
      ? `Lower "${entry.part.name}" by ${roundedGap} m onto "${probe.supportName}", or add an attach/rest relation.`
      : `Lower "${entry.part.name}" by ${roundedGap} m to ground level (y=${roundMeters(groundY)} m), or attach it to a support. If the scene is meant to float, set environment.ground false.`;
    bag.addWarning('FLOATING', {
      priority: LINTER_RULES.FLOATING.priority + Math.min(4, roundedGap),
      node_id: entry.part.name,
      ...(probe.supportName ? { peer_node_id: probe.supportName } : {}),
      measured: { gap_m: roundedGap, ground_y: roundMeters(groundY) },
      message: `"${entry.part.name}" floats ${roundedGap} m above its nearest support.`,
      fix_hint: supportHint,
    });
  }
}
