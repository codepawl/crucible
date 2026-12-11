import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  bakeStrands, readStrands, simulateStrands, stepStrands, STRAND_DYNAMICS_LIMITS,
} from '../src/hair-dynamics.js';
import { loadStrandDynamics } from '../src/mesh.js';
import { createMeshCollider } from '../src/cloth-options.js';

const SEGMENT = 0.05;

function line(root, direction, points = 8) {
  return Array.from({ length: points }, (_, index) => root.map((value, axis) => value + direction[axis] * SEGMENT * index));
}

function segmentLengths(points) {
  return points.slice(1).map((point, index) => Math.hypot(...point.map((value, axis) => value - points[index][axis])));
}

function worstStretch(strands) {
  let worst = 0;
  for (const points of strands) {
    const lengths = segmentLengths(points);
    for (const length of lengths) worst = Math.max(worst, Math.abs(length - SEGMENT) / SEGMENT);
  }
  return worst;
}

function hashOf(state) {
  return createHash('sha256').update(Buffer.from(state.positions.buffer, state.positions.byteOffset, state.positions.byteLength)).digest('hex');
}

test('a loader returns the module the way the other load functions do', async () => {
  const module = await loadStrandDynamics();
  assert.equal(typeof module.simulateStrands, 'function');
  assert.equal(typeof module.bakeStrands, 'function');
});

test('a strand held out sideways hangs straight down under gravity and keeps its length within 1 percent', () => {
  const state = simulateStrands([line([0, 1, 0], [1, 0, 0])], { seconds: 4 });
  const [points] = readStrands(state);
  const tip = points[points.length - 1];
  assert.ok(Math.abs(tip[0]) < 0.01, `tip x ${tip[0]}`);
  assert.ok(Math.abs(tip[1] - (1 - SEGMENT * 7)) < 0.01, `tip y ${tip[1]}`);
  assert.ok(worstStretch([points]) < 0.01, `stretch ${worstStretch([points])}`);
  assert.deepEqual(points[0], [0, 1, 0]);
});

test('segments stay within 1 percent of their rest length on every step of a violent swing', () => {
  const rootMotion = time => ({ position: [Math.sin(time * 18) * 0.15, 0, 0] });
  const state = simulateStrands([line([0, 1, 0], [0, -1, 0])], { rootMotion, fields: [{ type: 'wind', strength: 40 }] });
  for (let frame = 0; frame < 90; frame++) {
    stepStrands(state, 1 / 60);
    assert.ok(worstStretch(readStrands(state)) < 0.01, `frame ${frame}`);
  }
});

test('a stiff strand keeps its groomed shape while a limp one falls', () => {
  const curve = Array.from({ length: 8 }, (_, index) => [index * SEGMENT * 0.97, 1 + Math.sin(index * 0.3) * 0.02, 0]);
  const stiff = readStrands(simulateStrands([curve], { stiffness: 1, seconds: 2 }))[0];
  const limp = readStrands(simulateStrands([curve], { stiffness: 0, seconds: 2 }))[0];
  const drift = points => Math.max(...points.map((point, index) => Math.hypot(...point.map((value, axis) => value - curve[index][axis]))));
  assert.ok(drift(stiff) < 0.02, `stiff drift ${drift(stiff)}`);
  assert.ok(limp[7][1] < 1 - 0.25, `limp tip y ${limp[7][1]}`);
  const half = readStrands(simulateStrands([curve], { stiffness: 0.5, seconds: 2 }))[0];
  assert.ok(drift(half) > drift(stiff) && drift(half) < drift(limp), 'stiffness 0.5 sits between');
});

test('a strand over a sphere rests on it with no point inside the sphere plus the strand radius', () => {
  const ball = { kind: 'ball', center: [0, 0, 0], radius: 0.5 };
  const strandRadius = 0.004;
  const state = simulateStrands([line([0, 0.55, 0], [1, 0, 0], 10)], { colliders: [ball], strandRadius, seconds: 4 });
  const [points] = readStrands(state);
  for (const point of points.slice(1)) {
    assert.ok(Math.hypot(...point) >= ball.radius + strandRadius - 5e-4, `point ${point} is ${Math.hypot(...point)} from the centre`);
  }
  assert.ok(points[9][1] < 0.45, `the strand should drape down the side, tip y ${points[9][1]}`);
  assert.ok(worstStretch([points]) < 0.01);
});

test('capsule and mesh colliders keep points out, and a sphere is an alias of ball', () => {
  const strand = [line([0, 0.3, 0], [1, 0, 0])];
  const capsule = readStrands(simulateStrands(strand, { colliders: [{ kind: 'capsule', start: [0, 0, -1], end: [0, 0, 1], radius: 0.2 }], seconds: 3 }))[0];
  for (const point of capsule.slice(1)) assert.ok(Math.hypot(point[0], point[1]) >= 0.2 + 0.002 - 5e-4);
  const floor = createMeshCollider(new Float64Array([-1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0, 1]), [0, 1, 2, 2, 1, 3]);
  const lying = readStrands(simulateStrands([line([0, 0.2, 0], [1, 0, 0])], { colliders: [floor], seconds: 3 }))[0];
  for (const point of lying.slice(1)) assert.ok(point[1] >= 0.002 - 5e-4, `floor point ${point}`);
  const asBall = simulateStrands(strand, { colliders: [{ kind: 'sphere', center: [0, 0, 0], radius: 0.2 }], seconds: 1 });
  const named = simulateStrands(strand, { colliders: [{ kind: 'ball', center: [0, 0, 0], radius: 0.2 }], seconds: 1 });
  assert.equal(hashOf(asBall), hashOf(named));
});

test('friction slows the slide of a strand pushed across a surface', () => {
  const floor = createMeshCollider(new Float64Array([-2, 0, -2, -2, 0, 2, 2, 0, -2, 2, 0, 2]), [0, 1, 2, 2, 1, 3]);
  const reach = friction => {
    const options = { colliders: [floor], friction, fields: [{ type: 'wind', strength: 30 }], stiffness: 0 };
    const state = simulateStrands([line([0, 0.002, 0], [0, 0, 1])], { ...options, seconds: 0.5 });
    return readStrands(state)[0][7][0];
  };
  assert.ok(reach(1) < reach(0) - 0.01, `friction 1 reach ${reach(1)}, friction 0 reach ${reach(0)}`);
});

test('a root moved sideways makes the tip lag then settle under the root', () => {
  const rootMotion = time => ({ position: [Math.min(time / 0.1, 1) * 0.3, 0, 0] });
  const state = simulateStrands([line([0, 1, 0], [0, -1, 0])], { rootMotion });
  for (let frame = 0; frame < 9; frame++) stepStrands(state, 1 / 60);
  const lagging = readStrands(state)[0][7];
  assert.ok(lagging[0] < 0.3 - 0.1, `tip x ${lagging[0]} should trail the root at 0.3`);
  for (let frame = 0; frame < 300; frame++) stepStrands(state, 1 / 60);
  const settled = readStrands(state)[0];
  assert.ok(Math.abs(settled[7][0] - 0.3) < 0.01, `settled tip x ${settled[7][0]}`);
  assert.ok(worstStretch([settled]) < 0.01);
});

test('a turning root carries a stiff strand around its pivot', () => {
  const quarterTurn = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)];
  const rootMotion = time => ({ rotation: time > 0 ? quarterTurn : [0, 0, 0, 1] });
  const state = simulateStrands([line([0.5, 1, 0], [0, 1, 0])], { stiffness: 1, gravity: [0, 0, 0], rootMotion, seconds: 0.5 });
  const root = readStrands(state)[0][0];
  assert.ok(Math.abs(root[0]) < 1e-9 && Math.abs(root[2] + 0.5) < 1e-9, `root ${root}`);
});

test('wind bends strands downwind', () => {
  const calm = readStrands(simulateStrands([line([0, 1, 0], [0, -1, 0])], { seconds: 2 }))[0];
  const windy = readStrands(simulateStrands([line([0, 1, 0], [0, -1, 0])], { fields: [{ type: 'wind', direction: [1, 0, 0], strength: 15 }], seconds: 2 }))[0];
  assert.ok(Math.abs(calm[7][0]) < 1e-3);
  assert.ok(windy[7][0] > 0.1, `tip x ${windy[7][0]}`);
  assert.ok(windy[7][1] > calm[7][1], 'the tip is blown up from straight down');
  const stiffWind = readStrands(simulateStrands([line([0, 1, 0], [0, -1, 0])], { stiffness: 0.9, fields: [{ type: 'wind', direction: [1, 0, 0], strength: 15 }], seconds: 2 }))[0];
  assert.ok(stiffWind[7][0] < windy[7][0], 'stiffness resists the wind');
});

test('two runs give identical bytes, and baking matches stepping', () => {
  const strands = Array.from({ length: 12 }, (_, index) => line([index * 0.03, 0.55, 0], [1, 0.1, 0]));
  const options = () => ({
    colliders: [{ kind: 'ball', center: [0.1, 0, 0], radius: 0.5 }],
    fields: [{ type: 'turbulence', strength: 8, seed: 7 }, { type: 'wind', strength: 5 }],
    rootMotion: time => ({ position: [Math.sin(time * 5) * 0.05, 0, 0] }),
    friction: 0.3,
    stiffness: 0.2,
    seconds: 1,
  });
  const first = hashOf(simulateStrands(strands, options()));
  assert.equal(hashOf(simulateStrands(strands, options())), first);
  const baked = bakeStrands(strands, { ...options(), seconds: undefined }, { frameCount: 31, framesPerSecond: 30 });
  assert.equal(baked.frames.length, 31);
  const last = baked.frames[30];
  const stepped = simulateStrands(strands, { ...options(), seconds: undefined });
  for (let frame = 0; frame < 30; frame++) stepStrands(stepped, 1 / 30);
  assert.deepEqual(Array.from(last), Array.from(stepped.positions));
  assert.deepEqual(baked.pointCounts, strands.map(strand => strand.length));
});

test('frame 0 of a bake is the input shape even when options.seconds asks for a pre-roll', () => {
  const strands = [line([0, 1, 0], [1, 0, 0])];
  const baked = bakeStrands(strands, { seconds: 2 }, { frameCount: 3 });
  assert.deepEqual(Array.from(baked.frames[0]), strands[0].flat());
  assert.notDeepEqual(Array.from(baked.frames[2]), Array.from(baked.frames[0]));
});

test('colliders passed to stepStrands replace the state colliders, so hair can follow a moving body', () => {
  const state = simulateStrands([line([0, 0.55, 0], [1, 0, 0], 10)], { stiffness: 0 });
  const ballAt = x => [{ kind: 'ball', center: [x, 0, 0], radius: 0.5 }];
  for (let frame = 0; frame < 120; frame++) stepStrands(state, 1 / 60, { colliders: ballAt(0) });
  assert.equal(state.options.colliders[0].center[0], 0);
  for (let frame = 0; frame < 30; frame++) stepStrands(state, 1 / 60, { colliders: ballAt(0.3) });
  assert.equal(state.options.colliders[0].center[0], 0.3);
  const tip = readStrands(state)[0][9];
  assert.ok(Math.hypot(tip[0] - 0.3, tip[1]) >= 0.5 + 0.002 - 5e-3 || tip[1] < -0.45, `tip ${tip}`);
  assert.throws(() => stepStrands(state, 1 / 60, { colliders: [{ kind: 'cone' }] }), /kind must be one of/);
  stepStrands(state, 1 / 60);
  assert.equal(state.options.colliders[0].center[0], 0.3, 'no argument keeps the last colliders');
});

test('bounds and bad input fail with what to pass', () => {
  const strand = [line([0, 1, 0], [0, -1, 0])];
  assert.throws(() => simulateStrands([], {}), /list of 1 to 16384 polylines/);
  assert.throws(() => simulateStrands([[[0, 0, 0]]], {}), /Strand 0 must have 2 to 64 points/);
  assert.throws(() => simulateStrands([[[0, 0, 0], [0, NaN, 0]]], {}), /Strand 0 point 1 must be 3 finite numbers/);
  assert.throws(() => simulateStrands(strand, { stiffness: 2 }), /stiffness \(0 rope, 1 stiff\) must be a number from 0 to 1; found 2/);
  assert.throws(() => simulateStrands(strand, { substeps: 2.5 }), /substeps must be a whole number from 1 to 32/);
  assert.throws(() => simulateStrands(strand, { colliders: [{ kind: 'cone' }] }), /kind must be one of ball \(or sphere\), capsule or mesh; found cone/);
  assert.throws(() => simulateStrands(strand, { colliders: [{ kind: 'mesh' }] }), /must come from createMeshCollider/);
  assert.throws(() => simulateStrands(strand, { rootMotion: 3 }), /rootMotion must be a function/);
  assert.throws(() => simulateStrands(strand, { fields: [{ type: 'bogus' }] }), /type must be one of/);
  assert.throws(() => simulateStrands(strand, { rootMotion: () => ({ rotation: [0, 0, 0, 0] }) , seconds: 0.1 }), /zero quaternion/);
  assert.throws(() => stepStrands({}, 0.01), /needs the state that simulateStrands returned/);
  assert.throws(() => stepStrands(simulateStrands(strand), 0), /dt \(seconds\) must be a number from/);
  const many = Array.from({ length: 1000 }, () => line([0, 1, 0], [0, -1, 0], 8));
  assert.throws(() => bakeStrands(many, {}, { frameCount: 300 }), new RegExp(`is 2400000 points; the limit is ${STRAND_DYNAMICS_LIMITS.maxBakedPoints}\\. Lower frameCount to 250 or fewer`));
  assert.throws(() => bakeStrands(strand, {}, { frameCount: 0 }), /frameCount must be a whole number from 1 to 3600/);
});

test('10,000 strands of 8 points take one step in seconds, not minutes, even under coverage', () => {
  const strands = Array.from({ length: 10000 }, (_, index) => line([(index % 100) * 0.01, 1, Math.floor(index / 100) * 0.01], [1, 0, 0]));
  const state = simulateStrands(strands, { colliders: [{ kind: 'ball', center: [0.5, 0.5, 0.5], radius: 0.3 }], fields: [{ type: 'wind', strength: 3 }] });
  stepStrands(state, 1 / 60);
  const started = performance.now();
  stepStrands(state, 1 / 60);
  const milliseconds = performance.now() - started;
  console.log(`10,000 strands x 8 points, 1 step (4 substeps, 6 iterations, 1 ball, 1 wind): ${milliseconds.toFixed(1)} ms`);
  assert.ok(milliseconds < 15000, `${milliseconds} ms`);
});
