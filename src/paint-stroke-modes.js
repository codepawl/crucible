// The two optional fields of a paint stroke (#3875). They are plain data on the stroke, so a stored stroke stays one stroke:
//   blend:    how the stroke's colour meets what is under it, one of PAINT_BLEND_MODES (normal when left out).
//   symmetry: the axes of the part's own space the stroke is mirrored across when it is replayed, such as ["x"] or ["x", "z"].
// A stroke without them is read and drawn exactly as before.

export const PAINT_BLEND_MODES = Object.freeze(['normal', 'multiply', 'screen', 'overlay', 'add', 'subtract', 'darken', 'lighten', 'erase']);
export const PAINT_SYMMETRY_AXES = Object.freeze(['x', 'y', 'z']);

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

function mirrored(stroke, axisIndexes) {
  const { symmetry: _symmetry, ...rest } = stroke;
  const points = stroke.points.map(point => point.map((coordinate, axis) => (axisIndexes.includes(axis) ? 0 - coordinate : coordinate)));
  return { ...rest, points };
}

/**
 * The strokes a stored stroke is replayed as: itself first, then one mirrored copy for every non-empty combination of its
 * symmetry axes (["x"] gives 2 strokes, ["x", "z"] gives 4, all three give 8), in a fixed order. A stroke without
 * symmetry gives `[stroke]` itself. Mirroring negates the coordinate on each chosen axis, so the mirror plane is 0 in the part's space.
 * A copy whose points equal an earlier copy's is left out, so a stroke that lies on a mirror plane is not drawn twice.
 */
export function expandSymmetry(stroke) {
  const axes = stroke.symmetry;
  if (!axes?.length) return [stroke];
  const indexes = axes.map(axis => PAINT_SYMMETRY_AXES.indexOf(axis));
  const { symmetry: _symmetry, ...original } = stroke;
  const copies = [original];
  const seenPoints = new Set([JSON.stringify(original.points)]);
  for (let mask = 1; mask < 2 ** indexes.length; mask++) {
    const copy = mirrored(stroke, indexes.filter((_, position) => mask & (1 << position)));
    const key = JSON.stringify(copy.points);
    if (seenPoints.has(key)) continue;
    seenPoints.add(key);
    copies.push(copy);
  }
  return copies;
}

function blendChannel(mode, backdrop, source) {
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
