import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadPaintFlatten } from '../src/mesh.js';
import { bakePaintMap, readPaintSettings } from '../src/paint-map.js';
import { PAINT_BLEND_MODES, expandSymmetry } from '../src/paint-stroke-modes.js';

const { flattenPaintStrokes, blendOver } = await loadPaintFlatten();

// A 2 by 2 quad in the XZ plane: UV (u, v) sits at x = -1 + 2u, z = -1 + 2v.
const QUAD = {
  positions: Float32Array.from([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
  uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
};
const SIZE = 4;
// One stroke wide enough to cover the whole quad at full strength.
const COVER = { points: [[0, 0, 0]], radius: 10, strength: 1, hardness: 1 };

function pixel(image, column, row) {
  const offset = (row * image.width + column) * 4;
  return Array.from(image.data.slice(offset, offset + 4));
}

function flatten(strokes, base = '#808080') {
  return flattenPaintStrokes(QUAD, strokes, { width: SIZE, height: SIZE, base });
}

const KNOWN = {
  normal: [255, 0, 0, 255],
  multiply: [128, 0, 0, 255],
  screen: [255, 128, 128, 255],
  overlay: [255, 1, 1, 255],
  add: [255, 128, 128, 255],
  subtract: [0, 128, 128, 255],
  darken: [128, 0, 0, 255],
  lighten: [255, 128, 128, 255],
  erase: [128, 128, 128, 0],
};

for (const mode of PAINT_BLEND_MODES) {
  test(`blend ${mode} of #ff0000 over #808080 gives known pixels`, () => {
    const image = flatten([{ ...COVER, color: '#ff0000', blend: mode }]);
    for (const [column, row] of [[0, 0], [3, 0], [1, 2], [3, 3]]) assert.deepEqual(pixel(image, column, row), KNOWN[mode]);
  });
}

test('a half strength stroke blends by its coverage on straight colour', () => {
  const image = flatten([{ ...COVER, strength: 0.5, color: '#ff0000' }]);
  assert.deepEqual(pixel(image, 1, 1), [192, 64, 64, 255]);
  const onClear = flattenPaintStrokes(QUAD, [{ ...COVER, strength: 0.5, color: '#ff0000' }], { width: SIZE, height: SIZE });
  assert.deepEqual(pixel(onClear, 1, 1), [255, 0, 0, 128]);
});

test('blendOver multiplies on a transparent backdrop as normal and erases only alpha', () => {
  const backdrop = [0.2, 0.4, 0.6, 0];
  blendOver(backdrop, [1, 0, 0], 1, 'multiply');
  assert.deepEqual(backdrop, [1, 0, 0, 1]);
  blendOver(backdrop, [0, 1, 0], 0.25, 'erase');
  assert.deepEqual(backdrop, [1, 0, 0, 0.75]);
});

test('strokes apply in list order', () => {
  const image = flatten([{ ...COVER, color: '#ff0000' }, { ...COVER, color: '#00ff00', blend: 'multiply' }]);
  assert.deepEqual(pixel(image, 2, 2), [0, 0, 0, 255]);
});

test('a mirrored stroke lands on the mirrored side of the UV island', () => {
  const stroke = { points: [[-0.5, 0, 0]], radius: 0.3, strength: 1, hardness: 1, color: '#ff0000' };
  const plain = flattenPaintStrokes(QUAD, [stroke], { width: 8, height: 8 });
  const mirrored = flattenPaintStrokes(QUAD, [{ ...stroke, symmetry: ['x'] }], { width: 8, height: 8 });
  assert.deepEqual(pixel(plain, 2, 4), [255, 0, 0, 255]);
  assert.deepEqual(pixel(plain, 5, 4), [0, 0, 0, 0]);
  assert.deepEqual(pixel(mirrored, 2, 4), [255, 0, 0, 255]);
  assert.deepEqual(pixel(mirrored, 5, 4), [255, 0, 0, 255]);
  assert.deepEqual(pixel(mirrored, 2, 1), [0, 0, 0, 0]);
});

test('x and z together paint four places and one stored stroke stays one stroke', () => {
  const stroke = { points: [[-0.5, 0, -0.5]], radius: 0.3, strength: 1, hardness: 1, color: '#00ff00', symmetry: ['z', 'x'] };
  const image = flattenPaintStrokes(QUAD, [stroke], { width: 8, height: 8 });
  for (const [column, row] of [[2, 2], [5, 2], [2, 5], [5, 5]]) assert.deepEqual(pixel(image, column, row), [0, 255, 0, 255]);
  assert.deepEqual(pixel(image, 4, 4).slice(3), [0]);
  assert.equal(expandSymmetry(stroke).length, 4);
  assert.deepEqual(stroke.symmetry, ['z', 'x']);
  assert.equal(expandSymmetry({ ...stroke, points: [[-0.5, 0.2, -0.5]], symmetry: ['x', 'y', 'z'] }).length, 8);
  assert.equal(expandSymmetry({ ...stroke, symmetry: ['x', 'y', 'z'] }).length, 4);
});

test('the paint node mirrors a symmetric stroke the same way', () => {
  const stroke = { points: [[-0.5, 0, 0]], radius: 0.3, hardness: 1, color: '#ffffff', symmetry: ['x'] };
  const map = bakePaintMap(QUAD, readPaintSettings({ strokes: [stroke], output: 'mask' }), 8);
  assert.equal(map.data[4 * 8 * 4 + 2 * 4], 255);
  assert.equal(map.data[4 * 8 * 4 + 5 * 4], 255);
});

test('the same input gives the same bytes and a stroke list without new fields keeps its node bytes', () => {
  const strokes = [{ points: [[-0.3, 0, 0.2], [0.4, 0, -0.1]], radius: 0.5, strength: 0.8, hardness: 0.4, color: '#3366cc', blend: 'screen', symmetry: ['x'] }];
  const first = flattenPaintStrokes(QUAD, strokes, { width: 32, height: 32, base: [0.1, 0.2, 0.3, 1] });
  const second = flattenPaintStrokes(QUAD, strokes, { width: 32, height: 32, base: [0.1, 0.2, 0.3, 1] });
  assert.deepEqual(first.data, second.data);
  const plainSettings = readPaintSettings({ strokes: [{ points: [[0, 0, 0]], radius: 0.4, color: '#ff3300' }, { points: [[-0.5, 0, 0.2], [0.4, 0, -0.3]], radius: 0.3, strength: 0.7, hardness: 0.2, color: '#2244ff' }], output: 'color' });
  assert.deepEqual(Object.keys(plainSettings.strokes[0]), ['points', 'radius', 'strength', 'hardness', 'color']);
  // Hash of the same bake on the code before blend and symmetry existed.
  assert.equal(createHash('sha256').update(bakePaintMap(QUAD, plainSettings, 16).data).digest('hex'), 'f9c4996028cc2f28ea7fe42f3828dab67ee3c64c12748f006f11c347008217c4');
});

test('boundary errors say what to pass', () => {
  const stroke = { ...COVER, color: '#ff0000' };
  const options = { width: SIZE, height: SIZE };
  assert.throws(() => flattenPaintStrokes(QUAD, [{ ...stroke, blend: 'dodge' }], options), error => error.message.includes('normal, multiply, screen, overlay, add, subtract, darken, lighten, erase') && error.message.includes('"dodge"'));
  assert.throws(() => flattenPaintStrokes(QUAD, [{ ...stroke, symmetry: ['w'] }], options), /distinct axes from x, y, z/);
  assert.throws(() => flattenPaintStrokes(QUAD, [{ ...stroke, symmetry: ['x', 'x'] }], options), /distinct axes/);
  assert.throws(() => flattenPaintStrokes(QUAD, [stroke], { width: 4097, height: 4097 }), /1 to 4096/);
  assert.throws(() => flattenPaintStrokes(QUAD, [stroke], { width: 8, height: 4 }), /must be equal/);
  assert.throws(() => flattenPaintStrokes(QUAD, [stroke], { ...options, size: 4 }), /does not take "size"/);
  assert.throws(() => flattenPaintStrokes(QUAD, [stroke], { ...options, base: 'red' }), /hex colour/);
  assert.throws(() => flattenPaintStrokes({ positions: QUAD.positions }, [stroke], options), /no UVs|uvs/);
  assert.throws(() => flattenPaintStrokes(QUAD, 'no', options), /list of 0 to 64/);
  const many = Array.from({ length: 64 }, () => ({ ...stroke, points: [[0.5, 0.2, 0.5]], symmetry: ['x', 'y', 'z'] }));
  assert.throws(() => flattenPaintStrokes(QUAD, many, { width: 1024, height: 1024 }), /Use a smaller image/);
  assert.deepEqual(pixel(flattenPaintStrokes(QUAD, [], options), 0, 0), [0, 0, 0, 0]);
});

test('a stroke lying on the mirror plane is drawn once', () => {
  const onPlane = { points: [[0, 0.5, 0.25], [0, 0.5, 0.75]], radius: 0.1, strength: 0.5, symmetry: ['x'] };
  assert.equal(expandSymmetry(onPlane).length, 1);
  const onTwoPlanes = { ...onPlane, points: [[0, 0.5, 0]], symmetry: ['x', 'y', 'z'] };
  assert.equal(expandSymmetry(onTwoPlanes).length, 2);
});
