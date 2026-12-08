import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { meshFromGeometry, applyMeshEdits } from '../src/mesh.js';
import { vertexGroupWeights } from '../src/mesh-data.js';
import { NAMED_ATTRIBUTE_PREFIX, MAX_NAMED_ATTRIBUTES } from '../src/mesh-named-attributes.js';

const slab = () => meshFromGeometry(box(0, 4));
const heightOf = { attr: 'position', component: 'y' };
const run = edits => applyMeshEdits(slab(), edits).mesh;
const stored = (mesh, name) => mesh.attributes.point[NAMED_ATTRIBUTE_PREFIX + name];

test('store_attribute keeps a number outside 0 to 1 and a field reads it back', () => {
  const mesh = run([
    { op: 'store_attribute', name: 'heat', type: 'number', value: { mul: [heightOf, 40] } },
    { op: 'store_attribute', name: 'copy', type: 'number', value: { add: [{ attr: 'attribute', name: 'heat' }, 1] } },
  ]);
  const heat = stored(mesh, 'heat');
  const copy = stored(mesh, 'copy');
  assert.equal(heat.size, 1);
  assert.ok(Math.max(...heat.data) > 5, 'values above 1 are kept');
  assert.ok(Math.min(...heat.data) < -5, 'negative values are kept');
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    assert.ok(Math.abs(heat.data[vertex] - mesh.positions[vertex * 3 + 1] * 40) < 1e-4);
    assert.ok(Math.abs(copy.data[vertex] - (heat.data[vertex] + 1)) < 1e-4);
  }
});

test('store_attribute stores a vector and a field reads its components', () => {
  const mesh = run([
    { op: 'store_attribute', name: 'flow', type: 'vector', value: { vec: [heightOf, 7, -3] } },
    { op: 'store_attribute', name: 'flowY', type: 'number', value: { attr: 'attribute', name: 'flow', type: 'vector', component: 'y' } },
    { op: 'store_attribute', name: 'flowCopy', type: 'vector', value: { attr: 'attribute', name: 'flow', type: 'vector' } },
  ]);
  const flow = stored(mesh, 'flow');
  assert.equal(flow.size, 3);
  assert.deepEqual(Array.from(stored(mesh, 'flowCopy').data), Array.from(flow.data));
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    assert.ok(Math.abs(flow.data[vertex * 3] - mesh.positions[vertex * 3 + 1]) < 1e-6);
    assert.equal(flow.data[vertex * 3 + 1], 7);
    assert.equal(flow.data[vertex * 3 + 2], -3);
    assert.equal(stored(mesh, 'flowY').data[vertex], 7);
  }
});

test('select limits the write and unselected vertices keep 0 or the earlier value', () => {
  const mesh = run([
    { op: 'store_attribute', name: 'mark', type: 'number', value: 5, select: { tag: 'top' } },
  ]);
  const values = Array.from(stored(mesh, 'mark').data);
  assert.ok(values.includes(5) && values.includes(0), 'only the top vertices are written');
  const overwritten = run([
    { op: 'store_attribute', name: 'mark', type: 'number', value: 5 },
    { op: 'store_attribute', name: 'mark', type: 'number', value: -2, select: { tag: 'top' } },
  ]);
  const second = Array.from(stored(overwritten, 'mark').data);
  assert.ok(second.includes(5) && second.includes(-2));
});

test('attributes survive set_position and subdivide like vertex groups', () => {
  const edits = [
    { op: 'vertex_group', name: 'g', weight: 0.5 },
    { op: 'store_attribute', name: 'heat', type: 'number', value: 3 },
    { op: 'store_attribute', name: 'flow', type: 'vector', value: [1, 2, 3] },
  ];
  const moved = run([...edits, { op: 'set_position', offset: [0, 1, 0] }]);
  assert.equal(stored(moved, 'heat').data.length, moved.vertexCount);
  assert.ok(stored(moved, 'heat').data.every(value => value === 3));
  const subdivided = run([...edits, { op: 'subdivide', levels: 1 }]);
  assert.ok(subdivided.vertexCount > slab().vertexCount);
  assert.equal(vertexGroupWeights(subdivided, 'g').length, subdivided.vertexCount);
  assert.equal(stored(subdivided, 'heat').data.length, subdivided.vertexCount);
  assert.equal(stored(subdivided, 'flow').data.length, subdivided.vertexCount * 3);
  assert.ok(stored(subdivided, 'heat').data.every(value => Math.abs(value - 3) < 1e-5), 'a constant stays constant');
});

test('a repeat zone reads a stored attribute', () => {
  const base = slab();
  const mesh = run([
    { op: 'store_attribute', name: 'lift', type: 'number', value: 0.25 },
    { op: 'repeat', count: 2, steps: [{ set: 'position', to: { add: [{ attr: 'position' }, { vec: [0, { attr: 'attribute', name: 'lift' }, 0] }] } }] },
  ]);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    assert.ok(Math.abs(mesh.positions[vertex * 3 + 1] - base.positions[vertex * 3 + 1] - 0.5) < 1e-6);
  }
});

test('recipes without store_attribute give the same vertex group bytes and no named attributes', () => {
  const mesh = run([
    { op: 'vertex_group', name: 'top', select: { tag: 'top' }, weight: 1 },
    { op: 'displace', field: 1, strength: 0.2, midlevel: 0, direction: 'y', group: 'top' },
    { op: 'vertex_group', name: 'ramp', field: { attr: 'group', name: 'top' } },
  ]);
  assert.deepEqual(Object.keys(mesh.attributes.point).sort(), ['group:ramp', 'group:top']);
  assert.deepEqual(Array.from(vertexGroupWeights(mesh, 'ramp')), Array.from(vertexGroupWeights(mesh, 'top')));
  const withAttribute = run([
    { op: 'vertex_group', name: 'top', select: { tag: 'top' }, weight: 1 },
    { op: 'store_attribute', name: 'extra', type: 'number', value: 9 },
    { op: 'displace', field: 1, strength: 0.2, midlevel: 0, direction: 'y', group: 'top' },
    { op: 'vertex_group', name: 'ramp', field: { attr: 'group', name: 'top' } },
  ]);
  assert.deepEqual(Array.from(withAttribute.positions), Array.from(mesh.positions));
  assert.deepEqual(Array.from(vertexGroupWeights(withAttribute, 'ramp')), Array.from(vertexGroupWeights(mesh, 'ramp')));
});

test('validation and bounds errors name the fix', () => {
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', value: 1 }]), /type.*one of number, vector/s);
  assert.throws(() => run([{ op: 'store_attribute', type: 'number', value: 1 }]), /name/);
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', type: 'number' }]), /value.*field expression/s);
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', type: 'number', value: [1, 2, 3] }]), /number/);
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', type: 'vector', value: 1 }]), /vector/);
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', type: 'number', value: { attr: 'attribute', name: 'missing' } }]), /Unknown attribute missing.*store_attribute/s);
  assert.throws(() => run([
    { op: 'store_attribute', name: 'a', type: 'vector', value: [1, 2, 3] },
    { op: 'store_attribute', name: 'b', type: 'number', value: { attr: 'attribute', name: 'a' } },
  ]), /Attribute a is a vector; read it with "type": "vector"/);
  assert.throws(() => run([
    { op: 'store_attribute', name: 'a', type: 'vector', value: [1, 2, 3] },
    { op: 'store_attribute', name: 'a', type: 'number', value: 1 },
  ]), /already holds a vector/);
  assert.throws(() => run([{ op: 'store_attribute', name: 'big', type: 'number', value: { mul: [1e6, 1e6, 1e6, 1e6, 1e6, 1e6, 1e6, 1] } }]), /cannot hold.*clamping/s);
  const tooMany = Array.from({ length: MAX_NAMED_ATTRIBUTES + 1 }, (_, number) => ({ op: 'store_attribute', name: `a${number}`, type: 'number', value: number }));
  assert.throws(() => run(tooMany), new RegExp(`at most ${MAX_NAMED_ATTRIBUTES} named attributes`));
  assert.throws(() => run([{ op: 'store_attribute', name: 'a', type: 'number', value: { attr: 'attribute', name: 'x', component: 'x' } }]), /takes no component/);
});
