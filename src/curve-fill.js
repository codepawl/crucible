import { checkPoints, checkTolerance, dropClosingPoint, firstCrossing, planeOf, pointInRing, toPlane } from './curve-planar.js';
import { triangulate } from './triangulate.js';

// Fills a closed flat curve, with optional closed holes, into triangles. Deterministic, bounded, inputs untouched.

export const MAX_FILL_POINTS = 1024;
export const MAX_FILL_HOLES = 16;
export const FILL_SIDES = ['front', 'back', 'both'];
// The default flatness tolerance, as a fraction of the outline's bounding box diagonal.
export const DEFAULT_FILL_TOLERANCE_FRACTION = 1e-4;

function ringName(index) {
  return index === 0 ? 'the outline' : `hole ${index - 1}`;
}

function readRings(outline, holes) {
  if (!Array.isArray(holes) || holes.length > MAX_FILL_HOLES) {
    throw new RangeError(`fillCurve: holes needs a list of at most ${MAX_FILL_HOLES} closed curves, such as [[[0.2, 0.2, 0], [0.4, 0.2, 0], [0.4, 0.4, 0]]].`);
  }
  const rings = [dropClosingPoint(checkPoints('fillCurve', 'outline', outline, 3, MAX_FILL_POINTS))];
  holes.forEach((hole, index) => rings.push(dropClosingPoint(checkPoints('fillCurve', `holes[${index}]`, hole, 3, MAX_FILL_POINTS))));
  rings.forEach((ring, index) => {
    if (ring.length < 3) throw new RangeError(`fillCurve: ${ringName(index)} needs at least 3 different points.`);
  });
  const total = rings.reduce((sum, ring) => sum + ring.length, 0);
  if (total > MAX_FILL_POINTS) throw new RangeError(`fillCurve: the outline and holes hold ${total} points in all; at most ${MAX_FILL_POINTS}. Resample the curves to fewer points.`);
  return rings;
}

function checkFlat(rings, tolerance) {
  const plane = planeOf('fillCurve', rings[0], rings.flat());
  const allowed = tolerance ?? plane.extent * DEFAULT_FILL_TOLERANCE_FRACTION;
  checkTolerance('fillCurve', allowed);
  if (plane.deviation > allowed) {
    throw new RangeError(`fillCurve: the curves are not flat. The farthest point is ${plane.deviation} from the best-fit plane and the tolerance is ${allowed}. Flatten the points or pass a larger tolerance.`);
  }
  return plane;
}

function checkSimple(flatRings) {
  const crossing = firstCrossing(flatRings.map(points => ({ points, closed: true })));
  if (crossing) {
    const where = crossing.ringA === crossing.ringB
      ? `${ringName(crossing.ringA)} crosses itself between its segments ${crossing.segmentA} and ${crossing.segmentB}`
      : `${ringName(crossing.ringA)} (segment ${crossing.segmentA}) meets ${ringName(crossing.ringB)} (segment ${crossing.segmentB})`;
    throw new RangeError(`fillCurve: ${where}. Pass curves that do not cross or touch each other.`);
  }
}

function checkHoleNesting(flatRings) {
  const [outline, ...holes] = flatRings;
  holes.forEach((hole, index) => {
    if (!pointInRing(hole[0], outline)) throw new RangeError(`fillCurve: hole ${index} lies outside the outline. Move it inside or remove it.`);
    holes.forEach((other, otherIndex) => {
      if (otherIndex !== index && pointInRing(hole[0], other)) throw new RangeError(`fillCurve: hole ${index} lies inside hole ${otherIndex}. Holes cannot nest; fill the inner one as its own shape.`);
    });
  });
}

function addSide({ positions, normals, uvs, indices }, flatPoints, points, triangles, normal, flip, bounds) {
  const first = positions.length / 3;
  points.forEach((point, index) => {
    positions.push(...point);
    normals.push(...normal.map(component => (flip ? 0 - component : component)));
    uvs.push((flatPoints[index][0] - bounds.minU) / bounds.size, (flatPoints[index][1] - bounds.minV) / bounds.size);
  });
  for (const [corner, second, third] of triangles) {
    if (flip) indices.push(first + corner, first + third, first + second);
    else indices.push(first + corner, first + second, first + third);
  }
}

/**
 * Fills a closed flat curve into triangles. `outline` and each of `options.holes` are lists of [x, y, z] points (a
 * repeated last point is dropped). The front faces the right-hand-rule normal of the outline's winding; `sides` is
 * 'front' (default), 'back' or 'both'. Curves that are not flat to within `tolerance` (default 1e-4 of the outline's
 * bounding box diagonal), cross each other, or hold a hole outside the outline are refused with the numbers.
 */
export function fillCurve(outline, { holes = [], sides = 'front', tolerance } = {}) {
  if (!FILL_SIDES.includes(sides)) throw new RangeError(`fillCurve: sides was ${JSON.stringify(sides)}; pass one of ${FILL_SIDES.join(', ')}.`);
  const rings = readRings(outline, holes);
  const plane = checkFlat(rings, tolerance);
  const flatRings = rings.map(ring => ring.map(point => toPlane(plane, point)));
  checkSimple(flatRings);
  checkHoleNesting(flatRings);
  const triangles = triangulate(flatRings[0], flatRings.slice(1));
  const flatPoints = flatRings.flat();
  const points = rings.flat();
  const xs = flatPoints.map(point => point[0]);
  const ys = flatPoints.map(point => point[1]);
  const bounds = { minU: Math.min(...xs), minV: Math.min(...ys) };
  bounds.size = Math.max(Math.max(...xs) - bounds.minU, Math.max(...ys) - bounds.minV) || 1;
  const parts = { positions: [], normals: [], uvs: [], indices: [] };
  if (sides !== 'back') addSide(parts, flatPoints, points, triangles, plane.normal, false, bounds);
  if (sides !== 'front') addSide(parts, flatPoints, points, triangles, plane.normal, true, bounds);
  return {
    positions: Float32Array.from(parts.positions),
    normals: Float32Array.from(parts.normals),
    uvs: Float32Array.from(parts.uvs),
    indices: Uint32Array.from(parts.indices),
  };
}
