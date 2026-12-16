import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_CATALOG } from '../src/studio-node-editor-catalog.js';
import { cardBox, socketAnchor, wirePath } from '../src/studio-node-wires.js';

function numbersOf(path) {
  return path.match(/-?\d+(?:\.\d+)?/g).map(Number);
}

test('a backward link between cards that sit apart vertically runs through the gap instead of across a card', () => {
  const noise = NODE_CATALOG.shader.noise_texture;
  const math = NODE_CATALOG.shader.math;
  const fromNode = { x: 0, y: 0 };
  const toNode = { x: 100, y: 380 };
  const from = socketAnchor(noise, fromNode, 'fac', 'out');
  const to = socketAnchor(math, toNode, 'a', 'in');
  const fromBox = cardBox(noise, fromNode);
  const toBox = cardBox(math, toNode);
  const path = wirePath(from, to, { fromBox, toBox, lane: 0 });
  const numbers = numbersOf(path);
  const points = [];
  for (let index = 0; index < numbers.length; index += 2) points.push({ x: numbers[index], y: numbers[index + 1] });
  const gapTop = fromBox.y + fromBox.height;
  assert.ok(gapTop < toBox.y, 'the fixture leaves a gap between the cards');
  const insideFromBox = point => point.x > fromBox.x && point.x < fromBox.x + fromBox.width && point.y > fromBox.y && point.y < gapTop;
  assert.equal(points.some(insideFromBox), false, 'no point of the wire lies inside the source card');
  assert.ok(points.some(point => point.y > gapTop && point.y < toBox.y), 'the run sits between the two cards');
});
