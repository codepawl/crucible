import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { bakeHighToLowNormalMap, MESH_MAP_LIMITS } from '../src/mesh-map-bake.js';

const RESOLUTION = 16;
const FLAT = [128, 128, 255, 255];

// A low plane whose UV island is the left half of the map, under a tilted bump on the near half and a far tilted floor
// below the rest: a ray that misses the bump travels on past the plane and finds the floor.
const low = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  uvs: Float32Array.from([0, 0, 0.5, 0, 0.5, 1, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
};
const high = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 0.5, 0.15, 0, 0.5, 0.15, -1, -1, -1.5, 2, -1, -1.3, 2, 2, -1.3, -1, 2, -1.5]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
};

function texelAt(map, row, column) {
  const start = (row * RESOLUTION + column) * 4;
  return [...map.data.slice(start, start + 4)];
}

function bake(options) {
  return bakeHighToLowNormalMap(low, high, { resolution: RESOLUTION, cage: 2, ...options });
}

test('without rayDistance a ray that misses the bump hits the far floor, with it the texel stays flat', () => {
  const unlimited = bake({});
  assert.deepEqual(texelAt(unlimited, 12, 3), [119, 128, 255, 255]);
  const limited = bake({ rayDistance: 0.5 });
  assert.deepEqual(texelAt(limited, 12, 3), FLAT);
  assert.deepEqual(texelAt(limited, 2, 3), texelAt(unlimited, 2, 3), 'the near bump is still hit');
  assert.deepEqual(texelAt(bake({ rayDistance: 2 }), 12, 3), texelAt(unlimited, 12, 3), 'a distance that reaches the floor keeps it');
});

test('bleed 0 leaves texels outside the islands flat, bleed 4 fills a band of 4 with the nearest island colour', () => {
  const none = bake({ bleed: 0 });
  const padded = bake({ bleed: 4 });
  for (let row = 0; row < RESOLUTION; row++) {
    const edge = texelAt(padded, row, 7);
    assert.deepEqual(texelAt(none, row, 7), edge, 'island texels do not change');
    for (let column = 8; column < RESOLUTION; column++) {
      assert.deepEqual(texelAt(none, row, column), FLAT, `bleed 0, row ${row} column ${column}`);
      const expected = column <= 11 ? edge : FLAT;
      assert.deepEqual(texelAt(padded, row, column), expected, `bleed 4, row ${row} column ${column}`);
    }
  }
  assert.notDeepEqual(texelAt(padded, 2, 9), texelAt(padded, 12, 9), 'each row takes its own nearest colour');
});

test('the defaults give the bytes of the bake before the options existed', () => {
  const digest = createHash('sha256').update(bake({}).data).digest('hex');
  assert.equal(digest, '3a2b525bda87447164d71d1854995e92efdff1913d871376d009c13be7f2022e');
  assert.deepEqual(bake({ bleed: 4 }).data, bake({ bleed: 4 }).data, 'the same options give the same bytes');
});

test('bad rayDistance and bleed are refused with what to pass instead', () => {
  assert.throws(() => bake({ rayDistance: 0 }), /rayDistance.*number from/);
  assert.throws(() => bake({ rayDistance: -1 }), /rayDistance/);
  assert.throws(() => bake({ rayDistance: Number.NaN }), /rayDistance/);
  assert.throws(() => bake({ bleed: 65 }), /bleed.*from 0 to 64/);
  assert.throws(() => bake({ bleed: -1 }), /bleed.*from 0 to 64/);
  assert.throws(() => bake({ bleed: 1.5 }), /bleed.*whole number/);
  assert.deepEqual([...MESH_MAP_LIMITS.bleed], [0, 64]);
});
