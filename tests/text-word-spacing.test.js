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
