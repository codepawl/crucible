import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { text } from '../src/text-geometry.js';

const TOLERANCE = 1e-5;

function meshHash(mesh) {
  const hash = createHash('sha256');
  for (const key of ['positions', 'normals', 'uvs', 'indices']) hash.update(Buffer.from(mesh[key].buffer, mesh[key].byteOffset, mesh[key].byteLength));
  return hash.digest('hex');
}

function extentX(mesh) {
  let minX = Infinity;
  let maxX = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
  }
  return { minX, maxX, width: maxX - minX };
}

test('default text keeps its bytes', () => {
  assert.equal(
    meshHash(text('Hello World', { size: 1.5, depth: 0.3, align: 'center' })),
    'dd52e151da383ac487b7b8a7ea73f5e237e26816cdd1cd18ac434a1342def5d9',
  );
});

test('wordSpacing widens the mesh by spacing * size per space', () => {
  const plain = extentX(text('a b', { size: 2 })).width;
  const spaced = extentX(text('a b', { size: 2, wordSpacing: 2 })).width;
  assert.ok(Math.abs(spaced - plain - 4) < TOLERANCE, `${spaced} vs ${plain}`);
  const twoSpaces = extentX(text('a b c', { wordSpacing: 0.5 })).width - extentX(text('a b c')).width;
  assert.ok(Math.abs(twoSpaces - 1) < TOLERANCE);
});

test('the mesh matches the reported row width for left, center, right and justify', () => {
  for (const align of ['left', 'center', 'right', 'justify']) {
    const result = text('ab cd', { wordSpacing: 1.5, align, boxWidth: 20 });
    const row = result.layout.rows[0];
    const extent = extentX(result);
    assert.ok(extent.maxX <= row.x + row.width + TOLERANCE, `${align} right edge inside the row`);
    assert.ok(extent.minX >= row.x - TOLERANCE, `${align} left edge inside the row`);
  }
  const centered = extentX(text('a b', { wordSpacing: 2, align: 'center' }));
  const plainCentered = extentX(text('a b', { align: 'center' }));
  assert.ok(centered.width > plainCentered.width + 1.9);
  const right = extentX(text('a b', { wordSpacing: 2, align: 'right' }));
  assert.ok(Math.abs(right.maxX - extentX(text('a b', { align: 'right' })).maxX) < 0.2, 'right edge stays near the anchor');
});

test('every line of a multi-line text is widened', () => {
  const plain = extentX(text('a b\nc d e')).width;
  const spaced = extentX(text('a b\nc d e', { wordSpacing: 1 })).width;
  assert.ok(Math.abs(spaced - plain - 2) < TOLERANCE);
});

test('box wrap measures with the spacing', () => {
  const boxWidth = text('aa bb', { boxWidth: 100 }).layout.rows[0].width + 0.01;
  assert.equal(text('aa bb', { boxWidth }).layout.rows.length, 1);
  assert.equal(text('aa bb', { boxWidth, wordSpacing: 1 }).layout.rows.length, 2);
});

test('glyphs on a curve sit where they did before the flat layout moved the pen', () => {
  const line = { points: [[0, 0, 0], [30, 0, 0]] };
  const golden = [
    [{}, [0.306396484, 0.771728516, 1.248046875, 1.724365234, 2.158203125]],
    [{ wordSpacing: 2 }, [0.306396484, 0.771728516, 3.248046875, 3.724365234, 6.158203125]],
    [{ wordSpacing: 0.5, size: 2 }, [0.612792969, 1.543457031, 3.49609375, 4.448730469, 6.31640625]],
  ];
  for (const [options, expected] of golden) {
    const glyphs = text('a b c', { curve: line, ...options }).layout.glyphs;
    glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.arcLength - expected[index]) < 1e-6, `${JSON.stringify(options)} glyph ${index}`));
  }
});

test('a negative wordSpacing closes spaces up but never moves the pen backwards', () => {
  const closed = text('a b c', { wordSpacing: -1 });
  const xs = closed.layout.rows[0];
  const letters = text('abc', { boxWidth: 100 }).layout.rows[0].width;
  assert.ok(xs.width >= letters - TOLERANCE, `width ${xs.width} keeps the glyphs' own width ${letters}`);
  const plainWidth = text('a b c', { boxWidth: 100 }).layout.rows[0].width;
  assert.ok(xs.width < plainWidth);
  const line = { points: [[0, 0, 0], [30, 0, 0]] };
  const arcs = text('a b c', { curve: line, wordSpacing: -1 }).layout.glyphs.map(glyph => glyph.arcLength);
  arcs.forEach((arc, index) => index > 0 && assert.ok(arc > arcs[index - 1], 'glyph centres keep their order'));
});
