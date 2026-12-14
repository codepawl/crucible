import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeHighMeshMap } from '../src/mesh-map-bake-channels.js';
import { sampleTexture } from '../src/mesh-map-bake-texture.js';

const RESOLUTION = 4;

// The low quad is the unit square on z = 0 with its UV island turned a quarter: (x, y) sits at u = 1 - y, v = x.
const lowTurnedQuad = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  uvs: Float32Array.from([1, 0, 1, 1, 0, 1, 0, 0]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
};
const quadIndices = Uint32Array.from([0, 1, 2, 0, 2, 3]);

// A 2 by 2 picture, row 0 at v = 0: red channel 0, 200 at the bottom row and 80, 120 at the top row of the image; green is
// 255 minus red; alpha is opaque.
const checker = {
  width: 2,
  height: 2,
  data: Uint8Array.from([0, 255, 0, 255, 200, 55, 0, 255, 80, 175, 0, 255, 120, 135, 0, 255]),
};

function highQuad(extra = {}) {
  return {
    positions: Float32Array.from([0, 0, 0.2, 1, 0, 0.2, 1, 1, 0.2, 0, 1, 0.2]),
    uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: quadIndices,
    texture: checker,
    ...extra,
  };
}

function texelAt(map, row, column) {
  const start = (row * map.width + column) * 4;
  return [...map.data.slice(start, start + 4)];
}

function bakeTexture(highs, options = {}, low = lowTurnedQuad) {
  return bakeHighMeshMap(low, highs, 'texture', { resolution: RESOLUTION, cage: 1, ...options });
}

test('a 2 by 2 picture lands on rotated low UVs as the hand-computed bilinear texels', () => {
  const map = bakeTexture(highQuad());
  // Texel (row, column) is at v = (row + 0.5) / 4, u = (column + 0.5) / 4, so x = v and y = 1 - u; the high UV there is
  // (x, y) and the picture is read at x * 2 - 0.5 and y * 2 - 0.5 pixels: a quarter or three quarters of the way between
  // two pixel centres on each axis, wrapping at the picture edge. Red at texel (0, 0): wx = 0.25 to the right, wy = 0.75 down:
  // 0.1875 * 0 + 0.0625 * 200 + 0.5625 * 80 + 0.1875 * 120 = 80, and the other corners follow the same weights.
  assert.deepEqual(texelAt(map, 0, 0), [80, 175, 0, 255]);
  assert.deepEqual(texelAt(map, 0, 3), [60, 195, 0, 255]);
  assert.deepEqual(texelAt(map, 3, 0), [120, 135, 0, 255]);
  assert.deepEqual(texelAt(map, 3, 3), [140, 115, 0, 255]);
});

test('the picture turns with the low UVs: the same high mesh on mirrored low UVs gives the mirrored texels', () => {
  const mirrored = { ...lowTurnedQuad, uvs: Float32Array.from([0, 0, 0, 1, 1, 1, 1, 0]) };
  const map = bakeTexture(highQuad(), {}, mirrored);
  // u = y and v = x here, so texel (row 0, column 0) is at x = 0.125, y = 0.125: wx = 0.25 right, wy = 0.25 down.
  // Red = 0.5625 * 0 + 0.1875 * 200 + 0.1875 * 80 + 0.0625 * 120 = 60.
  assert.deepEqual(texelAt(map, 0, 0), [60, 195, 0, 255]);
});

test('sampleTexture reads pixel centres exactly and wraps past the edge', () => {
  assert.deepEqual(sampleTexture(checker, 0.25, 0.25), [0, 255, 0, 255]);
  assert.deepEqual(sampleTexture(checker, 0.75, 0.25), [200, 55, 0, 255]);
  assert.deepEqual(sampleTexture(checker, 1.75, 1.75), [120, 135, 0, 255]);
  assert.deepEqual(sampleTexture(checker, 0.5, 0.25), [100, 155, 0, 255]);
});

test('a seam in the high UVs does not smear: each side keeps its own picture pixel', () => {
  const stripes = { width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]) };
  const left = [0, 0, 0.2, 0.5, 0, 0.2, 0.5, 1, 0.2, 0, 1, 0.2];
  const right = [0.5, 0, 0.2, 1, 0, 0.2, 1, 1, 0.2, 0.5, 1, 0.2];
  const split = {
    positions: Float32Array.from([...left, ...right]),
    // The left half reads the red pixel everywhere and the right half the blue one, so the two sides of the seam are
    // far apart in the picture although they touch on the mesh.
    uvs: Float32Array.from([0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
    texture: stripes,
  };
  const upright = { ...lowTurnedQuad, uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]) };
  const map = bakeTexture(split, { resolution: 8 }, upright);
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const expected = column < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255];
      assert.deepEqual(texelAt(map, row, column), expected, `row ${row} column ${column}`);
    }
  }
});

test('texels with no hit are black and opaque, and bleed fills the gap outside the island', () => {
  const halfHigh = highQuad({ positions: Float32Array.from([0, 0, 0.2, 0.5, 0, 0.2, 0.5, 1, 0.2, 0, 1, 0.2]) });
  const missing = bakeTexture(halfHigh, { resolution: 8 });
  // x = v, so rows 4 to 7 (x above 0.5) have no high surface under them.
  assert.deepEqual(texelAt(missing, 6, 3), [0, 0, 0, 255]);
  assert.notDeepEqual(texelAt(missing, 1, 3), [0, 0, 0, 255]);
  const halfIsland = { ...lowTurnedQuad, positions: Float32Array.from([0, 0, 0, 0.5, 0, 0, 0.5, 1, 0, 0, 1, 0]), uvs: Float32Array.from([1, 0, 1, 0.5, 0, 0.5, 0, 0]) };
  const bled = bakeTexture(highQuad(), { resolution: 8, bleed: 2 }, halfIsland);
  assert.deepEqual(texelAt(bled, 4, 3), texelAt(bled, 3, 3));
  assert.deepEqual(texelAt(bakeTexture(highQuad(), { resolution: 8 }, halfIsland), 4, 3), [0, 0, 0, 255]);
});

test('the alpha of the picture is carried, and a part without a picture gives its albedo', () => {
  const clear = { width: 1, height: 1, data: Uint8Array.from([10, 20, 30, 77]) };
  assert.deepEqual(texelAt(bakeTexture(highQuad({ texture: clear })), 1, 1), [10, 20, 30, 77]);
  const plain = highQuad({ texture: undefined, material: { color: [1, 1, 1] } });
  assert.deepEqual(texelAt(bakeTexture([plain, highQuad({ texture: clear, positions: plain.positions.map((value, index) => (index % 3 === 2 ? 5 : value)) })]), 1, 1), [255, 255, 255, 255]);
});

test('the same input gives the same bytes and no input is changed', () => {
  const high = highQuad();
  const before = [high.uvs.slice(), checker.data.slice()];
  const first = bakeTexture(high, { resolution: 32, bleed: 2 });
  const second = bakeTexture(high, { resolution: 32, bleed: 2 });
  assert.deepEqual(first.data, second.data);
  assert.deepEqual(high.uvs, before[0]);
  assert.deepEqual(checker.data, before[1]);
});

test('a texture bake of a 256 by 256 map stays within its time bound', () => {
  const started = performance.now();
  bakeTexture(highQuad(), { resolution: 256, bleed: 4 });
  assert.ok(performance.now() - started < 8000, 'a 256 by 256 texture bake of a quad takes about 0.14 s here; the bound is 50 times that');
});

test('bad textures and missing UVs are refused with what to pass instead', () => {
  assert.throws(() => bakeTexture(highQuad({ texture: { width: 2, height: 2, data: new Uint8Array(3) } })), /texture\.data: got 3; expected a Uint8Array or Uint8ClampedArray of 16 bytes/);
  assert.throws(() => bakeTexture(highQuad({ texture: { ...checker, width: 5000 } })), /texture\.width: got 5000; expected a whole number from 1 to 4096/);
  assert.throws(() => bakeTexture(highQuad({ uvs: undefined })), /uvs: got undefined; expected a Float32Array of 8 finite numbers/);
  assert.throws(() => bakeTexture(highQuad({ texture: undefined })), /highMeshes: got "no mesh with a texture"/);
});
