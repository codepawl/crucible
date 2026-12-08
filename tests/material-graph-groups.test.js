import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeMaterialGraph, compileMaterialGraph, graphVertexGroupNames, normalizeMaterialGraph } from '../src/material-graph.js';
import { expandNodeGroups, NODE_GROUP_LIMITS } from '../src/material-graph-groups.js';

const NUMBER_INPUT = { type: 'number' };

const rustGroups = {
  chip: {
    inputs: { scale: { type: 'number', default: 6 }, seed: NUMBER_INPUT },
    outputs: { mask: { type: 'number', node: { smoothstep: [0.3, 0.7, { noise: { scale: { input: 'scale' }, seed: 4, octaves: 2 } }] } } },
  },
  paint: {
    inputs: { base: { type: 'vector' }, top: { type: 'vector' }, amount: NUMBER_INPUT },
    outputs: {
      color: { type: 'vector', node: { layer: { base: { input: 'base' }, top: { input: 'top' }, mask: { input: 'amount' }, edge: 0.5, softness: 0.1 } } },
      rough: { type: 'number', node: { mix: [0.9, 0.3, { input: 'amount' }] } },
    },
  },
};

const grouped = {
  nodeGroups: rustGroups,
  color: { group: { name: 'paint', output: 'color', inputs: { base: [0.45, 0.18, 0.06], top: [0.1, 0.35, 0.7], amount: { group: { name: 'chip', inputs: { scale: 9, seed: 1 } } } } } },
  roughness: { group: { name: 'paint', output: 'rough', inputs: { base: [0, 0, 0], top: [1, 1, 1], amount: { group: { name: 'chip', inputs: { scale: 9, seed: 1 } } } } } },
};

const mask = { smoothstep: [0.3, 0.7, { noise: { scale: 9, seed: 4, octaves: 2 } }] };
const expanded = {
  color: { layer: { base: [0.45, 0.18, 0.06], top: [0.1, 0.35, 0.7], mask, edge: 0.5, softness: 0.1 } },
  roughness: { mix: [0.9, 0.3, mask] },
};

function imageBytes(descriptor) {
  return descriptor ? Buffer.from(descriptor.image.data) : null;
}

test('a grouped graph expands to exactly the hand-expanded graph', () => {
  assert.deepEqual(expandNodeGroups(grouped), expanded);
});

test('a grouped graph compiles to the same nodes, cost and values as the expanded one', () => {
  const groupedCompiled = compileMaterialGraph(grouped);
  const expandedCompiled = compileMaterialGraph(expanded);
  assert.equal(groupedCompiled.nodeCount, expandedCompiled.nodeCount);
  assert.equal(groupedCompiled.cost, expandedCompiled.cost);
  for (const [u, v] of [[0.1, 0.2], [0.37, 0.81], [0.9, 0.5]]) {
    assert.deepEqual(groupedCompiled.outputs.color.parts.map(part => part(u, v)), expandedCompiled.outputs.color.parts.map(part => part(u, v)));
    assert.equal(groupedCompiled.outputs.roughness.evaluate(u, v), expandedCompiled.outputs.roughness.evaluate(u, v));
  }
});

test('a grouped graph bakes the same pixels as the expanded one', () => {
  const options = { resolution: 32, bump: 1 };
  const groupedBake = bakeMaterialGraph(grouped, options);
  const expandedBake = bakeMaterialGraph(expanded, options);
  assert.ok(imageBytes(groupedBake.map).equals(imageBytes(expandedBake.map)));
  assert.ok(imageBytes(groupedBake.metallicRoughnessMap).equals(imageBytes(expandedBake.metallicRoughnessMap)));
});

test('normalizing keeps the groups, and a normalized graph normalizes to itself', () => {
  const once = normalizeMaterialGraph(grouped, 64);
  assert.deepEqual(once, grouped);
  assert.deepEqual(normalizeMaterialGraph(once, 64), once);
});

test('a graph without groups is returned untouched', () => {
  const plain = { roughness: 0.5 };
  assert.equal(expandNodeGroups(plain), plain);
});

test('groups nest, and defaults fill an unwired input', () => {
  const nested = {
    nodeGroups: {
      inner: { inputs: { value: NUMBER_INPUT }, outputs: { result: { type: 'number', node: { mul: [{ input: 'value' }, 0.5] } } } },
      outer: { inputs: { value: NUMBER_INPUT, extra: { type: 'number', default: 0.1 } }, outputs: { result: { type: 'number', node: { add: [{ group: { name: 'inner', inputs: { value: { input: 'value' } } } }, { input: 'extra' }] } } } },
    },
    roughness: { group: { name: 'outer', inputs: { value: 0.8 } } },
  };
  assert.deepEqual(expandNodeGroups(nested), { roughness: { add: [{ mul: [0.8, 0.5] }, 0.1] } });
  assert.ok(Math.abs(compileMaterialGraph(nested).outputs.roughness.evaluate(0, 0) - 0.5) < 1e-12);
});

test('a group body can read a vertex group, and graph walkers see through groups', () => {
  const graph = {
    nodeGroups: { edge: { outputs: { weight: { type: 'number', node: { vertexGroup: { name: 'edge' } } } } } },
    roughness: { group: { name: 'edge' } },
  };
  assert.deepEqual(graphVertexGroupNames(graph), ['edge']);
});

function chainOfGroups(length) {
  const nodeGroups = {};
  for (let index = 0; index < length; index++) {
    const node = index === 0 ? 0.5 : { group: { name: `level${index - 1}` } };
    nodeGroups[`level${index}`] = { outputs: { result: { type: 'number', node } } };
  }
  return { nodeGroups, roughness: { group: { name: `level${length - 1}` } } };
}

test('nesting is allowed up to the depth limit and refused past it', () => {
  assert.doesNotThrow(() => expandNodeGroups(chainOfGroups(NODE_GROUP_LIMITS.maxDepth)));
  assert.throws(() => expandNodeGroups(chainOfGroups(NODE_GROUP_LIMITS.maxDepth + 1)), /nest deeper than 4.*Flatten/);
});

test('a group that contains itself, directly or through another group, is refused with what to change', () => {
  const direct = { nodeGroups: { loop: { outputs: { result: { type: 'number', node: { group: { name: 'loop' } } } } } }, roughness: { group: { name: 'loop' } } };
  assert.throws(() => expandNodeGroups(direct), /contain themselves \(loop -> loop\).*remove the instance of "loop"/);
  const indirect = {
    nodeGroups: {
      first: { outputs: { result: { type: 'number', node: { group: { name: 'second' } } } } },
      second: { outputs: { result: { type: 'number', node: { group: { name: 'first' } } } } },
    },
    roughness: 0.5,
  };
  assert.throws(() => expandNodeGroups(indirect), /first -> second -> first/);
});

test('the expanded node count is bounded', () => {
  const nodeGroups = {
    wide: { inputs: { value: NUMBER_INPUT }, outputs: { result: { type: 'number', node: { add: Array.from({ length: 8 }, (_, index) => ({ mul: [{ input: 'value' }, index] })) } } } },
  };
  const instance = value => ({ group: { name: 'wide', inputs: { value } } });
  assert.throws(() => expandNodeGroups({ nodeGroups, roughness: { add: Array.from({ length: 45 }, (_, index) => instance(index)) } }), /expand to more than 1024 nodes/);
});

test('group and node-per-group counts are bounded', () => {
  const tooMany = Object.fromEntries(Array.from({ length: NODE_GROUP_LIMITS.maxGroups + 1 }, (_, index) => [`group${index}`, { outputs: { result: { type: 'number', node: 0 } } }]));
  assert.throws(() => expandNodeGroups({ nodeGroups: tooMany, roughness: 0 }), /17 node groups, over the limit of 16/);
  const big = { nodeGroups: { big: { outputs: { result: { type: 'number', node: { add: Array.from({ length: 70 }, () => 1) } } } } }, roughness: 0 };
  assert.throws(() => expandNodeGroups(big), /over the limit of 64 for one group.*Split/);
});

test('unknown groups, unknown or missing sockets and wrong types say what to pass', () => {
  const definitions = { nodeGroups: rustGroups };
  const instance = group => ({ ...definitions, roughness: { group } });
  assert.throws(() => expandNodeGroups(instance({ name: 'nope' })), /unknown group "nope".*Declared groups: chip, paint/);
  assert.throws(() => expandNodeGroups(instance({ name: 'chip', inputs: { seed: 1, speed: 2 } })), /no input "speed".*Its inputs are scale, seed/);
  assert.throws(() => expandNodeGroups(instance({ name: 'chip' })), /input "seed" is not wired/);
  assert.throws(() => expandNodeGroups(instance({ name: 'chip', output: 'color', inputs: { seed: 1 } })), /no output "color".*Its outputs are mask/);
  assert.throws(() => expandNodeGroups(instance({ name: 'paint', inputs: { base: [0, 0, 0], top: [1, 1, 1], amount: 1 } })), /2 outputs.*"output": one of color, rough/);
  assert.throws(() => expandNodeGroups(instance({ name: 'chip', inputs: { seed: [1, 2, 3] } })), /input "seed" is a vector but the socket is a number/);
  assert.throws(() => expandNodeGroups(instance({ name: 'paint', output: 'color', inputs: { base: 1, top: [1, 1, 1], amount: 1 } })), /input "base" is a number but the socket is a vector/);
  assert.throws(() => expandNodeGroups({ nodeGroups: rustGroups, roughness: { group: { name: 'paint', output: 'color', inputs: { base: [0, 0, 0], top: [1, 1, 1], amount: { group: { name: 'paint', output: 'color', inputs: { base: [0, 0, 0], top: [1, 1, 1], amount: 0 } } } } } } }), /input "amount" is a vector but the socket is a number/);
});

test('definitions are checked: output types, names and reading an input outside a group', () => {
  const wrongType = { nodeGroups: { bad: { outputs: { result: { type: 'vector', node: 0.5 } } } }, roughness: 0 };
  assert.throws(() => expandNodeGroups(wrongType), /output "result" is a number but the socket is a vector/);
  assert.throws(() => expandNodeGroups({ nodeGroups: { 'bad name': { outputs: { result: { type: 'number', node: 0 } } } }, roughness: 0 }), /must start with a letter/);
  assert.throws(() => expandNodeGroups({ nodeGroups: { none: { inputs: {} } }, roughness: 0 }), /needs at least one output/);
  assert.throws(() => expandNodeGroups({ nodeGroups: { ok: { outputs: { result: { type: 'number', node: 0 } } } }, roughness: { input: 'x' } }), /only works inside a group body/);
  assert.throws(() => expandNodeGroups({ nodeGroups: { ok: { outputs: { result: { type: 'number', node: { input: 'missing' } } } } }, roughness: { group: { name: 'ok' } } }), /group input "missing" does not exist/);
  assert.throws(() => expandNodeGroups({ nodeGroups: { ok: { outputs: { result: { type: 'number', node: 0 } } } }, roughness: { group: { name: 'ok', speed: 1 } } }), /group has no field "speed"/);
});

const WIDE_NUMBER_GROUPS = Object.fromEntries([1, 2, 3, 4].map(level => {
  const spread = { add: Array.from({ length: 28 }, () => ({ input: 'value' })) };
  const body = level < 4 ? { group: { name: `level${level + 1}`, inputs: { value: spread } } } : spread;
  return [`level${level}`, { inputs: { value: NUMBER_INPUT }, outputs: { result: { type: 'number', node: body } } }];
}));

test('every read of a group input counts against the expanded node limit', () => {
  const graph = { nodeGroups: WIDE_NUMBER_GROUPS, roughness: { group: { name: 'level1', inputs: { value: 0.5 } } } };
  assert.throws(() => expandNodeGroups(graph), /expand to more than 1024 nodes/);
});

test('a default is expanded and counted like a given input, and cannot leak a group or input node', () => {
  const defaulted = defaultNode => ({
    nodeGroups: { holder: { inputs: { value: { type: 'number', default: defaultNode } }, outputs: { result: { type: 'number', node: { mul: [{ input: 'value' }, 2] } } } } },
    roughness: { group: { name: 'holder' } },
  });
  assert.deepEqual(expandNodeGroups(defaulted({ add: [1, 2] })).roughness, { mul: [{ add: [1, 2] }, 2] });
  assert.throws(() => expandNodeGroups(defaulted({ input: 'missing' })), /only works inside a group body/);
  assert.throws(() => expandNodeGroups(defaulted({ group: { name: 'holder' } })), /nest deeper/);
  const huge = { add: Array.from({ length: 63 }, (_, index) => ({ add: [index, index] })) };
  assert.throws(() => expandNodeGroups({
    nodeGroups: { ...defaulted(huge).nodeGroups },
    roughness: { add: Array.from({ length: 12 }, () => ({ group: { name: 'holder' } })) },
  }), /expand to more than 1024 nodes/);
});

test('group names that match Object.prototype members are unknown groups', () => {
  const nodeGroups = { g: { inputs: { a: NUMBER_INPUT }, outputs: { r: { type: 'number', node: { input: 'a' } } } } };
  for (const name of ['constructor', 'toString', '__proto__']) {
    assert.throws(() => expandNodeGroups({ nodeGroups, roughness: { group: { name: 'g', inputs: { a: { group: { name } } } } } }), /unknown group/);
    assert.throws(() => expandNodeGroups({ nodeGroups, roughness: { group: { name } } }), /unknown group/);
  }
});
