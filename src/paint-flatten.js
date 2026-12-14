import { PAINT_LIMITS, readPaintStrokes, strokeCoverage } from './paint-map.js';
import { rasterizeUvTriangles } from './material-vertex-group-map.js';
import { expandSymmetry } from './paint-stroke-modes.js';

// Flattens a stored stroke list to an RGBA image in UV space on the CPU (#3875): no GPU, no canvas, no DOM. Texel centres,
// stroke reach and the fall-off are those of the `paint` node (paint-map.js), so the same strokes cover the same texels.
//
// Colour is sRGB, straight (not premultiplied), with alpha. For a stroke of colour Cs and alpha as (its coverage) over a
// backdrop of colour Cb and alpha ab, with B the blend function of the mode:
//   ar = as + ab (1 - as)
//   Cr = ((1 - as) ab Cb + as ((1 - ab) Cs + ab B(Cb, Cs))) / ar          (Cr = Cb when ar = 0)
// Per channel B is: normal Cs, multiply Cb Cs, screen Cb + Cs - Cb Cs, overlay (Cb <= 0.5: 2 Cb Cs, else 1 - 2 (1 - Cb)(1 - Cs)),
// add min(1, Cb + Cs), subtract max(0, Cb - Cs), darken min(Cb, Cs), lighten max(Cb, Cs). `erase` leaves the colour and
// only removes alpha: ar = ab (1 - as). Strokes apply in list order; a stroke's mirrored copies follow it.
// Texels that no triangle covers are filled from the nearest covered neighbours, as the other UV maps are.

export const FLATTEN_LIMITS = Object.freeze({ maxSide: 4096, maxStrokes: PAINT_LIMITS.maxStrokes, maxWork: PAINT_LIMITS.maxWork });
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CHANNELS = 4;

function flattenError(message) {
  return new TypeError(`flattenPaintStrokes: ${message}`);
}

function readSide(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > FLATTEN_LIMITS.maxSide) {
    throw flattenError(`${label} must be a whole number from 1 to ${FLATTEN_LIMITS.maxSide}, got ${JSON.stringify(value)}. Pass { width: 1024, height: 1024 }.`);
  }
  return value;
}

function readBase(base) {
  if (base === undefined) return [0, 0, 0, 0];
  if (typeof base === 'string' && HEX_COLOR.test(base)) {
    return [1, 3, 5].map(offset => parseInt(base.slice(offset, offset + 2), 16) / 255).concat(1);
  }
  const channels = Array.isArray(base) && (base.length === 3 || base.length === 4) && base.every(value => Number.isFinite(value) && value >= 0 && value <= 1);
  if (!channels) throw flattenError(`base must be a hex colour such as "#808080" or [r, g, b] or [r, g, b, a] with each from 0 to 1, got ${JSON.stringify(base)}.`);
  return [base[0], base[1], base[2], base[3] ?? 1];
}

function requireMesh(mesh) {
  const vertexCount = mesh?.positions?.length / 3;
  if (!mesh || !Number.isInteger(vertexCount) || vertexCount < 3 || !mesh.uvs || mesh.uvs.length !== vertexCount * 2) {
    throw flattenError('mesh must be { positions, uvs, indices? } with positions as x, y, z triples and uvs as u, v pairs for the same vertices. A mesh with no UVs needs unwrapUv or a uv_project edit first.');
  }
  if (mesh.indices && mesh.indices.length % 3 !== 0) throw flattenError('mesh indices must come in triangles (a multiple of 3 values).');
  return vertexCount;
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

function colorChannels(hex) {
  return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
}

function replayPlan(strokes) {
  return strokes.flatMap(expandSymmetry).map(stroke => ({ stroke, color: colorChannels(stroke.color), mode: stroke.blend ?? 'normal' }));
}

function texelAt(plan, base, point) {
  const texel = base.slice();
  for (const { stroke, color, mode } of plan) {
    const coverage = strokeCoverage(stroke, point);
    if (coverage > 0) blendOver(texel, color, coverage, mode);
  }
  return texel;
}

/**
 * The strokes of a `paint` node (or a stroke list stored anywhere) drawn into `{ width, height, data }`, RGBA bytes in
 * sRGB with straight alpha, row 0 at v = 0. `mesh` is `{ positions, uvs, indices? }`. Options: `width` and `height` (the
 * same whole number, 1 to 4096), `base` (a hex colour or [r, g, b, a] 0 to 1 under the strokes, transparent by default).
 * Strokes live in the part's own space, so `space: "world"` is not applied. The same input gives the same bytes.
 * Against the Studio's `paint` node: the coverage, reach and fall-off are the same. The node draws every stroke "over"
 * and keeps unpainted texels black through its layer (edge 0.5), while this draws each stroke's `blend` over `base`, so
 * they match for normal strokes at full strength on an opaque base and differ in the soft edge of a stroke.
 */
export function flattenPaintStrokes(mesh, strokes, options = {}) {
  const { width, height, base, ...unknown } = options;
  const unknownNames = Object.keys(unknown);
  if (unknownNames.length > 0) throw flattenError(`options does not take ${unknownNames.map(name => JSON.stringify(name)).join(', ')}; pass width, height and base.`);
  const side = readSide(width, 'width');
  if (readSide(height, 'height') !== side) throw flattenError(`width and height must be equal (the UV image is square), got ${width} and ${height}.`);
  const vertexCount = requireMesh(mesh);
  const baseColor = readBase(base);
  const plan = replayPlan(readPaintStrokes(strokes));
  const work = side * side * plan.length;
  if (work > FLATTEN_LIMITS.maxWork) {
    throw flattenError(`${plan.length} strokes (mirrored copies count) over ${side} by ${side} texels is ${work} steps, more than ${FLATTEN_LIMITS.maxWork}. Use a smaller image, fewer strokes or fewer symmetry axes.`);
  }
  const positions = mesh.positions;
  const results = [];
  const point = [0, 0, 0];
  const passes = [0, 1, 2, 3].map(channel => {
    let call = 0;
    return rasterizeUvTriangles(mesh, side, vertexCount, (corners, weightA, weightB, weightC) => {
      if (channel === 0) {
        for (let axis = 0; axis < 3; axis++) {
          point[axis] = weightA * positions[corners[0] * 3 + axis] + weightB * positions[corners[1] * 3 + axis] + weightC * positions[corners[2] * 3 + axis];
        }
        results.push(texelAt(plan, baseColor, point));
      }
      return results[call++][channel];
    });
  });
  const data = new Uint8ClampedArray(side * side * CHANNELS);
  for (let pixel = 0; pixel < side * side; pixel++) {
    for (let channel = 0; channel < CHANNELS; channel++) data[pixel * CHANNELS + channel] = passes[channel].data[pixel * 4];
  }
  return Object.freeze({ width: side, height: side, data });
}

export { PAINT_BLEND_MODES, PAINT_SYMMETRY_AXES } from './paint-stroke-modes.js';
