import assert from 'node:assert/strict';
import test from 'node:test';
import { createWaterfall, solveWaterfallSection } from '../src/nature.js';
import { sampleWaterJet } from '../src/physics-water-jet.js';

const jet = { lip: [0, .2, -.18], hit: [.04, 0, 0], width: .04 };
const pool = { center: [0, 0, 0], width: .5, depth: .25 };
const options = { jets: [jet], pool };

test('centre line follows the falling jet, including flight time', () => {
  const [part] = createWaterfall({ jets: [jet] }).parts;
  const { positions, uvs } = part.geometry;
  const { time } = sampleWaterJet({ downwardSpeed: .15, drop: .2 });
  for (let i = 12; i < positions.length / 3; i += 25) {
    const t = uvs[i * 2];
    assert.ok(Math.abs(positions[3 * i + 1] - (.2 - .15 * t - 4.905 * t * t)) < 1e-6);
  }
  assert.ok(Math.abs(uvs.at(-2) - time) < 1e-6);
});

test('jet, pool and spray animate and reproduce the same pose on seek', () => {
  const fall = createWaterfall(options);
  const pose = t => fall.seek(t).map(part => [...part.morph.weights]);
  const start = pose(0), next = pose(.04);
  assert.equal(start.length, 4);
  for (const [i, part] of fall.parts.entries()) {
    assert.notDeepEqual(start[i], next[i]);
    assert.ok(part.geometry.positions.every(Number.isFinite));
    assert.ok(part.geometry.morphTargets.some(target => target.positions.some(x => x !== 0)));
    assert.ok(part.geometry.indices.every(j => j < part.geometry.positions.length / 3));
  }
  assert.deepEqual(pose(0), start);
  assert.deepEqual(fall.parts[2].geometry.positions, createWaterfall(options).parts[2].geometry.positions);
  assert.throws(() => fall.seek(NaN), /seconds/);
});

test('rejects unbounded or impossible waterfall inputs', () => {
  for (const jets of [[], Array(17).fill(jet), null]) assert.throws(() => createWaterfall({ jets }), /jets/);
  for (const change of [{ width: -1 }, { hit: [0, 1, 0] }, { lip: [0, 1] }, { downwardSpeed: Infinity }]) {
    assert.throws(() => createWaterfall({ jets: [{ ...jet, ...change }] }));
  }
  assert.throws(() => createWaterfall({ ...options, pool: { ...pool, center: [0, .1, 0] } }), /height/);
});


test('foam follows the same wave pose and spray has round closed silhouettes', () => {
  const falls = createWaterfall(options);
  const [, basin, spray, foam] = falls.parts;
  assert.equal(foam.name, 'waterfall-foam');
  assert.ok(foam.geometry.positions.length > 0);
  assert.ok(foam.geometry.positions.length <= 2600 * 9 * 3);
  assert.equal(foam.morph, basin.morph);
  for (const time of [0, .123, 1.5, .123]) {
    falls.seek(time);
    assert.deepEqual(foam.morph.weights, basin.morph.weights);
  }
  const edges = new Map();
  const indices = spray.geometry.indices;
  for (let i = 0; i < 60; i += 3) {
    for (let j = 0; j < 3; j++) {
      const x = indices[i + j];
      const y = indices[i + (j + 1) % 3];
      const pair = [Math.min(x, y), Math.max(x, y)].join(',');
      edges.set(pair, (edges.get(pair) || 0) + 1);
    }
  }
  assert.equal(edges.size, 30);
  assert.ok([...edges.values()].every(count => count === 2));
});

const lower = { lip: [.02, .2, -.17], hit: [.05, 0, 0], width: .032 };
const upper = { lip: [0, .37, -.33], hit: [0, .2, -.17], width: .085 };

test('a shared sheet depth splits steady flow and passes it to the next tier in height order', () => {
  const jets = [lower, upper, { ...lower, width: .018, hit: [-.07, 0, .06] }];
  const flowRate = .0012;
  const { flow, parts } = createWaterfall({ jets, flowRate });
  assert.deepEqual(flow.tiers.map(tier => tier.outlets), [[1], [0, 2]]);
  assert.equal(flow.tiers[0].outgoing, flow.tiers[1].incoming);
  for (const tier of flow.tiers) {
    assert.ok(Math.abs(tier.outgoing - flowRate) < 1e-14);
    for (let step = 0; step <= 68; step++) {
      let total = 0;
      for (const index of tier.outlets) {
        const { sample, flowRate: share } = flow.jets[index];
        const { width, depth, speed } = sample(step / 68);
        assert.ok(Math.abs(width * depth * speed - share) < 1e-14);
        total += width * depth * speed;
        if (step === 0) assert.ok(Math.abs(depth - tier.depth) < 1e-14);
        const { positions } = parts[index].geometry;
        const offset = step * 25 * 3;
        const [x, , z] = jets[index].lip;
        const [endX, , endZ] = jets[index].hit;
        const span = ((positions[offset + 72] - positions[offset]) * (endZ - z) -
          (positions[offset + 74] - positions[offset + 2]) * (endX - x)) / Math.hypot(endX - x, endZ - z);
        assert.ok(Math.abs(span - width) < 1e-6);
      }
      assert.ok(Math.abs(total - flowRate) < 1e-14);
    }
  }
});

test('doubling the supply doubles thickness without moving the outlet or changing the flight', () => {
  const jets = [upper, lower];
  const a = createWaterfall({ jets, flowRate: .0006 });
  const b = createWaterfall({ jets, flowRate: .0012 });
  for (const [index, stream] of a.flow.jets.entries()) {
    for (const fraction of [0, .5, 1]) {
      const first = stream.sample(fraction);
      const second = b.flow.jets[index].sample(fraction);
      assert.equal(second.depth, 2 * first.depth);
      assert.equal(second.speed, first.speed);
      assert.equal(second.width, first.width);
    }
    assert.equal(b.parts[index].material.snippet.uniforms.sheetDepth.value, 2 * a.parts[index].material.snippet.uniforms.sheetDepth.value);
  }
  assert.equal(createWaterfall({ jets }).flow, undefined);
});

test('flow rejects disconnected levels, invalid supplies and extrapolation', () => {
  for (const flowRate of [0, -1, Infinity, NaN, '1']) {
    assert.throws(() => createWaterfall({ jets: [jet], flowRate }), /flowRate/);
  }
  const disconnected = { ...upper, hit: [0, .19, -.17] };
  assert.throws(() => createWaterfall({ jets: [disconnected, lower], flowRate: .001 }), /next lip/);
  assert.throws(() => createWaterfall({ jets: [lower, { ...jet, hit: [0, .1, 0] }], flowRate: .001 }), /landing/);
  const { flow } = createWaterfall({ jets: [jet], flowRate: .001 });
  assert.throws(() => flow.jets[0].sample(1.1), /fraction/);
});

test('water levels follow channel elevation and preserve the specified discharge across dry banks', () => {
  for (const bed of [[0, 0], [.41, .31, .41, .32, .41], new Float32Array([.3, .3, .31, .32])]) {
    const section = { bed, width: .24, speed: 1.4, flowRate: .0012 };
    const { level, depths } = solveWaterfallSection(section);
    const spacing = section.width / (bed.length - 1);
    let area = 0;
    for (let i = 0; i < bed.length; i++) {
      assert.equal(depths[i], Math.max(0, level - bed[i]));
      if (i) area += (depths[i] + depths[i - 1]) * spacing / 2;
    }
    assert.ok(Math.abs(area * section.speed - section.flowRate) < 1e-13);
    const raised = solveWaterfallSection({ ...section, bed: Array.from(bed, height => height + .1) });
    assert.ok(Math.abs(raised.level - level - .1) < 1e-12);
  }
});

test('waterfall sections require a sampled bed and a positive flow and speed', () => {
  const section = { width: .2, speed: 1, flowRate: .0012, bed: [0, 0] };
  for (const change of [{ bed: [0] }, { bed: [0, NaN] }, { width: -1 }, { speed: 0 }, { flowRate: 0 }]) {
    assert.throws(() => solveWaterfallSection({ ...section, ...change }), RangeError);
  }
});
