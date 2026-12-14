import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  bakeStrandGroom, followGuideStrands, growChildStrands, readBakedFrame, STRAND_CHILD_LIMITS,
} from '../src/strand-children.js';
import { simulateStrands, stepStrands } from '../src/hair-dynamics.js';
import { loadStrandChildren } from '../src/mesh.js';

const SEGMENT = 0.05;

function guideSet(count = 5, points = 8) {
  return Array.from({ length: count }, (_, guide) => Array.from({ length: points }, (_, index) => [guide * 0.1 + (guide - 2) * 0.01 * index, SEGMENT * index, guide * 0.02]));
}

function hash(array) {
  return createHash('sha256').update(Buffer.from(array.buffer, array.byteOffset, array.byteLength)).digest('hex');
}

function childPoint(grown, child, index) {
  const offset = (child * grown.pointsPerStrand + index) * 3;
  return Array.from(grown.points.subarray(offset, offset + 3));
}

function tipSpread(grown) {
  const guides = guideSet();
  const last = grown.pointsPerStrand - 1;
  let total = 0;
  for (let child = 0; child < grown.childCount; child++) {
    const tip = childPoint(grown, child, last);
    const parentTip = guides[grown.binding.parent[child]][last];
    total += Math.hypot(...tip.map((value, axis) => value - parentTip[axis]));
  }
  return total / grown.childCount;
}

function swingOptions() {
  return {
    stiffness: 0.2,
    rootMotion: time => ({ position: [Math.sin(time * 12) * 0.15, 0, 0] }),
  };
}

test('the same seed and input give the same bytes, another seed does not', () => {
  const options = { count: 200, radius: 0.04, roughness: 0.01, lengthVariation: 0.3, seed: 7 };
  const first = growChildStrands(guideSet(), options);
  const second = growChildStrands(guideSet(), options);
  assert.equal(hash(first.points), hash(second.points));
  assert.notEqual(hash(first.points), hash(growChildStrands(guideSet(), { ...options, seed: 8 }).points));
});

test('raising count only appends children', () => {
  const small = growChildStrands(guideSet(), { count: 20, radius: 0.03, roughness: 0.01 });
  const large = growChildStrands(guideSet(), { count: 30, radius: 0.03, roughness: 0.01 });
  const floats = small.points.length;
  assert.equal(hash(small.points), hash(large.points.slice(0, floats)));
});

test('a child rooted on a guide equals that guide when clump is 1 and roughness is 0', () => {
  const guides = guideSet();
  const grown = growChildStrands(guides, { roots: [guides[2][0], guides[4][0]], clump: 1, roughness: 0 });
  [2, 4].forEach((guide, child) => {
    guides[guide].forEach((point, index) => {
      childPoint(grown, child, index).forEach((value, axis) => assert.ok(Math.abs(value - point[axis]) < 1e-6));
    });
  });
});

test('clump pulls the tips together, measured', () => {
  const loose = tipSpread(growChildStrands(guideSet(), { count: 60, radius: 0.04, clump: 0, seed: 3 }));
  const half = tipSpread(growChildStrands(guideSet(), { count: 60, radius: 0.04, clump: 0.5, seed: 3 }));
  const tight = tipSpread(growChildStrands(guideSet(), { count: 60, radius: 0.04, clump: 1, seed: 3 }));
  assert.ok(half < loose * 0.8, `${half} against ${loose}`);
  assert.ok(tight < half * 0.5, `${tight} against ${half}`);
  const grown = growChildStrands(guideSet(), { count: 10, radius: 0.04, clump: 1 });
  const root = childPoint(grown, 3, 0);
  assert.ok(Math.hypot(...root.map((value, axis) => value - guideSet()[3 % 5][0][axis])) <= 0.04 + 1e-9);
});

test('roots scatter within radius of a guide root, and roughness and length variation act', () => {
  const guides = guideSet();
  const grown = growChildStrands(guides, { count: 100, radius: 0.03, roughness: 0, lengthVariation: 0 });
  for (let child = 0; child < 100; child++) {
    const root = childPoint(grown, child, 0);
    const guideRoot = guides[child % 5][0];
    assert.ok(Math.hypot(...root.map((value, axis) => value - guideRoot[axis])) <= 0.03 + 1e-6);
  }
  const short = growChildStrands(guides, { count: 40, radius: 0.03, lengthVariation: 0.5 });
  const lengths = Array.from({ length: 40 }, (_, child) => Math.hypot(...childPoint(short, child, 7).map((value, axis) => value - childPoint(short, child, 0)[axis])));
  assert.ok(Math.min(...lengths) < 0.7 * Math.max(...lengths));
  const rough = growChildStrands(guides, { roots: [[0, 0, 0]], roughness: 0.02, clump: 0 });
  const smooth = growChildStrands(guides, { roots: [[0, 0, 0]], roughness: 0, clump: 0 });
  assert.deepEqual(childPoint(rough, 0, 0), childPoint(smooth, 0, 0));
  assert.notDeepEqual(childPoint(rough, 0, 7), childPoint(smooth, 0, 7));
});

test('following the rest guides returns the grown children', () => {
  const grown = growChildStrands(guideSet(), { count: 50, radius: 0.04, roughness: 0.01, lengthVariation: 0.2 });
  const followed = followGuideStrands(grown.binding, guideSet());
  followed.forEach((value, index) => assert.ok(Math.abs(value - grown.points[index]) < 1e-6));
});

test('children stay near their guides after a simulated swing', () => {
  const guides = guideSet();
  const grown = growChildStrands(guides, { count: 100, radius: 0.04, clump: 0.5, seed: 5 });
  const state = simulateStrands(guides, swingOptions());
  for (let step = 0; step < 90; step++) stepStrands(state, 1 / 60);
  const followed = followGuideStrands(grown.binding, state);
  const { pointsPerStrand } = grown;
  let swungFar = 0;
  for (let child = 0; child < 100; child++) {
    const parent = grown.binding.parent[child];
    for (let index = 0; index < pointsPerStrand; index++) {
      const childAt = (child * pointsPerStrand + index) * 3;
      const parentAt = (parent * pointsPerStrand + index) * 3;
      const distance = Math.hypot(followed[childAt] - state.positions[parentAt], followed[childAt + 1] - state.positions[parentAt + 1], followed[childAt + 2] - state.positions[parentAt + 2]);
      assert.ok(distance < 0.4, `child ${child} point ${index} is ${distance} from its guide`);
    }
    swungFar = Math.max(swungFar, Math.abs(followed[(child * pointsPerStrand + pointsPerStrand - 1) * 3] - grown.points[(child * pointsPerStrand + pointsPerStrand - 1) * 3]));
  }
  assert.ok(swungFar > 0.05, 'the children moved with the guides');
});

test('followGuideStrands takes polylines, a flat array or a state and writes into out', () => {
  const guides = guideSet();
  const grown = growChildStrands(guides, { count: 12, radius: 0.04 });
  const fromState = followGuideStrands(grown.binding, simulateStrands(guides));
  const out = new Float32Array(fromState.length);
  followGuideStrands(grown.binding, guides.flat(1).flat(), out);
  assert.equal(hash(out), hash(fromState));
});

test('a bake replays the live simulation at stored frames and replays identically', () => {
  const guides = guideSet();
  const options = { count: 40, radius: 0.03, roughness: 0.005, seed: 9 };
  const bake = bakeStrandGroom(guides, options, swingOptions(), { frameCount: 20, framesPerSecond: 30 });
  assert.equal(bake.strandCount, 45);
  assert.equal(bake.data.length, 20 * 45 * 8 * 3);
  const grown = growChildStrands(guides, options);
  const live = simulateStrands(guides, { ...swingOptions(), seconds: 0 });
  for (let frame = 0; frame < 20; frame++) {
    if (frame > 0) stepStrands(live, 1 / 30);
    const stored = readBakedFrame(bake, frame);
    assert.equal(hash(stored.slice(0, 5 * 8 * 3)), hash(Float32Array.from(live.positions)));
    assert.equal(hash(stored.slice(5 * 8 * 3)), hash(followGuideStrands(grown.binding, live)));
  }
  const again = bakeStrandGroom(guides, options, swingOptions(), { frameCount: 20, framesPerSecond: 30 });
  assert.equal(hash(again.data), hash(bake.data));
  assert.equal(hash(readBakedFrame(bake, 0).slice(0, 5 * 8 * 3)), hash(Float32Array.from(guides.flat(1).flat())));
});

test('interpolation gives midpoints and exact frames are views', () => {
  const bake = bakeStrandGroom(guideSet(), { count: 8, radius: 0.03 }, swingOptions(), { frameCount: 6 });
  const low = readBakedFrame(bake, 2);
  const high = readBakedFrame(bake, 3);
  const middle = readBakedFrame(bake, 2.5);
  const quarter = readBakedFrame(bake, 2.25);
  for (let index = 0; index < middle.length; index++) {
    assert.ok(Math.abs(middle[index] - (low[index] + high[index]) / 2) < 1e-6);
    assert.ok(Math.abs(quarter[index] - (low[index] * 0.75 + high[index] * 0.25)) < 1e-6);
  }
  assert.equal(low.buffer, bake.data.buffer);
  assert.equal(readBakedFrame(bake, 5).length, low.length);
});

test('following 100 guides and 10,000 children takes well under a second', () => {
  const guides = Array.from({ length: 100 }, (_, guide) => Array.from({ length: 8 }, (_, index) => [(guide % 10) * 0.05, SEGMENT * index, Math.floor(guide / 10) * 0.05]));
  const grown = growChildStrands(guides, { count: 10000, radius: 0.03, seed: 2 });
  const state = simulateStrands(guides, swingOptions());
  const out = new Float32Array(10000 * 8 * 3);
  const start = performance.now();
  for (let run = 0; run < 5; run++) followGuideStrands(grown.binding, state, out);
  const perFollow = (performance.now() - start) / 5;
  assert.ok(perFollow < 100, `${perFollow} ms`);
});

test('the on-demand loader returns the same functions', async () => {
  const loaded = await loadStrandChildren();
  assert.equal(loaded.growChildStrands, growChildStrands);
});

test('every validation error says what to pass', () => {
  const guides = guideSet();
  assert.throws(() => growChildStrands([], { count: 1 }), /1 to 1024 polylines/);
  assert.throws(() => growChildStrands('x', { count: 1 }), /found string/);
  assert.throws(() => growChildStrands([[[0, 0, 0]]], { count: 1 }), /2 to 64 points/);
  assert.throws(() => growChildStrands([guides[0], guides[1].slice(0, 4)], { count: 1 }), /same 8 points as guide 0/);
  assert.throws(() => growChildStrands([guides[0].map(() => [0, NaN, 0])], { count: 1 }), /3 finite numbers/);
  assert.throws(() => growChildStrands(guides, null), /must be an object/);
  assert.throws(() => growChildStrands(guides, {}), /exactly one of `count`/);
  assert.throws(() => growChildStrands(guides, { count: 1, roots: [[0, 0, 0]] }), /exactly one of `count`/);
  assert.throws(() => growChildStrands(guides, { count: STRAND_CHILD_LIMITS.maxChildren + 1 }), /Child count must be a whole number from 1 to 50000/);
  assert.throws(() => growChildStrands(guides, { roots: [] }), /1 to 50000 points/);
  assert.throws(() => growChildStrands(guides, { roots: [[0, 0]] }), /Child root 0/);
  assert.throws(() => growChildStrands(guides, { count: 1, radius: 0 }), /Child radius/);
  assert.throws(() => growChildStrands(guides, { count: 1, k: 6 }), /Child k.*1 to 5/);
  assert.throws(() => growChildStrands(guides, { count: 1, clump: 2 }), /Child clump/);
  assert.throws(() => growChildStrands(guides, { count: 1, clumpPower: 0 }), /clumpPower/);
  assert.throws(() => growChildStrands(guides, { count: 1, roughness: -1 }), /Child roughness/);
  assert.throws(() => growChildStrands(guides, { count: 1, lengthVariation: 2 }), /lengthVariation/);
  assert.throws(() => growChildStrands(guides, { count: 1, seed: 1.5 }), /Child seed/);
  const grown = growChildStrands(guides, { count: 2 });
  assert.throws(() => followGuideStrands(grown.binding, [[0, 0, 0]]), /Guide state must be the 5 guide polylines of 8 points/);
  assert.throws(() => followGuideStrands(grown.binding, guides, new Float32Array(3)), /out must hold 48/);
  assert.throws(() => bakeStrandGroom(guides, { count: 10 }, {}, { frameCount: 0 }), /frameCount/);
  assert.throws(() => bakeStrandGroom(guides, { count: 10 }, {}, { framesPerSecond: 5 }), /framesPerSecond/);
  assert.throws(() => bakeStrandGroom(guides, { count: 20000 }, {}, { frameCount: 3000 }), /Lower frameCount to \d+ or fewer/);
  const bake = bakeStrandGroom(guides, { count: 2 }, {}, { frameCount: 3 });
  assert.throws(() => readBakedFrame(bake, 3), /Baked frame \(0 to 2\)/);
  assert.throws(() => readBakedFrame(bake, -1), /Baked frame/);
  assert.throws(() => readBakedFrame({}, 0), /bakeStrandGroom returned/);
});
