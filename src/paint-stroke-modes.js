// Optional stroke mode fields shared by texture paint and vertex paint (#3875). They are plain data on the stroke, so a
// stored stroke stays one stroke:
//   blend:      how the stroke's colour meets what is under it, one of PAINT_BLEND_MODES (normal when left out).
//   symmetry:   the axes of the part's own space the stroke is mirrored across when replayed, such as ["x"] or ["x", "z"].
//   projection: how coverage meets the surface: "3d" (capsule distance, default), "surface" (3D reach on front-facing
//               surfaces), or "camera" (projected along `direction` onto front-facing surfaces).
//   direction:  unit [x, y, z] vector pointing from the surface toward the brush/camera, required for "surface" and "camera".
// A stroke without them is read and drawn exactly as before.

export const PAINT_BLEND_MODES = Object.freeze(['normal', 'multiply', 'screen', 'overlay', 'add', 'subtract', 'darken', 'lighten', 'erase']);
export const PAINT_SYMMETRY_AXES = Object.freeze(['x', 'y', 'z']);
export const PAINT_PROJECTIONS = Object.freeze(['3d', 'surface', 'camera']);
const GRAZING_FADE_END = 0.25;

/** The blend mode name, or a TypeError (built by `fail`) that lists the modes to pass. */
export function readBlendMode(value, label, fail) {
  if (!PAINT_BLEND_MODES.includes(value)) {
    throw fail(`${label} blend must be one of ${PAINT_BLEND_MODES.join(', ')}, got ${JSON.stringify(String(value))}.`);
  }
  return value;
}

/** The mirror axes of a stroke as a list in x, y, z order with no repeats, or a TypeError saying what to pass. */
export function readSymmetryAxes(value, label, fail) {
  const valid = Array.isArray(value) && value.length >= 1 && value.every(axis => PAINT_SYMMETRY_AXES.includes(axis)) && new Set(value).size === value.length;
  if (!valid) {
    throw fail(`${label} symmetry must be a list of distinct axes from ${PAINT_SYMMETRY_AXES.join(', ')}, such as ["x"] or ["x","z"], got ${JSON.stringify(value)}.`);
  }
  return PAINT_SYMMETRY_AXES.filter(axis => value.includes(axis));
}

/** The projection mode name, or an error built by `fail` listing the modes to pass. */
export function readProjection(value, label, fail) {
  if (!PAINT_PROJECTIONS.includes(value)) {
    throw fail(`${label} projection must be one of ${PAINT_PROJECTIONS.join(', ')}, got ${JSON.stringify(String(value))}.`);
  }
  return value;
}

/** A non-zero [x, y, z] direction vector normalised to unit length, or an error built by `fail`. */
export function readDirection(value, label, fail) {
  const valid = Array.isArray(value) && value.length === 3 && value.every(component => typeof component === 'number' && Number.isFinite(component));
  if (!valid) {
    throw fail(`${label} direction must be a non-zero [x, y, z] vector, such as [0, 0, 1], got ${JSON.stringify(value)}.`);
  }
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length <= 1e-6) {
    throw fail(`${label} direction must be non-zero, such as [0, 0, 1], got ${JSON.stringify(value)}.`);
  }
  return [value[0] / length, value[1] / length, value[2] / length];
}

/** Validates optional projection and direction together so directional modes always carry a unit direction. */
export function readStrokeProjection(stroke, label, fail) {
  const projection = stroke.projection === undefined ? undefined : readProjection(stroke.projection, label, fail);
  const directional = projection === 'surface' || projection === 'camera';
  if (directional && stroke.direction === undefined) {
    throw fail(`${label} projection "${projection}" needs a non-zero direction [x, y, z], such as [0, 0, 1].`);
  }
  if (!directional && stroke.direction !== undefined) {
    throw fail(`${label} direction is only used when projection is "surface" or "camera".`);
  }
  const result = {};
  if (projection !== undefined) result.projection = projection;
  if (stroke.direction !== undefined) result.direction = readDirection(stroke.direction, label, fail);
  return result;
}

/** Smooth 0..1 facing factor for a surface normal against a projection direction; back-facing surfaces return 0. */
export function facingFactor(normal, direction) {
  if (!normal || !direction) return 1;
  const dot = normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2];
  if (dot <= 0) return 0;
  if (dot >= GRAZING_FADE_END) return 1;
  const step = dot / GRAZING_FADE_END;
  return step * step * (3 - 2 * step);
}

function mirrorVector(vector, axisIndexes) {
  return vector.map((coordinate, axis) => (axisIndexes.includes(axis) ? 0 - coordinate : coordinate));
}

function mirrored(stroke, axisIndexes) {
  const { symmetry: _symmetry, ...rest } = stroke;
  const points = stroke.points.map(point => mirrorVector(point, axisIndexes));
  // Mirror the projection direction across the same planes so mirrored strokes face their mirrored side.
  if (stroke.direction) {
    return { ...rest, points, direction: mirrorVector(stroke.direction, axisIndexes) };
  }
  return { ...rest, points };
}

function copyKey(stroke) {
  return stroke.direction ? JSON.stringify([stroke.points, stroke.direction]) : JSON.stringify(stroke.points);
}

/**
 * The strokes a stored stroke is replayed as: itself first, then one mirrored copy for every non-empty combination of its
 * symmetry axes (["x"] gives 2 strokes, ["x", "z"] gives 4, all three give 8), in a fixed order. A stroke without
 * symmetry gives `[stroke]` itself. Mirroring negates the coordinate on each chosen axis, so the mirror plane is 0 in the part's space.
 * A copy whose points (and direction, if projected) equal an earlier copy's is left out, so a stroke that lies on a mirror plane is not drawn twice.
 */
export function expandSymmetry(stroke) {
  const axes = stroke.symmetry;
  if (!axes?.length) return [stroke];
  const indexes = axes.map(axis => PAINT_SYMMETRY_AXES.indexOf(axis));
  const { symmetry: _symmetry, ...original } = stroke;
  const copies = [original];
  const seen = new Set([copyKey(original)]);
  for (let mask = 1; mask < 2 ** indexes.length; mask++) {
    const copy = mirrored(stroke, indexes.filter((_, position) => mask & (1 << position)));
    const key = copyKey(copy);
    if (seen.has(key)) continue;
    seen.add(key);
    copies.push(copy);
  }
  return copies;
}

/** Per-channel blend function shared across texture paint, flattening and vertex paint. */
export function blendChannel(mode, backdrop, source) {
  switch (mode) {
    case 'multiply': return backdrop * source;
    case 'screen': return backdrop + source - backdrop * source;
    case 'overlay': return backdrop <= 0.5 ? 2 * backdrop * source : 1 - 2 * (1 - backdrop) * (1 - source);
    case 'add': return Math.min(1, backdrop + source);
    case 'subtract': return Math.max(0, backdrop - source);
    case 'darken': return Math.min(backdrop, source);
    case 'lighten': return Math.max(backdrop, source);
    default: return source;
  }
}

/** One stroke of colour `color` (0 to 1 each) and coverage `sourceAlpha` laid over `backdrop` [r, g, b, a] in place. */
export function blendOver(backdrop, color, sourceAlpha, mode) {
  const backdropAlpha = backdrop[3];
  if (mode === 'erase') {
    backdrop[3] = backdropAlpha * (1 - sourceAlpha);
    return;
  }
  const resultAlpha = sourceAlpha + backdropAlpha * (1 - sourceAlpha);
  if (resultAlpha <= 0) return;
  for (let channel = 0; channel < 3; channel++) {
    const blended = blendChannel(mode, backdrop[channel], color[channel]);
    const mixedSource = (1 - backdropAlpha) * color[channel] + backdropAlpha * blended;
    backdrop[channel] = ((1 - sourceAlpha) * backdropAlpha * backdrop[channel] + sourceAlpha * mixedSource) / resultAlpha;
  }
  backdrop[3] = resultAlpha;
}
