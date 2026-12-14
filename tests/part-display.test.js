import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { createSceneQuery } from '../src/scene-query.js';
import { setPartsLocked } from '../src/agent-locks.js';
import { setPartsDisplay, displayOf, isSelectable, rendersInFinal } from '../src/part-display.js';
import { boundsSegments, edgeDisplayOf, partsForTarget, describePartDraw, drawFor } from '../src/part-display-draw.js';
import { nodeIdsInRectangle } from '../src/studio-box-select.js';
import { createThroughPicker } from '../src/studio-shading-parts.js';
import { createViewportHover } from '../src/studio-viewport-hover.js';

function recipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'floor', type: 'box', bevel: 0 }, { id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'stone', color: [0.3, 0.3, 0.35] }, { id: 'paint', color: [0.8, 0.25, 0.2] }],
    nodes: [
      { id: 'ground', geometry: 'floor', material: 'stone', translation: [0, -0.2, 0], scale: [10, 0.4, 10] },
      { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
      { id: 'orb', geometry: 'cube', material: 'paint', translation: [2.2, 0.5, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

const AGENT = scene => ({ expectedRevision: scene.revision, actor: 'agent' });
const setDisplayOperation = fields => [{ type: 'operator', name: 'set-display', ...fields }];

function nodeOf(scene, id) {
  return scene.exportRecipe().nodes.find(node => node.id === id);
}

test('a recipe that never sets display keeps its bytes, and setting the defaults back restores them', () => {
  const scene = createAgentScene(recipe());
  const before = JSON.stringify(scene.exportRecipe());
  assert.deepEqual(['ground', 'hero'].map(id => [displayOf(nodeOf(scene, id)), isSelectable(nodeOf(scene, id)), rendersInFinal(nodeOf(scene, id))]), [['solid', true, true], ['solid', true, true]]);
  setPartsDisplay(scene, { parts: ['hero'], display: 'wire', selectable: false, render: false });
  assert.notEqual(JSON.stringify(scene.exportRecipe()), before);
  setPartsDisplay(scene, { parts: ['hero'], display: 'solid', selectable: true, render: true });
  assert.equal(JSON.stringify(scene.exportRecipe()), before);
});

test('each display mode draws the described edges: bounds is the 12 edges of the local box', () => {
  const segments = boundsSegments(Float32Array.of(-1, -2, -3, 1, 2, 3, 0, 0, 0));
  assert.equal(segments.length / 7, 12);
  const lengths = [];
  for (let edge = 0; edge < 12; edge++) {
    const at = edge * 7;
    lengths.push(Math.hypot(segments[at + 3] - segments[at], segments[at + 4] - segments[at + 1], segments[at + 5] - segments[at + 2]));
  }
  assert.deepEqual(lengths.sort((a, b) => a - b), [2, 2, 2, 2, 4, 4, 4, 4, 6, 6, 6, 6]);
  const parts = [
    { id: 'a', geometry: { positions: Float32Array.of(0, 0, 0) }, properties: { display: 'bounds' } },
    { id: 'b', geometry: { positions: Float32Array.of(0, 0, 0) }, properties: { display: 'wire' } },
    { id: 'c', geometry: { positions: Float32Array.of(0, 0, 0) } },
  ];
  assert.deepEqual(describePartDraw(parts, 'viewport', { wireEdges: () => 18 }), [{ id: 'a', draw: 'bounds', edges: 12 }, { id: 'b', draw: 'wire', edges: 18 }, { id: 'c', draw: 'solid' }]);
});

test('a final render ignores wire and bounds and skips only a part with render false', () => {
  const parts = [
    { id: 'a', properties: { display: 'bounds' } },
    { id: 'b', properties: { display: 'wire', render: false } },
    { id: 'c', properties: { render: false } },
    { id: 'd' },
  ];
  assert.deepEqual(parts.map(part => drawFor(part, 'render')), ['solid', 'skip', 'skip', 'solid']);
  assert.deepEqual(parts.map(part => drawFor(part, 'viewport')), ['bounds', 'wire', 'solid', 'solid']);
  const hiddenIn = target => partsForTarget(parts, target).map(part => part.visible === false);
  assert.deepEqual(hiddenIn('viewport'), [true, true, false, false]);
  assert.deepEqual(hiddenIn('render'), [false, true, true, false]);
  assert.deepEqual(parts.map(part => part.visible), [undefined, undefined, undefined, undefined], 'the frozen parts themselves are untouched');
  assert.deepEqual(parts.map(edgeDisplayOf), ['bounds', 'wire', null, null]);
  assert.equal(partsForTarget(parts, 'viewport')[0], partsForTarget(parts, 'viewport')[0], 'a stand-in is kept, as the renderer knows a part by identity');
});

function controllerWith(edit) {
  const scene = createAgentScene(recipe());
  if (edit) edit(scene);
  return createStudioController({ scene, viewportWidth: 800, viewportHeight: 600 });
}

test('a click skips a part that is not selectable and hits what is behind it', () => {
  const controller = controllerWith(scene => setPartsDisplay(scene, { parts: ['hero'], selectable: false }));
  const point = controller.projectWorldPoint([0, 0.5, 0]);
  assert.equal(controller.pickAt(point.x, point.y).id, 'ground');
  const plain = controllerWith();
  assert.equal(plain.pickAt(point.x, point.y).id, 'hero');
});

test('the scene query ignores the parts a caller names', () => {
  const quad = { positions: Float32Array.of(-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1), indices: Uint32Array.of(0, 2, 1, 0, 3, 2) };
  const matrix = height => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, height, 0, 1);
  const query = createSceneQuery([{ id: 'low', geometry: quad, matrix: matrix(0) }, { id: 'high', geometry: quad, matrix: matrix(2) }]);
  const ray = { origin: [0, 5, 0], direction: [0, -1, 0] };
  assert.equal(query.raycast(ray).id, 'high');
  assert.equal(query.raycast({ ...ray, ignorePart: part => part.id === 'high' }).id, 'low');
});

test('select all, invert and box select leave out a part that is not selectable', () => {
  const controller = controllerWith(scene => setPartsDisplay(scene, { parts: ['orb'], selectable: false }));
  assert.deepEqual([...controller.selectAll()].sort(), ['ground', 'hero']);
  controller.selectNodes(['hero']);
  assert.deepEqual([...controller.invertSelection()], ['ground']);
  const everywhere = { left: -1e5, right: 1e5, top: -1e5, bottom: 1e5 };
  assert.ok(!nodeIdsInRectangle(controller, everywhere).includes('orb'));
  assert.ok(nodeIdsInRectangle(controller, everywhere).includes('hero'));
  controller.selectNodes(['orb']);
  assert.deepEqual([...controller.selectedNodeIds], ['orb'], 'a named node stays reachable, as from the Scene list');
});

test('the operator sets fields on many parts in one undo step', () => {
  const scene = createAgentScene(recipe());
  const bytes = JSON.stringify(scene.exportRecipe());
  const start = scene.revision;
  scene.apply(setDisplayOperation({ parts: ['hero', 'orb'], display: 'bounds', selectable: false }), AGENT(scene));
  assert.equal(scene.revision, start + 1);
  for (const id of ['hero', 'orb']) assert.deepEqual(nodeOf(scene, id).properties, { display: 'bounds', selectable: false });
  assert.equal(nodeOf(scene, 'ground').properties, undefined);
  scene.restoreRevision(start, { expectedRevision: scene.revision });
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
});

test('the operator refuses unknown parts and bad values and changes nothing', () => {
  const scene = createAgentScene(recipe());
  const bytes = JSON.stringify(scene.exportRecipe());
  const refused = (fields, pattern) => {
    assert.throws(() => scene.apply(setDisplayOperation(fields), AGENT(scene)), pattern);
    assert.equal(JSON.stringify(scene.exportRecipe()), bytes);
  };
  refused({ parts: ['hero', 'nope'], display: 'wire' }, /nope/);
  refused({ parts: [], display: 'wire' }, /1 to 64 node IDs/);
  refused({ parts: ['hero'], display: 'dotted' }, /one of solid, wire, bounds/);
  refused({ parts: ['hero'], selectable: 'no' }, /true or false/);
  refused({ parts: ['hero'], render: 0 }, /true or false/);
  refused({ parts: ['hero'] }, /at least one of display/);
});

test('an agent cannot change the display of a locked part, a person can, and unlocked parts are free', () => {
  const scene = createAgentScene(recipe());
  setPartsLocked(scene, ['hero']);
  const bytes = JSON.stringify(scene.exportRecipe());
  assert.throws(() => scene.apply(setDisplayOperation({ parts: ['hero'], display: 'wire' }), AGENT(scene)), /locked/);
  assert.throws(() => scene.apply(setDisplayOperation({ parts: ['orb', 'hero'], selectable: false }), AGENT(scene)), /locked/);
  assert.equal(JSON.stringify(scene.exportRecipe()), bytes, 'the refusal is whole');
  scene.apply(setDisplayOperation({ parts: ['orb'], display: 'wire' }), AGENT(scene));
  assert.equal(nodeOf(scene, 'orb').properties.display, 'wire');
  setPartsDisplay(scene, { parts: ['hero'], display: 'wire' });
  assert.equal(nodeOf(scene, 'hero').properties.display, 'wire');
  assert.equal(nodeOf(scene, 'hero').properties.locked, true);
});

test('the fields round trip through save and load', () => {
  const scene = createAgentScene(recipe());
  setPartsDisplay(scene, { parts: ['hero'], display: 'wire', selectable: false, render: false });
  const saved = JSON.stringify(scene.exportRecipe());
  const loaded = createAgentScene(JSON.parse(saved));
  assert.equal(JSON.stringify(loaded.exportRecipe()), saved);
  const node = nodeOf(loaded, 'hero');
  assert.deepEqual([displayOf(node), isSelectable(node), rendersInFinal(node)], ['wire', false, false]);
  assert.equal(loaded.parts.find(part => part.name === 'hero').properties.display, 'wire', 'the drawn part carries the fields');
});

test('the see-through pick passes a part that is not selectable, on the first click and on a click again', () => {
  const controller = controllerWith(scene => setPartsDisplay(scene, { parts: ['hero'], selectable: false }));
  const point = controller.projectWorldPoint([0, 0.5, 0]);
  const through = createThroughPicker();
  assert.equal(controller.pickAt(point.x, point.y, { through }).id, 'ground');
  assert.equal(controller.pickAt(point.x, point.y, { through }).id, 'ground', 'there is nothing behind the ground to step to');
  const plain = controllerWith();
  assert.equal(plain.pickAt(point.x, point.y, { through: createThroughPicker() }).id, 'hero');
});

function hoverOver(controller, point) {
  const handlers = {};
  const viewportElement = { ownerDocument: null, addEventListener: (name, handler) => { handlers[name] = handler; }, removeEventListener() {} };
  controller.selectNodes(['orb']);
  const hover = createViewportHover({ controller, viewportElement, localCoordinates: () => point, canHover: () => true });
  handlers.pointermove({});
  return hover.hoveredNodeId;
}

test('hover highlights what is behind a part that is not selectable, not the part', () => {
  const blocked = controllerWith(scene => setPartsDisplay(scene, { parts: ['hero'], selectable: false }));
  const point = blocked.projectWorldPoint([0, 0.5, 0]);
  assert.equal(hoverOver(blocked, point), 'ground');
  assert.equal(hoverOver(controllerWith(), point), 'hero');
  assert.equal(blocked.surfaceHitsAt([[point.x, point.y]])[0].id, 'hero', 'tools that measure still see the surface');
});
