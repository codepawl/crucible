import assert from 'node:assert/strict';
import test from 'node:test';
import { createSurfaceRunoff, sampleRunoffSurface } from '../src/glaze-webgpu.js';

function sheet(edge, height, id) {
  return [
    -.1, height, -.1, id, edge, height, -.1, 0, edge, height, .1, 0,
    -.1, height, -.1, id, edge, height, .1, 0, -.1, height, .1, 0,
  ];
}

const tree = new Float32Array([-.1, .004, -.1, 14, .02, .01, .1, 4,
  ...sheet(0, .01, 1), ...sheet(.02, .004, 2)]);
const hit = { position: [-.004, .01, 0], normal: [0, 1, 0], velocity: [.6, -1, 0], radius: .001, surface: 1 };

test('respect the height ceiling under an overhang and the edge of a pad', () => {
  assert.equal(sampleRunoffSurface(tree, -.004, 0, .02).surface, 1);
  assert.equal(sampleRunoffSurface(tree, -.004, 0, .008).surface, 2);
  assert.equal(sampleRunoffSurface(tree, .021, 0, .02), null);
});

test('transfer to a lower sheet, cling at its rim and strike the pool once on each replay', () => {
  const events = [];
  const runoff = createSurfaceRunoff({
    tree, level: 0, acceleration: () => [.25, 0], rimDelay: drop => drop.surface === 2 ? .04 : 0,
    onDetach: drop => events.push(drop.surface),
    onTransfer: (drop, next) => events.push([drop.surface, next]),
    onLand: drop => events.push([drop.x, drop.y, drop.age]),
  });
  function play() {
    events.length = 0;
    runoff.deposit(hit);
    let held = 0;
    for (let i = 0; i < 192; i++) {
      runoff.advance(1 / 192);
      if (runoff.drops[0]?.hold > 0) held++;
    }
    assert.ok(held >= 7);
    assert.deepEqual(events.slice(0, 3), [1, [1, 2], 2]);
    assert.equal(events.length, 4);
    assert.ok(events[3][0] > .02);
    assert.equal(events[3][1], 0);
    assert.equal(runoff.drops.length, 0);
    return events.slice();
  }
  const first = play();
  runoff.deposit(hit);
  runoff.reset();
  assert.deepEqual(play(), first);
});

test('coalescing beads preserve volume and cancel opposite momentum', () => {
  const runoff = createSurfaceRunoff({ tree, level: 0 });
  assert.throws(() => runoff.deposit({ ...hit, position: [NaN, 0, 0] }), TypeError);
  runoff.deposit(hit);
  runoff.deposit({ ...hit, velocity: [-.6, -1, 0] });
  runoff.advance(0);
  assert.equal(runoff.drops.length, 1);
  assert.ok(Math.abs(runoff.drops[0].radius ** 3 - 2e-9) < 1e-16);
  assert.equal(runoff.drops[0].velocity[0], 0);
});

test('surface tension sets the oscillation period and viscosity dissipates shape energy', () => {
  function response(viscosity, surfaceTension, time) {
    const runoff = createSurfaceRunoff({ tree, level: 0, viscosity, surfaceTension });
    const drop = runoff.deposit({ ...hit, velocity: [0, -1, 0] });
    const start = drop.deformation;
    runoff.advance(time);
    return drop.deformation / start;
  }
  const halfPeriod = Math.PI * Math.sqrt(1000 * hit.radius ** 3 / (8 * .072));
  assert.ok(Math.abs(response(0, .072, halfPeriod) + 1) < 1e-10);
  assert.ok(Math.abs(response(0, .288, halfPeriod) - 1) < 1e-10);
  assert.ok(Math.abs(response(.001, .072, halfPeriod)) < .99);
  assert.ok(response(1, .072, halfPeriod) > 0);
});

test('a more viscous bead travels less and zero tension releases it immediately', () => {
  function travel(viscosity) {
    const runoff = createSurfaceRunoff({ tree, level: 0, viscosity, wetting: () => .5 });
    const drop = runoff.deposit(hit);
    runoff.advance(.02);
    return drop.x;
  }
  assert.ok(travel(.1) < travel(.001));
  const runoff = createSurfaceRunoff({ tree, level: 0, viscosity: .001, wetting: () => 1 });
  const drop = runoff.deposit({ ...hit, position: [-.00001, .01, 0] });
  runoff.advance(.004);
  assert.ok(drop.airborne);
});
