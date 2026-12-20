import assert from 'node:assert/strict';
import test from 'node:test';
import { compositionHints, gapHints, materialHints, overlapHints, visualContext } from '../bin/crucible-visual-context.mjs';

const block = { id: 'base', geo: { type: 'box', width: 2, height: 1, depth: 2 }, material: 'oak' };
const ball = { id: 'cap', geo: { type: 'sphere', radius: 0.25 }, material: 'brass', translation: [0, 0.875, 0] };
const materials = [
  { id: 'oak', color: [0.6, 0.4, 0.2], roughness: 0.4, metallic: 0.4 },
  { id: 'brass', color: [0.6, 0.41, 0.22], roughness: 0.37, metallic: 0.45 },
];
const scene = { camera: { fov: 39 }, materials, nodes: [block, ball], omittedNodes: 0 };

test('gap estimates include scale, rotation and cable ends but ignore hidden and parent-local shapes', () => {
  const hints = gapHints(scene.nodes);
  assert.deepEqual(hints[0], ['base', 'body', 'cap', 0.125]);
  const rotated = { ...block, rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] };
  assert.deepEqual(gapHints([rotated, ball]), []);
  assert.deepEqual(gapHints([{ ...block, scale: [1, 2, 1] }, ball]), []);
  assert.deepEqual(gapHints([block, { ...ball, parent: 'base' }, { ...ball, visible: false }]), []);
  const cable = { id: 'wire', geo: { type: 'line', from: [0, 0.5, 0], to: [0, 1, 0], radius: 0.01 } };
  assert.deepEqual(gapHints([block, cable]), [['wire', 'to', 'base', 0.49]]);
});

test('a post attached to the roof can still float above its base', () => {
  const post = { id: 'post', geo: { type: 'cylinder', radius: 0.05, height: 1 }, translation: [0, 1.04, 0] };
  const roof = { ...block, id: 'roof', translation: [0, 1.79, 0] };
  assert.deepEqual(gapHints([block, post, roof]), [['base', 'body', 'post', 0.04], ['post', 'bottom', 'base', 0.04]]);
  const other = { ...post, id: 'grounded', translation: [0.5, 1, 0] };
  assert.deepEqual(gapHints([block, post, roof, other]), [['post', 'bottom', 'base', 0.04]]);
  assert.deepEqual(gapHints([block, { ...post, translation: [0, 1, 0] }, roof]), []);
});

test('projection flags merged branches but ignores collinear sleeves and separate joints', () => {
  const line = (id, to, from = [0, 0, 0]) => ({ id, geo: { type: 'line', from, to } });
  const rods = [line('near', [0, 1, 1]), line('far', [0, 1, -1])];
  const camera = { eye: [0, 0, 5] };
  assert.deepEqual(overlapHints(rods, camera), [['near', 'far']]);
  assert.deepEqual(overlapHints(rods, { eye: [5, 0, 0] }), []);
  assert.deepEqual(overlapHints(rods, { ...camera, projection: 'orthographic' }), []);
  assert.deepEqual(overlapHints([rods[0], line('cap', [0, 0.2, 0.2]), line('other', [0, 2, 0], [0, 1, 0])], camera), []);
});

test('only distinct similar finishes with a shared screen edge produce a material hint', () => {
  const labels = [{ id: 'base', touching: ['cap', 'ghost'] }, { id: 'cap', touching: ['base'] }];
  assert.deepEqual(materialHints(scene, labels), [['base', 'cap']]);
  assert.deepEqual(materialHints(scene, []), []);
  const different = { ...materials[1], metallic: 1 };
  assert.deepEqual(materialHints({ ...scene, materials: [materials[0], different] }, labels), []);
  assert.deepEqual(materialHints({ ...scene, nodes: [block, { ...ball, material: 'oak' }] }, labels), []);
});

test('a final inspection keeps visual warnings without replaying the edit table', () => {
  const labels = [{ id: 'cap', visible: false, occluded_by: ['base', 'panel', 'other'] }];
  const final = visualContext(scene, labels, [], true);
  assert.match(final, /"cap","hidden","base","panel"/);
  assert.match(final, /Possible gaps/);
  assert.doesNotMatch(final, /other|Nodes|Materials|Camera/);
  const text = visualContext(scene, labels, ['base'], false);
  assert.match(text, /"base","oak",\{"type":"box"/);
  assert.match(text, /id,material,geo,translation/);
  assert.match(text, /"brass",\[0.6,0.41,0.22\]/);
});

test('dense scenes keep changed parts and trim complete rows without leaking unneeded transforms', () => {
  const nodes = Array.from({ length: 64 }, (_, i) => ({
    ...block, id: 'board-' + i + 'X'.repeat(70), translation: [i, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0, 1],
  }));
  const text = visualContext({ ...scene, nodes }, [], [nodes.at(-1).id], false);
  assert.match(text, /board-63X/);
  assert.match(text, /nodes omitted/);
  assert.doesNotMatch(text, /"q":|"s":/);
  assert.ok(text.length < 7000);
  const verification = visualContext({ ...scene, nodes }, [], [nodes.at(-1).id], false, true);
  assert.match(verification, /board-63X/);
  assert.ok(verification.length < 2600);
  assert.ok(verification.length < text.length / 2);
  for (const line of text.split('\n').filter(line => line.startsWith('['))) assert.ok(JSON.parse(line));
});

test('coverage uses surface samples and visible pixels, excluding hidden parts', () => {
  const labels = [
    { id: 'cap', x: 240, y: 80, visiblePixels: 1536, visible: true },
    { id: 'hidden', x: 0, y: 0, visiblePixels: 0, visible: false },
    { id: 'base', x: 120, y: 160, visiblePixels: 15360, visible: true },
  ];
  assert.deepEqual(compositionHints(labels), [['base', 25, 50, 10], ['cap', 50, 25, 1]]);
  assert.match(visualContext(scene, labels, [], false), /Largest watched parts/);
});

test('a white multiplier on a pattern does not imply a similar finish', () => {
  const oak = { ...materials[0], pattern: { type: 'wood', size: 1, axis: 'z' } };
  const textured = { ...scene, materials: [oak, materials[1]] };
  const labels = [{ id: 'base', touching: ['cap'] }];
  assert.deepEqual(materialHints(textured, labels), []);
  assert.match(visualContext(textured, labels, [], false), /"type":"wood","size":1,"axis":"z"/);
  assert.deepEqual(materialHints({ ...scene, materials: [{ ...materials[0], mapped: true }, materials[1]] }, labels), []);
});