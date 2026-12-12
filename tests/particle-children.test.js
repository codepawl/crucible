import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createParticleLaunches } from '../src/particles.js';
import { loadParticleChildren } from '../src/mesh.js';

const { particleChildren, applyParticleInfluence } = await loadParticleChildren();

const PARENTS = {
  count: 4,
  position: Float64Array.from([0, 0, 0, 4, 0, 0, 0, 0, 4, 4, 3, 4]),
  velocity: Float64Array.from([1, 0, 0, 0, 2, 0, 0, 0, 3, 1, 1, 1]),
  size: Float64Array.from([1, 2, 3, 4]),
  color: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1]),
  age: Float64Array.from([0, 1, 2, 3]),
};
const digest = result => createHash('sha256').update(Buffer.from(result.position.buffer)).digest('hex');
const distance = (set, index, parents, parent) => Math.hypot(...[0, 1, 2].map(axis => set.position[index * 3 + axis] - parents.position[parent * 3 + axis]));

test('simple children: 4 parents with count 3 give 12 children, each within radius of its parent', () => {
  const children = particleChildren(PARENTS, { count: 3, radius: 0.5, seed: 9 });
  assert.equal(children.count, 12);
  assert.equal(children.position.length, 36);
  for (let index = 0; index < 12; index++) {
    assert.equal(children.parent[index], Math.floor(index / 3));
    assert.ok(distance(children, index, PARENTS, children.parent[index]) <= 0.5 + 1e-12);
    assert.equal(children.size[index], PARENTS.size[children.parent[index]]);
    assert.equal(children.age[index], PARENTS.age[children.parent[index]]);
  }
  assert.ok(distance(children, 0, PARENTS, 0) > 0, 'children are scattered, not stacked on the parent');
});

test('simple children repeat their bytes for a seed and change for another seed, and parents stay untouched', () => {
  const before = digest(PARENTS);
  const first = particleChildren(PARENTS, { count: 3, radius: 0.5, seed: 9 });
  assert.equal(digest(first), digest(particleChildren(PARENTS, { count: 3, radius: 0.5, seed: 9 })));
  assert.notEqual(digest(first), digest(particleChildren(PARENTS, { count: 3, radius: 0.5, seed: 10 })));
  assert.equal(digest(PARENTS), before);
});

test('raising count keeps the first children of every parent', () => {
  const few = particleChildren(PARENTS, { count: 2, radius: 0.5, seed: 3 });
  const more = particleChildren(PARENTS, { count: 5, radius: 0.5, seed: 3 });
  for (let parent = 0; parent < 4; parent++) {
    for (let child = 0; child < 2; child++) {
      for (let axis = 0; axis < 3; axis++) assert.equal(more.position[(parent * 5 + child) * 3 + axis], few.position[(parent * 2 + child) * 3 + axis]);
    }
  }
});

test('roundness 0 flattens children into the plane of the parent and radius 0 stacks them on it', () => {
  const flat = particleChildren(PARENTS, { count: 8, radius: 1, roundness: 0, seed: 2 });
  for (let index = 0; index < flat.count; index++) assert.equal(flat.position[index * 3 + 1], PARENTS.position[flat.parent[index] * 3 + 1]);
  const round = particleChildren(PARENTS, { count: 8, radius: 1, roundness: 1, seed: 2 });
  assert.ok(Array.from({ length: round.count }, (unused, index) => round.position[index * 3 + 1] - PARENTS.position[round.parent[index] * 3 + 1]).some(offset => Math.abs(offset) > 0.1));
});

test('interpolated children of two parents lie on the segment with the weighted mean size', () => {
  const pair = { count: 2, position: Float64Array.from([0, 0, 0, 10, 0, 0]), size: Float64Array.from([1, 3]), velocity: Float64Array.from([0, 0, 0, 0, 4, 0]) };
  const children = particleChildren(pair, { count: 6, mode: 'interpolated', seed: 5 });
  assert.equal(children.count, 12);
  for (let index = 0; index < 12; index++) {
    const weightOfSecond = children.position[index * 3] / 10;
    assert.ok(weightOfSecond >= 0 && weightOfSecond <= 1);
    assert.equal(children.position[index * 3 + 1], 0);
    assert.equal(children.position[index * 3 + 2], 0);
    assert.ok(Math.abs(children.size[index] - (1 + 2 * weightOfSecond)) < 1e-12);
    assert.ok(Math.abs(children.velocity[index * 3 + 1] - 4 * weightOfSecond) < 1e-12);
    assert.ok(Math.abs(children.weights[index * 2] + children.weights[index * 2 + 1] - 1) < 1e-12);
  }
  assert.ok(new Set(Array.from(children.position).filter((value, slot) => slot % 3 === 0)).size > 6, 'children spread along the segment');
});

test('interpolated children blend the nearest parents only, never a far one', () => {
  const line = { count: 5, position: Float64Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 100, 0, 0]), size: Float64Array.from([1, 1, 1, 1, 50]) };
  const children = particleChildren(line, { count: 4, mode: 'interpolated', neighbors: 2, seed: 1 });
  for (let index = 0; index < 16; index++) {
    if (children.parent[index] === 4) continue;
    assert.ok(Math.abs(children.size[index] - 1) < 1e-12, `child ${index} must not blend the far parent`);
  }
});

test('strand children: clump 1 ends on the parent tip and clump 0 keeps the root offset the whole length', () => {
  const path = { points: 4, positions: Float64Array.from([0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 5, 0, 0, 5, 1, 0, 5, 2, 0, 5, 3, 0]) };
  const strands = { count: 2, position: Float64Array.from([0, 0, 0, 5, 0, 0]), path };
  const clumped = particleChildren(strands, { count: 5, radius: 0.3, clump: 1, seed: 4 });
  const loose = particleChildren(strands, { count: 5, radius: 0.3, clump: 0, seed: 4 });
  for (let child = 0; child < 10; child++) {
    const parent = clumped.parent[child];
    const tip = (child * 4 + 3) * 3;
    for (let axis = 0; axis < 3; axis++) assert.equal(clumped.path.positions[tip + axis], path.positions[(parent * 4 + 3) * 3 + axis]);
    const rootOffset = [0, 1, 2].map(axis => loose.path.positions[child * 12 + axis] - path.positions[parent * 12 + axis]);
    assert.ok(Math.hypot(...rootOffset) > 0 && Math.hypot(...rootOffset) <= 0.3 + 1e-12);
    for (let point = 1; point < 4; point++) {
      for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(loose.path.positions[child * 12 + point * 3 + axis] - path.positions[parent * 12 + point * 3 + axis] - rootOffset[axis]) < 1e-12);
    }
    for (let axis = 0; axis < 3; axis++) assert.equal(clumped.position[child * 3 + axis], clumped.path.positions[child * 12 + axis]);
  }
});

test('strand roughness moves the middle but never the root, and clump shape bends the pull', () => {
  const strands = { count: 1, position: Float64Array.from([0, 0, 0]), path: { points: 5, positions: Float64Array.from({ length: 15 }, (unused, slot) => (slot % 3 === 1 ? Math.floor(slot / 3) : 0)) } };
  const smooth = particleChildren(strands, { count: 1, radius: 0, seed: 6 });
  const rough = particleChildren(strands, { count: 1, radius: 0, roughness: 0.2, seed: 6 });
  assert.deepEqual(Array.from(rough.path.positions.slice(0, 3)), Array.from(smooth.path.positions.slice(0, 3)));
  assert.notDeepEqual(Array.from(rough.path.positions.slice(6, 9)), Array.from(smooth.path.positions.slice(6, 9)));
  const steep = particleChildren(strands, { count: 1, radius: 1, clump: 1, clumpShape: 4, seed: 6 });
  const shallow = particleChildren(strands, { count: 1, radius: 1, clump: 1, clumpShape: 0.25, seed: 6 });
  const offsetAt = (set, point) => Math.hypot(set.path.positions[point * 3], set.path.positions[point * 3 + 2]);
  assert.ok(offsetAt(shallow, 2) < offsetAt(steep, 2), 'a small exponent pulls the middle in sooner');
});

test('density influence keeps exactly the particles on the positive side of a field', () => {
  const particles = { count: 6, position: Float64Array.from([-3, 0, 0, 2, 0, 0, -1, 1, 0, 5, 0, 1, -0.5, 0, 0, 0.5, 2, 2]), size: Float64Array.from([1, 2, 3, 4, 5, 6]) };
  const half = applyParticleInfluence(particles, { density: position => (position[0] > 0 ? 1 : 0) });
  assert.deepEqual(Array.from(half.source), [1, 3, 5]);
  assert.deepEqual(Array.from(half.size), [2, 4, 6]);
  assert.equal(half.count, 3);
  const expressionHalf = applyParticleInfluence(particles, { density: { gt: [{ attr: 'position', component: 'x' }, 0] } });
  assert.deepEqual(Array.from(expressionHalf.source), [1, 3, 5]);
});

test('density between 0 and 1 drops by a seeded hash: repeatable, seed dependent, and a higher value keeps a superset', () => {
  const particles = { count: 200, position: new Float64Array(600) };
  const quarter = applyParticleInfluence(particles, { density: () => 0.25, seed: 7 });
  const again = applyParticleInfluence(particles, { density: () => 0.25, seed: 7 });
  const other = applyParticleInfluence(particles, { density: () => 0.25, seed: 8 });
  const most = applyParticleInfluence(particles, { density: () => 0.75, seed: 7 });
  assert.deepEqual(Array.from(quarter.source), Array.from(again.source));
  assert.notDeepEqual(Array.from(quarter.source), Array.from(other.source));
  assert.ok(quarter.count > 25 && quarter.count < 75, `about 50 of 200 stay, got ${quarter.count}`);
  assert.ok(Array.from(quarter.source).every(index => most.source.includes(index)));
  assert.equal(applyParticleInfluence(particles, { density: () => 0 }).count, 0);
  assert.equal(applyParticleInfluence(particles, { density: () => 1 }).count, 200);
});

test('size, velocity and length influence multiply by the field and leave the root of a strand', () => {
  const particles = {
    count: 2, position: Float64Array.from([0, 0, 0, 1, 0, 0]), size: Float64Array.from([2, 2]), velocity: Float64Array.from([1, 1, 1, 1, 1, 1]),
    path: { points: 3, positions: Float64Array.from([0, 0, 0, 0, 1, 0, 0, 2, 0, 1, 0, 0, 1, 1, 0, 1, 2, 0]) },
  };
  const result = applyParticleInfluence(particles, { size: position => 1 + position[0], velocity: position => 2 * position[0], length: position => (position[0] > 0.5 ? 0.5 : 1) });
  assert.deepEqual(Array.from(result.size), [2, 4]);
  assert.deepEqual(Array.from(result.velocity), [0, 0, 0, 2, 2, 2]);
  assert.deepEqual(Array.from(result.path.positions), [0, 0, 0, 0, 1, 0, 0, 2, 0, 1, 0, 0, 1, 0.5, 0, 1, 1, 0]);
  assert.deepEqual(Array.from(particles.size), [2, 2], 'the input is not changed');
});

test('the texture field input drives influence: dense where the pattern is high', () => {
  const particles = { count: 64, position: Float64Array.from({ length: 192 }, (unused, slot) => ((slot * 37) % 101) / 20) };
  const texture = { texture: { type: 'fractal', scale: 1, seed: 3 } };
  const first = applyParticleInfluence(particles, { density: texture, seed: 2 });
  const second = applyParticleInfluence(particles, { density: texture, seed: 2 });
  assert.deepEqual(Array.from(first.source), Array.from(second.source));
  assert.ok(first.count > 0 && first.count < 64, `some stay and some drop, got ${first.count}`);
  const scaled = applyParticleInfluence({ ...particles, size: new Float64Array(64).fill(1) }, { size: texture });
  assert.ok(new Set(scaled.size).size > 8, 'sizes vary with the pattern');
  assert.ok(Array.from(scaled.size).every(value => value >= 0 && value <= 1));
});

test('bad input names the value and what to pass', () => {
  assert.throws(() => particleChildren(PARENTS, { count: 0 }), /count: got 0; expected a whole number of children per parent from 1 to 64/);
  assert.throws(() => particleChildren(PARENTS, { count: 65 }), /count: got 65/);
  assert.throws(() => particleChildren(PARENTS, { count: 2, mode: 'bushy' }), /mode: got "bushy"; expected one of simple, interpolated/);
  assert.throws(() => particleChildren(PARENTS, { count: 2, radius: -1 }), /radius: got -1/);
  assert.throws(() => particleChildren(PARENTS, { count: 2, clump: 2 }), /clump: got 2; expected a number from 0 to 1/);
  assert.throws(() => particleChildren({ count: 1, position: new Float64Array(3) }, { count: 2, mode: 'interpolated' }), /parents.count: got 1; expected at least 2 parents/);
  assert.throws(() => particleChildren({ count: 2 }, { count: 2 }), /parents: got .*expected a particle set/);
  assert.throws(() => applyParticleInfluence(PARENTS, {}), /influence: got {}; expected an object with at least one of density, size, velocity, length/);
  assert.throws(() => applyParticleInfluence(PARENTS, { length: () => 1 }), /length: .*strand particles that carry a path/);
  assert.throws(() => applyParticleInfluence(PARENTS, { density: () => Number.NaN }), /influence.density: got NaN; expected a finite number at particle 0; pass a field or function/);
  assert.throws(() => applyParticleInfluence(PARENTS, { size: (position, index) => (index === 1 ? Infinity : 1) }), /influence.size: got Infinity; expected a finite number at particle 1/);
  assert.throws(() => applyParticleInfluence({ ...PARENTS, id: [1, 2] }, { density: () => 1 }), /particles.id: got .*one whole number from 0 to 4294967295 per particle/);
  assert.throws(() => applyParticleInfluence(PARENTS, { density: 3 }), /density: got 3; expected a field expression/);
});

test('the total is checked before building and the error gives the numbers', () => {
  const crowd = { count: 100, position: new Float64Array(300) };
  assert.throws(() => particleChildren(crowd, { count: 64 }), /got "100 parents x 64 children = 6400"; expected at most 4000 children in total: lower count to 40 or pass fewer parents/);
  assert.equal(particleChildren(crowd, { count: 40 }).count, 4000);
  const strandCrowd = { count: 200, position: new Float64Array(600), path: { points: 2, positions: new Float64Array(1200) } };
  assert.throws(() => particleChildren(strandCrowd, { count: 64 }), /at most 8192 children in total: lower count to 40/);
});

test('a default emitter with none of the new options is byte-identical to origin/main', () => {
  const launches = createParticleLaunches({
    count: 40, seed: 7, rate: 20, emitter: { shape: 'sphere', position: [0, 1, 0], radius: 0.5 }, lifetime: [1, 2], speed: [1, 3],
    direction: [0, 1, 0], spreadRadians: 0.5, size: [0.1, 0.3], forces: { gravity: [0, -9.8, 0], wind: [0, 0, 0], drag: 0.1, floor: 0 },
  });
  const hash = createHash('sha256');
  for (const key of ['birth', 'life', 'origin', 'velocity', 'size', 'spinAxis', 'spinRate', 'spinStart', 'landing']) hash.update(Buffer.from(launches[key].buffer));
  assert.equal(hash.digest('hex'), '2cc4b9caf1274d66f011909f0c545e87ecfc62245cbcffa53471b98f68d4f38b');
});

function bruteForceSources(position, count, anchor, neighbors) {
  const others = [];
  for (let other = 0; other < count; other++) {
    if (other === anchor) continue;
    let squared = 0;
    for (let axis = 0; axis < 3; axis++) squared += (position[other * 3 + axis] - position[anchor * 3 + axis]) ** 2;
    others.push([squared, other]);
  }
  others.sort((first, second) => first[0] - second[0] || first[1] - second[1]);
  return [anchor, ...others.slice(0, neighbors - 1).map(entry => entry[1])];
}

test('the grid search picks the same neighbours as sorting every parent, ties on the lower number', () => {
  const lattice = Float64Array.from(Array.from({ length: 50 }, (unused, index) => [index % 10, Math.floor(index / 10), 0]).flat());
  let state = 11;
  const scattered = Float64Array.from({ length: 450 }, () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296) * 10);
  for (const [name, position] of [['lattice', lattice], ['scattered', scattered]]) {
    const count = position.length / 3;
    for (const neighbors of [2, 3, 4]) {
      const children = particleChildren({ count, position }, { count: 1, mode: 'interpolated', neighbors });
      for (let parent = 0; parent < count; parent++) {
        assert.deepEqual(Array.from(children.sources.slice(parent * neighbors, parent * neighbors + neighbors)), bruteForceSources(position, count, parent, neighbors), `${name} parent ${parent} neighbors ${neighbors}`);
      }
    }
  }
});

test('4000 parents with 1 child each find their neighbours in near linear time (measured 6 ms, was 2200 ms)', () => {
  let state = 9;
  const position = Float64Array.from({ length: 12000 }, () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296) * 100);
  const started = performance.now();
  const children = particleChildren({ count: 4000, position }, { count: 1, mode: 'interpolated' });
  assert.equal(children.count, 4000);
  assert.ok(performance.now() - started < 500, 'a search that sorts every parent for every child takes over 2 seconds here');
});

test('4000 parents at one point do not hang and keep the lowest numbers as neighbours', () => {
  const started = performance.now();
  const children = particleChildren({ count: 4000, position: new Float64Array(12000) }, { count: 1, mode: 'interpolated', neighbors: 3 });
  assert.ok(performance.now() - started < 2000);
  assert.deepEqual(Array.from(children.sources.slice(0, 3)), [0, 1, 2]);
  assert.deepEqual(Array.from(children.sources.slice(3 * 3999, 3 * 3999 + 3)), [3999, 0, 1]);
});

test('density keyed by id thins the same particles however the set is ordered, and without ids it keys by position in the set', () => {
  const count = 60;
  const ids = Uint32Array.from({ length: count }, (unused, index) => 100 + index);
  const set = { count, position: new Float64Array(count * 3), id: ids };
  const kept = applyParticleInfluence(set, { density: () => 0.5, seed: 3 });
  assert.deepEqual(Array.from(kept.id), Array.from(kept.source, index => ids[index]));
  const reversed = { count, position: new Float64Array(count * 3), id: Uint32Array.from(ids).reverse() };
  const keptReversed = applyParticleInfluence(reversed, { density: () => 0.5, seed: 3 });
  assert.deepEqual(Array.from(keptReversed.id).sort((a, b) => a - b), Array.from(kept.id).sort((a, b) => a - b));
  const plain = { count, position: new Float64Array(count * 3) };
  const once = applyParticleInfluence(plain, { density: () => 0.5, seed: 3 });
  const twice = applyParticleInfluence(once, { density: () => 0.5, seed: 3 });
  assert.ok(twice.count < once.count, 'without ids a second pass keys by the new numbers and thins again');
});

test('growing 4000 children stays fast', () => {
  const crowd = { count: 100, position: Float64Array.from({ length: 300 }, (unused, slot) => slot % 17), size: new Float64Array(100).fill(1) };
  const started = performance.now();
  particleChildren(crowd, { count: 40, mode: 'interpolated', seed: 1 });
  assert.ok(performance.now() - started < 2000);
});
