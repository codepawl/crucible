import { PAINT_LIMITS, strokeCoverage } from './paint-map.js';
import {
  blendChannel, expandSymmetry, readBlendMode, readStrokeProjection, readSymmetryAxes,
} from './paint-stroke-modes.js';
import { editField } from './mesh-edit-field.js';

// A brush stroke for a vertex_color edit (#3875): the points of one drag in the mesh's own space, a radius, a strength, a
// hardness, a linear color and optional blend, symmetry, projection and direction. A vertex within the radius takes the
// blended color in proportion to strength * falloff, and every other vertex keeps its color. The falloff, blend modes,
// mirror symmetry and projections match texture paint strokes so one brush behaves the same in both.

const BRUSH_FIELDS = ['points', 'radius', 'strength', 'hardness', 'color', 'blend', 'symmetry', 'projection', 'direction'];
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
  const fail = message => new TypeError(`Mesh edit ${index}: ${message}`);
  const normalized = {
    points: points.map(point => readNumbers(point, 3, index, 'brush.points', finiteNumber, coordinateLimits)),
    radius: finiteNumber(brush.radius, index, 'brush.radius', { minimum: 0, maximum: PAINT_LIMITS.maxRadius, exclusiveMinimum: true }),
    strength: finiteNumber(brush.strength ?? 1, index, 'brush.strength', { minimum: 0, maximum: 1 }),
    hardness: finiteNumber(brush.hardness ?? 0.5, index, 'brush.hardness', { minimum: 0, maximum: 1 }),
    color: readNumbers(brush.color, 3, index, 'brush.color', finiteNumber, { minimum: 0, maximum: 1 }),
  };
  if (brush.blend !== undefined) normalized.blend = readBlendMode(brush.blend, 'brush', fail);
  if (brush.symmetry !== undefined) normalized.symmetry = readSymmetryAxes(brush.symmetry, 'brush', fail);
  Object.assign(normalized, readStrokeProjection(brush, 'brush', fail));
  return normalized;
}

/** The share of the brush color a point takes, 0 outside the radius. */
export function brushWeight(brush, position, normal = null) {
  return strokeCoverage(brush, position, normal);
}

function faceNormalOf(mesh, face) {
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let corner = start; corner < end; corner++) {
    const current = mesh.cornerVertices[corner];
    const next = mesh.cornerVertices[corner + 1 < end ? corner + 1 : start];
    const cx = mesh.positions[current * 3];
    const cy = mesh.positions[current * 3 + 1];
    const cz = mesh.positions[current * 3 + 2];
    const vx = mesh.positions[next * 3];
    const vy = mesh.positions[next * 3 + 1];
    const vz = mesh.positions[next * 3 + 2];
    nx += (cy - vy) * (cz + vz);
    ny += (cz - vz) * (cx + vx);
    nz += (cx - vx) * (cy + vy);
  }
  const length = Math.hypot(nx, ny, nz);
  return length > 1e-12 ? [nx / length, ny / length, nz / length] : null;
}

function blendCornerColor(colors, offset, source, weight, mode) {
  for (let channel = 0; channel < 3; channel++) {
    const previous = colors[offset + channel];
    // Vertex colours have no alpha channel, so erasing restores the unpainted white default [1, 1, 1].
    const target = mode === 'erase' ? 1 : blendChannel(mode, previous, source[channel]);
    colors[offset + channel] = Math.min(1, Math.max(0, previous + (target - previous) * weight));
  }
}

/**
 * Blends the brush (and any mirrored symmetry copies) into the corner colors of `mesh` (a new Float32Array of three floats
 * per corner; white where the mesh had none). `faceMask`, when given, limits the faces painted. Returns the colors and how
 * many vertices the brush reached.
 */
export function paintBrushIntoColors(mesh, existingColors, brush, faceMask) {
  const colors = existingColors ? Float32Array.from(existingColors) : new Float32Array(mesh.cornerCount * 3).fill(1);
  const strokes = expandSymmetry(brush);
  const mode = brush.blend ?? 'normal';
  const projected = brush.projection === 'surface' || brush.projection === 'camera';
  const reached = new Set();
  for (const stroke of strokes) {
    const weightOfVertex = projected ? null : new Map();
    for (let face = 0; face < mesh.faceCount; face++) {
      if (faceMask && !faceMask[face]) continue;
      const normal = projected ? faceNormalOf(mesh, face) : null;
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
        const vertex = mesh.cornerVertices[corner];
        let weight;
        if (weightOfVertex) {
          if (!weightOfVertex.has(vertex)) {
            const position = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
            weightOfVertex.set(vertex, brushWeight(stroke, position));
          }
          weight = weightOfVertex.get(vertex);
        } else {
          const position = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
          weight = brushWeight(stroke, position, normal);
        }
        if (weight <= 0) continue;
        reached.add(vertex);
        blendCornerColor(colors, corner * 3, stroke.color, weight, mode);
      }
    }
  }
  return { colors, reachedVertices: reached.size };
}
