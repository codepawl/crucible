import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentScene } from '../src/agent-scene.js';

const SEGMENTS = 6;
const GUIDES = 10;
const EPSILON = 1e-5;
// The plain-hair positions built on origin/main before this change (guides 10, seed 5, 4 segments), the same pin as hair-children.test.js.
const PLAIN_HAIR_SHA256 = 'b7a384469c447f703b26281d5845661f9132abed171e7ae0dbf6d3713b0f439f';

function headRecipe(system = {}, count = GUIDES) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [{ id: 'head', geometry: 'head', material: 'fur' }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count, length: 0.3, segments: SEGMENTS, droop: 1.5, ...system }] },
  };
}

const furGeometry = scene => scene.parts.find(part => part.name === 'fur').geometry;
const hashOf = array => createHash('sha256').update(Buffer.from(array.buffer, array.byteOffset, array.byteLength)).digest('hex');
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vectorAt = (array, vertex) => [array[vertex * 3], array[vertex * 3 + 1], array[vertex * 3 + 2]];
const cardsScene = (cards = {}, system = {}, count = GUIDES) => createAgentScene(headRecipe({ cards, ...system }, count));

test('without cards the hair bytes are the ones built before this change', () => {
  const withoutOption = createAgentScene(headRecipe({ segments: 4, droop: 0.3, length: 0.2 }));
  assert.equal(hashOf(furGeometry(withoutOption).positions), PLAIN_HAIR_SHA256);
  assert.equal(furGeometry(withoutOption).uvs, undefined);
});

test('each strand is one strip: two vertices per point and two triangles per segment', () => {
  const scene = cardsScene();
  const geometry = furGeometry(scene);
  assert.equal(geometry.positions.length / 3, GUIDES * (SEGMENTS + 1) * 2);
  assert.equal(geometry.uvs.length / 2, GUIDES * (SEGMENTS + 1) * 2);
  assert.equal(geometry.indices.length, GUIDES * SEGMENTS * 6);
  assert.ok(Math.max(...geometry.indices) < geometry.positions.length / 3);
  const report = scene.inspect({}).particles.systems[0];
  assert.deepEqual([report.verticesPerStrand, report.cards], [(SEGMENTS + 1) * 2, true]);
});

test('cards.segments sets its own point count, and children become strips too', () => {
  const scene = cardsScene({ segments: 2 }, { children: { count: 3, radius: 0.02 } });
  assert.equal(furGeometry(scene).positions.length / 3, GUIDES * 4 * 3 * 2);
});

test('u spans 0 to 1 across the strip and v runs 0 at the root to 1 at the tip', () => {
  const { uvs } = furGeometry(cardsScene());
  for (let strand = 0; strand < GUIDES; strand++) {
    for (let point = 0; point <= SEGMENTS; point++) {
      const left = (strand * (SEGMENTS + 1) + point) * 2;
      assert.equal(uvs[left * 2], 0);
      assert.equal(uvs[(left + 1) * 2], 1);
      assert.ok(Math.abs(uvs[left * 2 + 1] - point / SEGMENTS) < EPSILON);
    }
  }
});

test('with an atlas each strand stays inside one cell and the cells are used', () => {
  const { uvs } = furGeometry(cardsScene({ atlas: { columns: 3, rows: 2 } }, {}, 40));
  const cells = new Set();
  for (let strand = 0; strand < 40; strand++) {
    const first = strand * (SEGMENTS + 1) * 2;
    const column = Math.floor(uvs[first * 2] * 3 + EPSILON);
    const row = Math.floor(uvs[first * 2 + 1] * 2 + EPSILON);
    cells.add(`${column},${row}`);
    for (let vertex = first; vertex < first + (SEGMENTS + 1) * 2; vertex++) {
      const u = uvs[vertex * 2] * 3 - column;
      const v = uvs[vertex * 2 + 1] * 2 - row;
      assert.ok(u >= -EPSILON && u <= 1 + EPSILON && v >= -EPSILON && v <= 1 + EPSILON, `strand ${strand} leaves its cell`);
    }
  }
  assert.equal(cells.size, 6);
});

test('a curved strand never flips: neighbouring normals keep a positive dot, with and without twist', () => {
  for (const twist of [0, 3]) {
    const { normals } = furGeometry(cardsScene({ twist }, { lean: 0.6 }, 30));
    for (let strand = 0; strand < 30; strand++) {
      for (let point = 0; point < SEGMENTS; point++) {
        const here = vectorAt(normals, (strand * (SEGMENTS + 1) + point) * 2);
        const next = vectorAt(normals, (strand * (SEGMENTS + 1) + point + 1) * 2);
        assert.ok(dot(here, next) > 0.5, `strand ${strand} point ${point} turns over (twist ${twist})`);
      }
    }
  }
});

test('the strip faces the surface normal side: its normal is across the tangent and leans outward', () => {
  const { normals, positions } = furGeometry(cardsScene({}, { lean: 0.6, droop: 0 }));
  const centre = vertex => [0, 1, 2].map(axis => (positions[vertex * 3 + axis] + positions[(vertex + 1) * 3 + axis]) / 2);
  for (let strand = 0; strand < GUIDES; strand++) {
    const vertex = strand * (SEGMENTS + 1) * 2;
    const root = centre(vertex);
    const surfaceNormal = root.map(value => value / Math.hypot(...root));
    const tangent = centre(vertex + 2).map((value, axis) => value - root[axis]);
    const side = [tangent[1] * surfaceNormal[2] - tangent[2] * surfaceNormal[1], tangent[2] * surfaceNormal[0] - tangent[0] * surfaceNormal[2], tangent[0] * surfaceNormal[1] - tangent[1] * surfaceNormal[0]];
    const normal = vectorAt(normals, vertex);
    assert.ok(Math.abs(dot(normal, side)) < 1e-3 * Math.hypot(...side), 'normal is not across the tangent and surface normal plane');
    assert.ok(dot(normal, surfaceNormal) > 0, 'strip faces into the surface');
  }
});

function stripWidth(geometry, strand, point) {
  const left = (strand * (SEGMENTS + 1) + point) * 2;
  const a = vectorAt(geometry.positions, left);
  const b = vectorAt(geometry.positions, left + 1);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('width sets the root and taper narrows the tip', () => {
  const geometry = furGeometry(cardsScene({ width: 0.02, taper: 0.75 }));
  assert.ok(Math.abs(stripWidth(geometry, 0, 0) - 0.02) < EPSILON);
  assert.ok(Math.abs(stripWidth(geometry, 0, SEGMENTS) - 0.005) < EPSILON);
  assert.ok(stripWidth(geometry, 0, 3) < stripWidth(geometry, 0, 1));
  assert.ok(Math.abs(stripWidth(furGeometry(cardsScene({ width: 0.02 })), 0, SEGMENTS) - 0.02) < EPSILON);
});

test('the same seed builds the same bytes, another cards seed changes only the atlas cells', () => {
  const atlas = { columns: 4, rows: 4 };
  const first = furGeometry(cardsScene({ atlas }, {}, 30));
  const again = furGeometry(cardsScene({ atlas }, {}, 30));
  assert.equal(hashOf(first.uvs), hashOf(again.uvs));
  assert.equal(hashOf(first.positions), hashOf(again.positions));
  const other = furGeometry(cardsScene({ atlas, seed: 9 }, {}, 30));
  assert.equal(hashOf(other.positions), hashOf(first.positions));
  assert.notEqual(hashOf(other.uvs), hashOf(first.uvs));
});

function bentSheetRecipe(system) {
  const turn = Math.SQRT1_2;
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'plane', segments: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur' }],
    armatures: [{ id: 'rig', bones: [
      { name: 'base', parent: null, head: [-1, 0, 0], tail: [0, 0, 0] },
      { name: 'tip', parent: 'base', head: [0, 0, 0], tail: [1, 0, 0] },
    ] }],
    nodes: [{ id: 'sheet', geometry: 'sheet', material: 'fur', scale: [2, 1, 1], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], skin: { armature: 'rig', maxInfluences: 2 } }, { id: 'fur', geometry: 'strands', material: 'fur' }],
    motion: { duration: 1, tracks: [{ kind: 'node', id: 'tip', property: 'rotation', interpolation: 'LINEAR', keyframes: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 0, turn, turn] }] }] },
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'sheet', seed: 2, count: 24, length: 0.1, segments: SEGMENTS, droop: 0, lean: 0, skinned: true, ...system }] },
  };
}

test('skinned cards follow the bone: card roots match the tube roots of the same posed hair', () => {
  const tubes = createAgentScene(bentSheetRecipe({}));
  const cards = createAgentScene(bentSheetRecipe({ cards: {} }));
  const atRest = Array.from(furGeometry(cards).positions);
  tubes.sampleMotion(1);
  cards.sampleMotion(1);
  const tube = furGeometry(tubes).positions;
  const strip = furGeometry(cards).positions;
  let moved = 0;
  for (let strand = 0; strand < 24; strand++) {
    const cardStart = strand * (SEGMENTS + 1) * 2;
    const root = [0, 1, 2].map(axis => (strip[cardStart * 3 + axis] + strip[(cardStart + 1) * 3 + axis]) / 2);
    const tubeStart = strand * (SEGMENTS + 1) * 3;
    const tubeRoot = [0, 1, 2].map(axis => (tube[tubeStart * 3 + axis] + tube[(tubeStart + 1) * 3 + axis] + tube[(tubeStart + 2) * 3 + axis]) / 3);
    assert.ok(Math.hypot(...root.map((value, axis) => value - tubeRoot[axis])) < EPSILON, `strand ${strand} root left the surface`);
    if (Math.hypot(...root.map((value, axis) => value - atRest[cardStart * 3 + axis])) > 0.05) moved++;
  }
  assert.ok(moved > 0, 'the cards moved with the bone');
  assert.ok(furGeometry(cards).normals.every(Number.isFinite));
});

test('bad values are refused with what to pass', () => {
  assert.throws(() => cardsScene({ taper: 2 }), /cards\.taper[\s\S]*0 to 1/);
  assert.throws(() => cardsScene({ width: 0 }), /cards\.width/);
  assert.throws(() => cardsScene({ segments: 9 }), /cards\.segments[\s\S]*1 to 8/);
  assert.throws(() => cardsScene({ atlas: { columns: 0 } }), /atlas\.columns/);
  assert.throws(() => cardsScene({ atlas: { columns: 16, rows: 16 } }), /atlas[\s\S]*at most 64 cells/);
  assert.throws(() => cardsScene({ twist: 'a' }), /cards\.twist/);
  assert.throws(() => cardsScene({ color: 1 }), /cards\.color[\s\S]*no such field/);
  assert.throws(() => cardsScene({ atlas: { cells: 2 } }), /cells/);
  assert.throws(() => cardsScene(null), /cards/);
});

test('cards are counted in the vertex budget before anything is built', () => {
  assert.throws(() => cardsScene({ segments: 8 }, { children: { count: 7 } }, 1000), /100000 vertices/);
});
