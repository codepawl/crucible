import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { text } from '../src/text-geometry.js';

const TOLERANCE = 1e-6;
const MESH_KEYS = ['positions', 'normals', 'uvs', 'indices'];

function meshHash(mesh) {
  const hash = createHash('sha256');
  for (const key of MESH_KEYS) hash.update(Buffer.from(mesh[key].buffer, mesh[key].byteOffset, mesh[key].byteLength));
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

function placementX(content, options) {
  return text(content, { boxWidth: 100, ...options }).layout.rows[0].width;
}

test('defaults keep the bytes recorded from origin/main', () => {
  const golden = [
    ['Hello World', {}, '8c81c31770adb975cc087def538881d3170aeba6ae55efe8b7e72f4b72d8e5ae'],
    ['Café À la crème', {}, '66610384b5b8fe52fbb6fb4deed2439554952d75465962c99da30e77806e34cd'],
    ['one\ntwo words\nthree', { align: 'center' }, 'e8e3eae4bcb16721c4db34afca042379cd53deb452a959575ebc08f68a829400'],
    ['AV To', { letterSpacing: 0.1, boxWidth: 3, align: 'justify', verticalAlign: 'middle' }, '4fd45810d17161b29468acd345f81d6807838ad3e3ced5cbdcd12b329c9ed380'],
    ['curve me', { curve: { points: [[0, 0], [4, 1], [8, 0]] } }, 'a955d9b2f9a845922733fd0d5cb66c19100273276b64abed430fc15a15a5febd'],
  ];
  for (const [content, options, digest] of golden) assert.equal(meshHash(text(content, options)), digest, content);
  assert.equal(meshHash(text('Hello', { slant: 0 })), meshHash(text('Hello')));
});

test('a manual kerning of -0.05 em moves every later glyph by exactly that and no earlier one', () => {
  const plain = boundsOf(text('abc', { boxWidth: 100 }));
  const kerned = boundsOf(text('abc', { boxWidth: 100, kerning: [{ index: 1, amount: -0.05 }] }));
  assert.ok(Math.abs((kerned.maxX - plain.maxX) + 0.05) < 1e-5, `right edge moved ${kerned.maxX - plain.maxX}`);
  assert.ok(Math.abs(kerned.minX - plain.minX) < 1e-9);
  const rowPlain = text('abc', { boxWidth: 100 }).layout.rows[0].width;
  const rowKerned = text('abc', { boxWidth: 100, kerning: [{ index: 1, amount: -0.05 }] }).layout.rows[0].width;
  assert.ok(Math.abs(rowPlain - rowKerned - 0.05) < TOLERANCE);
});

test('kerning at the first pair leaves the first glyph and shifts the other two; the amount scales with size', () => {
  const plain = text('abc', { size: 2 });
  const kerned = text('abc', { size: 2, kerning: [{ index: 0, amount: 0.1 }] });
  const plainRightEdge = boundsOf(plain).maxX;
  assert.ok(Math.abs(boundsOf(kerned).maxX - plainRightEdge - 0.2) < 1e-5);
  const positive = placementX('abc', { size: 2, kerning: [{ index: 0, amount: 0.1 }] });
  assert.ok(Math.abs(positive - placementX('abc', { size: 2 }) - 0.2) < TOLERANCE);
});

test('kerning counts a line break as one character and stays on its own line', () => {
  const second = text('ab\ncd', { kerning: [{ index: 3, amount: 0.5 }] }).layout.rows;
  const plain = text('ab\ncd', { boxWidth: 100 }).layout.rows;
  assert.ok(Math.abs(second[1].width - plain[1].width - 0.5) < TOLERANCE);
  assert.ok(Math.abs(second[0].width - plain[0].width) < TOLERANCE);
});

test('letterSpacing of 0.1 widens a 3-glyph word by exactly 0.2', () => {
  const widened = placementX('abc', { letterSpacing: 0.1 }) - placementX('abc', {});
  assert.ok(Math.abs(widened - 0.2) < TOLERANCE, `widened by ${widened}`);
});

test('kerning errors name the value and what to pass', () => {
  assert.throws(() => text('abc', { kerning: [{ index: 1, amount: 2 }] }), /kerning amount must be a number from -1 to 1, got 2/);
  assert.throws(() => text('abc', { kerning: [{ index: -1, amount: 0.1 }] }), /kerning index must be a whole number from 0.*got -1.*kerning: \[\{ index: 1/);
  assert.throws(() => text('abc', { kerning: [{ index: 1 }] }), /kerning index 1 needs an amount/);
  assert.throws(() => text('abc', { kerning: [{ index: 1, amount: 0.1 }, { index: 1, amount: 0.2 }] }), /index 1 twice/);
  assert.throws(() => text('abc', { kerning: 'wide' }), /kerning must be a list of 1 to 64 pairs.*"\\"wide\\""|kerning must be a list of 1 to 64 pairs/);
  assert.throws(() => text('abc', { kerning: [{ index: 2, amount: 0.1 }] }), /kerning index 2 is not a pair of two letters on one line/);
  assert.throws(() => text('ab\ncd', { kerning: [{ index: 1, amount: 0.1 }] }), /kerning index 1 is not a pair/);
});

test('slant 0.2 moves a point at height h by 0.2 h in x and keeps y, z and the counts', () => {
  const upright = text('Hxl', { depth: 0.3 });
  const slanted = text('Hxl', { depth: 0.3, slant: 0.2 });
  assert.equal(slanted.positions.length, upright.positions.length);
  assert.deepEqual(slanted.indices, upright.indices);
  let checked = 0;
  for (let index = 0; index < upright.positions.length; index += 3) {
    const height = upright.positions[index + 1];
    assert.ok(Math.abs(slanted.positions[index] - upright.positions[index] - 0.2 * height) < 1e-5);
    assert.equal(slanted.positions[index + 1], upright.positions[index + 1]);
    assert.equal(slanted.positions[index + 2], upright.positions[index + 2]);
    if (height > 0.5) checked += 1;
  }
  assert.ok(checked > 0);
});

test('a negative slant leans the other way and normals stay unit length and square to the walls', () => {
  const left = text('l', { slant: -0.2 });
  const right = text('l', { slant: 0.2 });
  assert.ok(boundsOf(left).minX < boundsOf(right).minX);
  for (let index = 0; index < right.normals.length; index += 3) {
    const length = Math.hypot(right.normals[index], right.normals[index + 1], right.normals[index + 2]);
    assert.ok(Math.abs(length - 1) < 1e-5);
  }
  // The right wall of the l leans with the glyph, so its normal tilts down in y: n' = (nx, ny - s nx, nz).
  const wall = right.normals.findIndex((value, index) => index % 3 === 0 && Math.abs(value - 1 / Math.hypot(1, 0.2)) < 1e-5);
  assert.ok(wall >= 0);
  assert.ok(Math.abs(right.normals[wall + 1] - -0.2 / Math.hypot(1, 0.2)) < 1e-5, 'the wall normal tilts down, not up');
});

test('slant errors name the value, and a curve refuses slant', () => {
  assert.throws(() => text('a', { slant: 2 }), /slant must be a number from -1 to 1.*got 2/);
  assert.throws(() => text('a', { slant: 'big' }), /slant must be a number.*got "big"/);
  assert.throws(() => text('abc', { slant: 0.2, curve: { points: [[0, 0], [4, 0]] } }), /slant and align "flush" cannot be combined with curve/);
});

test('vertical align middle keeps the block centred on y = 0 and bottom keeps its descender at y = 0', () => {
  const middle = text('xx', { verticalAlign: 'middle' }).layout.rows[0];
  const font = { ascender: 1901 / 2048, descender: -483 / 2048 };
  assert.ok(Math.abs(middle.baseline + (font.ascender + font.descender) / 2 - 0) < TOLERANCE);
  const bottom = text('xx', { verticalAlign: 'bottom' }).layout.rows[0];
  assert.ok(Math.abs(bottom.baseline + font.descender) < TOLERANCE);
});

test('flush stretches the last row to the box, justify leaves it, and a single word stays put', () => {
  const justified = text('aa bb cc dd ee ff', { boxWidth: 3.5, align: 'justify' }).layout.rows;
  const flushed = text('aa bb cc dd ee ff', { boxWidth: 3.5, align: 'flush' }).layout.rows;
  const last = flushed.length - 1;
  assert.ok(last >= 1);
  assert.equal(justified[last].justified, false);
  assert.equal(flushed[last].justified, true);
  assert.ok(Math.abs(flushed[last].width - 3.5) < 1e-5);
  assert.equal(text('word', { boxWidth: 5, align: 'flush' }).layout.rows[0].justified, false);
  assert.equal(text('aa bb', { align: 'flush' }).layout.rows[0].justified, false);
});

test('align flush is refused on a curve with the way out', () => {
  assert.throws(() => text('abc', { align: 'flush', curve: { points: [[0, 0], [4, 0]] } }), /align "flush" cannot be combined with curve/);
});
