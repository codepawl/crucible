// Strands as thin ribbons that face the camera, for the `hair` material tag. Each strand point becomes two vertices
// spread sideways across the view; the vertex normal carries the strand tangent (root to tip), which the hair shading
// reads in place of a surface normal. Colours run from a darker root to the tip colour, so the roots read as shaded.

import { checkedRange } from './hair-dynamics.js';

import './hair-shader.js';

export const RIBBON_LIMITS = Object.freeze({ maxStrands: 50000, maxPointsPerStrand: 64, maxVertices: 4000000 });

function checkedColor(value, label) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1)) {
    throw new RangeError(`${label} must be 3 numbers from 0 to 1 [r, g, b]; found ${JSON.stringify(value)}.`);
  }
  return value;
}

function checkedLayout(points, strandCount, pointsPerStrand) {
  if (!Number.isInteger(strandCount) || strandCount < 1 || strandCount > RIBBON_LIMITS.maxStrands) {
    throw new RangeError(`Ribbon strandCount must be a whole number from 1 to ${RIBBON_LIMITS.maxStrands}; found ${strandCount}.`);
  }
  if (!Number.isInteger(pointsPerStrand) || pointsPerStrand < 2 || pointsPerStrand > RIBBON_LIMITS.maxPointsPerStrand) {
    throw new RangeError(`Ribbon pointsPerStrand must be a whole number from 2 to ${RIBBON_LIMITS.maxPointsPerStrand}; found ${pointsPerStrand}.`);
  }
  if (!points || points.length !== strandCount * pointsPerStrand * 3) {
    throw new RangeError(`Ribbon points must hold ${strandCount * pointsPerStrand * 3} numbers (strands times points times 3); found ${points?.length}.`);
  }
}

/** Validate the look options: widths in metres, colours in linear 0 to 1. */
export function normalizeRibbonOptions(options = {}) {
  return {
    eye: options.eye,
    rootWidth: checkedRange(options.rootWidth ?? 0.0012, 'Ribbon rootWidth (m)', 1e-5, 0.05),
    tipWidth: checkedRange(options.tipWidth ?? 0.0002, 'Ribbon tipWidth (m)', 0, 0.05),
    rootColor: checkedColor(options.rootColor ?? [0.10, 0.06, 0.035], 'Ribbon rootColor'),
    tipColor: checkedColor(options.tipColor ?? [0.55, 0.36, 0.20], 'Ribbon tipColor'),
    colorVariation: checkedRange(options.colorVariation ?? 0.2, 'Ribbon colorVariation (0 to 1)', 0, 1),
    rootShade: checkedRange(options.rootShade ?? 0.35, 'Ribbon rootShade (brightness kept at the root, 0 to 1)', 0, 1),
  };
}

function strandShade(strand) {
  let state = Math.imul(strand + 1, 0x9e3779b1) >>> 0;
  state ^= state >>> 15;
  state = Math.imul(state, 0x85ebca6b) >>> 0;
  state ^= state >>> 13;
  return (state >>> 0) / 4294967296;
}

/**
 * Round the corners of polyline strands for drawing: every segment becomes `subdivisions` (1 to 8) pieces on a
 * Catmull-Rom curve through the points, so a strand simulated with few points draws as a smooth hair. Returns
 * `{ points, pointsPerStrand }`; the original points stay on the curve.
 */
export function smoothStrands(points, strandCount, pointsPerStrand, subdivisions = 2, out) {
  checkedLayout(points, strandCount, pointsPerStrand);
  if (!Number.isInteger(subdivisions) || subdivisions < 1 || subdivisions > 8) {
    throw new RangeError(`Strand subdivisions must be a whole number from 1 to 8; found ${subdivisions}.`);
  }
  const smoothCount = (pointsPerStrand - 1) * subdivisions + 1;
  const result = out && out.length === strandCount * smoothCount * 3 ? out : new Float32Array(strandCount * smoothCount * 3);
  for (let strand = 0; strand < strandCount; strand++) {
    const first = strand * pointsPerStrand;
    let cursor = strand * smoothCount * 3;
    for (let segment = 0; segment < pointsPerStrand - 1; segment++) {
      const before = (first + Math.max(segment - 1, 0)) * 3;
      const start = (first + segment) * 3;
      const end = (first + segment + 1) * 3;
      const after = (first + Math.min(segment + 2, pointsPerStrand - 1)) * 3;
      for (let piece = 0; piece < subdivisions; piece++) {
        const t = piece / subdivisions;
        const t2 = t * t;
        const t3 = t2 * t;
        for (let axis = 0; axis < 3; axis++) {
          result[cursor++] = 0.5 * (2 * points[start + axis]
            + (points[end + axis] - points[before + axis]) * t
            + (2 * points[before + axis] - 5 * points[start + axis] + 4 * points[end + axis] - points[after + axis]) * t2
            + (3 * points[start + axis] - points[before + axis] - 3 * points[end + axis] + points[after + axis]) * t3);
        }
      }
    }
    const tip = (first + pointsPerStrand - 1) * 3;
    result[cursor++] = points[tip];
    result[cursor++] = points[tip + 1];
    result[cursor] = points[tip + 2];
  }
  return { points: result, pointsPerStrand: smoothCount };
}

/** Triangle indices of the ribbons: two triangles per segment. They depend only on the layout, so build them once. */
export function ribbonIndices(strandCount, pointsPerStrand) {
  const segments = pointsPerStrand - 1;
  const vertexCount = strandCount * pointsPerStrand * 2;
  const indices = vertexCount > 65535 ? new Uint32Array(strandCount * segments * 6) : new Uint16Array(strandCount * segments * 6);
  let cursor = 0;
  for (let strand = 0; strand < strandCount; strand++) {
    for (let segment = 0; segment < segments; segment++) {
      const left = (strand * pointsPerStrand + segment) * 2;
      indices[cursor++] = left;
      indices[cursor++] = left + 1;
      indices[cursor++] = left + 2;
      indices[cursor++] = left + 1;
      indices[cursor++] = left + 3;
      indices[cursor++] = left + 2;
    }
  }
  return indices;
}

/** Root-to-tip colours of every ribbon vertex, with a per strand brightness change. They depend only on the layout and the look. */
export function ribbonColors(strandCount, pointsPerStrand, settings) {
  const colors = new Float32Array(strandCount * pointsPerStrand * 6);
  for (let strand = 0; strand < strandCount; strand++) {
    const brightness = 1 + settings.colorVariation * (strandShade(strand) * 2 - 1);
    for (let point = 0; point < pointsPerStrand; point++) {
      const along = point / (pointsPerStrand - 1);
      const blend = Math.pow(along, 0.7);
      const shade = settings.rootShade + (1 - settings.rootShade) * Math.sqrt(along);
      for (let axis = 0; axis < 3; axis++) {
        const value = Math.min(1, (settings.rootColor[axis] + (settings.tipColor[axis] - settings.rootColor[axis]) * blend) * brightness * shade);
        const offset = (strand * pointsPerStrand + point) * 6;
        colors[offset + axis] = value;
        colors[offset + 3 + axis] = value;
      }
    }
  }
  return colors;
}

/**
 * Build ribbon geometry for strands seen from `eye` ([x, y, z]): `points` is a flat array of strands x points x 3
 * (root first), as `readFur` returns. Returns `{ positions, normals, colors, indices }` for a part with
 * material tag `hair` and `doubleSided: true`. Pass the previous geometry as `reuse` to write into its arrays; the
 * result is still a new object, because the renderer uploads a geometry once per object and would keep drawing the
 * old strands.
 */
export function buildStrandRibbons(points, strandCount, pointsPerStrand, options = {}, reuse) {
  checkedLayout(points, strandCount, pointsPerStrand);
  const settings = normalizeRibbonOptions(options);
  if (!Array.isArray(settings.eye) || settings.eye.length !== 3 || !settings.eye.every(Number.isFinite)) {
    throw new RangeError('Ribbon eye must be the camera position [x, y, z]: ribbons turn to face it.');
  }
  const vertexCount = strandCount * pointsPerStrand * 2;
  if (vertexCount > RIBBON_LIMITS.maxVertices) throw new RangeError(`Ribbons of ${vertexCount} vertices pass the limit of ${RIBBON_LIMITS.maxVertices}; draw fewer strands or points.`);
  const geometry = reuse && reuse.positions?.length === vertexCount * 3 ? { ...reuse } : {
    positions: new Float32Array(vertexCount * 3),
    normals: new Float32Array(vertexCount * 3),
    colors: ribbonColors(strandCount, pointsPerStrand, settings),
    indices: ribbonIndices(strandCount, pointsPerStrand),
  };
  const { positions, normals } = geometry;
  const [eyeX, eyeY, eyeZ] = settings.eye;
  for (let strand = 0; strand < strandCount; strand++) {
    const first = strand * pointsPerStrand;
    for (let point = 0; point < pointsPerStrand; point++) {
      const index = (first + point) * 3;
      const before = (first + Math.max(point - 1, 0)) * 3;
      const after = (first + Math.min(point + 1, pointsPerStrand - 1)) * 3;
      let tangentX = points[after] - points[before];
      let tangentY = points[after + 1] - points[before + 1];
      let tangentZ = points[after + 2] - points[before + 2];
      const tangentLength = Math.hypot(tangentX, tangentY, tangentZ) || 1;
      tangentX /= tangentLength;
      tangentY /= tangentLength;
      tangentZ /= tangentLength;
      const viewX = eyeX - points[index];
      const viewY = eyeY - points[index + 1];
      const viewZ = eyeZ - points[index + 2];
      let sideX = tangentY * viewZ - tangentZ * viewY;
      let sideY = tangentZ * viewX - tangentX * viewZ;
      let sideZ = tangentX * viewY - tangentY * viewX;
      const along = point / (pointsPerStrand - 1);
      const halfWidth = (settings.rootWidth + (settings.tipWidth - settings.rootWidth) * along) / 2;
      const sideScale = halfWidth / (Math.hypot(sideX, sideY, sideZ) || 1);
      sideX *= sideScale;
      sideY *= sideScale;
      sideZ *= sideScale;
      const vertex = (first + point) * 6;
      positions[vertex] = points[index] - sideX;
      positions[vertex + 1] = points[index + 1] - sideY;
      positions[vertex + 2] = points[index + 2] - sideZ;
      positions[vertex + 3] = points[index] + sideX;
      positions[vertex + 4] = points[index + 1] + sideY;
      positions[vertex + 5] = points[index + 2] + sideZ;
      normals[vertex] = tangentX;
      normals[vertex + 1] = tangentY;
      normals[vertex + 2] = tangentZ;
      normals[vertex + 3] = tangentX;
      normals[vertex + 4] = tangentY;
      normals[vertex + 5] = tangentZ;
    }
  }
  return geometry;
}
