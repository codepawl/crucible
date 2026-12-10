import { PAINT_LIMITS, strokeCoverage } from './paint-map.js';
import { editField } from './mesh-edit-field.js';

// A brush stroke for a vertex_color edit (#3875): the points of one drag in the mesh's own space, a radius, a strength, a
// hardness and a linear color. A vertex within the radius of the drag path takes the color in proportion to
// strength * falloff, and every other vertex keeps its color. The falloff is the one texture paint strokes use (full up to
// the hardness, then a smooth fade to 0 at the radius), so one brush looks the same in both.

const BRUSH_FIELDS = ['points', 'radius', 'strength', 'hardness', 'color'];
const BRUSH_EXAMPLE = '{ "points": [[0, 1, 0], [0.5, 1, 0]], "radius": 0.3, "strength": 0.8, "hardness": 0.5, "color": [1, 0.2, 0] }';

function readNumbers(value, count, index, label, finiteNumber, limits) {
  if (!Array.isArray(value) || value.length !== count) throw editField(index, label, value, `an array of ${count} numbers, such as ${BRUSH_EXAMPLE}`);
  return value.map(entry => finiteNumber(entry, index, label, limits));
}

/** Validates the `brush` of a vertex_color edit and returns it with its defaults filled in (hardness 0.5). */
export function normalizeVertexBrush(brush, index, finiteNumber) {
  if (!brush || typeof brush !== 'object' || Array.isArray(brush)) throw editField(index, 'brush', brush, `an object such as ${BRUSH_EXAMPLE}`);
  for (const key of Object.keys(brush)) {
    if (!BRUSH_FIELDS.includes(key)) throw editField(index, `brush.${key}`, brush[key], `one of the brush fields ${BRUSH_FIELDS.join(', ')}; remove "${key}"`);
  }
  const { points } = brush;
  if (!Array.isArray(points) || points.length < 1 || points.length > PAINT_LIMITS.maxPoints) {
    throw editField(index, 'brush.points', points, `a list of 1 to ${PAINT_LIMITS.maxPoints} [x, y, z] positions, such as ${BRUSH_EXAMPLE}`);
  }
  const coordinateLimits = { minimum: -PAINT_LIMITS.maxCoordinate, maximum: PAINT_LIMITS.maxCoordinate };
  return {
    points: points.map(point => readNumbers(point, 3, index, 'brush.points', finiteNumber, coordinateLimits)),
    radius: finiteNumber(brush.radius, index, 'brush.radius', { minimum: 0, maximum: PAINT_LIMITS.maxRadius, exclusiveMinimum: true }),
    strength: finiteNumber(brush.strength ?? 1, index, 'brush.strength', { minimum: 0, maximum: 1 }),
    hardness: finiteNumber(brush.hardness ?? 0.5, index, 'brush.hardness', { minimum: 0, maximum: 1 }),
    color: readNumbers(brush.color, 3, index, 'brush.color', finiteNumber, { minimum: 0, maximum: 1 }),
  };
}

/** The share of the brush color a point takes, 0 outside the radius. */
export function brushWeight(brush, position) {
  return strokeCoverage(brush, position);
}

/**
 * Blends the brush into the corner colors of `mesh` (a new Float32Array of three floats per corner; white where the mesh had
 * none). `faceMask`, when given, limits the faces painted. Returns the colors and how many vertices the brush reached.
 */
export function paintBrushIntoColors(mesh, existingColors, brush, faceMask) {
  const colors = existingColors ? Float32Array.from(existingColors) : new Float32Array(mesh.cornerCount * 3).fill(1);
  const weightOfVertex = new Map();
  for (let face = 0; face < mesh.faceCount; face++) {
    if (faceMask && !faceMask[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (!weightOfVertex.has(vertex)) {
        const position = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
        weightOfVertex.set(vertex, brushWeight(brush, position));
      }
      const weight = weightOfVertex.get(vertex);
      if (weight <= 0) continue;
      for (let channel = 0; channel < 3; channel++) {
        const previous = colors[corner * 3 + channel];
        colors[corner * 3 + channel] = previous + (brush.color[channel] - previous) * weight;
      }
    }
  }
  let reached = 0;
  for (const weight of weightOfVertex.values()) if (weight > 0) reached++;
  return { colors, reachedVertices: reached };
}
