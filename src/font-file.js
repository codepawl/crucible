// Reads a TrueType-outline font file (.ttf, or .otf that holds `glyf` outlines) into the glyph table the text geometry uses:
// glyph -> [advance, contour...], a contour being x, y, onCurve repeated in font units (see font-default.js).
// Written from the public OpenType specification. The file is untrusted input: every read is checked against the table it
// lies in, every loop is bounded by a constant below, and a bad file throws FontFileError, never a hang or a raw exception.
// Loaded on demand: it installs itself in text-geometry.js, which never imports it.
import { registerFontFileResolver } from './text-geometry.js';

export const FONT_FILE_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024, maxTables: 64, maxGlyphs: 30_000, maxContoursPerGlyph: 64, maxPointsPerGlyph: 2048,
  maxCompositeDepth: 4, maxComponentsPerGlyph: 32, maxGlyphDecodes: 64, maxCmapRanges: 20_000, maxLoadedFonts: 8,
});
export const MAX_FONT_FILE_BYTES = FONT_FILE_LIMITS.maxBytes;

const NEED = 'Pass a TrueType-outline font (.ttf) that is not variable, not a collection and has no colour layers.';
const REQUIRED_TABLES = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf'];
const REFUSED_TABLES = [
  ['CFF ', 'a CFF-outline OpenType font'], ['CFF2', 'a CFF2-outline OpenType font'], ['fvar', 'a variable font'],
  ['COLR', 'a colour font (COLR)'], ['CBDT', 'a colour bitmap font (CBDT)'], ['sbix', 'a colour bitmap font (sbix)'], ['SVG ', 'a colour SVG font'],
];

export class FontFileError extends RangeError {
  constructor(message) {
    super(message);
    this.name = 'FontFileError';
  }
}

/** A path inside the scene's asset folder: relative, no `..`, no drive or scheme, no backslash, ending in .ttf or .otf. Returns it without a leading `./`. */
export function checkedFontFilePath(file) {
  const example = 'font: { file: "fonts/MyFont.ttf" }';
  if (typeof file !== 'string' || file.length === 0 || file.length > 256) {
    throw new TypeError(`font.file must be the path of a .ttf font inside the scene's asset folder, such as ${example}.`);
  }
  const segments = file.replace(/^(\.\/)+/, '').split('/');
  const outside = /^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith('/') || file.includes('\\') || file.includes('\0') || segments.some(segment => segment === '..' || segment === '' || segment === '.');
  if (outside) {
    throw new RangeError(`font.file ${JSON.stringify(file)} is outside the asset folder. Pass a relative path of a font that sits in the asset folder, such as ${example}; absolute paths, "..", drive letters and URLs are refused.`);
  }
  if (!/\.(ttf|otf)$/i.test(file)) throw new RangeError(`font.file ${JSON.stringify(file)} must end in .ttf or .otf (a TrueType-outline font).`);
  return segments.join('/');
}

function damaged(detail) {
  return new FontFileError(`The font file is damaged (${detail}). ${NEED}`);
}

function readerOf(bytes, name) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = bytes.byteLength;
  const need = (offset, length) => {
    if (!Number.isInteger(offset) || offset < 0 || offset + length > size) throw damaged(`${name} is cut short: it needs ${length} bytes at ${offset} of ${size}`);
  };
  return {
    size, bytes,
    u8: offset => (need(offset, 1), view.getUint8(offset)),
    i8: offset => (need(offset, 1), view.getInt8(offset)),
    u16: offset => (need(offset, 2), view.getUint16(offset)),
    i16: offset => (need(offset, 2), view.getInt16(offset)),
    u32: offset => (need(offset, 4), view.getUint32(offset)),
  };
}

function tagAt(reader, offset) {
  return String.fromCharCode(reader.u8(offset), reader.u8(offset + 1), reader.u8(offset + 2), reader.u8(offset + 3));
}

function tableDirectory(file) {
  if (file.size < 12) throw new FontFileError(`This file is only ${file.size} bytes, too small to be a font. ${NEED}`);
  const version = file.u32(0);
  if (version === 0x4F54544F) throw new FontFileError(`This is a CFF-outline OpenType font (an "OTTO" file), which this reader cannot use. ${NEED}`);
  if (version === 0x74746366) throw new FontFileError(`This is a font collection (.ttc). ${NEED}`);
  if (version === 0x774F4646 || version === 0x774F4632) throw new FontFileError(`This is a web font (WOFF). ${NEED}`);
  if (version !== 0x00010000 && version !== 0x74727565) {
    throw new FontFileError(`This file does not start like a TrueType font (first bytes 0x${version.toString(16).padStart(8, '0')}). ${NEED}`);
  }
  const count = file.u16(4);
  if (count === 0 || count > FONT_FILE_LIMITS.maxTables) throw damaged(`${count} tables; at most ${FONT_FILE_LIMITS.maxTables} are read`);
  const tables = new Map();
  for (let index = 0; index < count; index++) {
    const record = 12 + index * 16;
    const tag = tagAt(file, record);
    const offset = file.u32(record + 8);
    const length = file.u32(record + 12);
    if (offset + length > file.size) throw damaged(`table ${JSON.stringify(tag)} lies past the end of the file`);
    tables.set(tag, file.bytes.subarray(offset, offset + length));
  }
  return tables;
}

function checkedTables(file) {
  const tables = tableDirectory(file);
  for (const [tag, description] of REFUSED_TABLES) {
    if (tables.has(tag)) throw new FontFileError(`This is ${description}, which this reader cannot use. ${NEED}`);
  }
  for (const tag of REQUIRED_TABLES) {
    if (!tables.has(tag)) throw new FontFileError(`The font has no ${JSON.stringify(tag)} table, so it is not a TrueType-outline font. ${NEED}`);
  }
  return Object.fromEntries([...tables].map(([tag, bytes]) => [tag, readerOf(bytes, `table ${tag}`)]));
}

function cmapSubtable(cmap) {
  const count = cmap.u16(2);
  let best = null;
  for (let index = 0; index < Math.min(count, 64); index++) {
    const platform = cmap.u16(4 + index * 8);
    const encoding = cmap.u16(6 + index * 8);
    const offset = cmap.u32(8 + index * 8);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    const format = unicode && offset + 2 <= cmap.size ? cmap.u16(offset) : 0;
    if (format !== 4 && format !== 12) continue;
    const rank = format === 12 ? 2 : 1;
    if (!best || rank > best.rank) best = { offset, format, rank };
  }
  if (!best) throw new FontFileError(`The font has no Unicode character map of format 4 or 12. ${NEED}`);
  return best;
}

function format4Lookup(cmap, base, codePoint) {
  if (codePoint > 0xFFFF) return 0;
  const segments = cmap.u16(base + 6) / 2;
  if (segments > FONT_FILE_LIMITS.maxCmapRanges) throw damaged(`${segments} character ranges`);
  const ends = base + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const rangeOffsets = deltas + segments * 2;
  for (let segment = 0; segment < segments; segment++) {
    if (codePoint > cmap.u16(ends + segment * 2)) continue;
    const start = cmap.u16(starts + segment * 2);
    if (codePoint < start) return 0;
    const delta = cmap.u16(deltas + segment * 2);
    const rangeOffset = cmap.u16(rangeOffsets + segment * 2);
    if (rangeOffset === 0) return (codePoint + delta) & 0xFFFF;
    const glyph = cmap.u16(rangeOffsets + segment * 2 + rangeOffset + (codePoint - start) * 2);
    return glyph === 0 ? 0 : (glyph + delta) & 0xFFFF;
  }
  return 0;
}

function format12Lookup(cmap, base, codePoint) {
  const groups = cmap.u32(base + 12);
  if (groups > FONT_FILE_LIMITS.maxCmapRanges) throw damaged(`${groups} character groups`);
  for (let group = 0; group < groups; group++) {
    const record = base + 16 + group * 12;
    if (codePoint > cmap.u32(record + 4)) continue;
    const start = cmap.u32(record);
    return codePoint < start ? 0 : cmap.u32(record + 8) + (codePoint - start);
  }
  return 0;
}

function glyphLocation(tables, glyphIndex, longOffsets) {
  const { loca, glyf } = tables;
  const first = longOffsets ? loca.u32(glyphIndex * 4) : loca.u16(glyphIndex * 2) * 2;
  const last = longOffsets ? loca.u32(glyphIndex * 4 + 4) : loca.u16(glyphIndex * 2 + 2) * 2;
  if (last < first || last > glyf.size) throw damaged(`glyph ${glyphIndex} points outside the glyph table`);
  return glyf.bytes.subarray(first, last);
}

function simpleGlyphPoints(glyph, contourCount) {
  const ends = [];
  for (let index = 0; index < contourCount; index++) {
    const end = glyph.u16(10 + index * 2);
    if (end < (ends.at(-1) ?? -1) + 1) throw damaged('contour end points do not increase');
    ends.push(end);
  }
  const pointCount = ends.at(-1) + 1;
  if (pointCount > FONT_FILE_LIMITS.maxPointsPerGlyph) throw new FontFileError(`A glyph has ${pointCount} points; at most ${FONT_FILE_LIMITS.maxPointsPerGlyph} are read.`);
  let cursor = 12 + contourCount * 2 + glyph.u16(10 + contourCount * 2);
  const flags = [];
  while (flags.length < pointCount) {
    const flag = glyph.u8(cursor++);
    flags.push(flag);
    if (flag & 8) {
      const repeats = glyph.u8(cursor++);
      for (let repeat = 0; repeat < repeats && flags.length < pointCount; repeat++) flags.push(flag);
    }
  }
  const coordinates = (shortBit, sameBit) => {
    let value = 0;
    return flags.map(flag => {
      if (flag & shortBit) {
        const step = glyph.u8(cursor++);
        value += flag & sameBit ? step : -step;
      } else if (!(flag & sameBit)) {
        value += glyph.i16(cursor);
        cursor += 2;
      }
      return value;
    });
  };
  const xs = coordinates(2, 16);
  const ys = coordinates(4, 32);
  return { ends, xs, ys, flags };
}

function contoursOfSimple(glyph, contourCount) {
  const { ends, xs, ys, flags } = simpleGlyphPoints(glyph, contourCount);
  const contours = [];
  let start = 0;
  for (const end of ends) {
    const contour = [];
    for (let index = start; index <= end; index++) contour.push(xs[index], ys[index], flags[index] & 1);
    if (contour.length >= 9) contours.push(contour);
    start = end + 1;
  }
  return contours;
}

function transformedContours(contours, [xScale, yShear, xShear, yScale], offsetX, offsetY) {
  return contours.map(contour => {
    const result = [];
    for (let index = 0; index < contour.length; index += 3) {
      const x = contour[index];
      const y = contour[index + 1];
      result.push(Math.round(xScale * x + xShear * y + offsetX), Math.round(yShear * x + yScale * y + offsetY), contour[index + 2]);
    }
    return result;
  });
}

function componentTransform(flags, glyph, cursor) {
  const fixed = offset => glyph.i16(offset) / 16384;
  if (flags & 0x08) return { matrix: [fixed(cursor), 0, 0, fixed(cursor)], size: 2 };
  if (flags & 0x40) return { matrix: [fixed(cursor), 0, 0, fixed(cursor + 2)], size: 4 };
  if (flags & 0x80) return { matrix: [fixed(cursor), fixed(cursor + 2), fixed(cursor + 4), fixed(cursor + 6)], size: 8 };
  return { matrix: [1, 0, 0, 1], size: 0 };
}

function createDecoder(tables, glyphCount, longOffsets) {
  function decode(glyphIndex, depth, budget) {
    if (glyphIndex >= glyphCount) throw damaged(`glyph ${glyphIndex} does not exist`);
    if (budget.decodes++ >= FONT_FILE_LIMITS.maxGlyphDecodes) throw new FontFileError('A composite glyph is built from too many parts to read.');
    const glyph = readerOf(glyphLocation(tables, glyphIndex, longOffsets), `glyph ${glyphIndex}`);
    if (glyph.size === 0) return [];
    const contourCount = glyph.i16(0);
    if (contourCount >= 0) {
      if (contourCount > FONT_FILE_LIMITS.maxContoursPerGlyph) throw new FontFileError(`A glyph has ${contourCount} contours; at most ${FONT_FILE_LIMITS.maxContoursPerGlyph} are read.`);
      if (contourCount === 0) return [];
      const contours = contoursOfSimple(glyph, contourCount);
      budget.points += contours.reduce((total, contour) => total + contour.length / 3, 0);
      if (budget.points > FONT_FILE_LIMITS.maxPointsPerGlyph) throw new FontFileError(`A glyph has more than ${FONT_FILE_LIMITS.maxPointsPerGlyph} points; that many are not read.`);
      return contours;
    }
    if (depth >= FONT_FILE_LIMITS.maxCompositeDepth) throw new FontFileError(`Composite glyphs nest deeper than ${FONT_FILE_LIMITS.maxCompositeDepth} levels.`);
    return compositeContours(glyph, depth, budget);
  }

  function compositeContours(glyph, depth, budget) {
    const contours = [];
    let cursor = 10;
    for (let component = 0; component < FONT_FILE_LIMITS.maxComponentsPerGlyph; component++) {
      const flags = glyph.u16(cursor);
      const target = glyph.u16(cursor + 2);
      cursor += 4;
      if (!(flags & 0x02)) throw new FontFileError('A composite glyph places a part by matching points, which this reader cannot do.');
      const words = flags & 0x01;
      const offsetX = words ? glyph.i16(cursor) : glyph.i8(cursor);
      const offsetY = words ? glyph.i16(cursor + 2) : glyph.i8(cursor + 1);
      cursor += words ? 4 : 2;
      const { matrix, size } = componentTransform(flags, glyph, cursor);
      cursor += size;
      contours.push(...transformedContours(decode(target, depth + 1, budget), matrix, offsetX, offsetY));
      if (!(flags & 0x20)) return contours;
    }
    throw new FontFileError(`A composite glyph has more than ${FONT_FILE_LIMITS.maxComponentsPerGlyph} parts.`);
  }

  return glyphIndex => decode(glyphIndex, 0, { decodes: 0, points: 0 });
}

function missingGlyph(character) {
  const code = `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  return new FontFileError(`The font file has no glyph for ${JSON.stringify(character)} (${code}). Use characters the font covers, or a font file that has it.`);
}

/** Parses a font file (Uint8Array or Buffer) and returns `{ unitsPerEm, ascender, descender, glyphCount, tableFor(characters) }`. Throws FontFileError. */
export function parseFontFile(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  if (!(bytes instanceof Uint8Array)) throw new FontFileError(`A font file must be bytes (a Uint8Array or Buffer). ${NEED}`);
  if (bytes.byteLength > FONT_FILE_LIMITS.maxBytes) throw new FontFileError(`This font file is ${bytes.byteLength} bytes; the limit is ${FONT_FILE_LIMITS.maxBytes} (8 MiB). Use a smaller TrueType font.`);
  const tables = checkedTables(readerOf(bytes, 'file'));
  const { head, hhea, maxp, hmtx, cmap } = tables;
  const unitsPerEm = head.u16(18);
  if (head.u32(12) !== 0x5F0F3CF5) throw damaged('the head table has the wrong magic number');
  if (unitsPerEm < 16 || unitsPerEm > 16384) throw damaged(`unitsPerEm is ${unitsPerEm}; 16 to 16384 is read`);
  const longOffsets = head.i16(50) === 1;
  const glyphCount = maxp.u16(4);
  if (glyphCount < 1 || glyphCount > FONT_FILE_LIMITS.maxGlyphs) throw damaged(`${glyphCount} glyphs; 1 to ${FONT_FILE_LIMITS.maxGlyphs} are read`);
  if (tables.loca.size < (glyphCount + 1) * (longOffsets ? 4 : 2)) throw damaged('the loca table is too short for the glyph count');
  const metricCount = hhea.u16(34);
  if (metricCount < 1 || metricCount > glyphCount || hmtx.size < metricCount * 4) throw damaged('the hmtx table does not match hhea and maxp');
  const subtable = cmapSubtable(cmap);
  const lookup = subtable.format === 12 ? format12Lookup : format4Lookup;
  const decode = createDecoder(tables, glyphCount, longOffsets);
  const advanceOf = glyphIndex => hmtx.u16(Math.min(glyphIndex, metricCount - 1) * 4);
  const records = new Map();

  function recordFor(character) {
    const codePoint = character.codePointAt(0);
    if (!records.has(codePoint)) {
      const glyphIndex = lookup(cmap, subtable.offset, codePoint);
      if (glyphIndex === 0 || glyphIndex >= glyphCount) throw missingGlyph(character);
      records.set(codePoint, [advanceOf(glyphIndex), ...decode(glyphIndex)]);
    }
    return records.get(codePoint);
  }

  return {
    unitsPerEm, ascender: hhea.i16(4), descender: hhea.i16(6), glyphCount,
    /** The table text geometry reads, for the given characters only. */
    tableFor(characters) {
      const glyphs = {};
      for (const character of characters) glyphs[character] = recordFor(character);
      return { unitsPerEm, ascender: hhea.i16(4), descender: hhea.i16(6), glyphs };
    },
  };
}

function contentKey(bytes) {
  let first = 0x811C9DC5;
  let second = 0x01000193;
  for (let index = 0; index < bytes.length; index++) {
    first = Math.imul(first ^ bytes[index], 0x01000193) >>> 0;
    second = Math.imul(second + bytes[index] + index, 0x85EBCA6B) >>> 0;
  }
  return `${bytes.length}:${first.toString(16)}:${second.toString(16)}`;
}

const parsedByContent = new Map();
const fontsByPath = new Map();

/** Parses `bytes` (cached per file content) and makes them answer to `file`, the path a recipe's `font: { file }` names. */
export function registerFontFile(file, bytes) {
  const path = checkedFontFilePath(file);
  const key = contentKey(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
  if (!parsedByContent.has(key)) {
    if (parsedByContent.size >= FONT_FILE_LIMITS.maxLoadedFonts) parsedByContent.delete(parsedByContent.keys().next().value);
    parsedByContent.set(key, parseFontFile(bytes));
  }
  fontsByPath.set(path, parsedByContent.get(key));
  return parsedByContent.get(key);
}

/** Forgets every loaded font file (tests, and a host that reloads an asset folder). */
export function clearFontFiles() {
  parsedByContent.clear();
  fontsByPath.clear();
}

registerFontFileResolver({
  fontTable(option, content, checkGlyph) {
    const unknown = Object.keys(option).filter(key => key !== 'file');
    if (unknown.length > 0) throw new TypeError(`font takes only { file }, got ${unknown.map(key => JSON.stringify(key)).join(', ')}. Use font: { file: "fonts/MyFont.ttf" } or a font name.`);
    const file = checkedFontFilePath(option.file);
    const font = fontsByPath.get(file);
    if (!font) {
      throw new FontFileError(`Font file ${JSON.stringify(file)} is not loaded. Put it in the scene's asset folder and load it with registerFontFile before building the text.`);
    }
    const characters = [...new Set(String(content).normalize('NFC').replaceAll('\n', ''))];
    const table = font.tableFor(characters);
    for (const character of characters) checkGlyph(character, table.glyphs[character]);
    return { label: `file ${JSON.stringify(file)}`, table };
  },
});
