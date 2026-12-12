import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { bakeMeshMap, bakeHighToLowNormalMap } from '../src/mesh-map-bake.js';
import { loadMeshMapChannels } from '../src/mesh.js';
import { bakeHighMeshMap, bakeHighMeshMaps, CHANNEL_MAP_LIMITS, idColor } from '../src/mesh-map-bake-channels.js';

const RESOLUTION = 8;

// A unit quad on z = 0 facing +z, whose UV island is the whole map: texel (row, column) sits at x = (column + 0.5) / 8
// and y = (row + 0.5) / 8, and a ray from the cage (1 m up) goes straight down.
const unitQuad = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
};
const halfIsland = { positions: Float32Array.from([0, 0, 0, 0.5, 0, 0, 0.5, 1, 0, 0, 1, 0]), uvs: Float32Array.from([0, 0, 0.5, 0, 0.5, 1, 0, 1]), indices: unitQuad.indices };

// A horizontal quad over [x0, x1] x [0, 1] at height z.
function slab(x0, x1, z, extra = {}) {
  return {
    positions: Float32Array.from([x0, 0, z, x1, 0, z, x1, 1, z, x0, 1, z]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    ...extra,
  };
}

// Left half at 0.2 m, right half at 0.5 m, as two parts.
const leftStep = slab(0, 0.5, 0.2);
const rightStep = slab(0.5, 1, 0.5);

// The same two steps as one mesh with two material slots.
const twoSlotStep = {
  positions: Float32Array.from([0, 0, 0.2, 0.5, 0, 0.2, 0.5, 1, 0.2, 0, 1, 0.2, 0.5, 0, 0.5, 1, 0, 0.5, 1, 1, 0.5, 0.5, 1, 0.5]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
  triangleMaterials: Uint32Array.from([0, 0, 1, 1]),
  materials: [
    { color: [1, 0, 0], roughness: 0.2, metallic: 1, emissionColor: [0, 1, 0] },
    { color: [0, 0, 1], roughness: 0.8, metallic: 0, emissionColor: [0, 0, 0] },
  ],
};

function texelAt(map, row, column) {
  const start = (row * map.width + column) * 4;
  return [...map.data.slice(start, start + 4)];
}

function bake(highs, name, options = {}) {
  return bakeHighMeshMap(unitQuad, highs, name, { resolution: RESOLUTION, cage: 1, ...options });
}

function assertColumns(map, leftExpected, rightExpected, message) {
  for (let row = 0; row < RESOLUTION; row++) {
    for (let column = 0; column < RESOLUTION; column++) {
      assert.deepEqual(texelAt(map, row, column), column < 4 ? leftExpected : rightExpected, `${message}, row ${row} column ${column}`);
    }
  }
}

test('height is the signed distance along the low normal, normalised to heightRange', () => {
  const unit = bake([leftStep, rightStep], 'height', { heightRange: [0, 1] });
  assertColumns(unit, [51, 51, 51, 255], [128, 128, 128, 255], 'range 0 to 1');
  const defaultRange = bake([leftStep, rightStep], 'height');
  assertColumns(defaultRange, [153, 153, 153, 255], [191, 191, 191, 255], 'default range is minus cage to cage');
  const narrow = bake([leftStep, rightStep], 'height', { heightRange: [0, 0.25] });
  assertColumns(narrow, [204, 204, 204, 255], [255, 255, 255, 255], 'a narrower range stretches and clips');
});

test('a high surface below the low one reads below the middle of a symmetric range', () => {
  const below = bake(slab(0, 1, -0.5), 'height', { heightRange: [-1, 1] });
  assert.deepEqual(texelAt(below, 3, 3), [64, 64, 64, 255]);
});

test('a ray that misses keeps the low surface: height 0, its own normal and position', () => {
  const faraway = slab(5, 6, 0.4);
  assert.deepEqual(texelAt(bake(faraway, 'height', { heightRange: [-1, 1] }), 2, 2), [128, 128, 128, 255]);
  assert.deepEqual(texelAt(bake(faraway, 'objectNormal'), 2, 2), [128, 128, 255, 255]);
  assert.deepEqual(texelAt(bake(faraway, 'position'), 2, 2), [80, 80, 0, 255]);
  assert.deepEqual(texelAt(bake(faraway, 'id'), 2, 2), [0, 0, 0, 255]);
});

test('rayDistance limits how far below the low surface a hit counts', () => {
  const deep = slab(0, 1, -0.75);
  assert.deepEqual(texelAt(bake(deep, 'height', { heightRange: [-1, 1] }), 1, 1), [32, 32, 32, 255]);
  assert.deepEqual(texelAt(bake(deep, 'height', { heightRange: [-1, 1], rayDistance: 0.5 }), 1, 1), [128, 128, 128, 255]);
});

test('id gives each high part one flat colour from the fixed palette', () => {
  assert.deepEqual(idColor(0), [242, 85, 85]);
  assert.deepEqual(idColor(1), [85, 131, 242]);
  const map = bake([leftStep, rightStep], 'id');
  assertColumns(map, [242, 85, 85, 255], [85, 131, 242, 255], 'id by part');
  const swapped = bake([rightStep, leftStep], 'id');
  assertColumns(swapped, [85, 131, 242, 255], [242, 85, 85, 255], 'part numbers follow the list order');
  assert.equal(new Set(Array.from({ length: 64 }, (_, index) => idColor(index).join())).size, 64, 'sixty four colours are all different');
});

test('id by material gives one colour per material slot across parts', () => {
  const byMaterial = bake([twoSlotStep], 'id', { idBy: 'material' });
  assertColumns(byMaterial, [242, 85, 85, 255], [85, 131, 242, 255], 'id by material');
  const byPart = bake([twoSlotStep], 'id');
  assertColumns(byPart, [242, 85, 85, 255], [242, 85, 85, 255], 'id by part ignores slots');
});

test('albedo, roughness, metallic and emission come from the material of the triangle each texel hits', () => {
  const maps = bakeHighMeshMaps(unitQuad, twoSlotStep, ['albedo', 'roughness', 'metallic', 'emission'], { resolution: RESOLUTION, cage: 1 });
  assertColumns(maps.albedo, [255, 0, 0, 255], [0, 0, 255, 255], 'albedo');
  assertColumns(maps.roughness, [51, 51, 51, 255], [204, 204, 204, 255], 'roughness');
  assertColumns(maps.metallic, [255, 255, 255, 255], [0, 0, 0, 255], 'metallic');
  assertColumns(maps.emission, [0, 255, 0, 255], [0, 0, 0, 255], 'emission');
});

test('a part with one material and no slots uses it everywhere, and the default is a grey of 0.8', () => {
  const painted = bake(slab(0, 1, 0.3, { material: { color: [0.5, 0.25, 1], roughness: 0.4 } }), 'albedo');
  assert.deepEqual(texelAt(painted, 4, 4), [188, 137, 255, 255]);
  assert.deepEqual(texelAt(bake(slab(0, 1, 0.3), 'albedo'), 4, 4), [231, 231, 231, 255]);
  assert.deepEqual(texelAt(bake(slab(0, 1, 0.3, { material: { roughness: 0.4 } }), 'roughness'), 4, 4), [102, 102, 102, 255]);
});

test('vertex colours multiply the albedo and blend across the hit triangle', () => {
  const half = Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  const tinted = bake(slab(0, 1, 0.3, { colors: half }), 'albedo');
  assert.deepEqual(texelAt(tinted, 4, 4), [170, 170, 170, 255], '0.8 times 0.5 is 0.4 linear');
  const ramp = Float32Array.from([0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0]);
  const gradient = bake(slab(0, 1, 0.3, { colors: ramp, material: { color: [1, 1, 1] } }), 'albedo');
  assert.ok(texelAt(gradient, 4, 0)[0] < texelAt(gradient, 4, 3)[0], 'the red channel rises with x');
  assert.ok(texelAt(gradient, 4, 3)[0] < texelAt(gradient, 4, 7)[0]);
  const rgba = Float32Array.from([1, 1, 1, 0.1, 1, 1, 1, 0.1, 1, 1, 1, 0.1, 1, 1, 1, 0.1]);
  assert.deepEqual(texelAt(bake(slab(0, 1, 0.3, { colors: rgba }), 'albedo'), 4, 4), [231, 231, 231, 255], 'four numbers a vertex: alpha is ignored');
});

test('the object-space normal of a tilted high is its face normal, flipped to face the low surface', () => {
  const tilted = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0.5, 1, 1, 0.5, 0, 1, 0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
  assert.deepEqual(texelAt(bake(tilted, 'objectNormal'), 3, 3), [70, 128, 242, 255]);
  const facingDown = { ...tilted, indices: Uint32Array.from([0, 2, 1, 0, 3, 2]) };
  assert.deepEqual(texelAt(bake(facingDown, 'objectNormal'), 3, 3), [70, 128, 242, 255], 'a back face is flipped to face the low surface');
});

test('position is the hit point in object space, mapped to positionBounds', () => {
  const stepped = bake([leftStep, rightStep], 'position', { positionBounds: { min: [0, 0, 0], max: [1, 1, 1] } });
  assert.deepEqual(texelAt(stepped, 0, 0), [16, 16, 51, 255]);
  assert.deepEqual(texelAt(stepped, 7, 7), [239, 239, 128, 255]);
  const scaled = bake([leftStep, rightStep], 'position', { positionBounds: { min: [0, 0, 0], max: [2, 2, 1] } });
  assert.deepEqual(texelAt(scaled, 0, 0), [8, 8, 51, 255]);
});

test('with several high meshes the nearest hit wins, in any list order, and the lower part wins a tie', () => {
  const floor = slab(0, 1, 0.2);
  const ceiling = slab(0, 1, 0.6);
  for (const order of [[floor, ceiling], [ceiling, floor]]) {
    const maps = bakeHighMeshMaps(unitQuad, order, ['height', 'id'], { resolution: RESOLUTION, cage: 1, heightRange: [0, 1] });
    assert.deepEqual(texelAt(maps.height, 3, 3), [153, 153, 153, 255]);
    assert.deepEqual(texelAt(maps.id, 3, 3), idColor(order.indexOf(ceiling)).concat(255));
  }
  assert.deepEqual(texelAt(bake([slab(0, 1, 0.5), slab(0, 1, 0.5)], 'id'), 3, 3), [242, 85, 85, 255]);
});

test('bleed 0 leaves texels outside the island empty, bleed 2 copies the nearest island colour into a band of 2', () => {
  const steps = [leftStep];
  const bakeHalf = options => bakeHighMeshMap(halfIsland, steps, 'height', { resolution: RESOLUTION, cage: 1, heightRange: [0, 1], ...options });
  const none = bakeHalf({ bleed: 0 });
  const padded = bakeHalf({ bleed: 2 });
  for (let row = 0; row < RESOLUTION; row++) {
    for (let column = 0; column < RESOLUTION; column++) {
      assert.deepEqual(texelAt(none, row, column), column < 4 ? [51, 51, 51, 255] : [0, 0, 0, 255], `bleed 0, row ${row} column ${column}`);
      assert.deepEqual(texelAt(padded, row, column), column < 6 ? [51, 51, 51, 255] : [0, 0, 0, 255], `bleed 2, row ${row} column ${column}`);
    }
  }
});

test('the same input gives the same bytes, and the existing maps keep the bytes they had on main', () => {
  const first = bakeHighMeshMaps(unitQuad, [leftStep, rightStep], ['objectNormal', 'height', 'position', 'id', 'albedo'], { resolution: 16, cage: 1 });
  const second = bakeHighMeshMaps(unitQuad, [leftStep, rightStep], ['objectNormal', 'height', 'position', 'id', 'albedo'], { resolution: 16, cage: 1 });
  for (const name of Object.keys(first)) assert.deepEqual(first[name].data, second[name].data, name);

  const low = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 0.5, 0.4]),
    uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0.5]),
    indices: Uint32Array.from([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
  };
  const high = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 0.5, 0.15, 0, 0.5, 0.15, 0, 1, 0, 1, 1, 0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 3, 2, 5, 3, 5, 4]),
  };
  const digest = map => createHash('sha256').update(map.data).digest('hex').slice(0, 16);
  assert.equal(digest(bakeMeshMap(low, 'curvature', { resolution: 32 })), 'f6d864190ab9861b');
  assert.equal(digest(bakeMeshMap(low, 'ao', { resolution: 32 })), 'df894663e850afa3');
  assert.equal(digest(bakeMeshMap(low, 'thickness', { resolution: 32 })), 'fefee05726f54062');
  assert.equal(digest(bakeHighToLowNormalMap(low, high, { resolution: 32, cage: 0.5 })), '68f5a5b8ad6c6d29');
});

test('the loader in the mesh add-on gives the same functions', async () => {
  const loaded = await loadMeshMapChannels();
  assert.equal(loaded.bakeHighMeshMaps, bakeHighMeshMaps);
});

test('sizes are bounded and bad values are refused with what to pass instead', () => {
  assert.throws(() => bake(leftStep, 'height', { resolution: 4096 }), /resolution: got 4096; expected a number from 1 to 2048/);
  assert.throws(() => bake(leftStep, 'height', { resolution: 2.5 }), /resolution.*whole number/);
  assert.throws(() => bake(leftStep, 'height', { cage: -1 }), /cage/);
  assert.throws(() => bake(leftStep, 'height', { bleed: 65 }), /bleed/);
  assert.throws(() => bake(leftStep, 'shininess'), /maps: got \["shininess"\]; expected one of objectNormal, height/);
  assert.throws(() => bake(leftStep, 'id', { idBy: 'colour' }), /idBy: got "colour"; expected "part" .* "material"/);
  assert.throws(() => bake(leftStep, 'height', { heightRange: [1, 0] }), /heightRange.*lowest < highest/);
  assert.throws(() => bake(leftStep, 'position', { positionBounds: { min: [0, 0, 0], max: [1, 0, 1] } }), /positionBounds.*min below max/);
  assert.throws(() => bake([], 'height'), /highMeshes: got 0; expected one high mesh or a list of 1 to 64/);
  const tooMany = Array.from({ length: CHANNEL_MAP_LIMITS.highParts + 1 }, () => leftStep);
  assert.throws(() => bake(tooMany, 'height'), /highMeshes: got 65/);
  const manyParts = Array.from({ length: CHANNEL_MAP_LIMITS.highParts }, () => leftStep);
  assert.throws(() => bakeHighMeshMap(unitQuad, manyParts, 'height', { resolution: 2048 }), /would cast .* rays.*Pass a smaller resolution or fewer rays/);
  assert.throws(() => bake(slab(0, 1, 0.3, { material: { roughness: 2 } }), 'roughness'), /highMeshes\[0\]\.material\.roughness: got 2; expected a number from 0 to 1/);
  assert.throws(() => bake(slab(0, 1, 0.3, { material: { color: [1, 2, 0] } }), 'albedo'), /material\.color.*three numbers from 0 to 1/);
  assert.throws(() => bake(slab(0, 1, 0.3, { colors: new Float32Array(5) }), 'albedo'), /colors: got 5; expected 12 \(rgb\) or 16 \(rgba\)/);
  assert.throws(() => bake({ ...twoSlotStep, triangleMaterials: Uint32Array.from([0, 0, 1]) }, 'albedo'), /triangleMaterials.*one material slot number for each of the 4 triangles/);
  assert.throws(() => bake({ ...twoSlotStep, triangleMaterials: Uint32Array.from([0, 0, 1, 2]) }, 'albedo'), /triangleMaterials: got 2; expected a whole number from 0 to 1/);
  assert.throws(() => bake({ ...twoSlotStep, material: {} }, 'albedo'), /either one `material`/);
  assert.throws(() => bakeHighMeshMap({ positions: unitQuad.positions }, leftStep, 'height'), /UVs/);
});
