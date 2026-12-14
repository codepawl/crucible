import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { groomStrands, normalizeGroomFields } from '../src/hair-groom.js';

const SEGMENTS = 4;
const RINGS = SEGMENTS + 1;
const SIDES = 3;
const COUNT = 60;
const NODE_SCALE = 0.5;
const NODE_LIFT = 1;

function groomRecipe(system = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [
      { id: 'head', geometry: 'head', material: 'fur', translation: [0, NODE_LIFT, 0], scale: [NODE_SCALE, NODE_SCALE, NODE_SCALE] },
      { id: 'fur', geometry: 'strands', material: 'fur' },
    ],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: COUNT, length: 0.2, segments: SEGMENTS, droop: 0, ...system }] },
  };
}

// Ring centres of every strand in world space (the mean of each ring's three vertices).
function strandRings(scene) {
  const part = scene.parts.find(candidate => candidate.name === 'fur');
  const positions = part.geometry.positions;
  const strands = [];
  for (let strand = 0; strand < COUNT; strand++) {
    const rings = [];
    for (let ring = 0; ring < RINGS; ring++) {
      const centre = [0, 0, 0];
      for (let corner = 0; corner < SIDES; corner++) {
        const offset = ((strand * RINGS + ring) * SIDES + corner) * 3;
        for (let axis = 0; axis < 3; axis++) centre[axis] += positions[offset + axis] / SIDES;
      }
      rings.push(centre);
    }
    strands.push(rings);
  }
  return strands;
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const segmentLengths = rings => rings.slice(1).map((point, index) => distance(point, rings[index]));
const meanTipDistance = (strands, centreIndex) => strands.reduce((sum, rings) => sum + distance(rings.at(-1), strands[centreIndex].at(-1)), 0) / strands.length;
const plainStrands = strandRings(createAgentScene(groomRecipe()));

test('a recipe with none of the new fields, or empty groom, keeps the exact bytes', () => {
  const plain = createAgentScene(groomRecipe()).parts.find(part => part.name === 'fur').geometry.positions;
  const empty = createAgentScene(groomRecipe({ groom: [] })).parts.find(part => part.name === 'fur').geometry.positions;
  assert.deepEqual(Buffer.from(empty.buffer), Buffer.from(plain.buffer));
});

test('comb turns the tips toward the direction and keeps every segment length', () => {
  const direction = [1, 0, 0];
  const combed = strandRings(createAgentScene(groomRecipe({ groom: [{ type: 'comb', center: [0, 0, 0], radius: 5, strength: 1, falloff: 'constant', direction }] })));
  plainStrands.forEach((rings, index) => {
    segmentLengths(rings).forEach((length, segment) => {
      assert.ok(Math.abs(length - segmentLengths(combed[index])[segment]) < 1e-5, 'segment length is kept');
    });
    assert.ok(distance(combed[index][0], rings[0]) < 1e-6, 'the root stays on the surface');
    const alongBefore = (rings.at(-1)[0] - rings[0][0]);
    const alongAfter = (combed[index].at(-1)[0] - combed[index][0][0]);
    assert.ok(alongAfter > alongBefore, 'the tip leans toward +x');
  });
});

test('cut shortens only the strands whose tips are inside the sphere', () => {
  // Strokes are written in the surface node's space: world centre (0, 1.5, 0) and radius 0.4.
  const stroke = { type: 'cut', center: [0, 1, 0], radius: 0.8, strength: 1, falloff: 'linear' };
  const worldCentre = [0, NODE_LIFT + 0.5, 0];
  const worldRadius = stroke.radius * NODE_SCALE;
  const cut = strandRings(createAgentScene(groomRecipe({ groom: [stroke] })));
  let shortened = 0;
  plainStrands.forEach((rings, index) => {
    const reach = distance(rings.at(-1), worldCentre);
    if (reach > worldRadius * 0.9 && reach < worldRadius) return;
    const inside = reach < worldRadius;
    const before = distance(rings[0], rings.at(-1));
    const after = distance(cut[index][0], cut[index].at(-1));
    if (inside) {
      shortened += 1;
      assert.ok(after < before - 1e-6);
    } else {
      assert.ok(Math.abs(after - before) < 1e-5, 'a strand outside keeps its length');
    }
  });
  assert.ok(shortened > 0 && shortened < COUNT, `the sphere catches some strands (${shortened})`);
});

test('clump lowers the mean tip distance to the clump centre strands', () => {
  const clump = { count: 1, amount: 1, taper: 1, seed: 3 };
  const clumped = strandRings(createAgentScene(groomRecipe({ clump })));
  // One clump: its centre strand is the seeded pick, so the tips converge on it.
  let centre = 0;
  let best = Infinity;
  clumped.forEach((rings, index) => {
    const spread = meanTipDistance(clumped, index);
    if (spread < best) {
      best = spread;
      centre = index;
    }
  });
  assert.ok(best < meanTipDistance(plainStrands, centre) * 0.8, `${best} against ${meanTipDistance(plainStrands, centre)}`);
  clumped.forEach(rings => assert.ok(rings.every(point => point.every(Number.isFinite))));
});

test('a strand rooted at a guide root takes the guide shape', () => {
  const scale = NODE_SCALE;
  const rootWorld = plainStrands[7][0];
  const rootLocal = rootWorld.map((value, axis) => (value - (axis === 1 ? NODE_LIFT : 0)) / scale);
  const bend = [[0, 0, 0], [0.1, 0.1, 0], [0.2, 0, 0], [0.3, 0.1, 0], [0.4, 0, 0]].map(offset => rootLocal.map((value, axis) => value + offset[axis]));
  const shaped = strandRings(createAgentScene(groomRecipe({ guides: [bend, bend.map(point => point.map((value, axis) => value + (axis === 0 ? 0.01 : 0)))] })));
  const expected = bend.map(point => [point[0] * scale, point[1] * scale + NODE_LIFT, point[2] * scale]);
  shaped[7].forEach((point, ring) => assert.ok(distance(point, expected[ring]) < 1e-4, `ring ${ring}`));
});

test('guides, clump and groom repeat after a seek back', () => {
  const recipe = groomRecipe({
    guides: [[[0, 1, 0], [0, 1.2, 0]], [[0, -1, 0], [0.2, -1.2, 0]]],
    clump: { count: 4, amount: 0.5, taper: 0.5, seed: 9 },
    groom: [{ type: 'puff', center: [0, 1, 0], radius: 2, strength: 0.5 }, { type: 'smooth', center: [0, 0, 0], radius: 2 }, { type: 'pinch', center: [0, 1, 0], radius: 2 }],
    sway: 0.05,
  });
  const scene = createAgentScene(recipe);
  const first = Buffer.from(scene.parts.find(part => part.name === 'fur').geometry.positions.buffer.slice(0));
  scene.sampleMotion(0.7);
  scene.sampleMotion(0);
  const again = Buffer.from(scene.parts.find(part => part.name === 'fur').geometry.positions.buffer.slice(0));
  assert.deepEqual(again, first);
  const fresh = createAgentScene(recipe).parts.find(part => part.name === 'fur').geometry.positions;
  assert.deepEqual(Buffer.from(fresh.buffer), first);
});

test('bad guides, clump and groom values are refused and name the fix', () => {
  const refused = (system, pattern) => assert.throws(() => createAgentScene(groomRecipe(system)), pattern);
  refused({ guides: [[[0, 0, 0]]] }, /guides\[0\]: got "1 points"; expected a polyline of 2 to 9 points/);
  refused({ guides: Array.from({ length: 65 }, () => [[0, 0, 0], [0, 1, 0]]) }, /guides: got "65 entries"; expected an array of at most 64/);
  refused({ guides: [Array.from({ length: 10 }, () => [0, 0, 0])] }, /guides\[0\]: got "10 entries"; expected an array of at most 9/);
  refused({ clump: { count: 300 } }, /clump\.count: got 300; expected a whole number from 1 to 256/);
  refused({ clump: { amount: 2 } }, /clump\.amount: got 2; expected a number from 0 to 1/);
  refused({ groom: [{ type: 'brush', center: [0, 0, 0], radius: 1 }] }, /groom\[0\]\.type: got "brush"; expected one of comb, cut, length, puff, smooth, pinch, add, slide, curl, frizz, noise, trim, resample, straighten, roll/);
  refused({ groom: [{ type: 'comb', center: [0, 0, 0], radius: 1 }] }, /groom\[0\]\.direction: got undefined; expected an array of 3 numbers/);
  refused({ groom: [{ type: 'cut', center: [0, 0, 0], radius: 1, direction: [0, 1, 0] }] }, /groom\[0\]\.direction: .*left out unless the type is comb/);
  refused({ groom: Array.from({ length: 257 }, () => ({ type: 'cut', center: [0, 0, 0], radius: 1 })) }, /groom: got "257 entries"; expected an array of at most 256/);
});

// Texture strokes (#3881): curl, frizz and noise act on every strand and leave the root alone.
const textureStrands = Array.from({ length: 24 }, (_, strand) => Array.from({ length: 5 }, (_, ring) => [strand * 0.03, 1 + ring * 0.05, (strand % 5) * 0.02]));
const textureRoots = textureStrands.map(() => [0, 1, 0]);
function textured(stroke) {
  const { groom } = normalizeGroomFields({ groom: [stroke] }, 'system');
  return groomStrands(textureStrands, textureRoots, 4, { groom });
}
const biggestMove = (after, before) => Math.max(...after.flatMap((points, strand) => points.map((point, ring) => distance(point, before[strand][ring]))));
const rootsHold = after => after.forEach((points, strand) => assert.deepEqual(points[0], textureStrands[strand][0]));

test('curl keeps every point within its radius of the centreline and the root fixed', () => {
  const radius = 0.02;
  const after = textured({ type: 'curl', radius, turns: 2, phase: 0.5, seed: 4 });
  rootsHold(after);
  assert.ok(biggestMove(after, textureStrands) <= radius + 1e-9);
  assert.ok(biggestMove(after, textureStrands) > radius * 0.5, 'the tip actually winds out');
});

test('frizz and noise keep the root fixed and stay within their amount', () => {
  for (const type of ['frizz', 'noise']) {
    const after = textured({ type, amount: 0.03, seed: 2 });
    rootsHold(after);
    const moved = biggestMove(after, textureStrands);
    assert.ok(moved <= 0.03 + 1e-9, `${type} stays inside amount (${moved})`);
    assert.ok(moved > 0.003, `${type} moves the tips`);
  }
});

test('frizz fraction moves only some strands', () => {
  const after = textured({ type: 'frizz', amount: 0.03, fraction: 0.5 });
  const moved = after.filter((points, strand) => distance(points.at(-1), textureStrands[strand].at(-1)) > 0);
  assert.ok(moved.length > 0 && moved.length < textureStrands.length, `${moved.length} of ${textureStrands.length}`);
});

test('texture strokes give the same bytes for the same seed and other bytes for another seed', () => {
  for (const stroke of [{ type: 'curl', phase: 1 }, { type: 'frizz' }, { type: 'noise' }]) {
    const first = JSON.stringify(textured({ ...stroke, seed: 7 }));
    assert.equal(JSON.stringify(textured({ ...stroke, seed: 7 })), first);
    assert.notEqual(JSON.stringify(textured({ ...stroke, seed: 8 })), first, stroke.type);
  }
});

test('bad texture options are refused with the range', () => {
  const refused = (stroke, pattern) => assert.throws(() => normalizeGroomFields({ groom: [stroke] }, 'system'), pattern);
  refused({ type: 'curl', turns: 99 }, /groom\[0\]\.turns: got 99; expected a number from 0\.25 to 16/);
  refused({ type: 'curl', radius: 0 }, /groom\[0\]\.radius: got 0; expected a number from 0\.0001 to 100/);
  refused({ type: 'curl', phase: 2 }, /groom\[0\]\.phase: got 2; expected a number from 0 to 1/);
  refused({ type: 'frizz', fraction: -1 }, /groom\[0\]\.fraction: got -1; expected a number from 0 to 1/);
  refused({ type: 'noise', scale: 0 }, /groom\[0\]\.scale: got 0; expected a number from 0\.001 to 100/);
  refused({ type: 'noise', seed: 1.5 }, /groom\[0\]\.seed: got 1\.5; expected a whole number/);
  refused({ type: 'noise', center: [0, 0, 0] }, /center/);
});

test('the 257th stroke is refused when the strokes are textures', () => {
  const strokes = Array.from({ length: 257 }, () => ({ type: 'noise' }));
  assert.throws(() => normalizeGroomFields({ groom: strokes }, 'system'), /groom: got "257 entries"; expected an array of at most 256/);
  assert.equal(normalizeGroomFields({ groom: strokes.slice(0, 32) }, 'system').groom.length, 32);
});

test('a curl stroke in a scene builds, moves the strands and keeps the roots', () => {
  const stroke = { type: 'curl', radius: 0.05, turns: 2 };
  const curled = strandRings(createAgentScene(groomRecipe({ groom: [stroke] })));
  const worldRadius = 0.05 * NODE_SCALE;
  let widest = 0;
  plainStrands.forEach((rings, index) => {
    assert.ok(distance(curled[index][0], rings[0]) < 1e-5, 'the root stays on the surface');
    rings.forEach((point, ring) => { widest = Math.max(widest, distance(point, curled[index][ring])); });
  });
  assert.ok(widest > worldRadius * 0.3, `strands differ from the plain ones (${widest})`);
  assert.ok(widest <= worldRadius + 1e-4, 'the curl radius is in the surface node space');
  assert.deepEqual(strandRings(createAgentScene(groomRecipe({ groom: [stroke] }))), curled);
});

// Shape strokes (#3752): trim, resample, straighten and roll on known strands.
const TOLERANCE = 1e-6;
const bent = [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 1, 2], [0, 1, 3]];
function shaped(stroke, strands = [bent]) {
  const { groom } = normalizeGroomFields({ groom: [stroke] }, 'system');
  return groomStrands(strands, strands.map(() => [0, 1, 0]), 4, { groom });
}
const pathLength = points => points.slice(1).reduce((sum, point, ring) => sum + distance(point, points[ring]), 0);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < TOLERANCE, `${message ?? ''} ${actual} vs ${expected}`);

test('trim by length cuts the strand to exactly that length and keeps its points and shape', () => {
  const [trimmed] = shaped({ type: 'trim', length: 2 });
  assert.equal(trimmed.length, bent.length);
  near(pathLength(trimmed), 2);
  assert.deepEqual(trimmed[0], bent[0]);
  assert.ok(distance(trimmed.at(-1), [0, 1, 1]) < TOLERANCE, 'the new tip is 2 m along the path');
  trimmed.slice(1).forEach((point, ring) => near(distance(point, trimmed[ring]), 0.5));
});

test('trim by fraction, and a trim longer than the strand leaves it alone', () => {
  near(pathLength(shaped({ type: 'trim', fraction: 0.5 })[0]), 2);
  assert.deepEqual(shaped({ type: 'trim', length: 99 })[0], bent);
  assert.deepEqual(shaped({ type: 'trim', fraction: 1 })[0], bent);
});

test('resample spaces the points evenly along the path and keeps both ends', () => {
  const uneven = [[0, 0, 0], [0, 0.1, 0], [0, 0.2, 0], [0, 0.3, 0], [0, 2, 0]];
  const [resampled] = shaped({ type: 'resample' }, [uneven]);
  assert.deepEqual(resampled[0], uneven[0]);
  assert.deepEqual(resampled.at(-1), uneven.at(-1));
  resampled.slice(1).forEach((point, ring) => near(distance(point, resampled[ring]), 0.5));
  const [again] = shaped({ type: 'resample' }, [resampled]);
  again.forEach((point, ring) => assert.ok(distance(point, resampled[ring]) < TOLERANCE, 'resampling twice changes nothing'));
});

test('straighten 1 makes the points collinear from root to tip, 0 changes nothing, 0.5 sits between', () => {
  const [straight] = shaped({ type: 'straighten', amount: 1 });
  const length = pathLength(bent);
  let travelled = 0;
  straight.forEach((point, ring) => {
    if (ring) travelled += distance(bent[ring], bent[ring - 1]);
    const along = travelled / length;
    assert.ok(distance(point, [0, 1 * along, 3 * along]) < TOLERANCE, `ring ${ring}`);
  });
  assert.deepEqual(shaped({ type: 'straighten', amount: 0 })[0], bent);
  const [half] = shaped({ type: 'straighten', amount: 0.5 });
  half.forEach((point, ring) => assert.ok(distance(point, [0, (bent[ring][1] + straight[ring][1]) / 2, (bent[ring][2] + straight[ring][2]) / 2]) < TOLERANCE));
});

test('roll leaves the root part unchanged and turns the tip about the axis', () => {
  const rod = [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [0, 4, 0]];
  const [rolled] = shaped({ type: 'roll', axis: [0, 0, 1], angle: Math.PI / 2, fraction: 0.5 }, [rod]);
  assert.deepEqual(rolled.slice(0, 3), rod.slice(0, 3));
  assert.ok(Math.abs(rolled[3][0]) > 0.1, 'the tip end leaves the line');
  near(rolled[3][2], 0);
  near(rolled.at(-1)[2], 0);
  rolled.slice(1).forEach((point, ring) => near(distance(point, rolled[ring]), 1, 'segment lengths stay'));
  const [reversed] = shaped({ type: 'roll', axis: [0, 0, 1], angle: -Math.PI / 2, fraction: 0.5 }, [rod]);
  assert.ok(rolled[3][0] * reversed[3][0] < 0, 'the angle sign picks the side');
  const [short] = shaped({ type: 'roll', axis: [0, 0, 1], angle: Math.PI / 2, fraction: 0.25 }, [rod]);
  assert.deepEqual(short.slice(0, 4), rod.slice(0, 4), 'a smaller fraction rolls only the last segment');
  assert.notDeepEqual(short.at(-1), rod.at(-1));
});

test('shape strokes give the same bytes twice and run in order with each other', () => {
  const stroke = { type: 'roll', axis: [1, 0, 0], angle: 2 };
  assert.equal(JSON.stringify(shaped(stroke)), JSON.stringify(shaped(stroke)));
  const { groom } = normalizeGroomFields({ groom: [{ type: 'straighten' }, { type: 'trim', fraction: 0.5 }] }, 'system');
  const [both] = groomStrands([bent], [[0, 1, 0]], 4, { groom });
  near(pathLength(both), distance(bent[0], bent.at(-1)) / 2);
});

test('bad shape options are refused with what to pass', () => {
  const refusedShape = (stroke, pattern) => assert.throws(() => normalizeGroomFields({ groom: [stroke] }, 'system'), pattern);
  refusedShape({ type: 'trim' }, /exactly one of `length`/);
  refusedShape({ type: 'trim', length: 1, fraction: 0.5 }, /exactly one of `length`/);
  refusedShape({ type: 'trim', fraction: 0 }, /groom\[0\]\.fraction: got 0; expected a number from 0\.01 to 1/);
  refusedShape({ type: 'straighten', amount: 2 }, /groom\[0\]\.amount: got 2; expected a number from 0 to 1/);
  refusedShape({ type: 'roll', angle: 1 }, /groom\[0\]\.axis/);
  refusedShape({ type: 'roll', axis: [0, 0, 0], angle: 1 }, /axis that is not \[0, 0, 0\]/);
  refusedShape({ type: 'roll', axis: [0, 0, 1] }, /groom\[0\]\.angle/);
  refusedShape({ type: 'resample', amount: 1 }, /amount/);
});

test('in a scene a trim keeps the roots, is measured in the surface node space and moves the tips', () => {
  const half = strandRings(createAgentScene(groomRecipe({ groom: [{ type: 'trim', fraction: 0.5 }] })));
  half.forEach((rings, index) => {
    assert.ok(distance(rings[0], plainStrands[index][0]) < 1e-5);
    assert.ok(Math.abs(pathLength(rings) - pathLength(plainStrands[index]) / 2) < 1e-4);
  });
  const lengthed = strandRings(createAgentScene(groomRecipe({ groom: [{ type: 'trim', length: 0.05 }] })));
  assert.ok(Math.abs(pathLength(lengthed[0]) - 0.05 * NODE_SCALE) < 1e-4, 'trim length is in the surface node space');
});
