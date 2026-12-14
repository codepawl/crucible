import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { loadParametricParts } from '../src/mesh.js';

const { definePart, instantiatePart, instantiatePartWithGeometries, describePart, MAX_PARAMETERS, MAX_OUTPUT_NODES, MAX_PART_GEOMETRIES } = await loadParametricParts();

const docsText = readFileSync(new URL('../docs/mesh.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const shelfText = [...docsText.matchAll(/```json\n([\s\S]*?)```/g)].map(match => match[1]).find(block => block.includes('"format": "crucible.part"'));
const shelfJson = JSON.parse(shelfText);

function legPart(extra = {}) {
  return {
    name: 'leg',
    parameters: [
      { name: 'length', type: 'number', default: 1, min: 0.5, max: 2 },
      { name: 'count', type: 'integer', default: 2, min: 1, max: 4 },
      { name: 'finish', type: 'choice', choices: ['oak', 'steel'], default: 'oak' },
      { name: 'tall', type: 'boolean', default: false },
      { name: 'offset', type: 'vector', default: [0, 0, 0], min: -10, max: 10 },
    ],
    nodes: [{ id: 'post', geometry: 'cube', material: 'wood', scale: [1, { param: 'length' }, 1] }],
    ...extra,
  };
}

function withNode(node, parameters) {
  const part = legPart({ nodes: [{ id: 'n', ...node }] });
  if (parameters) part.parameters = parameters;
  return part;
}

function valueOf(node, values) {
  return instantiatePart(withNode({ value: node }), values)[0].value;
}

test('definePart refuses what it cannot run, and says what to pass', () => {
  assert.throws(() => definePart({ name: 'a', parameters: [], nodes: [{ id: 'n', x: { param: 'missing' } }] }), /nodes\[0\]\.x refers to unknown parameter "missing"\. Declared: none/);
  assert.throws(() => definePart(withNode({ x: { param: 'ghost' } })), /unknown parameter "ghost"\. Declared: length, count/);
  const parameter = fields => legPart({ parameters: [{ name: 'p', type: 'number', default: 1, ...fields }] });
  assert.throws(() => definePart(parameter({ default: 9, max: 2 })), /parameter "p" default must be a number from -1000000000 to 2, got 9/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'p', type: 'integer', default: 1.5 }] })), /a whole number/);
  assert.throws(() => definePart(parameter({ min: 3, max: 2 })), /min 3 above max 2/);
  assert.throws(() => definePart(parameter({ type: 'color' })), /Use one of number, integer, boolean, choice, vector/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'c', type: 'choice', choices: ['a'], default: 'b' }] })), /must be one of a, got "b"/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'c', type: 'choice', default: 'a' }] })), /needs choices/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'b', type: 'boolean', default: 1 }] })), /must be true or false/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'v', type: 'vector', default: [1] }] })), /2 to 4 numbers/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'p', type: 'number', default: 1 }, { name: 'p', type: 'number', default: 1 }] })), /declared twice/);
  assert.throws(() => definePart(legPart({ parameters: [{ name: 'p', type: 'boolean', default: true, min: 0 }] })), /takes no min or max/);
  assert.throws(() => definePart({ ...legPart(), extra: 1 }), /unknown field extra/);
});

test('definePart refuses reserved names, non-JSON values and over-size parts', () => {
  assert.throws(() => definePart(legPart({ parameters: [{ name: '__proto__', type: 'number', default: 1 }] })), /"__proto__" is reserved/);
  assert.throws(() => definePart(legPart({ name: 'constructor' })), /"constructor" is reserved/);
  const polluted = JSON.parse('{"id":"n","__proto__":{"x":1}}');
  assert.throws(() => definePart({ name: 'a', nodes: [polluted] }), /reserved key "__proto__"/);
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n', x: () => 1 }] }), /not plain JSON/);
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n', x: Number.NaN }] }), /finite number/);
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n', x: new Date(0) }] }), /not plain JSON/);
  const many = Array.from({ length: MAX_PARAMETERS + 1 }, (_, index) => ({ name: `p${index}`, type: 'number', default: 1 }));
  assert.throws(() => definePart(legPart({ parameters: many, nodes: [{ id: "n" }] })), /at most 32/);
  assert.equal(definePart(legPart({ parameters: many.slice(0, MAX_PARAMETERS), nodes: [{ id: "n" }] })).parameters.length, MAX_PARAMETERS);
  assert.throws(() => definePart({ name: 'a', nodes: Array.from({ length: 129 }, (_, index) => ({ id: `n${index}` })) }), /1 to 128 recipe nodes/);
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n' }, { id: 'n' }] }), /repeats id "n"/);
  let deep = 1;
  for (let level = 0; level < 14; level++) deep = { op: 'neg', args: [deep] };
  assert.throws(() => definePart(withNode({ x: deep })), /deeper than 12 levels/);
  let nest = 1;
  for (let level = 0; level < 45; level++) nest = [nest];
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n', x: nest }] }), /deeper than 40 levels/);
  assert.throws(() => definePart({ name: 'a', nodes: [{ id: 'n', x: 'y'.repeat(300) }] }), /at most 256/);
});

test('expressions are data: an unknown op, a wrong arity or a stray index is refused and strings are never run', () => {
  assert.throws(() => definePart(withNode({ x: { op: 'eval', args: ['1+1'] } })), /uses op "eval"\. Use one of add, sub, mul/);
  assert.throws(() => definePart(withNode({ x: { op: 'constructor', args: [1, 2] } })), /uses op "constructor"/);
  assert.throws(() => definePart(withNode({ x: { op: 'neg', args: [1, 2] } })), /op "neg" takes 1 args, got 2/);
  assert.throws(() => definePart(withNode({ x: { op: 'select', args: [{ param: 'tall' }, 1] } })), /with two args needs cases/);
  assert.throws(() => definePart(withNode({ x: { op: 'select', args: [{ param: 'finish' }, { brass: 1 }] } })), /case brass that is not a choice of "finish"/);
  assert.throws(() => definePart(withNode({ x: { index: 'i' } })), /outside a repeat that names it/);
  assert.throws(() => definePart(withNode({ parent: 'nowhere' })), /parent must be the literal id of another node/);
  assert.throws(() => definePart(withNode({ repeat: { count: 2 } })), /repeat must be/);
  assert.equal(valueOf('1 + 1'), '1 + 1');
  assert.equal(valueOf('{ "param": "length" }'), '{ "param": "length" }');
});

test('every op gives its number, and a choice or boolean selects a value', () => {
  const two = { param: 'length' };
  assert.equal(valueOf({ op: 'add', args: [two, 1, 2] }, { length: 1.5 }), 4.5);
  assert.equal(valueOf({ op: 'sub', args: [two, 1] }, { length: 1.5 }), 0.5);
  assert.equal(valueOf({ op: 'mul', args: [two, 0.5] }, { length: 1.5 }), 0.75);
  assert.equal(valueOf({ op: 'div', args: [two, 3] }, { length: 1.5 }), 0.5);
  assert.equal(valueOf({ op: 'min', args: [two, 1] }, { length: 1.5 }), 1);
  assert.equal(valueOf({ op: 'max', args: [two, 1] }, { length: 1.5 }), 1.5);
  assert.equal(valueOf({ op: 'neg', args: [two] }, { length: 1.5 }), -1.5);
  assert.equal(valueOf({ op: 'at', args: [{ param: 'offset' }, 1] }, { offset: [1, 2, 3] }), 2);
  const finishCases = { op: 'select', args: [{ param: 'finish' }, { oak: 'wood' }, 'metal'] };
  assert.equal(valueOf(finishCases, { finish: 'oak' }), 'wood');
  assert.equal(valueOf(finishCases, { finish: 'steel' }), 'metal');
  const flag = { op: 'select', args: [{ param: 'tall' }, 2, 1] };
  assert.equal(valueOf(flag, { tall: true }), 2);
  assert.equal(valueOf(flag, {}), 1);
  assert.equal(valueOf({ op: 'select', args: [{ param: 'count' }, 'many', 'none'] }), 'many');
  assert.throws(() => valueOf({ op: 'select', args: [{ param: 'finish' }, { oak: 1 }] }, { finish: 'steel' }), /no case for "steel"\. Cases: oak/);
  assert.throws(() => valueOf({ op: 'div', args: [1, { op: 'sub', args: [two, 1] }] }, { length: 1 }), /divides by zero/);
  assert.throws(() => valueOf({ op: 'add', args: [{ param: 'finish' }, 1] }), /needs a number but got "oak"/);
  assert.throws(() => valueOf({ op: 'mul', args: [1e200, 1e200] }), /gave Infinity/);
  assert.deepEqual(valueOf({ param: 'offset' }, { offset: [1, 2, 3] }), [1, 2, 3]);
});

test('instantiatePart checks each value against its type and range and names the parameter', () => {
  const part = legPart();
  assert.throws(() => instantiatePart(part, { length: 5 }), /parameter "length" value must be a number from 0\.5 to 2, got 5/);
  assert.throws(() => instantiatePart(part, { count: 2.5 }), /parameter "count" value must be a whole number from 1 to 4/);
  assert.throws(() => instantiatePart(part, { finish: 'brass' }), /parameter "finish" value must be one of oak, steel/);
  assert.throws(() => instantiatePart(part, { tall: 'yes' }), /must be true or false/);
  assert.throws(() => instantiatePart(part, { offset: [0, 0] }), /must have 3 numbers/);
  assert.throws(() => instantiatePart(part, { offset: [0, 0, 99] }), /each from -10 to 10/);
  assert.throws(() => instantiatePart(part, { width: 1 }), /"leg" has no parameter width\. Parameters: length, count/);
  assert.throws(() => instantiatePart(part, { length: 1 }, { idPrefix: 'bad prefix' }), /idPrefix must be/);
  assert.throws(() => instantiatePart(part, 'nope'), /values for "leg" must be an object/);
  assert.equal(instantiatePart(part)[0].scale[1], 1);
});

test('placements get separate ids, the same inputs give the same bytes and the definition is untouched', () => {
  const part = definePart(legPart());
  const before = JSON.stringify(part);
  const first = instantiatePart(part, { length: 1.5 }, { idPrefix: 'a' });
  const second = instantiatePart(part, { length: 0.75 }, { idPrefix: 'b' });
  assert.deepEqual(first.map(node => node.id), ['a.post']);
  assert.deepEqual(second.map(node => node.id), ['b.post']);
  assert.deepEqual(first[0].scale, [1, 1.5, 1]);
  assert.deepEqual(second[0].scale, [1, 0.75, 1]);
  assert.equal(JSON.stringify(instantiatePart(part, { length: 1.5 }, { idPrefix: 'a' })), JSON.stringify(first));
  assert.equal(JSON.stringify(part), before);
  first[0].scale.push(9);
  assert.deepEqual(instantiatePart(part, { length: 1.5 }, { idPrefix: 'a' })[0].scale, [1, 1.5, 1]);
  const input = legPart();
  const inputBefore = JSON.stringify(input);
  definePart(input);
  instantiatePart(input, { length: 2 });
  assert.equal(JSON.stringify(input), inputBefore);
});

test('repeat, include and parent work, and counts are bounded', () => {
  const part = {
    name: 'row',
    parameters: [{ name: 'count', type: 'integer', default: 3, min: 0, max: 100 }, { name: 'extra', type: 'boolean', default: false }],
    nodes: [
      { id: 'root' },
      { id: 'bar', parent: 'root', repeat: { count: { param: 'count' }, as: 'i' }, translation: [{ op: 'mul', args: [{ index: 'i' }, 2] }, 0, 0] },
      { id: 'cap', parent: 'root', include: { param: 'extra' } },
    ],
  };
  const nodes = instantiatePart(part, {}, { idPrefix: 'r' });
  assert.deepEqual(nodes.map(node => node.id), ['r.root', 'r.bar-0', 'r.bar-1', 'r.bar-2']);
  assert.deepEqual(nodes.map(node => node.parent), [undefined, 'r.root', 'r.root', 'r.root']);
  assert.deepEqual(nodes[3].translation, [4, 0, 0]);
  assert.deepEqual(instantiatePart(part, { count: 0, extra: true }).map(node => node.id), ['root', 'cap']);
  assert.throws(() => instantiatePart(part, { count: 65 }), /repeat\.count gave 65\. Use a whole number from 0 to 64/);
  assert.throws(() => definePart({ ...part, nodes: [...part.nodes, { id: 'kid', parent: 'bar' }] }), /parent "bar" repeats/);
  const wide = { name: 'wide', parameters: [], nodes: Array.from({ length: 9 }, (_, index) => ({ id: `n${index}`, repeat: { count: 64, as: 'i' } })) };
  assert.throws(() => instantiatePart(wide), new RegExp(`more than ${MAX_OUTPUT_NODES} nodes`));
});

test('parts nest to a bounded depth and a loop is refused', () => {
  const leg = definePart(legPart());
  const table = {
    name: 'table',
    parameters: [{ name: 'legLength', type: 'number', default: 1, min: 0.5, max: 2 }],
    nodes: [{ id: 'left', part: 'leg', values: { length: { op: 'mul', args: [{ param: 'legLength' }, 1] } }, translation: [-1, 0, 0] }],
  };
  const library = { leg };
  const nodes = instantiatePart(table, { legLength: 1.5 }, { idPrefix: 't', library });
  assert.deepEqual(nodes.map(node => node.id), ['t.left', 't.left.post']);
  assert.deepEqual(nodes[0].translation, [-1, 0, 0]);
  assert.equal(nodes[1].parent, 't.left');
  assert.deepEqual(nodes[1].scale, [1, 1.5, 1]);
  assert.throws(() => instantiatePart(table, { legLength: 1 }), /places part "leg" that is not in the library/);
  assert.throws(() => definePart(table, { library: {} }), /not in the library/);
  assert.equal(definePart(table, { library }).name, 'table');
  assert.throws(() => instantiatePart(table, { legLength: 1 }, { library: { leg: { ...legPart(), parameters: [] } } }), /refers to unknown parameter "length"/);

  const loop = { name: 'loop', nodes: [{ id: 'again', part: 'loop' }] };
  assert.throws(() => definePart(loop, { library: { loop } }), /places itself \(loop > loop\)/);
  assert.throws(() => instantiatePart(loop, {}, { library: { loop } }), /places itself/);
  const ping = { name: 'ping', nodes: [{ id: 'x', part: 'pong' }] };
  const pong = { name: 'pong', nodes: [{ id: 'x', part: 'ping' }] };
  assert.throws(() => instantiatePart(ping, {}, { library: { ping, pong } }), /places itself \(ping > pong > ping\)/);

  const chain = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`p${index}`, { name: `p${index}`, nodes: [{ id: 'x', part: `p${index + 1}` }] }]));
  chain.p7 = { name: 'p7', nodes: [{ id: 'leaf' }] };
  assert.throws(() => instantiatePart(chain.p0, {}, { library: chain }), /nest 5 levels deep .* at most 5 parts/);
  assert.throws(() => definePart(chain.p0, { library: chain }), /nest 5 levels deep .* at most 5 parts/);
  // Five parts in a chain (four placement levels) is the documented limit and works; a sixth is refused.
  const five = { ...chain, p4: { name: 'p4', nodes: [{ id: 'leaf' }] } };
  assert.equal(instantiatePart(chain.p0, {}, { library: five }).length, 5);
  assert.equal(definePart(chain.p0, { library: five }).name, 'p0');
  assert.throws(() => instantiatePart(chain.p0, {}, { library: { ...chain, p5: { name: 'p5', nodes: [{ id: 'leaf' }] } } }), /nest 5 levels deep/);
});

test('describePart lists the parameters as a form', () => {
  const form = describePart(legPart());
  assert.equal(form.name, 'leg');
  assert.deepEqual(form.parameters[0], { name: 'length', label: 'length', type: 'number', default: 1, min: 0.5, max: 2 });
  assert.deepEqual(form.parameters[1], { name: 'count', label: 'count', type: 'integer', default: 2, min: 1, max: 4, step: 1 });
  assert.deepEqual(form.parameters[2].choices, ['oak', 'steel']);
  assert.equal(form.parameters[3].type, 'boolean');
  assert.deepEqual(form.parameters[4].default, [0, 0, 0]);
  form.parameters[2].choices.push('x');
  assert.deepEqual(describePart(legPart()).parameters[2].choices, ['oak', 'steel']);
});

test('a definition survives a save and load round trip with the same output', () => {
  const part = definePart(shelfJson);
  const loaded = JSON.parse(JSON.stringify(part));
  assert.deepEqual(loaded, part);
  assert.deepEqual(definePart(loaded), part);
  const values = { origin: [3, 0, 1], shelves: 5, finish: 'steel' };
  assert.equal(JSON.stringify(instantiatePartWithGeometries(loaded, values, { idPrefix: 'x' })), JSON.stringify(instantiatePartWithGeometries(part, values, { idPrefix: 'x' })));
});

function shelfRecipe(placements) {
  const placed = placements.map(([values, idPrefix]) => instantiatePartWithGeometries(shelfJson, values, { idPrefix }));
  const nodes = placed.flatMap(result => result.nodes);
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }, ...placed.flatMap(result => result.geometries)],
    materials: [{ id: 'wood', color: [0.6, 0.4, 0.2] }, { id: 'metal', color: [0.6, 0.6, 0.7] }],
    nodes,
  };
}

function sceneFingerprint(recipe) {
  const scene = createAgentScene(recipe);
  const hash = createHash('sha256');
  for (const part of scene.parts) hash.update(`${part.name}|${part.material}|${[...part.matrix].map(value => value.toFixed(6)).join(',')}\n`);
  return { count: scene.parts.length, names: scene.parts.map(part => part.name), hash: hash.digest('hex'), matrices: scene.parts.map(part => [...part.matrix]) };
}

test('the documented shelf placed three times builds through the recipe path with different geometry each time', () => {
  const placements = [[{}, 'left'], [{ origin: [2, 0, 0], shelves: 6, finish: 'steel' }, 'middle'], [{ origin: [4, 0, 0], width: 1.6, back: false }, 'right']];
  const first = sceneFingerprint(shelfRecipe(placements));
  const second = sceneFingerprint(shelfRecipe(placements));
  assert.equal(first.hash, second.hash);
  const counts = ['left', 'middle', 'right'].map(prefix => first.names.filter(name => name.startsWith(`${prefix}.`)).length);
  assert.deepEqual(counts, [2 + 4 + 1, 2 + 6 + 1, 2 + 4]);
  const boards = prefix => first.names.map((name, index) => [name, first.matrices[index]]).filter(([name]) => name.startsWith(`${prefix}.board`));
  assert.equal(boards('left')[0][1][0], 1, 'a board is not scaled: its width is in the geometry');
  assert.ok(Math.abs(boards('right')[0][1][0] - 1) < 1e-6);
  assert.ok(Math.abs(boards('middle')[0][1][12] - 2) < 1e-6, 'the middle shelf stands at x 2');
  assert.notEqual(sceneFingerprint(shelfRecipe([[{ shelves: 5 }, 'left']])).hash, sceneFingerprint(shelfRecipe([[{}, 'left']])).hash);
});

function boltPart(extra = {}) {
  return {
    name: 'bolt',
    parameters: [
      { name: 'length', type: 'number', default: 0.04, min: 0.01, max: 0.2 },
      { name: 'radius', type: 'number', default: 0.005, min: 0.002, max: 0.02 },
    ],
    geometries: [{ id: 'shaft', type: 'extrude', depth: { param: 'length' }, contour: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [{ op: 'mul', args: [{ param: 'radius' }, x] }, { op: 'mul', args: [{ param: 'radius' }, y] }]) }],
    nodes: [{ id: 'body', geometry: 'shaft', material: 'metal' }, { id: 'washer', geometry: 'cube', material: 'metal' }],
    ...extra,
  };
}

test('part geometries resolve their values, get prefixed ids and rewrite the node references', () => {
  const { geometries, nodes } = instantiatePartWithGeometries(boltPart(), { length: 0.1 }, { idPrefix: 'b1' });
  assert.equal(geometries.length, 1);
  assert.equal(geometries[0].id, 'b1.shaft');
  assert.equal(geometries[0].type, 'extrude');
  assert.equal(geometries[0].depth, 0.1);
  assert.deepEqual(geometries[0].contour[2], [0.005, 0.005]);
  assert.equal(nodes[0].geometry, 'b1.shaft', 'a node that names a part geometry points at the prefixed id');
  assert.equal(nodes[1].geometry, 'cube', 'a scene geometry is left alone');
  const other = instantiatePartWithGeometries(boltPart(), { length: 0.1, radius: 0.01 }, { idPrefix: 'b2' });
  assert.equal(other.geometries[0].id, 'b2.shaft');
  assert.notDeepEqual(other.geometries[0].contour, geometries[0].contour);
});

test('equal resolved geometry is shared, and a registry shares it across calls so 100 bolts make one geometry', () => {
  const single = instantiatePartWithGeometries({ name: 'two', parameters: [], geometries: [{ id: 'a', type: 'box', bevel: 0 }, { id: 'b', type: 'box', bevel: 0 }], nodes: [{ id: 'x', geometry: 'a' }, { id: 'y', geometry: 'b' }] });
  assert.equal(single.geometries.length, 1);
  assert.equal(single.nodes[0].geometry, single.nodes[1].geometry);
  const registry = new Map();
  const all = Array.from({ length: 100 }, (_, index) => instantiatePartWithGeometries(boltPart(), {}, { idPrefix: "bolt" + index, registry }));
  assert.equal(all.flatMap(result => result.geometries).length, 1);
  assert.equal(new Set(all.flatMap(result => result.nodes.map(node => node.geometry))).size, 2);
  assert.equal(all[99].nodes[0].geometry, 'bolt0.shaft');
  const longer = instantiatePartWithGeometries(boltPart(), { length: 0.1 }, { idPrefix: 'long', registry });
  assert.equal(longer.geometries.length, 1);
  assert.equal(JSON.stringify(instantiatePartWithGeometries(boltPart(), {}, { idPrefix: 'z' })), JSON.stringify(instantiatePartWithGeometries(boltPart(), {}, { idPrefix: 'z' })));
  assert.throws(() => instantiatePartWithGeometries(boltPart(), {}, { registry: {} }), /registry must be a Map/);
});

test('instantiatePart refuses a part with geometries and names the function to call', () => {
  assert.throws(() => instantiatePart(boltPart()), /defines geometries.*instantiatePartWithGeometries/);
  const holder = { name: 'holder', nodes: [{ id: 'one', part: 'bolt', values: { length: 0.1 } }] };
  assert.throws(() => instantiatePart(holder, {}, { library: { bolt: boltPart() } }), /instantiatePartWithGeometries/);
  const placed = instantiatePartWithGeometries(holder, {}, { idPrefix: 'h', library: { bolt: boltPart() } });
  assert.equal(placed.geometries[0].id, 'h.one.shaft');
  assert.equal(placed.nodes[1].geometry, 'h.one.shaft');
});

test('geometry errors name the geometry and the field', () => {
  assert.throws(() => definePart(boltPart({ geometries: [{ id: 'shaft', type: 'extrude', depth: { param: 'gone' } }] })), /geometries\[0\] "shaft"\.depth refers to unknown parameter "gone"/);
  const badContour = { id: 'shaft', type: 'extrude', contour: [[0, 0], [{ op: 'eval', args: [1] }, 0]] };
  assert.throws(() => definePart(boltPart({ geometries: [badContour] })), /geometries\[0\] "shaft"\.contour\[1\]\[0\] uses op "eval"/);
  assert.throws(() => definePart(boltPart({ geometries: [{ id: 'shaft', type: 'extrude', depth: { index: 'i' } }] })), /geometries\[0\] "shaft"\.depth reads index/);
  assert.throws(() => definePart(boltPart({ geometries: [{ id: 'a', type: 'box' }, { id: 'a', type: 'box' }] })), /geometries\[1\] "a" repeats an id/);
  assert.throws(() => definePart(boltPart({ geometries: [{ id: 'a' }] })), /geometries\[0\] "a"\.type must be a literal geometry type/);
  assert.throws(() => definePart(boltPart({ geometries: [{ type: 'box' }] })), /geometries\[0\] needs a literal id/);
  assert.throws(() => definePart(boltPart({ geometries: [] })), /1 to 64 geometry records/);
  const many = Array.from({ length: MAX_PART_GEOMETRIES + 1 }, (_, index) => ({ id: "g" + index, type: 'box' }));
  assert.throws(() => definePart(boltPart({ geometries: many })), /1 to 64 geometry records, got 65/);
  assert.equal(definePart(boltPart({ geometries: many.slice(0, MAX_PART_GEOMETRIES) })).geometries.length, MAX_PART_GEOMETRIES);
  const lengthOutOfRange = () => instantiatePartWithGeometries(boltPart(), { length: 5 });
  assert.throws(lengthOutOfRange, /parameter "length" value must be a number from 0\.01 to 0\.2/);
  const divides = boltPart({ geometries: [{ id: 'shaft', type: 'extrude', depth: { op: 'div', args: [1, { op: 'sub', args: [{ param: 'length' }, 0.04] }] } }] });
  assert.throws(() => instantiatePartWithGeometries(divides), /bolt\.geometries "shaft"\.depth divides by zero/);
});

test('a part geometry changes the real vertex extent of the built mesh, and the definition still round trips', () => {
  const build = values => {
    const { geometries, nodes } = instantiatePartWithGeometries(boltPart(), values, { idPrefix: 'b' });
    const scene = createAgentScene({
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{ id: 'cube', type: 'box', bevel: 0 }, ...geometries],
      materials: [{ id: 'metal', color: [0.6, 0.6, 0.7] }],
      nodes,
    });
    const { positions } = scene.parts.find(entry => entry.name === 'b.body').geometry;
    const zs = Array.from({ length: positions.length / 3 }, (_, index) => positions[index * 3 + 2]);
    return Math.max(...zs) - Math.min(...zs);
  };
  assert.ok(Math.abs(build({}) - 0.04) < 1e-6);
  assert.ok(Math.abs(build({ length: 0.12 }) - 0.12) < 1e-6);
  const loaded = JSON.parse(JSON.stringify(definePart(boltPart())));
  assert.deepEqual(definePart(loaded), definePart(boltPart()));
});

test('output ids never collide: a repeat next to a literal id is refused at define time, and geometry ids stay apart', () => {
  const clash = { name: 'clash', nodes: [{ id: 'a', repeat: { count: 3, as: 'i' } }, { id: 'a-1' }] };
  assert.throws(() => definePart(clash), /nodes\[0\] "a" repeats and makes "a-1".*Rename "a-1"/);
  assert.equal(definePart({ name: 'ok', nodes: [{ id: 'a', repeat: { count: 3, as: 'i' } }, { id: 'a-x' }, { id: 'a2' }] }).nodes.length, 3);
  assert.throws(() => definePart({ name: 'bad', nodes: [{ id: 'a' }, { id: 'a' }] }), /repeats id "a"/);
  const geometryClash = { name: 'g', geometries: [{ id: 'a', type: 'box' }, { id: 'b', type: 'box', bevel: 1 }], nodes: [{ id: 'n', part: 'g2' }] };
  const second = { name: 'g2', geometries: [{ id: 'a', type: 'box', bevel: 2 }], nodes: [{ id: 'm' }] };
  assert.equal(instantiatePartWithGeometries(geometryClash, {}, { library: { g2: second } }).geometries.length, 3);
  const direct = { name: 'h', geometries: [{ id: 'n', type: 'box' }, { id: 'p', type: 'box', bevel: 1 }], nodes: [{ id: 'x', geometry: 'n' }] };
  assert.equal(instantiatePartWithGeometries(direct, {}, { idPrefix: 'q' }).geometries.map(geometry => geometry.id).join(), 'q.n,q.p');
});

test('a failing call leaves the registry untouched, and the next good call returns the geometry', () => {
  const registry = new Map();
  const failing = boltPart({ nodes: [{ id: 'body', geometry: 'shaft' }, { id: 'bad', scale: { op: 'div', args: [1, { op: 'sub', args: [{ param: 'length' }, 0.04] }] } }] });
  const before = JSON.stringify([...registry]);
  assert.throws(() => instantiatePartWithGeometries(failing, {}, { idPrefix: 'a', registry }), /divides by zero/);
  assert.equal(JSON.stringify([...registry]), before);
  const good = instantiatePartWithGeometries(failing, { length: 0.1 }, { idPrefix: 'b', registry });
  assert.equal(good.geometries.length, 1);
  assert.equal(good.nodes[0].geometry, good.geometries[0].id);
  assert.equal(registry.size, 1);
  const again = instantiatePartWithGeometries(failing, { length: 0.1 }, { idPrefix: 'c', registry });
  assert.equal(again.geometries.length, 0);
  assert.equal(again.nodes[0].geometry, good.geometries[0].id);
  assert.throws(() => instantiatePart(boltPart(), {}, { registry }), /instantiatePartWithGeometries/);
  assert.equal(registry.size, 1);
});

test('node references: parent and relations.to name nodes of the part and get the prefix, other ids are kept', () => {
  const part = {
    name: 'rack',
    nodes: [
      { id: 'base' },
      { id: 'arm', parent: 'base', geometry: 'cube', material: 'm', relations: [{ kind: 'attach', to: 'base', side: '+x' }, { kind: 'attach', to: 'floor', side: '-y' }] },
      { id: 'pegs', repeat: { count: 2, as: 'i' }, relations: [{ kind: 'attach', to: 'arm' }] },
      { id: 'bad', relations: [{ kind: 'attach', to: 'pegs' }] },
    ],
  };
  assert.throws(() => instantiatePart(part, {}, { idPrefix: 'r' }), /nodes\[3\]\.relations\[0\]\.to names "pegs", which repeats/);
  part.nodes.pop();
  const nodes = instantiatePart(part, {}, { idPrefix: 'r' });
  assert.equal(nodes[1].parent, 'r.base');
  assert.deepEqual(nodes[1].relations.map(relation => relation.to), ['r.base', 'floor']);
  assert.equal(nodes[2].relations[0].to, 'r.arm');
  assert.equal(part.nodes[1].relations[0].to, 'base', 'the definition keeps its own ids');
});

test('include must resolve to true or false', () => {
  const part = include => ({ name: 'inc', parameters: [{ name: 'flag', type: 'boolean', default: true }, { name: 'n', type: 'integer', default: 1, min: 0, max: 3 }], nodes: [{ id: 'x', include }] });
  assert.equal(instantiatePart(part({ param: 'flag' })).length, 1);
  assert.equal(instantiatePart(part({ op: 'select', args: [{ param: 'flag' }, false, true] })).length, 0);
  assert.throws(() => instantiatePart(part({ param: 'n' })), /nodes\[0\] "x" include must resolve to true or false, got 1/);
  assert.throws(() => instantiatePart(part('yes')), /include must resolve to true or false, got "yes"/);
  assert.throws(() => instantiatePart(part(0)), /got 0/);
});
