// The shape rules a dynamic-detail collapse must keep (#3901). One accepted collapse leaves every face around the kept
// vertex with:
//   area     more than MIN_AREA_RATIO times the size squared,
//   quality  twice the area over the longest edge squared at least MIN_TRIANGLE_QUALITY (an equilateral face is 0.87, a
//            grid corner 0.5), so a sliver "fin" is refused,
//   facing   its unit normal within MIN_REFERENCE_DOT of the reference normal of each of its corners, where the reference
//            normals come from the input mesh (welded by position) and travel with the vertices, so drift cannot add up
//            over many collapses,
//   fold     its unit normal against each neighbouring face at least MIN_FOLD_DOT (no sharper than about 100 degrees).
// The kept vertex also never ends with more faces than the larger of MAX_VALENCE and what either end had, so a pole
// (many faces on one point) is not made worse.

export const MIN_AREA_RATIO = 1e-4;
export const MIN_TRIANGLE_QUALITY = 0.1;
export const MIN_REFERENCE_DOT = 0.4;
export const MIN_FOLD_DOT = -0.17;
export const MAX_VALENCE = 12;

function subtract(first, second) {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

function cross(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function dot(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

/** Unit normal, area and quality of a triangle of three points, or null when it has no area. */
export function triangleShape(first, second, third) {
  const raw = cross(subtract(second, first), subtract(third, first));
  const doubleArea = Math.hypot(...raw);
  if (!(doubleArea > 0)) return null;
  const longestSquared = Math.max(dot(subtract(second, first), subtract(second, first)), dot(subtract(third, second), subtract(third, second)), dot(subtract(first, third), subtract(first, third)));
  return { normal: raw.map(value => value / doubleArea), area: doubleArea * 0.5, quality: doubleArea / longestSquared };
}

function normalized(vector) {
  const length = Math.hypot(...vector);
  return length > 1e-12 ? vector.map(value => value / length) : null;
}

/** One unit normal per vertex, welded by position so the two sides of a seam share it; null where the faces cancel out. */
export function referenceNormals(points, triangles) {
  const sums = new Map();
  const keyOf = vertex => points[vertex].join(',');
  for (const [first, second, third] of triangles) {
    const raw = cross(subtract(points[second], points[first]), subtract(points[third], points[first]));
    for (const vertex of [first, second, third]) {
      const key = keyOf(vertex);
      const sum = sums.get(key) ?? [0, 0, 0];
      sums.set(key, sum.map((value, axis) => value + raw[axis]));
    }
  }
  return points.map((_, vertex) => (sums.has(keyOf(vertex)) ? normalized(sums.get(keyOf(vertex))) : null));
}

/** The reference normal of a point halfway between two vertices. */
export function blendReference(first, second) {
  if (!first || !second) return first ?? second ?? null;
  return normalized(first.map((value, axis) => value + second[axis])) ?? first;
}

/** Does this face, with its three reference normals, keep its area, quality and facing? Returns its quality or null. */
export function judgeFace(shape, references, size) {
  if (!shape || shape.area <= MIN_AREA_RATIO * size * size) return null;
  if (shape.quality < MIN_TRIANGLE_QUALITY) return null;
  for (const reference of references) {
    if (reference && dot(shape.normal, reference) <= MIN_REFERENCE_DOT) return null;
  }
  return shape.quality;
}

export function foldsTooSharply(first, second) {
  return dot(first.normal, second.normal) < MIN_FOLD_DOT;
}
