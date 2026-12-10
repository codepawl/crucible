// Text on a curve: every glyph keeps its shape and is moved as one rigid piece to its arc-length position on the curve and turned to the
// curve's direction there. The baseline of the text lies on the curve and the letters stand to the left of the direction of travel.
import { CURVE_TEXT_LIMITS } from './curve-text-limits.js';
import { TEXT_LAYOUT_LIMITS, checkedLayoutOptions, layoutWithOptions } from './text-layout.js';

export const CURVE_OVERFLOW_CHOICES = Object.freeze(['error', 'truncate']);

const MINIMUM_CURVE_LENGTH = 1e-9;
const FIT_TOLERANCE = 1e-9;

/** Checks `curve`: `{ points: [[x, y, z?], ...], closed? }` or a bare list of points. Returns the points as [x, y, z] with cumulative lengths. */
export function checkedTextCurve(curve) {
  const record = Array.isArray(curve) ? { points: curve } : curve;
  if (!record || typeof record !== 'object' || !Array.isArray(record.points)) throw new TypeError('curve must be { "points": [[x, y], ...], "closed": false } or a list of points.');
  const { points, closed = false } = record;
  if (typeof closed !== 'boolean') throw new TypeError('curve.closed must be true or false.');
  if (points.length < 2 || points.length > CURVE_TEXT_LIMITS.maxCurvePoints) throw new RangeError(`curve.points needs 2 to ${CURVE_TEXT_LIMITS.maxCurvePoints} points, got ${points.length}.`);
  const full = points.map((point, index) => {
    const valid = Array.isArray(point) && (point.length === 2 || point.length === 3) && point.every(Number.isFinite);
    if (!valid) throw new TypeError(`curve.points[${index}] must be [x, y] or [x, y, z] with finite numbers.`);
    return [point[0], point[1], point[2] ?? 0];
  });
  const loop = closed ? [...full, full[0]] : full;
  const lengths = [0];
  for (let index = 1; index < loop.length; index++) lengths.push(lengths[index - 1] + Math.hypot(loop[index][0] - loop[index - 1][0], loop[index][1] - loop[index - 1][1], loop[index][2] - loop[index - 1][2]));
  const total = lengths[lengths.length - 1];
  if (!(total > MINIMUM_CURVE_LENGTH)) throw new RangeError('curve has no length: pass points that are not all the same.');
  return { loop, lengths, total, closed };
}

function pointAtArc(curve, arc) {
  const { loop, lengths, total, closed } = curve;
  const wrapped = closed ? ((arc % total) + total) % total : Math.min(total, Math.max(0, arc));
  let low = 0;
  let high = lengths.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (lengths[middle] <= wrapped) low = middle;
    else high = middle;
  }
  const span = lengths[high] - lengths[low];
  const fraction = span < MINIMUM_CURVE_LENGTH ? 0 : (wrapped - lengths[low]) / span;
  return [0, 1, 2].map(axis => loop[low][axis] + (loop[high][axis] - loop[low][axis]) * fraction);
}

function frameFor(curve, centreArc, advance, localY, depth) {
  const reach = Math.max(advance / 2, curve.total * 1e-6);
  const before = pointAtArc(curve, centreArc - reach);
  const after = pointAtArc(curve, centreArc + reach);
  const centre = pointAtArc(curve, centreArc);
  const length = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1;
  const cos = (after[0] - before[0]) / length;
  const sin = (after[1] - before[1]) / length;
  return { origin: centre, cos, sin, localX: -advance / 2, localY, localZ: -depth / 2 };
}

// Where the row starts along the curve: the text's anchor x = 0 is the start, the middle or the end of the curve.
function anchorArc(align, total) {
  if (align === 'center') return total / 2;
  return align === 'right' ? total : 0;
}

// Justify on a curve stretches the spaces by hand because a lone row counts as the last row of its paragraph, which justify leaves alone.
function layoutOnce(line, glyphContext, options) {
  const align = options.align === 'justify' ? 'left' : options.align;
  const layoutOptions = checkedLayoutOptions({ ...options, align, letterSpacing: options.letterSpacing ?? 0 });
  const arranged = layoutWithOptions([line], glyphContext, layoutOptions);
  // The flat layout widens its rows by the word spacing but leaves the glyphs where they were, so the spaces are spread here.
  const extraPerSpace = layoutOptions.wordSpacing * glyphContext.size;
  let spacesBefore = 0;
  for (const placement of arranged.placements) {
    placement.x += extraPerSpace * spacesBefore;
    if (placement.character === ' ') spacesBefore += 1;
  }
  return arranged;
}

function fits(arranged, curve) {
  return arranged.rows[0].width <= curve.total + FIT_TOLERANCE;
}

function justified(line, arranged, glyphContext, options, curve) {
  const gaps = (line.trim().match(/ +/g) ?? []).length;
  const room = curve.total - arranged.rows[0].width;
  if (options.align !== 'justify' || gaps === 0 || room <= 0) return arranged;
  const extraEms = Math.min(room / gaps / glyphContext.size, TEXT_LAYOUT_LIMITS.wordSpacing[1] - (options.wordSpacing ?? 0));
  const stretched = layoutOnce(line, glyphContext, { ...options, wordSpacing: (options.wordSpacing ?? 0) + extraEms });
  stretched.rows[0].justified = true;
  return stretched;
}

function withoutLastCharacter(text) {
  return [...text].slice(0, -1).join('');
}

/**
 * Lays one line of text out along `curve`. Returns `{ placements, rows, overlongWords, glyphs, truncated }` where each placement has a `frame`
 * for `placedOnFrame` and `glyphs` lists `{ character, arcLength, position, angle }` for the centre of every glyph advance.
 * Text longer than the curve throws unless `overflow` is `truncate`, which keeps the leading characters that fit.
 */
export function layoutOnCurve(content, glyphContext, { curve, overflow = 'error', depth, ...options }) {
  if (!CURVE_OVERFLOW_CHOICES.includes(overflow)) throw new RangeError(`curveOverflow must be one of ${CURVE_OVERFLOW_CHOICES.join(', ')}, got ${JSON.stringify(overflow)}.`);
  if (content.includes('\n')) throw new RangeError('Text on a curve is one line: remove the line breaks or build one text per line.');
  if (options.boxWidth !== undefined) throw new RangeError('boxWidth cannot be combined with curve: the curve length is the box. Use align "justify" to fill it.');
  let shown = content;
  let arranged = layoutOnce(shown, glyphContext, options);
  while (!fits(arranged, curve)) {
    const needed = arranged.rows[0].width;
    if (overflow === 'error') {
      throw new RangeError(`The text is ${needed.toFixed(4)} long but the curve is ${curve.total.toFixed(4)}. Shorten the text, lower size or letterSpacing, lengthen the curve, or pass curveOverflow: "truncate".`);
    }
    shown = withoutLastCharacter(shown);
    if (shown.length === 0) throw new RangeError(`Not even the first character fits a curve of length ${curve.total.toFixed(4)}. Lengthen the curve or lower size.`);
    arranged = layoutOnce(shown, glyphContext, options);
  }
  arranged = justified(shown, arranged, glyphContext, options, curve);
  const start = anchorArc(options.align, curve.total);
  const glyphs = [];
  let previousFrame = null;
  const placements = arranged.placements.map(placement => {
    const advance = placement.record[0] * glyphContext.factor;
    const isMark = /^\p{M}$/u.test(placement.character) && previousFrame !== null;
    const frame = isMark ? previousFrame : frameFor(curve, start + placement.x + advance / 2, advance, placement.y, depth);
    previousFrame = frame;
    glyphs.push({ character: placement.character, arcLength: start + placement.x + advance / 2, position: frame.origin, angle: Math.atan2(frame.sin, frame.cos) });
    return { ...placement, frame };
  });
  return { placements, rows: arranged.rows, overlongWords: arranged.overlongWords, glyphs, truncated: shown === content ? null : shown };
}

/** The glyph mesh moved to its frame: turned about +Z by the frame's direction, normals turned with it. */
export function placedOnFrame(mesh, { origin, cos, sin, localX, localY, localZ }) {
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  for (let index = 0; index < positions.length; index += 3) {
    const x = mesh.positions[index] + localX;
    const y = mesh.positions[index + 1] + localY;
    positions[index] = origin[0] + cos * x - sin * y;
    positions[index + 1] = origin[1] + sin * x + cos * y;
    positions[index + 2] = origin[2] + mesh.positions[index + 2] + localZ;
    normals[index] = cos * mesh.normals[index] - sin * mesh.normals[index + 1];
    normals[index + 1] = sin * mesh.normals[index] + cos * mesh.normals[index + 1];
    normals[index + 2] = mesh.normals[index + 2];
  }
  return { positions, normals, uvs: mesh.uvs, indices: mesh.indices };
}
