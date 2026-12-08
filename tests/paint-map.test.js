import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { bakeMaterialGraph, graphPaintSettings } from '../src/material-graph.js';
import { materialViewForGeometry, normalizeMaterialPattern } from '../src/material-patterns.js';
import { bakePaintMap, paintMap, readPaintSettings } from '../src/paint-map.js';

const RESOLUTION = 128;
// A 2 by 2 metre quad in the XZ plane at y = 0: texel (column, row) sits at x = -1 + 2u, z = -1 + 2v.
const QUAD = {
  positions: Float32Array.from([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
  uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
};

function settingsOf(strokes, output = 'mask', space = 'object') {
  return readPaintSettings({ strokes, output, space });
}

function texelAt(map, x, z) {
  const column = Math.min(RESOLUTION - 1, Math.floor((x + 1) / 2 * RESOLUTION));
  const row = Math.min(RESOLUTION - 1, Math.floor((z + 1) / 2 * RESOLUTION));
  const offset = (row * map.width + column) * 4;
  return Array.from(map.data.slice(offset, offset + 3));
}

const maskAt = (map, x, z) => texelAt(map, x, z)[0];

test('texels inside the radius are painted and none beyond it', () => {
  const radius = 0.5;
  const map = bakePaintMap(QUAD, settingsOf([{ points: [[0, 0, 0]], radius, hardness: 1 }]), RESOLUTION);
  let inside = 0;
  for (let row = 0; row < RESOLUTION; row++) {
    for (let column = 0; column < RESOLUTION; column++) {
      const x = -1 + 2 * (column + 0.5) / RESOLUTION;
      const z = -1 + 2 * (row + 0.5) / RESOLUTION;
      const distance = Math.hypot(x, z);
      const value = map.data[(row * RESOLUTION + column) * 4];
      if (distance <= radius - 0.02) {
        assert.equal(value, 255, `texel at ${x}, ${z} is inside`);
        inside++;
      }
      if (distance >= radius + 0.02) assert.equal(value, 0, `texel at ${x}, ${z} is outside`);
    }
  }
  assert.ok(inside > 1000);
});

test('strength scales the coverage', () => {
  const map = bakePaintMap(QUAD, settingsOf([{ points: [[0, 0, 0]], radius: 0.5, strength: 0.5, hardness: 1 }]), RESOLUTION);
  assert.ok(Math.abs(maskAt(map, 0, 0) - 128) <= 1);
});

test('a harder brush covers at least as much at every distance', () => {
  const hardnesses = [0, 0.25, 0.5, 0.75, 1];
  const maps = hardnesses.map(hardness => bakePaintMap(QUAD, settingsOf([{ points: [[0, 0, 0]], radius: 0.8, hardness }]), RESOLUTION));
  for (const distance of [0.1, 0.3, 0.5, 0.6, 0.7, 0.78]) {
    const values = maps.map(map => maskAt(map, distance, 0));
    for (let index = 1; index < values.length; index++) assert.ok(values[index] >= values[index - 1], `distance ${distance}: ${values.join(', ')}`);
  }
  assert.ok(maskAt(maps[0], 0.6, 0) < maskAt(maps[4], 0.6, 0));
});

test('a polyline paints a capsule around its segments', () => {
  const map = bakePaintMap(QUAD, settingsOf([{ points: [[-0.5, 0, 0], [0.5, 0, 0]], radius: 0.2, hardness: 1 }]), RESOLUTION);
  assert.equal(maskAt(map, 0, 0.15), 255);
  assert.equal(maskAt(map, 0.65, 0), 255, 'the round end cap');
  assert.equal(maskAt(map, 0.8, 0), 0);
  assert.equal(maskAt(map, 0, 0.3), 0);
  assert.equal(maskAt(map, 0.6, 0.18), 0, 'the corner of a box around the segment stays clear');
});

test('colour composites in stroke order and unpainted texels read black', () => {
  const red = { points: [[-0.2, 0, 0]], radius: 0.5, hardness: 1, color: '#ff0000' };
  const blue = { points: [[0.2, 0, 0]], radius: 0.5, hardness: 1, color: '#0000ff' };
  const redFirst = bakePaintMap(QUAD, settingsOf([red, blue], 'color'), RESOLUTION);
  const blueFirst = bakePaintMap(QUAD, settingsOf([blue, red], 'color'), RESOLUTION);
  assert.deepEqual(texelAt(redFirst, 0, 0), [0, 0, 255]);
  assert.deepEqual(texelAt(blueFirst, 0, 0), [255, 0, 0]);
  assert.deepEqual(texelAt(redFirst, -0.6, 0), [255, 0, 0]);
  assert.deepEqual(texelAt(redFirst, 0.9, 0.9), [0, 0, 0]);
});

test('the same strokes give the same bytes twice', () => {
  const strokes = [{ points: [[-0.5, 0, -0.5], [0.5, 0, 0.5]], radius: 0.4, hardness: 0.3, color: '#33cc99' }, { points: [[0, 0, 0]], radius: 0.7, strength: 0.6 }];
  for (const output of ['mask', 'color']) {
    const first = bakePaintMap(QUAD, settingsOf(strokes, output), RESOLUTION);
    const second = bakePaintMap(QUAD, settingsOf(strokes, output), RESOLUTION);
    assert.deepEqual(first.data, second.data);
  }
});

test('world space places the mesh with the part matrix first', () => {
  const moved = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]);
  const stroke = { points: [[5, 0, 0]], radius: 0.5, hardness: 1 };
  const world = bakePaintMap(QUAD, settingsOf([stroke], 'mask', 'world'), RESOLUTION, moved);
  const object = bakePaintMap(QUAD, settingsOf([stroke], 'mask', 'object'), RESOLUTION, moved);
  assert.equal(maskAt(world, 0, 0), 255);
  assert.equal(maskAt(object, 0, 0), 0);
});

test('a graph without a paint node bakes the same bytes as before', () => {
  const graph = { color: { mul: [[0.9, 0.5, 0.2], { noise: { scale: 6, seed: 3 } }] }, roughness: { gradient: {} } };
  const baked = bakeMaterialGraph(normalizeMaterialPattern({ type: 'graph', resolution: 256, graph }).graph, { resolution: 256, bump: 1 });
  const hash = createHash('sha256').update(Buffer.from(baked.map.image.data)).digest('hex');
  assert.equal(hash, GRAPH_WITHOUT_PAINT_HASH);
});

const GRAPH_WITHOUT_PAINT_HASH = '11a7e69cc0ce5fae937b1a87688dfb3096ff36629b5692d9b4b6793a8b2887ce';

const PAINT_GRAPH = { color: { paint: { strokes: [{ points: [[0, 0, 0]], radius: 0.5, hardness: 1 }], output: 'mask' } } };

test('a paint node needs uv mapping and a mesh with UVs, and names uv_project', () => {
  assert.throws(() => normalizeMaterialPattern({ type: 'graph', graph: PAINT_GRAPH }), /paint node.*"mapping": "uv".*uv_project/);
  assert.throws(() => normalizeMaterialPattern({ type: 'graph', mapping: 'box', graph: PAINT_GRAPH }), /paint node.*"mapping": "uv"/);
  const pattern = normalizeMaterialPattern({ type: 'graph', mapping: 'uv', resolution: 256, graph: PAINT_GRAPH });
  const bare = { positions: QUAD.positions, indices: QUAD.indices };
  assert.throws(() => materialViewForGeometry({ pattern, map: null }, bare, 'plank'), /uv_project/);
  assert.throws(() => paintMap(bare, settingsOf([{ points: [[0, 0, 0]], radius: 1 }]), 64, 'plank'), /uv_project/);
});

test('bad strokes and too much work are refused with what to pass', () => {
  assert.throws(() => readPaintSettings({ strokes: [] }), /1 to 64 strokes/);
  assert.throws(() => readPaintSettings({ strokes: [{ points: [[0, 0, 0]], radius: 0 }] }), /radius/);
  assert.throws(() => readPaintSettings({ strokes: [{ points: [[0, 0]], radius: 1 }] }), /\[x, y, z\]/);
  assert.throws(() => readPaintSettings({ strokes: [{ points: [[0, 0, 0]], radius: 1, color: 'red' }] }), /hex colour/);
  assert.throws(() => readPaintSettings({ strokes: [{ points: [[0, 0, 0]], radius: 1, strength: 2 }] }), /strength/);
  const many = Array.from({ length: 33 }, () => ({ points: [[0, 0, 0]], radius: 1 }));
  const graph = { color: { paint: { strokes: many, output: 'color' } } };
  assert.throws(() => normalizeMaterialPattern({ type: 'graph', mapping: 'uv', resolution: 1024, graph }), /texel-stroke steps/);
  assert.ok(normalizeMaterialPattern({ type: 'graph', mapping: 'uv', resolution: 1024, graph: { color: { paint: { strokes: many } } } }));
});

test('a paint node inside a node group paints the mesh', () => {
  const graph = {
    nodeGroups: {
      spot: {
        inputs: { radius: { type: 'number', default: 0.5 } },
        outputs: { mask: { type: 'number', node: { paint: { strokes: [{ points: [[0, 0, 0]], radius: 0.5, hardness: 1 }] } } } },
      },
    },
    color: { group: { name: 'spot', output: 'mask' } },
  };
  const pattern = normalizeMaterialPattern({ type: 'graph', mapping: 'uv', resolution: 256, graph });
  assert.equal(graphPaintSettings(pattern.graph).length, 1);
  const view = materialViewForGeometry({ pattern, map: null }, QUAD, 'plank');
  const { image } = view.map;
  const size = image.width;
  const red = (x, z) => image.data[(Math.floor((z + 1) / 2 * size) * size + Math.floor((x + 1) / 2 * size)) * 4];
  assert.equal(red(0, 0), 255);
  assert.equal(red(0.9, 0.9), 0);
});

test('the same paint node twice shares one baked map', () => {
  const mask = { paint: { strokes: [{ points: [[0, 0, 0]], radius: 0.5 }] } };
  const pattern = normalizeMaterialPattern({ type: 'graph', mapping: 'uv', resolution: 256, graph: { color: mask, roughness: mask } });
  assert.equal(graphPaintSettings(pattern.graph).length, 1);
});
