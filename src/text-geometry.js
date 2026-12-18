// 3D text: glyph outlines from a font table, flattened to polygons and extruded. The default font is DejaVu Sans:
// printable ASCII, Latin-1, Latin Extended-A, every Vietnamese letter and the dong sign. This module loads on demand because its font data is the heaviest part of the engine.
import { extrude } from './modeling.js';
import { DEFAULT_FONT_DATA } from './font-default.js';
import { EXTENDED_FONT_DATA } from './font-latin-extended.js';
import { expandExtendedGlyphs } from './font-compose.js';
import { CURVE_TEXT_LIMITS } from './curve-text-limits.js';
import { HORIZONTAL_ALIGNMENTS, checkedLayoutOptions, layoutWithOptions } from './text-layout.js';
import { bevelledExtrusion, checkedBevel, validBevelDepth } from './text-bevel.js';
import { checkedTextCurve, layoutOnCurve, placedOnFrame } from './text-on-curve.js';
import { checkedSlant, shearedGlyph } from './text-shear.js';

export const DEFAULT_FONT_NAME = 'default';
const MAX_TEXT_CHARACTERS = CURVE_TEXT_LIMITS.maxTextCharacters;
const MAX_TEXT_LINES = CURVE_TEXT_LIMITS.maxTextLines;
const MAX_GLYPHS_PER_FONT = 2048;
const MAX_POINTS_PER_CONTOUR = 2048;
const MAX_POINTS_PER_FONT = 400_000;
const LINE_HEIGHT_EMS = 1.2;
const ALIGNMENTS = ['left', 'center', 'right'];

const fonts = new Map();
let fontFileResolver = null;

function resolvedFontFile(option, content) {
  if (!fontFileResolver) throw new Error('font.file needs src/font-file.js: import it, then call registerFontFile.');
  return fontFileResolver.fontTable(option, content, validateGlyph);
}

/** font-file.js installs `{ fontTable(option, content, checkGlyph) }` here when it loads, so a bundle without font files does not carry the parser. */
export function registerFontFileResolver(api) {
  fontFileResolver = api;
}

function checkNumber(value, name) {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be a finite number.`);
}

function validateGlyph(character, record) {
  if (!Array.isArray(record) || record.length < 1 || record.length > 65) throw new TypeError(`Glyph ${JSON.stringify(character)} must be [advance, contour...] with up to 64 contours.`);
  checkNumber(record[0], 'advance');
  let points = 0;
  for (const contour of record.slice(1)) {
    if (!Array.isArray(contour) || contour.length % 3 !== 0 || contour.length < 9 || contour.length > MAX_POINTS_PER_CONTOUR * 3) {
      throw new RangeError(`A contour of ${JSON.stringify(character)} needs 3 to ${MAX_POINTS_PER_CONTOUR} points as x, y, onCurve.`);
    }
    contour.forEach((value, index) => {
      checkNumber(value, 'contour value');
      if (index % 3 === 2 && value !== 0 && value !== 1) throw new TypeError('A contour onCurve flag must be 0 or 1.');
    });
    points += contour.length / 3;
  }
  if (points > CURVE_TEXT_LIMITS.maxPointsPerGlyph) throw new RangeError(`Glyph ${JSON.stringify(character)} has ${points} outline points; the limit is ${CURVE_TEXT_LIMITS.maxPointsPerGlyph}.`);
  return points;
}

/** Add a font table (see scripts/build-font.py for how to make one from a TrueType file) under a name recipes can use. */
export function registerFont(name, data) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/.test(name)) throw new TypeError('A font name is 1 to 48 letters, digits, spaces, dots, dashes or underscores.');
  if (!data || typeof data !== 'object' || !data.glyphs || typeof data.glyphs !== 'object') throw new TypeError('A font table needs unitsPerEm, ascender, descender and glyphs.');
  if (!Number.isInteger(data.unitsPerEm) || data.unitsPerEm < 16 || data.unitsPerEm > 16384) throw new RangeError('unitsPerEm must be an integer from 16 to 16384.');
  checkNumber(data.ascender, 'ascender');
  checkNumber(data.descender, 'descender');
  const characters = Object.keys(data.glyphs);
  if (characters.length === 0 || characters.length > MAX_GLYPHS_PER_FONT) throw new RangeError(`A font holds 1 to ${MAX_GLYPHS_PER_FONT} glyphs.`);
  let points = 0;
  for (const character of characters) {
    if ([...character].length !== 1) throw new TypeError('Each glyph key must be one character.');
    points += validateGlyph(character, data.glyphs[character]);
  }
  if (points > MAX_POINTS_PER_FONT) throw new RangeError(`A font holds at most ${MAX_POINTS_PER_FONT} outline points.`);
  const glyphs = {};
  for (const character of characters) {
    const record = data.glyphs[character];
    glyphs[character] = [record[0], ...record.slice(1).map(contour => [...contour])];
  }
  fonts.set(name, { unitsPerEm: data.unitsPerEm, ascender: data.ascender, descender: data.descender, glyphs });
}

const EXTENDED_GLYPHS = expandExtendedGlyphs(DEFAULT_FONT_DATA.glyphs, EXTENDED_FONT_DATA);
/** The default font with the Latin extensions and Vietnamese letters merged in: the table 3D text and text panels both read. */
export const DEFAULT_FONT_WITH_EXTENSIONS = Object.freeze({ ...DEFAULT_FONT_DATA, glyphs: { ...DEFAULT_FONT_DATA.glyphs, ...EXTENDED_GLYPHS.glyphs } });
registerFont(DEFAULT_FONT_NAME, DEFAULT_FONT_WITH_EXTENSIONS);

export const SUPPORTED_CHARACTER_RANGES = 'printable ASCII (space to ~), Latin-1 (U+00A0 to U+00FF), Latin Extended-A (U+0100 to U+017F), Vietnamese (U+01A0, U+01A1, U+01AF, U+01B0, U+1EA0 to U+1EF9) and the dong sign (U+20AB)';

function midpoint(first, second) {
  return [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2, 1];
}

// TrueType stores quadratic curves whose on-curve points may be left out between two off-curve points.
function withImpliedPoints(flat) {
  const points = [];
  for (let index = 0; index < flat.length; index += 3) points.push([flat[index], flat[index + 1], flat[index + 2]]);
  const expanded = [];
  points.forEach((point, index) => {
    expanded.push(point);
    const next = points[(index + 1) % points.length];
    if (!point[2] && !next[2]) expanded.push(midpoint(point, next));
  });
  const start = expanded.findIndex(point => point[2]);
  if (start < 0) throw new RangeError('A contour has no on-curve point.');
  return [...expanded.slice(start), ...expanded.slice(0, start)];
}

/** Polygon for one contour, `curveSegments` straight pieces per quadratic curve, in font units. */
export function flattenContour(flat, curveSegments) {
  const points = withImpliedPoints(flat);
  const polygon = [[points[0][0], points[0][1]]];
  let index = 1;
  while (index <= points.length) {
    const current = points[index - 1];
    const next = points[index % points.length];
    if (next[2]) {
      polygon.push([next[0], next[1]]);
      index += 1;
      continue;
    }
    const end = points[(index + 1) % points.length];
    for (let step = 1; step <= curveSegments; step++) {
      const t = step / curveSegments;
      const remainder = 1 - t;
      polygon.push([
        remainder * remainder * current[0] + 2 * remainder * t * next[0] + t * t * end[0],
        remainder * remainder * current[1] + 2 * remainder * t * next[1] + t * t * end[1],
      ]);
    }
    index += 2;
  }
  polygon.pop();
  return polygon;
}

function insideRing(point, ring) {
  let result = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const a = ring[index];
    const b = ring[previous];
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
  }
  return result;
}

function withoutRepeats(ring) {
  const kept = ring.filter((point, index) => {
    const next = ring[(index + 1) % ring.length];
    return point[0] !== next[0] || point[1] !== next[1];
  });
  return kept;
}

/** Splits a glyph's rings into outlines with their holes: a ring inside an odd number of others is a hole. */
export function groupRings(rings) {
  const depths = rings.map((ring, index) => rings.filter((other, otherIndex) => otherIndex !== index && insideRing(ring[0], other)).length);
  const outlines = [];
  rings.forEach((ring, index) => {
    if (depths[index] % 2 === 0) outlines.push({ contour: ring, holes: [], index });
  });
  const orphans = [];
  rings.forEach((ring, index) => {
    if (depths[index] % 2 === 0) return;
    const containing = outlines.filter(outline => insideRing(ring[0], outline.contour));
    // Overlapping contours can each start inside the other and look nested in an odd number of rings with no outline
    // around them: such a ring is drawn as its own outline instead of a hole.
    if (containing.length === 0) orphans.push({ contour: ring, holes: [], index });
    else containing.reduce((best, outline) => (depths[outline.index] > depths[best.index] ? outline : best)).holes.push(ring);
  });
  return [...outlines, ...orphans];
}

function splitByCounts(rings, counts) {
  const groups = [];
  let start = 0;
  for (const count of counts) {
    groups.push(rings.slice(start, start + count));
    start += count;
  }
  return groups;
}

function glyphGroups(record, unitsPerEm, { size, curveSegments }, partContourCounts) {
  const factor = size / unitsPerEm;
  const rings = record.slice(1).map(contour => withoutRepeats(flattenContour(contour, curveSegments).map(([x, y]) => [x * factor, y * factor])));
  const groups = partContourCounts ? splitByCounts(rings, partContourCounts) : [rings];
  return groups.flatMap(group => groupRings(group));
}

function glyphMesh(record, unitsPerEm, { depth, maxVertices, bevel, ...shape }, partContourCounts) {
  const outlines = glyphGroups(record, unitsPerEm, shape, partContourCounts);
  return outlines.map(({ contour, holes }) => (bevel ? bevelledExtrusion(contour, holes, { depth, bevel, maxVertices }) : extrude(contour, { holes, depth, maxVertices })));
}

// One rim width for the whole text: the largest requested/2^k that every distinct glyph can take.
function commonBevelDepth(placements, bevel, context, fontName, unitsPerEm) {
  let smallest = bevel.depth;
  const seen = new Set();
  for (const { character, record } of placements) {
    if (seen.has(character)) continue;
    seen.add(character);
    const partContourCounts = fontName === DEFAULT_FONT_NAME ? EXTENDED_GLYPHS.partContourCounts[character] : undefined;
    smallest = Math.min(smallest, validBevelDepth(glyphGroups(record, unitsPerEm, context, partContourCounts), bevel.depth, character));
  }
  return smallest;
}

function translated(mesh, offsetX, offsetY, offsetZ) {
  const positions = Float32Array.from(mesh.positions);
  for (let index = 0; index < positions.length; index += 3) {
    positions[index] += offsetX;
    positions[index + 1] += offsetY;
    positions[index + 2] += offsetZ;
  }
  return { positions, normals: mesh.normals, uvs: mesh.uvs, indices: mesh.indices };
}

function merged(meshes) {
  const vertexCount = meshes.reduce((total, mesh) => total + mesh.positions.length / 3, 0);
  const indexCount = meshes.reduce((total, mesh) => total + mesh.indices.length, 0);
  const result = {
    positions: new Float32Array(vertexCount * 3), normals: new Float32Array(vertexCount * 3),
    uvs: new Float32Array(vertexCount * 2), indices: new Uint32Array(indexCount),
  };
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const mesh of meshes) {
    result.positions.set(mesh.positions, vertexOffset * 3);
    result.normals.set(mesh.normals, vertexOffset * 3);
    result.uvs.set(mesh.uvs, vertexOffset * 2);
    mesh.indices.forEach((vertex, index) => {
      result.indices[indexOffset + index] = vertex + vertexOffset;
    });
    vertexOffset += mesh.positions.length / 3;
    indexOffset += mesh.indices.length;
  }
  return result;
}

function glyphRecord(font, fontName, character) {
  const record = Object.hasOwn(font.glyphs, character) ? font.glyphs[character] : undefined;
  if (!record) throw new RangeError(`Font ${JSON.stringify(fontName)} has no glyph for ${JSON.stringify(character)}. The bundled font covers ${SUPPORTED_CHARACTER_RANGES}; use those characters.`);
  return record;
}

function lineWidth(line, font, fontName, factor) {
  let width = 0;
  for (const character of line) width += glyphRecord(font, fontName, character)[0] * factor;
  return width;
}

/** Checks the options every text builder shares and returns the font, its lines and the scale from font units to scene units. */
export function checkedTextInput(content, { size, depth, fontName, align, curveSegments, allowJustify = false, fontTable }) {
  if (typeof content !== 'string' || content.length === 0 || [...content].length > MAX_TEXT_CHARACTERS) throw new RangeError(`text needs 1 to ${MAX_TEXT_CHARACTERS} characters.`);
  checkNumber(size, 'size');
  checkNumber(depth, 'depth');
  if (size <= 0 || depth <= 0) throw new RangeError('size and depth must be positive.');
  if (!Number.isInteger(curveSegments) || curveSegments < 1 || curveSegments > 16) throw new RangeError('curveSegments must be an integer from 1 to 16.');
  const alignments = allowJustify ? HORIZONTAL_ALIGNMENTS : ALIGNMENTS;
  if (!alignments.includes(align)) throw new RangeError(`align must be one of ${alignments.join(', ')}, got ${JSON.stringify(align)}.`);
  const font = fontTable ?? fonts.get(fontName);
  if (!font) throw new RangeError(`Unknown font ${JSON.stringify(fontName)}. Known fonts: ${[...fonts.keys()].join(', ')}.`);
  const lines = content.normalize('NFC').split('\n');
  if (lines.length > MAX_TEXT_LINES) throw new RangeError(`text has at most ${MAX_TEXT_LINES} lines.`);
  return { font, lines, factor: size / font.unitsPerEm };
}

/** Where every character of every line starts: x along the baseline of its line, y the baseline. The one layout `text` and `splitText` share. */
export function layoutGlyphs(lines, font, fontName, factor, align, size) {
  const placements = [];
  lines.forEach((line, lineIndex) => {
    const width = lineWidth(line, font, fontName, factor);
    let cursor = align === 'center' ? -width / 2 : align === 'right' ? -width : 0;
    const baseline = -lineIndex * LINE_HEIGHT_EMS * size;
    for (const character of line) {
      const record = glyphRecord(font, fontName, character);
      placements.push({ character, record, lineIndex, x: cursor, y: baseline });
      cursor += record[0] * factor;
    }
  });
  return placements;
}

/**
 * Text in the XY plane, its first baseline on y = 0, reading along +X and facing +Z, centred through its depth.
 * Lines split at "\n". Every printable character must exist in the font. The optional layout options (`letterSpacing`,
 * `wordSpacing`, `lineSpacing`, `align: 'justify' | 'flush'`, `verticalAlign`, `boxWidth`, `kerning`) are in src/text-layout.js, and `slant`
 * (italic-like shear, src/text-shear.js) changes only the glyph shapes; the result carries a
 * non-enumerable `layout` with `rows` and `overlongWords` when any of them is given.
 */
export function text(content, { size = 1, depth = 0.2, font: fontOption = DEFAULT_FONT_NAME, align = 'left', curveSegments = 4, maxVertices = 250_000, bevel: bevelOption, curve: curveOption, curveOverflow, slant: slantOption, ...layoutOptions } = {}) {
  const fromFile = fontOption !== null && typeof fontOption === 'object' ? resolvedFontFile(fontOption, content) : null;
  const fontName = fromFile ? fromFile.label : fontOption;
  const { font, lines, factor } = checkedTextInput(content, { size, depth, fontName, align, curveSegments, allowJustify: true, fontTable: fromFile?.table });
  const bevel = checkedBevel(bevelOption, depth);
  if (curveOption === undefined && curveOverflow !== undefined) throw new RangeError('curveOverflow needs a curve: pass curve: { points: [[x, y], ...] } or drop curveOverflow.');
  const glyphContext = { glyphOf: character => glyphRecord(font, fontName, character), factor, size, font };
  const slant = checkedSlant(slantOption);
  const curve = curveOption === undefined ? null : checkedTextCurve(curveOption);
  if (curve && (slant !== 0 || align === 'flush')) throw new RangeError('slant and align "flush" cannot be combined with curve. Drop them, or use align "justify" to fill the curve.');
  const layout = curve ? {} : checkedLayoutOptions({ ...layoutOptions, align });
  let arranged;
  if (curve) arranged = layoutOnCurve(lines.join('\n'), glyphContext, { ...layoutOptions, align, curve, overflow: curveOverflow, depth });
  else arranged = layout ? layoutWithOptions(lines, glyphContext, layout) : { placements: layoutGlyphs(lines, font, fontName, factor, align, size) };
  const cache = new Map();
  const appliedDepth = bevel ? commonBevelDepth(arranged.placements, bevel, { size, curveSegments }, fontName, font.unitsPerEm) : 0;
  const applied = bevel && { depth: appliedDepth, segments: bevel.segments };
  const meshes = [];
  let vertexCount = 0;
  for (const { character, record, x, y, frame } of arranged.placements) {
    const partContourCounts = fontName === DEFAULT_FONT_NAME ? EXTENDED_GLYPHS.partContourCounts[character] : undefined;
    if (!cache.has(character)) cache.set(character, glyphMesh(record, font.unitsPerEm, { size, depth, curveSegments, maxVertices, bevel: applied }, partContourCounts));
    for (const mesh of cache.get(character)) {
      vertexCount += mesh.positions.length / 3;
      if (vertexCount > maxVertices) throw new RangeError(`Text requires more than maxVertices ${maxVertices}. Shorten it or lower curveSegments.`);
      meshes.push(frame ? placedOnFrame(mesh, frame) : translated(slant === 0 ? mesh : shearedGlyph(mesh, slant), x, y, -depth / 2));
    }
  }
  if (meshes.length === 0) throw new RangeError('text has no visible characters.');
  const result = merged(meshes);
  if (layout) {
    const value = { rows: arranged.rows, overlongWords: arranged.overlongWords };
    if (curve) Object.assign(value, { glyphs: arranged.glyphs, truncated: arranged.truncated, curveLength: curve.total });
    Object.defineProperty(result, 'layout', { value, enumerable: false });
  }
  if (bevel) Object.defineProperty(result, 'bevel', { value: { depth: bevel.depth, segments: bevel.segments, appliedDepth, clamped: appliedDepth < bevel.depth }, enumerable: false });
  return result;
}
