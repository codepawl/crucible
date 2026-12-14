import { LINTER_RULES, roundMeters } from './rules.js';

// Opt-in Center-of-Mass stability check (UNSTABLE_COM).
// Computes solid center of mass from signed tetrahedron moments and checks whether its XZ projection
// lies inside the 2D convex support hull of bottom contact points probed through SceneBvhCache.

const GRID_STEPS = 5;

function worldCenterOfMass(positions, indices, matrix) {
  let signedVolume6 = 0;
  let momentX = 0;
  let momentY = 0;
  let momentZ = 0;

  const transformVertex = vertexIndex => {
    const offset = vertexIndex * 3;
    const x = positions[offset];
    const y = positions[offset + 1];
    const z = positions[offset + 2];
    return [
      matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
      matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
      matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ];
  };

  for (let offset = 0; offset < indices.length; offset += 3) {
    const first = transformVertex(indices[offset]);
    const second = transformVertex(indices[offset + 1]);
    const third = transformVertex(indices[offset + 2]);
    const crossX = second[1] * third[2] - second[2] * third[1];
    const crossY = second[2] * third[0] - second[0] * third[2];
    const crossZ = second[0] * third[1] - second[1] * third[0];
    const det = first[0] * crossX + first[1] * crossY + first[2] * crossZ;
    signedVolume6 += det;
    momentX += det * (first[0] + second[0] + third[0]);
    momentY += det * (first[1] + second[1] + third[1]);
    momentZ += det * (first[2] + second[2] + third[2]);
  }

  if (Math.abs(signedVolume6) < 1e-12) {
    return null;
  }
  return [
    momentX / (4 * signedVolume6),
    momentY / (4 * signedVolume6),
    momentZ / (4 * signedVolume6),
  ];
}

function cross2D(origin, first, second) {
  return (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0]);
}

function convexHull2D(points) {
  if (points.length <= 2) {
    return points;
  }
  const sorted = [...points].sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const lower = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper = [];
  for (let index = sorted.length - 1; index >= 0; index--) {
    const point = sorted[index];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function distanceToSegment2D(point, start, end) {
  const deltaX = end[0] - start[0];
  const deltaZ = end[1] - start[1];
  const lengthSquared = deltaX * deltaX + deltaZ * deltaZ;
  if (lengthSquared < 1e-12) {
    return Math.hypot(point[0] - start[0], point[1] - start[1]);
  }
  const ratio = Math.max(0, Math.min(1, ((point[0] - start[0]) * deltaX + (point[1] - start[1]) * deltaZ) / lengthSquared));
  return Math.hypot(point[0] - (start[0] + ratio * deltaX), point[1] - (start[1] + ratio * deltaZ));
}

function distanceOutsideHull2D(point, hull) {
  if (hull.length === 0) {
    return Infinity;
  }
  if (hull.length === 1) {
    return Math.hypot(point[0] - hull[0][0], point[1] - hull[0][1]);
  }
  if (hull.length === 2) {
    return distanceToSegment2D(point, hull[0], hull[1]);
  }
  let inside = true;
  let nearestEdge = Infinity;
  for (let index = 0; index < hull.length; index++) {
    const start = hull[index];
    const end = hull[(index + 1) % hull.length];
    if (cross2D(start, end, point) < -1e-7) {
      inside = false;
    }
    const distance = distanceToSegment2D(point, start, end);
    if (distance < nearestEdge) {
      nearestEdge = distance;
    }
  }
  return inside ? 0 : nearestEdge;
}

/** Check Center-of-Mass overhang against each resting part's bottom support polygon (opt-in). */
export function checkUnstableCom({ parts, revision, bvhCache, floatingExemptNames, bag, options }) {
  const solid = parts
    .filter(part => part?.geometry?.positions?.length > 0 && part.geometry.indices?.length > 0 && part.matrix && !['blend', 'add'].includes(part.material?.alphaMode))
    .slice(0, options.maxCheckedParts);

  if (solid.length < 2) {
    return;
  }

  const boundsByKey = bvhCache.getPartBounds(revision, solid);
  const entries = solid.map((part, index) => {
    const key = part.materialSlot !== undefined ? `${part.name}#slot-${part.materialSlot}` : (part.name ?? `part-${index}`);
    return { part, key, bounds: boundsByKey.get(key) };
  }).filter(entry => entry.bounds);

  const groundY = Math.min(...entries.map(entry => entry.bounds.min[1]));

  for (const entry of entries) {
    if (floatingExemptNames.has(entry.part.name)) {
      continue;
    }
    if (entry.bounds.min[1] - groundY <= options.floatingToleranceMeters) {
      continue;
    }
    const center = worldCenterOfMass(entry.part.geometry.positions, entry.part.geometry.indices, entry.part.matrix);
    if (!center) {
      continue;
    }
    const { min, max } = entry.bounds;
    const startY = min[1] + Math.min(0.01, (max[1] - min[1]) * 0.25);
    const ignored = new Set([entry.part.name]);
    const supportPoints = [];

    for (let row = 0; row < GRID_STEPS; row++) {
      const z = min[2] + ((row + 0.5) / GRID_STEPS) * (max[2] - min[2]);
      for (let column = 0; column < GRID_STEPS; column++) {
        const x = min[0] + ((column + 0.5) / GRID_STEPS) * (max[0] - min[0]);
        const result = bvhCache.raycast(revision, solid, [x, startY, z], [0, -1, 0], { ignorePartNames: ignored });
        if (!result.hit) {
          continue;
        }
        const gap = result.distance - (startY - min[1]);
        if (gap <= options.floatingToleranceMeters) {
          supportPoints.push([x, z]);
        }
      }
    }

    if (supportPoints.length === 0) {
      continue;
    }
    const hull = convexHull2D(supportPoints);
    const overhang = distanceOutsideHull2D([center[0], center[2]], hull);
    if (overhang > options.floatingToleranceMeters) {
      const roundedOverhang = roundMeters(overhang);
      bag.addWarning('UNSTABLE_COM', {
        priority: LINTER_RULES.UNSTABLE_COM.priority + Math.min(4, roundedOverhang),
        node_id: entry.part.name,
        measured: {
          com_xz: [roundMeters(center[0]), roundMeters(center[2])],
          overhang_m: roundedOverhang,
        },
        message: `Center of mass of "${entry.part.name}" overhangs its support footprint by ${roundedOverhang} m.`,
        fix_hint: `Shift "${entry.part.name}" toward its support center by ${roundedOverhang} m or widen the base underneath it.`,
      });
    }
  }
}
