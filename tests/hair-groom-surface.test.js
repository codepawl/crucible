import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { GROOM_LIMITS } from '../src/hair-groom.js';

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
