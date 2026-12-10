import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FONT_FILE_LIMITS, FontFileError, clearFontFiles, parseFontFile, registerFontFile } from '../src/font-file.js';
import { text } from '../src/text-geometry.js';
import { loadFontFileFromAssetFolder } from '../scripts/load-font-file.mjs';

// A tiny TrueType font written here so the test owns its bytes: .notdef, A (triangle), B (curve), space, D (composite of A and a
// half-size B), E (130 points, over the text point limit) and F (a composite that names itself).
const A_CONTOUR = [[0, 0, 1], [600, 0, 1], [300, 700, 1]];
const B_CONTOUR = [[0, 0, 1], [500, 0, 1], [600, 350, 0], [500, 700, 1], [0, 700, 1]];
const MANY_POINTS = Array.from({ length: 130 }, (_, index) => [Math.round(400 * Math.cos(index / 130 * 2 * Math.PI)), Math.round(400 * Math.sin(index / 130 * 2 * Math.PI)), 1]);

function writer() {
  const bytes = [];
  const api = {
    u8: value => (bytes.push(value & 255), api),
    u16: value => (bytes.push((value >> 8) & 255, value & 255), api),
    i16: value => api.u16(value & 0xFFFF),
    u32: value => (api.u16(value >>> 16), api.u16(value & 0xFFFF)),
    tag: name => ([...name].forEach(letter => bytes.push(letter.charCodeAt(0))), api),
    bytes: list => (bytes.push(...list), api),
    get size() { return bytes.length; },
    done: () => Uint8Array.from(bytes),
  };
  return api;
}

function simpleGlyph(contour) {
  const out = writer().i16(1).i16(0).i16(0).i16(0).i16(0).u16(contour.length - 1).u16(0);
  const xs = [];
  const ys = [];
  let previousX = 0;
  let previousY = 0;
  const flagList = contour.map(([x, y, onCurve]) => {
    let flag = onCurve;
    const dx = x - previousX;
    const dy = y - previousY;
    previousX = x;
    previousY = y;
    if (dx === 0) flag |= 16;
    else if (Math.abs(dx) < 256) { flag |= 2 | (dx > 0 ? 16 : 0); xs.push(['b', Math.abs(dx)]); } else xs.push(['w', dx]);
    if (dy === 0) flag |= 32;
    else if (Math.abs(dy) < 256) { flag |= 4 | (dy > 0 ? 32 : 0); ys.push(['b', Math.abs(dy)]); } else ys.push(['w', dy]);
    return flag;
  });
  for (let index = 0; index < flagList.length;) {
    let run = 1;
    while (index + run < flagList.length && flagList[index + run] === flagList[index] && run < 256) run += 1;
    if (run > 1) out.u8(flagList[index] | 8).u8(run - 1);
    else out.u8(flagList[index]);
    index += run;
  }
  for (const [kind, value] of [...xs, ...ys]) {
    if (kind === 'b') out.u8(value);
    else out.i16(value);
  }
  return out.done();
}

function compositeGlyph(parts) {
  const out = writer().i16(-1).i16(0).i16(0).i16(0).i16(0);
  parts.forEach(({ glyph, x, y, scale }, index) => {
    const more = index < parts.length - 1 ? 0x20 : 0;
    out.u16(0x01 | 0x02 | more | (scale ? 0x08 : 0)).u16(glyph).i16(x).i16(y);
    if (scale) out.i16(Math.round(scale * 16384));
  });
  return out.done();
}

function padded(bytes, multiple) {
  const list = [...bytes];
  while (list.length % multiple !== 0) list.push(0);
  return Uint8Array.from(list);
}

function cmapFormat4() {
  // Segments: space, A..B by delta, D through the glyph id array (range offset), E, F by delta and the closing 0xFFFF.
  const segments = [[32, 32, 3 - 32, 0], [65, 66, 1 - 65, 0], [68, 68, 0, 4], [69, 70, 5 - 69, 0], [0xFFFF, 0xFFFF, 1, 0]];
  const count = segments.length;
  const out = writer().u16(4).u16(16 + count * 8 + 2).u16(0).u16(count * 2).u16(0).u16(0).u16(0);
  segments.forEach(segment => out.u16(segment[1]));
  out.u16(0);
  segments.forEach(segment => out.u16(segment[0]));
  segments.forEach(segment => out.i16(segment[2]));
  segments.forEach((segment, index) => out.u16(segment[3] === 0 ? 0 : (count - index) * 2));
  out.u16(4);
  return out.done();
}

function cmapFormat12() {
  const groups = [[32, 32, 3], [65, 66, 1], [68, 70, 4], [0x1F600, 0x1F600, 1]];
  const out = writer().u16(12).u16(0).u32(16 + groups.length * 12).u32(0).u32(groups.length);
  groups.forEach(([start, end, glyph]) => out.u32(start).u32(end).u32(glyph));
  return out.done();
}

function cmapTable(format) {
  const subtable = format === 12 ? cmapFormat12() : cmapFormat4();
  const platform = format === 12 ? [3, 10] : [3, 1];
  return writer().u16(0).u16(1).u16(platform[0]).u16(platform[1]).u32(12).bytes(subtable).done();
}

function glyphData() {
  return [
    simpleGlyph([[0, 0, 1], [500, 0, 1], [500, 700, 1], [0, 700, 1]]),
    simpleGlyph(A_CONTOUR), simpleGlyph(B_CONTOUR), new Uint8Array(0),
    compositeGlyph([{ glyph: 1, x: 500, y: 0 }, { glyph: 2, x: 0, y: 100, scale: 0.5 }]),
    simpleGlyph(MANY_POINTS), compositeGlyph([{ glyph: 6, x: 0, y: 0 }]),
  ];
}

function buildFont({ cmapFormat = 4, longLoca = false, version = 0x00010000, extraTables = {}, glyphCount = 7 } = {}) {
  const glyphs = glyphData().map(glyph => padded(glyph, 4));
  const offsets = [0];
  glyphs.forEach(glyph => offsets.push(offsets.at(-1) + glyph.length));
  const loca = writer();
  offsets.forEach(offset => (longLoca ? loca.u32(offset) : loca.u16(offset / 2)));
  const head = writer().u32(0x00010000).u32(0).u32(0).u32(0x5F0F3CF5).u16(0).u16(1000).u32(0).u32(0).u32(0).u32(0)
    .i16(0).i16(0).i16(0).i16(0).u16(0).u16(8).i16(2).i16(longLoca ? 1 : 0).i16(0);
  const hhea = writer().u32(0x00010000).i16(800).i16(-200).i16(0).u16(700).i16(0).i16(0).i16(0).i16(1).i16(0).i16(0).u32(0).u32(0).i16(0).u16(5);
  const hmtx = writer();
  [500, 700, 650, 300, 1200].forEach(advance => hmtx.u16(advance).i16(0));
  hmtx.i16(0).i16(0);
  const maxp = writer().u32(0x00010000).u16(glyphCount);
  const tables = {
    cmap: cmapTable(cmapFormat), head: head.done(), hhea: hhea.done(), hmtx: hmtx.done(), maxp: maxp.done(), loca: loca.done(),
    glyf: Uint8Array.from(glyphs.flatMap(glyph => [...glyph])), ...extraTables,
  };
  const tags = Object.keys(tables).sort();
  const out = writer().u32(version).u16(tags.length).u16(0).u16(0).u16(0);
  let offset = 12 + tags.length * 16;
  const placed = tags.map(name => {
    const entry = { name, offset, bytes: padded(tables[name], 4) };
    offset += entry.bytes.length;
    return entry;
  });
  placed.forEach(({ name, offset: start }) => out.tag(name).u32(0).u32(start).u32(tables[name].length));
  placed.forEach(({ bytes }) => out.bytes(bytes));
  return out.done();
}

const flatten = contour => contour.flat();
const EXPECTED = {
  A: [700, flatten(A_CONTOUR)],
  B: [650, flatten(B_CONTOUR)],
  ' ': [300],
  D: [1200, flatten(A_CONTOUR.map(([x, y, on]) => [x + 500, y, on])), flatten(B_CONTOUR.map(([x, y, on]) => [x * 0.5, y * 0.5 + 100, on]))],
};

function boundsOf(mesh) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < mesh.positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], mesh.positions[index + axis]);
      high[axis] = Math.max(high[axis], mesh.positions[index + axis]);
    }
  }
  return { low, high };
}

function assertClose(actual, expected) {
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-5, `${actual} is not ${expected}`));
}

const hashOf = mesh => createHash('sha256').update(Buffer.from(mesh.positions.buffer)).update(Buffer.from(mesh.indices.buffer)).digest('hex');

test('the synthetic font parses to the exact contours and advances', () => {
  const font = parseFontFile(buildFont());
  assert.equal(font.unitsPerEm, 1000);
  assert.equal(font.ascender, 800);
  assert.equal(font.descender, -200);
  const { glyphs } = font.tableFor(['A', 'B', ' ']);
  assert.deepEqual(glyphs.A, EXPECTED.A);
  assert.deepEqual(glyphs.B, EXPECTED.B);
  assert.deepEqual(glyphs[' '], EXPECTED[' ']);
});

test('a composite glyph resolves its parts with offset and scale', () => {
  assert.deepEqual(parseFontFile(buildFont()).tableFor(['D']).glyphs.D, EXPECTED.D);
});

test('cmap formats 4 and 12 and short and long loca give the same glyphs', () => {
  const reference = parseFontFile(buildFont()).tableFor(['A', 'B', ' ', 'D']);
  for (const options of [{ cmapFormat: 12 }, { longLoca: true }, { cmapFormat: 12, longLoca: true }]) {
    assert.deepEqual(parseFontFile(buildFont(options)).tableFor(['A', 'B', ' ', 'D']), reference);
  }
  assert.deepEqual(parseFontFile(buildFont({ cmapFormat: 12 })).tableFor(['😀']).glyphs['😀'], EXPECTED.A);
});

test('text built from a font file has the expected bounds, honours layout options and is byte stable', () => {
  clearFontFiles();
  registerFontFile('fonts/Test.ttf', buildFont());
  const mesh = text('AB', { font: { file: 'fonts/Test.ttf' } });
  const { low, high } = boundsOf(mesh);
  assertClose(low, [0, 0, -0.1]);
  assertClose(high, [0.7 + 0.55, 0.7, 0.1]);
  const spaced = boundsOf(text('AB', { font: { file: './fonts/Test.ttf' }, letterSpacing: 0.1 }));
  assertClose(spaced.high, [0.7 + 0.1 + 0.55, 0.7, 0.1]);
  const again = text('AB', { font: { file: 'fonts/Test.ttf' } });
  assert.equal(hashOf(again), hashOf(mesh));
  clearFontFiles();
  registerFontFile('fonts/Test.ttf', buildFont({ cmapFormat: 12, longLoca: true }));
  assert.equal(hashOf(text('AB', { font: { file: 'fonts/Test.ttf' } })), hashOf(mesh));
});

test('the same file content is parsed once', () => {
  clearFontFiles();
  const first = registerFontFile('fonts/One.ttf', buildFont());
  assert.equal(registerFontFile('fonts/Two.ttf', buildFont()), first);
  assert.notEqual(registerFontFile('fonts/Three.ttf', buildFont({ longLoca: true })), first);
});

test('a missing glyph, a too complex glyph and an unloaded file are refused with what to do', () => {
  clearFontFiles();
  registerFontFile('fonts/Test.ttf', buildFont());
  assert.throws(() => text('AZ', { font: { file: 'fonts/Test.ttf' } }), /no glyph for "Z" \(U\+005A\)/);
  assert.throws(() => text('E', { font: { file: 'fonts/Test.ttf' } }), /130 outline points; the limit is 128/);
  assert.throws(() => text('A', { font: { file: 'fonts/Absent.ttf' } }), /"fonts\/Absent\.ttf" is not loaded.*asset folder/);
  assert.throws(() => text('A', { font: { file: 'fonts/Test.ttf', size: 2 } }), /font takes only \{ file \}/);
});

test('a path outside the asset folder is refused', () => {
  for (const file of ['../Test.ttf', 'fonts/../../Test.ttf', '/etc/Test.ttf', 'C:\\Test.ttf', 'https://example.com/Test.ttf', 'fonts\\Test.ttf']) {
    assert.throws(() => text('A', { font: { file } }), /outside the asset folder\. Pass a relative path/, file);
  }
  assert.throws(() => text('A', { font: { file: 'fonts/Test.woff2' } }), /must end in \.ttf or \.otf/);
});

test('the asset folder loader reads a font inside the folder and refuses a path or link that leaves it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'font-file-'));
  try {
    const assets = join(root, 'assets');
    await mkdir(join(assets, 'fonts'), { recursive: true });
    await writeFile(join(assets, 'fonts', 'Own.ttf'), buildFont());
    await writeFile(join(root, 'Outside.ttf'), buildFont());
    await symlink(join(root, 'Outside.ttf'), join(assets, 'fonts', 'Link.ttf'));
    clearFontFiles();
    await loadFontFileFromAssetFolder(assets, 'fonts/Own.ttf');
    assert.ok(text('AB', { font: { file: 'fonts/Own.ttf' } }).positions.length > 0);
    await assert.rejects(loadFontFileFromAssetFolder(assets, '../Outside.ttf'), /outside the asset folder\. Pass a relative path/);
    await assert.rejects(loadFontFileFromAssetFolder(assets, 'fonts/Link.ttf'), /regular files, without links/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('fonts this reader cannot use are refused with what is needed', () => {
  assert.throws(() => parseFontFile(buildFont({ version: 0x4F54544F })), error => error instanceof FontFileError && /CFF-outline OpenType/.test(error.message) && /TrueType-outline font \(\.ttf\)/.test(error.message));
  assert.throws(() => parseFontFile(buildFont({ extraTables: { 'CFF ': new Uint8Array(8) } })), /CFF-outline OpenType font.*TrueType-outline/);
  assert.throws(() => parseFontFile(buildFont({ extraTables: { fvar: new Uint8Array(8) } })), /variable font.*TrueType-outline/);
  assert.throws(() => parseFontFile(buildFont({ extraTables: { COLR: new Uint8Array(8) } })), /colour font.*TrueType-outline/);
  assert.throws(() => parseFontFile(buildFont({ version: 0x12345678 })), /does not start like a TrueType font.*TrueType-outline/);
  assert.throws(() => parseFontFile(buildFont({ version: 0x74746366 })), /font collection/);
  assert.throws(() => parseFontFile(buildFont().subarray(0, 200)), error => error instanceof FontFileError && /TrueType-outline/.test(error.message));
  assert.throws(() => parseFontFile(new Uint8Array(4)), /too small to be a font/);
  assert.throws(() => parseFontFile('font.ttf'), /must be bytes/);
});

test('the size, glyph count and composite depth bounds hold', () => {
  assert.throws(() => parseFontFile(new Uint8Array(FONT_FILE_LIMITS.maxBytes + 1)), /limit is 8388608 \(8 MiB\)/);
  assert.throws(() => parseFontFile(buildFont({ glyphCount: 40_000 })), /40000 glyphs/);
  assert.throws(() => parseFontFile(buildFont()).tableFor(['F']), /deeper than 4 levels/);
});

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function exercise(bytes, outcome) {
  const started = performance.now();
  try {
    const font = parseFontFile(bytes);
    for (const character of ['A', 'B', ' ', 'D', 'E', 'F', '😀']) {
      try {
        font.tableFor([character]);
      } catch (error) {
        assert.ok(error instanceof FontFileError, `${error.name}: ${error.message}`);
      }
    }
    outcome.parsed += 1;
  } catch (error) {
    assert.ok(error instanceof FontFileError, `${error.name}: ${error.message}`);
    outcome.refused += 1;
  }
  assert.ok(performance.now() - started < 500, 'a damaged font took too long');
}

test('fuzz: truncations and random byte flips parse or throw the reader own error within a time bound', () => {
  const outcome = { parsed: 0, refused: 0 };
  for (const options of [{}, { cmapFormat: 12, longLoca: true }]) {
    const valid = buildFont(options);
    for (let length = 0; length < valid.length; length++) exercise(valid.subarray(0, length), outcome);
    const random = seededRandom(options.longLoca ? 7 : 3);
    for (let round = 0; round < 3000; round++) {
      const damaged = Uint8Array.from(valid);
      const flips = 1 + Math.floor(random() * 4);
      for (let flip = 0; flip < flips; flip++) damaged[Math.floor(random() * damaged.length)] = Math.floor(random() * 256);
      exercise(damaged, outcome);
    }
  }
  assert.ok(outcome.parsed > 100, `only ${outcome.parsed} damaged fonts still parsed`);
  assert.ok(outcome.refused > 100, `only ${outcome.refused} damaged fonts were refused`);
  assert.ok(outcome.parsed + outcome.refused > 6000);
});
