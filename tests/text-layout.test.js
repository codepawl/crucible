import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { text } from '../src/text-geometry.js';

const TOLERANCE = 1e-6;
const ASCENDER_EMS = 1901 / 2048;
const DESCENDER_EMS = -483 / 2048;
const LINE_PITCH_EMS = 1.2;

function meshHash(mesh) {
  const hash = createHash('sha256');
  for (const key of ['positions', 'normals', 'uvs', 'indices']) hash.update(Buffer.from(mesh[key].buffer, mesh[key].byteOffset, mesh[key].byteLength));
  return hash.digest('hex');
}

function boundsOf(mesh) {
  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (let index = 0; index < mesh.positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, mesh.positions[index]);
    bounds.maxX = Math.max(bounds.maxX, mesh.positions[index]);
    bounds.minY = Math.min(bounds.minY, mesh.positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, mesh.positions[index + 1]);
  }
  return bounds;
}

function rowsOf(content, options) {
  return text(content, options).layout.rows;
}

function naturalWidth(content, options = {}) {
  return rowsOf(content, { boxWidth: 10_000, ...options })[0].width;
}

test('default options keep the bytes of the plain layout', () => {
  const golden = new Map([
    ['Hello World', 'dd52e151da383ac487b7b8a7ea73f5e237e26816cdd1cd18ac434a1342def5d9'],
    ['Café À la crème', '56cd33bb01bc7e77ad39834da526bd66331b2ba7c072b5d9c223ef41d55a5582'],
    ['one\ntwo words\nthree', 'b8e92f19a4349a60bd0afd9fbc2b02264094bbce601ff5c93f195e02b6ec7dd4'],
  ]);
  for (const [content, expected] of golden) {
    assert.equal(meshHash(text(content, { size: 1.5, depth: 0.3, align: 'center' })), expected, content);
    assert.equal(text(content, { align: 'left' }).layout, undefined, 'no layout option, no layout report');
  }
});

test('center puts the middle of every line on x = 0 and right puts every right edge there', () => {
  const content = 'a\nlonger line\nmid';
  for (const row of rowsOf(content, { align: 'center', lineSpacing: 1 })) assert.ok(Math.abs(row.x + row.width / 2) < TOLERANCE, row.text);
  for (const row of rowsOf(content, { align: 'right', lineSpacing: 1 })) assert.ok(Math.abs(row.x + row.width) < TOLERANCE, row.text);
  for (const row of rowsOf(content, { align: 'left', lineSpacing: 1 })) assert.equal(row.x, 0);
});

test('justify makes every row but the last of a paragraph exactly as wide as the box', () => {
  const content = 'aa bb cc dd ee ff gg hh ii jj';
  const boxWidth = naturalWidth('aa bb cc dd') + 0.05;
  const rows = rowsOf(content, { align: 'justify', boxWidth });
  assert.ok(rows.length >= 3);
  rows.slice(0, -1).forEach(row => {
    assert.ok(Math.abs(row.width - boxWidth) < TOLERANCE, `${row.text} is ${row.width}`);
    assert.ok(row.justified);
    assert.equal(row.x, 0);
  });
  const last = rows[rows.length - 1];
  assert.equal(last.justified, false);
  assert.ok(last.width < boxWidth);
});

test('justify leaves a single-word row at its natural width and stays left without a box', () => {
  const single = rowsOf('abcdefgh ij', { align: 'justify', boxWidth: naturalWidth('abcdefgh') + 0.01 });
  assert.equal(single[0].text, 'abcdefgh');
  assert.equal(single[0].justified, false);
  assert.ok(Math.abs(single[0].width - naturalWidth('abcdefgh')) < TOLERANCE);
  assert.equal(meshHash(text('one two\nthree', { align: 'justify' })), meshHash(text('one two\nthree', { align: 'left' })));
});

test('justify stretches only between words and fills the box with accented text', () => {
  const content = 'crème brûlée à la carte déjà vu';
  const boxWidth = naturalWidth('crème brûlée à') + 0.1;
  const rows = rowsOf(content, { align: 'justify', boxWidth });
  rows.slice(0, -1).forEach(row => assert.ok(Math.abs(row.width - boxWidth) < TOLERANCE, row.text));
});

test('boxWidth wraps greedily at the expected word', () => {
  const boxWidth = naturalWidth('aa bb') + 0.01;
  const result = text('aa bb cc', { boxWidth });
  assert.deepEqual(result.layout.rows.map(row => row.text), ['aa bb', 'cc']);
  assert.deepEqual(result.layout.overlongWords, []);
  const tight = text('aa bb cc', { boxWidth: naturalWidth('aa') + 0.01 });
  assert.deepEqual(tight.layout.rows.map(row => row.text), ['aa', 'bb', 'cc']);
});

test('explicit newlines still break paragraphs inside a box', () => {
  const rows = rowsOf('aa bb\ncc dd', { boxWidth: 100 });
  assert.deepEqual(rows.map(row => row.text), ['aa bb', 'cc dd']);
});

test('a word longer than the box stays whole on its own line and is reported', () => {
  const result = text('ab unbreakable cd', { boxWidth: 2 });
  assert.deepEqual(result.layout.rows.map(row => row.text), ['ab', 'unbreakable', 'cd']);
  assert.deepEqual(result.layout.overlongWords, ['unbreakable']);
  assert.ok(result.layout.rows[1].width > 2);
});

test('an accented word wraps as a unit, composed or decomposed', () => {
  const composed = 'aa crème à la';
  const decomposed = 'aa crème à la';
  const boxWidth = naturalWidth('aa crème') - 0.01;
  for (const content of [composed, decomposed]) {
    const rows = rowsOf(content, { boxWidth });
    assert.deepEqual(rows.map(row => row.text), ['aa', 'crème à', 'la'], content);
  }
  assert.equal(meshHash(text(composed, { boxWidth })), meshHash(text(decomposed, { boxWidth })));
});

test('letterSpacing widens an n-letter line by (n - 1) * spacing em', () => {
  const plain = boundsOf(text('Hello', { size: 2, letterSpacing: 0 }));
  const spaced = boundsOf(text('Hello', { size: 2, letterSpacing: 0.1 }));
  const widened = (spaced.maxX - spaced.minX) - (plain.maxX - plain.minX);
  assert.ok(Math.abs(widened - 4 * 0.1 * 2) < 1e-5, `widened by ${widened}`);
  const tighter = boundsOf(text('Hello', { size: 2, letterSpacing: -0.05 }));
  assert.ok(Math.abs((plain.maxX - plain.minX) - (tighter.maxX - tighter.minX) - 4 * 0.05 * 2) < 1e-5);
});

test('spacing never splits a composed accented letter from its marks', () => {
  const plain = text('èè', { letterSpacing: 0 });
  const spaced = text('èè', { letterSpacing: 0.5 });
  assert.equal(spaced.positions.length, plain.positions.length);
  const gap = boundsOf(spaced).maxX - boundsOf(plain).maxX;
  assert.ok(Math.abs(gap - 0.5) < 1e-5, `the second letter moves by one gap, got ${gap}`);
});

test('wordSpacing adds em to every space', () => {
  const plain = naturalWidth('a b c');
  assert.ok(Math.abs(naturalWidth('a b c', { wordSpacing: 0.25, size: 2 }) - (naturalWidth('a b c', { size: 2 }) + 2 * 0.25 * 2)) < TOLERANCE);
  assert.ok(plain > 0);
});

test('lineSpacing scales the baseline distance', () => {
  const plain = rowsOf('one\ntwo\nthree', { size: 1.5, lineSpacing: 1 });
  const doubled = rowsOf('one\ntwo\nthree', { size: 1.5, lineSpacing: 2 });
  assert.ok(Math.abs(plain[0].baseline - plain[1].baseline - LINE_PITCH_EMS * 1.5) < TOLERANCE);
  assert.ok(Math.abs((doubled[0].baseline - doubled[1].baseline) - 2 * (plain[0].baseline - plain[1].baseline)) < TOLERANCE);
  assert.ok(Math.abs((doubled[1].baseline - doubled[2].baseline) - 2 * LINE_PITCH_EMS * 1.5) < TOLERANCE);
});

test('each verticalAlign puts its reference line at y = 0', () => {
  const size = 2;
  const content = 'one\ntwo\nthree';
  const pitch = LINE_PITCH_EMS * size;
  const rowsFor = verticalAlign => rowsOf(content, { size, verticalAlign });
  assert.ok(Math.abs(rowsFor('baseline')[0].baseline) < TOLERANCE);
  const top = rowsFor('top');
  assert.ok(Math.abs(top[0].baseline + ASCENDER_EMS * size) < TOLERANCE, 'first line ascender on y = 0');
  const bottom = rowsFor('bottom');
  assert.ok(Math.abs(bottom[2].baseline + DESCENDER_EMS * size) < TOLERANCE, 'last line descender on y = 0');
  const middle = rowsFor('middle');
  const topEdge = middle[0].baseline + ASCENDER_EMS * size;
  const bottomEdge = middle[2].baseline + DESCENDER_EMS * size;
  assert.ok(Math.abs(topEdge + bottomEdge) < TOLERANCE, 'the block is centred on y = 0');
  assert.ok(Math.abs(top[1].baseline - top[0].baseline + pitch) < TOLERANCE);
});

test('the mesh follows the layout: a bottom-aligned line sits above y = 0', () => {
  const plain = boundsOf(text('Hi', { verticalAlign: 'baseline' }));
  const bottom = boundsOf(text('Hi', { verticalAlign: 'bottom' }));
  assert.ok(Math.abs(bottom.minY - plain.minY - (-DESCENDER_EMS)) < 1e-5);
});

test('layout is deterministic', () => {
  const options = { align: 'justify', boxWidth: 3, letterSpacing: 0.05, wordSpacing: 0.2, lineSpacing: 1.3, verticalAlign: 'middle' };
  const content = 'The quick brown fox jumps over the lazy dog';
  assert.equal(meshHash(text(content, options)), meshHash(text(content, options)));
});

test('bad values are refused with the option, the value and the range', () => {
  const refusals = [
    [{ letterSpacing: 5 }, /letterSpacing must be a number from -0\.5 to 2, got 5/],
    [{ letterSpacing: Number.NaN }, /letterSpacing must be a number from -0\.5 to 2, got NaN/],
    [{ wordSpacing: -2 }, /wordSpacing must be a number from -1 to 4, got -2/],
    [{ lineSpacing: 0 }, /lineSpacing must be a number from 0\.25 to 4, got 0/],
    [{ boxWidth: -1 }, /boxWidth must be a number from 0\.001 to 10000, got -1/],
    [{ boxWidth: '3' }, /boxWidth must be a number from 0\.001 to 10000, got "3"/],
    [{ verticalAlign: 'under' }, /verticalAlign must be one of top, middle, bottom, baseline, got "under"/],
    [{ align: 'full' }, /align must be one of left, center, right, justify, flush, got "full"/],
  ];
  for (const [options, message] of refusals) assert.throws(() => text('abc', options), message);
});

test('a box that wraps into more than 16 lines is refused', () => {
  assert.throws(() => text(Array.from({ length: 40 }, () => 'word').join(' '), { boxWidth: 1 }), /wraps the text into \d+ lines; at most 16/);
});
