import assert from 'node:assert/strict';
import test from 'node:test';
import { CLAY_MATERIAL, SEE_THROUGH_OPACITY, createThroughPicker, seeThroughMaterial, seeThroughWorksIn, shadingPartsFor, shadingPartsKey } from '../src/studio-shading-parts.js';
import { floorForViewport } from '../src/studio-viewport-aids.js';

function scenePart(name, color) {
  return { name, geometry: { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: new Float32Array(16), material: { color, roughness: 0.2, metallic: 1, tag: 'surface' } };
}

test('Rendered and Material draw the scene parts as they are', () => {
  const parts = [scenePart('a', [1, 0, 0])];
  assert.equal(shadingPartsFor(parts, 'rendered', true), parts);
  assert.equal(shadingPartsFor(parts, 'material', false), parts);
});

test('Solid draws one clay for every part and still follows the real part', () => {
  const first = scenePart('a', [1, 0, 0]);
  const second = scenePart('b', [0, 1, 0]);
  const drawn = shadingPartsFor([first, second], 'solid', false);
  assert.equal(drawn[0].material, CLAY_MATERIAL);
  assert.equal(drawn[1].material, CLAY_MATERIAL);
  assert.equal(CLAY_MATERIAL.roughness, 0.7);
  assert.equal(first.material.color[0], 1, 'the scene material is untouched');
  first.matrix = new Float32Array(16).fill(2);
  assert.equal(drawn[0].matrix, first.matrix, 'the stand-in reads the live part');
  assert.equal(shadingPartsFor([first], 'solid', false)[0], drawn[0], 'a stand-in is made once, the renderer knows parts by identity');
});

test('see-through draws Solid faint from both sides, and Material and Rendered keep their surfaces as they are', () => {
  const part = scenePart('a', [1, 0, 0]);
  const [faint] = shadingPartsFor([part], 'solid', true);
  assert.equal(faint.material.alphaMode, 'blend');
  assert.equal(faint.material.opacity, SEE_THROUGH_OPACITY);
  assert.equal(faint.material.doubleSided, true);
  for (const mode of ['material', 'rendered']) {
    assert.equal(shadingPartsFor([part], mode, true)[0], part, mode + ' draws the part itself');
    assert.equal(shadingPartsKey(mode, true), shadingPartsKey(mode, false), mode + ' needs no replace when the toggle flips');
    assert.equal(seeThroughWorksIn(mode), false);
  }
  assert.equal(seeThroughWorksIn('solid'), true);
  assert.equal(seeThroughWorksIn('wireframe'), true);
  assert.equal(part.material.alphaMode, undefined);
  assert.deepEqual(seeThroughMaterial({ color: [0, 0, 1], tag: 'surface' }).color, [0, 0, 1], 'the faint twin keeps the scene colour');
});

test('Wireframe hides every scene part and the key tells when parts must be replaced', () => {
  const part = scenePart('a', [1, 0, 0]);
  const [hidden] = shadingPartsFor([part], 'wireframe', true);
  assert.equal(hidden.visible, false);
  assert.equal(part.visible, undefined);
  assert.notEqual(shadingPartsKey('solid', false), shadingPartsKey('solid', true));
  assert.notEqual(shadingPartsKey('solid', false), shadingPartsKey('wireframe', false));
  assert.equal(shadingPartsKey('wireframe', true), shadingPartsKey('wireframe', false), 'Wireframe is see-through already');
});

test('the see-through pick takes the nearest surface, then the next one behind on a click in the same spot', () => {
  const surfaces = [2, 5, 9];
  const query = {
    raycast: ray => {
      const hit = surfaces.map(depth => depth - ray.origin[2]).filter(distance => distance > 0).sort((a, b) => a - b)[0];
      return hit === undefined ? null : { id: `s${hit}`, distance: hit, point: [0, 0, ray.origin[2] + hit] };
    },
  };
  const ray = { origin: [0, 0, 0], direction: [0, 0, 1] };
  const pick = createThroughPicker();
  assert.equal(pick(query, ray, 100, 100).distance, 2);
  assert.equal(pick(query, ray, 101, 100).distance, 5);
  assert.equal(pick(query, ray, 100, 101).distance, 9);
  assert.equal(pick(query, ray, 100, 100).distance, 2, 'past the last surface it wraps to the nearest');
  assert.equal(pick(query, ray, 400, 400).distance, 2, 'another spot starts at the nearest again');
  assert.equal(pick({ raycast: () => null }, ray, 400, 400), null);
});

test('the floor hides while the standing grid shows behind a straight side view', () => {
  const floor = { name: 'Studio floor' };
  const side = { eye: [0, 1, 10], target: [0, 1, 0] };
  const above = { eye: [5, 6, 5], target: [0, 0, 0] };
  assert.deepEqual(floorForViewport(floor, side, true), [floor]);
  assert.equal(floor.visible, false);
  floorForViewport(floor, above, true);
  assert.equal(floor.visible, true);
  floorForViewport(floor, side, false);
  assert.equal(floor.visible, true, 'no grid, so the floor stays');
  assert.deepEqual(floorForViewport(null, side, true), []);
  assert.deepEqual(floorForViewport(Object.freeze({}), side, true), []);
});
