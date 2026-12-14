// Stroke options of Studio sculpt mode: the spacing of dabs, the stabilising rope and the auto-mask rule. The path functions are
// pure (points in, points out) so a test can run them without a screen. The stored `sculpt` edit keeps its library form; only
// where the dabs sit changes.

export const DEFAULT_SPACING_PERCENT = 18;
export const MIN_SPACING_PERCENT = 5;
export const MAX_SPACING_PERCENT = 100;
export const DEFAULT_STABILISE_PERCENT = 0;
export const MAX_STABILISE_PERCENT = 100;
// A full stabilise strength lets the pointer run this many brush radii ahead of the brush.
export const ROPE_RADII_AT_FULL = 3;
// One pointer event adds at most this many dabs, so a long jump of the pointer cannot stall the screen.
export const MAX_DABS_PER_EVENT = 24;

function distanceBetween(first, second) {
  return Math.hypot(second[0] - first[0], second[1] - first[1], second[2] - first[2]);
}

/**
 * Where the brush sits after the pointer moved: the brush trails the pointer by a rope of `ropeLength`. It stays put while the
 * pointer is within the rope and is pulled along the line to the pointer once the rope is taut. A length of 0 follows the pointer.
 */
export function ropeStep(brush, pointer, ropeLength) {
  if (!(ropeLength > 0)) return [pointer[0], pointer[1], pointer[2]];
  const gap = distanceBetween(brush, pointer);
  if (gap <= ropeLength) return [brush[0], brush[1], brush[2]];
  const pull = (gap - ropeLength) / gap;
  return [
    brush[0] + (pointer[0] - brush[0]) * pull,
    brush[1] + (pointer[1] - brush[1]) * pull,
    brush[2] + (pointer[2] - brush[2]) * pull,
  ];
}

/**
 * The path the brush takes for a pointer path. The brush starts on the first pointer point. It stops short of the last pointer
 * point by up to the rope length: the stroke does not catch up on release, so a lift of the pen leaves the brush where it was.
 */
export function stabilisePath(pointerPoints, ropeLength) {
  if (pointerPoints.length === 0) return [];
  const brushPoints = [pointerPoints[0].slice()];
  for (let index = 1; index < pointerPoints.length; index++) {
    brushPoints.push(ropeStep(brushPoints[index - 1], pointerPoints[index], ropeLength));
  }
  return brushPoints;
}

/** The sum of the angles a path turns through at its corners, in radians. Repeated points are skipped. */
export function totalTurning(points) {
  const distinct = points.filter((point, index) => index === 0 || distanceBetween(points[index - 1], point) > 1e-12);
  let turning = 0;
  for (let index = 1; index < distinct.length - 1; index++) {
    const before = distinct[index].map((value, axis) => value - distinct[index - 1][axis]);
    const after = distinct[index + 1].map((value, axis) => value - distinct[index][axis]);
    const cosine = (before[0] * after[0] + before[1] * after[1] + before[2] * after[2])
      / (Math.hypot(...before) * Math.hypot(...after));
    turning += Math.acos(Math.max(-1, Math.min(1, cosine)));
  }
  return turning;
}

/**
 * Dab positions along the line from `start` to `end`, one every `spacing` of path length. `carry` is the path length already
 * walked since the last dab; the returned `carry` goes into the next call so the gaps stay even across pointer events.
 */
export function resampleSegment(start, end, spacing, carry = 0) {
  if (!(spacing > 0)) throw new RangeError('Dab spacing must be greater than 0.');
  const length = distanceBetween(start, end);
  const dabs = [];
  // A radius that shrank mid-stroke can leave more carry than the new spacing; a dab is then due at the start of the move.
  const safeCarry = Math.min(Math.max(carry, 0), spacing);
  if (length === 0) return { dabs: [], carry: safeCarry, reached: end.slice() };
  let walked = spacing - safeCarry;
  while (walked <= length && dabs.length < MAX_DABS_PER_EVENT) {
    const along = walked / length;
    dabs.push([
      start[0] + (end[0] - start[0]) * along,
      start[1] + (end[1] - start[1]) * along,
      start[2] + (end[2] - start[2]) * along,
    ]);
    walked += spacing;
  }
  if (dabs.length >= MAX_DABS_PER_EVENT) return { dabs, carry: 0, reached: dabs.at(-1) };
  const lastDabAt = dabs.length > 0 ? walked - spacing : -safeCarry;
  return { dabs, carry: length - lastDabAt, reached: end.slice() };
}

/** Evenly spaced dabs along a polyline that starts at `points[0]`; the first point itself is not a dab. */
export function resamplePath(points, spacing, carry = 0) {
  const dabs = [];
  let currentCarry = carry;
  for (let index = 1; index < points.length; index++) {
    const segment = resampleSegment(points[index - 1], points[index], spacing, currentCarry);
    dabs.push(...segment.dabs);
    currentCarry = segment.carry;
  }
  return { dabs, carry: currentCarry };
}

function closestPointOnTriangle(point, cornerA, cornerB, cornerC) {
  const subtract = (first, second) => [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
  const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
  const edgeAB = subtract(cornerB, cornerA);
  const edgeAC = subtract(cornerC, cornerA);
  const fromA = subtract(point, cornerA);
  const abDot = dot(edgeAB, fromA);
  const acDot = dot(edgeAC, fromA);
  if (abDot <= 0 && acDot <= 0) return cornerA;
  const fromB = subtract(point, cornerB);
  const baDot = dot(edgeAB, fromB);
  const bcDot = dot(edgeAC, fromB);
  if (baDot >= 0 && bcDot <= baDot) return cornerB;
  const vc = abDot * bcDot - baDot * acDot;
  if (vc <= 0 && abDot >= 0 && baDot <= 0) {
    const along = abDot / (abDot - baDot);
    return cornerA.map((value, axis) => value + edgeAB[axis] * along);
  }
  const fromC = subtract(point, cornerC);
  const caDot = dot(edgeAB, fromC);
  const ccDot = dot(edgeAC, fromC);
  if (ccDot >= 0 && caDot <= ccDot) return cornerC;
  const vb = caDot * acDot - abDot * ccDot;
  if (vb <= 0 && acDot >= 0 && ccDot <= 0) {
    const along = acDot / (acDot - ccDot);
    return cornerA.map((value, axis) => value + edgeAC[axis] * along);
  }
  const va = baDot * ccDot - caDot * bcDot;
  if (va <= 0 && bcDot - baDot >= 0 && caDot - ccDot >= 0) {
    const along = (bcDot - baDot) / ((bcDot - baDot) + (caDot - ccDot));
    return cornerB.map((value, axis) => value + (cornerC[axis] - cornerB[axis]) * along);
  }
  const denominator = 1 / (va + vb + vc);
  const weightB = vb * denominator;
  const weightC = vc * denominator;
  return cornerA.map((value, axis) => value + edgeAB[axis] * weightB + edgeAC[axis] * weightC);
}

/** The index of the face of `mesh` closest to `point`, or -1 for a mesh with no face. Faces are measured as triangle fans. */
export function faceNearestPoint(mesh, point) {
  let bestFace = -1;
  let bestDistance = Infinity;
  const vertexOf = corner => {
    const base = mesh.cornerVertices[corner] * 3;
    return [mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2]];
  };
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const anchor = vertexOf(start);
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const nearest = closestPointOnTriangle(point, anchor, vertexOf(corner), vertexOf(corner + 1));
      const distance = distanceBetween(point, nearest);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestFace = face;
      }
    }
  }
  return bestFace;
}

/**
 * The select rule that limits a stroke to what lies under its first dab: the connected part (`linked`) and/or the face set
 * (`faceSet`). It is null when neither toggle is on, or when the mesh has no face set to follow. Both on means both must hold.
 */
export function autoMaskRule(mesh, firstDabPoint, { connected = false, faceSet = false } = {}) {
  if (!connected && !faceSet) return null;
  const face = faceNearestPoint(mesh, firstDabPoint);
  if (face < 0) return null;
  const rules = [];
  if (connected) rules.push({ linked: { faces: [face] } });
  const faceSetAttribute = mesh.attributes.face?.face_set;
  if (faceSet && faceSetAttribute?.size === 1) rules.push({ faceSet: faceSetAttribute.data[face] });
  if (rules.length === 0) return null;
  return rules.length === 1 ? rules[0] : { and: rules };
}

/** Both rules must hold: a stroke inside the visible faces and inside the auto-mask. */
export function intersectRules(first, second) {
  if (!first) return second ?? null;
  if (!second) return first;
  return { and: [first, second] };
}

function checkedNumber(name, value, minimum, maximum) {
  if (!Number.isFinite(value)) throw new TypeError(`Sculpt ${name} must be a finite number.`);
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

/** The stroke options of one sculpt mode: spacing and stabilise as whole percents, and the two auto-mask toggles. */
export function createStrokeOptions() {
  let spacingPercent = DEFAULT_SPACING_PERCENT;
  let stabilisePercent = DEFAULT_STABILISE_PERCENT;
  let autoMaskConnected = false;
  let autoMaskFaceSet = false;
  return {
    setSpacing(value) {
      spacingPercent = checkedNumber('dab spacing', value, MIN_SPACING_PERCENT, MAX_SPACING_PERCENT);
      return spacingPercent;
    },
    setStabilise(value) {
      stabilisePercent = checkedNumber('stabilise strength', value, 0, MAX_STABILISE_PERCENT);
      return stabilisePercent;
    },
    setAutoMaskConnected(enabled) {
      autoMaskConnected = Boolean(enabled);
      return autoMaskConnected;
    },
    setAutoMaskFaceSet(enabled) {
      autoMaskFaceSet = Boolean(enabled);
      return autoMaskFaceSet;
    },
    spacingFor(radius) {
      return radius * (spacingPercent / 100);
    },
    ropeLengthFor(radius) {
      return radius * ROPE_RADII_AT_FULL * (stabilisePercent / 100);
    },
    get spacingPercent() { return spacingPercent; },
    get stabilisePercent() { return stabilisePercent; },
    get autoMaskConnected() { return autoMaskConnected; },
    get autoMaskFaceSet() { return autoMaskFaceSet; },
  };
}
