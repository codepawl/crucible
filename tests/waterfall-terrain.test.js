import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaterfall, solveWaterfallTerrain } from '../src/nature.js';

function shelf(bed, end = .1) {
  const positions = [];
  for (const distance of [0, end, end - .02]) {
    for (const [index, height] of bed.entries()) {
      positions.push(index * .05, height - (distance === end - .02 ? .08 : 0), distance);
    }
  }
  return { positions, columns: bed.length - 1, rows: 2, speed: 1 };
}

const channel = shelf([.43, .4, .41, .402, .43]);
const solve = (shelves, flowRate = .0005) => solveWaterfallTerrain({ shelves, flowRate, poolLevel: 0 });

test('a submerged ridge merges two streams and a taller bank stays dry', () => {
  const low = solve([channel]);
  const high = solve([channel], .002);
  assert.equal(low.jets.length, 2);
  assert.equal(high.jets.length, 1);
  assert.ok(high.jets[0].width > low.jets[0].width + low.jets[1].width);
  assert.ok(high.jets[0].edge[0][0] > 0);
  assert.ok(high.jets[0].edge.at(-1)[0] < .2);
  assert.ok(low.jets[0].flowWeight > low.jets[1].flowWeight);
  assert.deepEqual(solve([channel]), low);
});

test('moving the rock break moves the origin, closing the left channel moves the stream right', () => {
  const { jets } = solve([shelf([.43, .43, .43, .4, .43], .15)]);
  assert.equal(jets.length, 1);
  assert.equal(jets[0].lip[2], .15);
  assert.ok(jets[0].lip[0] > .1);
  assert.deepEqual(jets[0].edge[12], [jets[0].lip[0], jets[0].lip[2]]);
});

test('terrain weights reach the renderer and conserve the supply at every tier', () => {
  const { jets, layers, flowRate } = solve([channel, shelf([.22, .2, .22], .3)]);
  assert.deepEqual(layers, [1, 1, 0]);
  assert.equal(jets[0].hit[1], jets[2].lip[1]);
  const { flow } = createWaterfall({ jets, flowRate });
  for (const tier of flow.tiers) assert.ok(Math.abs(tier.outgoing - flowRate) < 1e-12);
  for (const [index, jet] of jets.entries()) {
    assert.ok(Math.abs(flow.jets[index].flowRate - jet.flowWeight) < 1e-12);
  }
  delete jets[0].flowWeight;
  assert.throws(() => createWaterfall({ jets, flowRate }), /weights/);
});

test('malformed, inverted and undersampled terrain fail before rendering', () => {
  assert.throws(() => solve([]), RangeError);
  assert.throws(() => solve([{ ...channel, rows: 7 }]), RangeError);
  assert.throws(() => solve([{ ...channel, positions: channel.positions.with(1, NaN) }]), RangeError);
  assert.throws(() => solve([channel, channel]), RangeError);
  assert.throws(() => solve([channel], 0), RangeError);
});

test('supply head and discharge determine the fast branch of the velocity equation', () => {
  const rock = shelf([.4, .4, .4]);
  delete rock.speed;
  const options = { shelves: [rock], poolLevel: 0, supplyHead: .68, loss: .25, flowRate: .001 };
  const [section] = solveWaterfallTerrain(options).sections;
  const residual = section.level + 1.25 * section.speed ** 2 / 19.62 - options.supplyHead;
  assert.ok(Math.abs(residual) < 1e-7);
  assert.ok(Math.abs((section.level - .4) * .1 * section.speed - .001) < 1e-10);
  assert.ok(solveWaterfallTerrain({ ...options, supplyHead: .8 }).sections[0].speed > section.speed);
  assert.ok(solveWaterfallTerrain({ ...options, flowRate: .002 }).sections[0].speed < section.speed);
  assert.throws(() => solveWaterfallTerrain({ ...options, supplyHead: .39 }), /head/);
  assert.throws(() => solveWaterfallTerrain({ ...options, shelves: [channel] }), /Omit/);
});

test('downhill bed slope and impact losses feed the next shelf', () => {
  const shelves = [.4, .2].map(elevation => {
    const rock = shelf([elevation, elevation, elevation]);
    delete rock.speed;
    for (const index of [1, 4, 7]) rock.positions[index] += .01;
    return rock;
  });
  const options = { shelves, poolLevel: 0, supplyHead: .7, flowRate: .001 };
  const { sections } = solveWaterfallTerrain(options);
  assert.ok(Math.abs(sections[0].downwardSpeed / sections[0].speed - .1) < 1e-10);
  const dissipated = solveWaterfallTerrain({ ...options, retention: 0 });
  assert.ok(dissipated.sections[1].speed < sections[1].speed);
});
