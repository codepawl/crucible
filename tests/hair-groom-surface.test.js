import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { GROOM_LIMITS } from '../src/hair-groom.js';
import { appendAddedStrands } from '../src/hair-groom-surface.js';
import { surfaceTriangles } from '../src/hair.js';
import { sphere } from '../src/geometry.js';

const SEGMENTS = 4;
const RINGS = SEGMENTS + 1;
const SIDES = 3;
const COUNT = 60;
const HEAD_RADIUS = 0.5;
const HEAD_CENTRE = [0, 1, 0];
const CROWN = [0, 1.5, 0];
const CROWN_IN_HEAD_SPACE = [0, 1, 0];
const WORLD_PER_HEAD_UNIT = HEAD_RADIUS;

function groomRecipe(groom, extra = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [
      { id: 'head', geometry: 'head', material: 'fur', translation: HEAD_CENTRE, scale: [HEAD_RADIUS, HEAD_RADIUS, HEAD_RADIUS] },
      { id: 'fur', geometry: 'strands', material: 'fur' },
    ],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: COUNT, length: 0.2, segments: SEGMENTS, droop: 0, groom, ...extra }] },
  };
}

function hairPositions(groom, extra) {
  return createAgentScene(groomRecipe(groom, extra)).parts.find(part => part.name === 'fur').geometry.positions;
}

// Ring centres of every strand in world space (the mean of each ring's corners).
function strandRings(positions) {
  const strandCount = positions.length / (RINGS * SIDES * 3);
  return Array.from({ length: strandCount }, (_, strand) => Array.from({ length: RINGS }, (_, ring) => {
    const centre = [0, 0, 0];
    for (let corner = 0; corner < SIDES; corner++) {
      const offset = ((strand * RINGS + ring) * SIDES + corner) * 3;
      for (let axis = 0; axis < 3; axis++) centre[axis] += positions[offset + axis] / SIDES;
    }
    return centre;
  }));
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const addStroke = { type: 'add', center: CROWN_IN_HEAD_SPACE, radius: 0.4, strength: 1, falloff: 'constant', count: 10, seed: 3 };
const slideStroke = { type: 'slide', center: CROWN_IN_HEAD_SPACE, radius: 0.6, strength: 1, falloff: 'constant', direction: [1, 0, 0] };
const plainRings = strandRings(hairPositions([]));

test('an add stroke grows its count of strands on the surface under the brush and leaves the others alone', () => {
  const grown = strandRings(hairPositions([addStroke]));
  assert.equal(grown.length, COUNT + addStroke.count);
  grown.slice(0, COUNT).forEach((rings, index) => assert.deepEqual(rings, plainRings[index]));
  for (const rings of grown.slice(COUNT)) {
    assert.ok(distance(rings[0], CROWN) < addStroke.radius * WORLD_PER_HEAD_UNIT, 'root is inside the brush');
    assert.ok(Math.abs(distance(rings[0], HEAD_CENTRE) - HEAD_RADIUS) < 0.03, 'root sits on the head surface');
  }
});

test('an add stroke repeats exactly for the same seed and differs for another', () => {
  const first = hairPositions([addStroke]);
  assert.deepEqual(Buffer.from(hairPositions([addStroke]).buffer), Buffer.from(first.buffer));
  assert.notDeepEqual(Buffer.from(hairPositions([{ ...addStroke, seed: 4 }]).buffer), Buffer.from(first.buffer));
});

test('an add stroke over empty air adds nothing', () => {
  assert.equal(strandRings(hairPositions([{ ...addStroke, center: [50, 50, 50] }])).length, COUNT);
});

test('a slide stroke moves roots along the surface toward its direction and keeps each strand shape', () => {
  const slid = strandRings(hairPositions([slideStroke]));
  let moved = 0;
  slid.forEach((rings, index) => {
    const before = plainRings[index];
    if (distance(before[0], CROWN) >= slideStroke.radius * WORLD_PER_HEAD_UNIT) {
      assert.deepEqual(rings, before);
      return;
    }
    moved += 1;
    assert.ok(rings[0][0] > before[0][0], 'root moved toward +x');
    assert.ok(Math.abs(distance(rings[0], HEAD_CENTRE) - HEAD_RADIUS) < 0.03, 'root stays on the surface');
    rings.forEach((point, ring) => assert.ok(distance(point.map((value, axis) => value - rings[0][axis]), before[ring].map((value, axis) => value - before[0][axis])) < 1e-6));
  });
  assert.ok(moved > 0);
});

test('add and slide refuse bad input with what to pass', () => {
  assert.throws(() => hairPositions([{ ...addStroke, count: 0 }]), /count.*1 to 64/);
  assert.throws(() => hairPositions([{ ...addStroke, direction: [1, 0, 0] }]), /direction/);
  assert.throws(() => hairPositions([{ type: 'slide', center: CROWN_IN_HEAD_SPACE, radius: 0.1 }]), /direction/);
  assert.throws(() => hairPositions([{ type: 'slide', center: CROWN_IN_HEAD_SPACE, radius: 0.1, direction: [0, 0, 0] }]), /not \[0, 0, 0\]/);
  assert.throws(() => hairPositions(Array.from({ length: 65 }, () => ({ ...addStroke, count: 64 }))), /4096 strands or fewer/);
  assert.throws(() => hairPositions([slideStroke], { skinned: true }), /slide/);
});

test('a hair system takes up to the stroke limit and refuses one more', () => {
  const stroke = { type: 'smooth', center: CROWN_IN_HEAD_SPACE, radius: 0.1, strength: 0.1 };
  assert.equal(GROOM_LIMITS.maxStrokes, 256);
  assert.doesNotThrow(() => hairPositions(Array.from({ length: GROOM_LIMITS.maxStrokes }, () => stroke)));
  assert.throws(() => hairPositions(Array.from({ length: GROOM_LIMITS.maxStrokes + 1 }, () => stroke)));
});

test('strands an add stroke grows are not shaped by strokes before it, only by strokes after it', () => {
  const bareFirst = { type: 'cut', center: CROWN_IN_HEAD_SPACE, radius: 0.8, strength: 1, falloff: 'constant' };
  const tipReach = rings => distance(rings.at(-1), rings[0]);
  const addedAfterCut = strandRings(hairPositions([bareFirst, addStroke])).slice(COUNT);
  const addedBeforeCut = strandRings(hairPositions([addStroke, bareFirst])).slice(COUNT);
  assert.ok(addedAfterCut.every(rings => tipReach(rings) > 0.15), 'grows full length after the cut');
  assert.ok(addedBeforeCut.every(rings => tipReach(rings) < 0.01), 'a later cut shortens them');
});

function hairHash(groom, extra) {
  const positions = hairPositions(groom, extra);
  return createHash('sha256').update(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength)).digest('hex');
}

test('the six older stroke types keep their exact bytes, and add and slide are pinned too', () => {
  const olderTypes = ['comb', 'cut', 'length', 'puff', 'smooth', 'pinch'];
  const older = olderTypes.map((type, index) => ({ type, center: [0.1 * index - 0.2, 1, 0.3], radius: 0.8, strength: 0.7, falloff: 'smooth', ...(type === 'comb' && { direction: [1, 0, 0] }) }));
  assert.equal(hairHash(older, { droop: 0 }), 'ba1f9b299ed3978115c07378c6e766cf19708128a9e48d9889db9824fef2a476');
  const surfaceStrokes = [addStroke, { ...slideStroke, direction: [0, 0, 1] }, { ...addStroke, center: [0.3, 0.9, 0.2], seed: 9 }];
  // The add bytes changed once, when added strands began to be drawn by area down the surface tree instead of from a list of
  // the triangles under the brush (#3881, unreleased); the six older strokes above did not change.
  assert.equal(hairHash(surfaceStrokes), '0105d293f7ca90dc7a6da3a625aa554bfbc0e59ec723d8936434c7a746aca003');
});

const WORST_CASE_SURFACE_SECONDS = 15;

function worstCaseRecipe(strokeCount, hairCount) {
  const recipe = groomRecipe(Array.from({ length: strokeCount }, (_, index) => ({ type: 'slide', center: [Math.sin(index), Math.cos(index), 0.2], radius: 1, strength: 1, falloff: 'smooth', direction: [1, 0.2, Math.sin(index)] })));
  recipe.geometries[0] = { id: 'head', type: 'sphere', segments: 128, rings: 64 };
  recipe.particles.systems[0].count = hairCount;
  return recipe;
}

test('256 wide slide strokes on 2000 strands of a 16k triangle surface build quickly', () => {
  const started = performance.now();
  const scene = createAgentScene(worstCaseRecipe(GROOM_LIMITS.maxStrokes, 2000));
  const seconds = (performance.now() - started) / 1000;
  assert.ok(scene.parts.find(part => part.name === 'fur').geometry.positions.length > 0);
  assert.ok(seconds < WORST_CASE_SURFACE_SECONDS, `built in ${seconds.toFixed(1)} s, expected under ${WORST_CASE_SURFACE_SECONDS} s`);
  console.log(`worst case slide build: ${seconds.toFixed(2)} s`);
});

test('slide strokes over the work budget are refused with the numbers and what to reduce', () => {
  const growers = Array.from({ length: 64 }, (_, index) => ({ ...addStroke, count: 64, seed: index }));
  const recipe = worstCaseRecipe(192, 2000);
  recipe.particles.systems[0].groom = [...growers, ...recipe.particles.systems[0].groom];
  assert.throws(() => createAgentScene(recipe), /got "1170432 strand moves".*at most 1000000 \(192 slide strokes times 6096 strands.*use 164 slide strokes or fewer, or fewer add strokes/);
});

test('a hair system takes 128 slide and 128 add strokes together and refuses the 257th stroke', () => {
  const mixed = Array.from({ length: GROOM_LIMITS.maxStrokes }, (_, index) => (index % 2 ? { ...addStroke, count: 1, seed: index } : { ...slideStroke, radius: 0.2 }));
  assert.doesNotThrow(() => hairPositions(mixed));
  assert.throws(() => hairPositions([...mixed, slideStroke]), /257 entries.*at most 256/);
});

function pointAround(index) {
  return [Math.sin(index * 12.9) * 0.5, 1 + Math.cos(index * 7.1) * 0.5, Math.sin(index * 3.3) * 0.5];
}

function wideRecipe(geometry, addRadius, slideRadius) {
  const adds = Array.from({ length: 64 }, (_, index) => ({ type: 'add', center: pointAround(index), radius: addRadius, strength: 1, falloff: 'constant', count: 64, seed: index + 1 }));
  const slides = Array.from({ length: 150 }, (_, index) => ({ type: 'slide', center: pointAround(index), radius: slideRadius, strength: 1, falloff: 'constant', direction: [1, 0, 0] }));
  const recipe = groomRecipe([...adds, ...slides], { count: 2000 });
  recipe.geometries[0] = { id: 'head', ...geometry };
  return recipe;
}

// Wall time depends on the machine, so each row's limit is scaled by how long one reference build (the big sphere
// with a single comb stroke, 3.8 s where the rows were measured) takes in this process. A runner three times slower
// gets three times the limit. The margin stays under the gap to the version that walked every triangle under each
// brush, which took 17 to 23 s, 7.9 s and 6.9 s on these rows where this one takes 7.1, 4.0 and 3.0 s.
const REFERENCE_SECONDS_WHERE_MEASURED = 3.8;
const MARGIN = 1.7;
let machineSpeedFactor = null;

function speedFactor() {
  if (machineSpeedFactor === null) {
    const referenceSeconds = buildSeconds(combOnlyRecipe({ type: 'sphere', segments: 512, rings: 256 }));
    machineSpeedFactor = Math.max(1, referenceSeconds / REFERENCE_SECONDS_WHERE_MEASURED);
  }
  return machineSpeedFactor;
}

function buildSeconds(recipe) {
  const started = performance.now();
  const scene = createAgentScene(recipe);
  assert.ok(scene.parts.find(part => part.name === 'fur').geometry.positions.length > 0);
  return (performance.now() - started) / 1000;
}

function combOnlyRecipe(geometry) {
  const recipe = groomRecipe([{ type: 'comb', center: [0, 1, 0], radius: 0.5, direction: [1, 0, 0] }], { count: 2000 });
  recipe.geometries[0] = { id: 'head', ...geometry };
  return recipe;
}

const WIDE_ROWS = [
  { name: 'a 262k triangle sphere', geometry: { type: 'sphere', segments: 512, rings: 256 }, addRadius: 2, slideRadius: 1, measuredSeconds: 7.1 },
  { name: 'a 65k triangle head', geometry: { type: 'sphere', segments: 256, rings: 128 }, addRadius: 2, slideRadius: 1, measuredSeconds: 4.0 },
  { name: 'a 64 by 64 plane with radius 50 strokes', geometry: { type: 'plane', segments: 64 }, addRadius: 50, slideRadius: 50, measuredSeconds: 3.0 },
];

for (const row of WIDE_ROWS) {
  test(`64 wide adds and 150 slides on ${row.name} build in bounded time`, () => {
    const allowedSeconds = row.measuredSeconds * MARGIN * speedFactor();
    const seconds = buildSeconds(wideRecipe(row.geometry, row.addRadius, row.slideRadius));
    assert.ok(seconds < allowedSeconds, `built in ${seconds.toFixed(1)} s, expected under ${allowedSeconds.toFixed(1)} s (this machine is ${speedFactor().toFixed(1)} times slower than where the rows were measured)`);
    console.log(`${row.name}: ${seconds.toFixed(1)} s of ${allowedSeconds.toFixed(1)} s allowed`);
  });
}

test('add strokes that make the surface tree work too hard are refused with the numbers and what to reduce', () => {
  const geometry = sphere(384, 192);
  const surface = surfaceTriangles(geometry.positions, geometry.normals, geometry.indices);
  const strokes = Array.from({ length: GROOM_LIMITS.maxStrokes }, (_, index) => ({ type: 'add', center: [0, 1, 0], radius: 0.9, strength: 1, falloff: 'constant', count: 1, seed: index }));
  assert.throws(() => appendAddedStrands({ count: 0 }, surface, { spread: 0.1, length: [0.1, 0.2] }, strokes, 'particles.systems[0]'), /got "\d+ box visits".*at most 250000.*fewer add strokes, smaller add radii/);
});

function meanRootTravel(slideStrokes, brushRadius) {
  const patch = { type: 'add', center: CROWN_IN_HEAD_SPACE, radius: 0.2, strength: 1, falloff: 'constant', count: 40, seed: 7 };
  const build = groom => {
    const recipe = groomRecipe(groom, { count: 1 });
    recipe.geometries[0] = { id: 'head', type: 'sphere', segments: 48, rings: 32 };
    const positions = createAgentScene(recipe).parts.find(part => part.name === 'fur').geometry.positions;
    const roots = [];
    for (let strand = 0; strand * RINGS * SIDES * 3 < positions.length; strand++) {
      const base = strand * RINGS * SIDES * 3;
      roots.push([0, 1, 2].map(axis => (positions[base + axis] + positions[base + 3 + axis] + positions[base + 6 + axis]) / 3));
    }
    return roots;
  };
  const before = build([patch]);
  const after = build([patch, ...slideStrokes]);
  const travels = before.slice(1).map((root, index) => Math.hypot(...root.map((value, axis) => after[index + 1][axis] - value)));
  return travels.reduce((sum, value) => sum + value, 0) / travels.length / brushRadius;
}

test('a drag of two brush radii with the default smooth falloff moves the roots under it about one radius', () => {
  const dabs = [-0.2, -0.1, 0, 0.1, 0.2].map(x => ({ type: 'slide', center: [x, 1, 0], radius: 0.2, strength: 1, falloff: 'smooth', direction: [1, 0, 0] }));
  const travel = meanRootTravel(dabs, 0.2 * WORLD_PER_HEAD_UNIT);
  assert.ok(travel > 0.8 && travel < 1.6, `mean root travel was ${travel.toFixed(2)} brush radii, expected 0.8 to 1.6`);
});
